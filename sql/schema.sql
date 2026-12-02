-- 港式麻雀全統：資料表、RLS、Realtime、以及唔會洩露手牌嘅 RPC。
-- 喺 Supabase SQL Editor 成份執行。
--
-- 點解私有 schema 要用 SECURITY DEFINER：
--   牌牆同其他三家手牌唔可以俾登入者直接 SELECT。
--   RLS 會擋住呢啲列之後，SECURITY INVOKER 函數都讀唔到。
--   PostgREST 預設只暴露 public，所以 public 函數係 INVOKER 薄包裝，
--   真正讀秘密狀態嘅函數放喺 mj_private，並且逐個檢查 auth.uid()。
--   唔好將 mj_private 加去 Data API 嘅 Exposed schemas。
--   前端只可以使用 anon／publishable key，永遠唔好把 service_role 放上網頁。

create schema if not exists mj_private;

revoke all on schema mj_private from public;
grant usage on schema mj_private to authenticated;

-- ---------------------------------------------------------------------------
-- 公開資料（Realtime 用）。呢度冇手牌、冇牌牆。
-- ---------------------------------------------------------------------------

create table if not exists public.rooms (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  host_id uuid not null,
  min_fan int not null default 2,
  max_fan int not null default 8,
  include_flowers boolean not null default false,
  ai_level text not null default '正常',
  dealer_seat int not null default 0,
  round_number int not null default 1,
  round_wind text not null default '東',
  status text not null default 'waiting',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint rooms_min_fan_chk check (min_fan in (0, 1, 2, 3)),
  constraint rooms_max_fan_chk check (max_fan in (5, 8, 10, 13)),
  constraint rooms_max_ge_min check (max_fan >= min_fan),
  constraint rooms_dealer_chk check (dealer_seat between 0 and 3),
  constraint rooms_wind_chk check (round_wind in ('東', '南', '西', '北')),
  constraint rooms_status_chk check (status in ('waiting', 'playing', 'settlement')),
  constraint rooms_ai_level_chk check (ai_level in ('魚腩', '正常', '雀神'))
);

create table if not exists public.room_players (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references public.rooms(id) on delete cascade,
  seat int not null,
  display_name text not null,
  avatar text not null default '',
  is_ai boolean not null default false,
  is_ready boolean not null default false,
  score int not null default 1000,
  player_id uuid,
  last_seen timestamptz not null default now(),
  constraint room_players_seat_chk check (seat between 0 and 3),
  constraint room_players_name_chk check (char_length(display_name) between 1 and 12),
  constraint room_players_avatar_chk check (char_length(avatar) <= 24000),
  constraint room_players_ai_player_chk check (is_ai = (player_id is null)),
  unique (room_id, seat)
);

create unique index if not exists room_players_one_human
  on public.room_players (room_id, player_id)
  where player_id is not null;

create index if not exists room_players_player_idx on public.room_players (player_id);
create index if not exists rooms_code_idx on public.rooms (code);

create table if not exists public.game_public (
  room_id uuid primary key references public.rooms(id) on delete cascade,
  phase text not null default 'waiting',
  current_turn int not null default 0,
  version int not null default 0,
  event_seq int not null default 0,
  updated_at timestamptz not null default now()
);

-- 完整牌局只存在呢度。anon／authenticated 冇任何表權限。
create table if not exists mj_private.game_states (
  room_id uuid primary key references public.rooms(id) on delete cascade,
  wall text[] not null default '{}',
  dead_reserve int not null default 14,
  hands jsonb not null default '[[],[],[],[]]'::jsonb,
  melds jsonb not null default '[[],[],[],[]]'::jsonb,
  rivers jsonb not null default '[[],[],[],[]]'::jsonb,
  flowers jsonb not null default '[[],[],[],[]]'::jsonb,
  current_turn int not null default 0,
  phase text not null default 'waiting',
  drawn_tile text,
  kong_draw boolean not null default false,
  drew_last_live boolean not null default false,
  last_discard jsonb,
  pending jsonb,
  settlement jsonb,
  dice int[] not null default '{1,1,1}',
  version int not null default 0,
  event_seq int not null default 0,
  recent_events jsonb not null default '[]'::jsonb
);

alter table public.rooms enable row level security;
alter table public.room_players enable row level security;
alter table public.game_public enable row level security;
alter table mj_private.game_states enable row level security;
alter table mj_private.game_states force row level security;

revoke all on public.rooms from public, anon, authenticated;
revoke all on public.room_players from public, anon, authenticated;
revoke all on public.game_public from public, anon, authenticated;
revoke all on mj_private.game_states from public, anon, authenticated;
grant select on public.rooms to authenticated;
grant select on public.room_players to authenticated;
grant select on public.game_public to authenticated;

alter table public.rooms replica identity full;
alter table public.room_players replica identity full;
alter table public.game_public replica identity full;

-- ---------------------------------------------------------------------------
-- 牌面小工具
-- ---------------------------------------------------------------------------

create or replace function mj_private.arr(j jsonb)
returns text[]
language sql
immutable
set search_path = pg_catalog, pg_temp
as $$
  select coalesce(array_agg(value order by ord), '{}'::text[])
  from jsonb_array_elements_text(coalesce(j, '[]'::jsonb)) with ordinality as t(value, ord);
$$;

create or replace function mj_private.set_slot(doc jsonb, idx int, tiles text[])
returns jsonb
language sql
immutable
set search_path = pg_catalog, pg_temp
as $$
  select jsonb_set(coalesce(doc, '[[],[],[],[]]'::jsonb), array[idx::text], to_jsonb(tiles), true);
$$;

create or replace function mj_private.tile_label(t text)
returns text
language sql
immutable
set search_path = pg_catalog, pg_temp
as $$
  select case
    when t ~ '^[1-9]w$' then left(t, 1) || '萬'
    when t ~ '^[1-9]t$' then left(t, 1) || '筒'
    when t ~ '^[1-9]s$' then left(t, 1) || '索'
    when t = 'E' then '東' when t = 'S' then '南' when t = 'W' then '西' when t = 'N' then '北'
    when t = 'Z' then '中' when t = 'F' then '發' when t = 'B' then '白'
    when t = 'H1' then '春' when t = 'H2' then '夏' when t = 'H3' then '秋' when t = 'H4' then '冬'
    when t = 'H5' then '梅' when t = 'H6' then '蘭' when t = 'H7' then '菊' when t = 'H8' then '竹'
    else t
  end;
$$;

create or replace function mj_private.sort_key(t text)
returns text
language sql
immutable
set search_path = pg_catalog, pg_temp
as $$
  select case
    when t ~ '^[1-9]w$' then '1' || t
    when t ~ '^[1-9]t$' then '2' || t
    when t ~ '^[1-9]s$' then '3' || t
    when t in ('E', 'S', 'W', 'N') then '4' || t
    when t in ('Z', 'F', 'B') then '5' || t
    else '9' || t
  end;
$$;

create or replace function mj_private.sort_tiles(tiles text[])
returns text[]
language sql
immutable
set search_path = pg_catalog, pg_temp
as $$
  select coalesce(array_agg(u order by mj_private.sort_key(u)), '{}'::text[])
  from unnest(coalesce(tiles, '{}'::text[])) u;
$$;

create or replace function mj_private.remove_n(tiles text[], code text, n int)
returns text[]
language plpgsql
immutable
set search_path = pg_catalog, pg_temp
as $$
declare
  result text[] := '{}';
  removed int := 0;
  item text;
begin
  if tiles is null then return null; end if;
  foreach item in array tiles loop
    if item = code and removed < n then
      removed := removed + 1;
    else
      result := result || item;
    end if;
  end loop;
  if removed < n then return null; end if;
  return result;
end;
$$;

create or replace function mj_private.drop_indexes(tiles text[], i int, j int)
returns text[]
language sql
immutable
set search_path = pg_catalog, pg_temp
as $$
  select coalesce(array_agg(u order by ord), '{}'::text[])
  from unnest(tiles) with ordinality as t(u, ord)
  where ord <> i and ord <> j;
$$;

create or replace function mj_private.is_flower(t text)
returns boolean
language sql
immutable
set search_path = pg_catalog, pg_temp
as $$
  select t ~ '^H[1-8]$';
$$;

create or replace function mj_private.make_chi(tiles text[], first text)
returns text[]
language plpgsql
immutable
set search_path = pg_catalog, pg_temp
as $$
declare
  suit text;
  value int;
  a text;
  b text;
  c text;
begin
  if first !~ '^[1-9][wts]$' then return null; end if;
  suit := right(first, 1);
  value := left(first, 1)::int;
  if value > 7 then return null; end if;
  a := value::text || suit;
  b := (value + 1)::text || suit;
  c := (value + 2)::text || suit;
  if (select count(*) from unnest(tiles) u where u = a) < 1 then return null; end if;
  if (select count(*) from unnest(tiles) u where u = b) < 1 then return null; end if;
  if (select count(*) from unnest(tiles) u where u = c) < 1 then return null; end if;
  if a = b or b = c then return null; end if;
  return array[a, b, c];
end;
$$;

-- 由細牌開始拆順子或者刻子。返回每一組拆法（json 陣列）。
create or replace function mj_private.collect_sets(tiles text[])
returns setof jsonb
language plpgsql
stable
set search_path = pg_catalog, pg_temp
as $$
declare
  first text;
  n int;
  rest text[];
  child jsonb;
  chi text[];
begin
  if tiles is null or cardinality(tiles) = 0 then
    return next '[]'::jsonb;
    return;
  end if;
  first := tiles[1];
  select count(*) into n from unnest(tiles) u where u = first;
  if n >= 3 then
    rest := mj_private.remove_n(tiles, first, 3);
    for child in select mj_private.collect_sets(rest) loop
      return next jsonb_build_array(jsonb_build_object('type', 'pong', 'tile', first)) || child;
    end loop;
  end if;
  chi := mj_private.make_chi(tiles, first);
  if chi is not null then
    rest := mj_private.remove_n(tiles, chi[1], 1);
    rest := mj_private.remove_n(rest, chi[2], 1);
    rest := mj_private.remove_n(rest, chi[3], 1);
    for child in select mj_private.collect_sets(rest) loop
      return next jsonb_build_array(jsonb_build_object('type', 'chi', 'tile', chi[1], 'tiles', to_jsonb(chi))) || child;
    end loop;
  end if;
end;
$$;

create or replace function mj_private.require_user()
returns uuid
language plpgsql
stable
set search_path = pg_catalog, auth, pg_temp
as $$
declare
  uid uuid;
begin
  uid := auth.uid();
  if uid is null then
    raise exception 'not_authenticated';
  end if;
  return uid;
end;
$$;

create or replace function mj_private.my_seat(p_room uuid)
returns int
language plpgsql
stable
security definer
set search_path = pg_catalog, auth, pg_temp
as $$
declare
  uid uuid;
  seat int;
begin
  uid := mj_private.require_user();
  select rp.seat into seat
  from public.room_players rp
  where rp.room_id = p_room and rp.player_id = uid;
  return seat;
end;
$$;

-- ---------------------------------------------------------------------------
-- 計番。數值同 js/mahjong_engine.js 嘅 FAN_TABLE 對齊，方便之後只改一邊時對到註釋。
-- 十三幺 13、大四喜 13、十八羅漢 13、字一色 10、清幺九 10、大三元 8、清一色 7、
-- 小四喜 6、小三元 5、混幺九 5、對對糊 3、混一色 3、平糊 1、
-- 自摸／門前清／莊家／番牌／花／槓上自摸／搶槓／海底 各 1。
-- 平糊未核實兩頭聽，係近似。大四喜唔再疊字一色同對對糊。
-- ---------------------------------------------------------------------------

create or replace function mj_private.score_hand(
  p_hand text[],
  p_melds jsonb,
  p_ctx jsonb
)
returns jsonb
language plpgsql
stable
set search_path = pg_catalog, pg_temp
as $$
declare
  hand text[];
  meld_count int;
  needed int;
  pair_i int;
  rest text[];
  sets jsonb;
  best jsonb;
  scored jsonb;
  tiles text[];
  item text;
  unique_count int;
  orphans text[] := array['1w','9w','1t','9t','1s','9s','E','S','W','N','Z','F','B'];
  breakdown jsonb;
begin
  hand := mj_private.sort_tiles(p_hand);
  meld_count := coalesce(jsonb_array_length(p_melds), 0);
  if cardinality(hand) = 14 and meld_count = 0 then
    select count(distinct u), count(*) into unique_count, needed from unnest(hand) u;
    if unique_count = 13 and needed = 14 and not exists (
      select 1 from unnest(orphans) o where o <> all(hand)
    ) then
      breakdown := jsonb_build_array(jsonb_build_object('name', '十三幺', 'fan', 13, 'note', '門前十三種幺九，其中一種做眼。唔再另加門前清。'));
      if coalesce((p_ctx->>'isSelfDraw')::boolean, false) then
        breakdown := breakdown || jsonb_build_array(jsonb_build_object('name', '自摸', 'fan', 1, 'note', '十三幺自摸。'));
      end if;
      if coalesce((p_ctx->>'isDealer')::boolean, false) then
        breakdown := breakdown || jsonb_build_array(jsonb_build_object('name', '莊家', 'fan', 1, 'note', '莊家食糊。全統三家仍然付同樣分數。'));
      end if;
      if coalesce((p_ctx->>'isRobKong')::boolean, false) then
        breakdown := breakdown || jsonb_build_array(jsonb_build_object('name', '搶槓', 'fan', 1, 'note', '搶加槓。'));
      end if;
      return mj_private.finish_fan(breakdown, '十三幺', true);
    end if;
  end if;

  needed := 14 - 3 * meld_count;
  if cardinality(hand) <> needed then
    return jsonb_build_object('win', false, 'totalFan', 0, 'patternName', '', 'breakdown', '[]'::jsonb);
  end if;

  best := null;
  if cardinality(hand) >= 2 then
    for pair_i in 1..(cardinality(hand) - 1) loop
      if hand[pair_i] = hand[pair_i + 1] and (pair_i = 1 or hand[pair_i] <> hand[pair_i - 1]) then
        rest := mj_private.drop_indexes(hand, pair_i, pair_i + 1);
        for sets in select mj_private.collect_sets(rest) limit 30 loop
          scored := mj_private.score_sets(sets, hand[pair_i], p_melds, p_ctx);
          if best is null or (scored->>'totalFan')::int > (best->>'totalFan')::int then
            best := scored;
          end if;
        end loop;
      end if;
    end loop;
  end if;

  if best is null then
    return jsonb_build_object('win', false, 'totalFan', 0, 'patternName', '', 'breakdown', '[]'::jsonb);
  end if;
  return best || jsonb_build_object('win', true);
end;
$$;

create or replace function mj_private.finish_fan(breakdown jsonb, pattern text, win boolean)
returns jsonb
language plpgsql
immutable
set search_path = pg_catalog, pg_temp
as $$
declare
  total int := 0;
  item jsonb;
begin
  for item in select value from jsonb_array_elements(coalesce(breakdown, '[]'::jsonb)) loop
    total := total + coalesce((item->>'fan')::int, 0);
  end loop;
  if total = 0 and win then
    breakdown := coalesce(breakdown, '[]'::jsonb) || jsonb_build_array(jsonb_build_object('name', '雞糊', 'fan', 0, 'note', '冇番。只有起糊 0 番先食得。'));
    pattern := '雞糊';
  end if;
  return jsonb_build_object('win', win, 'totalFan', total, 'patternName', coalesce(pattern, ''), 'breakdown', coalesce(breakdown, '[]'::jsonb));
end;
$$;

create or replace function mj_private.score_sets(
  p_sets jsonb,
  p_pair text,
  p_melds jsonb,
  p_ctx jsonb
)
returns jsonb
language plpgsql
stable
set search_path = pg_catalog, pg_temp
as $$
declare
  sets jsonb := '[]'::jsonb;
  m jsonb;
  s jsonb;
  tiles text[] := '{}';
  t text;
  breakdown jsonb := '[]'::jsonb;
  dragon_pungs text[] := '{}';
  wind_pungs text[] := '{}';
  suits text[] := '{}';
  honor boolean := false;
  all_pungs boolean := true;
  all_chows boolean := true;
  all_kongs boolean := true;
  set_count int := 0;
  big_three boolean;
  little_three boolean;
  big_four boolean;
  little_four boolean;
  pure_suit boolean;
  mixed_suit boolean;
  all_honor boolean;
  all_terminal boolean := true;
  has_terminal boolean := false;
  concealed boolean := true;
  seat_code text;
  round_code text;
  flower text;
  pattern text := '';
  names text[] := array['大四喜','十三幺','十八羅漢','字一色','清幺九（清老頭）','大三元','清一色','小四喜','小三元','混幺九','對對糊','混一色','平糊','雞糊'];
  name text;
begin
  for m in select value from jsonb_array_elements(coalesce(p_melds, '[]'::jsonb)) loop
    sets := sets || jsonb_build_array(jsonb_build_object(
      'type', m->>'type',
      'tile', (mj_private.sort_tiles(mj_private.arr(m->'tiles')))[1],
      'tiles', m->'tiles'
    ));
    if coalesce((m->>'concealed')::boolean, false) = false then
      concealed := false;
    end if;
    foreach t in array mj_private.arr(m->'tiles') loop
      tiles := tiles || t;
    end loop;
  end loop;
  for s in select value from jsonb_array_elements(coalesce(p_sets, '[]'::jsonb)) loop
    sets := sets || jsonb_build_array(s);
    if s->>'type' = 'chi' then
      foreach t in array mj_private.arr(s->'tiles') loop
        tiles := tiles || t;
      end loop;
    else
      tiles := tiles || (s->>'tile') || (s->>'tile') || (s->>'tile');
    end if;
  end loop;
  tiles := tiles || p_pair || p_pair;

  for s in select value from jsonb_array_elements(sets) loop
    set_count := set_count + 1;
    if s->>'type' = 'chi' then
      all_pungs := false;
      all_kongs := false;
    elsif s->>'type' = 'kong' then
      all_chows := false;
    else
      all_chows := false;
      all_kongs := false;
    end if;
    if (s->>'tile') in ('Z', 'F', 'B') and s->>'type' <> 'chi' then
      dragon_pungs := dragon_pungs || (s->>'tile');
    end if;
    if (s->>'tile') in ('E', 'S', 'W', 'N') and s->>'type' <> 'chi' then
      wind_pungs := wind_pungs || (s->>'tile');
    end if;
  end loop;
  if set_count <> 4 then
    all_kongs := false;
  end if;

  foreach t in array tiles loop
    if t ~ '^[1-9][wts]$' then
      suits := suits || right(t, 1);
      if left(t, 1) not in ('1', '9') then all_terminal := false; end if;
      if left(t, 1) in ('1', '9') then has_terminal := true; end if;
    elsif t in ('E', 'S', 'W', 'N', 'Z', 'F', 'B') then
      honor := true;
      all_terminal := false;
    end if;
  end loop;

  select count(distinct u) = 3 into big_three from unnest(dragon_pungs) u;
  little_three := (select count(distinct u) = 2 from unnest(dragon_pungs) u) and p_pair in ('Z', 'F', 'B') and p_pair <> all (dragon_pungs);
  select count(distinct u) = 4 into big_four from unnest(wind_pungs) u;
  little_four := (select count(distinct u) = 3 from unnest(wind_pungs) u) and p_pair in ('E', 'S', 'W', 'N') and p_pair <> all (wind_pungs);
  all_honor := honor and (select count(distinct u) from unnest(suits) u) = 0;
  pure_suit := (select count(distinct u) from unnest(suits) u) = 1 and not honor;
  mixed_suit := (select count(distinct u) from unnest(suits) u) = 1 and honor;

  -- 大四喜已包含字一色、對對糊、風牌番。四槓大四喜亦包含十八羅漢。
  if big_four then
    breakdown := breakdown || jsonb_build_array(jsonb_build_object('name', '大四喜', 'fan', 13, 'note', '四組不同風。已包含字一色、對對糊同十八羅漢（如果四槓），唔再另加。'));
  elsif all_kongs then
    breakdown := breakdown || jsonb_build_array(jsonb_build_object('name', '十八羅漢', 'fan', 13, 'note', '四槓加一對眼。已包含對對糊。'));
  end if;
  if not big_four and all_honor then
    breakdown := breakdown || jsonb_build_array(jsonb_build_object('name', '字一色', 'fan', 10, 'note', '全部字牌。'));
  end if;
  if big_three then
    breakdown := breakdown || jsonb_build_array(jsonb_build_object('name', '大三元', 'fan', 8, 'note', '中發白三組。箭刻已包含。'));
  elsif little_three then
    breakdown := breakdown || jsonb_build_array(jsonb_build_object('name', '小三元', 'fan', 5, 'note', '兩組箭刻，另一隻箭做眼。'));
  end if;
  if not big_four and little_four then
    breakdown := breakdown || jsonb_build_array(jsonb_build_object('name', '小四喜', 'fan', 6, 'note', '三組風刻，剩低嗰隻風做眼。'));
  end if;
  if all_terminal and not honor then
    breakdown := breakdown || jsonb_build_array(jsonb_build_object('name', '清幺九（清老頭）', 'fan', 10, 'note', '每一隻都係一九。已包含對對糊。單花色做唔到，所以允許混花色。'));
  elsif has_terminal and honor and not all_honor and all_terminal = false and (
    select bool_and(u ~ '^[1-9][wts]$' and left(u, 1) in ('1', '9') or u in ('E','S','W','N','Z','F','B')) from unnest(tiles) u
  ) then
    breakdown := breakdown || jsonb_build_array(jsonb_build_object('name', '混幺九', 'fan', 5, 'note', '一九同字牌都有，冇二三到八。已包含對對糊。'));
  end if;
  if pure_suit then
    breakdown := breakdown || jsonb_build_array(jsonb_build_object('name', '清一色', 'fan', 7, 'note', '一個花色，冇字。'));
  elsif mixed_suit then
    breakdown := breakdown || jsonb_build_array(jsonb_build_object('name', '混一色', 'fan', 3, 'note', '一個花色加字牌。'));
  end if;
  if all_pungs and not all_kongs and not big_four and not (all_terminal and not honor) and not (
    has_terminal and honor and not all_honor and (
      select bool_and(u ~ '^[1-9][wts]$' and left(u, 1) in ('1', '9') or u in ('E','S','W','N','Z','F','B')) from unnest(tiles) u
    )
  ) then
    breakdown := breakdown || jsonb_build_array(jsonb_build_object('name', '對對糊', 'fan', 3, 'note', '四組刻或槓。極限牌型已包含嘅唔再疊。'));
  end if;
  if all_chows and not honor and p_pair ~ '^[1-9][wts]$' then
    breakdown := breakdown || jsonb_build_array(jsonb_build_object('name', '平糊', 'fan', 1, 'note', '四順子加數字眼。未核實兩頭聽，係近似。'));
  end if;
  if concealed then
    breakdown := breakdown || jsonb_build_array(jsonb_build_object('name', '門前清', 'fan', 1, 'note', '冇吃碰明槓。暗槓仍然算門前清。'));
  end if;
  if coalesce((p_ctx->>'isSelfDraw')::boolean, false) then
    breakdown := breakdown || jsonb_build_array(jsonb_build_object('name', '自摸', 'fan', 1, 'note', '自己摸入。'));
  end if;
  if coalesce((p_ctx->>'isDealer')::boolean, false) then
    breakdown := breakdown || jsonb_build_array(jsonb_build_object('name', '莊家', 'fan', 1, 'note', '食糊者係莊。想改成付分加倍，請改 calculate_score 嘅莊家倍數，並可將呢項改 0。'));
  end if;
  if coalesce((p_ctx->>'isKongDraw')::boolean, false) and coalesce((p_ctx->>'isSelfDraw')::boolean, false) then
    breakdown := breakdown || jsonb_build_array(jsonb_build_object('name', '槓上自摸', 'fan', 1, 'note', '槓完補牌自摸。'));
  end if;
  if coalesce((p_ctx->>'isRobKong')::boolean, false) then
    breakdown := breakdown || jsonb_build_array(jsonb_build_object('name', '搶槓', 'fan', 1, 'note', '搶加槓，當出銃，全統仍然三家付。'));
  end if;
  if coalesce((p_ctx->>'isLastLive')::boolean, false) and coalesce((p_ctx->>'isSelfDraw')::boolean, false) then
    breakdown := breakdown || jsonb_build_array(jsonb_build_object('name', '海底撈月', 'fan', 1, 'note', '摸最後一隻活牌。'));
  end if;
  if coalesce((p_ctx->>'isLastLive')::boolean, false) and not coalesce((p_ctx->>'isSelfDraw')::boolean, false) then
    breakdown := breakdown || jsonb_build_array(jsonb_build_object('name', '河底撈魚', 'fan', 1, 'note', '食最後一張打出嘅牌。'));
  end if;

  -- 三元四喜已經包咗對應番牌。
  if not big_three and not little_three then
    foreach t in array (select coalesce(array_agg(distinct u), '{}') from unnest(dragon_pungs) u) loop
      breakdown := breakdown || jsonb_build_array(jsonb_build_object('name', mj_private.tile_label(t) || '刻', 'fan', 1, 'note', '箭牌刻一番。'));
    end loop;
  end if;
  if not big_four and not little_four then
    seat_code := case p_ctx->>'seatWind' when '東' then 'E' when '南' then 'S' when '西' then 'W' when '北' then 'N' else '' end;
    round_code := case p_ctx->>'roundWind' when '東' then 'E' when '南' then 'S' when '西' then 'W' when '北' then 'N' else '' end;
    foreach t in array (select coalesce(array_agg(distinct u), '{}') from unnest(wind_pungs) u) loop
      if t = seat_code then
        breakdown := breakdown || jsonb_build_array(jsonb_build_object('name', '門風' || mj_private.tile_label(t), 'fan', 1, 'note', '門風刻。'));
      end if;
      if t = round_code then
        breakdown := breakdown || jsonb_build_array(jsonb_build_object('name', '圈風' || mj_private.tile_label(t), 'fan', 1, 'note', '圈風刻。同門風重疊就加兩番。'));
      end if;
    end loop;
  end if;

  -- 花牌預設關閉。關閉時唔獎無花，避免每副牌白加一番。
  if coalesce((p_ctx->>'flowersEnabled')::boolean, false) then
    if coalesce(jsonb_array_length(p_ctx->'flowers'), 0) = 0 then
      breakdown := breakdown || jsonb_build_array(jsonb_build_object('name', '無花', 'fan', 1, 'note', '有花嘅局但一隻花都冇。'));
    else
      for flower in select value from jsonb_array_elements_text(p_ctx->'flowers') loop
        breakdown := breakdown || jsonb_build_array(jsonb_build_object('name', '花牌' || mj_private.tile_label(flower), 'fan', 1, 'note', '每隻花一番。'));
      end loop;
    end if;
  end if;

  foreach name in array names loop
    if breakdown @> jsonb_build_array(jsonb_build_object('name', name)) or exists (
      select 1 from jsonb_array_elements(breakdown) e where e->>'name' = name
    ) then
      pattern := name;
      exit;
    end if;
  end loop;
  if pattern = '' and exists (select 1 from jsonb_array_elements(breakdown) e where e->>'name' in ('門前清', '自摸') having count(distinct e->>'name') = 2) then
    pattern := '門前清自摸';
  end if;
  return mj_private.finish_fan(breakdown, pattern, true);
end;
$$;

-- 全統：無論食出定自摸，其餘三家付同一個基數，勝家收三倍。
-- 未夠起糊唔會偷偷抬高番數。封頂先至截番。
-- 自摸倍數同莊家倍數預設 1，因為番數表已經各加咗 1 番。
--   scored = least(fan, max_fan)
--   base = 10 * 2^scored
--   每家付 = base × 自摸倍數 × 莊家倍數
create or replace function mj_private.calculate_score(
  p_fan int,
  p_self boolean,
  p_dealer boolean,
  p_min int,
  p_max int
)
returns jsonb
language plpgsql
immutable
set search_path = pg_catalog, pg_temp
as $$
declare
  raw_fan int := greatest(0, coalesce(p_fan, 0));
  scored int;
  self_mult int := 1;
  dealer_mult int := 1;
  base int;
  pay int;
begin
  if raw_fan < p_min then
    return jsonb_build_object('legal', false, 'reason', '未夠番', 'rawFan', raw_fan, 'scoredFan', raw_fan, 'capped', false, 'payPerPlayer', 0, 'winnerGain', 0);
  end if;
  scored := least(raw_fan, p_max);
  if p_self then self_mult := 1; end if;
  if p_dealer then dealer_mult := 1; end if;
  base := 10 * power(2, scored)::int;
  pay := base * self_mult * dealer_mult;
  return jsonb_build_object(
    'legal', true,
    'reason', '',
    'rawFan', raw_fan,
    'scoredFan', scored,
    'capped', raw_fan > p_max,
    'payPerPlayer', pay,
    'winnerGain', pay * 3
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- 讀寫牌局。呼叫端都要先過 auth.uid()。
-- ---------------------------------------------------------------------------

create or replace function mj_private.add_event(st mj_private.game_states, payload jsonb)
returns mj_private.game_states
language plpgsql
volatile
set search_path = pg_catalog, pg_temp
as $$
begin
  st.event_seq := st.event_seq + 1;
  payload := payload || jsonb_build_object('seq', st.event_seq);
  st.recent_events := coalesce(st.recent_events, '[]'::jsonb) || jsonb_build_array(payload);
  while jsonb_array_length(st.recent_events) > 40 loop
    st.recent_events := st.recent_events - 0;
  end loop;
  return st;
end;
$$;

create or replace function mj_private.save_state(st mj_private.game_states)
returns void
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
as $$
begin
  update mj_private.game_states g set
    wall = st.wall,
    dead_reserve = st.dead_reserve,
    hands = st.hands,
    melds = st.melds,
    rivers = st.rivers,
    flowers = st.flowers,
    current_turn = st.current_turn,
    phase = st.phase,
    drawn_tile = st.drawn_tile,
    kong_draw = st.kong_draw,
    drew_last_live = st.drew_last_live,
    last_discard = st.last_discard,
    pending = st.pending,
    settlement = st.settlement,
    dice = st.dice,
    version = st.version,
    event_seq = st.event_seq,
    recent_events = st.recent_events
  where g.room_id = st.room_id;

  insert into public.game_public(room_id, phase, current_turn, version, event_seq, updated_at)
  values (st.room_id, st.phase, st.current_turn, st.version, st.event_seq, now())
  on conflict (room_id) do update set
    phase = excluded.phase,
    current_turn = excluded.current_turn,
    version = excluded.version,
    event_seq = excluded.event_seq,
    updated_at = excluded.updated_at;

  update public.rooms r set
    status = case when st.phase = 'settlement' then 'settlement' else 'playing' end,
    updated_at = now()
  where r.id = st.room_id;
end;
$$;

create or replace function mj_private.load_state(p_room uuid)
returns mj_private.game_states
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  st mj_private.game_states%rowtype;
begin
  select * into st from mj_private.game_states where room_id = p_room for update;
  if st.room_id is null then
    raise exception '未開局';
  end if;
  return st;
end;
$$;

create or replace function mj_private.seat_wind(p_seat int, p_dealer int)
returns text
language sql
immutable
set search_path = pg_catalog, pg_temp
as $$
  select (array['東','南','西','北'])[((p_seat - p_dealer + 4) % 4) + 1];
$$;

create or replace function mj_private.live_count(st mj_private.game_states)
returns int
language sql
immutable
set search_path = pg_catalog, pg_temp
as $$
  -- t207：牌牆可摸隻數＝牆內實際剩餘，唔再扣 14 隻死牆。
  select greatest(0, coalesce(cardinality(st.wall), 0));
$$;

create or replace function mj_private.pull_tile(st mj_private.game_states, from_back boolean)
returns mj_private.game_states
language plpgsql
volatile
set search_path = pg_catalog, pg_temp
as $$
declare
  n int;
begin
  n := coalesce(cardinality(st.wall), 0);
  if n = 0 then
    st.drawn_tile := null;
    return st;
  end if;
  if from_back then
    st.drawn_tile := st.wall[n];
    st.wall := coalesce(st.wall[1:n - 1], '{}'::text[]);
    st.dead_reserve := greatest(0, st.dead_reserve - 1);
  else
    if mj_private.live_count(st) <= 0 then
      st.drawn_tile := null;
      return st;
    end if;
    st.drawn_tile := st.wall[1];
    st.wall := coalesce(st.wall[2:n], '{}'::text[]);
  end if;
  return st;
end;
$$;

-- pull_tile 借用 drawn_tile 暫存抽到嘅牌。呼叫方要自己抄走。
create or replace function mj_private.give_draw(st mj_private.game_states, p_seat int, from_back boolean)
returns mj_private.game_states
language plpgsql
volatile
set search_path = pg_catalog, pg_temp
as $$
declare
  tile text;
  hand text[];
  guard int := 0;
  flowers jsonb;
  origin_back boolean := from_back;
begin
  loop
    guard := guard + 1;
    st := mj_private.pull_tile(st, origin_back or guard > 1);
    tile := st.drawn_tile;
    if tile is null or guard > 16 then
      st.phase := 'settlement';
      st.pending := null;
      st.settlement := jsonb_build_object('kind', 'draw', 'winnerSeat', null, 'patternName', '流局', 'breakdown', '[]'::jsonb, 'rawFan', 0, 'scoredFan', 0, 'capped', false, 'deltas', '[0,0,0,0]'::jsonb, 'scores', (
        select jsonb_agg(rp.score order by rp.seat) from public.room_players rp where rp.room_id = st.room_id
      ));
      st := mj_private.add_event(st, jsonb_build_object('type', 'draw_game'));
      return st;
    end if;
    if mj_private.is_flower(tile) then
      flowers := coalesce(st.flowers -> p_seat, '[]'::jsonb) || jsonb_build_array(tile);
      st.flowers := jsonb_set(st.flowers, array[p_seat::text], flowers, true);
      st := mj_private.add_event(st, jsonb_build_object('type', 'flower', 'seat', p_seat, 'tile', tile));
      from_back := true;
      continue;
    end if;
    exit;
  end loop;
  hand := mj_private.arr(st.hands -> p_seat) || tile;
  st.hands := mj_private.set_slot(st.hands, p_seat, hand);
  st.current_turn := p_seat;
  st.drawn_tile := tile;
  st.kong_draw := origin_back;
  st.drew_last_live := (not origin_back) and guard = 1 and mj_private.live_count(st) = 0;
  st.phase := 'discard';
  st.pending := null;
  st := mj_private.add_event(st, jsonb_build_object('type', 'draw', 'seat', p_seat, 'fromBack', from_back));
  return st;
end;
$$;
-- ---------------------------------------------------------------------------
-- 對局動作。秘密狀態只留喺 mj_private.game_states。
-- ---------------------------------------------------------------------------

create or replace function mj_private.action_rank(action text)
returns int
language sql
immutable
set search_path = pg_catalog, pg_temp
as $$
  select case action when 'win' then 3 when 'kong' then 2 when 'pong' then 2 when 'chi' then 1 else 0 end;
$$;

create or replace function mj_private.remove_last_json(doc jsonb, code text)
returns jsonb
language plpgsql
immutable
set search_path = pg_catalog, pg_temp
as $$
declare
  arr text[] := mj_private.arr(doc);
  i int;
begin
  if cardinality(arr) is null then return '[]'::jsonb; end if;
  for i in reverse cardinality(arr)..1 loop
    if arr[i] = code then
      return to_jsonb(mj_private.drop_indexes(arr, i, -1));
    end if;
  end loop;
  return coalesce(doc, '[]'::jsonb);
end;
$$;

create or replace function mj_private.fresh_wall(with_flowers boolean)
returns text[]
language plpgsql
volatile
set search_path = pg_catalog, pg_temp
as $$
declare
  wall text[] := '{}';
  suit text;
  n int;
  copy int;
  swap text;
begin
  foreach suit in array array['w', 't', 's'] loop
    for n in 1..9 loop
      for copy in 1..4 loop
        wall := wall || (n::text || suit);
      end loop;
    end loop;
  end loop;
  foreach suit in array array['E', 'S', 'W', 'N', 'Z', 'F', 'B'] loop
    for copy in 1..4 loop
      wall := wall || suit;
    end loop;
  end loop;
  if with_flowers then
    for n in 1..8 loop
      wall := wall || ('H' || n::text);
    end loop;
  end if;
  for n in reverse cardinality(wall)..2 loop
    copy := 1 + floor(random() * n)::int;
    swap := wall[n];
    wall[n] := wall[copy];
    wall[copy] := swap;
  end loop;
  return wall;
end;
$$;

create or replace function mj_private.chi_options(hand text[], tile text)
returns jsonb
language plpgsql
immutable
set search_path = pg_catalog, pg_temp
as $$
declare
  suit text;
  value int;
  result jsonb := '[]'::jsonb;
  opts int[];
  a int;
  b int;
  ca text;
  cb text;
begin
  if tile !~ '^[1-9][wts]$' then return result; end if;
  suit := right(tile, 1);
  value := left(tile, 1)::int;
  if value <= 7 then opts := opts || array[value + 1, value + 2]; end if;
  if value between 2 and 8 then opts := opts || array[-(value - 1), -(value + 1)]; end if;
  if value >= 3 then opts := opts || array[-(value - 2), -(value - 1)]; end if;
  -- 上面用負數分開三組太易錯，改行清晰寫法。
  result := '[]'::jsonb;
  if value <= 7
     and (select count(*) from unnest(hand) u where u = (value + 1)::text || suit) >= 1
     and (select count(*) from unnest(hand) u where u = (value + 2)::text || suit) >= 1 then
    ca := (value + 1)::text || suit;
    cb := (value + 2)::text || suit;
    result := result || jsonb_build_array(jsonb_build_object('label', mj_private.tile_label(ca) || mj_private.tile_label(cb), 'tiles', jsonb_build_array(ca, cb)));
  end if;
  if value between 2 and 8
     and (select count(*) from unnest(hand) u where u = (value - 1)::text || suit) >= 1
     and (select count(*) from unnest(hand) u where u = (value + 1)::text || suit) >= 1 then
    ca := (value - 1)::text || suit;
    cb := (value + 1)::text || suit;
    result := result || jsonb_build_array(jsonb_build_object('label', mj_private.tile_label(ca) || mj_private.tile_label(cb), 'tiles', jsonb_build_array(ca, cb)));
  end if;
  if value >= 3
     and (select count(*) from unnest(hand) u where u = (value - 2)::text || suit) >= 1
     and (select count(*) from unnest(hand) u where u = (value - 1)::text || suit) >= 1 then
    ca := (value - 2)::text || suit;
    cb := (value - 1)::text || suit;
    result := result || jsonb_build_array(jsonb_build_object('label', mj_private.tile_label(ca) || mj_private.tile_label(cb), 'tiles', jsonb_build_array(ca, cb)));
  end if;
  return result;
end;
$$;

create or replace function mj_private.hand_context(
  st mj_private.game_states,
  p_seat int,
  p_self boolean,
  p_rob boolean
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  room public.rooms%rowtype;
begin
  select * into room from public.rooms where id = st.room_id;
  return jsonb_build_object(
    'isSelfDraw', p_self,
    'isDealer', p_seat = room.dealer_seat,
    'isRobKong', p_rob,
    'isKongDraw', p_self and st.kong_draw,
    'isLastLive', (not p_rob) and st.drew_last_live and not st.kong_draw,
    'roundWind', room.round_wind,
    'seatWind', mj_private.seat_wind(p_seat, room.dealer_seat),
    'flowersEnabled', room.include_flowers,
    'flowers', coalesce(st.flowers -> p_seat, '[]'::jsonb)
  );
end;
$$;

create or replace function mj_private.build_claims(
  st mj_private.game_states,
  p_from int,
  p_tile text,
  p_kind text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  room public.rooms%rowtype;
  claims jsonb := '[]'::jsonb;
  step int;
  seat int;
  hand text[];
  trial text[];
  melds jsonb;
  fan jsonb;
  score jsonb;
  actions jsonb;
  combos jsonb := '[]'::jsonb;
  ctx jsonb;
begin
  select * into room from public.rooms where id = st.room_id;
  for step in 1..3 loop
    seat := (p_from + step) % 4;
    hand := mj_private.arr(st.hands -> seat);
    melds := coalesce(st.melds -> seat, '[]'::jsonb);
    trial := hand || p_tile;
    ctx := mj_private.hand_context(st, seat, false, p_kind = 'rob');
    ctx := jsonb_set(ctx, '{isSelfDraw}', 'false'::jsonb);
    fan := mj_private.score_hand(trial, melds, ctx);
    score := mj_private.calculate_score(coalesce((fan->>'totalFan')::int, 0), false, seat = room.dealer_seat, room.min_fan, room.max_fan);
    actions := '[]'::jsonb;
    if coalesce((fan->>'win')::boolean, false) and coalesce((score->>'legal')::boolean, false) then
      actions := actions || jsonb_build_array('win');
    elsif coalesce((fan->>'win')::boolean, false) then
      actions := actions || jsonb_build_array('win-low');
    end if;
    if p_kind = 'discard' then
      if (select count(*) from unnest(hand) u where u = p_tile) >= 3 then
        actions := actions || jsonb_build_array('kong');
      end if;
      if (select count(*) from unnest(hand) u where u = p_tile) >= 2 then
        actions := actions || jsonb_build_array('pong');
      end if;
      if step = 1 then
        combos := mj_private.chi_options(hand, p_tile);
        if jsonb_array_length(combos) > 0 then
          actions := actions || jsonb_build_array('chi');
        end if;
      else
        combos := '[]'::jsonb;
      end if;
    end if;
    claims := claims || jsonb_build_array(jsonb_build_object(
      'seat', seat,
      'actions', actions,
      'chiCombos', combos,
      'totalFan', coalesce((fan->>'totalFan')::int, 0),
      'patternName', coalesce(fan->>'patternName', ''),
      'response', null
    ));
  end loop;
  return claims;
end;
$$;
create or replace function mj_private.settle_win(
  st mj_private.game_states,
  p_seat int,
  p_self boolean,
  p_rob boolean
)
returns mj_private.game_states
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  room public.rooms%rowtype;
  fan jsonb;
  score jsonb;
  deltas jsonb := '[]'::jsonb;
  scores jsonb := '[]'::jsonb;
  s int;
  delta int;
  pay int;
begin
  select * into room from public.rooms where id = st.room_id;
  fan := mj_private.score_hand(mj_private.arr(st.hands -> p_seat), coalesce(st.melds -> p_seat, '[]'::jsonb), mj_private.hand_context(st, p_seat, p_self, p_rob));
  score := mj_private.calculate_score(coalesce((fan->>'totalFan')::int, 0), p_self, p_seat = room.dealer_seat, room.min_fan, room.max_fan);
  if coalesce((score->>'legal')::boolean, false) = false then
    raise exception '未夠番';
  end if;
  pay := (score->>'payPerPlayer')::int;
  for s in 0..3 loop
    delta := case when s = p_seat then pay * 3 else -pay end;
    update public.room_players rp set score = rp.score + delta where rp.room_id = st.room_id and rp.seat = s;
    deltas := deltas || jsonb_build_array(delta);
  end loop;
  select coalesce(jsonb_agg(rp.score order by rp.seat), '[]'::jsonb) into scores
  from public.room_players rp where rp.room_id = st.room_id;
  st.settlement := jsonb_build_object(
    'kind', 'win',
    'winnerSeat', p_seat,
    'isSelfDraw', p_self,
    'isRobKong', p_rob,
    'patternName', fan->>'patternName',
    'breakdown', fan->'breakdown',
    'rawFan', (score->>'rawFan')::int,
    'scoredFan', (score->>'scoredFan')::int,
    'capped', (score->>'capped')::boolean,
    'payPerPlayer', pay,
    'winnerGain', pay * 3,
    'deltas', deltas,
    'scores', scores,
    'hand', st.hands -> p_seat,
    'melds', st.melds -> p_seat
  );
  st.phase := 'settlement';
  st.pending := null;
  st.drawn_tile := null;
  st := mj_private.add_event(st, jsonb_build_object(
    'type', case when p_self then 'self_draw' else 'win' end,
    'seat', p_seat,
    'patternName', fan->>'patternName',
    'rawFan', (score->>'rawFan')::int,
    'scoredFan', (score->>'scoredFan')::int,
    'capped', (score->>'capped')::boolean
  ));
  return st;
end;
$$;

create or replace function mj_private.finish_claims(st mj_private.game_states)
returns mj_private.game_states
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  claims jsonb := st.pending->'claims';
  claim jsonb;
  i int;
  tile text := st.pending->>'tile';
  from_seat int := (st.pending->>'fromSeat')::int;
  seat int;
  hand text[];
  taken text[];
  meld jsonb;
  n int;
  k int;
  code text;
begin
  for i in 0..coalesce(jsonb_array_length(claims), 0) - 1 loop
    claim := claims->i;
    if claim->'response'->>'action' = 'win' then
      seat := (claim->>'seat')::int;
      if st.pending->>'kind' = 'rob' then
        hand := mj_private.remove_n(mj_private.arr(st.hands -> from_seat), tile, 1);
        st.hands := mj_private.set_slot(st.hands, from_seat, hand);
      else
        st.rivers := jsonb_set(st.rivers, array[from_seat::text], mj_private.remove_last_json(st.rivers->from_seat, tile), true);
      end if;
      st.hands := mj_private.set_slot(st.hands, seat, mj_private.arr(st.hands -> seat) || tile);
      return mj_private.settle_win(st, seat, false, st.pending->>'kind' = 'rob');
    end if;
  end loop;

  for i in 0..coalesce(jsonb_array_length(claims), 0) - 1 loop
    claim := claims->i;
    if claim->'response'->>'action' in ('kong', 'pong') then
      seat := (claim->>'seat')::int;
      n := case when claim->'response'->>'action' = 'kong' then 3 else 2 end;
      st.rivers := jsonb_set(st.rivers, array[from_seat::text], mj_private.remove_last_json(st.rivers->from_seat, tile), true);
      hand := mj_private.arr(st.hands -> seat);
      taken := array[tile];
      for k in 1..n loop
        hand := mj_private.remove_n(hand, tile, 1);
        taken := taken || tile;
      end loop;
      st.hands := mj_private.set_slot(st.hands, seat, hand);
      meld := jsonb_build_object('type', claim->'response'->>'action', 'concealed', false, 'added', false, 'tiles', to_jsonb(mj_private.sort_tiles(taken)));
      st.melds := jsonb_set(st.melds, array[seat::text], coalesce(st.melds->seat, '[]'::jsonb) || jsonb_build_array(meld), true);
      st := mj_private.add_event(st, jsonb_build_object('type', claim->'response'->>'action', 'seat', seat, 'tiles', meld->'tiles'));
      st.current_turn := seat;
      st.pending := null;
      st.last_discard := null;
      st.drawn_tile := null;
      st.kong_draw := false;
      if claim->'response'->>'action' = 'kong' then
        return mj_private.give_draw(st, seat, true);
      end if;
      st.phase := 'discard';
      return st;
    end if;
  end loop;

  for i in 0..coalesce(jsonb_array_length(claims), 0) - 1 loop
    claim := claims->i;
    if claim->'response'->>'action' = 'chi' then
      seat := (claim->>'seat')::int;
      st.rivers := jsonb_set(st.rivers, array[from_seat::text], mj_private.remove_last_json(st.rivers->from_seat, tile), true);
      hand := mj_private.arr(st.hands -> seat);
      taken := array[tile];
      for code in select value from jsonb_array_elements_text(claim->'response'->'tiles') loop
        hand := mj_private.remove_n(hand, code, 1);
        taken := taken || code;
      end loop;
      st.hands := mj_private.set_slot(st.hands, seat, hand);
      meld := jsonb_build_object('type', 'chi', 'concealed', false, 'added', false, 'tiles', to_jsonb(mj_private.sort_tiles(taken)));
      st.melds := jsonb_set(st.melds, array[seat::text], coalesce(st.melds->seat, '[]'::jsonb) || jsonb_build_array(meld), true);
      st := mj_private.add_event(st, jsonb_build_object('type', 'chi', 'seat', seat, 'tiles', meld->'tiles'));
      st.current_turn := seat;
      st.pending := null;
      st.last_discard := null;
      st.drawn_tile := null;
      st.kong_draw := false;
      st.phase := 'discard';
      return st;
    end if;
  end loop;

  if st.pending->>'kind' = 'rob' then
    seat := from_seat;
    hand := mj_private.remove_n(mj_private.arr(st.hands -> seat), tile, 1);
    st.hands := mj_private.set_slot(st.hands, seat, hand);
    meld := st.melds -> seat -> (st.pending->>'meldIndex')::int;
    meld := jsonb_set(meld, '{tiles}', to_jsonb(mj_private.sort_tiles(mj_private.arr(meld->'tiles') || tile)), true);
    meld := jsonb_set(meld, '{type}', '"kong"'::jsonb, true);
    meld := jsonb_set(meld, '{added}', 'true'::jsonb, true);
    meld := jsonb_set(meld, '{concealed}', 'false'::jsonb, true);
    st.melds := jsonb_set(st.melds, array[seat::text, st.pending->>'meldIndex'], meld, true);
    st := mj_private.add_event(st, jsonb_build_object('type', 'added_kong', 'seat', seat, 'tiles', meld->'tiles'));
    st.pending := null;
    return mj_private.give_draw(st, seat, true);
  end if;

  seat := (st.current_turn + 1) % 4;
  st.pending := null;
  st.last_discard := null;
  if mj_private.live_count(st) <= 0 then
    st.phase := 'settlement';
    st.settlement := jsonb_build_object('kind', 'draw', 'winnerSeat', null, 'patternName', '流局', 'breakdown', '[]'::jsonb, 'rawFan', 0, 'scoredFan', 0, 'capped', false, 'deltas', '[0,0,0,0]'::jsonb, 'scores', (
      select coalesce(jsonb_agg(rp.score order by rp.seat), '[]'::jsonb) from public.room_players rp where rp.room_id = st.room_id
    ));
    return mj_private.add_event(st, jsonb_build_object('type', 'draw_game'));
  end if;
  return mj_private.give_draw(st, seat, false);
end;
$$;


create or replace function mj_private.claim_is_actionable(claim jsonb)
returns boolean
language sql
immutable
set search_path = pg_catalog, pg_temp
as $$
  select exists (
    select 1
    from jsonb_array_elements_text(coalesce(claim->'actions', '[]'::jsonb)) action
    where action in ('win', 'kong', 'pong', 'chi', 'win-low')
  );
$$;

create or replace function mj_private.auto_pass_inert_claims(st mj_private.game_states)
returns mj_private.game_states
language plpgsql
volatile
set search_path = pg_catalog, pg_temp
as $$
declare
  claims jsonb;
  i int;
  claim jsonb;
begin
  if st.pending is null then return st; end if;
  claims := st.pending->'claims';
  for i in 0..coalesce(jsonb_array_length(claims), 0) - 1 loop
    claim := claims->i;
    if (claim->'response' is null or claim->'response' = 'null'::jsonb or jsonb_typeof(claim->'response') <> 'object')
       and not mj_private.claim_is_actionable(claim) then
      claims := jsonb_set(claims, array[i::text, 'response'], jsonb_build_object('action', 'pass'), true);
    end if;
  end loop;
  st.pending := jsonb_set(st.pending, '{claims}', claims, true);
  return st;
end;
$$;

create or replace function mj_private.human_still_deciding(st mj_private.game_states)
returns boolean
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  claim jsonb;
begin
  if st.pending is null then return false; end if;
  for claim in select value from jsonb_array_elements(coalesce(st.pending->'claims', '[]'::jsonb)) loop
    if (claim->'response' is null or claim->'response' = 'null'::jsonb or jsonb_typeof(claim->'response') <> 'object')
       and mj_private.claim_is_actionable(claim)
       and exists (
         select 1 from public.room_players rp
         where rp.room_id = st.room_id
           and rp.seat = (claim->>'seat')::int
           and coalesce(rp.is_ai, false) = false
       )
    then
      return true;
    end if;
  end loop;
  return false;
end;
$$;

create or replace function mj_private.resolve_pending(st mj_private.game_states)
returns mj_private.game_states
language plpgsql
volatile
set search_path = pg_catalog, pg_temp
as $$
declare
  claims jsonb;
  i int;
  claim jsonb;
  best int := 0;
  possible int;
  action text;
  show_short boolean;
begin
  if st.pending is null or st.phase = 'settlement' then return st; end if;
  -- 冇得食嘅座位即刻當過；但人類仲未作答（或未逾時 pass_claim）就唔好結算。
  st := mj_private.auto_pass_inert_claims(st);
  if mj_private.human_still_deciding(st) then
    return st;
  end if;
  claims := st.pending->'claims';
  for i in 0..coalesce(jsonb_array_length(claims), 0) - 1 loop
    claim := claims->i;
    if claim->'response' is not null and claim->>'response' is not null and claim->'response' <> 'null'::jsonb then
      best := greatest(best, mj_private.action_rank(claim->'response'->>'action'));
      continue;
    end if;
    select coalesce(max(mj_private.action_rank(value)), 0) into possible
    from jsonb_array_elements_text(coalesce(claim->'actions', '[]'::jsonb)) value
    where value <> 'win-low';
    show_short := coalesce(claim->'actions', '[]'::jsonb) @> '["win-low"]'::jsonb and best = 0 and possible = 0;
    if possible > best or show_short then
      return st;
    end if;
    claims := jsonb_set(claims, array[i::text, 'response'], jsonb_build_object('action', 'pass'), true);
    st.pending := jsonb_set(st.pending, '{claims}', claims, true);
  end loop;
  return mj_private.finish_claims(st);
end;
$$;
create or replace function mj_private.do_discard(st mj_private.game_states, p_seat int, p_tile text)
returns mj_private.game_states
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  hand text[];
begin
  if st.phase <> 'discard' or st.current_turn <> p_seat then
    raise exception '而家唔係你出牌';
  end if;
  if p_tile is null or mj_private.is_flower(p_tile) then
    raise exception '唔可以打呢隻牌';
  end if;
  hand := mj_private.arr(st.hands -> p_seat);
  if (select count(*) from unnest(hand) u where u = p_tile) < 1 then
    raise exception '手牌冇呢隻';
  end if;
  hand := mj_private.remove_n(hand, p_tile, 1);
  st.hands := mj_private.set_slot(st.hands, p_seat, hand);
  st.rivers := jsonb_set(st.rivers, array[p_seat::text], coalesce(st.rivers->p_seat, '[]'::jsonb) || jsonb_build_array(p_tile), true);
  st.last_discard := jsonb_build_object('seat', p_seat, 'tile', p_tile);
  st.drawn_tile := null;
  st.phase := 'claim';
  st.pending := jsonb_build_object(
    'kind', 'discard',
    'tile', p_tile,
    'fromSeat', p_seat,
    'meldIndex', null,
    'claims', mj_private.build_claims(st, p_seat, p_tile, 'discard')
  );
  st := mj_private.add_event(st, jsonb_build_object('type', 'discard', 'seat', p_seat, 'tile', p_tile, 'label', mj_private.tile_label(p_tile)));
  return mj_private.resolve_pending(st);
end;
$$;

create or replace function mj_private.answer_claim(st mj_private.game_states, p_seat int, p_action text, p_tiles jsonb)
returns mj_private.game_states
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  claims jsonb;
  i int;
  claim jsonb;
  found boolean := false;
begin
  if st.pending is null or st.phase not in ('claim', 'rob') then
    raise exception '而家冇牌可以食';
  end if;
  claims := st.pending->'claims';
  for i in 0..coalesce(jsonb_array_length(claims), 0) - 1 loop
    claim := claims->i;
    if (claim->>'seat')::int <> p_seat then continue; end if;
    if claim->'response' is not null and claim->'response' <> 'null'::jsonb and claim->>'response' is not null then
      raise exception '你已經應過';
    end if;
    if p_action <> 'pass' and not coalesce(claim->'actions', '[]'::jsonb) @> jsonb_build_array(p_action) then
      raise exception '未夠番';
    end if;
    if p_action = 'chi' then
      if not exists (
        select 1 from jsonb_array_elements(coalesce(claim->'chiCombos', '[]'::jsonb)) combo
        where combo->'tiles' @> p_tiles and p_tiles @> combo->'tiles'
      ) then
        raise exception '上牌組合唔啱';
      end if;
    end if;
    claims := jsonb_set(claims, array[i::text, 'response'], jsonb_build_object('action', p_action, 'tiles', coalesce(p_tiles, '[]'::jsonb)), true);
    found := true;
    exit;
  end loop;
  if not found then
    raise exception '你唔使應呢隻牌';
  end if;
  st.pending := jsonb_set(st.pending, '{claims}', claims, true);
  return mj_private.resolve_pending(st);
end;
$$;

drop function if exists mj_private.pick_discard(text[]);

create or replace function mj_private.tile_is_suit(t text)
returns boolean
language sql
immutable
set search_path = pg_catalog, pg_temp
as $$
  select t ~ '^[1-9][wts]$';
$$;

create or replace function mj_private.tile_is_honor(t text)
returns boolean
language sql
immutable
set search_path = pg_catalog, pg_temp
as $$
  select t in ('E', 'S', 'W', 'N', 'Z', 'F', 'B');
$$;

create or replace function mj_private.river_has(st mj_private.game_states, p_seat int, p_tile text)
returns boolean
language sql
stable
set search_path = pg_catalog, pg_temp
as $$
  select exists (
    select 1 from jsonb_array_elements_text(coalesce(st.rivers->p_seat, '[]'::jsonb)) t
    where t = p_tile
  );
$$;

create or replace function mj_private.flush_suit(melds jsonb)
returns text
language plpgsql
immutable
set search_path = pg_catalog, pg_temp
as $$
declare
  meld jsonb;
  code text;
  w int := 0; t int := 0; s int := 0; honor int := 0; total int := 0;
  suit text;
begin
  if melds is null then return null; end if;
  for meld in select value from jsonb_array_elements(melds) loop
    total := total + 1;
    code := coalesce((mj_private.arr(meld->'tiles'))[1], '');
    if mj_private.tile_is_suit(code) then
      if right(code, 1) = 'w' then w := w + 1;
      elsif right(code, 1) = 't' then t := t + 1;
      else s := s + 1; end if;
    elsif mj_private.tile_is_honor(code) then
      honor := honor + 1;
    end if;
  end loop;
  if total < 2 then return null; end if;
  if w > 0 and t = 0 and s = 0 then return 'w'; end if;
  if t > 0 and w = 0 and s = 0 then return 't'; end if;
  if s > 0 and w = 0 and t = 0 then return 's'; end if;
  return null;
end;
$$;

create or replace function mj_private.deal_in_danger(st mj_private.game_states, p_seat int, p_tile text)
returns int
language plpgsql
stable
set search_path = pg_catalog, pg_temp
as $$
declare
  other int;
  melds jsonb;
  waiting boolean;
  direction text;
  danger int := 0;
  mixed boolean;
begin
  for other in 0..3 loop
    if other = p_seat then continue; end if;
    if mj_private.river_has(st, other, p_tile) then continue; end if;
    melds := coalesce(st.melds->other, '[]'::jsonb);
    waiting := jsonb_array_length(melds) >= 3;
    direction := mj_private.flush_suit(melds);
    mixed := direction is not null and exists (
      select 1 from jsonb_array_elements(melds) meld
      where mj_private.tile_is_honor(coalesce((mj_private.arr(meld->'tiles'))[1], ''))
    );
    if direction is not null and (waiting or jsonb_array_length(melds) >= 2) then
      if mj_private.tile_is_suit(p_tile) and right(p_tile, 1) = direction then
        danger := greatest(danger, case when waiting then 100 else 70 end);
      elsif mj_private.tile_is_honor(p_tile) and mixed then
        danger := greatest(danger, case when waiting then 55 else 30 end);
      end if;
    elsif waiting then
      if mj_private.tile_is_honor(p_tile) or p_tile in ('1w','9w','1t','9t','1s','9s') then
        danger := greatest(danger, 45);
      else
        danger := greatest(danger, 25);
      end if;
    end if;
  end loop;
  return danger;
end;
$$;

create or replace function mj_private.chi_in_danger(st mj_private.game_states, p_seat int, p_tile text)
returns int
language plpgsql
stable
set search_path = pg_catalog, pg_temp
as $$
declare
  nxt int;
  val int;
  suit text;
  danger int;
  direction text;
  next_melds jsonb;
begin
  if not mj_private.tile_is_suit(p_tile) then return 0; end if;
  nxt := (p_seat + 1) % 4;
  val := left(p_tile, 1)::int;
  suit := right(p_tile, 1);
  danger := case when val between 3 and 7 then 18 else 8 end;
  if mj_private.river_has(st, nxt, p_tile) then
    danger := greatest(4, danger - 12);
  end if;
  next_melds := coalesce(st.melds->nxt, '[]'::jsonb);
  direction := mj_private.flush_suit(next_melds);
  if direction = suit then
    danger := danger + 30;
  elsif exists (
    select 1 from jsonb_array_elements(next_melds) meld
    where mj_private.tile_is_suit(coalesce((mj_private.arr(meld->'tiles'))[1], ''))
      and right(coalesce((mj_private.arr(meld->'tiles'))[1], ''), 1) = suit
  ) then
    danger := danger + 16;
  end if;
  return danger;
end;
$$;

-- t125：電腦揀主花色留起、番子追混一色（無得碰先打走），棄牌同食牌取捨對齊本機 js/ai.js。
-- 未夠起糊仍然不食（ai_self／build_claims 已用 calculate_score）。
-- 無改表結構，唔好對活躍專案執行呢份遷移，除非李主任之後批准部署。

create or replace function mj_private.has_neighbor(hand text[], p_tile text, dist int)
returns boolean
language sql
immutable
set search_path = pg_catalog, pg_temp
as $$
  select mj_private.tile_is_suit(p_tile) and exists (
    select 1 from unnest(hand) u
    where mj_private.tile_is_suit(u)
      and right(u, 1) = right(p_tile, 1)
      and left(u, 1)::int = left(p_tile, 1)::int + dist
  );
$$;

create or replace function mj_private.main_suit(hand text[], melds jsonb)
returns text
language plpgsql
immutable
set search_path = pg_catalog, pg_temp
as $$
declare
  tile text;
  meld jsonb;
  code text;
  w int := 0; tcnt int := 0; s int := 0;
  sw int := 0; st int := 0; ss int := 0;
  meld_w boolean := false; meld_t boolean := false; meld_s boolean := false;
  meld_n int := 0;
  cnt int;
begin
  if hand is not null then
    foreach tile in array hand loop
      if not mj_private.tile_is_suit(tile) then continue; end if;
      if right(tile, 1) = 'w' then w := w + 1;
      elsif right(tile, 1) = 't' then tcnt := tcnt + 1;
      else s := s + 1; end if;
    end loop;
    foreach tile in array hand loop
      if not mj_private.tile_is_suit(tile) then continue; end if;
      select count(*) into cnt from unnest(hand) u where u = tile;
      if cnt >= 2 then
        if right(tile, 1) = 'w' then sw := sw + 2;
        elsif right(tile, 1) = 't' then st := st + 2;
        else ss := ss + 2; end if;
      end if;
      if mj_private.has_neighbor(hand, tile, 1) or mj_private.has_neighbor(hand, tile, -1) then
        if right(tile, 1) = 'w' then sw := sw + 1;
        elsif right(tile, 1) = 't' then st := st + 1;
        else ss := ss + 1; end if;
      end if;
    end loop;
  end if;
  if melds is not null then
    for meld in select value from jsonb_array_elements(melds) loop
      foreach tile in array mj_private.arr(meld->'tiles') loop
        if not mj_private.tile_is_suit(tile) then continue; end if;
        if right(tile, 1) = 'w' then
          w := w + 1; meld_w := true;
        elsif right(tile, 1) = 't' then
          tcnt := tcnt + 1; meld_t := true;
        else
          s := s + 1; meld_s := true;
        end if;
      end loop;
    end loop;
  end if;
  if meld_w then meld_n := meld_n + 1; end if;
  if meld_t then meld_n := meld_n + 1; end if;
  if meld_s then meld_n := meld_n + 1; end if;
  if meld_n = 1 then
    if meld_w then return 'w'; end if;
    if meld_t then return 't'; end if;
    return 's';
  end if;
  if w > tcnt and w > s then return 'w'; end if;
  if tcnt > w and tcnt > s then return 't'; end if;
  if s > w and s > tcnt then return 's'; end if;
  -- 同票：先搭子，再萬、筒、索
  if w >= tcnt and w >= s then
    if sw >= st and sw >= ss then return 'w'; end if;
  end if;
  if tcnt >= w and tcnt >= s and st >= ss then return 't'; end if;
  if s >= w and s >= tcnt then return 's'; end if;
  if w >= tcnt and w >= s then return 'w'; end if;
  if tcnt >= s then return 't'; end if;
  return 's';
end;
$$;

create or replace function mj_private.visible_count(st mj_private.game_states, p_tile text)
returns int
language plpgsql
stable
set search_path = pg_catalog, pg_temp
as $$
declare
  n int := 0;
  seat int;
  meld jsonb;
begin
  for seat in 0..3 loop
    select n + count(*) into n
    from jsonb_array_elements_text(coalesce(st.rivers->seat, '[]'::jsonb)) u
    where u = p_tile;
    for meld in select value from jsonb_array_elements(coalesce(st.melds->seat, '[]'::jsonb)) loop
      select n + count(*) into n
      from unnest(mj_private.arr(meld->'tiles')) u
      where u = p_tile;
    end loop;
  end loop;
  return n;
end;
$$;

create or replace function mj_private.honor_should_keep(st mj_private.game_states, p_seat int, p_tile text)
returns boolean
language plpgsql
stable
set search_path = pg_catalog, pg_temp
as $$
declare
  inhand int;
  hand text[];
begin
  if not mj_private.tile_is_honor(p_tile) then return false; end if;
  hand := mj_private.arr(st.hands -> p_seat);
  select count(*) into inhand from unnest(hand) u where u = p_tile;
  if inhand >= 2 then return true; end if;
  return mj_private.visible_count(st, p_tile) <= 1;
end;
$$;

create or replace function mj_private.would_break_run(hand text[], p_tile text)
returns boolean
language plpgsql
immutable
set search_path = pg_catalog, pg_temp
as $$
declare
  cnt int;
begin
  if not mj_private.tile_is_suit(p_tile) then return false; end if;
  select count(*) into cnt from unnest(hand) u where u = p_tile;
  if cnt <> 2 then return false; end if;
  return mj_private.has_neighbor(hand, p_tile, -1) and mj_private.has_neighbor(hand, p_tile, 1);
end;
$$;

create or replace function mj_private.normalize_ai_level(p_level text)
returns text
language sql
immutable
set search_path = pg_catalog, pg_temp
as $$
  select case when p_level in ('魚腩', '雀神') then p_level else '正常' end;
$$;

create or replace function mj_private.pick_discard(st mj_private.game_states, p_seat int)
returns text
language plpgsql
volatile
set search_path = pg_catalog, pg_temp
as $$
declare
  hand text[];
  tile text;
  best text;
  best_score int := -100000;
  score int;
  cnt int;
  main text;
  adjacent boolean;
  gap boolean;
  is_main boolean;
  left_off int;
  my_melds jsonb;
  room public.rooms%rowtype;
  level text := '正常';
  visit int;
  vis int;
  val int;
  other int;
  waiting boolean;
begin
  hand := mj_private.arr(st.hands -> p_seat);
  my_melds := coalesce(st.melds->p_seat, '[]'::jsonb);
  main := mj_private.main_suit(hand, my_melds);
  select * into room from public.rooms where id = st.room_id;
  level := mj_private.normalize_ai_level(room.ai_level);
  visit := coalesce(jsonb_array_length(coalesce(st.rivers->p_seat, '[]'::jsonb)), 0) + 1;

  foreach tile in array hand loop
    if mj_private.is_flower(tile) then continue; end if;
    select count(*) into cnt from unnest(hand) u where u = tile;
    if level = '魚腩' then
      score := floor(random() * 80)::int;
      if cnt >= 3 then score := score - 20;
      elsif cnt = 2 then score := score - 8; end if;
      if mj_private.has_neighbor(hand, tile, 1) or mj_private.has_neighbor(hand, tile, -1) then
        score := score - 6;
      else
        score := score + 12;
      end if;
    elsif level = '雀神' then
      score := floor(random() * 4)::int;
      -- 後期有人明顯聽牌就優先打安全牌，避免出銃。
      waiting := false;
      for other in 0..3 loop
        if other = p_seat then continue; end if;
        if jsonb_array_length(coalesce(st.melds->other, '[]'::jsonb)) >= 3 then
          waiting := true;
        end if;
      end loop;
      if visit >= 13 and waiting then
        score := 0;
        for other in 0..3 loop
          if other = p_seat then continue; end if;
          if jsonb_array_length(coalesce(st.melds->other, '[]'::jsonb)) >= 3
             and mj_private.river_has(st, other, tile) then
            score := score + 200;
          end if;
        end loop;
        vis := mj_private.visible_count(st, tile);
        if vis >= 3 then score := score + 150; end if;
        if mj_private.tile_is_honor(tile) and vis between 1 and 2 then score := score + 80; end if;
        score := score - mj_private.deal_in_danger(st, p_seat, tile);
        -- 轉成「愈高愈想打」：安全分愈高 score 愈大
      else
        if mj_private.tile_is_honor(tile) then
          if not mj_private.honor_should_keep(st, p_seat, tile) then
            score := score + 95;
          elsif cnt >= 2 then
            score := score - 100;
          elsif visit <= 5 then
            score := score + 88;
          else
            score := score + 70;
          end if;
        elsif mj_private.tile_is_suit(tile) then
          adjacent := mj_private.has_neighbor(hand, tile, 1) or mj_private.has_neighbor(hand, tile, -1);
          is_main := right(tile, 1) = main;
          val := left(tile, 1)::int;
          if is_main then
            if cnt >= 2 or adjacent then score := score - 90; else score := score - 40; end if;
            if val in (1, 9) and not adjacent and visit <= 6 then score := score + 20; end if;
          else
            if val in (1, 9) and not adjacent and visit <= 6 then score := score + 85;
            else score := score + 70; end if;
          end if;
        end if;
        score := score - mj_private.deal_in_danger(st, p_seat, tile);
        score := score - mj_private.chi_in_danger(st, p_seat, tile);
      end if;
    else
      -- 正常：t125 主花色／混一色／計番
      score := floor(random() * 4)::int;
      if mj_private.tile_is_honor(tile) then
        if mj_private.honor_should_keep(st, p_seat, tile) then
          score := score + case when cnt >= 2 then -95 else -72 end;
        else
          score := score + 88;
        end if;
      elsif mj_private.tile_is_suit(tile) then
        adjacent := mj_private.has_neighbor(hand, tile, 1) or mj_private.has_neighbor(hand, tile, -1);
        gap := mj_private.has_neighbor(hand, tile, 2) or mj_private.has_neighbor(hand, tile, -2);
        is_main := right(tile, 1) = main;
        if is_main then
          if cnt >= 3 then score := score - 110;
          elsif cnt = 2 then score := score - 90;
          else score := score - 45; end if;
          if adjacent then score := score - 35;
          elsif gap then score := score - 16; end if;
          if left(tile, 1) in ('1', '9') and not adjacent then score := score + 8; end if;
        else
          if cnt >= 3 then score := score + 8;
          elsif cnt = 2 then score := score + 12;
          else score := score + 75; end if;
          if adjacent then score := score - 18;
          elsif gap then score := score - 6; end if;
          if left(tile, 1) in ('1', '9') and not adjacent then score := score + 8; end if;
        end if;
        select count(*) into left_off
        from unnest(hand) u
        where mj_private.tile_is_suit(u) and right(u, 1) <> main;
        if not is_main then
          left_off := greatest(0, left_off - 1);
          score := score + case when left_off <= 1 then 24 else 10 end;
        elsif left_off > 0 then
          score := score - 40;
        end if;
      end if;
      score := score - mj_private.deal_in_danger(st, p_seat, tile);
      score := score - mj_private.chi_in_danger(st, p_seat, tile);
    end if;
    if score > best_score then
      best_score := score;
      best := tile;
    end if;
  end loop;
  return best;
end;
$$;

create or replace function mj_private.ai_decide_claim(st mj_private.game_states, p_seat int, claim jsonb)
returns jsonb
language plpgsql
volatile
set search_path = pg_catalog, pg_temp
as $$
declare
  actions jsonb;
  tile text;
  hand text[];
  main text;
  combo jsonb;
  room public.rooms%rowtype;
  level text := '正常';
  visit int;
  waiting boolean := false;
  other int;
begin
  actions := coalesce(claim->'actions', '[]'::jsonb);
  -- 食糊優先；未夠起糊只有 win-low，唔會當贏。夠番就截糊。
  if actions @> '["win"]'::jsonb then
    return jsonb_build_object('action', 'win', 'tiles', '[]'::jsonb);
  end if;
  tile := coalesce(st.pending->>'tile', st.last_discard->>'tile');
  hand := mj_private.arr(st.hands -> p_seat);
  main := mj_private.main_suit(hand, coalesce(st.melds->p_seat, '[]'::jsonb));
  select * into room from public.rooms where id = st.room_id;
  level := mj_private.normalize_ai_level(room.ai_level);
  visit := coalesce(jsonb_array_length(coalesce(st.rivers->p_seat, '[]'::jsonb)), 0) + 1;
  for other in 0..3 loop
    if other <> p_seat and jsonb_array_length(coalesce(st.melds->other, '[]'::jsonb)) >= 3 then
      waiting := true;
    end if;
  end loop;

  if level = '魚腩' then
    if actions @> '["kong"]'::jsonb and mj_private.tile_is_honor(tile) and random() < 0.4 then
      return jsonb_build_object('action', 'kong', 'tiles', '[]'::jsonb);
    end if;
    if actions @> '["pong"]'::jsonb and random() < 0.22 then
      return jsonb_build_object('action', 'pong', 'tiles', '[]'::jsonb);
    end if;
    if actions @> '["chi"]'::jsonb and random() < 0.12 then
      combo := claim->'chiCombos'->0;
      if combo is not null then
        return jsonb_build_object('action', 'chi', 'tiles', coalesce(combo->'tiles', '[]'::jsonb));
      end if;
    end if;
    return jsonb_build_object('action', 'pass', 'tiles', '[]'::jsonb);
  end if;

  if level = '雀神' and visit >= 13 and waiting then
    return jsonb_build_object('action', 'pass', 'tiles', '[]'::jsonb);
  end if;

  if actions @> '["kong"]'::jsonb and (
    mj_private.tile_is_honor(tile) or (mj_private.tile_is_suit(tile) and right(tile, 1) = main)
  ) then
    return jsonb_build_object('action', 'kong', 'tiles', '[]'::jsonb);
  end if;
  if actions @> '["pong"]'::jsonb then
    if mj_private.tile_is_honor(tile) then
      return jsonb_build_object('action', 'pong', 'tiles', '[]'::jsonb);
    end if;
    if mj_private.tile_is_suit(tile) and right(tile, 1) = main then
      if mj_private.would_break_run(hand, tile) then
        if random() < 0.22 then
          return jsonb_build_object('action', 'pong', 'tiles', '[]'::jsonb);
        end if;
      elsif random() < 0.9 then
        return jsonb_build_object('action', 'pong', 'tiles', '[]'::jsonb);
      end if;
    end if;
  end if;
  if actions @> '["chi"]'::jsonb and mj_private.tile_is_suit(tile) and right(tile, 1) = main then
    combo := claim->'chiCombos'->0;
    if combo is not null and random() < 0.85 then
      return jsonb_build_object('action', 'chi', 'tiles', coalesce(combo->'tiles', '[]'::jsonb));
    end if;
  end if;
  return jsonb_build_object('action', 'pass', 'tiles', '[]'::jsonb);
end;
$$;

create or replace function mj_private.ai_self(st mj_private.game_states, p_seat int)
returns mj_private.game_states
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  room public.rooms%rowtype;
  hand text[];
  fan jsonb;
  score jsonb;
  tile text;
  cnt int;
  meld jsonb;
  idx int := 0;
begin
  select * into room from public.rooms where id = st.room_id;
  hand := mj_private.arr(st.hands -> p_seat);
  fan := mj_private.score_hand(hand, coalesce(st.melds -> p_seat, '[]'::jsonb), mj_private.hand_context(st, p_seat, true, false));
  score := mj_private.calculate_score(coalesce((fan->>'totalFan')::int, 0), true, p_seat = room.dealer_seat, room.min_fan, room.max_fan);
  if coalesce((fan->>'win')::boolean, false) and coalesce((score->>'legal')::boolean, false) then
    return mj_private.settle_win(st, p_seat, true, false);
  end if;
  foreach tile in array (select coalesce(array_agg(distinct u), '{}'::text[]) from unnest(hand) u) loop
    select count(*) into cnt from unnest(hand) u where u = tile;
    if cnt >= 4 and random() < 0.9 then
      hand := mj_private.remove_n(hand, tile, 4);
      st.hands := mj_private.set_slot(st.hands, p_seat, hand);
      st.melds := jsonb_set(st.melds, array[p_seat::text], coalesce(st.melds->p_seat, '[]'::jsonb) || jsonb_build_array(jsonb_build_object(
        'type', 'kong', 'concealed', true, 'added', false, 'tiles', to_jsonb(array[tile, tile, tile, tile])
      )), true);
      st := mj_private.add_event(st, jsonb_build_object('type', 'concealed_kong', 'seat', p_seat));
      return mj_private.give_draw(st, p_seat, true);
    end if;
  end loop;
  for meld in select value from jsonb_array_elements(coalesce(st.melds -> p_seat, '[]'::jsonb)) loop
    if meld->>'type' = 'pong' and (select count(*) from unnest(hand) u where u = (mj_private.arr(meld->'tiles'))[1]) >= 1 and random() < 0.7 then
      tile := (mj_private.arr(meld->'tiles'))[1];
      st.phase := 'rob';
      st.pending := jsonb_build_object(
        'kind', 'rob', 'tile', tile, 'fromSeat', p_seat, 'meldIndex', idx,
        'claims', mj_private.build_claims(st, p_seat, tile, 'rob')
      );
      st := mj_private.add_event(st, jsonb_build_object('type', 'added_kong_offer', 'seat', p_seat, 'tile', tile, 'label', mj_private.tile_label(tile)));
      return mj_private.resolve_pending(st);
    end if;
    idx := idx + 1;
  end loop;
  tile := mj_private.pick_discard(st, p_seat);
  if tile is null then
    raise exception '電腦冇牌可打';
  end if;
  return mj_private.do_discard(st, p_seat, tile);
end;
$$;

create or replace function mj_private.try_step(p_room uuid)
returns boolean
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  st mj_private.game_states%rowtype;
  claims jsonb;
  i int;
  claim jsonb;
  best int := 0;
  possible int;
  show_short boolean;
  seat int;
  is_ai boolean;
  blocker int := null;
  decision jsonb;
begin
  st := mj_private.load_state(p_room);
  if st.phase = 'discard' then
    select rp.is_ai into is_ai from public.room_players rp where rp.room_id = p_room and rp.seat = st.current_turn;
    if coalesce(is_ai, false) = false then return false; end if;
    st := mj_private.ai_self(st, st.current_turn);
  elsif st.phase in ('claim', 'rob') and st.pending is not null then
    claims := st.pending->'claims';
    for i in 0..coalesce(jsonb_array_length(claims), 0) - 1 loop
      claim := claims->i;
      if claim->'response' is not null and jsonb_typeof(claim->'response') = 'object' then
        best := greatest(best, mj_private.action_rank(claim->'response'->>'action'));
        continue;
      end if;
      select coalesce(max(mj_private.action_rank(value)), 0) into possible
      from jsonb_array_elements_text(coalesce(claim->'actions', '[]'::jsonb)) value
      where value <> 'win-low';
      show_short := coalesce(claim->'actions', '[]'::jsonb) @> '["win-low"]'::jsonb and best = 0 and possible = 0;
      if possible > best or show_short then
        blocker := (claim->>'seat')::int;
        exit;
      end if;
    end loop;
    if blocker is null then
      st := mj_private.resolve_pending(st);
    else
      select rp.is_ai into is_ai from public.room_players rp where rp.room_id = p_room and rp.seat = blocker;
      if coalesce(is_ai, false) = false then return false; end if;
      claim := null;
      for i in 0..jsonb_array_length(claims) - 1 loop
        if (claims->i->>'seat')::int = blocker then claim := claims->i; end if;
      end loop;
      decision := mj_private.ai_decide_claim(st, blocker, claim);
      st := mj_private.answer_claim(
        st,
        blocker,
        decision->>'action',
        coalesce(decision->'tiles', '[]'::jsonb)
      );
    end if;
  else
    return false;
  end if;
  -- 人類考慮窗未完：先存 AI 已作嘅答，但唔好繼續自動結算或摸牌。
  if st.phase in ('claim', 'rob') and mj_private.human_still_deciding(st) then
    st.version := st.version + 1;
    perform mj_private.save_state(st);
    return false;
  end if;
  st.version := st.version + 1;
  perform mj_private.save_state(st);
  return st.phase in ('discard', 'claim', 'rob');
end;
$$;

create or replace function mj_private.autoplay(p_room uuid)
returns void
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  i int;
begin
  for i in 1..80 loop
    exit when not mj_private.try_step(p_room);
  end loop;
end;
$$;

create or replace function mj_private.strip_flowers(st mj_private.game_states, p_seat int)
returns mj_private.game_states
language plpgsql
volatile
set search_path = pg_catalog, pg_temp
as $$
declare
  hand text[];
  i int;
  tile text;
  guard int := 0;
begin
  loop
    guard := guard + 1;
    if guard > 20 then exit; end if;
    hand := mj_private.arr(st.hands -> p_seat);
    i := 0;
    tile := null;
    if cardinality(hand) > 0 then
      for i in 1..cardinality(hand) loop
        if mj_private.is_flower(hand[i]) then
          tile := hand[i];
          exit;
        end if;
      end loop;
    end if;
    exit when tile is null;
    hand := mj_private.remove_n(hand, tile, 1);
    st.flowers := jsonb_set(st.flowers, array[p_seat::text], coalesce(st.flowers->p_seat, '[]'::jsonb) || jsonb_build_array(tile), true);
    st := mj_private.add_event(st, jsonb_build_object('type', 'flower', 'seat', p_seat, 'tile', tile));
    st := mj_private.pull_tile(st, true);
    if st.drawn_tile is null then
      st.phase := 'settlement';
      return st;
    end if;
    hand := hand || st.drawn_tile;
    st.hands := mj_private.set_slot(st.hands, p_seat, hand);
    st.drawn_tile := null;
  end loop;
  st.hands := mj_private.set_slot(st.hands, p_seat, mj_private.sort_tiles(mj_private.arr(st.hands -> p_seat)));
  return st;
end;
$$;

create or replace function mj_private.deal(st mj_private.game_states, with_flowers boolean, dealer int)
returns mj_private.game_states
language plpgsql
volatile
set search_path = pg_catalog, pg_temp
as $$
declare
  wall text[];
  hands jsonb := '[[],[],[],[]]'::jsonb;
  seat int;
  round int;
  tile text;
  d1 int;
  d2 int;
  d3 int;
begin
  st.phase := 'dealing';
  wall := mj_private.fresh_wall(with_flowers);
  for round in 1..13 loop
    for seat in 0..3 loop
      tile := wall[1];
      wall := coalesce(wall[2:cardinality(wall)], '{}'::text[]);
      hands := mj_private.set_slot(hands, seat, mj_private.arr(hands -> seat) || tile);
    end loop;
  end loop;
  st.wall := wall;
  st.dead_reserve := 0;
  st.hands := hands;
  st.melds := '[[],[],[],[]]'::jsonb;
  st.rivers := '[[],[],[],[]]'::jsonb;
  st.flowers := '[[],[],[],[]]'::jsonb;
  st.pending := null;
  st.settlement := null;
  st.last_discard := null;
  st.kong_draw := false;
  st.drew_last_live := false;
  st.drawn_tile := null;
  st.current_turn := dealer;
  for seat in 0..3 loop
    st := mj_private.strip_flowers(st, seat);
    if st.phase = 'settlement' then return st; end if;
  end loop;
  d1 := 1 + floor(random() * 6)::int;
  d2 := 1 + floor(random() * 6)::int;
  d3 := 1 + floor(random() * 6)::int;
  st.dice := array[d1, d2, d3];
  st.phase := 'dice';
  st := mj_private.add_event(st, jsonb_build_object('type', 'dice', 'dice', to_jsonb(st.dice)));
  return mj_private.give_draw(st, dealer, false);
end;
$$;
create or replace function mj_private.player_json(p_room uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  result jsonb := '[]'::jsonb;
  s int;
  rp public.room_players%rowtype;
begin
  for s in 0..3 loop
    select * into rp from public.room_players where room_id = p_room and seat = s;
    if rp.id is null then
      result := result || jsonb_build_array(jsonb_build_object(
        'seat', s, 'name', '等待真人', 'avatar', '', 'isAi', false, 'isEmpty', true,
        'ready', false, 'score', 1000, 'connected', true
      ));
    else
      result := result || jsonb_build_array(jsonb_build_object(
        'seat', s,
        'name', rp.display_name,
        'avatar', rp.avatar,
        'isAi', rp.is_ai,
        'isEmpty', false,
        'ready', rp.is_ready,
        'score', rp.score,
        'connected', rp.is_ai or rp.last_seen > now() - interval '45 seconds'
      ));
    end if;
  end loop;
  return result;
end;
$$;

create or replace function mj_private.build_view(p_room uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  uid uuid;
  room public.rooms%rowtype;
  st mj_private.game_states%rowtype;
  seat int;
  s int;
  players jsonb;
  scores jsonb := '[1000,1000,1000,1000]'::jsonb;
  hand text[];
  fan jsonb;
  score jsonb;
  actions jsonb;
  kongs jsonb := '[]'::jsonb;
  added jsonb := '[]'::jsonb;
  meld jsonb;
  code text;
  cnt int;
  claims jsonb;
  i int;
  mine jsonb;
  melds jsonb := '[[],[],[],[]]'::jsonb;
  slot jsonb;
  m jsonb;
  self_actions jsonb;
  claim_view jsonb := null;
begin
  uid := mj_private.require_user();
  select * into room from public.rooms where id = p_room;
  if room.id is null then raise exception '找不到房間'; end if;
  seat := mj_private.my_seat(p_room);
  if seat is null then raise exception '你唔喺呢間房'; end if;
  players := mj_private.player_json(p_room);
  for s in 0..3 loop
    scores := jsonb_set(scores, array[s::text], coalesce(players->s->'score', '1000'::jsonb), true);
  end loop;
  select * into st from mj_private.game_states where room_id = p_room;
  if st.room_id is null then
    return jsonb_build_object(
      'roomId', room.id, 'code', room.code, 'status', room.status, 'mySeat', seat,
      'amHost', room.host_id = uid, 'rules', jsonb_build_object('minFan', room.min_fan, 'maxFan', room.max_fan, 'includeFlowers', room.include_flowers, 'aiLevel', coalesce(room.ai_level, '正常')),
      'dealerSeat', room.dealer_seat, 'roundWind', room.round_wind, 'roundNumber', room.round_number,
      'scores', scores, 'players', players, 'phase', 'waiting', 'currentTurn', 0,
      'dice', jsonb_build_array(1, 1, 1), 'tilesLeft', 0, 'handCounts', jsonb_build_array(0, 0, 0, 0),
      'myHand', '[]'::jsonb, 'drawnTile', null, 'melds', '[[],[],[],[]]'::jsonb,
      'rivers', '[[],[],[],[]]'::jsonb, 'flowers', '[[],[],[],[]]'::jsonb,
      'lastDiscard', null,
      'selfActions', jsonb_build_object('canWin', false, 'winBlocked', false, 'totalFan', 0, 'concealedKongs', '[]'::jsonb, 'addedKongs', '[]'::jsonb, 'canDiscard', false),
      'claim', null, 'settlement', null, 'version', 0, 'eventSeq', 0, 'recentEvents', '[]'::jsonb
    );
  end if;

  for s in 0..3 loop
    slot := '[]'::jsonb;
    for m in select value from jsonb_array_elements(coalesce(st.melds->s, '[]'::jsonb)) loop
      if coalesce((m->>'concealed')::boolean, false) and s <> seat then
        m := jsonb_set(m, '{tiles}', '[]'::jsonb, true);
      end if;
      slot := slot || jsonb_build_array(m);
    end loop;
    melds := jsonb_set(melds, array[s::text], slot, true);
  end loop;

  self_actions := jsonb_build_object('canWin', false, 'winBlocked', false, 'totalFan', 0, 'concealedKongs', '[]'::jsonb, 'addedKongs', '[]'::jsonb, 'canDiscard', false);
  if st.phase = 'discard' and st.current_turn = seat then
    hand := mj_private.arr(st.hands -> seat);
    fan := mj_private.score_hand(hand, coalesce(st.melds->seat, '[]'::jsonb), mj_private.hand_context(st, seat, true, false));
    score := mj_private.calculate_score(coalesce((fan->>'totalFan')::int, 0), true, seat = room.dealer_seat, room.min_fan, room.max_fan);
    for code in select u from unnest(hand) u group by u having count(*) >= 4 loop
      kongs := kongs || jsonb_build_array(jsonb_build_object('code', code));
    end loop;
    for meld in select value from jsonb_array_elements(coalesce(st.melds->seat, '[]'::jsonb)) loop
      if meld->>'type' = 'pong' then
        code := (mj_private.arr(meld->'tiles'))[1];
        select count(*) into cnt from unnest(hand) u where u = code;
        if cnt >= 1 then
          added := added || jsonb_build_array(jsonb_build_object('code', code));
        end if;
      end if;
    end loop;
    self_actions := jsonb_build_object(
      'canWin', coalesce((fan->>'win')::boolean, false) and coalesce((score->>'legal')::boolean, false),
      'winBlocked', coalesce((fan->>'win')::boolean, false) and not coalesce((score->>'legal')::boolean, false),
      'totalFan', coalesce((fan->>'totalFan')::int, 0),
      'patternName', coalesce(fan->>'patternName', ''),
      'concealedKongs', kongs,
      'addedKongs', added,
      'canDiscard', true
    );
  end if;

  if st.pending is not null then
    claims := st.pending->'claims';
    for i in 0..coalesce(jsonb_array_length(claims), 0) - 1 loop
      mine := claims->i;
      if (mine->>'seat')::int = seat and (mine->'response' is null or jsonb_typeof(mine->'response') = 'null')
         and jsonb_array_length(coalesce(mine->'actions', '[]'::jsonb)) > 0 then
        claim_view := jsonb_build_object(
          'kind', st.pending->>'kind',
          'fromSeat', (st.pending->>'fromSeat')::int,
          'actions', mine->'actions',
          'totalFan', coalesce((mine->>'totalFan')::int, 0),
          'patternName', coalesce(mine->>'patternName', ''),
          'chiCombos', coalesce(mine->'chiCombos', '[]'::jsonb)
        );
      end if;
    end loop;
  end if;

  return jsonb_build_object(
    'roomId', room.id,
    'code', room.code,
    'status', case when st.phase = 'settlement' then 'settlement' else 'playing' end,
    'mySeat', seat,
    'amHost', room.host_id = uid,
    'rules', jsonb_build_object('minFan', room.min_fan, 'maxFan', room.max_fan, 'includeFlowers', room.include_flowers, 'aiLevel', coalesce(room.ai_level, '正常')),
    'dealerSeat', room.dealer_seat,
    'roundWind', room.round_wind,
    'roundNumber', room.round_number,
    'scores', scores,
    'players', players,
    'phase', st.phase,
    'currentTurn', st.current_turn,
    'dice', to_jsonb(st.dice),
    'tilesLeft', mj_private.live_count(st),
    'handCounts', jsonb_build_array(
      coalesce(jsonb_array_length(st.hands->0), 0),
      coalesce(jsonb_array_length(st.hands->1), 0),
      coalesce(jsonb_array_length(st.hands->2), 0),
      coalesce(jsonb_array_length(st.hands->3), 0)
    ),
    'myHand', coalesce(st.hands->seat, '[]'::jsonb),
    'drawnTile', case when st.current_turn = seat then st.drawn_tile else null end,
    'melds', melds,
    'rivers', st.rivers,
    'flowers', st.flowers,
    'lastDiscard', st.last_discard,
    'selfActions', self_actions,
    'claim', claim_view,
    'settlement', st.settlement,
    'version', st.version,
    'eventSeq', st.event_seq,
    'recentEvents', st.recent_events
  );
end;
$$;

create or replace function mj_private.pack(p_room uuid, p_since int)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  view jsonb;
  events jsonb;
begin
  view := mj_private.build_view(p_room);
  select coalesce(jsonb_agg(e order by (e->>'seq')::int), '[]'::jsonb) into events
  from jsonb_array_elements(coalesce(view->'recentEvents', '[]'::jsonb)) e
  where (e->>'seq')::int > coalesce(p_since, 0);
  return jsonb_build_object('ok', true, 'view', view, 'events', events);
end;
$$;

create or replace function mj_private.clean_name(p_name text)
returns text
language plpgsql
immutable
set search_path = pg_catalog, pg_temp
as $$
declare
  trimmed text := trim(coalesce(p_name, ''));
begin
  if char_length(trimmed) < 1 or char_length(trimmed) > 12 then
    raise exception '暱稱要 1 至 12 個字';
  end if;
  return trimmed;
end;
$$;

create or replace function mj_private.create_room(
  p_min_fan int, p_max_fan int, p_include_flowers boolean, p_name text, p_avatar text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  uid uuid;
  code text;
  room_id uuid;
  i int;
begin
  uid := mj_private.require_user();
  if p_min_fan not in (0, 1, 2, 3) or p_max_fan not in (5, 8, 10, 13) or p_max_fan < p_min_fan then
    raise exception '番數規則唔啱';
  end if;
  if char_length(coalesce(p_avatar, '')) > 24000 then
    raise exception '頭像太大';
  end if;
  for i in 1..8 loop
    code := lpad((floor(random() * 90000) + 10000)::int::text, 5, '0');
    begin
      insert into public.rooms(code, host_id, min_fan, max_fan, include_flowers)
      values (code, uid, p_min_fan, p_max_fan, coalesce(p_include_flowers, false))
      returning id into room_id;
      exit;
    exception when unique_violation then
      room_id := null;
    end;
  end loop;
  if room_id is null then raise exception '暫時開唔到房，請再試'; end if;
  insert into public.room_players(room_id, seat, display_name, avatar, is_ai, is_ready, score, player_id)
  values (room_id, 0, mj_private.clean_name(p_name), coalesce(p_avatar, ''), false, true, 1000, uid);
  return mj_private.pack(room_id, 0);
end;
$$;

create or replace function mj_private.join_room(p_code text, p_name text, p_avatar text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  uid uuid;
  room public.rooms%rowtype;
  seat int;
  s int;
begin
  uid := mj_private.require_user();
  if char_length(coalesce(p_avatar, '')) > 24000 then raise exception '頭像太大'; end if;
  select * into room from public.rooms where code = trim(p_code);
  if room.id is null or room.status <> 'waiting' then raise exception '找不到可以加入嘅房間'; end if;
  if exists (select 1 from public.room_players where room_id = room.id and player_id = uid) then
    return mj_private.pack(room.id, 0);
  end if;
  seat := null;
  for s in 0..3 loop
    if not exists (select 1 from public.room_players rp where rp.room_id = room.id and rp.seat = s) then
      seat := s;
      exit;
    end if;
  end loop;
  if seat is null then raise exception '房間已滿'; end if;
  insert into public.room_players(room_id, seat, display_name, avatar, is_ai, is_ready, score, player_id)
  values (room.id, seat, mj_private.clean_name(p_name), coalesce(p_avatar, ''), false, false, 1000, uid);
  return mj_private.pack(room.id, 0);
end;
$$;

create or replace function mj_private.leave_room(p_room uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  uid uuid;
  room public.rooms%rowtype;
begin
  uid := mj_private.require_user();
  select * into room from public.rooms where id = p_room;
  if room.id is null then return jsonb_build_object('ok', true, 'view', null, 'events', '[]'::jsonb); end if;
  if room.status = 'waiting' then
    if room.host_id = uid then
      delete from public.rooms where id = p_room;
    else
      delete from public.room_players where room_id = p_room and player_id = uid;
    end if;
  else
    update public.room_players set last_seen = 'epoch' where room_id = p_room and player_id = uid;
  end if;
  return jsonb_build_object('ok', true, 'view', null, 'events', '[]'::jsonb);
end;
$$;

create or replace function mj_private.toggle_ready(p_room uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  uid uuid;
begin
  uid := mj_private.require_user();
  update public.room_players
  set is_ready = not is_ready, last_seen = now()
  where room_id = p_room and player_id = uid and is_ai = false;
  if not found then raise exception '你唔喺呢間房'; end if;
  return mj_private.pack(p_room, 0);
end;
$$;

create or replace function mj_private.set_seat_ai(p_room uuid, p_seat int, p_make_ai boolean)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  uid uuid;
  room public.rooms%rowtype;
  names text[] := array['旺角黎明','中環才子','銅鑼灣姑姐','深水埗食神','灣仔阿珍','觀塘肥波','沙田車神','荃灣小強'];
begin
  uid := mj_private.require_user();
  if p_seat not between 0 and 3 then raise exception '座位唔啱'; end if;
  select * into room from public.rooms where id = p_room;
  if room.host_id <> uid or room.status <> 'waiting' then raise exception '只有房主可以喺開局前改座位'; end if;
  if p_make_ai then
    if exists (select 1 from public.room_players where room_id = p_room and seat = p_seat and is_ai = false) then
      raise exception '呢個位已經有真人';
    end if;
    if not exists (select 1 from public.room_players where room_id = p_room and seat = p_seat) then
      insert into public.room_players(room_id, seat, display_name, avatar, is_ai, is_ready, score, player_id)
      values (
        p_room,
        p_seat,
        coalesce((
          select n from unnest(names) n
          where not exists (
            select 1 from public.room_players rp
            where rp.room_id = p_room and rp.display_name = n
          )
          limit 1
        ), names[1]),
        '🀄', true, true, 1000, null
      );
    end if;
  else
    delete from public.room_players where room_id = p_room and seat = p_seat and is_ai = true;
  end if;
  return mj_private.pack(p_room, 0);
end;
$$;

create or replace function mj_private.start_round(p_room uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  uid uuid;
  room public.rooms%rowtype;
  st mj_private.game_states%rowtype;
  host_seen timestamptz;
  open_seat int;
  names text[] := array['旺角黎明','中環才子','銅鑼灣姑姐','深水埗食神','灣仔阿珍','觀塘肥波','沙田車神','荃灣小強'];
  winner int;
  winds text[] := array['東','南','西','北'];
  wind_at int;
  before_seq int := 0;
begin
  uid := mj_private.require_user();
  select * into room from public.rooms where id = p_room for update;
  if room.id is null then raise exception '找不到房間'; end if;
  if mj_private.my_seat(p_room) is null then raise exception '你唔喺呢間房'; end if;
  select last_seen into host_seen from public.room_players where room_id = p_room and player_id = room.host_id;
  if room.host_id <> uid and coalesce(host_seen, now()) > now() - interval '45 seconds' then
    raise exception '等房主開局';
  end if;
  if exists (select 1 from public.room_players where room_id = p_room and is_ai = false and is_ready = false) then
    raise exception '仲有人未準備';
  end if;

  if room.status = 'settlement' then
    select * into st from mj_private.game_states where room_id = p_room;
    winner := nullif(st.settlement->>'winnerSeat', '')::int;
    if winner is null or winner = room.dealer_seat then
      null;
    else
      room.dealer_seat := (room.dealer_seat + 1) % 4;
      if room.dealer_seat = 0 then
        wind_at := array_position(winds, room.round_wind);
        room.round_wind := winds[(coalesce(wind_at, 1) % 4) + 1];
        room.round_number := room.round_number + 1;
      end if;
    end if;
  elsif room.status = 'playing' then
    raise exception '牌局進行中';
  end if;

  for open_seat in 0..3 loop
    if not exists (select 1 from public.room_players rp where rp.room_id = p_room and rp.seat = open_seat) then
      insert into public.room_players(room_id, seat, display_name, avatar, is_ai, is_ready, score, player_id)
      values (p_room, open_seat, names[1 + open_seat], '🀄', true, true, 1000, null);
    end if;
  end loop;

  update public.rooms set
    dealer_seat = room.dealer_seat,
    round_wind = room.round_wind,
    round_number = room.round_number,
    status = 'playing',
    updated_at = now()
  where id = p_room;

  insert into mj_private.game_states(room_id)
  values (p_room)
  on conflict (room_id) do update set phase = 'dealing';
  st := mj_private.load_state(p_room);
  before_seq := st.event_seq;
  st.recent_events := '[]'::jsonb;
  st.event_seq := 0;
  before_seq := 0;
  st := mj_private.deal(st, room.include_flowers, room.dealer_seat);
  st.version := st.version + 1;
  perform mj_private.save_state(st);
  perform mj_private.autoplay(p_room);
  update public.room_players set last_seen = now() where room_id = p_room and player_id = uid;
  return mj_private.pack(p_room, before_seq);
end;
$$;

create or replace function mj_private.mutate(p_room uuid, p_version int)
returns mj_private.game_states
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  st mj_private.game_states%rowtype;
  actor int;
begin
  perform mj_private.require_user();
  actor := mj_private.my_seat(p_room);
  if actor is null then raise exception '你唔喺呢間房'; end if;
  st := mj_private.load_state(p_room);
  if p_version is not null and p_version <> st.version then
    raise exception 'version_conflict';
  end if;
  update public.room_players rp set last_seen = now() where rp.room_id = p_room and rp.seat = actor;
  return st;
end;
$$;

create or replace function mj_private.finish_mutation(p_room uuid, st mj_private.game_states, p_since int)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
as $$
begin
  st.version := st.version + 1;
  perform mj_private.save_state(st);
  perform mj_private.autoplay(p_room);
  return mj_private.pack(p_room, p_since);
end;
$$;

create or replace function mj_private.discard_tile(p_room uuid, p_tile text, p_version int)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  st mj_private.game_states%rowtype;
  actor int;
  since int;
begin
  st := mj_private.mutate(p_room, p_version);
  actor := mj_private.my_seat(p_room);
  since := st.event_seq;
  if exists (select 1 from public.room_players rp where rp.room_id = p_room and rp.seat = actor and rp.is_ai) then
    raise exception '電腦位唔使你代打';
  end if;
  st := mj_private.do_discard(st, actor, p_tile);
  return mj_private.finish_mutation(p_room, st, since);
end;
$$;

create or replace function mj_private.pass_claim(p_room uuid, p_version int)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  st mj_private.game_states%rowtype;
  since int;
begin
  st := mj_private.mutate(p_room, p_version);
  since := st.event_seq;
  st := mj_private.answer_claim(st, mj_private.my_seat(p_room), 'pass', '[]'::jsonb);
  return mj_private.finish_mutation(p_room, st, since);
end;
$$;

create or replace function mj_private.claim_pong(p_room uuid, p_version int)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  st mj_private.game_states%rowtype;
  since int;
begin
  st := mj_private.mutate(p_room, p_version);
  since := st.event_seq;
  st := mj_private.answer_claim(st, mj_private.my_seat(p_room), 'pong', '[]'::jsonb);
  return mj_private.finish_mutation(p_room, st, since);
end;
$$;

create or replace function mj_private.claim_chi(p_room uuid, p_tile_a text, p_tile_b text, p_version int)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  st mj_private.game_states%rowtype;
  since int;
begin
  st := mj_private.mutate(p_room, p_version);
  since := st.event_seq;
  st := mj_private.answer_claim(st, mj_private.my_seat(p_room), 'chi', jsonb_build_array(p_tile_a, p_tile_b));
  return mj_private.finish_mutation(p_room, st, since);
end;
$$;

create or replace function mj_private.claim_kong(p_room uuid, p_tile text, p_version int)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  st mj_private.game_states%rowtype;
  seat int;
  since int;
  hand text[];
  cnt int;
  meld jsonb;
  idx int := 0;
  found int := null;
begin
  st := mj_private.mutate(p_room, p_version);
  seat := mj_private.my_seat(p_room);
  since := st.event_seq;
  if st.phase in ('claim', 'rob') then
    st := mj_private.answer_claim(st, seat, 'kong', '[]'::jsonb);
  elsif st.phase = 'discard' and st.current_turn = seat then
    hand := mj_private.arr(st.hands -> seat);
    select count(*) into cnt from unnest(hand) u where u = p_tile;
    if cnt >= 4 then
      hand := mj_private.remove_n(hand, p_tile, 4);
      st.hands := mj_private.set_slot(st.hands, seat, hand);
      st.melds := jsonb_set(st.melds, array[seat::text], coalesce(st.melds->seat, '[]'::jsonb) || jsonb_build_array(jsonb_build_object(
        'type', 'kong', 'concealed', true, 'added', false, 'tiles', to_jsonb(array[p_tile, p_tile, p_tile, p_tile])
      )), true);
      st := mj_private.add_event(st, jsonb_build_object('type', 'concealed_kong', 'seat', seat));
      st := mj_private.give_draw(st, seat, true);
    else
      for meld in select value from jsonb_array_elements(coalesce(st.melds->seat, '[]'::jsonb)) loop
        if meld->>'type' = 'pong' and (mj_private.arr(meld->'tiles'))[1] = p_tile then
          found := idx;
        end if;
        idx := idx + 1;
      end loop;
      if found is null then raise exception '唔可以槓'; end if;
      st.phase := 'rob';
      st.pending := jsonb_build_object(
        'kind', 'rob', 'tile', p_tile, 'fromSeat', seat, 'meldIndex', found,
        'claims', mj_private.build_claims(st, seat, p_tile, 'rob')
      );
      st := mj_private.add_event(st, jsonb_build_object('type', 'added_kong_offer', 'seat', seat, 'tile', p_tile));
      st := mj_private.resolve_pending(st);
    end if;
  else
    raise exception '而家唔可以槓';
  end if;
  return mj_private.finish_mutation(p_room, st, since);
end;
$$;

create or replace function mj_private.win_hand(p_room uuid, p_version int)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  st mj_private.game_states%rowtype;
  seat int;
  since int;
begin
  st := mj_private.mutate(p_room, p_version);
  seat := mj_private.my_seat(p_room);
  since := st.event_seq;
  if st.phase = 'discard' and st.current_turn = seat then
    st := mj_private.settle_win(st, seat, true, false);
  elsif st.phase in ('claim', 'rob') then
    st := mj_private.answer_claim(st, seat, 'win', '[]'::jsonb);
  else
    raise exception '而家未食到';
  end if;
  return mj_private.finish_mutation(p_room, st, since);
end;
$$;

create or replace function mj_private.draw_tile(p_room uuid, p_version int)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  st mj_private.game_states%rowtype;
  seat int;
begin
  st := mj_private.mutate(p_room, p_version);
  seat := mj_private.my_seat(p_room);
  if st.phase = 'discard' and st.current_turn = seat and st.drawn_tile is not null then
    return mj_private.pack(p_room, st.event_seq);
  end if;
  raise exception '未到摸牌';
end;
$$;

create or replace function mj_private.get_game_view(p_room uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
as $$
begin
  perform mj_private.require_user();
  update public.room_players set last_seen = now() where room_id = p_room and player_id = auth.uid();
  return jsonb_build_object('ok', true, 'view', mj_private.build_view(p_room), 'events', '[]'::jsonb);
end;
$$;

create or replace function mj_private.touch_presence(p_room uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, auth, pg_temp
as $$
begin
  perform mj_private.require_user();
  update public.room_players set last_seen = now() where room_id = p_room and player_id = auth.uid();
  return jsonb_build_object('ok', true, 'view', null, 'events', '[]'::jsonb);
end;
$$;
create or replace function mj_private.is_member(p_room uuid)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, auth, pg_temp
as $$
  select exists (
    select 1 from public.room_players
    where room_id = p_room and player_id = auth.uid()
  );
$$;

create or replace function public.create_room(p_min_fan int, p_max_fan int, p_include_flowers boolean, p_name text, p_avatar text)
returns jsonb language plpgsql security invoker set search_path = pg_catalog, pg_temp
as $$ begin return mj_private.create_room(p_min_fan, p_max_fan, p_include_flowers, p_name, p_avatar); end $$;

create or replace function public.join_room(p_code text, p_name text, p_avatar text)
returns jsonb language plpgsql security invoker set search_path = pg_catalog, pg_temp
as $$ begin return mj_private.join_room(p_code, p_name, p_avatar); end $$;

create or replace function public.leave_room(p_room_id uuid)
returns jsonb language plpgsql security invoker set search_path = pg_catalog, pg_temp
as $$ begin return mj_private.leave_room(p_room_id); end $$;

create or replace function public.toggle_ready(p_room_id uuid)
returns jsonb language plpgsql security invoker set search_path = pg_catalog, pg_temp
as $$ begin return mj_private.toggle_ready(p_room_id); end $$;

create or replace function public.set_seat_ai(p_room_id uuid, p_seat int, p_make_ai boolean)
returns jsonb language plpgsql security invoker set search_path = pg_catalog, pg_temp
as $$ begin return mj_private.set_seat_ai(p_room_id, p_seat, p_make_ai); end $$;

create or replace function public.start_round(p_room_id uuid)
returns jsonb language plpgsql security invoker set search_path = pg_catalog, pg_temp
as $$ begin return mj_private.start_round(p_room_id); end $$;

create or replace function public.get_game_view(p_room_id uuid)
returns jsonb language plpgsql security invoker set search_path = pg_catalog, pg_temp
as $$ begin return mj_private.get_game_view(p_room_id); end $$;

create or replace function public.discard_tile(p_room_id uuid, p_tile text, p_version int)
returns jsonb language plpgsql security invoker set search_path = pg_catalog, pg_temp
as $$ begin return mj_private.discard_tile(p_room_id, p_tile, p_version); end $$;

create or replace function public.claim_chi(p_room_id uuid, p_tile_a text, p_tile_b text, p_version int)
returns jsonb language plpgsql security invoker set search_path = pg_catalog, pg_temp
as $$ begin return mj_private.claim_chi(p_room_id, p_tile_a, p_tile_b, p_version); end $$;

create or replace function public.claim_pong(p_room_id uuid, p_version int)
returns jsonb language plpgsql security invoker set search_path = pg_catalog, pg_temp
as $$ begin return mj_private.claim_pong(p_room_id, p_version); end $$;

create or replace function public.claim_kong(p_room_id uuid, p_tile text, p_version int)
returns jsonb language plpgsql security invoker set search_path = pg_catalog, pg_temp
as $$ begin return mj_private.claim_kong(p_room_id, p_tile, p_version); end $$;

create or replace function public.win_hand(p_room_id uuid, p_version int)
returns jsonb language plpgsql security invoker set search_path = pg_catalog, pg_temp
as $$ begin return mj_private.win_hand(p_room_id, p_version); end $$;

create or replace function public.pass_claim(p_room_id uuid, p_version int)
returns jsonb language plpgsql security invoker set search_path = pg_catalog, pg_temp
as $$ begin return mj_private.pass_claim(p_room_id, p_version); end $$;

create or replace function public.draw_tile(p_room_id uuid, p_version int)
returns jsonb language plpgsql security invoker set search_path = pg_catalog, pg_temp
as $$ begin return mj_private.draw_tile(p_room_id, p_version); end $$;

create or replace function public.touch_presence(p_room_id uuid)
returns jsonb language plpgsql security invoker set search_path = pg_catalog, pg_temp
as $$ begin return mj_private.touch_presence(p_room_id); end $$;

drop policy if exists rooms_member_select on public.rooms;
drop policy if exists players_member_select on public.room_players;
drop policy if exists feed_member_select on public.game_public;

create policy rooms_member_select on public.rooms
for select to authenticated
using (mj_private.is_member(id));

create policy players_member_select on public.room_players
for select to authenticated
using (mj_private.is_member(room_id));

create policy feed_member_select on public.game_public
for select to authenticated
using (mj_private.is_member(room_id));

revoke all on function mj_private.is_member(uuid) from public;
grant execute on function mj_private.is_member(uuid) to authenticated;

do $$
declare
  r record;
begin
  for r in
    select n.nspname, p.proname, pg_get_function_identity_arguments(p.oid) as args
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'mj_private') and p.prokind = 'f'
  loop
    execute format('revoke all on function %I.%I(%s) from public', r.nspname, r.proname, r.args);
    begin
      execute format('revoke all on function %I.%I(%s) from anon', r.nspname, r.proname, r.args);
    exception when undefined_object then
      null;
    end;
  end loop;
end $$;

grant execute on function
  public.create_room(int, int, boolean, text, text),
  public.join_room(text, text, text),
  public.leave_room(uuid),
  public.toggle_ready(uuid),
  public.set_seat_ai(uuid, int, boolean),
  public.set_ai_level(uuid, text),
  public.start_round(uuid),
  public.get_game_view(uuid),
  public.discard_tile(uuid, text, int),
  public.claim_chi(uuid, text, text, int),
  public.claim_pong(uuid, int),
  public.claim_kong(uuid, text, int),
  public.win_hand(uuid, int),
  public.pass_claim(uuid, int),
  public.draw_tile(uuid, int),
  public.touch_presence(uuid)
to authenticated;

grant execute on function
  mj_private.create_room(int, int, boolean, text, text),
  mj_private.join_room(text, text, text),
  mj_private.leave_room(uuid),
  mj_private.toggle_ready(uuid),
  mj_private.set_seat_ai(uuid, int, boolean),
  mj_private.set_ai_level(uuid, text),
  mj_private.start_round(uuid),
  mj_private.get_game_view(uuid),
  mj_private.discard_tile(uuid, text, int),
  mj_private.claim_chi(uuid, text, text, int),
  mj_private.claim_pong(uuid, int),
  mj_private.claim_kong(uuid, text, int),
  mj_private.win_hand(uuid, int),
  mj_private.pass_claim(uuid, int),
  mj_private.draw_tile(uuid, int),
  mj_private.touch_presence(uuid),
  mj_private.is_member(uuid)
to authenticated;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    begin alter publication supabase_realtime add table public.rooms; exception when duplicate_object then null; end;
    begin alter publication supabase_realtime add table public.room_players; exception when duplicate_object then null; end;
    begin alter publication supabase_realtime add table public.game_public; exception when duplicate_object then null; end;
  end if;
end $$;

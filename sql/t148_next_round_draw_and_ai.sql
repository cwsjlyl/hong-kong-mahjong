-- t148：連線「下一局」同步、流局開槓結算、跑馬仔伺服器 AI 只用已發嘅牌。
-- 只寫喺本機，等李主任審完先至對麻雀專案 cqpmpkhxcmwxdghyjgft 部署。
-- 唔好對 cwsj-math-kart 執行。唔包含 service_role／sb_secret_。

-- 記住每一局開始時嘅四人積分，流局計開槓分差時唔使靠 recent_events（只留最近 40 件）。
alter table mj_private.game_states
  add column if not exists hand_start_scores jsonb;

-- 統一流局結算：香港只顯示流局；跑馬仔帶出本局已即時計入 room_players 嘅開槓分（不再重複加減）。
create or replace function mj_private.declare_draw(st mj_private.game_states)
returns mj_private.game_states
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
as $fn$
declare
  room public.rooms%rowtype;
  scores jsonb := '[]'::jsonb;
  start_scores jsonb;
  deltas jsonb := '[0,0,0,0]'::jsonb;
  breakdown jsonb := '[]'::jsonb;
  ev jsonb;
  s int;
  delta int;
  kind text;
  note text;
  points int;
begin
  select * into room from public.rooms where id = st.room_id;
  select coalesce(jsonb_agg(rp.score order by rp.seat), '[]'::jsonb)
    into scores
  from public.room_players rp
  where rp.room_id = st.room_id;

  start_scores := coalesce(st.hand_start_scores, scores);
  if coalesce(room.variant, 'hk') = 'paomazi' then
    for s in 0..3 loop
      delta := coalesce((scores->>s)::int, 1000) - coalesce((start_scores->>s)::int, 1000);
      deltas := jsonb_set(deltas, array[s::text], to_jsonb(delta), true);
    end loop;
    if st.recent_events is not null then
      for ev in select value from jsonb_array_elements(st.recent_events) loop
        if ev->>'type' = 'kong_payout' then
          kind := ev->>'kind';
          note := coalesce(ev->>'note', '');
          points := coalesce((ev->'deltas'->>(ev->>'seat'))::int, 0);
          breakdown := breakdown || jsonb_build_array(jsonb_build_object(
            'name', case kind
              when 'ming' then '明槓'
              when 'added' then '補槓'
              else '暗槓'
            end,
            'points', points,
            'note', note,
            'fan', 0
          ));
        end if;
      end loop;
    end if;
    if jsonb_array_length(breakdown) = 0 and (
      coalesce((deltas->>0)::int, 0) <> 0 or coalesce((deltas->>1)::int, 0) <> 0
      or coalesce((deltas->>2)::int, 0) <> 0 or coalesce((deltas->>3)::int, 0) <> 0
    ) then
      breakdown := jsonb_build_array(jsonb_build_object('name', '開槓', 'points', 0, 'note', '本局已按開槓計分', 'fan', 0));
    end if;
  end if;

  st.phase := 'settlement';
  st.pending := null;
  st.drawn_tile := null;
  st.settlement := jsonb_build_object(
    'kind', 'draw',
    'variant', coalesce(room.variant, 'hk'),
    'winnerSeat', null,
    'patternName', '流局',
    'breakdown', breakdown,
    'rawFan', 0,
    'scoredFan', 0,
    'capped', false,
    'deltas', deltas,
    'scores', scores,
    'winnerGain', 0
  );
  st := mj_private.add_event(st, jsonb_build_object('type', 'draw_game'));
  return st;
end;
$fn$;

revoke all on function mj_private.declare_draw(mj_private.game_states) from public;

create or replace function mj_private.give_draw(st mj_private.game_states, p_seat int, from_back boolean)
returns mj_private.game_states
language plpgsql
volatile
set search_path = pg_catalog, pg_temp
as $fn$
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
      return mj_private.declare_draw(st);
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
$fn$;

-- 補花時牌牆已空，都要完整流局結算，唔好只改 phase。
create or replace function mj_private.strip_flowers(st mj_private.game_states, p_seat int)
returns mj_private.game_states
language plpgsql
volatile
set search_path = pg_catalog, pg_temp
as $fn$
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
      return mj_private.declare_draw(st);
    end if;
    hand := hand || st.drawn_tile;
    st.hands := mj_private.set_slot(st.hands, p_seat, hand);
    st.drawn_tile := null;
  end loop;
  st.hands := mj_private.set_slot(st.hands, p_seat, mj_private.sort_tiles(mj_private.arr(st.hands -> p_seat)));
  return st;
end;
$fn$;

-- 下一局：唔好把 event_seq 歸零（其他客戶端會用舊序號過濾事件，睇唔到新一局）。
-- 開新房／第一次開局：room_players.score 已係 1000；Settlement 後再開只推進局數，積分累積。
create or replace function mj_private.start_round(p_room uuid)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $fn$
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
  with_flowers boolean;
  start_scores jsonb := '[]'::jsonb;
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
  before_seq := coalesce(st.event_seq, 0);
  -- 保留序號；只清空 recent_events，再記一筆 hand_start 等其他客戶端一定睇到新一局。
  st.recent_events := '[]'::jsonb;
  select coalesce(jsonb_agg(rp.score order by rp.seat), '[1000,1000,1000,1000]'::jsonb)
    into start_scores
  from public.room_players rp
  where rp.room_id = p_room;
  st.hand_start_scores := start_scores;
  with_flowers := case when coalesce(room.variant, 'hk') = 'paomazi' then false else room.include_flowers end;
  st := mj_private.deal(st, with_flowers, room.dealer_seat);
  st := mj_private.add_event(st, jsonb_build_object(
    'type', 'hand_start',
    'roundNumber', room.round_number,
    'dealerSeat', room.dealer_seat,
    'scores', start_scores
  ));
  st.version := st.version + 1;
  perform mj_private.save_state(st);
  perform mj_private.autoplay(p_room);
  update public.room_players set last_seen = now() where room_id = p_room and player_id = uid;
  return mj_private.pack(p_room, before_seq);
end;
$fn$;

-- 電腦出牌：必須打出手上已有嘅牌；跑馬仔用大陸糊判斷，唔好再用香港計番去變牌或錯誤自摸。
create or replace function mj_private.ai_self(st mj_private.game_states, p_seat int)
returns mj_private.game_states
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
as $fn$
declare
  room public.rooms%rowtype;
  hand text[];
  fan jsonb;
  score jsonb;
  tile text;
  cnt int;
  meld jsonb;
  idx int := 0;
  pao boolean := false;
begin
  select * into room from public.rooms where id = st.room_id;
  pao := coalesce(room.variant, 'hk') = 'paomazi';
  hand := mj_private.arr(st.hands -> p_seat);
  if pao then
    if mj_private.paomazi_can_win(hand, coalesce(st.melds -> p_seat, '[]'::jsonb)) then
      return mj_private.settle_win(st, p_seat, true, false);
    end if;
  else
    fan := mj_private.score_hand(hand, coalesce(st.melds -> p_seat, '[]'::jsonb), mj_private.hand_context(st, p_seat, true, false));
    score := mj_private.calculate_score(coalesce((fan->>'totalFan')::int, 0), true, p_seat = room.dealer_seat, room.min_fan, room.max_fan);
    if coalesce((fan->>'win')::boolean, false) and coalesce((score->>'legal')::boolean, false) then
      return mj_private.settle_win(st, p_seat, true, false);
    end if;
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
      if pao then
        st := mj_private.apply_kong_payout(st, 'concealed', p_seat, null);
      end if;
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
  -- 安全網：只准打出手上真實存在嘅牌。
  if tile is null or not (tile = any (hand)) then
    if cardinality(hand) > 0 then
      tile := hand[cardinality(hand)];
    else
      raise exception '電腦冇牌可打';
    end if;
  end if;
  return mj_private.do_discard(st, p_seat, tile);
end;
$fn$;

revoke all on function mj_private.ai_self(mj_private.game_states, integer) from public;

comment on function mj_private.start_round(uuid) is
  't148：下一局保留 event_seq，並寫 hand_start；等審核後先部署。';
comment on function mj_private.declare_draw(mj_private.game_states) is
  't148：流局結算。跑馬仔帶開槓分差。等審核後先部署。';

-- finish_claims：流局改行 declare_draw（其餘 t137 邏輯不變）
create or replace function mj_private.finish_claims(st mj_private.game_states)
returns mj_private.game_states
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $fn$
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
        st := mj_private.apply_kong_payout(st, 'ming', seat, from_seat);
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
    st := mj_private.apply_kong_payout(st, 'added', seat, null);
    return mj_private.give_draw(st, seat, true);
  end if;

  seat := (st.current_turn + 1) % 4;
  st.pending := null;
  st.last_discard := null;
  if mj_private.live_count(st) <= 0 then
    return mj_private.declare_draw(st);
  end if;
  return mj_private.give_draw(st, seat, false);
end;
$fn$;


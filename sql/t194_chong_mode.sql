-- t194 香港麻雀：全銃／半銃 + 二五雞辣辣上計分；暗槓牌面公開
-- 只寫本機檔，唔好部署。唔改舊遷移檔。
-- 唔改 public.create_room(int,int,boolean,text,text) 五參數簽名：舊客戶端仍然可用，預設全銃制。
-- 舊房未有 chong_mode 欄時，加欄後 default 為 full（全銃制）。
-- 畫面用「分」；1 元 = 10 分。零番單份可以係 2.5 分，所以分數改 numeric(12,1)。
-- 跑馬仔 settle_win_paomazi 唔改成二五雞。

-- ---------------------------------------------------------------------------
-- 資料欄
-- ---------------------------------------------------------------------------

alter table public.rooms
  add column if not exists chong_mode text not null default 'full';

alter table public.rooms drop constraint if exists rooms_chong_mode_chk;
alter table public.rooms
  add constraint rooms_chong_mode_chk check (chong_mode in ('full', 'half'));

comment on column public.rooms.chong_mode is
  '香港麻雀銃制：full=全銃制，half=半銃制。跑馬仔房可忽略。舊房 default 全銃制。';

alter table public.room_players
  alter column score type numeric(12,1) using score::numeric(12,1);

-- ---------------------------------------------------------------------------
-- 規則／計分
-- ---------------------------------------------------------------------------

create or replace function mj_private.room_rules(p_room public.rooms)
returns jsonb
language plpgsql
stable
set search_path = pg_catalog, pg_temp
as $fn$
declare
  rules jsonb;
  chong text;
begin
  chong := coalesce(p_room.chong_mode, 'full');
  if chong not in ('full', 'half') then
    chong := 'full';
  end if;
  rules := jsonb_build_object(
    'minFan', p_room.min_fan,
    'maxFan', p_room.max_fan,
    'includeFlowers', p_room.include_flowers,
    'variant', coalesce(p_room.variant, 'hk'),
    'winMode', coalesce(p_room.win_mode, 'both'),
    'chongMode', chong
  );
  if coalesce(p_room.variant, 'hk') = 'paomazi' then
    rules := rules || jsonb_build_object('baseScore', 10);
  end if;
  return rules;
end;
$fn$;

revoke all on function mj_private.room_rules(public.rooms) from public;

-- 二五雞辣辣上單份 U（分）：0番 2.5，之後每番 ×2。
create or replace function mj_private.fan_unit(p_fan int)
returns numeric
language sql
immutable
set search_path = pg_catalog, pg_temp
as $$
  select (2.5 * power(2, greatest(0, coalesce(p_fan, 0))))::numeric(12,1);
$$;

revoke all on function mj_private.fan_unit(int) from public;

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
  unit numeric(12,1);
begin
  if raw_fan < p_min then
    return jsonb_build_object(
      'legal', false, 'reason', '未夠番', 'rawFan', raw_fan, 'scoredFan', raw_fan,
      'capped', false, 'base', 0, 'unit', 0, 'payPerPlayer', 0, 'winnerGain', 0
    );
  end if;
  scored := least(raw_fan, p_max);
  unit := mj_private.fan_unit(scored);
  return jsonb_build_object(
    'legal', true,
    'reason', '',
    'rawFan', raw_fan,
    'scoredFan', scored,
    'capped', raw_fan > p_max,
    'base', unit,
    'unit', unit,
    'payPerPlayer', unit,
    'winnerGain', case when p_self then unit * 6 else unit * 4 end
  );
end;
$$;

revoke all on function mj_private.calculate_score(int, boolean, boolean, int, int) from public;

-- payPerPlayer 當作單份 U。
-- 自摸：三家各 2U；搶槓：開槓者 6U；半銃出銃：2U+1U+1U；全銃出銃：出銃者 4U。
create or replace function mj_private.score_deltas(
  p_winner int,
  p_unit numeric,
  p_self boolean,
  p_rob boolean,
  p_from int,
  p_chong text
)
returns numeric[]
language plpgsql
immutable
set search_path = pg_catalog, pg_temp
as $$
declare
  unit numeric(12,1) := coalesce(p_unit, 0)::numeric(12,1);
  mode text := coalesce(p_chong, 'full');
  deltas numeric[] := array[0, 0, 0, 0]::numeric[];
  s int;
begin
  if mode not in ('full', 'half') then
    mode := 'full';
  end if;
  if p_rob then
    deltas[p_winner + 1] := unit * 6;
    if p_from is not null and p_from <> p_winner then
      deltas[p_from + 1] := -unit * 6;
    end if;
    return deltas;
  end if;
  if p_self then
    for s in 0..3 loop
      deltas[s + 1] := case when s = p_winner then unit * 6 else -unit * 2 end;
    end loop;
    return deltas;
  end if;
  deltas[p_winner + 1] := unit * 4;
  if mode = 'half' then
    for s in 0..3 loop
      if s <> p_winner then
        deltas[s + 1] := case when s = p_from then -unit * 2 else -unit end;
      end if;
    end loop;
  elsif p_from is not null and p_from <> p_winner then
    deltas[p_from + 1] := -unit * 4;
  end if;
  return deltas;
end;
$$;

revoke all on function mj_private.score_deltas(int, numeric, boolean, boolean, int, text) from public;

create or replace function mj_private.settle_win(st mj_private.game_states, p_seat integer, p_self boolean, p_rob boolean)
returns mj_private.game_states
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $fn$
declare
  room public.rooms%rowtype;
  fan jsonb;
  score jsonb;
  deltas jsonb := '[]'::jsonb;
  scores jsonb := '[]'::jsonb;
  s int;
  delta numeric(12,1);
  pay numeric(12,1);
  unit numeric(12,1);
  arr numeric[];
  from_seat int;
  chong text;
begin
  select * into room from public.rooms where id = st.room_id;
  if coalesce(room.variant, 'hk') = 'paomazi' then
    return mj_private.settle_win_paomazi(st, p_seat, p_self, p_rob);
  end if;
  fan := mj_private.score_hand(mj_private.arr(st.hands -> p_seat), coalesce(st.melds -> p_seat, '[]'::jsonb), mj_private.hand_context(st, p_seat, p_self, p_rob));
  score := mj_private.calculate_score(coalesce((fan->>'totalFan')::int, 0), p_self, p_seat = room.dealer_seat, room.min_fan, room.max_fan);
  if coalesce((score->>'legal')::boolean, false) = false then
    raise exception '未夠番';
  end if;
  unit := coalesce((score->>'unit')::numeric, (score->>'payPerPlayer')::numeric, 0);
  chong := coalesce(room.chong_mode, 'full');
  if p_self then
    from_seat := null;
  else
    from_seat := coalesce((st.pending->>'fromSeat')::int, (st.last_discard->>'seat')::int);
  end if;
  arr := mj_private.score_deltas(p_seat, unit, p_self, p_rob, from_seat, chong);
  for s in 0..3 loop
    delta := arr[s + 1];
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
    'unit', unit,
    'chongMode', chong,
    'payPerPlayer', unit,
    'winnerGain', arr[p_seat + 1],
    'payerSeat', from_seat,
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
$fn$;

revoke all on function mj_private.settle_win(mj_private.game_states, integer, boolean, boolean) from public;

-- ---------------------------------------------------------------------------
-- 視圖：暗槓牌面公開；lastDiscard 本來已經向所有座位傳出
-- ---------------------------------------------------------------------------

create or replace function mj_private.build_view(p_room uuid)
returns jsonb
language plpgsql
stable security definer
set search_path = pg_catalog, pg_temp
as $fn$
declare
  uid uuid;
  room public.rooms%rowtype;
  st mj_private.game_states%rowtype;
  seat int;
  s int;
  players jsonb;
  scores jsonb := '[0,0,0,0]'::jsonb;
  hand text[];
  fan jsonb;
  score jsonb;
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
  can_hu boolean;
  is_draw boolean := false;
  revealed jsonb := null;
begin
  uid := mj_private.require_user();
  select * into room from public.rooms where id = p_room;
  if room.id is null then raise exception '找不到房間'; end if;
  seat := mj_private.my_seat(p_room);
  if seat is null then raise exception '你唔喺呢間房'; end if;
  players := mj_private.player_json(p_room);
  for s in 0..3 loop
    scores := jsonb_set(scores, array[s::text], coalesce(players->s->'score', '0'::jsonb), true);
  end loop;
  select * into st from mj_private.game_states where room_id = p_room;
  if st.room_id is null then
    return jsonb_build_object(
      'roomId', room.id, 'code', room.code, 'status', room.status, 'mySeat', seat,
      'amHost', room.host_id = uid, 'rules', mj_private.room_rules(room),
      'dealerSeat', room.dealer_seat, 'roundWind', room.round_wind, 'roundNumber', room.round_number,
      'scores', scores, 'players', players, 'phase', 'waiting', 'currentTurn', 0,
      'dice', jsonb_build_array(1, 1, 1), 'tilesLeft', 0, 'handCounts', jsonb_build_array(0, 0, 0, 0),
      'myHand', '[]'::jsonb, 'drawnTile', null, 'melds', '[[],[],[],[]]'::jsonb,
      'rivers', '[[],[],[],[]]'::jsonb, 'flowers', '[[],[],[],[]]'::jsonb,
      'lastDiscard', null,
      'selfActions', jsonb_build_object('canWin', false, 'winBlocked', false, 'totalFan', 0, 'concealedKongs', '[]'::jsonb, 'addedKongs', '[]'::jsonb, 'canDiscard', false),
      'claim', null, 'settlement', null, 'revealedHands', null, 'version', 0, 'eventSeq', 0, 'recentEvents', '[]'::jsonb
    );
  end if;

  is_draw := st.phase = 'settlement' and coalesce(st.settlement->>'kind', '') = 'draw';
  if is_draw then
    revealed := coalesce(st.settlement->'revealedHands', st.hands, '[[],[],[],[]]'::jsonb);
  end if;

  for s in 0..3 loop
    slot := '[]'::jsonb;
    for m in select value from jsonb_array_elements(coalesce(st.melds->s, '[]'::jsonb)) loop
      -- t194：暗槓牌面公開俾四家睇（畫面掀開三隻、合埋最右一隻）；流局先四隻掀開。
      slot := slot || jsonb_build_array(m);
    end loop;
    melds := jsonb_set(melds, array[s::text], slot, true);
  end loop;

  self_actions := jsonb_build_object('canWin', false, 'winBlocked', false, 'totalFan', 0, 'concealedKongs', '[]'::jsonb, 'addedKongs', '[]'::jsonb, 'canDiscard', false);
  if st.phase = 'discard' and st.current_turn = seat then
    hand := mj_private.arr(st.hands -> seat);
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
    if coalesce(room.variant, 'hk') = 'paomazi' then
      can_hu := mj_private.paomazi_can_win(hand, coalesce(st.melds->seat, '[]'::jsonb));
      self_actions := jsonb_build_object(
        'canWin', can_hu,
        'winBlocked', false,
        'totalFan', 0,
        'patternName', case when can_hu then '推倒胡' else '' end,
        'concealedKongs', kongs,
        'addedKongs', added,
        'canDiscard', true
      );
    else
      fan := mj_private.score_hand(hand, coalesce(st.melds->seat, '[]'::jsonb), mj_private.hand_context(st, seat, true, false));
      score := mj_private.calculate_score(coalesce((fan->>'totalFan')::int, 0), true, seat = room.dealer_seat, room.min_fan, room.max_fan);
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
    'rules', mj_private.room_rules(room),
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
    'revealedHands', revealed,
    'version', st.version,
    'eventSeq', st.event_seq,
    'recentEvents', st.recent_events
  );
end;
$fn$;



revoke all on function mj_private.build_view(uuid) from public;

comment on function mj_private.build_view(uuid) is
  't194：暗槓 tiles 向四家公開；lastDiscard 所有客戶端都有。分數／銃制見 room_rules。未部署。';

-- ---------------------------------------------------------------------------
-- 開房：保留五參數簽名，另加六參數（p_chong_mode）
-- ---------------------------------------------------------------------------

create or replace function mj_private.create_room(
  p_min_fan int, p_max_fan int, p_include_flowers boolean, p_name text, p_avatar text, p_chong_mode text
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
  chong text;
begin
  uid := mj_private.require_user();
  if p_min_fan not in (0, 1, 2, 3) or p_max_fan not in (5, 8, 10, 13) or p_max_fan < p_min_fan then
    raise exception '番數規則唔啱';
  end if;
  chong := coalesce(p_chong_mode, 'full');
  if chong not in ('full', 'half') then
    raise exception '銃制唔啱';
  end if;
  if char_length(coalesce(p_avatar, '')) > 24000 then
    raise exception '頭像太大';
  end if;
  for i in 1..8 loop
    code := lpad((floor(random() * 90000) + 10000)::int::text, 5, '0');
    begin
      insert into public.rooms(code, host_id, min_fan, max_fan, include_flowers, chong_mode)
      values (code, uid, p_min_fan, p_max_fan, coalesce(p_include_flowers, false), chong)
      returning id into room_id;
      exit;
    exception when unique_violation then
      room_id := null;
    end;
  end loop;
  if room_id is null then raise exception '暫時開唔到房，請再試'; end if;
  insert into public.room_players(room_id, seat, display_name, avatar, is_ai, is_ready, score, player_id)
  values (room_id, 0, mj_private.clean_name(p_name), coalesce(p_avatar, ''), false, true, 0, uid);
  return mj_private.pack(room_id, 0);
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
begin
  return mj_private.create_room(p_min_fan, p_max_fan, p_include_flowers, p_name, p_avatar, 'full');
end;
$$;

revoke all on function mj_private.create_room(int, int, boolean, text, text) from public;
revoke all on function mj_private.create_room(int, int, boolean, text, text, text) from public;
grant execute on function mj_private.create_room(int, int, boolean, text, text) to authenticated;
grant execute on function mj_private.create_room(int, int, boolean, text, text, text) to authenticated;

create or replace function public.create_room(
  p_min_fan int, p_max_fan int, p_include_flowers boolean, p_name text, p_avatar text, p_chong_mode text
)
returns jsonb
language plpgsql
security invoker
set search_path = pg_catalog, pg_temp
as $$
begin
  return mj_private.create_room(p_min_fan, p_max_fan, p_include_flowers, p_name, p_avatar, p_chong_mode);
end;
$$;

create or replace function public.create_room(
  p_min_fan int, p_max_fan int, p_include_flowers boolean, p_name text, p_avatar text
)
returns jsonb
language plpgsql
security invoker
set search_path = pg_catalog, pg_temp
as $$
begin
  return mj_private.create_room(p_min_fan, p_max_fan, p_include_flowers, p_name, p_avatar, 'full');
end;
$$;

revoke all on function public.create_room(int, int, boolean, text, text) from public;
revoke all on function public.create_room(int, int, boolean, text, text, text) from public;
grant execute on function public.create_room(int, int, boolean, text, text) to authenticated;
grant execute on function public.create_room(int, int, boolean, text, text, text) to authenticated;

comment on function public.create_room(int, int, boolean, text, text, text) is
  't194：香港麻雀開房，可選全銃制／半銃制。未部署。';

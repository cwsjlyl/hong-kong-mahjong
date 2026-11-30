-- t157：本金改為 0 分，輸了可以是負數。
-- 已於 2026-11-30 23:51（香港時間）部署到麻雀專案 cqpmpkhxcmwxdghyjgft（遷移 t157_starting_score_zero，version 20261130155104）。
-- 呢次上線只作倉庫記錄，唔好再部署一次。
-- 唔好對 cwsj-math-kart 執行。唔包含 service_role／sb_secret_。
-- 唔改舊遷移檔。只更新仍在用嘅函數同欄位預設。
-- 唔改 AI 搜尋分數（best_score int := -100000）。
-- 同一場「下一局」仍然累積 room_players.score，唔好每局重置。

alter table public.room_players alter column score set default 0;

create or replace function mj_private.player_json(p_room uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $fn$
declare
  result jsonb := '[]'::jsonb;
  s int;
  rp public.room_players%rowtype;
  age int;
begin
  for s in 0..3 loop
    select * into rp from public.room_players where room_id = p_room and seat = s;
    if rp.id is null then
      result := result || jsonb_build_array(jsonb_build_object(
        'seat', s, 'name', '等待真人', 'avatar', '', 'isAi', false, 'isEmpty', true,
        'ready', false, 'score', 0, 'connected', true, 'lastSeenAgeSec', 0
      ));
    else
      age := case
        when rp.is_ai then 0
        when rp.last_seen is null then 9999
        else greatest(0, floor(extract(epoch from (now() - rp.last_seen))))::int
      end;
      result := result || jsonb_build_array(jsonb_build_object(
        'seat', s,
        'name', rp.display_name,
        'avatar', rp.avatar,
        'isAi', rp.is_ai,
        'isEmpty', false,
        'ready', rp.is_ready,
        'score', rp.score,
        'connected', rp.is_ai or rp.last_seen > now() - interval '10 seconds',
        'lastSeenAgeSec', age
      ));
    end if;
  end loop;
  return result;
end;
$fn$;

revoke all on function mj_private.player_json(uuid) from public;

comment on function mj_private.player_json(uuid) is
  't157：空位起始分改 0；真人 connected 仍係 10 秒。未部署。';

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
      delta := coalesce((scores->>s)::int, 0) - coalesce((start_scores->>s)::int, 0);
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
    'winnerGain', 0,
    'revealedHands', coalesce(st.hands, '[[],[],[],[]]'::jsonb)
  );
  st := mj_private.add_event(st, jsonb_build_object('type', 'draw_game'));
  return st;
end;
$fn$;


revoke all on function mj_private.declare_draw(mj_private.game_states) from public;

comment on function mj_private.declare_draw(mj_private.game_states) is
  't157：流局分差 fallback 由 1000 改 0。保留 t151 revealedHands。未部署。';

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
    -- t151：只有莊家食糊先連莊。流局（winnerSeat 空）同閒家食糊都要過莊，由下家做東。
    winner := nullif(st.settlement->>'winnerSeat', '')::int;
    if winner is not null and winner = room.dealer_seat then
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
      values (p_room, open_seat, names[1 + open_seat], '🀄', true, true, 0, null);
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
  select coalesce(jsonb_agg(rp.score order by rp.seat), '[0,0,0,0]'::jsonb)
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


revoke all on function mj_private.start_round(uuid) from public;

comment on function mj_private.start_round(uuid) is
  't157：補電腦同開局分數陣列改由 0 起；保留 t151 過莊。未部署。';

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
      if coalesce((m->>'concealed')::boolean, false) and s <> seat and not is_draw then
        m := jsonb_set(m, '{tiles}', '[]'::jsonb, true);
      end if;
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
  't157：等待室／缺分數 fallback 改 0。保留 t151 revealedHands 同暗槓公開。未部署。';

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
  values (room_id, 0, mj_private.clean_name(p_name), coalesce(p_avatar, ''), false, true, 0, uid);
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
  values (room.id, seat, mj_private.clean_name(p_name), coalesce(p_avatar, ''), false, false, 0, uid);
  return mj_private.pack(room.id, 0);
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
        '🀄', true, true, 0, null
      );
    end if;
  else
    delete from public.room_players where room_id = p_room and seat = p_seat and is_ai = true;
  end if;
  return mj_private.pack(p_room, 0);
end;
$$;

create or replace function mj_private.create_room_paomazi(p_win_mode text, p_name text, p_avatar text)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $fn$
declare
  uid uuid;
  code text;
  room_id uuid;
  i int;
  mode text;
begin
  uid := mj_private.require_user();
  mode := coalesce(p_win_mode, '');
  if mode not in ('both', 'selfdraw') then
    raise exception '食糊方式唔啱';
  end if;
  if char_length(coalesce(p_avatar, '')) > 24000 then
    raise exception '頭像太大';
  end if;
  for i in 1..8 loop
    code := lpad((floor(random() * 90000) + 10000)::int::text, 5, '0');
    begin
      insert into public.rooms(code, host_id, min_fan, max_fan, include_flowers, variant, win_mode)
      values (code, uid, 0, 13, false, 'paomazi', mode)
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
$fn$;

revoke all on function mj_private.create_room_paomazi(text, text, text) from public;
grant execute on function mj_private.create_room_paomazi(text, text, text) to authenticated;

notify pgrst, 'reload schema';

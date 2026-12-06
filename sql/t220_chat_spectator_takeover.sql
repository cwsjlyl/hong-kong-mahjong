-- t220：對話氣泡（room_messages + send_chat）、觀戰模式（room_spectators + allHands 僅限觀戰者）、
-- 斷線電腦暫代與輸入房號重連繼續（ai_takeover + reconnect_token + sync_disconnect_takeovers）、
-- 以及 pass_claim 容錯（避免重複點擊或逾時競態報錯）。
-- 保留 t151／t153／t157／t194／t207／t210（二五雞全銃半銃、暗槓公開、實牆流局、莊閒同番、跑馬仔）。

-- ---------------------------------------------------------------------------
-- 1. 資料表欄位與新表
-- ---------------------------------------------------------------------------

alter table public.room_players
  add column if not exists ai_takeover boolean not null default false;

alter table public.room_players
  add column if not exists reconnect_token text;

create index if not exists room_players_reconnect_idx
  on public.room_players (room_id, reconnect_token)
  where reconnect_token is not null;

create table if not exists public.room_spectators (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references public.rooms(id) on delete cascade,
  user_id uuid not null,
  display_name text not null,
  avatar text not null default '',
  last_seen timestamptz not null default now(),
  constraint room_spectators_name_chk check (char_length(display_name) between 1 and 12),
  constraint room_spectators_avatar_chk check (char_length(avatar) <= 24000),
  unique (room_id, user_id)
);

create index if not exists room_spectators_room_idx on public.room_spectators (room_id);
create index if not exists room_spectators_user_idx on public.room_spectators (user_id);

create table if not exists public.room_messages (
  id bigserial primary key,
  room_id uuid not null references public.rooms(id) on delete cascade,
  sender_id uuid not null,
  seat int,
  sender_name text not null,
  body text not null,
  created_at timestamptz not null default now(),
  constraint room_messages_seat_chk check (seat is null or seat between 0 and 3),
  constraint room_messages_name_chk check (char_length(sender_name) between 1 and 12),
  constraint room_messages_body_chk check (char_length(body) between 1 and 80)
);

create index if not exists room_messages_room_id_idx on public.room_messages (room_id, id desc);

alter table public.room_spectators enable row level security;
alter table public.room_messages enable row level security;

revoke all on public.room_spectators from public, anon, authenticated;
revoke all on public.room_messages from public, anon, authenticated;
grant select on public.room_spectators to authenticated;
grant select on public.room_messages to authenticated;

alter table public.room_spectators replica identity full;
alter table public.room_messages replica identity full;

-- ---------------------------------------------------------------------------
-- 2. 成員與觀戰判斷
-- ---------------------------------------------------------------------------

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
  ) or exists (
    select 1 from public.room_spectators
    where room_id = p_room and user_id = auth.uid()
  );
$$;

create or replace function mj_private.is_spectator(p_room uuid)
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, auth, pg_temp
as $$
  select exists (
    select 1 from public.room_spectators
    where room_id = p_room and user_id = auth.uid()
  ) and not exists (
    select 1 from public.room_players
    where room_id = p_room and player_id = auth.uid()
  );
$$;

drop policy if exists spectators_member_select on public.room_spectators;
create policy spectators_member_select on public.room_spectators
for select to authenticated
using (mj_private.is_member(room_id));

drop policy if exists messages_member_select on public.room_messages;
create policy messages_member_select on public.room_messages
for select to authenticated
using (mj_private.is_member(room_id));

-- ---------------------------------------------------------------------------
-- 3. 玩家／觀戰者／對話 JSON 輸出
-- ---------------------------------------------------------------------------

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
  is_connected boolean;
begin
  for s in 0..3 loop
    select * into rp from public.room_players where room_id = p_room and seat = s;
    if rp.id is null then
      result := result || jsonb_build_array(jsonb_build_object(
        'seat', s, 'name', '等待真人', 'avatar', '', 'isAi', false, 'aiTakeover', false,
        'botControlled', false, 'isEmpty', true, 'ready', false, 'score', 0,
        'connected', true, 'lastSeenAgeSec', 0
      ));
    else
      age := case
        when rp.is_ai then 0
        when rp.last_seen is null then 9999
        else greatest(0, floor(extract(epoch from (now() - rp.last_seen))))::int
      end;
      is_connected := rp.is_ai or (not coalesce(rp.ai_takeover, false) and rp.last_seen > now() - interval '15 seconds');
      result := result || jsonb_build_array(jsonb_build_object(
        'seat', s,
        'name', rp.display_name,
        'avatar', rp.avatar,
        'isAi', rp.is_ai,
        'aiTakeover', coalesce(rp.ai_takeover, false),
        'botControlled', rp.is_ai or coalesce(rp.ai_takeover, false),
        'isEmpty', false,
        'ready', rp.is_ready,
        'score', rp.score,
        'connected', is_connected,
        'lastSeenAgeSec', age
      ));
    end if;
  end loop;
  return result;
end;
$fn$;

create or replace function mj_private.spectator_json(p_room uuid)
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'name', rs.display_name,
    'avatar', rs.avatar
  ) order by rs.last_seen desc), '[]'::jsonb)
  from public.room_spectators rs
  where rs.room_id = p_room
    and rs.last_seen > now() - interval '35 seconds';
$$;

create or replace function mj_private.recent_chat_json(p_room uuid)
returns jsonb
language sql
stable
security definer
set search_path = pg_catalog, pg_temp
as $$
  select coalesce(jsonb_agg(row_obj order by row_id asc), '[]'::jsonb)
  from (
    select
      m.id as row_id,
      jsonb_build_object(
        'id', m.id,
        'seat', m.seat,
        'senderName', m.sender_name,
        'body', m.body,
        'isSpectator', m.seat is null,
        'createdAt', m.created_at
      ) as row_obj
    from public.room_messages m
    where m.room_id = p_room
      and m.created_at > now() - interval '12 seconds'
    order by m.id desc
    limit 15
  ) sub;
$$;

-- ---------------------------------------------------------------------------
-- 4. 斷線電腦暫代（ai_takeover）與自動代打
-- ---------------------------------------------------------------------------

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
           and coalesce(rp.ai_takeover, false) = false
       )
    then
      return true;
    end if;
  end loop;
  return false;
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
  is_bot boolean;
  blocker int := null;
  decision jsonb;
begin
  st := mj_private.load_state(p_room);
  if st.phase = 'discard' then
    select (coalesce(rp.is_ai, false) or coalesce(rp.ai_takeover, false))
      into is_bot
    from public.room_players rp
    where rp.room_id = p_room and rp.seat = st.current_turn;
    if coalesce(is_bot, false) = false then return false; end if;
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
      select (coalesce(rp.is_ai, false) or coalesce(rp.ai_takeover, false))
        into is_bot
      from public.room_players rp
      where rp.room_id = p_room and rp.seat = blocker;
      if coalesce(is_bot, false) = false then return false; end if;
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

create or replace function mj_private.sync_disconnect_takeovers(p_room uuid)
returns void
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
as $fn$
declare
  room public.rooms%rowtype;
  st mj_private.game_states%rowtype;
  rp record;
  changed boolean := false;
  should_autoplay boolean := false;
  turn_is_bot boolean := false;
begin
  select * into room from public.rooms where id = p_room;
  if room.id is null or room.status not in ('playing', 'settlement') then
    return;
  end if;

  if not pg_try_advisory_xact_lock(hashtext('mj_takeover_' || p_room::text)) then
    return;
  end if;

  select * into st from mj_private.game_states where room_id = p_room for update skip locked;
  if st.room_id is null then
    return;
  end if;

  for rp in
    select id, seat, display_name
    from public.room_players
    where room_id = p_room
      and is_ai = false
      and coalesce(ai_takeover, false) = false
      and last_seen <= now() - interval '15 seconds'
  loop
    update public.room_players set ai_takeover = true where id = rp.id;
    st := mj_private.add_event(st, jsonb_build_object(
      'type', 'ai_takeover',
      'seat', rp.seat,
      'name', rp.display_name
    ));
    changed := true;
  end loop;

  if changed then
    st.version := st.version + 1;
    perform mj_private.save_state(st);
  end if;

  if st.phase = 'discard' then
    select (coalesce(p.is_ai, false) or coalesce(p.ai_takeover, false))
      into turn_is_bot
    from public.room_players p
    where p.room_id = p_room and p.seat = st.current_turn;
    if coalesce(turn_is_bot, false) then
      should_autoplay := true;
    end if;
  elsif st.phase in ('claim', 'rob') and st.pending is not null then
    if not mj_private.human_still_deciding(st) then
      should_autoplay := true;
    elsif changed then
      should_autoplay := true;
    end if;
  end if;

  if should_autoplay then
    perform mj_private.autoplay(p_room);
  end if;
end;
$fn$;

-- ---------------------------------------------------------------------------
-- 5. build_view（支援玩家與觀戰者；玩家絕不接收其他家手牌）
-- ---------------------------------------------------------------------------

create or replace function mj_private.build_view(p_room uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, pg_temp
as $fn$
declare
  uid uuid;
  room public.rooms%rowtype;
  st mj_private.game_states%rowtype;
  seat int;
  is_spec boolean := false;
  view_seat int;
  s int;
  players jsonb;
  spectators jsonb;
  chats jsonb;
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
  if seat is null then
    if mj_private.is_spectator(p_room) then
      is_spec := true;
    else
      raise exception '你唔喺呢間房';
    end if;
  end if;
  view_seat := coalesce(seat, 0);

  players := mj_private.player_json(p_room);
  spectators := mj_private.spectator_json(p_room);
  chats := mj_private.recent_chat_json(p_room);
  for s in 0..3 loop
    scores := jsonb_set(scores, array[s::text], coalesce(players->s->'score', '0'::jsonb), true);
  end loop;

  select * into st from mj_private.game_states where room_id = p_room;
  if st.room_id is null then
    return jsonb_build_object(
      'roomId', room.id, 'code', room.code, 'status', room.status, 'mySeat', view_seat,
      'isSpectator', is_spec, 'spectators', spectators, 'recentChats', chats,
      'amHost', (not is_spec) and room.host_id = uid, 'rules', mj_private.room_rules(room),
      'dealerSeat', room.dealer_seat, 'roundWind', room.round_wind, 'roundNumber', room.round_number,
      'scores', scores, 'players', players, 'phase', 'waiting', 'currentTurn', 0,
      'dice', jsonb_build_array(1, 1, 1), 'tilesLeft', 0, 'handCounts', jsonb_build_array(0, 0, 0, 0),
      'myHand', '[]'::jsonb, 'allHands', null, 'drawnTile', null, 'melds', '[[],[],[],[]]'::jsonb,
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
      slot := slot || jsonb_build_array(m);
    end loop;
    melds := jsonb_set(melds, array[s::text], slot, true);
  end loop;

  self_actions := jsonb_build_object('canWin', false, 'winBlocked', false, 'totalFan', 0, 'concealedKongs', '[]'::jsonb, 'addedKongs', '[]'::jsonb, 'canDiscard', false);
  if (not is_spec) and st.phase = 'discard' and st.current_turn = seat then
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

  if (not is_spec) and st.pending is not null then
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
    'mySeat', view_seat,
    'isSpectator', is_spec,
    'spectators', spectators,
    'recentChats', chats,
    'amHost', (not is_spec) and room.host_id = uid,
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
    'myHand', case when is_spec then coalesce(st.hands->0, '[]'::jsonb) else coalesce(st.hands->seat, '[]'::jsonb) end,
    'allHands', case when is_spec then coalesce(st.hands, '[[],[],[],[]]'::jsonb) else null end,
    'drawnTile', case when is_spec then st.drawn_tile when st.current_turn = seat then st.drawn_tile else null end,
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

-- ---------------------------------------------------------------------------
-- 6. 入房（等待中入座／斷線重連歸位／開局後觀戰）、離房、重連令牌、對話
-- ---------------------------------------------------------------------------

create or replace function mj_private.register_reconnect_token(p_room uuid, p_token text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, auth, pg_temp
as $$
declare
  uid uuid;
  tok text := nullif(trim(coalesce(p_token, '')), '');
begin
  uid := mj_private.require_user();
  if tok is not null and char_length(tok) <= 80 then
    update public.room_players
    set reconnect_token = tok
    where room_id = p_room and player_id = uid and is_ai = false;
  end if;
  return jsonb_build_object('ok', true, 'view', null, 'events', '[]'::jsonb);
end;
$$;

create or replace function mj_private.join_room(
  p_code text, p_name text, p_avatar text, p_client_token text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
as $fn$
declare
  uid uuid;
  room public.rooms%rowtype;
  seat int;
  s int;
  clean text;
  tok text := nullif(trim(coalesce(p_client_token, '')), '');
  reclaim public.room_players%rowtype;
  st mj_private.game_states%rowtype;
begin
  uid := mj_private.require_user();
  if char_length(coalesce(p_avatar, '')) > 24000 then raise exception '頭像太大'; end if;
  clean := mj_private.clean_name(p_name);

  select * into room from public.rooms where code = trim(p_code);
  if room.id is null then raise exception '找不到呢個房號'; end if;

  -- 先將斷線超過 15 秒嘅座位標為電腦暫代，方便底下重連比對
  if room.status in ('playing', 'settlement') then
    perform mj_private.sync_disconnect_takeovers(room.id);
  end if;

  -- 1) 同一 auth.uid() 已在座位（重連歸位或重複加入）
  select * into reclaim
  from public.room_players
  where room_id = room.id and player_id = uid
  limit 1;

  -- 2) 同一瀏覽器 reconnect_token 歸位（例如重新整理或匿名 session 換過）
  if reclaim.id is null and tok is not null then
    select * into reclaim
    from public.room_players
    where room_id = room.id
      and is_ai = false
      and reconnect_token = tok
    limit 1;
  end if;

  -- 3) 進行中／結算中，有同名真人已斷線／由電腦暫代：認領返原本座位
  if reclaim.id is null and room.status in ('playing', 'settlement') then
    select * into reclaim
    from public.room_players
    where room_id = room.id
      and is_ai = false
      and (coalesce(ai_takeover, false) = true or last_seen <= now() - interval '15 seconds')
      and display_name = clean
    order by seat asc
    limit 1;
  end if;

  if reclaim.id is not null then
    delete from public.room_spectators where room_id = room.id and user_id = uid;
    if reclaim.player_id = room.host_id and reclaim.player_id <> uid then
      update public.rooms set host_id = uid, updated_at = now() where id = room.id;
    end if;
    update public.room_players
    set player_id = uid,
        ai_takeover = false,
        last_seen = now(),
        reconnect_token = coalesce(tok, reconnect_token)
    where id = reclaim.id;

    if room.status in ('playing', 'settlement') and (reclaim.ai_takeover or reclaim.last_seen <= now() - interval '15 seconds') then
      select * into st from mj_private.game_states where room_id = room.id for update;
      if st.room_id is not null then
        st := mj_private.add_event(st, jsonb_build_object(
          'type', 'player_rejoined',
          'seat', reclaim.seat,
          'name', reclaim.display_name
        ));
        st.version := st.version + 1;
        perform mj_private.save_state(st);
      end if;
    end if;
    return mj_private.pack(room.id, 0);
  end if;

  -- 等待室：正常入座
  if room.status = 'waiting' then
    seat := null;
    for s in 0..3 loop
      if not exists (select 1 from public.room_players rp where rp.room_id = room.id and rp.seat = s) then
        seat := s;
        exit;
      end if;
    end loop;
    if seat is null then raise exception '房間已滿'; end if;
    insert into public.room_players(room_id, seat, display_name, avatar, is_ai, is_ready, score, player_id, ai_takeover, reconnect_token)
    values (room.id, seat, clean, coalesce(p_avatar, ''), false, false, 0, uid, false, tok);
    return mj_private.pack(room.id, 0);
  end if;

  -- 開局後（playing / settlement）：非原座玩家加入觀看牌局（觀戰者）
  insert into public.room_spectators(room_id, user_id, display_name, avatar, last_seen)
  values (room.id, uid, clean, coalesce(p_avatar, ''), now())
  on conflict (room_id, user_id) do update set
    display_name = excluded.display_name,
    avatar = excluded.avatar,
    last_seen = now();

  return mj_private.pack(room.id, 0);
end;
$fn$;

create or replace function mj_private.join_room(p_code text, p_name text, p_avatar text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
as $$
begin
  return mj_private.join_room(p_code, p_name, p_avatar, null);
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

  delete from public.room_spectators where room_id = p_room and user_id = uid;

  if room.status = 'waiting' then
    if room.host_id = uid then
      delete from public.rooms where id = p_room;
    else
      delete from public.room_players where room_id = p_room and player_id = uid;
    end if;
  else
    update public.room_players
    set last_seen = 'epoch'::timestamptz,
        ai_takeover = true
    where room_id = p_room and player_id = uid and is_ai = false;
    perform mj_private.sync_disconnect_takeovers(p_room);
  end if;
  return jsonb_build_object('ok', true, 'view', null, 'events', '[]'::jsonb);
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
  if actor is null then raise exception '觀戰中唔可以操作牌局'; end if;
  st := mj_private.load_state(p_room);
  if p_version is not null and p_version <> st.version then
    raise exception 'version_conflict';
  end if;
  update public.room_players rp
  set last_seen = now(), ai_takeover = false
  where rp.room_id = p_room and rp.seat = actor and rp.is_ai = false;
  return st;
end;
$$;

-- pass_claim：若食牌窗已結束或已作答，平滑回傳最新視圖而唔報錯，避免重複點擊或逾時競態彈出提示
create or replace function mj_private.pass_claim(p_room uuid, p_version int)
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
  claims jsonb;
  i int;
  claim jsonb;
  has_open boolean := false;
begin
  perform mj_private.require_user();
  actor := mj_private.my_seat(p_room);
  if actor is null then raise exception '觀戰中唔可以操作牌局'; end if;
  st := mj_private.load_state(p_room);
  update public.room_players rp
  set last_seen = now(), ai_takeover = false
  where rp.room_id = p_room and rp.seat = actor and rp.is_ai = false;

  if st.pending is null or st.phase not in ('claim', 'rob') then
    return mj_private.pack(p_room, st.event_seq);
  end if;
  if p_version is not null and p_version <> st.version then
    -- 若已經過咗呢個食牌窗，直接回最新狀態
    claims := st.pending->'claims';
    for i in 0..coalesce(jsonb_array_length(claims), 0) - 1 loop
      claim := claims->i;
      if (claim->>'seat')::int = actor
         and (claim->'response' is null or claim->'response' = 'null'::jsonb or jsonb_typeof(claim->'response') <> 'object') then
        has_open := true;
      end if;
    end loop;
    if not has_open then
      return mj_private.pack(p_room, st.event_seq);
    end if;
    raise exception 'version_conflict';
  end if;

  claims := st.pending->'claims';
  for i in 0..coalesce(jsonb_array_length(claims), 0) - 1 loop
    claim := claims->i;
    if (claim->>'seat')::int = actor
       and (claim->'response' is null or claim->'response' = 'null'::jsonb or jsonb_typeof(claim->'response') <> 'object') then
      has_open := true;
    end if;
  end loop;
  if not has_open then
    return mj_private.pack(p_room, st.event_seq);
  end if;

  since := st.event_seq;
  st := mj_private.answer_claim(st, actor, 'pass', '[]'::jsonb);
  return mj_private.finish_mutation(p_room, st, since);
end;
$$;

create or replace function mj_private.get_game_view(p_room uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, auth, pg_temp
as $$
declare
  uid uuid;
begin
  uid := mj_private.require_user();
  -- 若玩家係網絡短暫斷線後自動恢復（非主動離開 epoch），恢復真人控制
  update public.room_players
  set last_seen = now(),
      ai_takeover = case when last_seen > '1971-01-01'::timestamptz then false else ai_takeover end
  where room_id = p_room and player_id = uid and is_ai = false;

  update public.room_spectators
  set last_seen = now()
  where room_id = p_room and user_id = uid;

  perform mj_private.sync_disconnect_takeovers(p_room);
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
declare
  uid uuid;
begin
  uid := mj_private.require_user();
  update public.room_players
  set last_seen = now(),
      ai_takeover = case when last_seen > '1971-01-01'::timestamptz then false else ai_takeover end
  where room_id = p_room and player_id = uid and is_ai = false;

  update public.room_spectators
  set last_seen = now()
  where room_id = p_room and user_id = uid;

  perform mj_private.sync_disconnect_takeovers(p_room);
  return jsonb_build_object('ok', true, 'view', null, 'events', '[]'::jsonb);
end;
$$;

create or replace function mj_private.send_chat(p_room uuid, p_body text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, auth, pg_temp
as $fn$
declare
  uid uuid;
  cleaned text;
  rp public.room_players%rowtype;
  rs public.room_spectators%rowtype;
  sender_seat int := null;
  sender_name text := null;
  msg_id bigint;
  msg_at timestamptz;
begin
  uid := mj_private.require_user();
  cleaned := left(trim(coalesce(p_body, '')), 60);
  if char_length(cleaned) < 1 then
    raise exception '訊息唔可以係空白';
  end if;

  select * into rp from public.room_players where room_id = p_room and player_id = uid limit 1;
  if rp.id is not null then
    sender_seat := rp.seat;
    sender_name := rp.display_name;
    update public.room_players set last_seen = now() where id = rp.id;
  else
    select * into rs from public.room_spectators where room_id = p_room and user_id = uid limit 1;
    if rs.id is null then
      raise exception '你唔喺呢間房';
    end if;
    sender_seat := null;
    sender_name := rs.display_name;
    update public.room_spectators set last_seen = now() where id = rs.id;
  end if;

  insert into public.room_messages(room_id, sender_id, seat, sender_name, body)
  values (p_room, uid, sender_seat, sender_name, cleaned)
  returning id, created_at into msg_id, msg_at;

  delete from public.room_messages
  where room_id = p_room
    and id not in (
      select id from public.room_messages
      where room_id = p_room
      order by id desc
      limit 30
    );

  return jsonb_build_object(
    'ok', true,
    'view', null,
    'events', '[]'::jsonb,
    'chat', jsonb_build_object(
      'id', msg_id,
      'seat', sender_seat,
      'senderName', sender_name,
      'body', cleaned,
      'isSpectator', sender_seat is null,
      'createdAt', msg_at
    )
  );
end;
$fn$;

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
  host_takeover boolean := false;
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
  select last_seen, coalesce(ai_takeover, false)
    into host_seen, host_takeover
  from public.room_players
  where room_id = p_room and player_id = room.host_id;
  if room.host_id <> uid and not coalesce(host_takeover, false) and coalesce(host_seen, now()) > now() - interval '15 seconds' then
    raise exception '等房主開局';
  end if;
  if exists (
    select 1 from public.room_players
    where room_id = p_room and is_ai = false and coalesce(ai_takeover, false) = false and is_ready = false
  ) then
    raise exception '仲有人未準備';
  end if;

  if room.status = 'settlement' then
    select * into st from mj_private.game_states where room_id = p_room;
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
  update public.room_players set last_seen = now(), ai_takeover = false where room_id = p_room and player_id = uid;
  return mj_private.pack(p_room, before_seq);
end;
$fn$;

-- ---------------------------------------------------------------------------
-- 7. 公開 RPC 薄包裝與權限
-- ---------------------------------------------------------------------------

create or replace function public.join_room(p_code text, p_name text, p_avatar text, p_client_token text)
returns jsonb language plpgsql security invoker set search_path = pg_catalog, pg_temp
as $$ begin return mj_private.join_room(p_code, p_name, p_avatar, p_client_token); end $$;

create or replace function public.join_room(p_code text, p_name text, p_avatar text)
returns jsonb language plpgsql security invoker set search_path = pg_catalog, pg_temp
as $$ begin return mj_private.join_room(p_code, p_name, p_avatar, null); end $$;

create or replace function public.register_reconnect_token(p_room_id uuid, p_token text)
returns jsonb language plpgsql security invoker set search_path = pg_catalog, pg_temp
as $$ begin return mj_private.register_reconnect_token(p_room_id, p_token); end $$;

create or replace function public.send_chat(p_room_id uuid, p_body text)
returns jsonb language plpgsql security invoker set search_path = pg_catalog, pg_temp
as $$ begin return mj_private.send_chat(p_room_id, p_body); end $$;

revoke all on function mj_private.is_member(uuid) from public;
revoke all on function mj_private.is_spectator(uuid) from public;
revoke all on function mj_private.player_json(uuid) from public;
revoke all on function mj_private.spectator_json(uuid) from public;
revoke all on function mj_private.recent_chat_json(uuid) from public;
revoke all on function mj_private.human_still_deciding(mj_private.game_states) from public;
revoke all on function mj_private.try_step(uuid) from public;
revoke all on function mj_private.sync_disconnect_takeovers(uuid) from public;
revoke all on function mj_private.build_view(uuid) from public;
revoke all on function mj_private.join_room(text, text, text) from public;
revoke all on function mj_private.join_room(text, text, text, text) from public;
revoke all on function mj_private.register_reconnect_token(uuid, text) from public;
revoke all on function mj_private.leave_room(uuid) from public;
revoke all on function mj_private.mutate(uuid, int) from public;
revoke all on function mj_private.pass_claim(uuid, int) from public;
revoke all on function mj_private.get_game_view(uuid) from public;
revoke all on function mj_private.touch_presence(uuid) from public;
revoke all on function mj_private.send_chat(uuid, text) from public;
revoke all on function mj_private.start_round(uuid) from public;

revoke all on function public.join_room(text, text, text) from public;
revoke all on function public.join_room(text, text, text, text) from public;
revoke all on function public.register_reconnect_token(uuid, text) from public;
revoke all on function public.send_chat(uuid, text) from public;

grant execute on function
  public.join_room(text, text, text),
  public.join_room(text, text, text, text),
  public.register_reconnect_token(uuid, text),
  public.send_chat(uuid, text),
  mj_private.is_member(uuid),
  mj_private.is_spectator(uuid),
  mj_private.join_room(text, text, text),
  mj_private.join_room(text, text, text, text),
  mj_private.register_reconnect_token(uuid, text),
  mj_private.leave_room(uuid),
  mj_private.pass_claim(uuid, int),
  mj_private.get_game_view(uuid),
  mj_private.touch_presence(uuid),
  mj_private.send_chat(uuid, text),
  mj_private.start_round(uuid)
to authenticated;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    begin alter publication supabase_realtime add table public.room_spectators; exception when duplicate_object then null; end;
    begin alter publication supabase_realtime add table public.room_messages; exception when duplicate_object then null; end;
  end if;
end $$;

notify pgrst, 'reload schema';

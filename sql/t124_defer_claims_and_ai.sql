-- t124：人類考慮窗未完伺服器唔結算；電腦棄牌會避開出銃同埋下家上。無改表結構。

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
  room public.rooms%rowtype;
  seat_wind text;
  round_wind text;
  winds text[] := array['E', 'S', 'W', 'N'];
begin
  hand := mj_private.arr(st.hands -> p_seat);
  select * into room from public.rooms where id = st.room_id;
  seat_wind := winds[((p_seat - coalesce(room.dealer_seat, 0) + 4) % 4) + 1];
  round_wind := case coalesce(room.round_wind, '東')
    when '東' then 'E' when '南' then 'S' when '西' then 'W' when '北' then 'N' else 'E' end;
  foreach tile in array hand loop
    if mj_private.is_flower(tile) then continue; end if;
    select count(*) into cnt from unnest(hand) u where u = tile;
    score := floor(random() * 4)::int;
    if mj_private.tile_is_honor(tile) then
      score := score + case
        when cnt = 1 and tile in (seat_wind, round_wind, 'Z', 'F', 'B') then 35
        when cnt = 1 then 90
        when cnt = 2 then -30
        else -70
      end;
    else
      if cnt = 1 then score := score + 40; else score := score - 20; end if;
    end if;
    score := score - mj_private.deal_in_danger(st, p_seat, tile);
    score := score - mj_private.chi_in_danger(st, p_seat, tile);
    if score > best_score then
      best_score := score;
      best := tile;
    end if;
  end loop;
  return best;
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
      if coalesce(claim->'actions', '[]'::jsonb) @> '["win"]'::jsonb then
        st := mj_private.answer_claim(st, blocker, 'win', '[]'::jsonb);
      elsif coalesce(claim->'actions', '[]'::jsonb) @> '["kong"]'::jsonb then
        st := mj_private.answer_claim(st, blocker, 'kong', '[]'::jsonb);
      elsif coalesce(claim->'actions', '[]'::jsonb) @> '["pong"]'::jsonb and random() < 0.65 then
        st := mj_private.answer_claim(st, blocker, 'pong', '[]'::jsonb);
      elsif coalesce(claim->'actions', '[]'::jsonb) @> '["chi"]'::jsonb and random() < 0.5 then
        st := mj_private.answer_claim(st, blocker, 'chi', claim->'chiCombos'->0->'tiles');
      else
        st := mj_private.answer_claim(st, blocker, 'pass', '[]'::jsonb);
      end if;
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


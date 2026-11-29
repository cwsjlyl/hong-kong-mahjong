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
begin
  hand := mj_private.arr(st.hands -> p_seat);
  my_melds := coalesce(st.melds->p_seat, '[]'::jsonb);
  main := mj_private.main_suit(hand, my_melds);
  foreach tile in array hand loop
    if mj_private.is_flower(tile) then continue; end if;
    select count(*) into cnt from unnest(hand) u where u = tile;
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
begin
  actions := coalesce(claim->'actions', '[]'::jsonb);
  -- 食糊優先；未夠起糊只有 win-low，唔會當贏。
  if actions @> '["win"]'::jsonb then
    return jsonb_build_object('action', 'win', 'tiles', '[]'::jsonb);
  end if;
  tile := coalesce(st.pending->>'tile', st.last_discard->>'tile');
  hand := mj_private.arr(st.hands -> p_seat);
  main := mj_private.main_suit(hand, coalesce(st.melds->p_seat, '[]'::jsonb));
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

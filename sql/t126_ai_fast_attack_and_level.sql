-- t126／t127：電腦三個水平（魚腩／正常／雀神），雀神用快攻止蝕。
-- 無改計分規則。rooms.ai_level 預設「正常」。
-- 唔好對活躍專案執行呢份遷移，除非李主任之後批准部署。

alter table public.rooms
  add column if not exists ai_level text not null default '正常';

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'rooms_ai_level_chk'
  ) then
    alter table public.rooms
      add constraint rooms_ai_level_chk check (ai_level in ('魚腩', '正常', '雀神'));
  end if;
end $$;

create or replace function mj_private.normalize_ai_level(p_level text)
returns text
language sql
immutable
set search_path = pg_catalog, pg_temp
as $$
  select case when p_level in ('魚腩', '雀神') then p_level else '正常' end;
$$;

create or replace function mj_private.set_ai_level(p_room_id uuid, p_level text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  uid uuid := auth.uid();
  room public.rooms%rowtype;
  level text;
begin
  select * into room from public.rooms where id = p_room_id;
  if room.id is null then raise exception '搵唔到呢間房'; end if;
  if room.host_id is distinct from uid then raise exception '只有房主可以改電腦水平'; end if;
  level := mj_private.normalize_ai_level(p_level);
  update public.rooms set ai_level = level, updated_at = now() where id = p_room_id;
  return mj_private.get_game_view(p_room_id);
end;
$$;

create or replace function public.set_ai_level(p_room_id uuid, p_level text)
returns jsonb
language plpgsql
security invoker
set search_path = pg_catalog, pg_temp
as $$
begin
  return mj_private.set_ai_level(p_room_id, p_level);
end;
$$;

grant execute on function public.set_ai_level(uuid, text) to authenticated;
grant execute on function mj_private.set_ai_level(uuid, text) to authenticated;

-- pick_discard 同 ai_decide_claim 見 schema.sql 同步版本（三個水平）。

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

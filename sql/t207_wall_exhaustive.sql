-- t207：牌牆顯示同可摸隻數跟實際剩餘；有花／無花、香港／跑馬仔都要摸完先流局。
-- 不再預留 14 隻死牆。開槓／補花仍由牆尾抽，但牆尾唔扣起不能用完嘅牌。
-- 只寫本機，未部署。

-- 可摸隻數＝牆內實際剩餘（唔減 dead_reserve）。
create or replace function mj_private.live_count(st mj_private.game_states)
returns int
language sql
immutable
set search_path = pg_catalog, pg_temp
as $$
  select greatest(0, coalesce(cardinality(st.wall), 0));
$$;

-- 開局唔再寫死牆 14。live_count 已唔扣 dead_reserve，呢度一併歸零以免舊欄誤導。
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

comment on function mj_private.live_count(mj_private.game_states) is
  't207 未部署：可摸牌牆隻數為 wall 實際剩餘，流局要摸完先算。';

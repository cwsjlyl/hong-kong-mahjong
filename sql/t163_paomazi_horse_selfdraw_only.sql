-- t163：跑馬仔獎馬只有自摸先翻。
-- 以 t137 mj_private.settle_win_paomazi 最新版本為底，只改翻馬條件；後續遷移未覆寫此函數。
-- 本機已寫好，尚未部署。請勿 apply_migration / execute_sql。
-- 唔好對 cwsj-math-kart 執行。唔包含 service_role／sb_secret_。
-- 唔改舊遷移檔。
--
-- 規則：只有 p_self 先翻牌牆尾獎馬、先消耗牌牆、先計中馬／唔中馬。
-- 點炮同搶槓胡不翻馬；底分仍 10；pattern 只寫「推倒胡」。
-- 牌牆空時自摸仍可以食，只是無馬。香港麻雀不要加獎馬。

-- 跑馬仔食糊：只有自摸先翻 1 隻獎馬，只計食糊者自己嘅馬；底分 10。點炮同搶槓胡唔翻馬。
create or replace function mj_private.settle_win_paomazi(
  st mj_private.game_states,
  p_seat integer,
  p_self boolean,
  p_rob boolean
)
returns mj_private.game_states
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $fn$
declare
  room public.rooms%rowtype;
  horse_tile text := null;
  horse_hit boolean := false;
  horse_label text;
  unit int;
  shares int;
  winner_gain int;
  payer int;
  s int;
  delta int;
  deltas jsonb := '[]'::jsonb;
  scores jsonb := '[]'::jsonb;
  breakdown jsonb;
begin
  select * into room from public.rooms where id = st.room_id;
  if not p_self and not p_rob and coalesce(room.win_mode, 'both') = 'selfdraw' then
    raise exception '呢房只能自摸';
  end if;
  if not mj_private.paomazi_can_win(mj_private.arr(st.hands -> p_seat), coalesce(st.melds -> p_seat, '[]'::jsonb)) then
    raise exception '未食到';
  end if;

  if not p_self then
    payer := nullif(st.pending->>'fromSeat', '')::int;
  else
    payer := null;
  end if;

  -- 只有自摸先翻獎馬、先消耗牌牆尾；點炮同搶槓胡唔翻馬、唔扣牆。
  if p_self and cardinality(coalesce(st.wall, '{}'::text[])) > 0 then
    horse_tile := st.wall[cardinality(st.wall)];
    if cardinality(st.wall) = 1 then
      st.wall := '{}'::text[];
    else
      st.wall := st.wall[1:cardinality(st.wall) - 1];
    end if;
    st.dead_reserve := greatest(0, coalesce(st.dead_reserve, 0) - 1);
  end if;
  horse_hit := horse_tile is not null and mj_private.is_winner_horse(horse_tile, p_seat, room.dealer_seat);
  horse_label := case
    when horse_tile is not null then mj_private.tile_label(horse_tile)
    when p_self then '無（牌牆已空）'
    else null
  end;
  unit := case when horse_hit then 20 else 10 end;
  shares := case when p_self or p_rob then 3 else 1 end;
  winner_gain := unit * shares;

  for s in 0..3 loop
    if p_rob then
      if s = p_seat then
        delta := winner_gain;
      elsif payer is not null and s = payer then
        delta := -winner_gain;
      else
        delta := 0;
      end if;
    elsif p_self then
      delta := case when s = p_seat then unit * 3 else -unit end;
    else
      if s = p_seat then
        delta := unit;
      elsif payer is not null and s = payer then
        delta := -unit;
      else
        delta := 0;
      end if;
    end if;
    update public.room_players rp
       set score = rp.score + delta
     where rp.room_id = st.room_id and rp.seat = s;
    deltas := deltas || jsonb_build_array(delta);
  end loop;

  select coalesce(jsonb_agg(rp.score order by rp.seat), '[]'::jsonb) into scores
  from public.room_players rp where rp.room_id = st.room_id;

  breakdown := jsonb_build_array(jsonb_build_object('name', '基本分', 'points', 10, 'note', '底分 10 分'));
  if horse_tile is not null then
    breakdown := breakdown || jsonb_build_array(jsonb_build_object(
      'name', case when horse_hit then '中馬' else '唔中馬' end,
      'points', case when horse_hit then 10 else 0 end,
      'note', case
        when horse_hit then '獎馬 ' || horse_label || '，中咗，每份加 10 分'
        else '獎馬 ' || horse_label || '，唔中'
      end
    ));
  end if;
  if p_self then
    breakdown := breakdown || jsonb_build_array(jsonb_build_object('name', '自摸', 'points', 0, 'note', '三家各畀 ' || unit || ' 分'));
  elsif p_rob then
    breakdown := breakdown || jsonb_build_array(jsonb_build_object('name', '搶槓胡', 'points', 0, 'note', '開槓者包三家，共畀 ' || winner_gain || ' 分'));
  else
    breakdown := breakdown || jsonb_build_array(jsonb_build_object('name', '點炮', 'points', 0, 'note', '出銃者畀 ' || unit || ' 分'));
  end if;

  st.settlement := jsonb_build_object(
    'kind', 'win',
    'variant', 'paomazi',
    'winnerSeat', p_seat,
    'isSelfDraw', p_self,
    'isRobKong', p_rob,
    'patternName', case when p_self and horse_tile is not null and horse_hit then '推倒胡 · 中馬' when p_self and horse_tile is not null then '推倒胡 · 唔中馬' else '推倒胡' end,
    'breakdown', breakdown,
    'rawFan', 0,
    'scoredFan', 0,
    'capped', false,
    'payPerPlayer', unit,
    'winnerGain', winner_gain,
    'horseHit', horse_hit,
    'horseTile', horse_tile,
    'horseLabel', horse_label,
    'unit', unit,
    'baseScore', 10,
    'deltas', deltas,
    'scores', scores,
    'hand', st.hands -> p_seat,
    'melds', st.melds -> p_seat
  );
  st.phase := 'settlement';
  st.pending := null;
  st.drawn_tile := null;
  st := mj_private.add_event(st, jsonb_build_object(
    'type', case when p_self then 'self_draw' when p_rob then 'rob_kong_win' else 'win' end,
    'seat', p_seat,
    'patternName', st.settlement->>'patternName',
    'horseHit', horse_hit,
    'horseTile', horse_tile,
    'unit', unit,
    'winnerGain', winner_gain
  ));
  return st;
end;
$fn$;

revoke all on function mj_private.settle_win_paomazi(mj_private.game_states, integer, boolean, boolean) from public;

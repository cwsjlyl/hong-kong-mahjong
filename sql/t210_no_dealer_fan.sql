-- t210：莊閒一樣計番，唔再加「莊家」1 番。
-- 李主任兩次確認：莊家食糊唔會加多一番。自摸 +1 番保留。
-- 只改計番：score_hand（十三幺）同 score_sets 移走 isDealer 加番區塊。
-- 全銃／半銃、二五雞、1 元＝10 分、跑馬仔、連莊邏輯唔改。
-- 只寫本機，未部署。唔好對任何 Supabase 專案執行呢份遷移。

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
      -- 莊閒一樣計番，十三幺亦唔加莊家番。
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
  -- 莊閒一樣計番，唔因 isDealer 加「莊家」番。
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

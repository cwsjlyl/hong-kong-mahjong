-- t153：1) 修正連線上牌因為 @> 同 -> 優先次序而被解讀成 boolean -> unknown；
-- 2) 真人斷線 10 秒未返嚟時，player_json 標 connected=false，等前端通知全體離房。
-- 只寫喺本機，未部署。等李主任審完先至對麻雀專案 cqpmpkhxcmwxdghyjgft 部署。
-- 唔好對 cwsj-math-kart 執行。唔包含 service_role／sb_secret_。
-- 依賴已部署嘅 answer_claim／player_json（init）同 t151 build_view。

-- Postgres 入面 @> 同 -> 都屬同一優先級、左結合。
-- 所以 p_tiles @> combo->'tiles' 會被解讀成 (p_tiles @> combo) -> 'tiles'
-- 即 boolean -> unknown，正係李主任截圖嗰個錯誤。
-- 用獨立函數先取 tiles，避免再踩優先次序陷阱。
create or replace function mj_private.jsonb_tiles_match(p_left jsonb, p_right jsonb)
returns boolean
language sql
immutable
set search_path = pg_catalog, pg_temp
as $fn$
  select coalesce(p_left, '[]'::jsonb) @> coalesce(p_right, '[]'::jsonb)
     and coalesce(p_right, '[]'::jsonb) @> coalesce(p_left, '[]'::jsonb);
$fn$;

revoke all on function mj_private.jsonb_tiles_match(jsonb, jsonb) from public;

comment on function mj_private.jsonb_tiles_match(jsonb, jsonb) is
  't153：比較兩組牌面 jsonb 陣列是否相同。未部署。';

create or replace function mj_private.answer_claim(st mj_private.game_states, p_seat integer, p_action text, p_tiles jsonb)
returns mj_private.game_states
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $fn$
declare
  claims jsonb;
  i int;
  claim jsonb;
  found boolean := false;
begin
  if st.pending is null or st.phase not in ('claim', 'rob') then
    raise exception '而家冇牌可以食';
  end if;
  claims := st.pending->'claims';
  for i in 0..coalesce(jsonb_array_length(claims), 0) - 1 loop
    claim := claims->i;
    if (claim->>'seat')::int <> p_seat then continue; end if;
    if claim->'response' is not null and claim->'response' <> 'null'::jsonb and claim->>'response' is not null then
      raise exception '你已經應過';
    end if;
    if p_action <> 'pass' and not coalesce(claim->'actions', '[]'::jsonb) @> jsonb_build_array(p_action) then
      raise exception '未夠番';
    end if;
    if p_action = 'chi' then
      if not exists (
        select 1 from jsonb_array_elements(coalesce(claim->'chiCombos', '[]'::jsonb)) combo
        where mj_private.jsonb_tiles_match(combo->'tiles', p_tiles)
      ) then
        raise exception '上牌組合唔啱';
      end if;
    end if;
    claims := jsonb_set(claims, array[i::text, 'response'], jsonb_build_object('action', p_action, 'tiles', coalesce(p_tiles, '[]'::jsonb)), true);
    found := true;
    exit;
  end loop;
  if not found then
    raise exception '你唔使應呢隻牌';
  end if;
  st.pending := jsonb_set(st.pending, '{claims}', claims, true);
  return mj_private.resolve_pending(st);
end;
$fn$;

revoke all on function mj_private.answer_claim(mj_private.game_states, integer, text, jsonb) from public;

comment on function mj_private.answer_claim(mj_private.game_states, integer, text, jsonb) is
  't153：上牌組合比對改用 jsonb_tiles_match，唔再寫 p_tiles @> combo->''tiles''。未部署。';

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
        'ready', false, 'score', 1000, 'connected', true, 'lastSeenAgeSec', 0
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
  't153：真人 connected 改為 10 秒內有 last_seen；並帶 lastSeenAgeSec 等前端通知全體離房。未部署。';

notify pgrst, 'reload schema';

-- t221：當最後一位真人玩家離開連線遊戲時，自動終止該牌局並刪除房間資料。
-- 保留 t220 嘅斷線電腦暫代（突發斷線仍可重新輸入房號歸位）、觀戰模式與對話氣泡。

create or replace function mj_private.leave_room(p_room uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = pg_catalog, pg_temp
as $fn$
declare
  uid uuid;
  room public.rooms%rowtype;
  was_seated boolean := false;
  remaining_humans int := 0;
begin
  uid := mj_private.require_user();

  -- 鎖定房間列，避免最後兩位玩家同時點擊離開時出現競態殘留
  select * into room from public.rooms where id = p_room for update;
  if room.id is null then
    return jsonb_build_object('ok', true, 'terminated', true, 'view', null, 'events', '[]'::jsonb);
  end if;

  delete from public.room_spectators where room_id = p_room and user_id = uid;

  if room.status = 'waiting' then
    if room.host_id = uid then
      delete from public.rooms where id = p_room;
      return jsonb_build_object('ok', true, 'terminated', true, 'view', null, 'events', '[]'::jsonb);
    else
      delete from public.room_players where room_id = p_room and player_id = uid;
      select count(*) into remaining_humans
      from public.room_players
      where room_id = p_room and is_ai = false;

      if remaining_humans = 0 then
        delete from public.rooms where id = p_room;
        return jsonb_build_object('ok', true, 'terminated', true, 'view', null, 'events', '[]'::jsonb);
      end if;
    end if;
  else
    update public.room_players
    set last_seen = 'epoch'::timestamptz,
        ai_takeover = true
    where room_id = p_room and player_id = uid and is_ai = false;
    was_seated := found;

    if was_seated then
      -- 檢查仲有冇其他在線真人玩家（排除剛離開者、AI、已電腦暫代及超過 15 秒無心跳者）
      select count(*) into remaining_humans
      from public.room_players
      where room_id = p_room
        and is_ai = false
        and coalesce(ai_takeover, false) = false
        and last_seen > now() - interval '15 seconds';

      if remaining_humans = 0 then
        -- 最後一人離開：直接終止牌局（ON DELETE CASCADE 會一併清理 room_players、game_states、game_public、room_spectators、room_messages）
        delete from public.rooms where id = p_room;
        return jsonb_build_object('ok', true, 'terminated', true, 'view', null, 'events', '[]'::jsonb);
      end if;

      perform mj_private.sync_disconnect_takeovers(p_room);
    end if;
  end if;

  return jsonb_build_object('ok', true, 'terminated', false, 'view', null, 'events', '[]'::jsonb);
end;
$fn$;

revoke all on function mj_private.leave_room(uuid) from public;
grant execute on function mj_private.leave_room(uuid) to authenticated;

notify pgrst, 'reload schema';

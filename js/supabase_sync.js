/**
 * Supabase 客戶端。只會用 anon／publishable key 加匿名登入。
 * 手牌同牌牆靠 RPC 攞，呢度唔會 select 原始 game state。
 */

import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.49.4/+esm";

const URL_KEY = "mj_sb_url";
const KEY_KEY = "mj_sb_key";

let client = null;
let channel = null;

export function loadStoredConfig() {
  return {
    url: localStorage.getItem(URL_KEY) || "",
    key: localStorage.getItem(KEY_KEY) || "",
  };
}

export function connected() {
  return !!client;
}

function looksLikeServiceRole(key) {
  const parts = String(key || "").split(".");
  if (parts.length < 2) return false;
  try {
    const padded = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const json = JSON.parse(atob(padded));
    return json.role === "service_role";
  } catch (err) {
    return false;
  }
}

export async function connect(url, key) {
  if (!url || !key) return { ok: false, message: "請填 URL 同 anon key。" };
  if (!/^https:\/\//i.test(url)) return { ok: false, message: "URL 要以 https:// 開頭。" };
  if (looksLikeServiceRole(key) || /service_role/i.test(key)) {
    return { ok: false, message: "唔可以喺網頁貼 service_role。請用 anon 或 publishable key。" };
  }
  try {
    const next = createClient(url, key, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
    });
    const existing = await next.auth.getSession();
    if (!existing.data.session) {
      const signed = await next.auth.signInAnonymously();
      if (signed.error) {
        return { ok: false, message: "匿名登入失敗。請喺 Supabase 啟用 Anonymous sign-ins。" };
      }
    }
    client = next;
    return { ok: true };
  } catch (err) {
    client = null;
    return { ok: false, message: "連唔上 Supabase。" };
  }
}

export async function saveAndConnect(url, key) {
  const result = await connect(url, key);
  if (!result.ok) return result;
  localStorage.setItem(URL_KEY, url);
  localStorage.setItem(KEY_KEY, key);
  return result;
}

export async function clearConfig() {
  localStorage.removeItem(URL_KEY);
  localStorage.removeItem(KEY_KEY);
  if (channel) {
    await client.removeChannel(channel);
    channel = null;
  }
  if (client) await client.auth.signOut();
  client = null;
}

async function call(name, args) {
  if (!client) return { ok: false, message: "未連線，而家係單機模式。" };
  const { data, error } = await client.rpc(name, args);
  if (error) return { ok: false, message: error.message || "動作失敗" };
  if (data && data.ok === false) return { ok: false, message: data.message || "動作失敗" };
  return { ok: true, view: data.view, events: data.events || [] };
}

export function createRoom(input) {
  return call("create_room", {
    p_min_fan: input.minFan,
    p_max_fan: input.maxFan,
    p_include_flowers: input.includeFlowers,
    p_name: input.name,
    p_avatar: input.avatar,
  });
}

export function joinRoom(input) {
  return call("join_room", { p_code: input.code, p_name: input.name, p_avatar: input.avatar });
}

export function leaveRoom(roomId) {
  return call("leave_room", { p_room_id: roomId });
}

export function toggleReady(roomId) {
  return call("toggle_ready", { p_room_id: roomId });
}

export function setSeatAi(roomId, seat, makeAi) {
  return call("set_seat_ai", { p_room_id: roomId, p_seat: seat, p_make_ai: makeAi });
}

export function startRound(roomId) {
  return call("start_round", { p_room_id: roomId });
}

export function getGameView(roomId) {
  return call("get_game_view", { p_room_id: roomId });
}

export function discardTile(roomId, tile, version) {
  return call("discard_tile", { p_room_id: roomId, p_tile: tile, p_version: version });
}

export function claimChi(roomId, tileA, tileB, version) {
  return call("claim_chi", { p_room_id: roomId, p_tile_a: tileA, p_tile_b: tileB, p_version: version });
}

export function claimPong(roomId, version) {
  return call("claim_pong", { p_room_id: roomId, p_version: version });
}

export function claimKong(roomId, tile, version) {
  return call("claim_kong", { p_room_id: roomId, p_tile: tile, p_version: version });
}

export function winHand(roomId, version) {
  return call("win_hand", { p_room_id: roomId, p_version: version });
}

export function passClaim(roomId, version) {
  return call("pass_claim", { p_room_id: roomId, p_version: version });
}

export function drawTile(roomId, version) {
  return call("draw_tile", { p_room_id: roomId, p_version: version });
}

export function touch(roomId) {
  if (!client || !roomId) return;
  client.rpc("touch_presence", { p_room_id: roomId });
}

export function subscribe(roomId, onChange) {
  if (!client) return;
  if (channel) client.removeChannel(channel);
  let pending = 0;
  const fire = () => {
    pending += 1;
    const token = pending;
    setTimeout(() => {
      if (token === pending) onChange();
    }, 120);
  };
  channel = client.channel(`room-${roomId}`)
    .on("postgres_changes", { event: "*", schema: "public", table: "game_public", filter: `room_id=eq.${roomId}` }, fire)
    .on("postgres_changes", { event: "*", schema: "public", table: "room_players", filter: `room_id=eq.${roomId}` }, fire)
    .on("postgres_changes", { event: "*", schema: "public", table: "rooms", filter: `id=eq.${roomId}` }, fire)
    .subscribe((status) => {
      if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") onChange();
    });
}

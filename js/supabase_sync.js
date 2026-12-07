/**
 * Supabase 客戶端。頁面一開就用課堂公開網址同 publishable key 匿名登入。
 * 舊版 anon JWT 只會喺 publishable key 登入失敗時先用。
 * 手牌同牌牆靠 RPC 攞，呢度唔會 select 原始 game state。
 */

import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.49.4/+esm";
import { RECONNECT_BUFFER_MS, createReconnectBuffer } from "./reconnect.js";

const URL_KEY = "mj_sb_url";
const KEY_KEY = "mj_sb_key";

const BUILTIN_URL = "https://cqpmpkhxcmwxdghyjgft.supabase.co";
const BUILTIN_PUBLISHABLE_KEY = "sb_publishable_4Vv8wFvfS-2uDL1WIVBHfA_idkrvdLL";
const BUILTIN_ANON_JWT = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImNxcG1wa2h4Y213eGRnaHlqZ2Z0Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTU4NjUzOTMsImV4cCI6MjExMTQ0MTM5M30.0sfLxEHaeJY-ik2HJjyN8vn-SJQtHzXtDi1jx6XW4Sg";

let client = null;
let channel = null;
let pending = null;

let roomReconnect = null;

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
    let padded = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    while (padded.length % 4) padded += "=";
    const json = JSON.parse(atob(padded));
    return json.role === "service_role";
  } catch (err) {
    return false;
  }
}

function isBuiltinPair(url, key) {
  const normalized = String(url || "").replace(/\/$/, "");
  return normalized === BUILTIN_URL && (key === BUILTIN_PUBLISHABLE_KEY || key === BUILTIN_ANON_JWT);
}

export async function connect(url, key) {
  if (!url || !key) return { ok: false, message: "請填 URL 同 anon key。" };
  if (!/^https:\/\//i.test(url)) return { ok: false, message: "URL 要以 https:// 開頭。" };
  if (looksLikeServiceRole(key) || /service_role/i.test(key) || /^sb_secret_/i.test(String(key).trim())) {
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
    } else {
      const user = await next.auth.getUser();
      if (user.error) {
        try { await next.auth.signOut(); } catch (err) { /* 舊 session 用唔到就清咗再登 */ }
        const signed = await next.auth.signInAnonymously();
        if (signed.error) {
          return { ok: false, message: "匿名登入失敗。請喺 Supabase 啟用 Anonymous sign-ins。" };
        }
      }
    }
    if (channel && client && client !== next) {
      try { await client.removeChannel(channel); } catch (err) { /* 舊頻道收埋 */ }
      channel = null;
    }
    client = next;
    return { ok: true };
  } catch (err) {
    return { ok: false, message: "連唔上 Supabase。" };
  }
}

async function connectBuiltIn() {
  const primary = await connect(BUILTIN_URL, BUILTIN_PUBLISHABLE_KEY);
  if (primary.ok) return primary;
  return connect(BUILTIN_URL, BUILTIN_ANON_JWT);
}

async function runAutoConnect() {
  const stored = loadStoredConfig();
  if (stored.url && stored.key && !isBuiltinPair(stored.url, stored.key)) {
    const override = await connect(stored.url, stored.key);
    if (override.ok) return override;
  }
  return connectBuiltIn();
}

export function autoConnect() {
  if (client) return Promise.resolve({ ok: true });
  if (!pending) {
    pending = runAutoConnect().finally(() => {
      pending = null;
    });
  }
  return pending;
}

export async function saveAndConnect(url, key) {
  const result = await connect(url, key);
  if (!result.ok) return result;
  localStorage.setItem(URL_KEY, url);
  localStorage.setItem(KEY_KEY, key);
  return result;
}

async function dropClient() {
  if (channel && client) {
    try { await client.removeChannel(channel); } catch (err) { /* 離開設定時頻道可能已經收咗 */ }
  }
  channel = null;
  if (client) {
    try { await client.auth.signOut(); } catch (err) { /* 登出失敗都要切返課堂連線 */ }
  }
  client = null;
}

export async function clearConfig() {
  localStorage.removeItem(URL_KEY);
  localStorage.removeItem(KEY_KEY);
  await dropClient();
  return autoConnect();
}

const CLIENT_TOKEN_KEY = "mj_client_token";

export function getClientToken() {
  try {
    let tok = localStorage.getItem(CLIENT_TOKEN_KEY);
    if (!tok) {
      tok = (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function")
        ? crypto.randomUUID()
        : `mj-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
      localStorage.setItem(CLIENT_TOKEN_KEY, tok);
    }
    return tok;
  } catch (err) {
    return "";
  }
}

async function call(name, args) {
  if (!client) return { ok: false, message: "未連線，而家係單機模式。" };
  const { data, error } = await client.rpc(name, args);
  if (error) return { ok: false, message: error.message || "動作失敗" };
  if (data && data.ok === false) return { ok: false, message: data.message || "動作失敗" };
  return {
    ok: true,
    view: data ? data.view : null,
    events: (data && data.events) || [],
    chat: data && data.chat ? data.chat : null,
    terminated: !!(data && data.terminated),
  };
}

function looksLikeMissingChongArg(message) {
  const text = String(message || "");
  return /p_chong_mode|chong_mode|could not find the function/i.test(text)
    || /function public\.create_room/i.test(text)
    || /schema cache/i.test(text);
}

function looksLikeMissingJoinTokenArg(message) {
  const text = String(message || "");
  return /p_client_token|could not find the function|function public\.join_room|schema cache/i.test(text);
}

export async function createRoom(input) {
  if (input.variant === "paomazi") {
    return createPaoMaZaiRoom(input);
  }
  const args = {
    p_min_fan: input.minFan,
    p_max_fan: input.maxFan,
    p_include_flowers: input.includeFlowers,
    p_name: input.name,
    p_avatar: input.avatar,
    p_chong_mode: input.chongMode === "half" ? "half" : "full",
  };
  let result = await call("create_room", args);
  if (!result.ok && looksLikeMissingChongArg(result.message)) {
    // 新參數未部署時退回舊簽名；舊房／舊函數會當全銃制（或仍用舊三家均付，直至遷移上線）。
    delete args.p_chong_mode;
    result = await call("create_room", args);
  }
  if (result.ok && result.view && result.view.roomId) {
    registerReconnectToken(result.view.roomId).catch(() => {});
  }
  return result;
}

/** 連線跑馬仔。函數未部署時回傳失敗，由大廳改為本機開房。唔會改現有 create_room 參數。 */
export async function createPaoMaZaiRoom(input) {
  const result = await call("create_room_paomazi", {
    p_win_mode: input.winMode === "selfdraw" ? "selfdraw" : "both",
    p_name: input.name,
    p_avatar: input.avatar,
  });
  if (result.ok) {
    if (result.view && result.view.roomId) {
      registerReconnectToken(result.view.roomId).catch(() => {});
    }
    return result;
  }
  return {
    ok: false,
    message: result.message
      ? `連線跑馬仔尚未開通（${result.message}）。可先用本機開枱。`
      : "連線跑馬仔要等資料庫更新（見 sql/paomazi-draft.sql）。可先用本機開枱。",
  };
}

export function registerReconnectToken(roomId) {
  const token = getClientToken();
  if (!client || !roomId || !token) return Promise.resolve({ ok: false });
  return call("register_reconnect_token", { p_room_id: roomId, p_token: token }).catch(() => ({ ok: false }));
}

export async function joinRoom(input) {
  const token = getClientToken();
  const withToken = {
    p_code: input.code,
    p_name: input.name,
    p_avatar: input.avatar,
    p_client_token: token,
  };
  const result = await call("join_room", withToken);
  if (result.ok || !looksLikeMissingJoinTokenArg(result.message)) return result;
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

export function setAiLevel(roomId, level) {
  return call("set_ai_level", { p_room_id: roomId, p_level: level });
}

export function drawTile(roomId, version) {
  return call("draw_tile", { p_room_id: roomId, p_version: version });
}

export async function sendChat(roomId, body, meta = {}) {
  const cleaned = String(body || "").trim().slice(0, 60);
  if (!cleaned) return { ok: false, message: "訊息唔可以係空白" };
  const localId = `b-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const payload = {
    id: localId,
    seat: meta.isSpectator ? null : (Number.isInteger(meta.seat) ? meta.seat : null),
    senderName: String(meta.senderName || "").slice(0, 12) || "雀友",
    body: cleaned,
    isSpectator: !!meta.isSpectator,
    createdAt: new Date().toISOString(),
  };
  if (channel) {
    try {
      channel.send({ type: "broadcast", event: "chat", payload });
    } catch (err) { /* ignore broadcast send errors */ }
  }
  if (!client || !roomId) return { ok: true, chat: payload };
  const rpcRes = await call("send_chat", { p_room_id: roomId, p_body: cleaned }).catch(() => ({ ok: false }));
  if (rpcRes && rpcRes.ok && rpcRes.chat) {
    return { ok: true, chat: rpcRes.chat };
  }
  return { ok: true, chat: payload };
}

export function touch(roomId) {
  if (!client || !roomId) return;
  try {
    const p = client.rpc("touch_presence", { p_room_id: roomId });
    if (p && typeof p.catch === "function") p.catch(() => {});
  } catch (err) { /* ignore transient touch error */ }
}

let activeChannelToken = 0;
let activeChannelRoomId = null;

export function broadcastRoomClosed(roomId, reason = "all_left") {
  if (!channel || !roomId || activeChannelRoomId !== roomId) return;
  try {
    channel.send({
      type: "broadcast",
      event: "room_closed",
      payload: { roomId, reason },
    });
  } catch (err) { /* ignore broadcast errors */ }
}

export async function unsubscribe() {
  activeChannelToken += 1;
  const old = channel;
  channel = null;
  activeChannelRoomId = null;
  if (old && client) {
    try { await client.removeChannel(old); } catch (err) { /* 離開房間時頻道可能已經收咗 */ }
  }
}

export async function unsubscribeIfRoom(roomId) {
  if (!roomId || activeChannelRoomId !== roomId) return;
  await unsubscribe();
}

export function subscribe(roomId, onChange, onChat, onRoomClosed) {
  if (!client) return;
  activeChannelToken += 1;
  const myToken = activeChannelToken;
  const old = channel;
  channel = null;
  activeChannelRoomId = roomId;
  if (old) {
    try { client.removeChannel(old); } catch (err) { /* ignore */ }
  }
  let pending = 0;
  const fire = () => {
    if (myToken !== activeChannelToken) return;
    pending += 1;
    const token = pending;
    setTimeout(() => {
      if (myToken === activeChannelToken && token === pending) onChange();
    }, 120);
  };
  const next = client.channel(`room-${roomId}`, {
    config: { broadcast: { self: false } },
  })
    .on("broadcast", { event: "chat" }, (msg) => {
      if (myToken !== activeChannelToken) return;
      if (typeof onChat === "function" && msg && msg.payload) {
        onChat(msg.payload);
      }
    })
    .on("broadcast", { event: "room_closed" }, (msg) => {
      if (myToken !== activeChannelToken) return;
      if (typeof onRoomClosed === "function") {
        onRoomClosed((msg && msg.payload) || { roomId, reason: "all_left" });
      }
    })
    .on("postgres_changes", { event: "INSERT", schema: "public", table: "room_messages", filter: `room_id=eq.${roomId}` }, (change) => {
      if (myToken !== activeChannelToken) return;
      const row = change && change.new;
      if (typeof onChat === "function" && row && row.body) {
        onChat({
          id: row.id,
          seat: row.seat == null ? null : Number(row.seat),
          senderName: row.sender_name || "雀友",
          body: row.body,
          isSpectator: row.seat == null,
          createdAt: row.created_at,
        });
      }
    })
    .on("postgres_changes", { event: "*", schema: "public", table: "game_public", filter: `room_id=eq.${roomId}` }, fire)
    .on("postgres_changes", { event: "*", schema: "public", table: "room_players", filter: `room_id=eq.${roomId}` }, fire)
    .on("postgres_changes", { event: "*", schema: "public", table: "rooms", filter: `id=eq.${roomId}` }, fire)
    .on("postgres_changes", { event: "*", schema: "public", table: "room_spectators", filter: `room_id=eq.${roomId}` }, fire)
    .subscribe((status) => {
      if (myToken !== activeChannelToken) return;
      if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") onChange();
    });
  channel = next;
}

export function attachRoomReconnect(hooks) {
  if (roomReconnect) roomReconnect.reset();
  roomReconnect = createReconnectBuffer(hooks);
  return roomReconnect;
}

export function roomReconnectState() {
  return roomReconnect ? roomReconnect.state() : { downSince: 0, formal: false, tries: 0, retrying: false };
}

export function noteRoomLinkOk() {
  if (roomReconnect) roomReconnect.noteSuccess();
}

export function noteRoomLinkFail() {
  return roomReconnect ? roomReconnect.noteFailure() : { formal: true, retrying: false, tries: 0 };
}

export function resetRoomReconnect() {
  if (roomReconnect) roomReconnect.reset();
}

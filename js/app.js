import {
  viewFor, createTable, beginRound, finishDice, discardById, answerClaim,
  declareSelfWin, declareConcealedKong, declareAddedKong, resolveClaims,
  openClaims, actionableOpenClaims, claimIsActionable, legalSelfActions,
  prepareNextRound, seatWind, tileCode, tileLabel, sortHand, parseCode,
  isPaoMaZai, normalizeRules, startingScores, STARTING_SCORE, declareDraw, tileInventory,
  inventoryViolations, handFingerprint, normalizeChongMode, chongModeLabel, formatScore,
  fanUnit, calculateScore, scoreDeltas,
} from "./mahjong_engine.js";
import {
  describeOnlineViewTransition, describeViewPoll, STARTING_SCORES,
  findDroppedHumans, shouldNotifyLeaveAfterDisconnect, disconnectLeaveMessage,
  HUMAN_DISCONNECT_SEC, PRESENCE_HEARTBEAT_MS, VIEW_POLL_MS, VIEW_POLL_RETRY_MS,
  laggingClientFollowNextRound, AI_TAKEOVER_SEC, findTakeoverHumans, aiTakeoverMessage,
  isRoomTerminatedError,
} from "./online_round.js";
import {
  AI_DISCARD_REVEAL_MS, isAiSeat, lastDiscardCode, lastDiscardIsAi,
  planAiDiscardReveals, applyDiscardEvent,
} from "./ai_discard_reveal.js";
import { SoundManager } from "./sound.js";
import {
  PAOMAZI_FX_MS, fxKindFromEvent, shouldPlayPaomaziFx, tilesFromEvent,
  playPaomaziFx, clearPaomaziFx, fxState as paomaziFxState,
  preloadPaomaziFx,
} from "./paomazi_fx.js";
import { decideClaim as decideClaimHk, decideSelfTurn as decideSelfTurnHk, randomNickname, normalizeLevel, AI_LEVELS } from "./ai.js";
import { decideClaimPao, decideSelfTurnPao } from "./ai_paomazi.js";
import * as Net from "./supabase_sync.js";
import {
  AVATARS,
  BUBBLE_ASSETS,
  TILE_BACK_SRC,
  getTileSrcByCode,
  isValidAvatarSrc,
  preloadAllAssets,
} from "./assets.js";
import { syncDiscardPrompt } from "./discard_prompt.js";

const $ = (id) => document.getElementById(id);

function decideSelfTurn(input) {
  if (isPaoMaZai((input && input.rules) || (ui.match && ui.match.rules))) {
    return decideSelfTurnPao(input);
  }
  return decideSelfTurnHk(input);
}

function decideClaim(input) {
  if (isPaoMaZai((input && input.rules) || (ui.match && ui.match.rules))) {
    return decideClaimPao(input);
  }
  return decideClaimHk(input);
}

const BUBBLE = { chi: "上！", pong: "碰！", kong: "槓！", win: "食糊！", self: "自摸！" };
const WINDS = ["東", "南", "西", "北"];
/** 流局先公開四家手牌嘅生產等候；測試可用 __mjTest.setDrawRevealMs，唔好改短呢個預設。 */
const DRAW_REVEAL_MS = 5000;
/** 對話氣泡顯示時間（3 秒）。 */
const CHAT_BUBBLE_MS = 3000;

const ui = {
  generation: 0,
  mode: "offline",
  mySeat: 0,
  isSpectator: false,
  watchSeat: 0,
  spectators: [],
  isHost: true,
  roomId: null,
  roomCode: "",
  minFan: 2,
  maxFan: 8,
  includeFlowers: false,
  variant: "hk",
  winMode: "both",
  chongMode: "full",
  selectedHandId: null,
  aiLevel: "正常",
  players: [],
  match: null,
  timer: 0,
  netView: null,
  profile: { name: "", avatar: AVATARS[0].uri },
  dealing: false,
  busy: false,
  // 出牌後共享考慮窗：有人可上／碰／開槓／食糊先等 20 秒，再想一想可加 5 秒一次。無人可食就唔開呢個窗。
  claimKey: null,
  claimDeadline: 0,
  claimThinkUsed: false,
  claimTick: 0,
  claimAiTimers: [],
  claimAiSeats: new Set(),
  humanClaimWasShown: false,
  aiDiscardVisibleUntil: 0,
  aiDiscardRevealMs: AI_DISCARD_REVEAL_MS,
  aiRevealTimer: 0,
  aiRevealQueue: [],
  aiRevealActive: false,
  displayView: null,
  diceVisible: false,
  diceHideTimer: 0,
  drawBannerVisible: false,
  drawBannerDone: false,
  drawBannerTimer: 0,
  drawBannerMs: 1600,
  drawRevealVisible: false,
  drawRevealDone: false,
  drawRevealTimer: 0,
  drawRevealMs: DRAW_REVEAL_MS,
  pendingOnlineRefresh: false,
  viewPollTimer: 0,
  viewPollRetryTimer: 0,
  refreshingOnline: false,
  paomaziFxMs: PAOMAZI_FX_MS,
  paomaziFxUntil: 0,
  paomaziFxKind: "",
  chatBubbleMs: CHAT_BUBBLE_MS,
  chatTimers: {},
  chatActive: {},
  seenChatIds: new Set(),
  recentChatDedup: new Map(),
  bannerTimer: 0,
  lastTakeoverKey: "",
};


function show(id) {
  document.querySelectorAll(".screen").forEach((node) => node.classList.remove("active"));
  $(id).classList.add("active");
  document.body.classList.toggle("in-game", id === "screen-game");
  if (id !== "screen-game") {
    document.body.classList.remove("is-spectator");
    closeChatComposer();
  }
}
function openModal(id) { $(id).classList.add("active"); }
function closeModal(id) { $(id).classList.remove("active"); }

function setAvatar(node, avatar) {
  if (!node) return;
  const src = isValidAvatarSrc(avatar) ? avatar : getTileSrcByCode("Z");
  if (node.dataset.avatarSrc === src && node.firstChild && node.firstChild.tagName === "IMG") {
    return;
  }
  node.dataset.avatarSrc = src;
  node.replaceChildren();
  const img = document.createElement("img");
  img.alt = isValidAvatarSrc(avatar) ? "頭像" : "";
  img.decoding = "async";
  img.src = src;
  node.appendChild(img);
}

function normalizeStoredAvatar(cachedAvatar) {
  if (!cachedAvatar) return AVATARS[0].uri;
  // 將舊版預設 SVG data:image/svg+xml 自動升級為新版日式漫畫頭像，同時保留玩家上傳嘅壓縮相片
  if (cachedAvatar.startsWith("data:image/svg+xml")) {
    return AVATARS[0].uri;
  }
  return isValidAvatarSrc(cachedAvatar) ? cachedAvatar : AVATARS[0].uri;
}

function readRules() {
  ui.variant = document.querySelector(".variant-btn.selected")?.dataset.variant || ui.variant || "hk";
  if (ui.variant !== "paomazi") ui.variant = "hk";
  ui.winMode = document.querySelector(".win-mode-btn.selected")?.dataset.winMode || ui.winMode || "both";
  if (ui.winMode !== "selfdraw") ui.winMode = "both";
  ui.chongMode = normalizeChongMode(
    document.querySelector(".chong-mode-btn.selected")?.dataset.chongMode || ui.chongMode || "full"
  );
  if (ui.variant === "paomazi") {
    ui.minFan = 0;
    ui.maxFan = 13;
    ui.includeFlowers = false;
  } else {
    ui.minFan = Number($("min-fan").value);
    ui.maxFan = Number($("max-fan").value);
    ui.includeFlowers = $("include-flowers").checked;
  }
  ui.aiLevel = normalizeLevel(document.querySelector(".ai-level-btn.selected")?.dataset.level || ui.aiLevel || "正常");
}

function paintVariantButtons() {
  document.querySelectorAll(".variant-btn").forEach((btn) => {
    btn.classList.toggle("selected", btn.dataset.variant === ui.variant);
  });
  document.querySelectorAll(".win-mode-btn").forEach((btn) => {
    btn.classList.toggle("selected", btn.dataset.winMode === ui.winMode);
  });
  document.querySelectorAll(".chong-mode-btn").forEach((btn) => {
    btn.classList.toggle("selected", btn.dataset.chongMode === ui.chongMode);
  });
  const hk = $("hk-rules");
  const pao = $("paomazi-rules");
  if (hk) hk.hidden = ui.variant === "paomazi";
  if (pao) pao.hidden = ui.variant !== "paomazi";
  const pill = $("rule-pill");
  if (pill) {
    pill.textContent = ui.variant === "paomazi" ? "跑馬仔 · 底分 10" : chongModeLabel(ui.chongMode);
  }
  if (ui.variant === "paomazi") preloadPaomaziFx("paomazi");
}

function bindVariantButtons() {
  document.querySelectorAll(".variant-btn").forEach((btn) => {
    if (btn.dataset.bound === "1") return;
    btn.dataset.bound = "1";
    btn.addEventListener("click", () => {
      ui.variant = btn.dataset.variant === "paomazi" ? "paomazi" : "hk";
      paintVariantButtons();
    });
  });
  document.querySelectorAll(".win-mode-btn").forEach((btn) => {
    if (btn.dataset.bound === "1") return;
    btn.dataset.bound = "1";
    btn.addEventListener("click", () => {
      ui.winMode = btn.dataset.winMode === "selfdraw" ? "selfdraw" : "both";
      paintVariantButtons();
    });
  });
  document.querySelectorAll(".chong-mode-btn").forEach((btn) => {
    if (btn.dataset.bound === "1") return;
    btn.dataset.bound = "1";
    btn.addEventListener("click", () => {
      ui.chongMode = normalizeChongMode(btn.dataset.chongMode);
      paintVariantButtons();
    });
  });
}

function paintAiLevelButtons(scope = document) {
  scope.querySelectorAll(".ai-level-btn").forEach((btn) => {
    btn.classList.toggle("selected", btn.dataset.level === ui.aiLevel);
  });
}

function bindAiLevelButtons(scope = document) {
  scope.querySelectorAll(".ai-level-btn").forEach((btn) => {
    if (btn.dataset.bound === "1") return;
    btn.dataset.bound = "1";
    btn.addEventListener("click", async () => {
      if (btn.disabled) return;
      ui.aiLevel = normalizeLevel(btn.dataset.level);
      paintAiLevelButtons(scope);
      paintAiLevelButtons(document);
      if (ui.mode === "online" && ui.isHost && ui.roomId) {
        const result = await Net.setAiLevel(ui.roomId, ui.aiLevel);
        if (!result.ok) {
          // 函數未部署時只改本機顯示，唔阻開房。
          $("net-banner").textContent = result.message ? "電腦水平已喺呢部機揀好，連線房要等更新先同步。" : "";
        }
      }
    });
  });
}

function saveProfile() {
  const name = $("player-name").value.trim().slice(0, 12) || randomNickname();
  $("player-name").value = name;
  ui.profile.name = name;
  if (!isValidAvatarSrc(ui.profile.avatar)) {
    ui.profile.avatar = AVATARS[0].uri;
  }
  localStorage.setItem("mj_player_name", name);
  localStorage.setItem("mj_player_avatar", ui.profile.avatar);
  $("preview-name").textContent = name;
  setAvatar($("preview-avatar"), ui.profile.avatar);
}

function renderAvatarGrid() {
  const grid = $("avatar-grid");
  grid.replaceChildren();
  AVATARS.forEach((avatar, idx) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `avatar-option${ui.profile.avatar === avatar.uri ? " selected" : ""}`;
    button.title = idx === 0 ? "李主任" : `漫畫角色 ${idx + 1}`;
    const img = document.createElement("img");
    img.alt = idx === 0 ? "李主任" : `漫畫角色 ${idx + 1}`;
    img.decoding = "async";
    img.src = avatar.uri;
    button.appendChild(img);
    button.addEventListener("click", () => {
      ui.profile.avatar = avatar.uri;
      saveProfile();
      renderAvatarGrid();
    });
    grid.appendChild(button);
  });
}

function emptySeat(seat) {
  return { seat, name: "等待真人", avatar: "", isAi: false, isEmpty: true, ready: false, score: STARTING_SCORE, connected: true };
}

function meSeat(seat, ready) {
  return { seat, name: ui.profile.name, avatar: ui.profile.avatar, isAi: false, isEmpty: false, ready, score: STARTING_SCORE, connected: true };
}

function aiSeat(seat, used, usedAvatars = []) {
  const name = randomNickname(Math.random, used);
  used.push(name);
  const pool = AVATARS.filter((a) => !usedAvatars.includes(a.uri));
  const pickList = pool.length > 0 ? pool : AVATARS;
  const avatar = pickList[Math.floor(Math.random() * pickList.length)].uri;
  usedAvatars.push(avatar);
  return {
    seat,
    name,
    avatar,
    isAi: true,
    isEmpty: false,
    ready: true,
    score: STARTING_SCORE,
    connected: true,
  };
}

function activeViewSeat() {
  if (ui.isSpectator) {
    const s = Number(ui.watchSeat);
    return Number.isInteger(s) && s >= 0 && s <= 3 ? s : 0;
  }
  return ui.mySeat;
}

function visualOf(seat) {
  return (seat - activeViewSeat() + 4) % 4;
}

function showNetBanner(text, autoHideMs = 0) {
  const node = $("net-banner");
  if (!node) return;
  if (ui.bannerTimer) {
    clearTimeout(ui.bannerTimer);
    ui.bannerTimer = 0;
  }
  if (!text) {
    node.textContent = "";
    node.classList.remove("show");
    return;
  }
  node.textContent = text;
  node.classList.add("show");
  if (autoHideMs > 0) {
    const gen = ui.generation;
    ui.bannerTimer = setTimeout(() => {
      ui.bannerTimer = 0;
      if (ui.generation !== gen) return;
      if (node.textContent === text) {
        node.textContent = "";
        node.classList.remove("show");
      }
    }, autoHideMs);
  }
}

let globalToastTimer = 0;
function showGlobalToast(text, durationMs = 4200) {
  const node = $("global-toast");
  if (!node) return;
  if (globalToastTimer) {
    clearTimeout(globalToastTimer);
    globalToastTimer = 0;
  }
  if (!text) {
    node.textContent = "";
    node.hidden = true;
    return;
  }
  node.textContent = text;
  node.hidden = false;
  if (durationMs > 0) {
    globalToastTimer = setTimeout(() => {
      globalToastTimer = 0;
      node.textContent = "";
      node.hidden = true;
    }, durationMs);
  }
}

function chatDurationMs() {
  return Number.isFinite(ui.chatBubbleMs) ? Math.max(0, ui.chatBubbleMs) : CHAT_BUBBLE_MS;
}

function renderSeatChatBubbles() {
  const now = Date.now();
  for (let visual = 0; visual < 4; visual += 1) {
    const node = $(`chat-p${visual}`);
    if (!node) continue;
    const seat = (activeViewSeat() + visual) % 4;
    const active = ui.chatActive && ui.chatActive[seat];
    if (active && active.text && active.expiresAt > now) {
      node.textContent = active.text;
      node.hidden = false;
    } else {
      node.textContent = "";
      node.hidden = true;
    }
  }
}

function clearAllChatBubbles() {
  Object.values(ui.chatTimers || {}).forEach((id) => clearTimeout(id));
  ui.chatTimers = {};
  ui.chatActive = {};
  ui.seenChatIds = new Set();
  ui.recentChatDedup = new Map();
  for (let visual = 0; visual < 4; visual += 1) {
    const node = $(`chat-p${visual}`);
    if (node) {
      node.textContent = "";
      node.hidden = true;
    }
  }
  const specNode = $("spectator-chat-bubble");
  if (specNode) {
    specNode.textContent = "";
    specNode.hidden = true;
  }
}

function showChatBubble(msg = {}) {
  const body = String(msg.body || "").trim().slice(0, 60);
  if (!body) return false;
  const isSpectator = msg.isSpectator === true || msg.seat == null;
  const seat = isSpectator ? null : Number(msg.seat);
  const senderName = String(msg.senderName || "").trim().slice(0, 12)
    || (seat != null && ui.players[seat] ? ui.players[seat].name : "觀戰者");
  const now = Date.now();
  if (msg.id != null) {
    const idKey = String(msg.id);
    if (ui.seenChatIds.has(idKey)) return false;
    ui.seenChatIds.add(idKey);
    if (ui.seenChatIds.size > 120) {
      const first = ui.seenChatIds.values().next().value;
      ui.seenChatIds.delete(first);
    }
  }
  // 同時收 broadcast 同 DB 寫入時去重（1.8 秒內同一人同內容唔重複彈）
  const dedupKey = `${isSpectator ? "spec" : seat}:${senderName}:${body}`;
  const prevTs = ui.recentChatDedup.get(dedupKey) || 0;
  if (!msg.force && now - prevTs < 1800) return false;
  ui.recentChatDedup.set(dedupKey, now);
  if (ui.recentChatDedup.size > 60) {
    const firstKey = ui.recentChatDedup.keys().next().value;
    ui.recentChatDedup.delete(firstKey);
  }

  const duration = chatDurationMs();
  const gen = ui.generation;
  if (!isSpectator && Number.isInteger(seat) && seat >= 0 && seat <= 3) {
    if (ui.chatTimers[seat]) clearTimeout(ui.chatTimers[seat]);
    ui.chatActive[seat] = { text: body, expiresAt: now + Math.max(50, duration) };
    renderSeatChatBubbles();
    // 觸發重播彈出動畫
    const node = $(`chat-p${visualOf(seat)}`);
    if (node) {
      node.style.animation = "none";
      void node.offsetWidth;
      node.style.animation = "";
    }
    ui.chatTimers[seat] = setTimeout(() => {
      delete ui.chatTimers[seat];
      if (ui.generation !== gen) return;
      if (ui.chatActive[seat] && ui.chatActive[seat].expiresAt <= Date.now() + 20) {
        delete ui.chatActive[seat];
        renderSeatChatBubbles();
      }
    }, duration);
    return true;
  }

  const specNode = $("spectator-chat-bubble");
  if (!specNode) return false;
  if (ui.chatTimers.spectator) clearTimeout(ui.chatTimers.spectator);
  specNode.textContent = `${senderName}：${body}`;
  specNode.hidden = false;
  specNode.style.animation = "none";
  void specNode.offsetWidth;
  specNode.style.animation = "";
  ui.chatTimers.spectator = setTimeout(() => {
    delete ui.chatTimers.spectator;
    if (ui.generation !== gen) return;
    specNode.textContent = "";
    specNode.hidden = true;
  }, duration);
  return true;
}

function syncRecentChats(view) {
  const list = view && Array.isArray(view.recentChats) ? view.recentChats : [];
  const now = Date.now();
  list.forEach((item) => {
    if (!item || !item.body) return;
    if (item.createdAt) {
      const ts = Date.parse(item.createdAt);
      if (Number.isFinite(ts) && now - ts > Math.max(4500, chatDurationMs() + 1500)) {
        if (item.id != null) ui.seenChatIds.add(String(item.id));
        return;
      }
    }
    showChatBubble(item);
  });
}

function openChatComposer() {
  const box = $("chat-composer");
  if (!box) return;
  box.hidden = false;
  const input = $("chat-input");
  if (input) {
    setTimeout(() => { try { input.focus(); } catch (err) { /* ignore */ } }, 20);
  }
}

function closeChatComposer() {
  const box = $("chat-composer");
  if (!box) return;
  box.hidden = true;
  const input = $("chat-input");
  if (input && document.activeElement === input) {
    try { input.blur(); } catch (err) { /* ignore */ }
  }
}

async function sendChatMessage(rawText) {
  const cleaned = String(rawText || "").trim().slice(0, 60);
  if (!cleaned) return false;
  const input = $("chat-input");
  if (input) input.value = "";
  closeChatComposer();
  const meta = {
    seat: ui.isSpectator ? null : ui.mySeat,
    senderName: (ui.profile && ui.profile.name) || (ui.players[ui.mySeat] && ui.players[ui.mySeat].name) || "雀友",
    isSpectator: !!ui.isSpectator,
    body: cleaned,
  };
  showChatBubble({ ...meta, force: true });
  if (ui.mode === "online" && ui.roomId) {
    const res = await Net.sendChat(ui.roomId, cleaned, meta).catch(() => null);
    if (res && res.chat && res.chat.id != null) {
      ui.seenChatIds.add(String(res.chat.id));
    }
  }
  return true;
}

function selectWatchSeat(seat) {
  const next = Number(seat);
  if (!ui.isSpectator || !Number.isInteger(next) || next < 0 || next > 3) return false;
  ui.watchSeat = next;
  const view = currentView();
  if (view) renderBoard(view);
  renderSeatChatBubbles();
  return true;
}

function renderSpectatorBar(view) {
  const bar = $("spectator-bar");
  const seatsBox = $("spectator-seats");
  const badge = $("spectator-badge");
  const isSpec = !!(ui.isSpectator && $("screen-game") && $("screen-game").classList.contains("active"));
  document.body.classList.toggle("is-spectator", isSpec);
  if (!bar || !seatsBox) return;
  bar.hidden = !isSpec;
  if (!isSpec || !view) return;
  const specCount = Array.isArray(ui.spectators) ? ui.spectators.length : 0;
  if (badge) {
    badge.textContent = specCount > 1 ? `👁 觀戰中（${specCount} 人）· 房號 ${ui.roomCode}` : `👁 觀戰中 · 房號 ${ui.roomCode}`;
  }
  seatsBox.replaceChildren();
  for (let seat = 0; seat < 4; seat += 1) {
    const player = ui.players[seat] || emptySeat(seat);
    const btn = document.createElement("button");
    btn.type = "button";
    btn.id = `spec-seat-${seat}`;
    btn.className = "spectator-seat-btn";
    if (seat === activeViewSeat()) btn.classList.add("selected");
    if (view.currentTurn === seat && view.phase !== "settlement") btn.classList.add("is-turn");
    btn.textContent = `${seatWind(seat, view.dealerSeat)} ${player.name || `座位${seat + 1}`}`;
    btn.addEventListener("click", () => selectWatchSeat(seat));
    seatsBox.appendChild(btn);
  }
}

function currentVariant() {
  if (ui.variant) return ui.variant;
  if (ui.match && ui.match.rules) return ui.match.rules.variant;
  if (ui.netView && ui.netView.rules) return ui.netView.rules.variant;
  return "hk";
}

function preloadFxForCurrentVariant() {
  const variant = currentVariant() === "paomazi" ? "paomazi" : "hk";
  preloadPaomaziFx(variant);
}

function maybePlayPaomaziFx(event) {
  if (!shouldPlayPaomaziFx(currentVariant(), event)) return false;
  const kind = fxKindFromEvent(event);
  if (!kind) return false;
  const now = Date.now();
  if (ui.paomaziFxUntil && now < ui.paomaziFxUntil && ui.paomaziFxKind === kind) return false;
  const duration = Number.isFinite(ui.paomaziFxMs) ? Math.max(0, ui.paomaziFxMs) : PAOMAZI_FX_MS;
  ui.paomaziFxKind = kind;
  ui.paomaziFxUntil = now + Math.max(200, duration);
  playPaomaziFx({
    kind,
    tiles: tilesFromEvent(event, kind),
    duration,
    getTileSrc: getTileSrcByCode,
    sound: SoundManager.enabled,
  });
  return true;
}

function clearViewPoll() {
  if (ui.viewPollTimer) {
    clearInterval(ui.viewPollTimer);
    ui.viewPollTimer = 0;
  }
  if (ui.viewPollRetryTimer) {
    clearTimeout(ui.viewPollRetryTimer);
    ui.viewPollRetryTimer = 0;
  }
}

function scheduleViewPollRetry(ms) {
  if (ui.viewPollRetryTimer) clearTimeout(ui.viewPollRetryTimer);
  const roomId = ui.roomId;
  const gen = ui.generation;
  ui.viewPollRetryTimer = setTimeout(() => {
    ui.viewPollRetryTimer = 0;
    if (ui.generation !== gen || ui.mode !== "online" || ui.roomId !== roomId) return;
    refreshOnline({ fromPoll: true });
  }, Math.max(200, ms == null ? VIEW_POLL_RETRY_MS : ms));
}

function startViewPoll() {
  clearViewPoll();
  if (ui.mode !== "online" || !ui.roomId) return;
  const roomId = ui.roomId;
  ui.viewPollTimer = setInterval(() => {
    if (ui.mode !== "online" || ui.roomId !== roomId) {
      clearViewPoll();
      return;
    }
    refreshOnline({ fromPoll: true });
  }, VIEW_POLL_MS);
}


function currentView() {
  if (ui.mode === "online") return ui.displayView || ui.netView;
  if (!ui.match) return null;
  return viewFor(ui.match, ui.mySeat);
}

function aiDiscardRevealMs() {
  return Number.isFinite(ui.aiDiscardRevealMs) ? Math.max(0, ui.aiDiscardRevealMs) : AI_DISCARD_REVEAL_MS;
}

function isAiDiscardRevealPending() {
  if (ui.aiRevealActive) return true;
  return !!(ui.aiDiscardVisibleUntil && Date.now() < ui.aiDiscardVisibleUntil);
}

function clearAiRevealTimer() {
  if (ui.aiRevealTimer) {
    clearTimeout(ui.aiRevealTimer);
    ui.aiRevealTimer = 0;
  }
}

function cancelAiReveal() {
  clearAiRevealTimer();
  ui.aiRevealQueue = [];
  ui.aiRevealActive = false;
  ui.displayView = null;
  ui.aiDiscardVisibleUntil = 0;
}

function afterAiDiscardReveal(fn) {
  const wait = Math.max(0, (ui.aiDiscardVisibleUntil || 0) - Date.now());
  const gen = ui.generation;
  if (wait <= 0) {
    ui.aiRevealActive = false;
    ui.aiDiscardVisibleUntil = 0;
    fn();
    return;
  }
  clearAiRevealTimer();
  ui.aiRevealActive = true;
  ui.aiRevealTimer = setTimeout(() => {
    if (ui.generation !== gen) return;
    ui.aiRevealActive = false;
    ui.aiDiscardVisibleUntil = 0;
    fn();
  }, wait);
}

function finishOnlineAiReveal() {
  clearAiRevealTimer();
  ui.aiRevealQueue = [];
  ui.aiRevealActive = false;
  ui.displayView = null;
  ui.aiDiscardVisibleUntil = 0;
  if (ui.mode !== "online") return;
  if (ui.netView) renderBoard(ui.netView);
  showOnlineSettlementSafely(ui.netView);
  syncDisconnectNotice(ui.netView);
  if (ui.netView && ui.netView.claim) startClaimWindow(ui.netView);
  else if (ui.netView && ui.netView.phase !== "claim" && ui.netView.phase !== "rob") clearClaimWindow();
  if (ui.pendingOnlineRefresh) {
    ui.pendingOnlineRefresh = false;
    refreshOnline();
  }
}

function runNextOnlineAiReveal() {
  const step = (ui.aiRevealQueue || []).shift();
  if (!step) {
    finishOnlineAiReveal();
    return;
  }
  ui.aiRevealActive = true;
  ui.displayView = step.view || null;
  const wait = Number.isFinite(step.waitMs) ? Math.max(0, step.waitMs) : aiDiscardRevealMs();
  ui.aiDiscardVisibleUntil = Date.now() + wait;
  if (step.view) renderBoard(step.view);
  if (step.event) playNetEvent(step.event);
  const gen = ui.generation;
  clearAiRevealTimer();
  ui.aiRevealTimer = setTimeout(() => {
    if (ui.generation !== gen) return;
    runNextOnlineAiReveal();
  }, wait);
}

function beginOnlineViewPresentation(previousView, events, transition) {
  const trans = transition || {};
  const isFirstPaint = !previousView || !!trans.enterNextHand || !!trans.eventSeqReset;
  const plan = planAiDiscardReveals({
    previousView,
    nextView: ui.netView,
    events: events || [],
    players: ui.players,
    revealMs: aiDiscardRevealMs(),
    isFirstPaint,
  });
  (events || []).forEach((event) => {
    if (!event) return;
    if (event.type === "discard" && isAiSeat(ui.players, event.seat)) return;
    playNetEvent(event);
  });
  cancelAiReveal();
  if (!plan.steps.length) {
    if (ui.netView) renderBoard(ui.netView);
    if (ui.netView && ui.netView.claim) startClaimWindow(ui.netView);
    else if (ui.netView && ui.netView.phase !== "claim" && ui.netView.phase !== "rob") clearClaimWindow();
    return false;
  }
  ui.aiRevealQueue = plan.steps.slice();
  runNextOnlineAiReveal();
  return true;
}

/**
 * 使用 assets/tiles/*.png 渲染真實麻雀牌面或牌背（絕不使用純文字代替牌面）
 */
function tileFace(tile, small, concealed) {
  const node = document.createElement("div");
  node.className = `tile${small ? " small" : ""}`;
  const img = document.createElement("img");
  img.className = "tile-img";
  img.decoding = "async";
  img.draggable = false;

  if (concealed || !tile) {
    node.classList.add("back");
    img.src = TILE_BACK_SRC;
    img.alt = "牌背";
    node.appendChild(img);
    return node;
  }

  const code = typeof tile === "string" ? tile : tileCode(tile);
  const label = typeof tile === "string" ? code : tileLabel(tile);
  img.src = getTileSrcByCode(code);
  img.alt = label;
  node.title = label;
  node.dataset.code = code;
  if (tile && tile.id != null) node.dataset.tileId = String(tile.id);
  node.appendChild(img);
  return node;
}

const DICE_RESULT_MS = 1600;

function setDiceShown(shown) {
  ui.diceVisible = shown;
  const box = $("dice");
  const center = document.querySelector("#screen-game .center");
  const plate = document.querySelector(".table-center");
  if (box) {
    box.hidden = !shown;
    box.classList.toggle("is-away", !shown);
    if (!shown) box.replaceChildren();
  }
  if (center) center.classList.toggle("dice-settled", !shown);
  if (plate) plate.classList.toggle("dice-settled", !shown);
  syncTableCenterBare();
}

function turnHudText(view) {
  if (!view) return "";
  if (view.phase === "settlement") {
    return view.settlement && view.settlement.kind === "draw" ? "流局" : "計緊分";
  }
  if (view.phase === "claim" || view.phase === "rob") {
    const from = (view.claim && view.claim.fromSeat != null)
      ? view.claim.fromSeat
      : (view.lastDiscard && view.lastDiscard.seat);
    const who = from != null && ui.players[from] ? ui.players[from].name : "";
    return who ? `等食牌（${who} 剛出牌）` : "等食牌";
  }
  if (view.phase === "dice") return "擲緊骰";
  const player = ui.players[view.currentTurn];
  const name = player && player.name ? player.name : "";
  return name ? `到 ${name} 出牌` : "到呢位出牌";
}

function syncTableCenterBare() {
  const plate = document.querySelector("#screen-game .table-center");
  if (!plate) return;
  const hint = $("hint");
  const wrap = $("latest-discard-wrap");
  // 中央放大紅框會蓋住枱中提示；食牌說明已喺操作台／左上角，唔好留半截字喺牌下面。
  if (hint && wrap && !wrap.hidden) {
    hint.textContent = "";
    hint.hidden = true;
  }
  const banner = $("draw-banner");
  const dice = $("dice");
  const hasHint = !!(hint && hint.textContent && !hint.hidden);
  const hasBanner = !!(banner && !banner.hidden);
  const hasDice = !!(dice && !dice.hidden && !dice.classList.contains("is-away"));
  plate.classList.toggle("is-bare", !hasHint && !hasBanner && !hasDice);
}

function scheduleDiceHide() {
  clearTimeout(ui.diceHideTimer);
  const gen = ui.generation;
  ui.diceHideTimer = setTimeout(() => {
    if (gen !== ui.generation) return;
    setDiceShown(false);
  }, DICE_RESULT_MS);
}

function renderDice(values) {
  const box = $("dice");
  if (!box) return;
  if (!ui.diceVisible && !ui.dealing) {
    setDiceShown(false);
    return;
  }
  box.hidden = false;
  box.classList.remove("is-away");
  box.replaceChildren();
  const pips = { 1: [4], 2: [0, 8], 3: [0, 4, 8], 4: [0, 2, 6, 8], 5: [0, 2, 4, 6, 8], 6: [0, 2, 3, 5, 6, 8] };
  values.forEach((value) => {
    const die = document.createElement("div");
    die.className = "die";
    for (let i = 0; i < 9; i += 1) {
      const cell = document.createElement("div");
      if ((pips[value] || []).includes(i)) {
        const pip = document.createElement("div");
        pip.className = `pip${value === 1 || value === 4 ? " red" : ""}`;
        cell.appendChild(pip);
      }
      die.appendChild(cell);
    }
    box.appendChild(die);
  });
}



function resetPlayersToStartingScores() {
  ui.players = (ui.players || []).map((player) => ({ ...player, score: STARTING_SCORE }));
}


function openHandsFromView(view) {
  if (!view) return null;
  if (Array.isArray(view.revealedHands)) return view.revealedHands;
  if (view.settlement && view.settlement.kind === "draw" && Array.isArray(view.settlement.revealedHands)) {
    return view.settlement.revealedHands;
  }
  return null;
}

function renderLatestDiscard(view) {
  const wrap = $("latest-discard-wrap");
  const box = $("latest-discard");
  if (!wrap || !box) return;
  const hide = !view || !view.lastDiscard || !view.lastDiscard.tile || ui.drawBannerVisible;
  if (hide) {
    wrap.hidden = true;
    wrap.classList.remove("is-ai-reveal");
    delete wrap.dataset.tile;
    delete wrap.dataset.aiReveal;
    box.replaceChildren();
    return;
  }
  wrap.hidden = false;
  box.replaceChildren();
  const tile = view.lastDiscard.tile;
  const node = tileFace(typeof tile === "string" ? parseCode(tile, 1) : tile, true, false);
  node.classList.add("latest-discard-face");
  box.appendChild(node);
  const code = lastDiscardCode(view);
  if (code) wrap.dataset.tile = code;
  else delete wrap.dataset.tile;
  const aiReveal = isAiDiscardRevealPending() && lastDiscardIsAi(view, ui.players);
  wrap.classList.toggle("is-ai-reveal", aiReveal);
  wrap.dataset.aiReveal = aiReveal ? "1" : "0";
}

function renderDrawBanner(view) {
  const banner = $("draw-banner");
  if (!banner) return;
  const show = !!ui.drawBannerVisible || (
    view && view.phase === "settlement" && view.settlement && view.settlement.kind === "draw"
    && ui.drawRevealDone && !ui.drawBannerDone
  );
  banner.hidden = !show;
  syncTableCenterBare();
}

function setDrawRevealClass(on) {
  const screen = $("screen-game");
  if (screen) screen.classList.toggle("is-draw-reveal", !!on);
}

function clearDrawBannerTimer() {
  if (ui.drawBannerTimer) {
    clearTimeout(ui.drawBannerTimer);
    ui.drawBannerTimer = 0;
  }
}

function clearDrawRevealTimer() {
  if (ui.drawRevealTimer) {
    clearTimeout(ui.drawRevealTimer);
    ui.drawRevealTimer = 0;
  }
}

function resetDrawBannerState() {
  clearDrawBannerTimer();
  clearDrawRevealTimer();
  ui.drawBannerVisible = false;
  ui.drawBannerDone = false;
  ui.drawRevealVisible = false;
  ui.drawRevealDone = false;
  setDrawRevealClass(false);
}

function refreshDrawBoard() {
  const view = currentView();
  if (view) renderBoard(view);
  else renderDrawBanner({ phase: "settlement", settlement: { kind: "draw" } });
}

function startDrawBanner(settlement) {
  ui.drawRevealVisible = false;
  ui.drawRevealDone = true;
  setDrawRevealClass(false);
  ui.drawBannerVisible = true;
  refreshDrawBoard();
  clearDrawBannerTimer();
  const delay = Number.isFinite(ui.drawBannerMs) ? Math.max(0, ui.drawBannerMs) : 1600;
  const gen = ui.generation;
  const show = () => {
    if (ui.generation !== gen) return;
    ui.drawBannerVisible = false;
    ui.drawBannerDone = true;
    refreshDrawBoard();
    showSettlement(settlement);
  };
  if (delay === 0) show();
  else ui.drawBannerTimer = setTimeout(show, delay);
}

function startDrawReveal(settlement) {
  ui.drawRevealVisible = true;
  ui.drawRevealDone = false;
  ui.drawBannerVisible = false;
  setDrawRevealClass(true);
  refreshDrawBoard();
  clearDrawRevealTimer();
  const delay = Number.isFinite(ui.drawRevealMs) ? Math.max(0, ui.drawRevealMs) : DRAW_REVEAL_MS;
  const gen = ui.generation;
  const after = () => {
    if (ui.generation !== gen) return;
    startDrawBanner(settlement);
  };
  if (delay === 0) after();
  else ui.drawRevealTimer = setTimeout(after, delay);
}

function presentSettlement(settlement) {
  if (!settlement) return;
  if (settlement.kind === "draw" && !ui.drawBannerDone) {
    // 已經喺開牌或「流局」橫額途中，就唔好重開倒數（避免連線 refresh 打斷）。
    // 測試若把等候改成 0，就要即刻揭開，唔好卡住。
    if (ui.drawRevealVisible) {
      if (Number.isFinite(ui.drawRevealMs) && ui.drawRevealMs === 0) startDrawReveal(settlement);
      return;
    }
    if (ui.drawBannerVisible) {
      if (Number.isFinite(ui.drawBannerMs) && ui.drawBannerMs === 0) startDrawBanner(settlement);
      return;
    }
    if (!ui.drawRevealDone) {
      startDrawReveal(settlement);
      return;
    }
    startDrawBanner(settlement);
    return;
  }
  showSettlement(settlement);
}

/** 連線局入結算時一定要出畫面；renderBoard／播報出錯都唔可以吞掉結算窗。 */
function showOnlineSettlementSafely(view) {
  if (!view || view.phase !== "settlement") return;
  try {
    presentSettlement(view.settlement);
  } catch (err) {
    try {
      const settlement = view.settlement || {};
      if ($("score-title")) {
        $("score-title").textContent = settlement.kind === "draw"
          ? "流局"
          : (settlement.isRobKong ? "搶槓胡" : (settlement.isSelfDraw ? "自摸" : "食糊"));
      }
      if ($("score-name")) $("score-name").textContent = "計分結果已出，請睇分數或離開房間";
      openModal("modal-score");
    } catch (err2) { /* 至少保留離開掣 */ }
  }
}

function renderBoard(view) {
  if (!view) return;
  renderSpectatorBar(view);
  $("round-label").textContent = `${view.roundWind}風圈`;
  const dealer = ui.players[view.dealerSeat];
  $("dealer-label").textContent = `莊家 ${dealer ? dealer.name : ""}`;
  $("tiles-label").textContent = `牌牆 ${view.tilesLeft} 隻`;
  const turnLabel = $("turn-label");
  if (turnLabel) turnLabel.textContent = turnHudText(view);
  // 枱中唔再顯示起糊／封頂或跑馬仔規則字；大廳同等待室設定仍然保留。
  const rulesLabel = $("rules-label");
  if (rulesLabel) {
    rulesLabel.textContent = "";
    rulesLabel.hidden = true;
  }
  renderDice(view.dice || [1, 1, 1]);
  renderLatestDiscard(view);
  const latestWrap = $("latest-discard-wrap");
  syncDiscardPrompt(view, {
    mySeat: ui.mySeat,
    isSpectator: ui.isSpectator,
    dealing: ui.dealing,
    latestDiscardVisible: !!(latestWrap && !latestWrap.hidden),
  });
  renderDrawBanner(view);

  for (let seat = 0; seat < 4; seat += 1) {
    const visual = visualOf(seat);
    const player = ui.players[seat] || emptySeat(seat);
    const card = $(`card-p${visual}`);
    const isTakeover = !!(player && !player.isAi && !player.isEmpty && (player.aiTakeover === true || player.connected === false));
    card.dataset.seat = String(seat);
    card.classList.toggle("active", view.currentTurn === seat && view.phase !== "settlement");
    card.classList.toggle("is-takeover", isTakeover);
    const takeoverNode = $(`takeover-p${visual}`);
    if (takeoverNode) takeoverNode.hidden = !isTakeover;
    $(`wind-p${visual}`).textContent = seatWind(seat, view.dealerSeat);
    $(`name-p${visual}`).textContent = player.name || "座位";
    const scoreNode = $(`score-p${visual}`);
    const scoreVal = Number(view.scores[seat]);
    scoreNode.textContent = `${formatScore(scoreVal)} 分`;
    scoreNode.classList.toggle("is-negative", Number.isFinite(scoreVal) && scoreVal < 0);
    setAvatar($(`avatar-p${visual}`), player.avatar);

    const meldBox = $(`melds-p${visual}`);
    meldBox.replaceChildren();
    (view.melds[seat] || []).forEach((meld) => {
      const group = document.createElement("div");
      group.className = "meld";
      if (meld.concealed) {
        const count = Math.max((meld.tiles && meld.tiles.length) || 4, 4);
        const openAll = !!(view.revealedHands || (view.settlement && view.settlement.kind === "draw"));
        for (let i = 0; i < count; i += 1) {
          // 四家都見到掀開三隻、合埋最右一隻；流局開牌時四隻都掀開。
          const tile = meld.tiles && meld.tiles[i];
          const faceDown = !openAll && i === count - 1;
          group.appendChild((!faceDown && tile) ? tileFace(tile, true, false) : tileFace(null, true, true));
        }
      } else {
        meld.tiles.forEach((tile) => group.appendChild(tileFace(tile, true, false)));
      }
      meldBox.appendChild(group);
    });
    (view.flowers[seat] || []).forEach((flower) => {
      meldBox.appendChild(tileFace(flower, true, false));
    });

    const river = $(`river-p${visual}`);
    river.replaceChildren();
    const riverTiles = view.rivers[seat] || [];
    const selectedCode = ui.isSpectator ? null : selectedHandCode(view);
    riverTiles.forEach((tile, idx) => {
      const node = tileFace(tile, true, false);
      if (view.lastDiscard && view.lastDiscard.seat === seat && idx === riverTiles.length - 1) {
        node.classList.add("last-discard");
      }
      if (selectedCode && tileCode(tile) === selectedCode) {
        node.classList.add("is-river-match");
      }

      river.appendChild(node);
    });
    if (visual !== 0) {
      const backs = $(`hand-p${visual}`);
      backs.replaceChildren();
      const revealed = openHandsFromView(view);
      const open = revealed && Array.isArray(revealed[seat]) ? revealed[seat] : null;
      if (open && open.length) {
        backs.classList.add("is-open");
        const tiles = open.map((tile) => ({ ...tile }));
        sortHand(tiles);
        tiles.forEach((tile) => backs.appendChild(tileFace(tile, true, false)));
      } else {
        backs.classList.remove("is-open");
        const count = view.handCounts[seat] || 0;
        for (let i = 0; i < count; i += 1) backs.appendChild(tileFace(null, true, true));
      }
    }
  }
  const viewSeat = activeViewSeat();
  const rawBottomHand = ui.isSpectator
    ? ((Array.isArray(view.allHands) && Array.isArray(view.allHands[viewSeat])) ? view.allHands[viewSeat] : (view.myHand || []))
    : (view.myHand || []);
  const hand = rawBottomHand.map((tile) => ({ ...tile }));
  let drawn = null;
  if (ui.isSpectator) {
    if (view.currentTurn === viewSeat && view.drawnTile) {
      for (let i = hand.length - 1; i >= 0; i -= 1) {
        if (tileCode(hand[i]) === view.drawnTile) {
          drawn = hand[i];
          break;
        }
      }
    }
  } else {
    drawn = view.drawnTileId == null ? null : hand.find((tile) => tile.id === view.drawnTileId);
  }
  const rest = hand.filter((tile) => !drawn || tile.id !== drawn.id);
  sortHand(rest);
  const handBox = $("hand-p0");
  const drawnBox = $("drawn-p0");
  handBox.replaceChildren();
  drawnBox.replaceChildren();
  const canDiscard = !ui.isSpectator && !ui.dealing && view.selfActions && view.selfActions.canDiscard && view.currentTurn === ui.mySeat;
  if (ui.isSpectator || (ui.selectedHandId != null && !(view.myHand || []).some((tile) => tile.id === ui.selectedHandId))) {
    ui.selectedHandId = null;
  }
  const attachHand = (tile) => (ui.isSpectator ? tileFace(tile, false, false) : handTile(tile, canDiscard));
  rest.forEach((tile) => handBox.appendChild(attachHand(tile)));
  if (drawn) drawnBox.appendChild(attachHand(drawn));
  renderSeatChatBubbles();
  renderActions(view);
  const hint = $("hint");
  if (ui.drawRevealVisible && view.settlement && view.settlement.kind === "draw") hint.textContent = "流局開牌，睇吓各家手牌";
  else if (view.phase === "settlement") hint.textContent = view.settlement && view.settlement.kind === "draw" ? "呢局冇人食糊，流局啦" : "計緊分啦";
  else if (ui.isSpectator) {
    const watched = ui.players[viewSeat];
    hint.textContent = watched && watched.name ? `觀戰中：正睇緊 ${watched.name} 嘅牌` : "觀戰中";
  } else if (view.claim) {
    const secs = claimSecondsLeft();
    if (view.claim.actions.includes("win-low") && !view.claim.actions.includes("win")) {
      hint.textContent = secs != null ? `仲未夠番呀，再諗過？（仲有 ${secs} 秒）` : "仲未夠番呀";
    } else {
      hint.textContent = secs != null ? `有得食牌呀！快啲諗，仲有 ${secs} 秒` : "有得食牌呀！快啲諗清楚";
    }
  } else if (isAiDiscardRevealPending() && lastDiscardIsAi(view, ui.players)) hint.textContent = "電腦出牌，睇清楚紅框";
  else if (view.currentTurn === ui.mySeat && view.phase === "discard") hint.textContent = view.selfActions.winBlocked ? `仲未夠番呀（${view.selfActions.totalFan}番）` : "";
  else if ((view.phase === "claim" || view.phase === "rob") && claimSecondsLeft() != null) hint.textContent = `等緊大家諗清楚，仲有 ${claimSecondsLeft()} 秒`;
  else hint.textContent = "";
  const payout = (view.log || []).slice().reverse().find((ev) => ev.type === "kong_payout");
  if (payout && payout.note && view.phase !== "settlement") {
    if (!view.claim && !(view.currentTurn === ui.mySeat && view.phase === "discard") && !ui.isSpectator) {
      hint.textContent = payout.note;
    }
  }
  if (hint) hint.hidden = !hint.textContent;
  syncTableCenterBare();
}

function selectedHandCode(view) {
  if (ui.isSpectator || ui.selectedHandId == null || !view || !view.myHand) return null;
  const tile = view.myHand.find((item) => item.id === ui.selectedHandId);
  return tile ? tileCode(tile) : null;
}

function clearHandSelection() {
  ui.selectedHandId = null;
}

function onSelectHandTile(tile) {
  if (ui.isSpectator || ui.busy || ui.dealing || !tile) return;
  if (ui.selectedHandId === tile.id) ui.selectedHandId = null;
  else ui.selectedHandId = tile.id;
  const view = currentView();
  if (view) renderBoard(view);
}

function onConfirmDiscard() {
  if (ui.isSpectator || ui.busy || ui.dealing) return;
  const view = currentView();
  if (!view || !view.selfActions || !view.selfActions.canDiscard || view.currentTurn !== ui.mySeat) return;
  const tile = (view.myHand || []).find((item) => item.id === ui.selectedHandId);
  if (!tile) return;
  clearHandSelection();
  onDiscard(tile);
}

function handTile(tile, canDiscard) {
  const node = tileFace(tile, false, false);
  if (!ui.dealing && !ui.isSpectator) {
    node.classList.add("selectable");
    if (canDiscard) node.classList.add("playable");
    if (ui.selectedHandId === tile.id) node.classList.add("selected");
    node.addEventListener("click", (event) => {
      event.preventDefault();
      onSelectHandTile(tile);
    });
  }
  return node;
}

function button(label, className, onClick, disabled = false) {
  const node = document.createElement("button");
  node.type = "button";
  node.className = `btn-action ${className}`;
  node.textContent = label;
  node.disabled = disabled;
  if (!disabled) node.addEventListener("click", onClick);
  return node;
}

function renderActions(view) {
  const panel = $("actions");
  panel.replaceChildren();
  if (ui.dealing || ui.isSpectator || !view) return;
  if (view.claim && claimIsActionable(view.claim)) {
    const revealing = isAiDiscardRevealPending();
    if (!revealing) startClaimWindow(view);
    const claim = view.claim;
    const windowBox = document.createElement("div");
    windowBox.className = "claim-window";
    const timer = document.createElement("div");
    timer.id = "claim-timer";
    timer.className = "claim-timer";
    if (revealing) {
      timer.textContent = "先睇清楚電腦出牌";
    } else {
      const secs = claimSecondsLeft();
      timer.innerHTML = `仲有 <strong>${secs == null ? "—" : secs}</strong> 秒諗清楚`;
      if (secs != null && secs <= 2) timer.classList.add("is-low");
    }
    windowBox.appendChild(timer);
    const buttons = document.createElement("div");
    buttons.className = "claim-buttons";
    if (claim.actions.includes("win")) buttons.appendChild(button(claim.kind === "rob" ? "搶槓" : "食糊", "act-win", () => onClaim({ action: "win" })));
    if (claim.actions.includes("win-low") && !claim.actions.includes("win")) buttons.appendChild(button("未夠番", "act-block", () => {}, true));
    if (claim.actions.includes("kong")) buttons.appendChild(button("開槓", "act-kong", () => onClaim({ action: "kong" })));
    if (claim.actions.includes("pong")) buttons.appendChild(button("碰", "act-pong", () => onClaim({ action: "pong" })));
    (claim.chiCombos || []).forEach((combo) => {
      const label = combo.label ? `上 ${combo.label}` : "上";
      buttons.appendChild(button(label, "act-chi", () => onClaim({ action: "chi", combo })));
    });
    buttons.appendChild(button("甚麼都不做", "act-pass", () => onClaim({ action: "pass" })));
    if (!ui.claimThinkUsed) {
      buttons.appendChild(button("再想一想", "act-think", onClaimThinkMore));
    }
    windowBox.appendChild(buttons);
    panel.appendChild(windowBox);
    return;
  }
  const self = view.selfActions;
  if (!self || view.currentTurn !== ui.mySeat || view.phase !== "discard") return;
  if (self.canWin) panel.appendChild(button("自摸啦", "act-win", onSelfWin));
  if (self.winBlocked) panel.appendChild(button("仲未夠番", "act-block", () => {}, true));
  self.concealedKongs.forEach((option) => {
    panel.appendChild(button("暗槓", "act-kong", () => onConcealed(option.code)));
  });
  self.addedKongs.forEach((option) => {
    panel.appendChild(button("加槓", "act-kong", () => onAdded(option.code)));
  });
  if (self.canDiscard && ui.selectedHandId != null && (view.myHand || []).some((tile) => tile.id === ui.selectedHandId)) {
    const discardBtn = button("打出", "act-discard", onConfirmDiscard);
    discardBtn.id = "btn-discard";
    discardBtn.setAttribute("type", "button");
    panel.appendChild(discardBtn);
  }
}

function speak(seat, action) {
  const visual = visualOf(seat);
  const node = $(`speech-p${visual}`);
  if (!node) return;
  const word = BUBBLE[action] || "";
  node.replaceChildren();
  node.className = "speech";
  const artSrc = BUBBLE_ASSETS[action];
  if (artSrc) {
    const img = document.createElement("img");
    img.className = "speech-art";
    img.alt = word;
    img.decoding = "async";
    img.addEventListener("error", () => {
      img.remove();
      node.classList.remove("has-art");
    });
    img.src = artSrc;
    node.classList.add("has-art");
    node.appendChild(img);
  }
  const label = document.createElement("span");
  label.className = "speech-word";
  label.textContent = word;
  node.appendChild(label);
  void node.offsetWidth;
  node.classList.add("show");
  SoundManager.speak(action, seat);
}

function animateDice(values, done) {
  clearTimeout(ui.diceHideTimer);
  setDiceShown(true);
  ui.dealing = true;
  $("screen-game").classList.add("is-dealing");
  const duration = SoundManager.playDiceRoll() * 1000;
  const started = performance.now();
  const tick = (now) => {
    if (now - started >= duration) {
      renderDice(values);
      ui.dealing = false;
      $("screen-game").classList.remove("is-dealing");
      // 動畫完短暫顯示結果，之後收起枱中間骰仔，預留牌河位置。定莊／圈風唔受影響。
      scheduleDiceHide();
      done();
      return;
    }
    renderDice(values.map(() => 1 + Math.floor(Math.random() * 6)));
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

function later(fn, ms) {
  clearTimeout(ui.timer);
  const gen = ui.generation;
  ui.timer = setTimeout(() => {
    if (gen === ui.generation) fn();
  }, ms);
}

// t143 claim hints were deliberately omitted.
const CLAIM_WAIT_MS = 20000;
const CLAIM_THINK_MS = 5000;
const AI_ANNOUNCE_MS = 2000;
const AI_THINK_MS = 680;

function demoParams() {
  try {
    return new URLSearchParams(window.location.search);
  } catch (err) {
    return new URLSearchParams();
  }
}

function isDemoClaim() {
  return demoParams().has("demoClaim");
}

function demoKind() {
  const sp = demoParams();
  if (sp.has("demoClaim")) return "claim";
  if (sp.has("demoLateClaim")) return "lateClaim";
  const ai = sp.get("demoAi");
  if (ai) return `ai:${ai}`;
  return null;
}

function claimSecondsLeft() {
  if (!ui.claimDeadline) return null;
  return Math.max(0, Math.ceil((ui.claimDeadline - Date.now()) / 1000));
}

function claimKeyOf(view) {
  if (!view || (view.phase !== "claim" && view.phase !== "rob")) return null;
  const tile = (view.claim && view.claim.tile) || (view.lastDiscard && view.lastDiscard.tile);
  const from = (view.claim && view.claim.fromSeat) || (view.lastDiscard && view.lastDiscard.seat);
  if (!tile) return null;
  const code = typeof tile === "string" ? tile : tileCode(tile);
  return `${view.phase}:${from}:${code}`;
}

function clearClaimWindow() {
  ui.claimKey = null;
  ui.claimDeadline = 0;
  ui.claimThinkUsed = false;
  if (ui.claimTick) {
    clearInterval(ui.claimTick);
    ui.claimTick = 0;
  }
  (ui.claimAiTimers || []).forEach((id) => clearTimeout(id));
  ui.claimAiTimers = [];
  ui.claimAiSeats = new Set();
  ui.humanClaimWasShown = false;
}

function updateClaimTimerLabel() {
  const node = $("claim-timer");
  const secs = claimSecondsLeft();
  if (node) {
    const strong = node.querySelector("strong");
    if (strong) strong.textContent = secs == null ? "—" : String(secs);
    node.classList.toggle("is-low", secs != null && secs <= 2);
  }
  const hint = $("hint");
  const view = currentView();
  if (hint && view && (view.phase === "claim" || view.phase === "rob") && secs != null) {
    if (view.claim && view.claim.actions && view.claim.actions.includes("win-low") && !view.claim.actions.includes("win")) {
      hint.textContent = `仲未夠番呀，再諗過？（仲有 ${secs} 秒）`;
    } else if (view.claim) {
      hint.textContent = `有得食牌呀！快啲諗，仲有 ${secs} 秒`;
    } else {
      hint.textContent = `等緊大家諗清楚，仲有 ${secs} 秒`;
    }
    hint.hidden = !hint.textContent;
  }
  syncTableCenterBare();
}

function onClaimThinkMore() {
  if (ui.claimThinkUsed || !ui.claimDeadline) return;
  ui.claimThinkUsed = true;
  ui.claimDeadline += CLAIM_THINK_MS;
  const view = currentView();
  if (view) renderActions(view);
  updateClaimTimerLabel();
}

function startClaimWindow(view) {
  const key = claimKeyOf(view);
  if (!key) return;
  if (ui.claimKey === key) return;
  clearClaimWindow();
  ui.claimKey = key;
  ui.claimDeadline = Date.now() + CLAIM_WAIT_MS;
  ui.claimThinkUsed = false;
  ui.humanClaimWasShown = !!(view && view.claim && claimIsActionable(view.claim));
  const gen = ui.generation;
  const thisKey = key;
  ui.claimTick = setInterval(() => {
    if (gen !== ui.generation || ui.claimKey !== thisKey) {
      clearInterval(ui.claimTick);
      ui.claimTick = 0;
      return;
    }
    updateClaimTimerLabel();
    if (Date.now() >= ui.claimDeadline) finishClaimWindow("timeout");
  }, 200);
}

function humanStillDeciding(match) {
  if (!match || !match.pending) return false;
  const mine = match.pending.claims.find((claim) => claim.seat === ui.mySeat && !claim.response);
  return claimIsActionable(mine);
}

function aiAnnounceDelay(prevSeq) {
  if (!ui.match) return 0;
  const events = (ui.match.log || []).filter((event) => (event.seq || 0) > prevSeq);
  const announced = events.find((event) => (
    event.type === "pong" || event.type === "chi" || event.type === "kong"
    || event.type === "concealed_kong" || event.type === "added_kong"
    || event.type === "win" || event.type === "self_draw"
  ));
  if (!announced) return 0;
  if (announced.type === "win" || announced.type === "self_draw") return 0;
  if (ui.players[announced.seat] && ui.players[announced.seat].isAi) return AI_ANNOUNCE_MS;
  return 0;
}

function continueAfterResolution(prevSeq) {
  const delay = aiAnnounceDelay(prevSeq);
  if (delay) {
    renderBoard(viewFor(ui.match, ui.mySeat));
    later(() => pump(), delay);
    return;
  }
  pump();
}

function finishClaimWindow(reason) {
  if (!ui.claimKey) return;
  const key = ui.claimKey;
  // 先清 key，避免 interval 重入。
  ui.claimKey = null;
  if (ui.claimTick) {
    clearInterval(ui.claimTick);
    ui.claimTick = 0;
  }
  (ui.claimAiTimers || []).forEach((id) => clearTimeout(id));
  ui.claimAiTimers = [];
  ui.claimAiSeats = new Set();
  ui.claimDeadline = 0;
  ui.humanClaimWasShown = false;

  if (ui.mode === "online") {
    const view = currentView();
    if (reason === "timeout" && view && view.claim) {
      onClaim({ action: "pass" });
    }
    return;
  }
  if (!ui.match || (ui.match.phase !== "claim" && ui.match.phase !== "rob")) return;
  const prevSeq = ui.match.eventSeq || 0;
  if (reason === "timeout" || openClaims(ui.match).length) {
    resolveClaims(ui.match, { forcePass: true });
  } else {
    resolveClaims(ui.match);
  }
  playLogSince(prevSeq);
  ui.aiDiscardVisibleUntil = 0;
  continueAfterResolution(prevSeq);
}

function applyResolvedClaims(prevSeq) {
  playLogSince(prevSeq);
  clearClaimWindow();
  ui.aiDiscardVisibleUntil = 0;
  continueAfterResolution(prevSeq);
}

function settleClaimsIfReady() {
  if (ui.mode !== "offline" || !ui.match) return;
  if (ui.match.phase !== "claim" && ui.match.phase !== "rob") {
    clearClaimWindow();
    return;
  }
  // 人類考慮窗必須留到自己作答、撳過、或者 20 秒（再想一想後 25 秒）到。唔可以因為 AI 已經決定就提早關。
  if (humanStillDeciding(ui.match)) return;
  if (actionableOpenClaims(ui.match).length) return;
  const apply = () => {
    if (!ui.match || (ui.match.phase !== "claim" && ui.match.phase !== "rob")) return;
    const prevSeq = ui.match.eventSeq || 0;
    if (openClaims(ui.match).length) resolveClaims(ui.match, { forcePass: true });
    else resolveClaims(ui.match);
    if (ui.match.phase !== "claim" && ui.match.phase !== "rob") {
      applyResolvedClaims(prevSeq);
    }
  };
  if (!ui.humanClaimWasShown) {
    const wait = (ui.aiDiscardVisibleUntil || 0) - Date.now();
    if (wait > 0) {
      later(apply, wait);
      return;
    }
  }
  apply();
}

function tryResolveClaimWindow() {
  settleClaimsIfReady();
}

function playLogSince(prevSeq) {
  if (!ui.match) return;
  const events = (ui.match.log || []).filter((event) => (event.seq || 0) > prevSeq);
  const fxEvent = events.find((event) => event.type !== "kong_payout" && fxKindFromEvent(event))
    || events.find((event) => fxKindFromEvent(event));
  if (fxEvent) maybePlayPaomaziFx(fxEvent);
  events.forEach((event) => {
    if (event.type === "pong") speak(event.seat, "pong");
    else if (event.type === "chi") speak(event.seat, "chi");
    else if (event.type === "kong" || event.type === "concealed_kong" || event.type === "added_kong") speak(event.seat, "kong");
    else if (event.type === "win") {
      speak(event.seat, "win");
      SoundManager.playVictory();
    } else if (event.type === "self_draw") {
      speak(event.seat, "self");
      SoundManager.playVictory();
    }
  });
}

function takeCodeFromList(list, code) {
  const index = list.findIndex((tile) => tileCode(tile) === code);
  if (index < 0) return null;
  return list.splice(index, 1)[0];
}

function takeCodeFromState(state, code) {
  let tile = takeCodeFromList(state.wall, code);
  if (tile) return tile;
  for (let seat = 0; seat < 4; seat += 1) {
    tile = takeCodeFromList(state.hands[seat], code);
    if (tile) return tile;
  }
  return null;
}

/**
 * 開發用：網址加 ?demoClaim=1，開單機局並喺骰仔完結後
 * 由上家打出三筒，令玩家可以食糊同碰，方便睇 20 秒考慮窗、「甚麼都不做」同「再想一想」。
 * 唔會喺大廳加掣。
 */
function setupDemoClaim(state) {
  const humanCodes = ["3t", "3t", "1w", "2w", "3w", "4w", "5w", "6w", "7w", "8w", "9w", "E", "E"];
  const discardCode = "3t";
  const all = [...state.wall];
  state.hands.forEach((hand) => all.push(...hand));
  state.wall = all;
  state.hands = [[], [], [], []];
  state.melds = [[], [], [], []];
  state.rivers = [[], [], [], []];
  state.flowers = [[], [], [], []];
  humanCodes.forEach((code) => {
    const tile = takeCodeFromState(state, code);
    if (tile) state.hands[0].push(tile);
  });
  const discardTile = takeCodeFromState(state, discardCode);
  if (!discardTile) return false;
  // 其餘座位由牌牆補返正確隻數：上家（3）14 隻（包埋要打出嗰隻），其餘 13 隻。
  for (let seat = 1; seat <= 3; seat += 1) {
    const need = seat === 3 ? 13 : 13;
    while (state.hands[seat].length < need && state.wall.length) {
      state.hands[seat].push(state.wall.shift());
    }
    sortHand(state.hands[seat]);
  }
  sortHand(state.hands[0]);
  state.hands[3].push(discardTile);
  state.currentTurn = 3;
  state.drawnTileId = discardTile.id;
  state.phase = "discard";
  state.pending = null;
  state.lastDiscard = null;
  const result = discardById(state, 3, discardTile.id);
  return result.ok;
}

function resetDemoBoard(state) {
  const all = [...state.wall];
  state.hands.forEach((hand) => all.push(...hand));
  state.wall = all;
  state.hands = [[], [], [], []];
  state.melds = [[], [], [], []];
  state.rivers = [[], [], [], []];
  state.flowers = [[], [], [], []];
  state.pending = null;
  state.lastDiscard = null;
  state.settlement = null;
}

function dealCodes(state, seat, codes) {
  codes.forEach((code) => {
    const tile = takeCodeFromState(state, code);
    if (tile) state.hands[seat].push(tile);
  });
}

function fillSeatTo(state, seat, need) {
  while (state.hands[seat].length < need && state.wall.length) {
    state.hands[seat].push(state.wall.shift());
  }
  sortHand(state.hands[seat]);
}

function setupDiscardFrom(state, seat, discardTile) {
  fillSeatTo(state, seat, 13);
  for (let other = 0; other < 4; other += 1) {
    if (other === seat) continue;
    fillSeatTo(state, other, 13);
  }
  state.hands[seat].push(discardTile);
  state.currentTurn = seat;
  state.drawnTileId = discardTile.id;
  state.phase = "discard";
  return discardById(state, seat, discardTile.id, { defer: true }).ok;
}

function setupDemoLateClaim(state) {
  // 下家打出中：對家可以食糊，玩家（上家）可以碰。用來證明 AI 先作答都唔會關人類考慮窗。
  resetDemoBoard(state);
  dealCodes(state, 0, ["Z", "Z", "1t", "2t", "3t", "4t", "1s", "2s", "3s", "4s", "5s", "9w", "9s"]);
  dealCodes(state, 2, ["1w", "2w", "3w", "4w", "5w", "6w", "7w", "8w", "9w", "E", "E", "E", "Z"]);
  const discardTile = takeCodeFromState(state, "Z");
  if (!discardTile) return false;
  ui._demoForceClaim = { 2: "win" };
  return setupDiscardFrom(state, 1, discardTile);
}

function setupDemoAi(state, kind) {
  resetDemoBoard(state);
  ui._demoForceClaim = {};
  if (kind === "pong") {
    dealCodes(state, 0, ["1t", "2t", "3t", "4t", "5t", "6t", "7t", "1s", "2s", "3s", "7s", "8s", "9s"]);
    dealCodes(state, 2, ["Z", "Z", "1w", "2w", "3w", "4w", "5w", "6w", "7w", "8w", "9w", "S", "S"]);
    const discardTile = takeCodeFromState(state, "Z");
    if (!discardTile) return false;
    ui._demoForceClaim = { 2: "pong" };
    return setupDiscardFrom(state, 3, discardTile);
  }
  if (kind === "chi") {
    dealCodes(state, 0, ["3w", "9s", "9s", "1t", "2t", "3t", "4t", "5t", "6t", "7t", "8t", "1s", "2s"]);
    dealCodes(state, 1, ["1w", "2w", "4w", "5w", "6w", "7w", "8w", "9w", "E", "E", "S", "W", "N"]);
    const discardTile = takeCodeFromState(state, "3w");
    if (!discardTile) return false;
    ui._demoForceClaim = { 1: "chi" };
    // 玩家打出，電腦下家可以上。唔加 2 秒出牌等候，但宣布「上」之後會停 2 秒。
    return setupDiscardFrom(state, 0, discardTile);
  }
  if (kind === "kong") {
    dealCodes(state, 0, ["1t", "2t", "3t", "4t", "5t", "6t", "7t", "1s", "2s", "3s", "7s", "8s", "9s"]);
    dealCodes(state, 2, ["E", "E", "E", "1w", "2w", "3w", "4w", "5w", "6w", "7w", "8w", "9w", "S"]);
    const discardTile = takeCodeFromState(state, "E");
    if (!discardTile) return false;
    ui._demoForceClaim = { 2: "kong" };
    return setupDiscardFrom(state, 3, discardTile);
  }
  if (kind === "win") {
    dealCodes(state, 0, ["1t", "2t", "3t", "4t", "5t", "6t", "7t", "1s", "2s", "3s", "7s", "8s", "9s"]);
    dealCodes(state, 2, ["1w", "2w", "3w", "4w", "5w", "6w", "7w", "8w", "9w", "E", "E", "E", "Z"]);
    const winTile = takeCodeFromState(state, "Z");
    if (!winTile) return false;
    ui._demoForceClaim = { 2: "win" };
    return setupDiscardFrom(state, 3, winTile);
  }
  if (kind === "delay") {
    dealCodes(state, 0, ["1t", "2t", "3t", "4t", "5t", "6t", "7t", "1w", "2w", "3w", "4w", "5w", "6w"]);
    dealCodes(state, 1, ["1s", "2s", "3s", "4s", "5s", "6s", "7s", "E", "E", "S", "S", "W", "W"]);
    dealCodes(state, 2, ["7w", "8w", "9w", "7t", "8t", "9t", "F", "F", "B", "B", "N", "N", "Z"]);
    const discardTile = takeCodeFromState(state, "9s");
    if (!discardTile) return false;
    return setupDiscardFrom(state, 3, discardTile);
  }
  if (kind === "self") {
    dealCodes(state, 1, ["1w", "2w", "3w", "4w", "5w", "6w", "7w", "8w", "9w", "E", "E", "E", "Z"]);
    const drawn = takeCodeFromState(state, "Z");
    if (!drawn) return false;
    for (let seat = 0; seat < 4; seat += 1) {
      if (seat === 1) continue;
      fillSeatTo(state, seat, 13);
    }
    state.hands[1].push(drawn);
    sortHand(state.hands[1]);
    state.currentTurn = 1;
    state.drawnTileId = drawn.id;
    state.phase = "discard";
    return true;
  }
  return false;
}

function applyDemoSetup(state, kind) {
  ui._demoForceClaim = null;
  if (kind === "claim") return setupDemoClaim(state);
  if (kind === "lateClaim") return setupDemoLateClaim(state);
  if (kind && kind.startsWith("ai:")) return setupDemoAi(state, kind.slice(3));
  return false;
}

function hookTitleLogo() {
  const img = $("hero-title-logo");
  const fallback = $("hero-title-fallback");
  if (!img || !fallback) return;
  const showFallback = () => {
    img.classList.add("is-missing");
    fallback.hidden = false;
  };
  const showImage = () => {
    img.classList.remove("is-missing");
    fallback.hidden = true;
  };
  img.addEventListener("error", showFallback);
  img.addEventListener("load", showImage);
  if (img.complete) {
    if (img.naturalWidth > 0) showImage();
    else showFallback();
  } else {
    // 未載入完先顯示文字，避免大廳中間空咗一截。
    fallback.hidden = false;
  }
}

function launchLocal(nextRound) {
  ui.mode = "offline";
  ui.roomId = null;
  ui.isSpectator = false;
  ui.watchSeat = 0;
  ui.spectators = [];
  ui.generation += 1;
  clearTimeout(ui.timer);
  clearTimeout(ui.diceHideTimer);
  ui.diceVisible = false;
  clearClaimWindow();
  resetDrawBannerState();
  cancelAiReveal();
  clearPaomaziFx();
  clearAllChatBubbles();
  closeChatComposer();
  ui._demoForceClaim = null;
  closeModal("modal-score");
  showNetBanner("");
  preloadFxForCurrentVariant();
  if (!ui.match || !nextRound) {
    // 開新遊戲／開新房／重新開枱：四人由 0 分重新計。下一局走 prepareNextRound 累積。輸咗可以係負數。
    resetPlayersToStartingScores();
    clearHandSelection();
    ui.match = createTable({
      variant: ui.variant,
      winMode: ui.winMode,
      chongMode: ui.chongMode,
      minFan: ui.minFan,
      maxFan: ui.maxFan,
      includeFlowers: ui.includeFlowers,
    }, startingScores());
  } else {
    prepareNextRound(ui.match);
  }
  beginRound(ui.match);
  show("screen-game");
  const gen = ui.generation;
  renderBoard(viewFor(ui.match, ui.mySeat));
  animateDice(ui.match.dice, () => {
    if (gen !== ui.generation) return;
    finishDice(ui.match);
    const kind = demoKind();
    if (kind && !nextRound) applyDemoSetup(ui.match, kind);
    pump();
  });
}

function tableContext(match, seat) {
  return {
    seat,
    seatWind: seatWind(seat, match.dealerSeat),
    roundWind: match.roundWind,
    rivers: match.rivers,
    melds: match.melds,
    flowers: match.flowers,
    rules: match.rules,
    level: ui.aiLevel,
    isDealer: seat === match.dealerSeat,
    dealerStreak: match.dealerStreak || 0,
    visit: ((match.rivers && match.rivers[seat]) || []).length + 1,
  };
}

function scheduleAiClaims() {
  if (!ui.match || !ui.match.pending) return;
  const gen = ui.generation;
  if (!ui.claimAiSeats) ui.claimAiSeats = new Set();
  const pending = openClaims(ui.match);
  pending.forEach((claim, index) => {
    if (!(ui.players[claim.seat] && ui.players[claim.seat].isAi)) return;
    if (ui.claimAiSeats.has(claim.seat)) return;
    ui.claimAiSeats.add(claim.seat);
    const timerId = setTimeout(() => {
      if (ui.generation !== gen) return;
      if (!ui.match || !ui.match.pending) return;
      const live = ui.match.pending.claims.find((item) => item.seat === claim.seat && !item.response);
      if (!live) return;
      const decision = decideClaim({
        ...tableContext(ui.match, claim.seat),
        claim: { ...live, tile: ui.match.pending.tile },
        hand: ui.match.hands[claim.seat],
        forceAction: ui._demoForceClaim && ui._demoForceClaim[claim.seat],
      });
      answerClaim(ui.match, claim.seat, decision, { defer: true });
      tryResolveClaimWindow();
    }, 480 + index * 180);
    ui.claimAiTimers.push(timerId);
  });
}

function afterAiMove() {
  if (ui.mode !== "offline" || !ui.match) return;
  const match = ui.match;
  renderBoard(viewFor(match, ui.mySeat));
  if (match.phase === "settlement") {
    pump();
    return;
  }
  if (match.phase === "claim" || match.phase === "rob") {
    if (!ui.aiDiscardVisibleUntil) ui.aiDiscardVisibleUntil = Date.now() + aiDiscardRevealMs();
    if (humanStillDeciding(match)) {
      // 電腦出牌：紅框先等 2 秒，食牌倒數之後先開始；期間已經可以撳食牌。
      renderBoard(viewFor(match, ui.mySeat));
      scheduleAiClaims();
      afterAiDiscardReveal(() => {
        if (!ui.match || (ui.match.phase !== "claim" && ui.match.phase !== "rob")) return;
        const next = viewFor(ui.match, ui.mySeat);
        startClaimWindow(next);
        renderBoard(next);
        scheduleAiClaims();
        tryResolveClaimWindow();
      });
      return;
    }
    scheduleAiClaims();
    tryResolveClaimWindow();
    return;
  }
  // 電腦剛碰／上／開槓／打出無人食嘅牌：停等玩家睇清楚。出牌用紅框等候，其他宣布用 2 秒。
  const wait = ui.aiDiscardVisibleUntil
    ? Math.max(0, ui.aiDiscardVisibleUntil - Date.now())
    : AI_ANNOUNCE_MS;
  later(() => {
    ui.aiRevealActive = false;
    ui.aiDiscardVisibleUntil = 0;
    pump();
  }, wait);
}

function pump() {
  if (ui.mode !== "offline" || !ui.match) return;
  const match = ui.match;
  if (match.phase === "claim" || match.phase === "rob") {
    const fromSeat = match.pending && match.pending.fromSeat;
    if (fromSeat != null && isAiSeat(ui.players, fromSeat) && !ui.aiDiscardVisibleUntil) {
      ui.aiDiscardVisibleUntil = Date.now() + aiDiscardRevealMs();
    }
  }
  renderBoard(viewFor(match, ui.mySeat));
  if (match.phase === "settlement") {
    presentSettlement(match.settlement);
    return;
  }
  if (match.phase === "discard") {
    const seat = match.currentTurn;
    if (ui.players[seat] && ui.players[seat].isAi) later(() => { playAiSelf(seat); afterAiMove(); }, AI_THINK_MS);
    return;
  }
  if (match.phase === "claim" || match.phase === "rob") {
    const pending = openClaims(match);
    if (!pending.length) {
      settleClaimsIfReady();
      return;
    }
    if (humanStillDeciding(match)) {
      // 電腦出牌：紅框先等 2 秒，食牌倒數之後先開始。
      scheduleAiClaims();
      afterAiDiscardReveal(() => {
        if (!ui.match || (ui.match.phase !== "claim" && ui.match.phase !== "rob")) return;
        const next = viewFor(ui.match, ui.mySeat);
        startClaimWindow(next);
        renderBoard(next);
        scheduleAiClaims();
        tryResolveClaimWindow();
      });
      return;
    }
    scheduleAiClaims();
    tryResolveClaimWindow();
    return;
  }
}

function playAiSelf(seat) {
  const match = ui.match;
  const actions = legalSelfActions(match, seat);
  const decision = decideSelfTurn({
    ...tableContext(match, seat),
    actions,
    hand: match.hands[seat],
  });
  if (decision.action === "win") {
    declareSelfWin(match, seat);
    speak(seat, "self");
    SoundManager.playVictory();
    maybePlayPaomaziFx({ type: "self_draw", seat, tiles: (match.settlement && match.settlement.hand) || [] });
    return;
  }
  if (decision.action === "concealed_kong") {
    declareConcealedKong(match, seat, decision.code);
    speak(seat, "kong");
    maybePlayPaomaziFx({ type: "concealed_kong", seat, tiles: [decision.code, decision.code, decision.code, decision.code] });
    return;
  }
  if (decision.action === "added_kong") {
    declareAddedKong(match, seat, decision.code);
    speak(seat, "kong");
    maybePlayPaomaziFx({ type: "added_kong", seat, tiles: [decision.code, decision.code, decision.code, decision.code] });
    return;
  }
  // 電腦只可以打出手上已有嘅牌，唔可以中途變出一隻。
  const hand = match.hands[seat] || [];
  const fromHand = hand.find((tile) => tile.id === decision.tileId) || hand[hand.length - 1];
  if (!fromHand) return;
  discardById(match, seat, fromHand.id, { defer: true });
  SoundManager.playTileHit();
  if (!ui.aiDiscardVisibleUntil) ui.aiDiscardVisibleUntil = Date.now() + aiDiscardRevealMs();
}

function onDiscard(tile) {
  if (ui.busy) return;
  if (ui.mode === "online") {
    const previous = ui.netView;
    const version = previous && previous.version;
    // 等伺服器回覆之前，先從手牌拿走呢隻並放到河／中央紅框，避免打出後殘留到下一輪。
    const preview = applyDiscardEvent(previous, { type: "discard", seat: ui.mySeat, tile });
    ui.netView = preview;
    ui.displayView = null;
    renderBoard(preview);
    onlineAction(async () => {
      const result = await Net.discardTile(ui.roomId, tileCode(tile), version);
      if (!result.ok) {
        ui.netView = previous;
        ui.displayView = null;
        if (previous) renderBoard(previous);
      }
      return result;
    });
    return;
  }
  const view = currentView();
  if (!view || !view.selfActions.canDiscard) return;
  // defer：先讓畫面即刻刷新（手牌移除、河牌同中央紅框出現），再處理食牌／過牌。
  const result = discardById(ui.match, ui.mySeat, tile.id, { defer: true });
  if (!result.ok) return;
  SoundManager.playTileHit();
  if (!ui.aiDiscardVisibleUntil) ui.aiDiscardVisibleUntil = Date.now() + aiDiscardRevealMs();
  renderBoard(viewFor(ui.match, ui.mySeat));
  pump();
}

function onSelfWin() {
  if (ui.mode === "online") {
    onlineAction(() => Net.winHand(ui.roomId, ui.netView.version));
    return;
  }
  const result = declareSelfWin(ui.match, ui.mySeat);
  if (!result.ok) return;
  speak(ui.mySeat, "self");
  SoundManager.playVictory();
  maybePlayPaomaziFx({ type: "self_draw", seat: ui.mySeat, tiles: (ui.match.settlement && ui.match.settlement.hand) || [] });
  pump();
}

function onConcealed(code) {
  if (ui.mode === "online") {
    onlineAction(() => Net.claimKong(ui.roomId, code, ui.netView.version));
    return;
  }
  declareConcealedKong(ui.match, ui.mySeat, code);
  speak(ui.mySeat, "kong");
  maybePlayPaomaziFx({ type: "concealed_kong", seat: ui.mySeat, tiles: [code, code, code, code] });
  pump();
}

function onAdded(code) {
  if (ui.mode === "online") {
    onlineAction(() => Net.claimKong(ui.roomId, code, ui.netView.version));
    return;
  }
  declareAddedKong(ui.match, ui.mySeat, code);
  speak(ui.mySeat, "kong");
  maybePlayPaomaziFx({ type: "added_kong", seat: ui.mySeat, tiles: [code, code, code, code] });
  pump();
}

function onClaim(response) {
  if (ui.busy || ui.isSpectator) return;
  if (ui.mode === "online") {
    if (!ui.netView || !ui.roomId) return;
    const panel = $("actions");
    if (panel) panel.querySelectorAll("button").forEach((btn) => { btn.disabled = true; });
    clearClaimWindow();
    cancelAiReveal();
    const version = ui.netView.version;
    const opts = { allowBenignClaimRace: response.action === "pass" };
    if (response.action === "pass") onlineAction(() => Net.passClaim(ui.roomId, version), opts);
    else if (response.action === "win") onlineAction(() => Net.winHand(ui.roomId, version), opts);
    else if (response.action === "pong") onlineAction(() => Net.claimPong(ui.roomId, version), opts);
    else if (response.action === "kong") onlineAction(() => Net.claimKong(ui.roomId, "", version), opts);
    else if (response.action === "chi") {
      const codes = response.combo.tiles.map(tileCode);
      onlineAction(() => Net.claimChi(ui.roomId, codes[0], codes[1], version), opts);
    }
    return;
  }
  if (!ui.match) return;
  clearAiRevealTimer();
  ui.aiRevealActive = false;
  const prevSeq = ui.match.eventSeq || 0;
  answerClaim(ui.match, ui.mySeat, response, { defer: true });
  if (humanStillDeciding(ui.match) || actionableOpenClaims(ui.match).length) {
    renderBoard(viewFor(ui.match, ui.mySeat));
    tryResolveClaimWindow();
    return;
  }
  resolveClaims(ui.match);
  if (ui.match.phase !== "claim" && ui.match.phase !== "rob") {
    applyResolvedClaims(prevSeq);
    return;
  }
  renderBoard(viewFor(ui.match, ui.mySeat));
  tryResolveClaimWindow();
}

function showSettlement(settlement) {
  if (!settlement) return;
  const draw = settlement.kind === "draw";
  const pao = !!(settlement.variant === "paomazi" || isPaoMaZai(ui.match && ui.match.rules) || ui.variant === "paomazi");
  $("score-title").textContent = draw
    ? "流局"
    : (settlement.isRobKong ? "搶槓胡" : (settlement.isSelfDraw ? "自摸" : "食糊"));
  const seat = draw ? ui.mySeat : settlement.winnerSeat;
  const player = ui.players[seat] || meSeat(seat, true);
  $("score-name").textContent = draw ? "冇人食糊" : player.name;
  $("score-pattern").textContent = settlement.patternName || "";
  setAvatar($("score-avatar"), draw ? "" : player.avatar);
  const hand = $("score-hand");
  hand.replaceChildren();
  if (!draw) {
    const toTile = (code) => {
      if (!code) return null;
      if (typeof code === "object") return code;
      try { return parseCode(code); } catch (err) { return null; }
    };
    (settlement.melds || []).forEach((meld) => {
      const tiles = meld && Array.isArray(meld.tiles) ? meld.tiles : [];
      tiles.forEach((code) => {
        const tile = toTile(code);
        if (tile) hand.appendChild(tileFace(tile, true, false));
      });
    });
    (settlement.hand || []).forEach((code) => {
      const tile = toTile(code);
      if (tile) hand.appendChild(tileFace(tile, true, false));
    });
  }
  const horseBox = $("score-horse");
  if (horseBox) {
    horseBox.replaceChildren();
    if (!draw && pao && settlement.isSelfDraw) {
      horseBox.classList.remove("hidden");
      const lab = document.createElement("span");
      lab.className = "horse-label";
      lab.textContent = settlement.horseTile
        ? (settlement.horseHit ? `獎馬：${settlement.horseLabel}（中馬）` : `獎馬：${settlement.horseLabel}（唔中）`)
        : "獎馬：牌牆已空";
      horseBox.appendChild(lab);
      if (settlement.horseTile) horseBox.appendChild(tileFace(parseCode(settlement.horseTile), true, false));
    } else {
      horseBox.classList.add("hidden");
    }
  }
  const fans = $("score-fans");
  fans.replaceChildren();
  (settlement.breakdown || []).forEach((item) => {
    const row = document.createElement("div");
    row.className = "fan-row";
    const name = document.createElement("span");
    name.textContent = item.name + (item.note && pao ? `（${item.note}）` : "");
    const fan = document.createElement("strong");
    if (pao) {
      fan.textContent = item.points ? `${formatScore(item.points)} 分` : "";
    } else if (item.fan) {
      fan.textContent = `${item.fan}番`;
    } else {
      fan.textContent = item.note || "";
    }
    row.append(name, fan);
    fans.appendChild(row);
  });
  const totalLabel = $("score-total-label");
  if (totalLabel) totalLabel.textContent = pao ? "今局得分" : "總計番數";
  let total;
  if (draw) total = "—";
  else if (pao) total = `${settlement.isSelfDraw || settlement.isRobKong ? "共收" : "收"} ${formatScore(settlement.winnerGain)} 分`;
  else {
    total = `${settlement.rawFan}番`;
    if (settlement.chongMode) total += ` · ${chongModeLabel(settlement.chongMode)}`;
    if (settlement.winnerGain != null) total += ` · 收 ${formatScore(settlement.winnerGain)} 分`;
  }
  if (!draw && !pao && settlement.capped) total += `（封頂按 ${settlement.scoredFan}番計）`;
  $("score-total").textContent = total;
  const pays = $("score-pays");
  pays.replaceChildren();
  ui.players.forEach((playerItem, index) => {
    const row = document.createElement("div");
    row.className = "pay-row";
    const who = document.createElement("span");
    who.textContent = playerItem.name;
    const delta = (settlement.deltas && settlement.deltas[index]) || 0;
    const amount = document.createElement("span");
    amount.className = delta >= 0 ? "up" : "down";
    amount.textContent = `${delta >= 0 ? "+" : ""}${formatScore(delta)} 分`;
    row.append(who, amount);
    pays.appendChild(row);
    if (settlement.scores && settlement.scores[index] != null) playerItem.score = settlement.scores[index];
  });
  const hostDisconnected = ui.mode === "online" && !ui.isHost && !ui.isSpectator
    && ui.players && ui.players[0] && !ui.players[0].isAi
    && (ui.players[0].aiTakeover === true || ui.players[0].connected === false);
  const canStartNext = ui.mode !== "online" || (!ui.isSpectator && (ui.isHost || hostDisconnected));
  $("btn-next").textContent = ui.isSpectator
    ? "觀戰中 · 等待下一局"
    : (!canStartNext ? "等待房主開下一局" : "下一局");
  $("btn-next").disabled = !canStartNext;
  openModal("modal-score");
}

function renderWaiting() {
  $("wait-code").textContent = ui.roomCode || "單機";
  if (ui.variant === "paomazi") {
    const mode = ui.winMode === "selfdraw" ? "只能自摸" : "點炮／自摸皆可";
    $("wait-rules").textContent = `大陸麻雀（跑馬仔）· ${mode} · 自摸先翻獎馬 · 底分 10 分 · 電腦${ui.aiLevel}`;
  } else {
    $("wait-rules").textContent = `起糊 ${ui.minFan} 番 · 封頂 ${ui.maxFan} 番 · 花牌${ui.includeFlowers ? "開" : "關"} · ${chongModeLabel(ui.chongMode)} · 電腦${ui.aiLevel}`;
  }
  $("btn-start").classList.toggle("hidden", !ui.isHost);
  const levelBox = $("wait-ai-level");
  if (levelBox) {
    levelBox.hidden = false;
    levelBox.classList.toggle("is-locked", !ui.isHost);
    levelBox.querySelectorAll(".ai-level-btn").forEach((btn) => {
      btn.disabled = !ui.isHost;
    });
    paintAiLevelButtons(levelBox);
    bindAiLevelButtons(levelBox);
  }
  const box = $("wait-seats");
  box.replaceChildren();
  ui.players.forEach((player, seat) => {
    const card = document.createElement("div");
    card.className = `seat-card${player.isEmpty ? "" : " filled"}`;
    const wind = document.createElement("div");
    wind.className = "wind";
    wind.textContent = WINDS[seat];
    card.appendChild(wind);
    if (!player.isEmpty) {
      const avatar = document.createElement("div");
      avatar.className = "avatar-md";
      setAvatar(avatar, player.avatar);
      const name = document.createElement("strong");
      name.textContent = `${player.name}${seat === ui.mySeat ? "（你）" : ""}`;
      const flag = document.createElement("div");
      flag.className = player.isAi ? "ai-tag" : player.ready ? "ready-on" : "ready-off";
      flag.textContent = player.isAi ? "電腦" : player.ready ? "已準備" : "未準備";
      card.append(avatar, name, flag);
      if (ui.isHost && player.isAi) {
        const back = document.createElement("button");
        back.className = "btn";
        back.type = "button";
        back.textContent = "改返等待真人";
        back.addEventListener("click", () => setSeat(seat, false));
        card.appendChild(back);
      }
    } else if (ui.isHost) {
      const ai = document.createElement("button");
      ai.className = "btn btn-gold";
      ai.type = "button";
      ai.textContent = "AI 電腦";
      ai.addEventListener("click", () => setSeat(seat, true));
      const wait = document.createElement("button");
      wait.className = "btn";
      wait.type = "button";
      wait.textContent = "等待真人";
      wait.disabled = true;
      card.append(ai, wait);
    } else {
      card.append("等待真人");
    }
    const link = document.createElement("div");
    link.className = "note";
    link.textContent = player.connected === false ? "離線" : "";
    card.appendChild(link);
    box.appendChild(card);
  });
  const self = ui.players[ui.mySeat];
  $("btn-ready").textContent = self && self.ready ? "取消準備" : "準備";
}

async function setSeat(seat, makeAi) {
  if (ui.mode === "online") {
    await onlineAction(() => Net.setSeatAi(ui.roomId, seat, makeAi));
    return;
  }
  const used = ui.players.map((player) => player.name);
  const usedAvatars = ui.players.map((player) => player.avatar).filter(Boolean);
  ui.players[seat] = makeAi ? aiSeat(seat, used, usedAvatars) : emptySeat(seat);
  renderWaiting();
}

function fillEmptyWithAi() {
  const used = ui.players.map((player) => player.name);
  const usedAvatars = ui.players.map((player) => player.avatar).filter(Boolean);
  ui.players = ui.players.map((player, seat) => (player.isEmpty ? aiSeat(seat, used, usedAvatars) : player));
}

function startOfflineFromWaiting() {
  if (ui.players.some((player) => !player.isEmpty && !player.isAi && !player.ready)) {
    window.alert("仲有人未準備好喎，再等陣啦。");
    return;
  }
  fillEmptyWithAi();
  ui.match = null;
  launchLocal(false);
}

function quickPlay() {
  saveProfile();
  readRules();

  ui.mySeat = 0;
  ui.isHost = true;
  ui.roomCode = "單機";
  const used = [ui.profile.name];
  const usedAvatars = [ui.profile.avatar].filter(Boolean);
  ui.players = [meSeat(0, true), aiSeat(1, used, usedAvatars), aiSeat(2, used, usedAvatars), aiSeat(3, used, usedAvatars)];
  ui.match = null;
  launchLocal(false);
}

function createOffline() {
  saveProfile();
  readRules();
  ui.mySeat = 0;
  ui.isHost = true;
  ui.mode = "offline";
  ui.roomCode = String(10000 + Math.floor(Math.random() * 90000));
  ui.players = [meSeat(0, true), emptySeat(1), emptySeat(2), emptySeat(3)];
  show("screen-waiting");
  renderWaiting();
}

async function createOnline() {
  saveProfile();
  readRules();
  const result = await Net.createRoom({
    minFan: ui.minFan,
    maxFan: ui.maxFan,
    includeFlowers: ui.includeFlowers,
    variant: ui.variant,
    winMode: ui.winMode,
    chongMode: ui.chongMode,
    name: ui.profile.name,
    avatar: ui.profile.avatar,
  });
  if (!result.ok) {
    if (ui.variant === "paomazi") {
      window.alert(result.message || "連線跑馬仔要等資料庫更新。而家改為本機開房，一樣可以對電腦或者等朋友稍後再連。");
    } else {
      window.alert(result.message || "開房唔成，改為自己開枱啦。");
    }
    createOffline();
    return;
  }
  applyRoom(result.view, true);
  show("screen-waiting");
  renderWaiting();
  attachOnlineReconnect();
  Net.setAiLevel(ui.roomId, ui.aiLevel).catch(() => {});
}

async function joinOnline() {
  const code = $("room-code").value.trim();
  if (!/^\d{4,6}$/.test(code)) {
    window.alert("房號要 4 至 6 位數字呀。");
    return;
  }
  const ready = await Net.autoConnect();
  if (!ready.ok || !Net.connected()) {
    setBadge("off", "單機開枱");
    window.alert("而家連唔到課堂房間，入唔到別人嘅房。不如先自己開枱，對三個電腦過兩圈？");
    return;
  }
  setBadge("on", "已接通");
  saveProfile();
  const result = await Net.joinRoom({ code, name: ui.profile.name, avatar: ui.profile.avatar });
  if (!result.ok) {
    window.alert(result.message || "入房唔成喎");
    return;
  }
  clearAllChatBubbles();
  const wasSpectator = !!result.view.isSpectator;
  if (wasSpectator) {
    const turn = Number(result.view.currentTurn);
    ui.watchSeat = Number.isInteger(turn) && turn >= 0 && turn <= 3 ? turn : 0;
  }
  applyRoom(result.view, false);
  const inProgress = result.view.status === "playing"
    || result.view.status === "settlement"
    || result.view.phase === "discard"
    || result.view.phase === "claim"
    || result.view.phase === "rob"
    || result.view.phase === "settlement"
    || result.view.phase === "dice";
  if (inProgress || ui.isSpectator) {
    show("screen-game");
    setDiceShown(false);
    renderBoard(ui.netView);
    if (ui.netView.phase === "settlement") showOnlineSettlementSafely(ui.netView);
    else if (ui.netView.claim && !ui.isSpectator) startClaimWindow(ui.netView);
    syncDisconnectNotice(ui.netView);
    if (ui.isSpectator) {
      showNetBanner("已加入觀看牌局，點選上方或牌桌玩家可自由切換觀看手牌。", 4500);
    } else {
      showNetBanner("歡迎返嚟！已恢復你的座位，繼續自己的牌局。", 4000);
    }
  } else {
    show("screen-waiting");
    renderWaiting();
  }
  attachOnlineReconnect();
}

function applyRoom(view, hostHint) {
  ui.mode = "online";
  ui.roomId = view.roomId;
  ui.roomCode = view.code;
  ui.isSpectator = !!view.isSpectator;
  ui.spectators = Array.isArray(view.spectators) ? view.spectators : [];
  ui.mySeat = view.mySeat != null ? view.mySeat : 0;
  if (ui.isSpectator && (!Number.isInteger(ui.watchSeat) || ui.watchSeat < 0 || ui.watchSeat > 3)) {
    ui.watchSeat = 0;
  }
  ui.isHost = ui.isSpectator ? false : (view.amHost != null ? view.amHost : hostHint);
  ui.minFan = view.rules.minFan;
  ui.maxFan = view.rules.maxFan;
  ui.includeFlowers = view.rules.includeFlowers;
  if (view.rules.variant) ui.variant = view.rules.variant === "paomazi" ? "paomazi" : "hk";
  preloadFxForCurrentVariant();
  if (view.rules.winMode) ui.winMode = view.rules.winMode === "selfdraw" ? "selfdraw" : "both";
  ui.chongMode = normalizeChongMode(view.rules.chongMode || ui.chongMode);
  if (view.rules.aiLevel || view.aiLevel) ui.aiLevel = normalizeLevel(view.rules.aiLevel || view.aiLevel);
  ui.players = view.players;
  ui.netView = adaptView(view);
}

function reviveTileValue(tile, id) {
  if (tile == null || tile === "") return null;
  if (typeof tile === "object") {
    if (tile.suit || tile.value) return { ...tile, id: tile.id != null ? tile.id : id };
    if (tile.tile) return reviveTileValue(tile.tile, id);
  }
  try {
    return parseCode(tile, id);
  } catch (err) {
    return null;
  }
}

function reviveLastDiscard(last) {
  if (!last) return null;
  const tile = reviveTileValue(last.tile, 1);
  if (!tile) return null;
  return { seat: last.seat, tile };
}

function adaptView(view) {
  const hand = (view.myHand || []).map((code, index) => parseCode(code, index + 1));
  let drawnTileId = null;
  if (view.drawnTile) {
    for (let i = hand.length - 1; i >= 0; i -= 1) {
      if (tileCode(hand[i]) === view.drawnTile) {
        drawnTileId = hand[i].id;
        break;
      }
    }
  }
  const revive = (codes = []) => codes.map((code, index) => parseCode(code, index + 1));
  const reviveHand = (tiles = []) => (tiles || []).map((tile, index) => (
    tile && typeof tile === "object" ? { ...tile } : parseCode(tile, index + 1)
  ));
  const allHands = Array.isArray(view.allHands)
    ? view.allHands.map((seatHand) => reviveHand(seatHand))
    : null;
  const revealedSource = view.revealedHands
    || (view.settlement && view.settlement.kind === "draw" ? view.settlement.revealedHands : null);
  const revealedHands = Array.isArray(revealedSource)
    ? revealedSource.map((seatHand) => {
      const tiles = reviveHand(seatHand);
      sortHand(tiles);
      return tiles;
    })
    : null;
  return {
    ...view,
    myHand: hand,
    allHands,
    revealedHands,
    drawnTileId,
    melds: (view.melds || [[], [], [], []]).map((list) => list.map((meld) => ({
      ...meld,
      tiles: revive(meld.tiles),
    }))),
    rivers: (view.rivers || [[], [], [], []]).map(revive),
    flowers: (view.flowers || [[], [], [], []]).map(revive),
    lastDiscard: reviveLastDiscard(view.lastDiscard),
    claim: view.claim ? {
      ...view.claim,
      chiCombos: (view.claim.chiCombos || []).map((combo) => ({
        label: combo.label,
        tiles: revive(combo.tiles),
      })),
    } : null,
  };
}

function clearDisconnectAutoLeave() {
  if (ui.disconnectLeaveTimer) {
    clearInterval(ui.disconnectLeaveTimer);
    ui.disconnectLeaveTimer = 0;
  }
}

function leaveOnlineRoomToLobby(options = {}) {
  clearHandSelection();
  ui.generation += 1;
  clearTimeout(ui.timer);
  clearTimeout(ui.diceHideTimer);
  ui.diceVisible = false;
  ui.localDisconnectNotice = false;
  ui.isSpectator = false;
  ui.watchSeat = 0;
  ui.spectators = [];
  ui.lastTakeoverKey = "";
  clearDisconnectAutoLeave();
  closeModal("modal-disconnect");
  closeModal("modal-score");
  Net.resetRoomReconnect();
  clearClaimWindow();
  resetDrawBannerState();
  cancelAiReveal();
  clearPaomaziFx();
  clearAllChatBubbles();
  closeChatComposer();
  clearViewPoll();
  showNetBanner("");
  const roomId = ui.mode === "online" ? ui.roomId : null;
  if (roomId) {
    ui.mode = "offline";
    ui.roomId = null;
    ui.roomCode = "";
    if (options.skipRpc) {
      Net.unsubscribeIfRoom(roomId).catch(() => {});
    } else {
      Net.leaveRoom(roomId)
        .then((res) => {
          if (res && res.terminated) {
            Net.broadcastRoomClosed(roomId, "all_left");
          }
        })
        .catch(() => {})
        .finally(() => {
          Net.unsubscribeIfRoom(roomId).catch(() => {});
        });
    }
  }
  ui.match = null;
  ui.netView = null;
  show("screen-lobby");
  if (options.notice) {
    showGlobalToast(options.notice, 4500);
  }
}

function handleOnlineRoomTerminated(notice = "所有玩家已離開，牌局已終止。") {
  if (ui.mode !== "online") return;
  leaveOnlineRoomToLobby({ skipRpc: true, notice });
}

function showDisconnectLeaveModal(dropped, options = {}) {
  const message = disconnectLeaveMessage(dropped, options);
  const title = $("disconnect-title");
  const body = $("disconnect-message");
  const btn = $("btn-disconnect-leave");
  if (title) title.textContent = "有同學斷線了";
  if (body) body.textContent = message;
  if (btn) btn.textContent = "離開房間";
  openModal("modal-disconnect");
  if (options.autoLeave === false) return;
  if (ui.disconnectLeaveTimer) return;
  let remain = 8;
  const tick = () => {
    if (ui.mode !== "online") {
      clearDisconnectAutoLeave();
      return;
    }
    if (btn) btn.textContent = remain > 0 ? `離開房間（${remain}）` : "離開房間";
    if (remain <= 0) {
      clearDisconnectAutoLeave();
      leaveOnlineRoomToLobby();
      return;
    }
    remain -= 1;
  };
  if (btn) btn.textContent = `離開房間（${remain}）`;
  ui.disconnectLeaveTimer = setInterval(tick, 1000);
}

/**
 * 斷線由電腦暫代：唔再彈出離房倒數或踢走其他玩家。
 * 喺橫幅輕量提示邊位暫時由電腦代打，原玩家重新輸入房號可隨時歸位繼續。
 */
function syncDisconnectNotice(view) {
  if (ui.mode !== "online") return;
  closeModal("modal-disconnect");
  clearDisconnectAutoLeave();
  const phase = view && view.phase;
  if (!phase || phase === "waiting") {
    ui.lastTakeoverKey = "";
    return;
  }
  const taken = findTakeoverHumans(view);
  const key = taken.map((p) => `${p.seat}:${p.name}`).join(",");
  if (taken.length) {
    if (key !== ui.lastTakeoverKey) {
      ui.lastTakeoverKey = key;
      showNetBanner(aiTakeoverMessage(taken), 5000);
    }
  } else if (ui.lastTakeoverKey) {
    ui.lastTakeoverKey = "";
    showNetBanner("斷線玩家已返嚟，繼續牌局！", 3500);
  }
}

function attachOnlineReconnect() {
  Net.unsubscribe().catch(() => {});
  const roomId = ui.roomId;
  const onChat = (chat) => showChatBubble(chat);
  const onRoomClosed = () => {
    if (ui.mode !== "online" || ui.roomId !== roomId) return;
    handleOnlineRoomTerminated("所有玩家已離開，牌局已終止。");
  };
  const retry = () => {
    if (ui.mode !== "online" || ui.roomId !== roomId) return;
    Net.subscribe(roomId, () => refreshOnline(), onChat, onRoomClosed);
    refreshOnline();
  };
  Net.attachRoomReconnect({
    retry,
    onRetrying: ({ remain }) => {
      if (ui.mode !== "online" || ui.roomId !== roomId) return;
      const sec = Math.max(1, Math.ceil(remain / 1000));
      showNetBanner(`線唔穩，再試緊接通（約 ${sec} 秒）…`);
    },
    onFormalDisconnect: () => {
      if (ui.mode !== "online" || ui.roomId !== roomId) return;
      ui.localDisconnectNotice = true;
      const codeHint = ui.roomCode ? `（房號 ${ui.roomCode}）` : "";
      showNetBanner(`網絡暫時斷線，已由電腦暫代你的位置；網絡恢復會自動重連，或可重新輸入房號${codeHint}繼續牌局。`);
    },
    onRecovered: () => {
      if (ui.mode !== "online" || ui.roomId !== roomId) return;
      ui.localDisconnectNotice = false;
      closeModal("modal-disconnect");
      clearDisconnectAutoLeave();
      showNetBanner("");
    },
  });
  Net.subscribe(roomId, () => refreshOnline(), onChat, onRoomClosed);
  startViewPoll();
}

async function refreshOnline(options = {}) {
  if (ui.mode !== "online" || !ui.roomId) return;
  const fromPoll = !!options.fromPoll;
  if (ui.busy || ui.aiRevealActive) {
    ui.pendingOnlineRefresh = true;
    return;
  }
  if (ui.refreshingOnline) return;
  ui.refreshingOnline = true;
  const roomId = ui.roomId;
  try {
    const result = await Net.getGameView(roomId);
    if (ui.mode !== "online" || ui.roomId !== roomId) return;
    if (!result.ok) {
      if (isRoomTerminatedError(result.message)) {
        handleOnlineRoomTerminated("所有玩家已離開，牌局已終止。");
        return;
      }
      if (fromPoll) {
        scheduleViewPollRetry(VIEW_POLL_RETRY_MS);
        return;
      }
      const state = Net.noteRoomLinkFail();
      if (state && state.formal) {
        ui.localDisconnectNotice = true;
        const codeHint = ui.roomCode ? `（房號 ${ui.roomCode}）` : "";
        showNetBanner(`網絡暫時斷線，已由電腦暫代你的位置；網絡恢復會自動重連，或可重新輸入房號${codeHint}繼續牌局。`);
      } else if (!state || !state.retrying) {
        showNetBanner("線唔穩，再試緊接通…");
        Net.noteRoomLinkFail();
      }
      return;
    }
    if (!fromPoll) {
      Net.noteRoomLinkOk();
      if (ui.localDisconnectNotice) showNetBanner("");
      ui.localDisconnectNotice = false;
    } else {
      Net.noteRoomLinkOk();
      if (ui.localDisconnectNotice) {
        ui.localDisconnectNotice = false;
        showNetBanner("");
      }
    }
    const previousView = ui.netView;
    const previous = previousView ? previousView.eventSeq : 0;
    const transition = describeOnlineViewTransition(previousView, result.view);
    const poll = fromPoll ? describeViewPoll(previousView, result.view) : null;
    if (poll && poll.skippedUnchanged) {
      const prevTakeoverSig = JSON.stringify((previousView && previousView.players || []).map((p) => [p.aiTakeover, p.connected]));
      const nextTakeoverSig = JSON.stringify((result.view && result.view.players || []).map((p) => [p.aiTakeover, p.connected]));
      applyRoom(result.view, ui.isHost);
      syncDisconnectNotice(ui.netView);
      syncRecentChats(ui.netView);
      if (prevTakeoverSig !== nextTakeoverSig && ui.netView) {
        if ($("screen-game").classList.contains("active")) renderBoard(ui.netView);
        else if ($("screen-waiting").classList.contains("active")) renderWaiting();
      }
      return;
    }
    applyRoom(result.view, ui.isHost);
    syncRecentChats(ui.netView);
    if (transition.closeSettlement || transition.enterNextHand) {
      closeModal("modal-score");
      resetDrawBannerState();
    }
    if (result.view.status === "playing" || result.view.phase === "settlement" || result.view.phase === "discard" || result.view.phase === "claim" || result.view.phase === "rob" || result.view.phase === "dice") {
      show("screen-game");
      const rawEvents = result.view.recentEvents || [];
      const events = transition.eventSeqReset || transition.enterNextHand
        ? rawEvents
        : rawEvents.filter((event) => event.seq > previous);
      const present = () => {
        const revealing = beginOnlineViewPresentation(previousView, events, transition);
        if (!revealing) showOnlineSettlementSafely(ui.netView);
        syncDisconnectNotice(ui.netView);
      };
      if (transition.playDice || (events.some((event) => event.type === "dice") && (previous === 0 || transition.enterNextHand))) {
        renderBoard(ui.netView);
        animateDice(ui.netView.dice, present);
      } else {
        present();
      }
    } else {
      closeModal("modal-score");
      show("screen-waiting");
      renderWaiting();
    }
  } finally {
    ui.refreshingOnline = false;
  }
}

function playNetEvent(event) {
  if (!event) return;
  if (event.type === "discard") SoundManager.playTileHit();
  if (event.type === "pong") speak(event.seat, "pong");
  if (event.type === "chi") speak(event.seat, "chi");
  if (event.type === "kong" || event.type === "concealed_kong" || event.type === "added_kong") speak(event.seat, "kong");
  if (event.type === "win") {
    speak(event.seat, "win");
    SoundManager.playVictory();
  }
  if (event.type === "self_draw") {
    speak(event.seat, "self");
    SoundManager.playVictory();
  }
  if (event.type === "ai_takeover" && event.name) {
    showNetBanner(`「${event.name}」暫時斷線，已由電腦暫代；重新輸入房號即可返嚟繼續牌局。`, 5000);
  }
  if (event.type === "player_rejoined" && event.name) {
    showNetBanner(`「${event.name}」已經返嚟，繼續自己的牌局！`, 4000);
  }
  maybePlayPaomaziFx(event);
}

function isBenignClaimRaceError(message) {
  const text = String(message || "");
  return /version|你已經應過|而家冇牌可以食|冇呢個回應/i.test(text);
}

async function onlineAction(fn, options = {}) {
  if (ui.busy) return;
  ui.busy = true;
  let needRefreshAfter = false;
  try {
    const result = await fn();
    if (!result.ok) {
      if (isRoomTerminatedError(result.message)) {
        handleOnlineRoomTerminated("所有玩家已離開，牌局已終止。");
        return;
      }
      if (isBenignClaimRaceError(result.message) || options.allowBenignClaimRace) {
        needRefreshAfter = true;
      } else {
        showNetBanner(result.message || "呢吓唔得喎，再試過啦。", 3500);
      }
      return;
    }
    if (!result.view) return;
    const previousView = ui.netView;
    const transition = describeOnlineViewTransition(previousView, result.view);
    applyRoom(result.view, ui.isHost);
    if (transition.closeSettlement || transition.enterNextHand) {
      closeModal("modal-score");
      resetDrawBannerState();
    }
    const revealing = beginOnlineViewPresentation(previousView, result.events || [], transition);
    if (!revealing) showOnlineSettlementSafely(ui.netView);
    syncDisconnectNotice(ui.netView);
    syncRecentChats(ui.netView);
  } catch (err) {
    needRefreshAfter = true;
  } finally {
    ui.busy = false;
    if ((needRefreshAfter || ui.pendingOnlineRefresh) && !ui.aiRevealActive) {
      ui.pendingOnlineRefresh = false;
      refreshOnline();
    }
  }
}

function setBadge(mode, text) {
  $("db-status-text").textContent = text;
  $("db-dot").classList.toggle("on", mode === "on");
}

function uploadAvatar(file) {
  const reader = new FileReader();
  reader.onload = () => {
    const image = new Image();
    image.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = 100;
      canvas.height = 100;
      const size = Math.min(image.width, image.height);
      const sx = (image.width - size) / 2;
      const sy = (image.height - size) / 2;
      canvas.getContext("2d").drawImage(image, sx, sy, size, size, 0, 0, 100, 100);
      ui.profile.avatar = canvas.toDataURL("image/jpeg", 0.7);
      saveProfile();
      renderAvatarGrid();
    };
    image.src = reader.result;
  };
  reader.readAsDataURL(file);
}

function bind() {
  $("btn-random-name").addEventListener("click", () => {
    $("player-name").value = randomNickname();
    saveProfile();
  });
  $("player-name").addEventListener("change", saveProfile);
  $("btn-upload").addEventListener("click", () => $("avatar-file").click());
  $("avatar-file").addEventListener("change", (event) => {
    const file = event.target.files && event.target.files[0];
    if (file) uploadAvatar(file);
  });
  $("btn-sound-toggle").addEventListener("click", () => {
    SoundManager.setEnabled(!SoundManager.enabled);
    localStorage.setItem("mj_sound", SoundManager.enabled ? "1" : "0");
    $("btn-sound-toggle").textContent = SoundManager.enabled ? "音效開" : "音效關";
    if (SoundManager.enabled) SoundManager.playTileHit();
  });
  $("btn-settings").addEventListener("click", () => openModal("modal-settings"));
  $("btn-close-settings").addEventListener("click", () => closeModal("modal-settings"));
  $("tab-api").addEventListener("click", () => {
    $("pane-api").classList.remove("hidden");
    $("pane-help").classList.add("hidden");
    $("tab-api").classList.add("active");
    $("tab-help").classList.remove("active");
  });
  $("tab-help").addEventListener("click", () => {
    $("pane-help").classList.remove("hidden");
    $("pane-api").classList.add("hidden");
    $("tab-help").classList.add("active");
    $("tab-api").classList.remove("active");
  });
  $("btn-save-sb").addEventListener("click", async () => {
    const url = $("sb-url").value.trim();
    const key = $("sb-key").value.trim();
    const result = url || key ? await Net.saveAndConnect(url, key) : await Net.clearConfig();
    if (!result.ok) {
      window.alert(result.message);
      if (!Net.connected()) setBadge("off", "單機開枱");
      return;
    }
    setBadge("on", "已接通");
    closeModal("modal-settings");
  });
  $("btn-clear-sb").addEventListener("click", async () => {
    $("sb-url").value = "";
    $("sb-key").value = "";
    const result = await Net.clearConfig();
    setBadge(result.ok ? "on" : "off", result.ok ? "已接通" : "單機開枱");
  });
  $("btn-create").addEventListener("click", async () => {
    const result = await Net.autoConnect();
    if (!result.ok || !Net.connected()) {
      setBadge("off", "單機開枱");
      window.alert("而家連唔到課堂房間，先開單機房。其他機入唔到呢間，你可以對電腦打。");
      createOffline();
      return;
    }
    setBadge("on", "已接通");
    createOnline();
  });
  $("btn-join").addEventListener("click", joinOnline);
  $("btn-quick").addEventListener("click", quickPlay);
  $("btn-quit").addEventListener("click", () => $("btn-leave").click());
  $("btn-leave").addEventListener("click", () => leaveOnlineRoomToLobby());
  const disconnectLeave = $("btn-disconnect-leave");
  if (disconnectLeave) disconnectLeave.addEventListener("click", () => leaveOnlineRoomToLobby());

  // 對話輸入與快捷語句
  const chatToggle = $("btn-chat-toggle");
  if (chatToggle) {
    chatToggle.addEventListener("click", () => {
      const box = $("chat-composer");
      if (box && box.hidden) openChatComposer();
      else closeChatComposer();
    });
  }
  const chatClose = $("btn-chat-close");
  if (chatClose) chatClose.addEventListener("click", closeChatComposer);
  const chatForm = $("chat-form");
  if (chatForm) {
    chatForm.addEventListener("submit", (event) => {
      event.preventDefault();
      const input = $("chat-input");
      if (input) sendChatMessage(input.value);
    });
  }
  const chatQuick = $("chat-quick-row");
  if (chatQuick) {
    chatQuick.querySelectorAll(".chat-chip").forEach((chip) => {
      chip.addEventListener("click", () => {
        if (chip.dataset.msg) sendChatMessage(chip.dataset.msg);
      });
    });
  }
  const chatInput = $("chat-input");
  if (chatInput) {
    chatInput.addEventListener("keydown", (event) => {
      if (event.key === "Escape") closeChatComposer();
    });
  }

  // 觀戰模式下，點選牌桌任何一位對手名牌都可即時切換觀看其手牌
  [1, 2, 3].forEach((visual) => {
    const card = $(`card-p${visual}`);
    if (!card) return;
    card.addEventListener("click", () => {
      if (!ui.isSpectator) return;
      const seat = Number(card.dataset.seat);
      if (Number.isInteger(seat) && seat >= 0 && seat <= 3) {
        selectWatchSeat(seat);
      }
    });
  });

  $("btn-ready").addEventListener("click", async () => {
    if (ui.mode === "online") {
      await onlineAction(() => Net.toggleReady(ui.roomId));
      renderWaiting();
      return;
    }
    ui.players[ui.mySeat].ready = !ui.players[ui.mySeat].ready;
    renderWaiting();
  });
  $("btn-start").addEventListener("click", async () => {
    if (ui.mode === "online") {
      await onlineAction(() => Net.startRound(ui.roomId));
      if (ui.netView && ui.netView.dice) {
        show("screen-game");
        animateDice(ui.netView.dice, () => renderBoard(ui.netView));
      }
      return;
    }
    startOfflineFromWaiting();
  });
  $("btn-copy-code").addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(ui.roomCode); } catch (err) { /* ignore */ }
  });
  $("btn-next").addEventListener("click", async () => {
    if (ui.isSpectator) return;
    if (ui.mode === "online") {
      await onlineAction(() => Net.startRound(ui.roomId));
      closeModal("modal-score");
      return;
    }
    launchLocal(true);
  });
}

function updatePreloader(percent) {
  const text = $("preloader-text");
  const bar = $("preloader-bar");
  if (text) text.textContent = `等等，執凳出牌先… ${percent}%`;
  if (bar) bar.style.width = `${percent}%`;
}

function hidePreloader() {
  const pre = $("preloader");
  if (!pre) return;
  pre.classList.add("done");
  const remove = () => pre.remove();
  pre.addEventListener("transitionend", remove, { once: true });
  setTimeout(remove, 800);
}

async function boot() {
  try {
    await preloadAllAssets((_loaded, _total, percent) => updatePreloader(percent));
  } catch (err) {
    const text = $("preloader-text");
    if (text) text.textContent = "有啲圖未載入到，不過都開到枱。";
  }
  hidePreloader();
  hookTitleLogo();
  const cachedName = localStorage.getItem("mj_player_name");
  const cachedAvatar = localStorage.getItem("mj_player_avatar");
  ui.profile.avatar = normalizeStoredAvatar(cachedAvatar);
  $("player-name").value = cachedName || randomNickname();
  saveProfile();
  renderAvatarGrid();
  SoundManager.setEnabled(localStorage.getItem("mj_sound") !== "0");
  $("btn-sound-toggle").textContent = SoundManager.enabled ? "音效開" : "音效關";
  bindAiLevelButtons();
  paintAiLevelButtons();
  bindVariantButtons();
  paintVariantButtons();
  window.__mjTest = {
    sound: () => ({
      enabled: SoundManager.enabled,
      background: SoundManager.isBackgroundPlaying(),
      audioState: SoundManager.ctx ? SoundManager.ctx.state : "uninitialized",
      bgStep: SoundManager.bgStep,
      tileHits: SoundManager.tileHitCount,
    }),
    setSound(on) {
      SoundManager.setEnabled(!!on);
      $("btn-sound-toggle").textContent = SoundManager.enabled ? "音效開" : "音效關";
      localStorage.setItem("mj_sound", SoundManager.enabled ? "1" : "0");
    },
    reconnect: () => Net.roomReconnectState(),
    aiLevel: () => ui.aiLevel,
    setAiLevel(level) {
      ui.aiLevel = normalizeLevel(level);
      paintAiLevelButtons();
    },
    variant: () => ({ variant: ui.variant, winMode: ui.winMode, chongMode: ui.chongMode }),
    setVariant(variant, winMode, chongMode) {
      ui.variant = variant === "paomazi" ? "paomazi" : "hk";
      if (winMode) ui.winMode = winMode === "selfdraw" ? "selfdraw" : "both";
      if (chongMode) ui.chongMode = normalizeChongMode(chongMode);
      paintVariantButtons();
    },
    setChongMode(mode) {
      ui.chongMode = normalizeChongMode(mode);
      paintVariantButtons();
      return ui.chongMode;
    },
    setIncludeFlowers(on) {
      ui.includeFlowers = !!on;
      const box = $("include-flowers");
      if (box) box.checked = !!on;
      return ui.includeFlowers;
    },
    setWallLeft(n) {
      if (!ui.match) return false;
      const want = Math.max(0, Number(n) || 0);
      ui.match.wall = (ui.match.wall || []).slice(0, want);
      ui.match.deadReserve = 0;
      const view = currentView();
      if (view) renderBoard(view);
      return { left: ui.match.wall.length, tilesLeft: viewFor(ui.match, ui.mySeat).tilesLeft };
    },
    chongMode: () => ui.chongMode,
    formatScore,
    fanUnit,
    calculateScore,
    scoreDeltas,
    selectedHandId: () => ui.selectedHandId,
    selectedHandCode: () => selectedHandCode(currentView()),
    selectHandByCode(code) {
      const view = currentView();
      const tile = (view && view.myHand || []).find((item) => tileCode(item) === code);
      if (!tile) return false;
      onSelectHandTile(tile);
      return true;
    },
    selectHandById(id) {
      const view = currentView();
      const tile = (view && view.myHand || []).find((item) => item.id === id);
      if (!tile) return false;
      onSelectHandTile(tile);
      return true;
    },
    confirmDiscard: () => { onConfirmDiscard(); return true; },
    setupNoClaimSelfDiscard() {
      if (!ui.match) return false;
      const state = ui.match;
      resetDemoBoard(state);
      dealCodes(state, 0, ["1w", "2w", "3w", "4w", "5w", "6w", "7w", "8w", "1t", "2t", "3t", "4t", "5t", "9s"]);
      dealCodes(state, 1, ["1s", "2s", "3s", "4s", "5s", "6s", "7s", "2t", "3t", "4t", "E", "E", "S"]);
      dealCodes(state, 2, ["1t", "2t", "5t", "6t", "7t", "8t", "2w", "3w", "5w", "7w", "S", "W", "N"]);
      dealCodes(state, 3, ["3s", "4s", "5s", "6s", "7s", "8s", "9w", "8w", "7w", "6w", "W", "N", "F"]);
      for (let seat = 0; seat < 4; seat += 1) sortHand(state.hands[seat]);
      const tile = (state.hands[0] || []).find((item) => tileCode(item) === "9s");
      if (!tile) return false;
      state.currentTurn = 0;
      state.phase = "discard";
      state.drawnTileId = tile.id;
      state.pending = null;
      clearHandSelection();
      show("screen-game");
      $("screen-game").classList.remove("is-dealing");
      ui.dealing = false;
      setDiceShown(false);
      renderBoard(viewFor(state, ui.mySeat));
      return { ok: true, code: "9s", id: tile.id };
    },
    applySelfDiscardPreview(codeOrTile) {
      const view = currentView();
      const tile = codeOrTile && typeof codeOrTile === "object" && codeOrTile.id != null
        ? codeOrTile
        : (view && view.myHand || []).find((item) => tileCode(item) === codeOrTile);
      if (!tile) return false;
      if (ui.mode === "online") {
        const preview = applyDiscardEvent(ui.displayView || ui.netView, { type: "discard", seat: ui.mySeat, tile });
        ui.netView = preview;
        ui.displayView = null;
        renderBoard(preview);
        return true;
      }
      const result = discardById(ui.match, ui.mySeat, tile.id, { defer: true });
      if (!result.ok) return false;
      if (!ui.aiDiscardVisibleUntil) ui.aiDiscardVisibleUntil = Date.now() + aiDiscardRevealMs();
      renderBoard(viewFor(ui.match, ui.mySeat));
      return true;
    },
    clearHandSelection: () => { clearHandSelection(); const view = currentView(); if (view) renderBoard(view); },
    view: () => currentView(),
    claimTiming() {
      return {
        waitMs: CLAIM_WAIT_MS,
        thinkMs: CLAIM_THINK_MS,
        deadline: ui.claimDeadline,
        remainingMs: Math.max(0, (ui.claimDeadline || 0) - Date.now()),
        secondsLeft: claimSecondsLeft(),
        thinkUsed: !!ui.claimThinkUsed,
        key: ui.claimKey,
      };
    },
    scores: () => (currentView() && currentView().scores) || (ui.match && ui.match.scores) || [],
    playersScores: () => (ui.players || []).map((player) => player.score),
    launchLocal: (nextRound) => launchLocal(!!nextRound),
    setDrawBannerMs(ms) { ui.drawBannerMs = Math.max(0, Number(ms) || 0); },
    setDrawRevealMs(ms) { ui.drawRevealMs = Math.max(0, Number(ms) || 0); },
    setAiDiscardRevealMs(ms) { ui.aiDiscardRevealMs = Math.max(0, Number(ms) || 0); },
    aiDiscardTiming() {
      const view = currentView();
      return {
        revealMs: ui.aiDiscardRevealMs,
        defaultRevealMs: AI_DISCARD_REVEAL_MS,
        visibleUntil: ui.aiDiscardVisibleUntil,
        remainingMs: Math.max(0, (ui.aiDiscardVisibleUntil || 0) - Date.now()),
        queueLength: (ui.aiRevealQueue || []).length,
        active: !!ui.aiRevealActive,
        tile: lastDiscardCode(view),
        seat: view && view.lastDiscard ? view.lastDiscard.seat : null,
        hint: ($("hint") && $("hint").textContent) || "",
      };
    },
    simulateOnlineViews(previous, next, events) {
      ui.mode = "online";
      ui.roomId = ui.roomId || "t155-demo";
      ui.mySeat = (next && next.mySeat != null) ? next.mySeat : 0;
      ui.isHost = true;
      cancelAiReveal();
      if (previous && previous.players) ui.players = previous.players;
      else if (next && next.players) ui.players = next.players;
      ui.netView = previous ? adaptView(previous) : null;
      show("screen-game");
      $("screen-game").classList.remove("is-dealing");
      ui.dealing = false;
      setDiceShown(false);
      if (ui.netView) renderBoard(ui.netView);
      const prevAdapted = ui.netView;
      applyRoom(next, true);
      beginOnlineViewPresentation(prevAdapted, events || (next && next.recentEvents) || [], {
        enterNextHand: !previous,
      });
      return window.__mjTest.aiDiscardTiming();
    },
    planAiDiscardReveals,
    drawTiming: () => ({
      revealMs: ui.drawRevealMs,
      bannerMs: ui.drawBannerMs,
      defaultRevealMs: DRAW_REVEAL_MS,
      defaultBannerMs: 1600,
      revealVisible: !!ui.drawRevealVisible,
      revealDone: !!ui.drawRevealDone,
      bannerVisible: !!ui.drawBannerVisible,
      bannerDone: !!ui.drawBannerDone,
    }),
    forceDraw() {
      if (ui.mode === "online" || !ui.match) return false;
      declareDraw(ui.match);
      const view = viewFor(ui.match, ui.mySeat);
      renderBoard(view);
      presentSettlement(ui.match.settlement);
      return true;
    },
    inventory: () => (ui.match ? tileInventory(ui.match) : null),
    inventoryViolations: () => (ui.match ? inventoryViolations(ui.match) : null),
    handsFingerprint: () => (ui.match ? ui.match.hands.map((hand) => handFingerprint(hand)) : null),
    handsCodes: () => (ui.match ? ui.match.hands.map((hand) => hand.map((tile) => tileCode(tile))) : null),
    describeOnlineTransition: describeOnlineViewTransition,
    describeViewPoll,
    laggingClientFollowNextRound,
    viewPollMs: VIEW_POLL_MS,
    viewPollRetryMs: VIEW_POLL_RETRY_MS,
    startingScore: STARTING_SCORE,
    preloadPaomaziFx,
    playPaomaziFx(kind, tiles, duration) {
      const ms = duration == null ? (Number.isFinite(ui.paomaziFxMs) ? ui.paomaziFxMs : PAOMAZI_FX_MS) : duration;
      ui.variant = "paomazi";
      return playPaomaziFx({
        kind,
        tiles,
        duration: ms,
        getTileSrc: getTileSrcByCode,
        sound: false,
      });
    },
    setPaomaziFxMs(ms) { ui.paomaziFxMs = Math.max(0, Number(ms) || 0); },
    clearPaomaziFx,
    paomaziFxState: paomaziFxState,
    maybePlayPaomaziFx,
    playNetEvent,
    presentOnlineRefresh(previous, next, options = {}) {
      ui.mode = "online";
      ui.roomId = (next && next.roomId) || (previous && previous.roomId) || ui.roomId || "t157-demo";
      ui.mySeat = (next && next.mySeat != null) ? next.mySeat : (previous && previous.mySeat != null ? previous.mySeat : 0);
      if (previous && previous.players) ui.players = previous.players;
      else if (next && next.players) ui.players = next.players;
      ui.netView = previous ? adaptView(previous) : null;
      show("screen-game");
      if (previous && previous.phase === "settlement" && previous.settlement) {
        presentSettlement(previous.settlement);
      }
      const failed = options.failed === true || !next;
      const poll = describeViewPoll(previous, failed ? null : next, { failed });
      if (failed || !poll.apply) {
        return {
          poll,
          settlementOpen: !!($("modal-score") && $("modal-score").classList.contains("active")),
          phase: ui.netView && ui.netView.phase,
        };
      }
      const transition = describeOnlineViewTransition(previous, next);
      applyRoom(next, true);
      if (transition.closeSettlement || transition.enterNextHand) {
        closeModal("modal-score");
        resetDrawBannerState();
      }
      if (next.status === "playing" || next.phase === "settlement" || next.phase === "discard" || next.phase === "claim" || next.phase === "rob" || next.phase === "dice") {
        show("screen-game");
        if (!options.skipDice && transition.playDice) {
          renderBoard(ui.netView);
        } else if (ui.netView) {
          renderBoard(ui.netView);
        }
        if (ui.netView && ui.netView.phase === "settlement") showOnlineSettlementSafely(ui.netView);
      } else {
        closeModal("modal-score");
        show("screen-waiting");
        renderWaiting();
      }
      return {
        poll,
        transition,
        settlementOpen: !!($("modal-score") && $("modal-score").classList.contains("active")),
        phase: ui.netView && ui.netView.phase,
        scores: (ui.netView && ui.netView.scores) || [],
      };
    },
    findDroppedHumans,
    shouldNotifyLeaveAfterDisconnect,
    disconnectLeaveMessage,
    humanDisconnectSec: HUMAN_DISCONNECT_SEC,
    presenceHeartbeatMs: PRESENCE_HEARTBEAT_MS,
    presentSettlement: (settlement) => presentSettlement(settlement),
    showOnlineSettlementSafely: (view) => showOnlineSettlementSafely(view),
    syncDisconnectNotice: (view) => syncDisconnectNotice(view),
    showDisconnectLeaveModal: (dropped) => showDisconnectLeaveModal(dropped, { autoLeave: false }),
    forceSelfDrawSettlement(input) {
      const settlement = input || {
        kind: "win",
        isSelfDraw: true,
        isRobKong: false,
        winnerSeat: 0,
        patternName: "平胡",
        breakdown: [{ name: "平胡", fan: 0 }],
        rawFan: 3,
        scoredFan: 3,
        capped: false,
        deltas: [30, -10, -10, -10],
        scores: [1030, 990, 990, 990],
        hand: ["5s", "6s", "7s", "2t", "3t", "4t", "8w", "8w", "8w", "5w", "5w"],
        melds: [{ type: "chi", tiles: ["1s", "2s", "3s"] }],
      };
      if (ui.netView) {
        ui.netView = { ...ui.netView, phase: "settlement", status: "settlement", settlement };
      }
      if (ui.match) {
        ui.match.phase = "settlement";
        ui.match.settlement = settlement;
      }
      if (!ui.players || !ui.players.length) {
        ui.players = [0, 1, 2, 3].map((seat) => ({ seat, name: `座位${seat + 1}`, score: STARTING_SCORE, isAi: seat !== 0 }));
      }
      ui.mySeat = 0;
      presentSettlement(settlement);
      return settlement;
    },
    leaveOnlineRoomToLobby,
    startingScores,
    setScores(scores) {
      const next = Array.from(scores || startingScores());
      if (ui.match) ui.match.scores = next.slice();
      (ui.players || []).forEach((player, index) => {
        if (next[index] != null) player.score = next[index];
      });
      const view = currentView();
      if (view) renderBoard(view);
    },
    gameHud() {
      const hud = $("game-hud");
      const brand = document.querySelector(".brand");
      const title = document.querySelector(".brand-titles h1");
      return {
        inGame: document.body.classList.contains("in-game"),
        hudDisplay: hud ? getComputedStyle(hud).display : "missing",
        brandDisplay: brand ? getComputedStyle(brand).display : "missing",
        title: title ? title.textContent : "",
        round: ($("round-label") && $("round-label").textContent) || "",
        dealer: ($("dealer-label") && $("dealer-label").textContent) || "",
        turn: ($("turn-label") && $("turn-label").textContent) || "",
        tiles: ($("tiles-label") && $("tiles-label").textContent) || "",
        inTopbar: !!(hud && hud.closest("header.topbar")),
        labelsInTableCenter: !!(document.querySelector(".table-center #round-label, .table-center #dealer-label, .table-center #tiles-label, .table-center #turn-label")),
      };
    },
    hideDice() { setDiceShown(false); },
    discardPromptVisible() {
      const el = $("discard-prompt");
      return !!(el && !el.hidden);
    },
    plantKongPayout() {

      if (!ui.match) return false;
      ui.match.scores = [1060, 980, 980, 980];
      (ui.players || []).forEach((player, index) => {
        player.score = ui.match.scores[index];
      });
      ui.match.log = (ui.match.log || []).concat([{
        type: "kong_payout",
        kind: "concealed",
        seat: 0,
        deltas: [60, -20, -20, -20],
        note: "暗槓：三家各畀 20 分",
      }]);
      return true;
    },
    discardIfMine() {
      const view = currentView();
      if (!view || !ui.match || view.currentTurn !== ui.mySeat || !view.selfActions || !view.selfActions.canDiscard) return false;
      const tile = (view.myHand || []).slice().pop();
      if (!tile) return false;
      clearHandSelection();
      const result = discardById(ui.match, ui.mySeat, tile.id, { defer: true });
      if (result.ok) {
        const next = viewFor(ui.match, ui.mySeat);
        renderBoard(next);
      }
      return !!result.ok;
    },
    plantDemo(input = {}) {
      if (!ui.match && ui.mode !== "online") return false;
      show("screen-game");
      $("screen-game").classList.remove("is-dealing");
      ui.dealing = false;
      setDiceShown(false);
      if (input.chongMode) {
        ui.chongMode = normalizeChongMode(input.chongMode);
        if (ui.match) ui.match.rules = normalizeRules({ ...ui.match.rules, chongMode: ui.chongMode, variant: "hk" });
      }
      if (ui.match) {
        if (input.phase) ui.match.phase = input.phase;
        if (input.currentTurn != null) ui.match.currentTurn = input.currentTurn;
        if (Object.prototype.hasOwnProperty.call(input, "drawnTileId")) ui.match.drawnTileId = input.drawnTileId;
        if (input.rivers) {
          ui.match.rivers = input.rivers.map((codes) => (codes || []).map((code, i) => (
            typeof code === "object" ? { ...code } : parseCode(code, 8000 + i)
          )));
        }
        if (input.melds) {
          ui.match.melds = input.melds.map((list) => (list || []).map((meld) => ({
            type: meld.type,
            concealed: !!meld.concealed,
            added: !!meld.added,
            tiles: (meld.tiles || []).map((code, i) => (typeof code === "object" ? { ...code } : parseCode(code, 9000 + i))),
          })));
        }
        if (input.lastDiscard) {
          const tile = typeof input.lastDiscard.tile === "object"
            ? { ...input.lastDiscard.tile }
            : parseCode(input.lastDiscard.tile, 1);
          ui.match.lastDiscard = { seat: input.lastDiscard.seat, tile };
          const seat = input.lastDiscard.seat;
          if (ui.match.rivers[seat] && !ui.match.rivers[seat].some((t) => t.id === tile.id)) {
            ui.match.rivers[seat] = ui.match.rivers[seat].concat([tile]);
          }
        } else if (input.lastDiscard === null) {
          ui.match.lastDiscard = null;
        }
        if (input.hand) {
          ui.match.hands[ui.mySeat] = input.hand.map((code, i) => (typeof code === "object" ? { ...code } : parseCode(code, 7000 + i)));
        }
      }
      if (input.selectedCode && ui.match) {
        const tile = (ui.match.hands[ui.mySeat] || []).find((item) => tileCode(item) === input.selectedCode);
        ui.selectedHandId = tile ? tile.id : null;
      } else if (input.clearSelection) {
        clearHandSelection();
      }
      const view = currentView();
      if (view) renderBoard(view);
      if (input.settlement) presentSettlement(input.settlement);
      return true;
    },
    showChongSettlement(input = {}) {
      const chongMode = normalizeChongMode(input.chongMode || ui.chongMode);
      const isSelfDraw = !!input.isSelfDraw;
      const isRobKong = !!input.isRobKong;
      const winnerSeat = input.winnerSeat != null ? input.winnerSeat : 0;
      const fromSeat = input.fromSeat != null ? input.fromSeat : 1;
      const scoredFan = input.scoredFan != null ? input.scoredFan : 1;
      const unit = fanUnit(scoredFan);
      const deltas = scoreDeltas(winnerSeat, unit, {
        chongMode,
        isSelfDraw,
        isRobKong,
        fromSeat: isSelfDraw ? null : fromSeat,
      });
      const scores = startingScores().map((n, i) => n + deltas[i]);
      const settlement = {
        kind: "win",
        winnerSeat,
        isSelfDraw,
        isRobKong,
        patternName: input.patternName || (isRobKong ? "搶槓" : (isSelfDraw ? "平胡" : "平胡")),
        breakdown: input.breakdown || [
          { name: isSelfDraw ? "自摸" : (isRobKong ? "搶槓" : "平糊"), fan: scoredFan },
          { name: chongModeLabel(chongMode), fan: 0, note: "二五雞辣辣上" },
        ],
        rawFan: scoredFan,
        scoredFan,
        capped: false,
        unit,
        chongMode,
        payPerPlayer: unit,
        winnerGain: deltas[winnerSeat],
        payerSeat: isSelfDraw ? null : fromSeat,
        deltas,
        scores,
        hand: input.hand || ["2s", "3s", "4s", "5w", "6w", "7w", "2t", "3t", "4t", "8w", "8w"],
        melds: input.melds || [{ type: "pong", tiles: ["Z", "Z", "Z"] }],
      };
      if (!ui.players || !ui.players.length) {
        ui.players = [0, 1, 2, 3].map((seat) => ({
          seat,
          name: seat === 0 ? "我" : `座位${seat + 1}`,
          score: 0,
          isAi: seat !== 0,
        }));
      }
      ui.chongMode = chongMode;
      presentSettlement(settlement);
      return settlement;
    },
    plantSelfDrawWin(input = {}) {
      if (!ui.match) return { ok: false, reason: "未開局" };
      if (!ui.players || ui.players.length < 4) {
        const used = [(ui.profile && ui.profile.name) || "我"];
        const usedAvatars = [ui.profile && ui.profile.avatar].filter(Boolean);
        ui.players = [meSeat(0, true), aiSeat(1, used, usedAvatars), aiSeat(2, used, usedAvatars), aiSeat(3, used, usedAvatars)];
      }
      const state = ui.match;
      const winnerSeat = input.winnerSeat != null ? input.winnerSeat : ui.mySeat;
      const dealerSeat = input.dealerSeat != null ? input.dealerSeat : 0;
      const chongMode = normalizeChongMode(input.chongMode || "full");
      resetDemoBoard(state);
      state.scores = startingScores().slice();
      (ui.players || []).forEach((player, index) => {
        player.score = state.scores[index];
      });
      ui.chongMode = chongMode;
      ui.minFan = Number.isFinite(input.minFan) ? input.minFan : 0;
      ui.includeFlowers = false;
      state.rules = normalizeRules({
        ...state.rules,
        variant: "hk",
        chongMode,
        includeFlowers: false,
        minFan: ui.minFan,
        maxFan: Number.isFinite(input.maxFan) ? input.maxFan : 13,
      });
      state.dealerSeat = dealerSeat;
      (input.melds || []).forEach((meld) => {
        const tiles = (meld.tiles || []).map((code) => takeCodeFromState(state, code)).filter(Boolean);
        state.melds[winnerSeat].push({
          type: meld.type,
          tiles,
          concealed: !!meld.concealed,
          added: !!meld.added,
        });
      });
      dealCodes(state, winnerSeat, input.hand || []);
      for (let seat = 0; seat < 4; seat += 1) {
        if (seat === winnerSeat) continue;
        fillSeatTo(state, seat, 13);
      }
      sortHand(state.hands[winnerSeat]);
      const hand = state.hands[winnerSeat];
      const drawn = hand[hand.length - 1];
      state.currentTurn = winnerSeat;
      state.phase = "discard";
      state.drawnTileId = drawn ? drawn.id : null;
      state.pending = null;
      state.kongDraw = false;
      state.drewLastLive = false;
      show("screen-game");
      $("screen-game").classList.remove("is-dealing");
      ui.dealing = false;
      setDiceShown(false);
      clearHandSelection();
      const view = viewFor(state, ui.mySeat);
      renderBoard(view);
      const actions = legalSelfActions(state, winnerSeat);
      return {
        ok: true,
        canWin: !!actions.canWin,
        winBlocked: !!actions.winBlocked,
        totalFan: actions.totalFan,
        patternName: actions.patternName,
        breakdown: actions.breakdown,
        dealerSeat,
        isDealer: winnerSeat === dealerSeat,
        winnerSeat,
      };
    },
    plantConcealedKong(seats = [0, 2], code = "5s") {
      if (!ui.match) return false;
      (seats || []).forEach((seat, idx) => {
        const tiles = [0, 1, 2, 3].map((i) => parseCode(code, 9100 + idx * 10 + i));
        ui.match.melds[seat] = (ui.match.melds[seat] || []).concat([{
          type: "kong",
          concealed: true,
          added: false,
          tiles,
        }]);
      });
      const view = currentView();
      if (view) renderBoard(view);
      return true;
    },
    chatBubbleMs: () => ui.chatBubbleMs,
    setChatBubbleMs(ms) { ui.chatBubbleMs = Math.max(0, Number(ms) || 0); },
    sendChat: (text) => sendChatMessage(text),
    showChatBubble: (msg) => showChatBubble(msg),
    selectWatchSeat: (seat) => selectWatchSeat(seat),
    spectatorState: () => ({
      isSpectator: !!ui.isSpectator,
      watchSeat: activeViewSeat(),
      spectators: ui.spectators || [],
      barHidden: !!($("spectator-bar") && $("spectator-bar").hidden),
    }),
    plantSpectatorView(view) {
      if (!view) return false;
      ui.mode = "online";
      ui.roomId = view.roomId || "spec-demo";
      ui.roomCode = view.code || "88888";
      ui.watchSeat = view.watchSeat != null ? view.watchSeat : 0;
      applyRoom({ ...view, isSpectator: true }, false);
      show("screen-game");
      $("screen-game").classList.remove("is-dealing");
      ui.dealing = false;
      setDiceShown(false);
      renderBoard(ui.netView);
      return window.__mjTest.spectatorState();
    },
    findTakeoverHumans,
    aiTakeoverMessage,
    aiTakeoverSec: AI_TAKEOVER_SEC,
  };
  const stored = Net.loadStoredConfig();
  if (stored.url) $("sb-url").value = stored.url;
  // 金鑰只放入 type=password 欄位，畫面唔會顯示明文
  if (stored.key) $("sb-key").value = stored.key;
  bind();
  setBadge("off", "接通緊");
  const result = await Net.autoConnect();
  setBadge(result.ok ? "on" : "off", result.ok ? "已接通" : "單機開枱");
  setInterval(() => {
    if (ui.mode === "online" && ui.roomId) Net.touch(ui.roomId);
  }, PRESENCE_HEARTBEAT_MS);
  // 開發用：?demoClaim=1／?demoLateClaim=1／?demoAi=pong|chi|kong|win|self 自動開單機局（大廳唔另加掣）。
  if (demoKind()) setTimeout(() => quickPlay(), 350);
}

boot();

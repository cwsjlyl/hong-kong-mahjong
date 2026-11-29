import {
  viewFor, createTable, beginRound, finishDice, discardById, answerClaim,
  declareSelfWin, declareConcealedKong, declareAddedKong, resolveClaims,
  openClaims, legalSelfActions, prepareNextRound, seatWind, tileCode, tileLabel,
  sortHand, parseCode,
} from "./mahjong_engine.js";
import { SoundManager } from "./sound.js";
import { decideClaim, decideSelfTurn, randomNickname } from "./ai.js";
import * as Net from "./supabase_sync.js";
import {
  AVATARS,
  TILE_BACK_SRC,
  getTileSrcByCode,
  isValidAvatarSrc,
  preloadAllAssets,
} from "./assets.js";

const $ = (id) => document.getElementById(id);
const BUBBLE = { chi: "上！", pong: "碰！", kong: "槓！", win: "食糊！", self: "自摸！" };
const WINDS = ["東", "南", "西", "北"];

const ui = {
  generation: 0,
  mode: "offline",
  mySeat: 0,
  isHost: true,
  roomId: null,
  roomCode: "",
  minFan: 2,
  maxFan: 8,
  includeFlowers: false,
  players: [],
  match: null,
  timer: 0,
  netView: null,
  profile: { name: "", avatar: AVATARS[0].uri },
  dealing: false,
  busy: false,
};

function show(id) {
  document.querySelectorAll(".screen").forEach((node) => node.classList.remove("active"));
  $(id).classList.add("active");
}
function openModal(id) { $(id).classList.add("active"); }
function closeModal(id) { $(id).classList.remove("active"); }

function setAvatar(node, avatar) {
  if (!node) return;
  node.replaceChildren();
  if (isValidAvatarSrc(avatar)) {
    const img = document.createElement("img");
    img.alt = "頭像";
    img.decoding = "async";
    img.src = avatar;
    node.appendChild(img);
  } else {
    const fallback = document.createElement("img");
    fallback.alt = "";
    fallback.decoding = "async";
    fallback.src = getTileSrcByCode("Z");
    node.appendChild(fallback);
  }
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
  ui.minFan = Number($("min-fan").value);
  ui.maxFan = Number($("max-fan").value);
  ui.includeFlowers = $("include-flowers").checked;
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
    button.title = `漫畫角色 ${idx + 1}`;
    const img = document.createElement("img");
    img.alt = `漫畫角色 ${idx + 1}`;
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
  return { seat, name: "等待真人", avatar: "", isAi: false, isEmpty: true, ready: false, score: 1000, connected: true };
}

function meSeat(seat, ready) {
  return { seat, name: ui.profile.name, avatar: ui.profile.avatar, isAi: false, isEmpty: false, ready, score: 1000, connected: true };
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
    score: 1000,
    connected: true,
  };
}

function visualOf(seat) {
  return (seat - ui.mySeat + 4) % 4;
}

function currentView() {
  if (ui.mode === "online") return ui.netView;
  if (!ui.match) return null;
  return viewFor(ui.match, ui.mySeat);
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
  node.appendChild(img);
  return node;
}

function renderDice(values) {
  const box = $("dice");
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

function renderBoard(view) {
  if (!view) return;
  $("round-label").textContent = `${view.roundWind}風圈`;
  const dealer = ui.players[view.dealerSeat];
  $("dealer-label").textContent = `莊家 ${dealer ? dealer.name : ""}`;
  $("tiles-label").textContent = `牌牆 ${view.tilesLeft} 隻`;
  $("rules-label").textContent = `起糊${view.rules.minFan}番 · 封頂${view.rules.maxFan}番`;
  renderDice(view.dice || [1, 1, 1]);

  for (let seat = 0; seat < 4; seat += 1) {
    const visual = visualOf(seat);
    const player = ui.players[seat] || emptySeat(seat);
    $(`card-p${visual}`).classList.toggle("active", view.currentTurn === seat && view.phase !== "settlement");
    $(`wind-p${visual}`).textContent = seatWind(seat, view.dealerSeat);
    $(`name-p${visual}`).textContent = player.name || "座位";
    $(`score-p${visual}`).textContent = `${view.scores[seat]} 分`;
    setAvatar($(`avatar-p${visual}`), player.avatar);

    const meldBox = $(`melds-p${visual}`);
    meldBox.replaceChildren();
    (view.melds[seat] || []).forEach((meld) => {
      const group = document.createElement("div");
      group.className = "meld";
      if (meld.concealed) {
        const count = meld.tiles.length || 4;
        for (let i = 0; i < count; i += 1) {
          // 自家暗槓中間兩隻翻開方便辨識，對家全蓋牌背
          const revealSelf = visual === 0 && meld.tiles[i] && (i === 1 || i === 2);
          group.appendChild(revealSelf ? tileFace(meld.tiles[i], true, false) : tileFace(null, true, true));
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
    riverTiles.forEach((tile, idx) => {
      const node = tileFace(tile, true, false);
      if (view.lastDiscard && view.lastDiscard.seat === seat && idx === riverTiles.length - 1) {
        node.classList.add("last-discard");
      }

      river.appendChild(node);
    });
    if (visual !== 0) {
      const backs = $(`hand-p${visual}`);
      backs.replaceChildren();
      const count = view.handCounts[seat] || 0;
      for (let i = 0; i < count; i += 1) backs.appendChild(tileFace(null, true, true));
    }
  }
  const hand = view.myHand.map((tile) => ({ ...tile }));
  const drawn = view.drawnTileId == null ? null : hand.find((tile) => tile.id === view.drawnTileId);
  const rest = hand.filter((tile) => !drawn || tile.id !== drawn.id);
  sortHand(rest);
  const handBox = $("hand-p0");
  const drawnBox = $("drawn-p0");
  handBox.replaceChildren();
  drawnBox.replaceChildren();
  const canDiscard = !ui.dealing && view.selfActions && view.selfActions.canDiscard && view.currentTurn === ui.mySeat;
  rest.forEach((tile) => handBox.appendChild(handTile(tile, canDiscard)));
  if (drawn) drawnBox.appendChild(handTile(drawn, canDiscard));
  renderActions(view);
  const hint = $("hint");
  if (view.phase === "settlement") hint.textContent = view.settlement && view.settlement.kind === "draw" ? "流局" : "結算";
  else if (view.claim) hint.textContent = view.claim.actions.includes("win-low") && !view.claim.actions.includes("win") ? "未夠番" : "可以食牌";
  else if (view.currentTurn === ui.mySeat && view.phase === "discard") hint.textContent = view.selfActions.winBlocked ? `未夠番（${view.selfActions.totalFan}番）` : "請出牌";
  else hint.textContent = "等待其他雀友";
}

function handTile(tile, clickable) {
  const node = tileFace(tile, false, false);
  if (clickable) {
    node.classList.add("playable");
    node.addEventListener("click", () => onDiscard(tile));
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
  if (ui.dealing || !view) return;
  if (view.claim) {
    const claim = view.claim;
    if (claim.actions.includes("win")) panel.appendChild(button(claim.kind === "rob" ? "搶槓" : "食糊", "act-win", () => onClaim({ action: "win" })));
    if (claim.actions.includes("win-low") && !claim.actions.includes("win")) panel.appendChild(button("未夠番", "act-block", () => {}, true));
    if (claim.actions.includes("kong")) panel.appendChild(button("槓", "act-kong", () => onClaim({ action: "kong" })));
    if (claim.actions.includes("pong")) panel.appendChild(button("碰", "act-pong", () => onClaim({ action: "pong" })));
    claim.chiCombos.forEach((combo) => {
      panel.appendChild(button(`上 ${combo.label}`, "act-chi", () => onClaim({ action: "chi", combo })));
    });
    panel.appendChild(button("過", "act-pass", () => onClaim({ action: "pass" })));
    return;
  }
  const self = view.selfActions;
  if (!self || view.currentTurn !== ui.mySeat || view.phase !== "discard") return;
  if (self.canWin) panel.appendChild(button("自摸", "act-win", onSelfWin));
  if (self.winBlocked) panel.appendChild(button("未夠番", "act-block", () => {}, true));
  self.concealedKongs.forEach((option) => {
    panel.appendChild(button("暗槓", "act-kong", () => onConcealed(option.code)));
  });
  self.addedKongs.forEach((option) => {
    panel.appendChild(button("加槓", "act-kong", () => onAdded(option.code)));
  });
}

function speak(seat, action) {
  const visual = visualOf(seat);
  const node = $(`speech-p${visual}`);
  node.textContent = BUBBLE[action] || "";
  node.classList.remove("show");
  void node.offsetWidth;
  node.classList.add("show");
  SoundManager.speak(action, seat);
}

function animateDice(values, done) {
  ui.dealing = true;
  $("screen-game").classList.add("is-dealing");
  const duration = SoundManager.playDiceRoll() * 1000;
  const started = performance.now();
  const tick = (now) => {
    if (now - started >= duration) {
      renderDice(values);
      ui.dealing = false;
      $("screen-game").classList.remove("is-dealing");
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

function launchLocal(nextRound) {
  ui.mode = "offline";
  ui.roomId = null;
  ui.generation += 1;
  clearTimeout(ui.timer);
  closeModal("modal-score");
  $("net-banner").classList.remove("show");
  $("net-banner").textContent = "";
  if (!ui.match || !nextRound) {
    ui.match = createTable({
      minFan: ui.minFan,
      maxFan: ui.maxFan,
      includeFlowers: ui.includeFlowers,
    }, ui.players.map((player) => player.score || 1000));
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
    pump();
  });
}

function pump() {
  if (ui.mode !== "offline" || !ui.match) return;
  const match = ui.match;
  renderBoard(viewFor(match, ui.mySeat));
  if (match.phase === "settlement") {
    showSettlement(match.settlement);
    return;
  }
  if (match.phase === "discard") {
    const seat = match.currentTurn;
    if (ui.players[seat] && ui.players[seat].isAi) later(() => { playAiSelf(seat); pump(); }, 680);
    return;
  }
  if (match.phase === "claim" || match.phase === "rob") {
    const claim = openClaims(match)[0];
    if (!claim) {
      resolveClaims(match);
      if (match.phase !== "claim" && match.phase !== "rob") pump();
      return;
    }
    if (ui.players[claim.seat] && ui.players[claim.seat].isAi) {
      later(() => {
        const decision = decideClaim({
          claim: { ...claim, tile: match.pending.tile },
          hand: match.hands[claim.seat],
          seatWind: seatWind(claim.seat, match.dealerSeat),
          roundWind: match.roundWind,
        });
        if (decision.action !== "pass") speak(claim.seat, decision.action === "win" ? "win" : decision.action);
        answerClaim(match, claim.seat, decision);
        pump();
      }, 520);
    }
  }
}

function playAiSelf(seat) {
  const match = ui.match;
  const actions = legalSelfActions(match, seat);
  const decision = decideSelfTurn({
    actions,
    hand: match.hands[seat],
    seatWind: seatWind(seat, match.dealerSeat),
    roundWind: match.roundWind,
  });
  if (decision.action === "win") {
    declareSelfWin(match, seat);
    speak(seat, "self");
    SoundManager.playVictory();
    return;
  }
  if (decision.action === "concealed_kong") {
    declareConcealedKong(match, seat, decision.code);
    speak(seat, "kong");
    return;
  }
  if (decision.action === "added_kong") {
    declareAddedKong(match, seat, decision.code);
    speak(seat, "kong");
    return;
  }
  discardById(match, seat, decision.tileId);
  SoundManager.playTileHit();
}

function onDiscard(tile) {
  if (ui.busy) return;
  if (ui.mode === "online") {
    onlineAction(() => Net.discardTile(ui.roomId, tileCode(tile), ui.netView.version));
    return;
  }
  const view = currentView();
  if (!view || !view.selfActions.canDiscard) return;
  const result = discardById(ui.match, ui.mySeat, tile.id);
  if (!result.ok) return;
  SoundManager.playTileHit();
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
  pump();
}

function onConcealed(code) {
  if (ui.mode === "online") {
    onlineAction(() => Net.claimKong(ui.roomId, code, ui.netView.version));
    return;
  }
  declareConcealedKong(ui.match, ui.mySeat, code);
  speak(ui.mySeat, "kong");
  pump();
}

function onAdded(code) {
  if (ui.mode === "online") {
    onlineAction(() => Net.claimKong(ui.roomId, code, ui.netView.version));
    return;
  }
  declareAddedKong(ui.match, ui.mySeat, code);
  speak(ui.mySeat, "kong");
  pump();
}

function onClaim(response) {
  if (ui.mode === "online") {
    const version = ui.netView.version;
    if (response.action === "pass") onlineAction(() => Net.passClaim(ui.roomId, version));
    else if (response.action === "win") onlineAction(() => Net.winHand(ui.roomId, version));
    else if (response.action === "pong") onlineAction(() => Net.claimPong(ui.roomId, version));
    else if (response.action === "kong") onlineAction(() => Net.claimKong(ui.roomId, "", version));
    else if (response.action === "chi") {
      const codes = response.combo.tiles.map(tileCode);
      onlineAction(() => Net.claimChi(ui.roomId, codes[0], codes[1], version));
    }
    return;
  }
  if (response.action !== "pass") {
    const kind = response.action === "win" ? (ui.match.pending && ui.match.pending.kind === "rob" ? "win" : "win") : response.action;
    speak(ui.mySeat, kind);
    if (response.action === "win") SoundManager.playVictory();
  }
  answerClaim(ui.match, ui.mySeat, response);
  pump();
}

function showSettlement(settlement) {
  if (!settlement) return;
  const draw = settlement.kind === "draw";
  $("score-title").textContent = draw ? "流局" : (settlement.isSelfDraw ? "自摸" : "食糊");
  const seat = draw ? ui.mySeat : settlement.winnerSeat;
  const player = ui.players[seat] || meSeat(seat, true);
  $("score-name").textContent = draw ? "冇人食糊" : player.name;
  $("score-pattern").textContent = settlement.patternName || "";
  setAvatar($("score-avatar"), draw ? "" : player.avatar);
  const hand = $("score-hand");
  hand.replaceChildren();
  if (!draw) {
    (settlement.melds || []).forEach((meld) => {
      meld.tiles.forEach((code) => hand.appendChild(tileFace(parseCode(code), true, false)));
    });
    (settlement.hand || []).forEach((code) => hand.appendChild(tileFace(parseCode(code), true, false)));
  }
  const fans = $("score-fans");
  fans.replaceChildren();
  (settlement.breakdown || []).forEach((item) => {
    const row = document.createElement("div");
    row.className = "fan-row";
    const name = document.createElement("span");
    name.textContent = item.name;
    const fan = document.createElement("strong");
    fan.textContent = `${item.fan}番`;
    row.append(name, fan);
    fans.appendChild(row);
  });
  let total = draw ? "—" : `${settlement.rawFan}番`;
  if (!draw && settlement.capped) total += `（封頂按 ${settlement.scoredFan}番計）`;
  $("score-total").textContent = total;
  const pays = $("score-pays");
  pays.replaceChildren();
  ui.players.forEach((playerItem, index) => {
    const row = document.createElement("div");
    row.className = "pay-row";
    const who = document.createElement("span");
    who.textContent = playerItem.name;
    const delta = settlement.deltas[index] || 0;
    const amount = document.createElement("span");
    amount.className = delta >= 0 ? "up" : "down";
    amount.textContent = `${delta >= 0 ? "+" : ""}${delta}`;
    row.append(who, amount);
    pays.appendChild(row);
    playerItem.score = settlement.scores[index];
  });
  $("btn-next").textContent = ui.mode === "online" && !ui.isHost ? "等待房主開下一局" : "下一局";
  $("btn-next").disabled = ui.mode === "online" && !ui.isHost;
  openModal("modal-score");
}

function renderWaiting() {
  $("wait-code").textContent = ui.roomCode || "單機";
  $("wait-rules").textContent = `起糊 ${ui.minFan} 番 · 封頂 ${ui.maxFan} 番 · 花牌${ui.includeFlowers ? "開" : "關"} · 全統`;
  $("btn-start").classList.toggle("hidden", !ui.isHost);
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
    window.alert("仲有人未準備。");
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
    name: ui.profile.name,
    avatar: ui.profile.avatar,
  });
  if (!result.ok) {
    window.alert(result.message || "開房失敗，改為單機房。");
    createOffline();
    return;
  }
  applyRoom(result.view, true);
  show("screen-waiting");
  renderWaiting();
  Net.subscribe(ui.roomId, () => refreshOnline());
}

async function joinOnline() {
  const code = $("room-code").value.trim();
  if (!/^\d{4,6}$/.test(code)) {
    window.alert("房號要 4 至 6 位數字。");
    return;
  }
  const ready = await Net.autoConnect();
  if (!ready.ok || !Net.connected()) {
    setBadge("off", "單機模式");
    window.alert("未連上課堂伺服器，而家入唔到別人嘅房。可以先玩單機對三個電腦。");
    return;
  }
  setBadge("on", "已連線");
  saveProfile();
  const result = await Net.joinRoom({ code, name: ui.profile.name, avatar: ui.profile.avatar });
  if (!result.ok) {
    window.alert(result.message || "入房失敗");
    return;
  }
  applyRoom(result.view, false);
  show("screen-waiting");
  renderWaiting();
  Net.subscribe(ui.roomId, () => refreshOnline());
}

function applyRoom(view, hostHint) {
  ui.mode = "online";
  ui.roomId = view.roomId;
  ui.roomCode = view.code;
  ui.mySeat = view.mySeat;
  ui.isHost = view.amHost != null ? view.amHost : hostHint;
  ui.minFan = view.rules.minFan;
  ui.maxFan = view.rules.maxFan;
  ui.includeFlowers = view.rules.includeFlowers;
  ui.players = view.players;
  ui.netView = adaptView(view);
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
  return {
    ...view,
    myHand: hand,
    drawnTileId,
    melds: (view.melds || [[], [], [], []]).map((list) => list.map((meld) => ({
      ...meld,
      tiles: revive(meld.tiles),
    }))),
    rivers: (view.rivers || [[], [], [], []]).map(revive),
    flowers: (view.flowers || [[], [], [], []]).map(revive),
    lastDiscard: view.lastDiscard ? { seat: view.lastDiscard.seat, tile: parseCode(view.lastDiscard.tile, 1) } : null,
    claim: view.claim ? {
      ...view.claim,
      chiCombos: (view.claim.chiCombos || []).map((combo) => ({
        label: combo.label,
        tiles: revive(combo.tiles),
      })),
    } : null,
  };
}

async function refreshOnline() {
  if (ui.mode !== "online" || !ui.roomId || ui.busy) return;
  const roomId = ui.roomId;
  const result = await Net.getGameView(roomId);
  if (ui.mode !== "online" || ui.roomId !== roomId) return;
  if (!result.ok) {
    $("net-banner").textContent = "連線中斷，正在重試…";
    $("net-banner").classList.add("show");
    return;
  }
  $("net-banner").classList.remove("show");
  const previous = ui.netView ? ui.netView.eventSeq : 0;
  applyRoom(result.view, ui.isHost);
  if (result.view.status === "playing" || result.view.phase === "settlement" || result.view.phase === "discard" || result.view.phase === "claim" || result.view.phase === "rob" || result.view.phase === "dice") {
    show("screen-game");
    const events = (result.view.recentEvents || []).filter((event) => event.seq > previous);
    if (events.some((event) => event.type === "dice") && previous === 0) {
      renderBoard(ui.netView);
      animateDice(ui.netView.dice, () => renderBoard(ui.netView));
    } else {
      renderBoard(ui.netView);
    }
    events.forEach((event, index) => {
      setTimeout(() => playNetEvent(event), index * 280);
    });
    if (ui.netView.settlement && ui.netView.phase === "settlement") showSettlement(ui.netView.settlement);
  } else {
    show("screen-waiting");
    renderWaiting();
  }
}

function playNetEvent(event) {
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
}

async function onlineAction(fn) {
  ui.busy = true;
  try {
    const result = await fn();
    if (!result.ok) {
      if (String(result.message || "").includes("version")) await refreshOnline();
      else window.alert(result.message || "動作失敗");
      return;
    }
    applyRoom(result.view, ui.isHost);
    renderBoard(ui.netView);
    (result.events || []).forEach((event) => playNetEvent(event));
    if (ui.netView.phase === "settlement") showSettlement(ui.netView.settlement);
  } finally {
    ui.busy = false;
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
      if (!Net.connected()) setBadge("off", "單機模式");
      return;
    }
    setBadge("on", "已連線");
    closeModal("modal-settings");
  });
  $("btn-clear-sb").addEventListener("click", async () => {
    $("sb-url").value = "";
    $("sb-key").value = "";
    const result = await Net.clearConfig();
    setBadge(result.ok ? "on" : "off", result.ok ? "已連線" : "單機模式");
  });
  $("btn-create").addEventListener("click", async () => {
    const result = await Net.autoConnect();
    if (!result.ok || !Net.connected()) {
      setBadge("off", "單機模式");
      window.alert("未連上課堂伺服器，而家開單機房。其他裝置入唔到呢間房。");
      createOffline();
      return;
    }
    setBadge("on", "已連線");
    createOnline();
  });
  $("btn-join").addEventListener("click", joinOnline);
  $("btn-quick").addEventListener("click", quickPlay);
  $("btn-quit").addEventListener("click", () => $("btn-leave").click());
  $("btn-leave").addEventListener("click", async () => {
    ui.generation += 1;
    clearTimeout(ui.timer);
    if (ui.mode === "online" && ui.roomId) {
      const roomId = ui.roomId;
      ui.mode = "offline";
      ui.roomId = null;
      $("net-banner").classList.remove("show");
      $("net-banner").textContent = "";
      await Net.unsubscribe();
      await Net.leaveRoom(roomId);
    }
    ui.match = null;
    show("screen-lobby");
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
  if (text) text.textContent = `正在準備雕花麻雀同華麗牌枱… ${percent}%`;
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
    if (text) text.textContent = "部分圖片未能載入，仍可繼續。";
  }
  hidePreloader();
  const cachedName = localStorage.getItem("mj_player_name");
  const cachedAvatar = localStorage.getItem("mj_player_avatar");
  ui.profile.avatar = normalizeStoredAvatar(cachedAvatar);
  $("player-name").value = cachedName || randomNickname();
  saveProfile();
  renderAvatarGrid();
  SoundManager.setEnabled(localStorage.getItem("mj_sound") !== "0");
  $("btn-sound-toggle").textContent = SoundManager.enabled ? "音效開" : "音效關";
  const stored = Net.loadStoredConfig();
  if (stored.url) $("sb-url").value = stored.url;
  // 金鑰只放入 type=password 欄位，畫面唔會顯示明文
  if (stored.key) $("sb-key").value = stored.key;
  bind();
  setBadge("off", "連線中");
  const result = await Net.autoConnect();
  setBadge(result.ok ? "on" : "off", result.ok ? "已連線" : "單機模式");
  setInterval(() => {
    if (ui.mode === "online" && ui.roomId) Net.touch(ui.roomId);
  }, 20000);
}

boot();

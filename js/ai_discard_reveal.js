/**
 * 電腦出牌後嘅黃框提示同固定等候。
 * 連線局後端可能一次過快轉多手，客戶端用呢度把每隻電腦出牌逐隻播返出嚟。
 * 單機／跑馬仔共用同一套規則，唔另做第二種提示。
 */

import { tileCode } from "./mahjong_engine.js";

/** 電腦出牌後黃框固定等候；測試可用 hook 縮短，唔好改短呢個預設。 */
export const AI_DISCARD_REVEAL_MS = 2000;

export function isAiSeat(players, seat) {
  const player = Array.isArray(players) ? players[seat] : null;
  return !!(player && (player.isAi || player.aiTakeover) && !player.isEmpty);
}

export function tileCodeOf(tile) {
  if (tile == null || tile === "") return null;
  if (typeof tile === "string") return tile;
  try {
    return tileCode(tile);
  } catch (err) {
    return null;
  }
}

export function lastDiscardCode(view) {
  return view && view.lastDiscard ? tileCodeOf(view.lastDiscard.tile) : null;
}

export function lastDiscardIsAi(view, players) {
  if (!view || !view.lastDiscard || view.lastDiscard.seat == null) return false;
  return isAiSeat(players, view.lastDiscard.seat);
}

export function listAiDiscardEvents(events, players) {
  return (events || []).filter((event) => (
    event && event.type === "discard" && isAiSeat(players, event.seat)
  ));
}

function copyRivers(rivers) {
  const source = Array.isArray(rivers) && rivers.length ? rivers : [[], [], [], []];
  const next = [[], [], [], []];
  for (let seat = 0; seat < 4; seat += 1) {
    next[seat] = Array.isArray(source[seat]) ? source[seat].slice() : [];
  }
  return next;
}

export function cloneDisplayView(view) {
  if (!view) {
    return {
      rivers: [[], [], [], []],
      lastDiscard: null,
      claim: null,
      selfActions: { canDiscard: false, canWin: false, concealedKongs: [], addedKongs: [] },
      phase: "claim",
      scores: [0, 0, 0, 0],
      handCounts: [13, 13, 13, 13],
      myHand: [],
      melds: [[], [], [], []],
      flowers: [[], [], [], []],
      dice: [1, 1, 1],
      tilesLeft: 0,
      dealerSeat: 0,
      roundWind: "東",
      currentTurn: 0,
    };
  }
  return {
    ...view,
    rivers: copyRivers(view.rivers),
    lastDiscard: view.lastDiscard ? { ...view.lastDiscard } : null,
    claim: view.claim || null,
    selfActions: { ...(view.selfActions || {}), canDiscard: false },
    myHand: Array.isArray(view.myHand) ? view.myHand.slice() : [],
    scores: Array.isArray(view.scores) ? view.scores.slice() : view.scores,
    handCounts: Array.isArray(view.handCounts) ? view.handCounts.slice() : view.handCounts,
  };
}

export function applyDiscardEvent(view, event) {
  const display = cloneDisplayView(view);
  if (!event) return display;
  const seat = Number(event.seat);
  const tile = event.tile;
  if (!Number.isInteger(seat) || seat < 0 || seat > 3) return display;
  const river = display.rivers[seat] || [];
  const last = river[river.length - 1];
  if (tileCodeOf(last) !== tileCodeOf(tile)) {
    display.rivers[seat] = river.concat([tile]);
  }
  display.lastDiscard = { seat, tile };
  if (display.phase !== "settlement") display.phase = "claim";
  display.currentTurn = seat;
  display.claim = null;
  display.selfActions = { ...(display.selfActions || {}), canDiscard: false };
  display.drawnTileId = null;
  if (Array.isArray(display.handCounts) && display.handCounts[seat] != null) {
    const counts = display.handCounts.slice();
    counts[seat] = Math.max(0, Number(counts[seat]) - 1);
    display.handCounts = counts;
  }
  // 打出當下就要對手牌移除該牌（自己出牌／連線播片中途畫面都一樣）。
  const viewer = display.mySeat;
  if (viewer === seat && Array.isArray(display.myHand) && display.myHand.length) {
    const idx = display.myHand.findIndex((item) => {
      if (item && tile && typeof tile === "object" && item.id != null && tile.id != null) {
        return item.id === tile.id;
      }
      return tileCodeOf(item) === tileCodeOf(tile);
    });
    if (idx >= 0) {
      display.myHand = display.myHand.slice(0, idx).concat(display.myHand.slice(idx + 1));
    }
  }
  return display;
}

function lastDiscardMatches(left, right) {
  if (!left || !right || !left.lastDiscard || !right.lastDiscard) return false;
  return left.lastDiscard.seat === right.lastDiscard.seat
    && tileCodeOf(left.lastDiscard.tile) === tileCodeOf(right.lastDiscard.tile);
}

function lockActions(view) {
  if (!view) return view;
  return {
    ...view,
    selfActions: { ...(view.selfActions || {}), canDiscard: false },
  };
}

/**
 * 計算連線畫面應該點樣逐隻播電腦出牌。
 * isFirstPaint：剛進房或新一局，唔好把歷史 40 件事件逐隻等 2 秒；只為當前最新嘅電腦出牌停一次。
 */
export function planAiDiscardReveals(input) {
  const previousView = input && input.previousView;
  const nextView = input && input.nextView;
  const events = (input && input.events) || [];
  const players = (input && input.players) || (nextView && nextView.players) || (previousView && previousView.players) || [];
  const revealMs = Number.isFinite(input && input.revealMs)
    ? Math.max(0, input.revealMs)
    : AI_DISCARD_REVEAL_MS;
  const isFirstPaint = !!(input && input.isFirstPaint);

  if (isFirstPaint) {
    if (lastDiscardIsAi(nextView, players)) {
      return {
        steps: [{
          view: lockActions(nextView),
          event: null,
          waitMs: revealMs,
          reason: "first-paint-hold",
          tile: lastDiscardCode(nextView),
          seat: nextView.lastDiscard.seat,
        }],
        finalView: nextView,
        delayedClaim: !!(nextView && nextView.claim),
      };
    }
    return { steps: [], finalView: nextView, delayedClaim: false };
  }

  let display = cloneDisplayView(previousView);
  const steps = [];
  events.forEach((event) => {
    if (!event || event.type !== "discard") return;
    display = applyDiscardEvent(display, event);
    if (!isAiSeat(players, event.seat)) return;
    steps.push({
      view: display,
      event,
      waitMs: revealMs,
      reason: "ai-discard",
      tile: tileCodeOf(event.tile),
      seat: event.seat,
    });
  });

  if (steps.length && nextView && lastDiscardMatches(steps[steps.length - 1].view, nextView)) {
    const last = steps[steps.length - 1];
    steps[steps.length - 1] = {
      ...last,
      view: lockActions(nextView),
    };
  }

  return {
    steps,
    finalView: nextView,
    delayedClaim: !!(nextView && nextView.claim) && steps.length > 0,
  };
}

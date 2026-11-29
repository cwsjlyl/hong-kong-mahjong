/**
 * 跑馬仔（大陸麻雀）電腦策略。只喺 variant === paomazi 時使用。
 * 香港麻雀 AI（ai.js）完全唔改行為。
 *
 * 依李主任 t131u：
 * 1. 多留 3–7 中張兩面搭；早拆邊張 12／89 同無對子嘅孤張么九／東南西北
 * 2. 兩對最好；三對或以上拆中張對子，留么九／番子對子
 * 3. 保留 344／445、四連張 3456
 * 4. 有槓必開；中後盤兩家明顯叫糊時，補槓中張前要睇河有冇打過（防搶槓）；暗槓隨時可開
 * 5. 叫糊優先多飛：45667 打 6 叫 3、8，唔好打 4 叫對倒；單吊優先熟張番子或 1、9
 * 6. 可點炮時，中後盤未聽、差兩三張就轉守：寧打熟張不打生張，第 10 巡後尤甚
 *
 * 魚腩：合法但較弱、偶爾明顯碰／食糊、少防守。
 * 正常：依 t131u。
 * 雀神：嚴遵 t131u（更穩多飛、防搶槓、中後盤轉守）。
 */
import { tileCode as engineTileCode, checkPaoMaZaiWin, isPaoMaZai } from "./mahjong_engine.js";
import {
  normalizeLevel,
  estimateShanten,
  visitOf,
  phaseOf,
  looksWaiting,
  tileCodeOf,
  visibleCount,
} from "./ai.js";

const ALL_CODES = [
  "1w", "2w", "3w", "4w", "5w", "6w", "7w", "8w", "9w",
  "1t", "2t", "3t", "4t", "5t", "6t", "7t", "8t", "9t",
  "1s", "2s", "3s", "4s", "5s", "6s", "7s", "8s", "9s",
  "E", "S", "W", "N", "Z", "F", "B",
];

function codeOf(tile) {
  return tileCodeOf(tile) || engineTileCode(tile);
}

function isHonor(code) {
  return !!code && "ESWNZFB".includes(code);
}

function isSuit(code) {
  return /^[1-9][wts]$/.test(code);
}

function isMid(code) {
  return isSuit(code) && Number(code[0]) >= 3 && Number(code[0]) <= 7;
}

function isEdgePairShape(code) {
  return isSuit(code) && (code[0] === "1" || code[0] === "9");
}

function isTerminalOrHonor(code) {
  return isHonor(code) || isEdgePairShape(code);
}

function countsOf(hand) {
  const map = new Map();
  (hand || []).forEach((tile) => {
    const code = codeOf(tile);
    map.set(code, (map.get(code) || 0) + 1);
  });
  return map;
}

function suitValues(hand, suit) {
  return (hand || [])
    .filter((tile) => isSuit(codeOf(tile)) && codeOf(tile)[1] === suit)
    .map((tile) => Number(codeOf(tile)[0]))
    .sort((a, b) => a - b);
}

function pairCodes(hand) {
  const map = countsOf(hand);
  return [...map.entries()].filter(([, n]) => n === 2 || n === 3).map(([c]) => c);
}

function hasNeighborInHand(hand, code, distance) {
  if (!isSuit(code)) return false;
  const n = Number(code[0]) + distance;
  if (n < 1 || n > 9) return false;
  const want = `${n}${code[1]}`;
  return (hand || []).some((tile) => codeOf(tile) === want);
}

function isRyanmen(hand, code) {
  // 兩面搭：例如 45，自己係 4 或 5
  if (!isSuit(code)) return false;
  const n = Number(code[0]);
  if (n >= 2 && n <= 8 && hasNeighborInHand(hand, code, 1) && n <= 7) {
    // 4+5, 3+4, 5+6, 6+7
    if (n <= 6 && hasNeighborInHand(hand, code, 1)) return true;
  }
  if (n >= 3 && n <= 8 && hasNeighborInHand(hand, code, -1) && n >= 3) {
    if (n >= 4 && hasNeighborInHand(hand, code, -1)) return true;
  }
  return (n >= 3 && n <= 6 && hasNeighborInHand(hand, code, 1))
    || (n >= 4 && n <= 7 && hasNeighborInHand(hand, code, -1));
}

function isCompleteChowMember(hand, code) {
  if (!isSuit(code)) return false;
  const n = Number(code[0]);
  const suit = code[1];
  const have = (v) => (hand || []).some((tile) => codeOf(tile) === `${v}${suit}`);
  if (n >= 3 && have(n - 2) && have(n - 1)) return true;
  if (n >= 2 && n <= 8 && have(n - 1) && have(n + 1)) return true;
  if (n <= 7 && have(n + 1) && have(n + 2)) return true;
  return false;
}

function isEdgeTaatsu(hand, code) {
  // 12 或 89，但已經成 123／789 嘅唔好當邊張拆
  if (!isSuit(code) || isCompleteChowMember(hand, code)) return false;
  const n = Number(code[0]);
  if ((n === 1 && hasNeighborInHand(hand, code, 1)) || (n === 2 && hasNeighborInHand(hand, code, -1))) return true;
  if ((n === 9 && hasNeighborInHand(hand, code, -1)) || (n === 8 && hasNeighborInHand(hand, code, 1))) return true;
  return false;
}

function isKanchan(hand, code) {
  if (!isSuit(code)) return false;
  return hasNeighborInHand(hand, code, 2) || hasNeighborInHand(hand, code, -2);
}

function hasCompound344(hand, code) {
  // 344 / 445：一對加一隻連張
  if (!isSuit(code)) return false;
  const suit = code[1];
  const vals = suitValues(hand, suit);
  const cnt = new Map();
  vals.forEach((v) => cnt.set(v, (cnt.get(v) || 0) + 1));
  const n = Number(code[0]);
  const c = (v) => cnt.get(v) || 0;
  // 344: 3×1, 4×2；445: 4×2, 5×1；同理 233、556、667 等
  if (c(n) >= 2 && (c(n - 1) >= 1 || c(n + 1) >= 1)) return true;
  if (c(n) >= 1 && (c(n - 1) >= 2 || c(n + 1) >= 2)) return true;
  return false;
}

function hasFourRun(hand, code) {
  if (!isSuit(code)) return false;
  const n = Number(code[0]);
  const suit = code[1];
  const have = (v) => (hand || []).some((tile) => codeOf(tile) === `${v}${suit}`);
  // 3456 and overlapping four-runs containing n
  for (let start = Math.max(1, n - 3); start <= Math.min(n, 6); start += 1) {
    if (have(start) && have(start + 1) && have(start + 2) && have(start + 3)) return true;
  }
  return false;
}

function discardedCodes(ctx) {
  const set = new Set();
  (ctx.rivers || []).forEach((river) => {
    (river || []).forEach((tile) => set.add(codeOf(tile)));
  });
  return set;
}

function timesDiscarded(code, ctx) {
  let n = 0;
  (ctx.rivers || []).forEach((river) => {
    (river || []).forEach((tile) => {
      if (codeOf(tile) === code) n += 1;
    });
  });
  return n;
}

function waitingAfterDiscard(hand, discard, melds) {
  const next = (hand || []).filter((tile) => tile.id !== discard.id);
  const waits = [];
  ALL_CODES.forEach((code) => {
    const trial = next.concat([{ id: -1, suit: guessSuit(code), value: guessValue(code) }]);
    if (checkPaoMaZaiWin(trial, melds || [])) waits.push(code);
  });
  return waits;
}

function guessSuit(code) {
  if (isSuit(code)) return code[1];
  if ("ESWN".includes(code)) return "wind";
  return "dragon";
}

function guessValue(code) {
  if (isSuit(code)) return Number(code[0]);
  return code;
}

function waitCopies(waits, hand, discard, ctx) {
  // remaining copies in the unseen wall, roughly 4 - visible - in own hand after discard
  const next = (hand || []).filter((tile) => tile.id !== discard.id);
  const mine = countsOf(next);
  let total = 0;
  waits.forEach((code) => {
    const seen = visibleCount(code, ctx) || 0;
    const hold = mine.get(code) || 0;
    // visibleCount may already include rivers / melds; subtract hold if not included
    total += Math.max(0, 4 - seen - hold);
  });
  return total;
}

function otherWaitingCount(ctx) {
  let n = 0;
  for (let seat = 0; seat < 4; seat += 1) {
    if (seat === ctx.seat) continue;
    if (looksWaiting(seat, ctx)) n += 1;
  }
  return n;
}

function winModeOf(ctx) {
  const rules = ctx.rules || {};
  return rules.winMode === "selfdraw" ? "selfdraw" : "both";
}

export function discardScorePao(tile, hand, ctx, level) {
  const code = codeOf(tile);
  const map = countsOf(hand);
  const n = map.get(code) || 0;
  const visit = visitOf(ctx);
  const phase = phaseOf(visit);
  const shanten = estimateShanten(hand, ctx.melds ? (ctx.melds[ctx.seat] || []) : []);
  const melds = ctx.melds ? (ctx.melds[ctx.seat] || []) : [];
  let score = 0;

  // Don't break a complete 123 / 456 / 789 (unless this is an extra copy)
  if (isCompleteChowMember(hand, code) && n === 1) {
    score -= 50;
  }

  // Isolated honor / 1 / 9 without a pair: dump early
  if (n === 1 && isTerminalOrHonor(code) && !hasNeighborInHand(hand, code, 1) && !hasNeighborInHand(hand, code, -1) && !isCompleteChowMember(hand, code)) {
    score += phase === "early" ? 42 : 28;
  }
  // Edge taatsu 12 / 89: dump earlier than mid ryanmen
  if (isEdgeTaatsu(hand, code)) score += 24;
  // Mid 3-7 ryanmen: keep
  if (isRyanmen(hand, code) && isMid(code)) score -= 46;
  else if (isMid(code) && (hasNeighborInHand(hand, code, 1) || hasNeighborInHand(hand, code, -1))) score -= 30;
  else if (isMid(code)) score -= 8;
  if (isKanchan(hand, code) && !isRyanmen(hand, code)) score -= 8;

  // Pairs: two is best; three or more, break a mid pair, keep terminal/honor pairs
  const pairs = pairCodes(hand);
  if (n >= 2) {
    if (pairs.length <= 2) {
      score -= isTerminalOrHonor(code) ? 26 : 18;
    } else if (isMid(code)) {
      score += 22; // 拆中張對子
    } else {
      score -= 16; // 留么九／番子對子
    }
  }

  if (hasCompound344(hand, code)) score -= 34;
  if (hasFourRun(hand, code)) score -= 36;

  // Isolated mid later is still more useful than isolated honor early... already handled

  // 打走呢隻之後嘅向聽：優先聽牌，聽牌就揀最多飛
  const rest = (hand || []).filter((item) => item.id !== tile.id);
  const shAfter = estimateShanten(rest, melds);
  score -= shAfter * 14;
  if (shAfter === 0) {
    const waits = waitingAfterDiscard(hand, tile, melds);
    const copies = waitCopies(waits, hand, tile, ctx);
    score += copies * 18 + waits.length * 8;
    // 單吊：優先熟張番子或 1、9，不要吊中張 4、5、6
    if (waits.length === 1) {
      const w = waits[0];
      const hot = timesDiscarded(w, ctx) > 0;
      if (isMid(w)) score -= 30;
      if (isTerminalOrHonor(w) && hot) score += 20;
      if (isTerminalOrHonor(w)) score += 10;
    }
  }

  // Defense: 可點炮、中後盤、自己未聽、差兩三張（shanten >= 2）
  const defend = winModeOf(ctx) === "both" && shanten >= 2 && (visit >= 10 || phase === "late" || (phase === "mid" && shanten >= 2));
  if (defend && level !== "魚腩") {
    const hot = timesDiscarded(code, ctx) > 0;
    const unseenHonor = isHonor(code) && timesDiscarded(code, ctx) === 0 && (visibleCount(code, ctx) || 0) === 0;
    if (hot) score -= 28;
    if (!hot) score += 18;
    if (unseenHonor) score += 36;
    if (isMid(code) && !hot) score += 16;
    if (level === "雀神") {
      if (hot) score -= 12;
      if (!hot) score += 10;
    }
  }

  // Slight tie-break: prefer discarding already-visible tiles
  score -= timesDiscarded(code, ctx);

  if (level === "魚腩") {
    const random = ctx.random || Math.random;
    score += (random() - 0.5) * 50;
    // 少防守：忽略大部分防守加減
  }
  return score;
}

export function pickDiscardPao(hand, ctx = {}) {
  if (!hand || !hand.length) return null;
  const level = normalizeLevel(ctx.level);
  let best = hand[0];
  let bestScore = -Infinity;
  const ranked = [];
  hand.forEach((tile) => {
    const score = discardScorePao(tile, hand, ctx, level);
    ranked.push({ tile, score });
    if (score > bestScore) {
      best = tile;
      bestScore = score;
    }
  });
  if (level === "魚腩") {
    const random = ctx.random || Math.random;
    ranked.sort((a, b) => b.score - a.score);
    // 有時打第二好，保持合法但較弱
    if (ranked.length > 1 && random() < 0.45) return ranked[1].tile;
  }
  return best;
}

function shouldOpenAddedKong(opt, ctx, level) {
  if (!opt) return false;
  const visit = visitOf(ctx);
  const phase = phaseOf(visit);
  const midLate = phase === "mid" || phase === "late" || visit >= 8;
  const waitingOthers = otherWaitingCount(ctx);
  const code = opt.code;
  const midTile = isMid(code);
  const appeared = timesDiscarded(code, ctx) > 0;
  // 中後盤已有兩家明顯叫糊，補槓中張前要睇河有冇打過
  if (midLate && waitingOthers >= 2 && midTile && !appeared) {
    if (level === "魚腩") return true; // 少防守，照開
    return false;
  }
  return true;
}

export function decideSelfTurnPao(input) {
  const actions = input.actions || {};
  const level = normalizeLevel(input.level);
  const ctx = { ...input, level };
  const random = input.random || Math.random;
  // 食糊：正常／雀神必食；魚腩大多數都會食，偶爾漏（較弱）
  if (actions.canWin) {
    if (level === "魚腩" && random() < 0.12) {
      // fall through to discard — rare miss
    } else {
      return { action: "win" };
    }
  }
  // 暗槓隨時可開（有槓必開）；魚腩偶爾唔開
  const concealed = actions.concealedKongs || [];
  if (concealed.length && (level !== "魚腩" || random() < 0.55)) {
    return { action: "concealed_kong", code: concealed[0].code };
  }
  const added = actions.addedKongs || [];
  const safeAdded = added.filter((opt) => shouldOpenAddedKong(opt, ctx, level));
  if (safeAdded.length && (level !== "魚腩" || random() < 0.55)) {
    return { action: "added_kong", code: safeAdded[0].code };
  }
  const tile = pickDiscardPao(input.hand, ctx);
  return { action: "discard", tileId: tile.id, code: codeOf(tile) };
}

export function decideClaimPao(input) {
  const claim = input.claim || {};
  const level = normalizeLevel(input.level);
  const ctx = { ...input, level };
  const random = input.random || Math.random;
  // 跑馬仔無上牌：即使傳咗 chi 都唔好上
  if (input.forceAction && claim.actions.includes(input.forceAction) && input.forceAction !== "chi") {
    return { action: input.forceAction };
  }
  if (claim.actions.includes("win")) {
    if (level === "魚腩" && random() < 0.15) return { action: "pass" };
    return { action: "win" };
  }
  if (claim.actions.includes("kong")) {
    const opt = { code: codeOf(claim.tile) };
    // 明槓有即時分，前中期必開；魚腩偶爾開
    if (level === "魚腩") {
      if (random() < 0.4) return { action: "kong" };
    } else {
      return { action: "kong" };
    }
  }
  if (claim.actions.includes("pong")) {
    const code = claim.tile ? codeOf(claim.tile) : "";
    if (level === "魚腩") {
      // 偶爾明顯碰（番子／么九較易碰）
      const obvious = isTerminalOrHonor(code);
      if (obvious && random() < 0.4) return { action: "pong" };
      if (!obvious && random() < 0.18) return { action: "pong" };
      return { action: "pass" };
    }
    // 正常／雀神：碰可以加快入聽，多數會碰；避免拆掉四連張／344 嘅關鍵中張若會變差
    const hand = input.hand || [];
    const shanten = estimateShanten(hand, ctx.melds ? (ctx.melds[ctx.seat] || []) : []);
    if (isTerminalOrHonor(code)) return { action: "pong" };
    if (hasFourRun(hand, code) && hasCompound344(hand, code)) return { action: "pong" };
    if (hasFourRun(hand, code) && (countsOf(hand).get(code) || 0) === 2) {
      // 四連張入面嘅對子，保留複合型；有人打呢隻可以碰
      return { action: "pong" };
    }
    if (level === "雀神" && shanten <= 1) return { action: "pong" };
    if (random() < 0.82) return { action: "pong" };
  }
  return { action: "pass" };
}

export function isPaoMaZaiContext(ctx = {}) {
  return isPaoMaZai(ctx.rules || {});
}

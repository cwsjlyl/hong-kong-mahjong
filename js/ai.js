/**
 * 離線同本機補位嘅電腦決策。
 * 聯網時 AI 手牌留喺資料庫，由 sql/schema.sql 入面嘅同一套取捨自己行，客戶端睇唔到。
 *
 * 電腦係用自己真正派到嘅手牌、已曝光嘅面子同各家河牌嚟諗：
 * 合法食糊必食（未夠起糊唔食）；跟局留清一色／混一色；
 * 開槓優先字牌；碰／上唔好亂拆順子；
 * 有時預判：見到別人明顯在聽（多個面子、清／混一色方向）就儘量唔出銃；
 * 若有更安全棄牌，少打容易俾下家上嘅數牌；但唔會一路死握無用牌。
 */

const WIND_CODE = { 東: "E", 南: "S", 西: "W", 北: "N", E: "E", S: "S", W: "W", N: "N" };

export const HK_NICKNAMES = [
  "旺角雀王", "銅鑼灣姑姐", "深水埗食神", "中環才子", "尖沙咀師奶",
  "元朗車神", "大埔肥龍", "灣仔阿珍", "九龍城小強", "北角曼玉",
  "觀塘肥波", "荃灣黎明", "沙田阿強", "將軍澳師奶", "油麻地雀后",
  "紅磡才子", "土瓜灣肥龍", "黃大仙小明", "鑽石山阿珍", "荔枝角車神",
  "美孚姑姐", "長沙灣食神", "太子雀王", "佐敦肥波", "柯士甸曼玉",
  "奧運小強", "南昌阿強", "調景嶺師奶", "寶琳肥龍", "坑口阿珍",
  "西環才子", "上環雀王", "金鐘肥波", "炮台山小強", "太古姑姐",
  "鰂魚涌食神", "彩虹阿珍", "牛頭角車神", "樂富曼玉", "橫頭磡肥龍",
];

export function randomNickname(random = Math.random, used = []) {
  const pool = HK_NICKNAMES.filter((name) => !used.includes(name));
  const source = pool.length ? pool : HK_NICKNAMES;
  return source[Math.floor(random() * source.length)];
}

function windCode(wind) {
  return WIND_CODE[wind] || "";
}

export function tileCodeOf(tile) {
  if (!tile) return "";
  if (typeof tile === "string") return tile;
  if (tile.suit === "w" || tile.suit === "t" || tile.suit === "s") return `${tile.value}${tile.suit}`;
  if (tile.suit === "flower") return `H${tile.value}`;
  return String(tile.value || "");
}

function isHonorCode(code) {
  return code === "E" || code === "S" || code === "W" || code === "N" || code === "Z" || code === "F" || code === "B";
}

function isSuitCode(code) {
  return /^[1-9][wts]$/.test(code);
}

function suitOf(code) {
  if (isSuitCode(code)) return code[1];
  if (isHonorCode(code)) return "honor";
  return "";
}

function kindCount(hand, tile) {
  return hand.filter((item) => item.suit === tile.suit && item.value === tile.value).length;
}

function hasNeighbor(hand, tile, distance) {
  if (tile.suit !== "w" && tile.suit !== "t" && tile.suit !== "s") return false;
  return hand.some((item) => item.suit === tile.suit && item.value === tile.value + distance);
}

function dominantSuit(hand, melds = []) {
  const counts = { w: 0, t: 0, s: 0 };
  hand.forEach((tile) => {
    if (counts[tile.suit] != null) counts[tile.suit] += 1;
  });
  (melds || []).forEach((meld) => {
    (meld.tiles || []).forEach((tile) => {
      const code = tileCodeOf(tile);
      if (isSuitCode(code)) counts[code[1]] += 1;
    });
  });
  return Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
}

function riverCodes(river) {
  return (river || []).map(tileCodeOf).filter(Boolean);
}

function alreadyDiscarded(river, code) {
  return riverCodes(river).includes(code);
}

function meldSuitCounts(melds) {
  const counts = { w: 0, t: 0, s: 0, honor: 0, total: 0 };
  (melds || []).forEach((meld) => {
    counts.total += 1;
    const code = tileCodeOf((meld.tiles || [])[0]);
    if (isSuitCode(code)) counts[code[1]] += 1;
    else if (isHonorCode(code)) counts.honor += 1;
  });
  return counts;
}

/** 從已曝光面子判斷係咪明顯走向清一色或混一色。 */
export function flushDirection(melds) {
  const counts = meldSuitCounts(melds);
  const suits = ["w", "t", "s"].filter((suit) => counts[suit] > 0);
  if (counts.total >= 2 && suits.length === 1) {
    return { suit: suits[0], mixed: counts.honor > 0 };
  }
  return null;
}

/**
 * 出銃風險：分數愈高愈唔應該打呢隻。
 * 見到三組面子就當可能在聽；再加清／混一色方向。
 * 對手河裡已經打過嘅牌會當較安全。
 */
export function dealInDanger(tile, ctx) {
  const me = ctx.seat;
  if (me == null) return 0;
  const code = tileCodeOf(tile);
  let danger = 0;
  for (let seat = 0; seat < 4; seat += 1) {
    if (seat === me) continue;
    const melds = (ctx.melds || [])[seat] || [];
    const river = (ctx.rivers || [])[seat] || [];
    if (alreadyDiscarded(river, code)) continue;
    const waiting = melds.length >= 3;
    const direction = flushDirection(melds);
    if (direction && (waiting || melds.length >= 2)) {
      if (suitOf(code) === direction.suit) danger = Math.max(danger, waiting ? 100 : 70);
      else if (isHonorCode(code) && direction.mixed) danger = Math.max(danger, waiting ? 55 : 30);
    } else if (waiting) {
      if (isHonorCode(code) || (isSuitCode(code) && (code[0] === "1" || code[0] === "9"))) {
        danger = Math.max(danger, 45);
      } else {
        danger = Math.max(danger, 25);
      }
    }
  }
  return danger;
}

/**
 * 俾下家上嘅風險。有更安全棄牌時先減分，唔會強迫死握廢牌。
 */
export function chiInDanger(tile, ctx) {
  const me = ctx.seat;
  if (me == null) return 0;
  const code = tileCodeOf(tile);
  if (!isSuitCode(code)) return 0;
  const next = (me + 1) % 4;
  const value = Number(code[0]);
  const suit = code[1];
  const river = (ctx.rivers || [])[next] || [];
  const nextMelds = (ctx.melds || [])[next] || [];
  let danger = value >= 3 && value <= 7 ? 18 : 8;
  if (alreadyDiscarded(river, code)) danger = Math.max(4, danger - 12);
  const direction = flushDirection(nextMelds);
  if (direction && direction.suit === suit) danger += 30;
  else if (meldSuitCounts(nextMelds)[suit] > 0) danger += 16;
  return danger;
}

/** 分數愈高愈應該打走。會扣出銃同俾下家上嘅風險，但廢牌仍然優先打。 */
function discardScore(tile, hand, ctx) {
  const random = ctx.random || Math.random;
  const count = kindCount(hand, tile);
  let score = random() * 4;
  if (tile.suit === "wind" || tile.suit === "dragon") {
    if (count === 1) score += tile.value === windCode(ctx.seatWind) || tile.value === windCode(ctx.roundWind) ? 35 : 90;
    else if (count === 2) score -= 36;
    else score -= 80;
  } else {
    const adjacent = hasNeighbor(hand, tile, 1) || hasNeighbor(hand, tile, -1);
    const gap = hasNeighbor(hand, tile, 2) || hasNeighbor(hand, tile, -2);
    if (count >= 3) score -= 70;
    else if (count === 2) score -= 28;
    if (adjacent) score -= 30;
    else if (gap) score -= 12;
    else score += 58;
    if ((tile.value === 1 || tile.value === 9) && !adjacent) score += 10;
    const [suit, suitCount] = dominantSuit(hand, ctx.melds && ctx.seat != null ? ctx.melds[ctx.seat] : []);
    if (suitCount >= 8 && tile.suit !== suit) score += 36;
  }
  score -= dealInDanger(tile, ctx);
  score -= chiInDanger(tile, ctx);
  return score;
}

export function pickDiscard(hand, ctx = {}) {
  if (!hand.length) return null;
  let best = hand[0];
  let bestScore = -Infinity;
  hand.forEach((tile) => {
    const score = discardScore(tile, hand, ctx);
    if (score > bestScore) {
      best = tile;
      bestScore = score;
    }
  });
  return best;
}

/** 測試同調試用：每隻牌嘅棄牌分同風險分。 */
export function explainDiscard(hand, ctx = {}) {
  return hand.map((tile) => ({
    code: tileCodeOf(tile),
    id: tile.id,
    score: discardScore(tile, hand, ctx),
    dealIn: dealInDanger(tile, ctx),
    chiIn: chiInDanger(tile, ctx),
  }));
}

function isUsefulHonor(tile, ctx) {
  return tile.suit === "dragon"
    || tile.value === windCode(ctx.seatWind)
    || tile.value === windCode(ctx.roundWind);
}

/** 碰走兩隻之後會拆散明顯順子（例如 2、3、3、4 碰 3）。 */
function wouldBreakRun(hand, tile) {
  if (tile.suit !== "w" && tile.suit !== "t" && tile.suit !== "s") return false;
  if (kindCount(hand, tile) !== 2) return false;
  return hasNeighbor(hand, tile, -1) && hasNeighbor(hand, tile, 1);
}

function comboUsesKeptPair(hand, combo) {
  return (combo.tiles || []).some((tile) => {
    if (kindCount(hand, tile) !== 2) return false;
    return tile.suit === "wind" || tile.suit === "dragon" || !(hasNeighbor(hand, tile, -1) || hasNeighbor(hand, tile, 1));
  });
}

function wantPong(hand, tile, ctx) {
  const random = ctx.random || Math.random;
  const honor = tile.suit === "wind" || tile.suit === "dragon";
  if (honor) return isUsefulHonor(tile, ctx) || random() < 0.28;
  const [suit, suitCount] = dominantSuit(hand, ctx.melds && ctx.seat != null ? ctx.melds[ctx.seat] : []);
  if (suitCount >= 8 && tile.suit !== suit) return false;
  if (wouldBreakRun(hand, tile)) return false;
  if (tile.suit === suit) return random() < 0.78;
  if (tile.value === 1 || tile.value === 9) return random() < 0.62;
  return random() < 0.38;
}

function wantKong(tile, ctx) {
  const random = ctx.random || Math.random;
  if (tile.suit === "wind" || tile.suit === "dragon") return true;
  return random() < 0.85;
}

function wantChi(hand, tile, combos, ctx) {
  if (!combos || !combos.length) return false;
  const random = ctx.random || Math.random;
  const [suit, suitCount] = dominantSuit(hand, ctx.melds && ctx.seat != null ? ctx.melds[ctx.seat] : []);
  if (suitCount >= 8 && tile.suit !== suit) return false;
  const usable = combos.filter((combo) => !comboUsesKeptPair(hand, combo));
  if (!usable.length) return false;
  if (tile.suit === suit || suitCount < 6) return random() < 0.8;
  return random() < 0.32;
}

function pickChi(hand, combos, ctx) {
  const preferred = combos.filter((combo) => !comboUsesKeptPair(hand, combo));
  const pool = preferred.length ? preferred : combos;
  return pool.slice().sort((a, b) => {
    const score = (combo) => combo.tiles.reduce((sum, tile) => sum + discardScore(tile, hand, ctx), 0);
    return score(b) - score(a);
  })[0];
}

export function decideSelfTurn(input) {
  const actions = input.actions;
  const ctx = input;
  if (actions.canWin) return { action: "win" };
  const random = input.random || Math.random;
  if (actions.concealedKongs.length && random() < 0.9) {
    return { action: "concealed_kong", code: actions.concealedKongs[0].code };
  }
  if (actions.addedKongs.length && random() < 0.7) {
    return { action: "added_kong", code: actions.addedKongs[0].code };
  }
  const tile = pickDiscard(input.hand, ctx);
  return { action: "discard", tileId: tile.id, code: tileCodeOf(tile) };
}

export function decideClaim(input) {
  const claim = input.claim;
  const tile = claim.tile;
  const ctx = input;
  // 強制路徑只俾示範／測試用，正式對局唔會傳 forceAction。
  if (ctx.forceAction && claim.actions.includes(ctx.forceAction)) {
    if (ctx.forceAction === "chi") {
      const combo = ctx.forceCombo || pickChi(input.hand, claim.chiCombos || [], ctx);
      if (combo) return { action: "chi", combo };
    } else {
      return { action: ctx.forceAction };
    }
  }
  // 食糊優先；未夠起糊嘅 win-low 唔會出現喺 actions 入面。
  if (claim.actions.includes("win")) return { action: "win" };
  if (claim.actions.includes("kong") && wantKong(tile, ctx)) return { action: "kong" };
  if (claim.actions.includes("pong") && wantPong(input.hand, tile, ctx)) return { action: "pong" };
  if (claim.actions.includes("chi") && wantChi(input.hand, tile, claim.chiCombos || [], ctx)) {
    return { action: "chi", combo: pickChi(input.hand, claim.chiCombos, ctx) };
  }
  return { action: "pass" };
}

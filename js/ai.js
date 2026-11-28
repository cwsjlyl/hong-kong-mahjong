/**
 * 離線同本機補位嘅電腦決策。
 * 聯網時 AI 手牌留喺資料庫，由 sql/schema.sql 入面嘅同一套取捨自己行，客戶端睇唔到。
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

function kindCount(hand, tile) {
  return hand.filter((item) => item.suit === tile.suit && item.value === tile.value).length;
}

function hasNeighbor(hand, tile, distance) {
  if (tile.suit !== "w" && tile.suit !== "t" && tile.suit !== "s") return false;
  return hand.some((item) => item.suit === tile.suit && item.value === tile.value + distance);
}

function dominantSuit(hand) {
  const counts = { w: 0, t: 0, s: 0 };
  hand.forEach((tile) => {
    if (counts[tile.suit] != null) counts[tile.suit] += 1;
  });
  return Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
}

/** 分數愈高愈應該打走。 */
function discardScore(tile, hand, ctx) {
  const random = ctx.random || Math.random;
  const count = kindCount(hand, tile);
  let score = random() * 4;
  if (tile.suit === "wind" || tile.suit === "dragon") {
    if (count === 1) score += tile.value === windCode(ctx.seatWind) || tile.value === windCode(ctx.roundWind) ? 35 : 90;
    else if (count === 2) score -= 36;
    else score -= 80;
    return score;
  }
  const adjacent = hasNeighbor(hand, tile, 1) || hasNeighbor(hand, tile, -1);
  const gap = hasNeighbor(hand, tile, 2) || hasNeighbor(hand, tile, -2);
  if (count >= 3) score -= 70;
  else if (count === 2) score -= 28;
  if (adjacent) score -= 30;
  else if (gap) score -= 12;
  else score += 58;
  if ((tile.value === 1 || tile.value === 9) && !adjacent) score += 10;
  const [suit, suitCount] = dominantSuit(hand);
  if (suitCount >= 8 && tile.suit !== suit) score += 36;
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

function wantPong(hand, tile, ctx, chiAlso) {
  const random = ctx.random || Math.random;
  const honor = tile.suit === "wind" || tile.suit === "dragon";
  if (honor) {
    const useful = tile.value === windCode(ctx.seatWind) || tile.value === windCode(ctx.roundWind) || tile.suit === "dragon";
    return useful || random() < 0.55;
  }
  const [suit, suitCount] = dominantSuit(hand);
  if (suitCount >= 8 && tile.suit !== suit) return false;
  if (chiAlso && hasNeighbor(hand, tile, -1) && hasNeighbor(hand, tile, 1)) return random() < 0.25;
  if (tile.value === 1 || tile.value === 9) return random() < 0.8;
  return random() < 0.45;
}

function wantKong(tile, ctx) {
  const random = ctx.random || Math.random;
  if (tile.suit === "wind" || tile.suit === "dragon") return true;
  return random() < 0.8;
}

function pickChi(hand, combos, ctx) {
  return combos.slice().sort((a, b) => {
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
  return { action: "discard", tileId: tile.id };
}

export function decideClaim(input) {
  const claim = input.claim;
  const tile = claim.tile;
  const ctx = input;
  if (claim.actions.includes("win")) return { action: "win" };
  const chiWanted = claim.actions.includes("chi") && (ctx.random || Math.random)() < 0.62;
  if (claim.actions.includes("kong") && wantKong(tile, ctx)) return { action: "kong" };
  if (claim.actions.includes("pong") && wantPong(input.hand, tile, ctx, chiWanted)) return { action: "pong" };
  if (chiWanted && claim.chiCombos.length) {
    return { action: "chi", combo: pickChi(input.hand, claim.chiCombos, ctx) };
  }
  return { action: "pass" };
}

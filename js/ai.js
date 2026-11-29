/**
 * 離線同本機補位嘅電腦決策。
 * 聯網時 AI 手牌留喺資料庫，由 sql/schema.sql 入面嘅同一套取捨自己行，客戶端睇唔到。
 *
 * 三個水平（預設「正常」）：
 *  - 魚腩：合法出牌，偶爾明顯碰／食糊，少防守、少預判，唔刻意執色或計大牌。
 *  - 正常：沿用 t125 主花色／混一色／計番，穩陣中等思考。
 *  - 雀神：謹遵「快攻止蝕」——以 2–4 番速攻為主軸（混一色、對對糊、平糊+番），
 *    按巡目進退，危險時棄糊以免出銃；未夠起糊不食，唔亂上以致無番。
 *
 * 計糊跟本局規則：全統、出銃不加付；平糊 1 番、門前清／自摸／莊家／役牌刻各 1 番，
 * 混一色／對對糊 3 番；預設 2 番起糊、8 番封頂。唔會自訂包牌或半銃。
 * 保留上／碰／開槓／食糊／自摸同有時預判避免出銃。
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

export const AI_LEVELS = ["魚腩", "正常", "雀神"];

export function normalizeLevel(level) {
  if (level === "魚腩" || level === "雀神") return level;
  return "正常";
}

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

export function chooseMainSuit(hand, melds = []) {
  const counts = { w: 0, t: 0, s: 0 };
  const shape = { w: 0, t: 0, s: 0 };
  const meldSuits = new Set();
  const bump = (code, weight = 1) => {
    if (!isSuitCode(code)) return;
    counts[code[1]] += weight;
  };
  (hand || []).forEach((tile) => {
    const code = tileCodeOf(tile);
    bump(code);
    if (isSuitCode(code)) {
      if (kindCount(hand, tile) >= 2) shape[code[1]] += 2;
      if (hasNeighbor(hand, tile, 1) || hasNeighbor(hand, tile, -1)) shape[code[1]] += 1;
    }
  });
  (melds || []).forEach((meld) => {
    const tiles = meld.tiles || [];
    const code = tileCodeOf(tiles[0]);
    if (isSuitCode(code)) meldSuits.add(code[1]);
    tiles.forEach((tile) => bump(tileCodeOf(tile), 1));
  });
  if (meldSuits.size === 1) return [...meldSuits][0];
  return ["w", "t", "s"].sort((a, b) => (
    counts[b] - counts[a]
    || shape[b] - shape[a]
    || "wts".indexOf(a) - "wts".indexOf(b)
  ))[0];
}

export function visibleCount(code, ctx = {}) {
  let n = 0;
  for (let seat = 0; seat < 4; seat += 1) {
    ((ctx.rivers || [])[seat] || []).forEach((tile) => {
      if (tileCodeOf(tile) === code) n += 1;
    });
    ((ctx.melds || [])[seat] || []).forEach((meld) => {
      (meld.tiles || []).forEach((tile) => {
        if (tileCodeOf(tile) === code) n += 1;
      });
    });
  }
  return n;
}

export function honorShouldKeep(code, hand, ctx = {}) {
  if (!isHonorCode(code)) return false;
  const inHand = (hand || []).filter((tile) => tileCodeOf(tile) === code).length;
  if (inHand >= 2) return true;
  return visibleCount(code, ctx) <= 1;
}

export function flushDirection(melds) {
  const counts = meldSuitCounts(melds);
  const suits = ["w", "t", "s"].filter((suit) => counts[suit] > 0);
  if (counts.total >= 2 && suits.length === 1) {
    return { suit: suits[0], mixed: counts.honor > 0 };
  }
  return null;
}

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

function myMeldsOf(ctx) {
  if (ctx.myMelds) return ctx.myMelds;
  if (ctx.melds && ctx.seat != null) return ctx.melds[ctx.seat] || [];
  return [];
}

function mainSuitOf(hand, ctx) {
  if (ctx.mainSuit === "w" || ctx.mainSuit === "t" || ctx.mainSuit === "s") return ctx.mainSuit;
  return chooseMainSuit(hand, myMeldsOf(ctx));
}

function minFanOf(ctx) {
  const n = ctx.rules && Number(ctx.rules.minFan);
  return Number.isFinite(n) ? n : 2;
}

function isYakuhai(code, ctx) {
  return code === "Z" || code === "F" || code === "B"
    || code === windCode(ctx.seatWind)
    || code === windCode(ctx.roundWind);
}

function isGuestWind(code, ctx) {
  return (code === "E" || code === "S" || code === "W" || code === "N") && !isYakuhai(code, ctx);
}

/** 以自己河牌張數 + 1 當作而家第幾巡。 */
export function visitOf(ctx = {}) {
  if (Number.isFinite(ctx.visit) && ctx.visit > 0) return ctx.visit;
  const rivers = ctx.rivers || [];
  const mine = ctx.seat != null ? (rivers[ctx.seat] || []).length : Math.max(0, ...rivers.map((r) => (r || []).length));
  return mine + 1;
}

export function phaseOf(visit) {
  if (visit <= 6) return "early";
  if (visit <= 12) return "mid";
  return "late";
}

function suitTileCounts(hand, melds = []) {
  const counts = { w: 0, t: 0, s: 0, honor: 0 };
  const add = (code) => {
    if (isSuitCode(code)) counts[code[1]] += 1;
    else if (isHonorCode(code)) counts.honor += 1;
  };
  (hand || []).forEach((tile) => add(tileCodeOf(tile)));
  (melds || []).forEach((meld) => (meld.tiles || []).forEach((tile) => add(tileCodeOf(tile))));
  return counts;
}

function pairCount(hand) {
  const map = {};
  (hand || []).forEach((tile) => {
    const code = tileCodeOf(tile);
    map[code] = (map[code] || 0) + 1;
  });
  return Object.values(map).filter((n) => n >= 2).length;
}

function hasYakuhaiPair(hand, ctx) {
  const map = {};
  (hand || []).forEach((tile) => {
    const code = tileCodeOf(tile);
    if (isYakuhai(code, ctx)) map[code] = (map[code] || 0) + 1;
  });
  return Object.values(map).some((n) => n >= 2);
}

/**
 * 雀神牌路：首選混一色／對對糊，次選平糊+番。
 * 只有起手超過 8 張同花或已有三組刻子以上，先走清一色／強行對對。
 */
export function choosePlan(hand, ctx = {}) {
  const melds = myMeldsOf(ctx);
  const counts = suitTileCounts(hand, melds);
  const bestSuit = ["w", "t", "s"].sort((a, b) => counts[b] - counts[a])[0];
  const pungMelds = melds.filter((meld) => meld.type === "pong" || meld.type === "kong").length;
  const pairs = pairCount(hand);
  const flowers = ((ctx.flowers || [])[ctx.seat] || []).length;
  if (counts[bestSuit] >= 9) return "flush";
  if (pungMelds >= 3 || (pungMelds >= 2 && pairs >= 3)) return "pongs";
  if (counts[bestSuit] >= 8 && pungMelds < 3) return "flush";
  if (hasYakuhaiPair(hand, ctx) || flowers > 0) return "pinghu";
  if (counts[bestSuit] >= 6 && counts.honor >= 2) return "mixed";
  if (pairs >= 3) return "pongs";
  if (counts[bestSuit] >= 5) return "mixed";
  return "mixed";
}

function enumerateSuit(cnt, i, mentsu, taatsu, pairs) {
  while (i < 9 && cnt[i] === 0) i += 1;
  if (i >= 9) return [{ mentsu, taatsu, pairs }];
  const outs = [];
  if (cnt[i] >= 3) {
    cnt[i] -= 3;
    outs.push(...enumerateSuit(cnt, i, mentsu + 1, taatsu, pairs));
    cnt[i] += 3;
  }
  if (i <= 6 && cnt[i] && cnt[i + 1] && cnt[i + 2]) {
    cnt[i] -= 1; cnt[i + 1] -= 1; cnt[i + 2] -= 1;
    outs.push(...enumerateSuit(cnt, i, mentsu + 1, taatsu, pairs));
    cnt[i] += 1; cnt[i + 1] += 1; cnt[i + 2] += 1;
  }
  if (cnt[i] >= 2) {
    cnt[i] -= 2;
    outs.push(...enumerateSuit(cnt, i, mentsu, taatsu, pairs + 1));
    outs.push(...enumerateSuit(cnt, i, mentsu, taatsu + 1, pairs));
    cnt[i] += 2;
  }
  if (i <= 7 && cnt[i] && cnt[i + 1]) {
    cnt[i] -= 1; cnt[i + 1] -= 1;
    outs.push(...enumerateSuit(cnt, i, mentsu, taatsu + 1, pairs));
    cnt[i] += 1; cnt[i + 1] += 1;
  }
  if (i <= 6 && cnt[i] && cnt[i + 2]) {
    cnt[i] -= 1; cnt[i + 2] -= 1;
    outs.push(...enumerateSuit(cnt, i, mentsu, taatsu + 1, pairs));
    cnt[i] += 1; cnt[i + 2] += 1;
  }
  const keep = cnt[i];
  cnt[i] = 0;
  outs.push(...enumerateSuit(cnt, i + 1, mentsu, taatsu, pairs));
  cnt[i] = keep;
  return outs;
}

function shantenFrom(mentsu, taatsu, pairs) {
  let m = Math.min(mentsu, 4);
  let t = taatsu;
  let p = pairs > 0 ? 1 : 0;
  t += Math.max(0, pairs - 1);
  t = Math.min(t, 4 - m);
  if (m + t + p > 5) p = 0;
  return 8 - 2 * m - t - p;
}

function shantenThirteen(hand, melds = []) {
  const counts = { w: [0, 0, 0, 0, 0, 0, 0, 0, 0], t: [0, 0, 0, 0, 0, 0, 0, 0, 0], s: [0, 0, 0, 0, 0, 0, 0, 0, 0] };
  const honors = {};
  (hand || []).forEach((tile) => {
    const code = tileCodeOf(tile);
    if (isSuitCode(code)) counts[code[1]][Number(code[0]) - 1] += 1;
    else if (isHonorCode(code)) honors[code] = (honors[code] || 0) + 1;
  });
  let honorM = 0;
  let honorT = 0;
  let honorP = 0;
  Object.values(honors).forEach((n) => {
    honorM += Math.floor(n / 3);
    if (n % 3 === 2) honorP += 1;
    else if (n % 3 === 1 && n >= 1) { /* isolated */ }
  });
  honorT += Math.max(0, honorP > 0 ? honorP - 1 : 0);
  if (honorP > 1) honorP = 1;
  const parts = ["w", "t", "s"].map((suit) => enumerateSuit(counts[suit].slice(), 0, 0, 0, 0));
  let best = 8;
  const already = (melds || []).length;
  parts[0].forEach((a) => {
    parts[1].forEach((b) => {
      parts[2].forEach((c) => {
        const s = shantenFrom(
          already + honorM + a.mentsu + b.mentsu + c.mentsu,
          honorT + a.taatsu + b.taatsu + c.taatsu,
          honorP + a.pairs + b.pairs + c.pairs,
        );
        if (s < best) best = s;
      });
    });
  });
  return best;
}

/** 向聽數：0 已聽，1 一向聽，2 或以上較散。14 隻就按打走一隻之後嘅最少向聽。 */
export function estimateShanten(hand, melds = []) {
  const tiles = (hand || []).filter((tile) => !String(tileCodeOf(tile)).startsWith("H"));
  if (tiles.length >= 14) {
    let best = 8;
    tiles.forEach((tile, index) => {
      const rest = tiles.filter((_, i) => i !== index);
      best = Math.min(best, shantenThirteen(rest, melds));
    });
    return best;
  }
  return shantenThirteen(tiles, melds);
}

export function looksWaiting(seat, ctx) {
  const melds = (ctx.melds || [])[seat] || [];
  if (melds.length >= 3) return true;
  const direction = flushDirection(melds);
  if (direction && melds.length >= 2) return true;
  return false;
}

export function dyedSuitOf(seat, ctx) {
  const melds = (ctx.melds || [])[seat] || [];
  const direction = flushDirection(melds);
  if (direction) return direction.suit;
  const river = (ctx.rivers || [])[seat] || [];
  const early = river.slice(0, 6);
  const mid = { w: 0, t: 0, s: 0 };
  early.forEach((tile) => {
    const code = tileCodeOf(tile);
    if (isSuitCode(code)) {
      const value = Number(code[0]);
      if (value >= 3 && value <= 7) mid[code[1]] += 1;
    }
  });
  const best = ["w", "t", "s"].sort((a, b) => mid[b] - mid[a])[0];
  if (mid[best] >= 2) return best;
  return null;
}

export function looksAllPongs(seat, ctx) {
  const melds = (ctx.melds || [])[seat] || [];
  if (!melds.length) return false;
  const onlyPongs = melds.every((meld) => meld.type === "pong" || meld.type === "kong");
  return onlyPongs && melds.length >= 2;
}

function wallSujiBonus(code, ctx) {
  if (!isSuitCode(code)) return 0;
  const value = Number(code[0]);
  const suit = code[1];
  const vis = (n) => (n >= 1 && n <= 9 ? visibleCount(`${n}${suit}`, ctx) : 0);
  let bonus = 0;
  if (value <= 7 && vis(value + 1) >= 4) bonus += 35;
  if (value >= 3 && vis(value - 1) >= 4) bonus += 35;
  if (value <= 6 && vis(value + 3) >= 1) bonus += 18;
  if (value >= 4 && vis(value - 3) >= 1) bonus += 18;
  return bonus;
}

/** 棄糊時愈高愈安全：現物 → 絕張 → 筋／壁 → 已見 1–2 張嘅字牌。 */
export function safetyScore(tile, ctx) {
  const me = ctx.seat;
  const code = tileCodeOf(tile);
  let score = 0;
  const visible = visibleCount(code, ctx);
  if (visible >= 3) score += 150;
  for (let seat = 0; seat < 4; seat += 1) {
    if (seat === me) continue;
    if (!looksWaiting(seat, ctx) && !dyedSuitOf(seat, ctx) && !looksAllPongs(seat, ctx)) continue;
    if (alreadyDiscarded((ctx.rivers || [])[seat] || [], code)) score += 200;
  }
  score += wallSujiBonus(code, ctx);
  if (isHonorCode(code) && visible >= 1 && visible <= 2) score += 80;
  score -= dealInDanger(tile, ctx);
  return score;
}

function threatLevel(ctx) {
  const me = ctx.seat;
  let threat = 0;
  for (let seat = 0; seat < 4; seat += 1) {
    if (seat === me) continue;
    if (looksWaiting(seat, ctx)) threat = Math.max(threat, 3);
    else if (flushDirection((ctx.melds || [])[seat] || []) || looksAllPongs(seat, ctx)) threat = Math.max(threat, 2);
    else if (dyedSuitOf(seat, ctx)) threat = Math.max(threat, 1);
  }
  return threat;
}

export function shouldFold(hand, ctx) {
  const visit = visitOf(ctx);
  if (phaseOf(visit) !== "late") return false;
  if (threatLevel(ctx) < 2) return false;
  const shanten = estimateShanten(hand, myMeldsOf(ctx));
  if (shanten <= 0) return false;
  const pot = estimateFanPotential(hand, myMeldsOf(ctx), ctx);
  if (shanten === 1 && pot >= 3 && (ctx.isDealer || (ctx.dealerStreak || 0) > 2)) return false;
  return shanten >= 1;
}

export function estimateFanPotential(hand, melds, ctx = {}) {
  const tiles = (hand || []).concat((melds || []).flatMap((meld) => meld.tiles || []));
  const suits = new Set();
  let honors = 0;
  tiles.forEach((tile) => {
    const code = tileCodeOf(tile);
    if (isSuitCode(code)) suits.add(code[1]);
    else if (isHonorCode(code)) honors += 1;
  });
  let fan = 0;
  if (suits.size === 1 && honors > 0) fan += 3;
  else if (suits.size === 1 && honors === 0) fan += 7;
  const allPungs = (melds || []).length && (melds || []).every((meld) => meld.type === "pong" || meld.type === "kong");
  if (allPungs && pairCount(hand) >= 2) fan += 3;
  const open = (melds || []).some((meld) => !meld.concealed);
  if (!open) fan += 1;
  if (ctx.isDealer) fan += 1;
  (melds || []).forEach((meld) => {
    const code = tileCodeOf((meld.tiles || [])[0]);
    if (isYakuhai(code, ctx) && (meld.type === "pong" || meld.type === "kong")) fan += 1;
  });
  const map = {};
  (hand || []).forEach((tile) => {
    const code = tileCodeOf(tile);
    map[code] = (map[code] || 0) + 1;
  });
  Object.entries(map).forEach(([code, n]) => {
    if (n >= 3 && isYakuhai(code, ctx)) fan += 1;
  });
  const chowish = (melds || []).every((meld) => meld.type === "chi" || !melds.length);
  if (chowish && honors === 0 && suits.size >= 1) fan += 1;
  return fan;
}

export function claimKeepsMinFan(hand, tile, action, ctx) {
  const minFan = minFanOf(ctx);
  const melds = myMeldsOf(ctx).slice();
  const code = tileCodeOf(tile);
  let nextHand = (hand || []).slice();
  if (action === "pong" || action === "kong") {
    const need = action === "kong" ? 3 : 2;
    let removed = 0;
    nextHand = nextHand.filter((item) => {
      if (removed < need && tileCodeOf(item) === code) {
        removed += 1;
        return false;
      }
      return true;
    });
    const tiles = Array.from({ length: need + 1 }, () => tile);
    melds.push({ type: action === "kong" ? "kong" : "pong", concealed: false, tiles });
  } else if (action === "chi") {
    const combo = ctx.chiCombo || (ctx.claim && (ctx.claim.chiCombos || [])[0]);
    const used = (combo && combo.tiles) || [];
    used.forEach((usedTile) => {
      const idx = nextHand.findIndex((item) => tileCodeOf(item) === tileCodeOf(usedTile));
      if (idx >= 0) nextHand.splice(idx, 1);
    });
    melds.push({ type: "chi", concealed: false, tiles: used.concat([tile]) });
  }
  return estimateFanPotential(nextHand, melds, { ...ctx, open: true }) >= minFan;
}

function offSuitLeftAfter(hand, tile, mainSuit) {
  return hand.filter((item) => {
    if (item === tile || (item.id != null && tile.id != null && item.id === tile.id)) return false;
    const code = tileCodeOf(item);
    return isSuitCode(code) && code[1] !== mainSuit;
  }).length;
}

function committedMixed(ctx) {
  const counts = meldSuitCounts(myMeldsOf(ctx));
  const suits = ["w", "t", "s"].filter((suit) => counts[suit] > 0);
  return suits.length === 1;
}

function scoreBeginner(tile, hand, ctx) {
  const random = ctx.random || Math.random;
  const count = kindCount(hand, tile);
  let score = random() * 80;
  if (count >= 3) score -= 20;
  else if (count === 2) score -= 8;
  if (hasNeighbor(hand, tile, 1) || hasNeighbor(hand, tile, -1)) score -= 6;
  else score += 12;
  return score;
}

function scoreNormal(tile, hand, ctx) {
  const random = ctx.random || Math.random;
  const code = tileCodeOf(tile);
  const count = kindCount(hand, tile);
  const mainSuit = mainSuitOf(hand, ctx);
  let score = random() * 4;
  if (isHonorCode(code)) {
    if (honorShouldKeep(code, hand, ctx)) score += count >= 2 ? -95 : -72;
    else score += 88;
  } else if (isSuitCode(code)) {
    const adjacent = hasNeighbor(hand, tile, 1) || hasNeighbor(hand, tile, -1);
    const gap = hasNeighbor(hand, tile, 2) || hasNeighbor(hand, tile, -2);
    const isMain = tile.suit === mainSuit;
    if (isMain) {
      if (count >= 3) score -= 110;
      else if (count === 2) score -= 90;
      else score -= 45;
      if (adjacent) score -= 35;
      else if (gap) score -= 16;
      if ((tile.value === 1 || tile.value === 9) && !adjacent) score += 8;
    } else {
      if (count >= 3) score += 8;
      else if (count === 2) score += 12;
      else score += 75;
      if (adjacent) score -= 18;
      else if (gap) score -= 6;
      if ((tile.value === 1 || tile.value === 9) && !adjacent) score += 8;
    }
    const left = offSuitLeftAfter(hand, tile, mainSuit);
    if (!isMain) score += left <= 1 ? 24 : 10;
    else if (left > 0) score -= 40;
  }
  score -= dealInDanger(tile, ctx);
  score -= chiInDanger(tile, ctx);
  return score;
}

function scoreExpert(tile, hand, ctx) {
  const random = ctx.random || Math.random;
  const code = tileCodeOf(tile);
  const count = kindCount(hand, tile);
  const mainSuit = mainSuitOf(hand, ctx);
  const plan = ctx.plan || choosePlan(hand, ctx);
  const visit = visitOf(ctx);
  const phase = phaseOf(visit);
  const adjacent = hasNeighbor(hand, tile, 1) || hasNeighbor(hand, tile, -1);
  const gap = hasNeighbor(hand, tile, 2) || hasNeighbor(hand, tile, -2);
  let score = random() * 4;

  if (shouldFold(hand, ctx)) {
    // safetyScore 愈高愈安全，棄糊時直接打最安全嗰隻。
    return safetyScore(tile, ctx) + random() * 2;
  }

  if (isHonorCode(code)) {
    const keepPair = count >= 2;
    const dead = !honorShouldKeep(code, hand, ctx);
    if (dead) score += 95;
    else if (keepPair) score -= 100;
    else if (plan === "mixed" && committedMixed(ctx) && honorShouldKeep(code, hand, ctx)) score -= 70;
    else if (visit <= 5) score += isGuestWind(code, ctx) ? 92 : 88;
    else score += 70;
  } else if (isSuitCode(code)) {
    const isMain = tile.suit === mainSuit;
    const terminal = tile.value === 1 || tile.value === 9;
    const mid = tile.value >= 3 && tile.value <= 7;
    if (plan === "flush" && isMain) {
      score -= count >= 2 || adjacent ? 120 : 80;
    } else if (plan === "pongs") {
      if (count >= 2) score -= 95;
      else if (terminal) score += visit <= 6 ? 70 : 40;
      else score += 30;
    } else if (plan === "pinghu") {
      if (isHonorCode(code)) score += 90;
      if (adjacent && mid) score -= 70;
      else if (gap) score -= 28;
      else if (terminal && !adjacent) score += visit <= 6 ? 80 : 40;
      else score += 20;
      if (!isMain && plan !== "pinghu") score += 20;
    } else {
      // mixed / default 速攻
      if (isMain) {
        if (count >= 3) score -= 110;
        else if (count === 2) score -= 90;
        else if (adjacent && mid) score -= 80;
        else if (gap) score -= 30;
        else if (terminal && !adjacent) score += visit <= 6 ? 20 : -10;
        else score -= 40;
      } else {
        if (count >= 2 && plan === "pongs") score -= 20;
        else if (adjacent && mid) score += 15;
        else if (terminal && !adjacent) score += visit <= 6 ? 85 : 55;
        else score += 70;
      }
    }
  }

  // 染手／對對糊讀牌：生張加重危險
  for (let seat = 0; seat < 4; seat += 1) {
    if (seat === ctx.seat) continue;
    const dyed = dyedSuitOf(seat, ctx);
    if (dyed && isSuitCode(code) && code[1] === dyed && !alreadyDiscarded((ctx.rivers || [])[seat] || [], code)) {
      score -= 90;
    }
    if (looksAllPongs(seat, ctx) && (isHonorCode(code) || (isSuitCode(code) && (code[0] === "1" || code[0] === "9")))) {
      if (visibleCount(code, ctx) < 2) score -= 50;
    }
  }

  score -= dealInDanger(tile, ctx);
  if (phase === "early") score -= chiInDanger(tile, ctx) * 0.6;
  else score -= chiInDanger(tile, ctx);
  if (ctx.isDealer && phase !== "late") score -= isSuitCode(code) && code[1] === mainSuit ? 8 : 0;
  return score;
}

function discardScore(tile, hand, ctx) {
  const level = normalizeLevel(ctx.level);
  if (level === "魚腩") return scoreBeginner(tile, hand, ctx);
  if (level === "雀神") return scoreExpert(tile, hand, ctx);
  return scoreNormal(tile, hand, ctx);
}

export function pickDiscard(hand, ctx = {}) {
  if (!hand.length) return null;
  const local = {
    ...ctx,
    level: normalizeLevel(ctx.level),
    mainSuit: mainSuitOf(hand, ctx),
    plan: ctx.plan || (normalizeLevel(ctx.level) === "雀神" ? choosePlan(hand, ctx) : null),
    visit: visitOf(ctx),
  };
  let best = hand[0];
  let bestScore = -Infinity;
  hand.forEach((tile) => {
    const score = discardScore(tile, hand, local);
    if (score > bestScore) {
      best = tile;
      bestScore = score;
    }
  });
  return best;
}

export function explainDiscard(hand, ctx = {}) {
  const local = {
    ...ctx,
    level: normalizeLevel(ctx.level),
    mainSuit: mainSuitOf(hand, ctx),
    plan: ctx.plan || (normalizeLevel(ctx.level) === "雀神" ? choosePlan(hand, ctx) : "normal"),
    visit: visitOf(ctx),
  };
  const phase = phaseOf(local.visit);
  return hand.map((tile) => {
    const code = tileCodeOf(tile);
    return {
      code,
      id: tile.id,
      score: discardScore(tile, hand, local),
      dealIn: dealInDanger(tile, local),
      chiIn: chiInDanger(tile, local),
      safety: safetyScore(tile, local),
      mainSuit: local.mainSuit,
      plan: local.plan,
      visit: local.visit,
      phase,
      level: local.level,
      keepHonor: isHonorCode(code) ? honorShouldKeep(code, hand, local) : null,
      fold: shouldFold(hand, local),
    };
  });
}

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
  const level = normalizeLevel(ctx.level);
  const honor = tile.suit === "wind" || tile.suit === "dragon";
  if (level === "魚腩") {
    if (honor) return random() < 0.35;
    return random() < 0.22;
  }
  if (level === "正常") {
    if (honor) return true;
    const mainSuit = mainSuitOf(hand, ctx);
    if (tile.suit !== mainSuit) return false;
    if (wouldBreakRun(hand, tile)) return random() < 0.22;
    return random() < 0.9;
  }
  // 雀神
  if (!claimKeepsMinFan(hand, tile, "pong", ctx)) return false;
  const visit = visitOf(ctx);
  const phase = phaseOf(visit);
  const plan = choosePlan(hand, ctx);
  const shanten = estimateShanten(hand, myMeldsOf(ctx));
  if (phase === "late" && shouldFold(hand, ctx)) return false;
  if (honor) {
    if (isYakuhai(tileCodeOf(tile), ctx) || plan === "mixed" || plan === "pongs") return true;
    return phase === "early" || shanten <= 1;
  }
  const mainSuit = mainSuitOf(hand, ctx);
  if (plan === "mixed" || plan === "flush") {
    if (tile.suit !== mainSuit) return false;
  }
  if (plan === "pinghu") return false;
  if (wouldBreakRun(hand, tile) && shanten > 1) return false;
  if (ctx.isDealer || shanten <= 1 || phase === "mid") return random() < 0.92;
  return random() < 0.7;
}

function wantKong(tile, ctx, hand) {
  const level = normalizeLevel(ctx.level);
  const honor = tile.suit === "wind" || tile.suit === "dragon";
  if (level === "魚腩") return honor && (ctx.random || Math.random)() < 0.4;
  if (level === "正常") {
    if (honor) return true;
    return tile.suit === mainSuitOf(hand || [], ctx);
  }
  if (shouldFold(hand || [], ctx)) return false;
  if (!claimKeepsMinFan(hand || [], tile, "kong", ctx)) return false;
  const plan = choosePlan(hand || [], ctx);
  if (honor) return plan !== "pinghu";
  return tile.suit === mainSuitOf(hand || [], ctx) && plan !== "pinghu";
}

function wantChi(hand, tile, combos, ctx) {
  if (!combos || !combos.length) return false;
  const random = ctx.random || Math.random;
  const level = normalizeLevel(ctx.level);
  if (level === "魚腩") return random() < 0.12;
  if (level === "正常") {
    if (tile.suit !== mainSuitOf(hand, ctx)) return false;
    const usable = combos.filter((combo) => !comboUsesKeptPair(hand, combo));
    if (!usable.length) return false;
    return random() < 0.85;
  }
  if (shouldFold(hand, ctx)) return false;
  const plan = choosePlan(hand, ctx);
  if (plan === "pongs") return false;
  if (tile.suit !== mainSuitOf(hand, ctx) && plan !== "pinghu") return false;
  if (plan === "pinghu" && tile.suit !== mainSuitOf(hand, ctx) && !ctx.isDealer) return false;
  const usable = combos.filter((combo) => !comboUsesKeptPair(hand, combo));
  if (!usable.length) return false;
  const trial = { ...ctx, chiCombo: usable[0] };
  if (!claimKeepsMinFan(hand, tile, "chi", trial)) return false;
  const shanten = estimateShanten(hand, myMeldsOf(ctx));
  if (ctx.isDealer || shanten <= 1) return random() < 0.9;
  return random() < 0.7;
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
  const ctx = { ...input, level: normalizeLevel(input.level) };
  if (actions.canWin) return { action: "win" };
  const random = input.random || Math.random;
  const mainSuit = mainSuitOf(input.hand || [], ctx);
  const preferKong = (opt) => {
    const code = opt && opt.code;
    return isHonorCode(code) || (isSuitCode(code) && code[1] === mainSuit);
  };
  if (ctx.level !== "魚腩") {
    const concealed = (actions.concealedKongs || []).filter(preferKong);
    if (concealed.length && random() < 0.9 && (ctx.level !== "雀神" || !shouldFold(input.hand, ctx))) {
      return { action: "concealed_kong", code: concealed[0].code };
    }
    const added = (actions.addedKongs || []).filter(preferKong);
    if (added.length && random() < 0.85 && (ctx.level !== "雀神" || !shouldFold(input.hand, ctx))) {
      return { action: "added_kong", code: added[0].code };
    }
  }
  const tile = pickDiscard(input.hand, ctx);
  return { action: "discard", tileId: tile.id, code: tileCodeOf(tile) };
}

export function decideClaim(input) {
  const claim = input.claim;
  const tile = claim.tile;
  const ctx = { ...input, level: normalizeLevel(input.level) };
  if (!tile) {
    if (claim.actions.includes("win")) return { action: "win" };
    return { action: "pass" };
  }
  if (ctx.forceAction && claim.actions.includes(ctx.forceAction)) {
    if (ctx.forceAction === "chi") {
      const combo = ctx.forceCombo || pickChi(input.hand, claim.chiCombos || [], ctx);
      if (combo) return { action: "chi", combo };
    } else {
      return { action: ctx.forceAction };
    }
  }
  // 食糊優先；未夠起糊只有 win-low，唔食。別人連莊超過兩次時，夠番就果斷截糊。
  if (claim.actions.includes("win")) return { action: "win" };
  if (claim.actions.includes("kong") && wantKong(tile, ctx, input.hand)) return { action: "kong" };
  if (claim.actions.includes("pong") && wantPong(input.hand, tile, ctx)) return { action: "pong" };
  if (claim.actions.includes("chi") && wantChi(input.hand, tile, claim.chiCombos || [], ctx)) {
    return { action: "chi", combo: pickChi(input.hand, claim.chiCombos, ctx) };
  }
  return { action: "pass" };
}

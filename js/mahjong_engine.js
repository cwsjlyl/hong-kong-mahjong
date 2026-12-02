/**
 * 港式麻雀引擎（二五雞辣辣上、全銃／半銃、可調番表）
 *
 * 牌面代碼：
 *   1w–9w 萬、1t–9t 筒、1s–9s 索
 *   E S W N 東南西北、Z F B 中發白、H1–H8 花牌
 *
 * 食糊形狀只接受兩種，唔會發明新牌型：
 *   1. 四組（順子／刻子／槓）加一對眼
 *   2. 十三幺（門前、十三種幺九牌加其中一種做眼）
 * 七對、花牌本身、未成組嘅四張相同牌，都唔當食糊。
 */

/** 番數表。改呢度就改全域計番；每項喺 calculateFan 入面都有註釋。 */
export const FAN_TABLE = {
  雞糊: 0,
  平糊: 1,
  自摸: 1,
  門前清: 1,
  無花: 1,
  花牌: 1,
  正花: 1,
  番牌刻: 1,
  混一色: 3,
  對對糊: 3,
  小三元: 5,
  混幺九: 5,
  小四喜: 6,
  清一色: 7,
  大三元: 8,
  清幺九: 10,
  字一色: 10,
  十三幺: 13,
  大四喜: 13,
  十八羅漢: 13,
  槓上自摸: 1,
  搶槓: 1,
  海底撈月: 1,
  河底撈魚: 1,
  莊家: 1,
};

/**
 * 計分常數。香港麻雀用二五雞辣辣上（見 fanUnit／calculateScore），
 * 唔再用 BASE_UNIT × 2^番 作為每家付款。自摸同莊家已經喺番數表各 +1 番，
 * 唔好再乘 SELF_DRAW_MULTIPLIER。跑馬仔仍然用 PAOMAZI_BASE，不受呢度影響。
 */
export const SCORE_TUNING = {
  BASE_UNIT: 10,
  SELF_DRAW_MULTIPLIER: 1,
  DEALER_MULTIPLIER: 1,
};

/** 全銃制：出銃者一人付齊贏家應得嘅分。 */
export const CHONG_FULL = "full";
/** 半銃制：出銃者付雙份，其餘兩家各付單份。 */
export const CHONG_HALF = "half";
/** 二五雞 0 番單份（分）。維基「元」×10，即 0.25 元 = 2.5 分。 */
export const FAN_UNIT_BASE = 2.5;
/** 畫面 1 元 = 10 分，避免多數金額出現毫子；零番可以係 2.5 分。 */
export const YUAN_IN_POINTS = 10;

export function normalizeChongMode(mode) {
  return mode === CHONG_HALF || mode === "半銃" || mode === "半銃制" ? CHONG_HALF : CHONG_FULL;
}

export function chongModeLabel(mode) {
  return normalizeChongMode(mode) === CHONG_HALF ? "半銃制" : "全銃制";
}

/** 把分數顯示成最多一位小數（2.5 分），整數唔加小數點。 */
export function formatScore(value) {
  const n = Math.round(Number(value) * 10) / 10;
  if (!Number.isFinite(n)) return "0";
  return Number.isInteger(n) ? String(n) : n.toFixed(1);
}

/** 二五雞辣辣上單份 U（分）：0番 2.5，之後每番 ×2。 */
export function fanUnit(scoredFan) {
  const fan = Math.max(0, scoredFan | 0);
  return FAN_UNIT_BASE * (2 ** fan);
}

const SUIT_ORDER = { w: 1, t: 2, s: 3, wind: 4, dragon: 5, flower: 6 };
const WIND_ORDER = { E: 1, S: 2, W: 3, N: 4 };
const DRAGON_ORDER = { Z: 1, F: 2, B: 3 };
const WIND_CHAR = { E: "東", S: "南", W: "西", N: "北" };
const CHAR_WIND = { 東: "E", 南: "S", 西: "W", 北: "N" };
const FLOWER_LABEL = {
  H1: "春", H2: "夏", H3: "秋", H4: "冬",
  H5: "梅", H6: "蘭", H7: "菊", H8: "竹",
};
/** 正花：季節同花種對住東南西北。 */
const FLOWER_SEAT = { H1: "E", H2: "S", H3: "W", H4: "N", H5: "E", H6: "S", H7: "W", H8: "N" };
const ORPHANS = ["1w", "9w", "1t", "9t", "1s", "9s", "E", "S", "W", "N", "Z", "F", "B"];

let tileSeq = 1;

export function resetTileIds(start = 1) {
  tileSeq = start;
}

export function tileCode(tile) {
  if (!tile) return "";
  if (tile.suit === "w" || tile.suit === "t" || tile.suit === "s") return `${tile.value}${tile.suit}`;
  return String(tile.value);
}

export function parseCode(code, id = null) {
  const text = String(code || "");
  const tileId = id == null ? tileSeq++ : id;
  if (/^[1-9][wts]$/.test(text)) {
    return { id: tileId, suit: text[1], value: Number(text[0]) };
  }
  if (text === "E" || text === "S" || text === "W" || text === "N") {
    return { id: tileId, suit: "wind", value: text };
  }
  if (text === "Z" || text === "F" || text === "B") {
    return { id: tileId, suit: "dragon", value: text };
  }
  if (/^H[1-8]$/.test(text)) {
    return { id: tileId, suit: "flower", value: text };
  }
  throw new Error(`未知牌代碼: ${text}`);
}

export function tilesFromCodes(codes) {
  return codes.map((code) => parseCode(code));
}

export function isFlower(tile) {
  return !!tile && tile.suit === "flower";
}

export function isHonor(tile) {
  return !!tile && (tile.suit === "wind" || tile.suit === "dragon");
}

export function isSuitTile(tile) {
  return !!tile && (tile.suit === "w" || tile.suit === "t" || tile.suit === "s");
}

export function isTerminal(tile) {
  return isSuitTile(tile) && (tile.value === 1 || tile.value === 9);
}

export function sameKind(a, b) {
  return !!a && !!b && a.suit === b.suit && a.value === b.value;
}

export function tileLabel(tile) {
  if (!tile) return "";
  if (tile.suit === "w") return `${tile.value}萬`;
  if (tile.suit === "t") return `${tile.value}筒`;
  if (tile.suit === "s") return `${tile.value}索`;
  if (tile.suit === "wind") return WIND_CHAR[tile.value] || "";
  if (tile.suit === "dragon") {
    if (tile.value === "Z") return "中";
    if (tile.value === "F") return "發";
    if (tile.value === "B") return "白";
  }
  if (tile.suit === "flower") return FLOWER_LABEL[tile.value] || "花";
  return "";
}

export function sortHand(hand) {
  hand.sort((a, b) => {
    if (SUIT_ORDER[a.suit] !== SUIT_ORDER[b.suit]) return SUIT_ORDER[a.suit] - SUIT_ORDER[b.suit];
    if (a.suit === "wind") return WIND_ORDER[a.value] - WIND_ORDER[b.value];
    if (a.suit === "dragon") return DRAGON_ORDER[a.value] - DRAGON_ORDER[b.value];
    return a.value - b.value;
  });
  return hand;
}

export function createDeck(includeFlowers = false) {
  const deck = [];
  for (const suit of ["w", "t", "s"]) {
    for (let value = 1; value <= 9; value += 1) {
      for (let copy = 0; copy < 4; copy += 1) deck.push({ id: tileSeq++, suit, value });
    }
  }
  for (const value of ["E", "S", "W", "N"]) {
    for (let copy = 0; copy < 4; copy += 1) deck.push({ id: tileSeq++, suit: "wind", value });
  }
  for (const value of ["Z", "F", "B"]) {
    for (let copy = 0; copy < 4; copy += 1) deck.push({ id: tileSeq++, suit: "dragon", value });
  }
  if (includeFlowers) {
    for (let n = 1; n <= 8; n += 1) deck.push({ id: tileSeq++, suit: "flower", value: `H${n}` });
  }
  return deck;
}

export function shuffle(deck, random = Math.random) {
  const next = deck.slice();
  for (let i = next.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [next[i], next[j]] = [next[j], next[i]];
  }
  return next;
}

/** 每人先派 13 隻。莊家開局再摸第 14 隻，唔喺呢度派。 */
export function dealHands(wall) {
  const remaining = wall.slice();
  const hands = [[], [], [], []];
  for (let round = 0; round < 13; round += 1) {
    for (let seat = 0; seat < 4; seat += 1) {
      const tile = remaining.shift();
      if (!tile) throw new Error("牌牆唔夠派牌");
      hands[seat].push(tile);
    }
  }
  hands.forEach((hand) => sortHand(hand));
  return { hands, wall: remaining };
}

/**
 * 不再預留 14／16 隻死牆。牌牆顯示同可摸隻數＝牆內實際剩餘，
 * 開槓／補花仍可由牆尾抽，但唔另設一堆摸唔完嘅死牌。
 * 流局要等牌牆全部摸完（0 隻）先算。
 */
export const DEAD_WALL = 0;

export const VARIANT_HK = "hk";
export const VARIANT_PAOMAZI = "paomazi";
export const PAOMAZI_BASE = 10;

export function isPaoMaZai(rules = {}) {
  if (!rules) return false;
  return rules.variant === VARIANT_PAOMAZI || rules.variant === "跑馬仔" || rules.variant === "mainland";
}

/** 正規化開局規則。香港麻雀預設不變；跑馬仔強制無花、無番起糊。 */
export function normalizeRules(rules = {}) {
  if (isPaoMaZai(rules)) {
    return {
      variant: VARIANT_PAOMAZI,
      minFan: 0,
      maxFan: 13,
      includeFlowers: false,
      winMode: rules.winMode === "selfdraw" ? "selfdraw" : "both",
      baseScore: Number.isFinite(rules.baseScore) ? rules.baseScore : PAOMAZI_BASE,
    };
  }
  return {
    variant: VARIANT_HK,
    minFan: Number.isFinite(rules.minFan) ? rules.minFan : 2,
    maxFan: Number.isFinite(rules.maxFan) ? rules.maxFan : 8,
    includeFlowers: !!rules.includeFlowers,
    winMode: "both",
    chongMode: normalizeChongMode(rules.chongMode),
    baseScore: SCORE_TUNING.BASE_UNIT,
  };
}

/**
 * 獎馬屬邊家：以莊家為「1」，逆時針下家 2、對家 3、上家 4。
 * 1、5、9、東、紅中 → 莊；2、6、南、發 → 下家；3、7、西、白 → 對家；4、8、北 → 上家。
 */
export function horseOffset(tile) {
  const code = typeof tile === "string" ? tile : tileCode(tile);
  if (/^[1-9][wts]$/.test(code)) return (Number(code[0]) - 1) % 4;
  if (code === "E" || code === "Z") return 0;
  if (code === "S" || code === "F") return 1;
  if (code === "W" || code === "B") return 2;
  if (code === "N") return 3;
  return null;
}

export function horseSeat(tile, dealerSeat) {
  const offset = horseOffset(tile);
  if (offset == null) return null;
  return (dealerSeat + offset) % 4;
}

export function isWinnerHorse(tile, winnerSeat, dealerSeat) {
  return horseSeat(tile, dealerSeat) === winnerSeat;
}

/** 只有自摸先會喺牌牆尾翻 1 隻獎馬。牆空就無馬。點炮同搶槓胡唔翻馬。 */
export function flipHorseFromWall(state) {
  if (!state.wall || !state.wall.length) return null;
  const tile = state.wall[state.wall.length - 1];
  state.wall = state.wall.slice(0, -1);
  state.deadReserve = Math.max(0, (state.deadReserve || 0) - 1);
  return tile;
}

/** 跑馬仔只認四組順／刻／槓加一對眼，唔認十三幺。 */
export function checkPaoMaZaiWin(hand, melds = []) {
  const needed = 14 - 3 * melds.length;
  if (hand.length !== needed) return false;
  return decompose(hand).length > 0;
}

export function paoMaZaiPayUnit(horseHit, baseScore = PAOMAZI_BASE) {
  const base = Number.isFinite(baseScore) ? baseScore : PAOMAZI_BASE;
  return horseHit ? base * 2 : base;
}

/**
 * 跑馬仔計分。只有自摸先會翻獎馬（中馬每份 20，唔中每份 10）。
 * 自摸不中馬：三家各畀 10（共收 30）；自摸中馬：三家各畀 20（共收 60）。
 * 點炮：出銃者畀底分 10，無獎馬。
 * 搶槓胡：開槓者包三家共 30，無獎馬。
 */
export function calculatePaoMaZaiScore({ horseHit = false, isSelfDraw = false, isRobKong = false, baseScore = PAOMAZI_BASE } = {}) {
  const unit = paoMaZaiPayUnit(horseHit, baseScore);
  const shares = (isSelfDraw || isRobKong) ? 3 : 1;
  return {
    legal: true,
    reason: "",
    horseHit: !!horseHit,
    unit,
    shares,
    winnerGain: unit * shares,
    baseScore: Number.isFinite(baseScore) ? baseScore : PAOMAZI_BASE,
  };
}

export function paoMaZaiDeltas(winnerSeat, unit, { isSelfDraw = false, isRobKong = false, payerSeat = null } = {}) {
  const deltas = [0, 0, 0, 0];
  if (isRobKong) {
    const payer = payerSeat;
    deltas[winnerSeat] = unit * 3;
    if (payer != null && payer !== winnerSeat) deltas[payer] = -unit * 3;
  } else if (isSelfDraw) {
    for (let seat = 0; seat < 4; seat += 1) {
      deltas[seat] = seat === winnerSeat ? unit * 3 : -unit;
    }
  } else {
    deltas[winnerSeat] = unit;
    if (payerSeat != null && payerSeat !== winnerSeat) deltas[payerSeat] = -unit;
  }
  return deltas;
}


export function liveCount(wall, deadReserve = DEAD_WALL) {
  return Math.max(0, wall.length - deadReserve);
}

export function drawLive(wall, deadReserve = DEAD_WALL) {
  if (liveCount(wall, deadReserve) <= 0) {
    return { tile: null, wall, deadReserve, exhausted: true };
  }
  return { tile: wall[0], wall: wall.slice(1), deadReserve, exhausted: false };
}

export function drawReplacement(wall, deadReserve = DEAD_WALL) {
  if (wall.length === 0) return { tile: null, wall, deadReserve, exhausted: true };
  return {
    tile: wall[wall.length - 1],
    wall: wall.slice(0, -1),
    deadReserve: Math.max(0, deadReserve - 1),
    exhausted: false,
  };
}

export function seatWind(seat, dealerSeat) {
  const winds = ["東", "南", "西", "北"];
  return winds[(seat - dealerSeat + 4) % 4];
}

export function nextWind(wind) {
  const winds = ["東", "南", "西", "北"];
  return winds[(winds.indexOf(wind) + 1) % 4];
}

function countKinds(tiles) {
  const map = new Map();
  tiles.forEach((tile) => {
    const key = tileCode(tile);
    map.set(key, (map.get(key) || 0) + 1);
  });
  return map;
}

export function canPong(hand, tile) {
  if (!tile || isFlower(tile)) return false;
  return hand.filter((item) => sameKind(item, tile)).length >= 2;
}

export function canMingKong(hand, tile) {
  if (!tile || isFlower(tile)) return false;
  return hand.filter((item) => sameKind(item, tile)).length >= 3;
}

export function concealedKongOptions(hand) {
  const seen = new Set();
  const options = [];
  hand.forEach((tile) => {
    const key = tileCode(tile);
    if (seen.has(key) || isFlower(tile)) return;
    const tiles = hand.filter((item) => sameKind(item, tile));
    if (tiles.length >= 4) {
      seen.add(key);
      options.push({ tiles: tiles.slice(0, 4), code: key });
    }
  });
  return options;
}

export function addedKongOptions(hand, melds) {
  const options = [];
  (melds || []).forEach((meld, meldIndex) => {
    if (meld.type !== "pong") return;
    const sample = meld.tiles[0];
    const tile = hand.find((item) => sameKind(item, sample));
    if (tile) options.push({ tile, meldIndex, code: tileCode(tile) });
  });
  return options;
}

/**
 * 上牌只可以係數字牌。回傳每組要用手上邊兩隻（物件係手牌入面嗰張）。
 * 同一張實體牌可以出現喺唔同組合，因為玩家只會揀其中一組。
 */
export function chiCombinations(hand, discardTile) {
  if (!isSuitTile(discardTile)) return [];
  const value = discardTile.value;
  const patterns = [];
  if (value <= 7) patterns.push([value + 1, value + 2]);
  if (value >= 2 && value <= 8) patterns.push([value - 1, value + 1]);
  if (value >= 3) patterns.push([value - 2, value - 1]);

  const combos = [];
  patterns.forEach((values) => {
    const used = new Set();
    const picked = [];
    for (const needed of values) {
      const index = hand.findIndex((tile, tileIndex) => (
        !used.has(tileIndex) && tile.suit === discardTile.suit && tile.value === needed
      ));
      if (index < 0) return;
      used.add(index);
      picked.push(hand[index]);
    }
    combos.push({
      tiles: picked,
      values,
      label: picked.map(tileLabel).join(""),
    });
  });
  return combos;
}

export function isThirteenOrphans(hand, melds = []) {
  if (melds.length > 0 || hand.length !== 14) return false;
  const codes = hand.map(tileCode);
  const unique = new Set(codes);
  if (unique.size !== 13) return false;
  return ORPHANS.every((code) => unique.has(code));
}

function takeKind(tiles, code, count) {
  const next = tiles.slice();
  let removed = 0;
  for (let i = 0; i < next.length && removed < count; i += 1) {
    if (tileCode(next[i]) === code) {
      next.splice(i, 1);
      i -= 1;
      removed += 1;
    }
  }
  return removed === count ? next : null;
}

function takeChi(tiles, first) {
  if (!isSuitTile(first)) return null;
  const wanted = [first.value, first.value + 1, first.value + 2];
  if (wanted[2] > 9) return null;
  const next = tiles.slice();
  const picked = [];
  for (const value of wanted) {
    const index = next.findIndex((tile) => tile.suit === first.suit && tile.value === value);
    if (index < 0) return null;
    picked.push(next.splice(index, 1)[0]);
  }
  return { rest: next, tiles: picked };
}

/**
 * 列出所有「一對眼 + 若干組」拆法。
 * 同一手牌可能同時拆到對對糊同順子，計番時取最高嗰種。
 */
export function decompose(hand) {
  const tiles = sortHand(hand.slice());
  if (tiles.length % 3 !== 2) return [];
  const results = [];
  const seenPairs = new Set();

  for (let i = 0; i < tiles.length - 1; i += 1) {
    if (!sameKind(tiles[i], tiles[i + 1])) continue;
    const pairCode = tileCode(tiles[i]);
    if (seenPairs.has(pairCode)) continue;
    seenPairs.add(pairCode);
    const rest = tiles.filter((_, index) => index !== i && index !== i + 1);
    collectSets(rest, [], (sets) => {
      results.push({
        pair: [tiles[i], tiles[i + 1]],
        sets,
      });
    });
  }
  return results;
}

function collectSets(tiles, current, emit) {
  if (tiles.length === 0) {
    emit(current);
    return;
  }
  const first = tiles[0];
  const code = tileCode(first);
  const kindCount = tiles.filter((tile) => tileCode(tile) === code).length;
  if (kindCount >= 3) {
    const rest = takeKind(tiles, code, 3);
    const pungTiles = tiles.filter((tile) => tileCode(tile) === code).slice(0, 3);
    collectSets(rest, current.concat([{ type: "pong", tiles: pungTiles, concealed: true, added: false }]), emit);
  }
  const chi = takeChi(tiles, first);
  if (chi) {
    collectSets(chi.rest, current.concat([{ type: "chi", tiles: chi.tiles, concealed: true, added: false }]), emit);
  }
}

export function checkWin(hand, melds = []) {
  if (isThirteenOrphans(hand, melds)) return { win: true, kind: "thirteen" };
  const needed = 14 - 3 * melds.length;
  if (hand.length !== needed) return { win: false, kind: null };
  if (melds.some((meld) => meld.type !== "chi" && meld.type !== "pong" && meld.type !== "kong")) {
    return { win: false, kind: null };
  }
  const found = decompose(hand);
  if (!found.length) return { win: false, kind: null };
  return { win: true, kind: "standard" };
}

function pushFan(list, name, fan, note) {
  list.push({ name, fan, note });
}

function suitSummary(tiles) {
  const suits = new Set();
  let honor = false;
  tiles.forEach((tile) => {
    if (isHonor(tile)) honor = true;
    else if (isSuitTile(tile)) suits.add(tile.suit);
  });
  return { suits, honor };
}

function scoreComposition(composition, openMelds, ctx) {
  const breakdown = [];
  const sets = openMelds.concat(composition.sets);
  const pair = composition.pair;
  const allTiles = sets.flatMap((set) => set.tiles).concat(pair);

  const dragonPungs = sets.filter((set) => set.type !== "chi" && set.tiles[0].suit === "dragon");
  const windPungs = sets.filter((set) => set.type !== "chi" && set.tiles[0].suit === "wind");
  const pairCode = tileCode(pair[0]);
  const pairIsDragon = pair[0].suit === "dragon";
  const pairIsWind = pair[0].suit === "wind";
  const dragonValues = new Set(dragonPungs.map((set) => set.tiles[0].value));
  const windValues = new Set(windPungs.map((set) => set.tiles[0].value));
  // 必須係三種唔同箭牌／四種唔同風，先算大三元大四喜。四組同一隻風唔會誤判成大四喜。
  const bigThree = dragonValues.size === 3;
  const littleThree = dragonValues.size === 2 && pairIsDragon && !dragonValues.has(pair[0].value);
  const bigFour = windValues.size === 4;
  const littleFour = windValues.size === 3 && pairIsWind && !windValues.has(pair[0].value);
  const allKongs = sets.length === 4 && sets.every((set) => set.type === "kong");
  const allPungs = sets.length === 4 && sets.every((set) => set.type === "pong" || set.type === "kong");
  const allChows = sets.length === 4 && sets.every((set) => set.type === "chi");
  const { suits, honor } = suitSummary(allTiles);
  const allHonor = suits.size === 0 && honor;
  const pureSuit = suits.size === 1 && !honor;
  const mixedSuit = suits.size === 1 && honor;
  const allTerminalOrHonor = allTiles.every((tile) => isHonor(tile) || isTerminal(tile));
  const hasTerminal = allTiles.some((tile) => isTerminal(tile));
  const pureTerminals = allTiles.every((tile) => isTerminal(tile));
  const mixedTerminals = allTerminalOrHonor && hasTerminal && honor && !allHonor;

  // 大四喜已經係字一色加對對糊嘅極限形，唔再疊下面嗰啲，避免一副牌計兩次。
  // 四槓又同時係大四喜（每一門風一槓）只計大四喜，註明已包含十八羅漢。
  if (bigFour) {
    const note = allKongs
      ? "四組不同風牌槓加一對眼。已包含十八羅漢、字一色、對對糊同風牌番，唔再另加。"
      : "四組不同風牌刻（或槓）加一對眼。已包含字一色、對對糊同風牌番，唔再另加。";
    pushFan(breakdown, "大四喜", FAN_TABLE.大四喜, note);
  } else if (allKongs) {
    pushFan(breakdown, "十八羅漢", FAN_TABLE.十八羅漢, "四槓加一對眼。已包含對對糊，唔再另加對對糊。");
  }

  if (!bigFour && allHonor) {
    pushFan(breakdown, "字一色", FAN_TABLE.字一色, "全部係字牌，冇萬筒索。");
  }
  if (bigThree) {
    pushFan(breakdown, "大三元", FAN_TABLE.大三元, "中、發、白各一組刻或槓。三組番牌刻已包含在內，唔再逐隻加番。");
  } else if (littleThree) {
    pushFan(breakdown, "小三元", FAN_TABLE.小三元, "兩組三元刻，另一隻三元做眼。兩組番牌刻已包含，眼唔再加番。");
  }
  if (!bigFour && littleFour) {
    pushFan(breakdown, "小四喜", FAN_TABLE.小四喜, "三組風刻，剩低嗰隻風做眼。風牌刻已包含，唔再另加門風／圈風。");
  }
  if (pureTerminals) {
    pushFan(breakdown, "清幺九（清老頭）", FAN_TABLE.清幺九, "每一隻都係一九，冇字牌。單一個花色做唔到四組，所以允許萬筒索混合。已包含對對糊。");
  } else if (mixedTerminals && !bigFour) {
    pushFan(breakdown, "混幺九", FAN_TABLE.混幺九, "每一組都係一九或字牌，而且兩類都有。已包含對對糊。全字牌會計字一色，唔再叫混幺九。");
  }
  if (pureSuit) {
    pushFan(breakdown, "清一色", FAN_TABLE.清一色, "只有一個花色，冇字牌。");
  } else if (mixedSuit && !allHonor) {
    pushFan(breakdown, "混一色", FAN_TABLE.混一色, "一個花色加字牌。字一色唔會再計混一色。");
  }
  if (allPungs && !allKongs && !bigFour && !pureTerminals && !mixedTerminals) {
    pushFan(breakdown, "對對糊", FAN_TABLE.對對糊, "四組都係刻或槓。十八羅漢、大四喜、清幺九、混幺九已經包含，唔再疊。");
  }
  // 平糊近似：四組順子、眼係數字牌、全手冇字牌。未追蹤係咪兩頭聽，註明係近似。
  if (allChows && !honor && isSuitTile(pair[0])) {
    pushFan(breakdown, "平糊", FAN_TABLE.平糊, "四順子加數字眼，冇字牌。未核實兩頭聽，係近似；想取消可將 FAN_TABLE.平糊 改 0。");
  }

  const concealed = openMelds.every((meld) => meld.concealed);
  if (concealed) {
    pushFan(breakdown, "門前清", FAN_TABLE.門前清, "冇吃、碰、明槓、加槓。暗槓仍然當門前清。");
  }
  if (ctx.isSelfDraw) {
    pushFan(breakdown, "自摸", FAN_TABLE.自摸, "自己摸入食糊。");
  }
  if (ctx.isDealer) {
    pushFan(breakdown, "莊家", FAN_TABLE.莊家, "食糊嘅人係莊。莊家已經加呢 1 番再入二五雞表，唔好再另加倍數。如果想改成付分再加倍，先改 SCORE_TUNING.DEALER_MULTIPLIER，並可將呢項番數改 0。");
  }
  if (ctx.isKongDraw && ctx.isSelfDraw) {
    pushFan(breakdown, "槓上自摸", FAN_TABLE.槓上自摸, "開槓補牌之後用嗰隻補牌自摸。");
  }
  if (ctx.isRobKong) {
    pushFan(breakdown, "搶槓", FAN_TABLE.搶槓, "人家加槓未補牌，用嗰隻槓牌食糊。當作出銃，唔計自摸。開槓者包三家，付自摸總額 6 份。");
  }
  if (ctx.isLastLiveTile && ctx.isSelfDraw) {
    pushFan(breakdown, "海底撈月", FAN_TABLE.海底撈月, "摸最後一隻牌牆活牌自摸。");
  }
  if (ctx.isLastLiveTile && !ctx.isSelfDraw) {
    pushFan(breakdown, "河底撈魚", FAN_TABLE.河底撈魚, "最後一張打出嘅牌食糊。");
  }

  // 三元四喜已經包咗對應番牌；其餘箭牌刻、門風、圈風先逐項加。
  if (!bigThree && !littleThree) {
    dragonPungs.forEach((set) => {
      pushFan(breakdown, `${tileLabel(set.tiles[0])}刻`, FAN_TABLE.番牌刻, "中、發、白任一組刻或槓一番。");
    });
  }
  if (!bigFour && !littleFour) {
    const seatCode = CHAR_WIND[ctx.seatWind];
    const roundCode = CHAR_WIND[ctx.roundWind];
    windPungs.forEach((set) => {
      const value = set.tiles[0].value;
      if (value === seatCode) {
        pushFan(breakdown, `門風${WIND_CHAR[value]}`, FAN_TABLE.番牌刻, "自己門風嘅刻或槓。");
      }
      if (value === roundCode) {
        pushFan(breakdown, `圈風${WIND_CHAR[value]}`, FAN_TABLE.番牌刻, "本圈圈風嘅刻或槓。圈風同門風係同一隻時加兩番。");
      }
    });
  }

  addFlowerFans(breakdown, ctx);
  return finishBreakdown(breakdown, pairCode);
}

function addFlowerFans(breakdown, ctx) {
  // 花牌關閉時唔獎「無花」，否則每副牌白撈一番，起糊番數會失真。
  if (!ctx.flowersEnabled) return;
  const flowers = ctx.flowers || [];
  if (flowers.length === 0) {
    pushFan(breakdown, "無花", FAN_TABLE.無花, "本局有花，但食糊者一隻花都冇。");
    return;
  }
  const seatCode = CHAR_WIND[ctx.seatWind];
  flowers.forEach((flower) => {
    pushFan(breakdown, `花牌${tileLabel(flower)}`, FAN_TABLE.花牌, "每隻花一番。花牌預設關閉。");
    if (FLOWER_SEAT[flower.value] === seatCode) {
      pushFan(breakdown, `正花${tileLabel(flower)}`, FAN_TABLE.正花, "花種對住自己門風，額外一番。");
    }
  });
}

function finishBreakdown(breakdown, pairCode) {
  const totalFan = breakdown.reduce((sum, item) => sum + item.fan, 0);
  if (totalFan === 0) {
    pushFan(breakdown, "雞糊", FAN_TABLE.雞糊, "成副牌冇番。只有起糊設成 0 番先食得。");
  }
  return { totalFan, breakdown, pairCode };
}

function patternNameOf(result) {
  const priority = [
    "大四喜",
    "十三幺",
    "十八羅漢",
    "字一色",
    "清幺九（清老頭）",
    "大三元",
    "清一色",
    "小四喜",
    "小三元",
    "混幺九",
    "對對糊",
    "混一色",
    "平糊",
    "雞糊",
  ];
  for (const name of priority) {
    if (result.breakdown.some((item) => item.name === name)) return name;
  }
  if (result.breakdown.some((item) => item.name === "門前清") && result.breakdown.some((item) => item.name === "自摸")) {
    return "門前清自摸";
  }
  const first = result.breakdown.find((item) => item.fan > 0);
  return first ? first.name : "雞糊";
}

/**
 * 計一副已經成立嘅食糊。
 * 若同一手有多過一種拆法，取番數最高嗰種（對玩家有利，方便之後改番表）。
 */
export function calculateFan(ctx) {
  const hand = ctx.hand || [];
  const melds = ctx.melds || [];
  const base = {
    win: false,
    kind: null,
    totalFan: 0,
    breakdown: [],
    patternName: "",
  };
  if (isThirteenOrphans(hand, melds)) {
    const breakdown = [];
    // 十三幺一定門前清，所以唔再另加門前清。自摸、搶槓、海底呢類情況番仍然加，封頂會截住。
    pushFan(breakdown, "十三幺", FAN_TABLE.十三幺, "門前十三種幺九字牌，其中一種做眼。亦寫十三么。");
    if (ctx.isSelfDraw) pushFan(breakdown, "自摸", FAN_TABLE.自摸, "十三幺自摸。有啲牌局固定 13 番，可喺呢度刪走。");
    if (ctx.isDealer) pushFan(breakdown, "莊家", FAN_TABLE.莊家, "莊家十三幺。");
    if (ctx.isRobKong) pushFan(breakdown, "搶槓", FAN_TABLE.搶槓, "搶槓十三幺，極少見。");
    if (ctx.isLastLiveTile && ctx.isSelfDraw) pushFan(breakdown, "海底撈月", FAN_TABLE.海底撈月, "海底摸十三幺。");
    addFlowerFans(breakdown, ctx);
    const totalFan = breakdown.reduce((sum, item) => sum + item.fan, 0);
    return { win: true, kind: "thirteen", totalFan, breakdown, patternName: "十三幺" };
  }

  const needed = 14 - 3 * melds.length;
  if (hand.length !== needed) return base;
  const decompositions = decompose(hand);
  if (!decompositions.length) return base;

  let best = null;
  decompositions.forEach((composition) => {
    const scored = scoreComposition(composition, melds, ctx);
    if (!best || scored.totalFan > best.totalFan) best = scored;
  });
  return {
    win: true,
    kind: "standard",
    totalFan: best.totalFan,
    breakdown: best.breakdown,
    patternName: patternNameOf(best),
  };
}

/**
 * 香港麻雀二五雞辣辣上計分（畫面用「分」，1 元 = 10 分）。
 *
 *   scoredFan = min(番數, 封頂)；已包括自摸／搶槓／莊家等加番。
 *   若番數 < 起糊番數，legal = false，呼叫方要禁用食糊掣並顯示「未夠番」。
 *   單份 U = FAN_UNIT_BASE × 2^scoredFan   （0 番 = 2.5 分，可以有一位小數）
 *   唔會再乘 SELF_DRAW_MULTIPLIER：自摸已經 +1 番再查表，之後用雙份／單份付款。
 *
 * 實際誰付幾多份由 scoreDeltas 按全銃／半銃決定。
 * 呢度 winnerGain 只係參考：自摸／搶槓 6U，出銃 4U。
 * payPerPlayer 等於單份 U，方便舊測試用兩參數 scoreDeltas（三家各付 U）做正負數檢查。
 */
export function calculateScore(fan, isSelfDraw, isDealer, rules = {}) {
  const minFan = Number.isFinite(rules.minFan) ? rules.minFan : 0;
  const maxFan = Number.isFinite(rules.maxFan) ? rules.maxFan : 13;
  const rawFan = Math.max(0, fan | 0);
  if (rawFan < minFan) {
    return {
      legal: false,
      reason: "未夠番",
      rawFan,
      scoredFan: rawFan,
      capped: false,
      base: 0,
      unit: 0,
      payPerPlayer: 0,
      winnerGain: 0,
      selfDrawMultiplier: 1,
      dealerMultiplier: 1,
    };
  }
  const scoredFan = Math.min(rawFan, maxFan);
  const capped = rawFan > maxFan;
  const unit = fanUnit(scoredFan);
  return {
    legal: true,
    reason: "",
    rawFan,
    scoredFan,
    capped,
    base: unit,
    unit,
    payPerPlayer: unit,
    winnerGain: isSelfDraw ? unit * 6 : unit * 4,
    selfDrawMultiplier: 1,
    dealerMultiplier: 1,
  };
}

/**
 * 計算四家分數增減。
 *
 * 兩參數呼叫（舊測試／未提供銃制資料）維持三家各付 payPerPlayer、贏家收 3 份。
 * 提供 options 時按二五雞份數付款（payPerPlayer 當作單份 U）：
 *   自摸：三家各付 2U，贏家收 6U（全銃／半銃相同）
 *   搶槓：開槓者付 6U，另外兩家 0，贏家收 6U
 *   半銃出銃：出銃者 2U，其餘各 1U，贏家 4U
 *   全銃出銃：出銃者 4U，其餘 0，贏家 4U
 */
export function scoreDeltas(winnerSeat, payPerPlayer, options = {}) {
  const unit = Number(payPerPlayer) || 0;
  const opts = options || {};
  const hasPaymentContext = !!(
    opts.isSelfDraw || opts.isRobKong
    || opts.fromSeat != null || opts.payerSeat != null
    || opts.chongMode
  );
  if (!hasPaymentContext) {
    return [0, 1, 2, 3].map((seat) => (seat === winnerSeat ? unit * 3 : -unit));
  }
  const mode = normalizeChongMode(opts.chongMode);
  const from = opts.fromSeat != null ? opts.fromSeat : opts.payerSeat;
  const deltas = [0, 0, 0, 0];
  if (opts.isRobKong) {
    deltas[winnerSeat] = unit * 6;
    if (from != null && from !== winnerSeat) deltas[from] = -unit * 6;
    return deltas;
  }
  if (opts.isSelfDraw) {
    for (let seat = 0; seat < 4; seat += 1) {
      deltas[seat] = seat === winnerSeat ? unit * 6 : -unit * 2;
    }
    return deltas;
  }
  deltas[winnerSeat] = unit * 4;
  if (mode === CHONG_HALF) {
    for (let seat = 0; seat < 4; seat += 1) {
      if (seat === winnerSeat) continue;
      deltas[seat] = seat === from ? -unit * 2 : -unit;
    }
  } else if (from != null && from !== winnerSeat) {
    deltas[from] = -unit * 4;
  }
  return deltas;
}

function fanContext(state, seat, hand, extra) {
  return {
    hand,
    melds: state.melds[seat],
    flowers: state.flowers[seat],
    flowersEnabled: !!state.rules.includeFlowers,
    isSelfDraw: !!extra.isSelfDraw,
    isDealer: seat === state.dealerSeat,
    isRobKong: !!extra.isRobKong,
    isKongDraw: !!extra.isKongDraw,
    isLastLiveTile: !!extra.isLastLiveTile,
    roundWind: state.roundWind,
    seatWind: seatWind(seat, state.dealerSeat),
  };
}

function removeById(hand, id) {
  const index = hand.findIndex((tile) => tile.id === id);
  if (index < 0) return null;
  return hand.splice(index, 1)[0];
}

function takeFromWall(state, fromBack) {
  const draw = fromBack
    ? drawReplacement(state.wall, state.deadReserve)
    : drawLive(state.wall, state.deadReserve);
  if (!draw.tile) return null;
  state.wall = draw.wall;
  state.deadReserve = draw.deadReserve;
  return draw.tile;
}

function pushLog(state, event) {
  state.log.push(event);
  state.eventSeq += 1;
  event.seq = state.eventSeq;
}

/**
 * 開新一局。牌牆同四家手牌只留喺本地狀態；
 * 畫面要經 viewFor() 攞資料，先保證其他三家手牌唔會畫出牌面。
 */
export const STARTING_SCORE = 0;
export function startingScores() {
  return [STARTING_SCORE, STARTING_SCORE, STARTING_SCORE, STARTING_SCORE];
}

export function createTable(rules, scores = startingScores()) {
  return {
    rules: normalizeRules(rules),
    dealerSeat: rules.dealerSeat ?? 0,
    roundWind: rules.roundWind || "東",
    roundNumber: rules.roundNumber || 1,
    scores: scores.slice(),
    wall: [],
    deadReserve: DEAD_WALL,
    hands: [[], [], [], []],
    melds: [[], [], [], []],
    rivers: [[], [], [], []],
    flowers: [[], [], [], []],
    currentTurn: 0,
    phase: "idle",
    drawnTileId: null,
    kongDraw: false,
    drewLastLive: false,
    lastDiscard: null,
    pending: null,
    settlement: null,
    dice: [1, 1, 1],
    log: [],
    eventSeq: 0,
    dealerStreak: rules.dealerStreak || 0,
  };
}

export function beginRound(state, random = Math.random) {
  const deck = shuffle(createDeck(state.rules.includeFlowers), random);
  const dealt = dealHands(deck);
  state.wall = dealt.wall;
  state.deadReserve = DEAD_WALL;
  state.hands = dealt.hands;
  state.melds = [[], [], [], []];
  state.rivers = [[], [], [], []];
  state.flowers = [[], [], [], []];
  state.currentTurn = state.dealerSeat;
  state.phase = "dice";
  state.drawnTileId = null;
  state.kongDraw = false;
  state.drewLastLive = false;
  state.lastDiscard = null;
  state.pending = null;
  state.settlement = null;
  state.log = [];
  state.dice = [1, 2, 3].map(() => 1 + Math.floor(random() * 6));
  pushLog(state, { type: "dice", dice: state.dice.slice() });
  // 起手摸到花就翻開，再由牆尾補回數字／字牌。花牌唔會留喺手牌。
  replaceDealtFlowers(state);
  return state;
}

function replaceDealtFlowers(state) {
  for (let seat = 0; seat < 4; seat += 1) {
    let guard = 0;
    while (guard < 16) {
      guard += 1;
      const index = state.hands[seat].findIndex((tile) => isFlower(tile));
      if (index < 0) break;
      const flower = state.hands[seat].splice(index, 1)[0];
      state.flowers[seat].push(flower);
      pushLog(state, { type: "flower", seat, tile: tileCode(flower), label: tileLabel(flower) });
      const replacement = takeFromWall(state, true);
      if (!replacement) {
        declareDraw(state);
        return;
      }
      state.hands[seat].push(replacement);
    }
    sortHand(state.hands[seat]);
  }
}

/** 骰仔動畫完結先摸莊家第一隻。 */
export function finishDice(state) {
  if (state.phase !== "dice") return state;
  return drawTo(state, state.dealerSeat, false);
}

function drawTo(state, seat, fromBack) {
  let tile = takeFromWall(state, fromBack);
  if (!tile) return declareDraw(state);
  let guard = 0;
  while (isFlower(tile) && guard < 16) {
    guard += 1;
    state.flowers[seat].push(tile);
    pushLog(state, { type: "flower", seat, tile: tileCode(tile), label: tileLabel(tile) });
    tile = takeFromWall(state, true);
    if (!tile) return declareDraw(state);
  }
  state.hands[seat].push(tile);
  state.currentTurn = seat;
  state.drawnTileId = tile.id;
  state.kongDraw = fromBack;
  state.drewLastLive = !fromBack && liveCount(state.wall, state.deadReserve) === 0;
  state.phase = "discard";
  state.pending = null;
  pushLog(state, { type: "draw", seat, fromBack });
  return state;
}

export function legalSelfActions(state, seat) {
  const none = {
    canWin: false,
    winBlocked: false,
    totalFan: 0,
    patternName: "",
    breakdown: [],
    concealedKongs: [],
    addedKongs: [],
    canDiscard: false,
  };
  if (state.phase !== "discard" || state.currentTurn !== seat || state.settlement) return none;
  const hand = state.hands[seat];
  if (isPaoMaZai(state.rules)) {
    const win = checkPaoMaZaiWin(hand, state.melds[seat]);
    return {
      canWin: win,
      winBlocked: false,
      totalFan: 0,
      patternName: win ? "推倒胡" : "",
      breakdown: [],
      concealedKongs: concealedKongOptions(hand),
      addedKongs: addedKongOptions(hand, state.melds[seat]),
      canDiscard: true,
    };
  }
  const fan = calculateFan(fanContext(state, seat, hand, {
    isSelfDraw: true,
    isKongDraw: state.kongDraw,
    isLastLiveTile: state.drewLastLive && !state.kongDraw,
  }));
  const score = calculateScore(fan.totalFan, true, seat === state.dealerSeat, state.rules);
  return {
    canWin: !!(fan.win && score.legal),
    winBlocked: !!(fan.win && !score.legal),
    totalFan: fan.totalFan,
    patternName: fan.patternName,
    breakdown: fan.breakdown,
    concealedKongs: concealedKongOptions(hand),
    addedKongs: addedKongOptions(hand, state.melds[seat]),
    canDiscard: true,
  };
}

export function discardById(state, seat, tileId, opts = {}) {
  if (state.phase !== "discard" || state.currentTurn !== seat) {
    return { ok: false, reason: "而家唔係你出牌" };
  }
  const index = state.hands[seat].findIndex((item) => item.id === tileId);
  if (index < 0 || isFlower(state.hands[seat][index])) return { ok: false, reason: "搵唔到要打嘅牌" };
  const tile = state.hands[seat].splice(index, 1)[0];
  sortHand(state.hands[seat]);
  state.rivers[seat].push(tile);
  state.lastDiscard = { seat, tile };
  state.drawnTileId = null;
  state.phase = "claim";
  pushLog(state, { type: "discard", seat, tile: tileCode(tile), label: tileLabel(tile) });
  state.pending = {
    kind: "discard",
    tile,
    fromSeat: seat,
    meldIndex: null,
    claims: buildClaims(state, seat, tile, "discard"),
  };
  autoPassInertClaims(state);
  // defer：等畫面顯示棄牌／考慮窗，先唔即刻過牌同埋摸牌。
  if (!opts.defer) resolveClaims(state);
  return { ok: true };
}

function buildClaims(state, fromSeat, tile, kind) {
  const claims = [];
  for (let step = 1; step <= 3; step += 1) {
    const seat = (fromSeat + step) % 4;
    const hand = state.hands[seat];
    const trial = hand.concat([tile]);
    const fan = calculateFan(fanContext(state, seat, trial, {
      isSelfDraw: false,
      isRobKong: kind === "rob",
      isKongDraw: false,
      isLastLiveTile: kind === "discard" && state.drewLastLive && !state.kongDraw,
    }));
    const score = calculateScore(fan.totalFan, false, seat === state.dealerSeat, state.rules);
    const allowChi = !isPaoMaZai(state.rules);
    const chiCombos = allowChi && kind === "discard" && step === 1 ? chiCombinations(hand, tile) : [];
    const actions = [];
    if (isPaoMaZai(state.rules)) {
      const canHu = checkPaoMaZaiWin(trial, state.melds[seat]);
      const allowDiscardWin = state.rules.winMode !== "selfdraw";
      if (canHu && (kind === "rob" || allowDiscardWin)) actions.push("win");
    } else {
      if (fan.win && score.legal) actions.push("win");
      else if (fan.win) actions.push("win-low");
    }
    if (kind === "discard") {
      if (canMingKong(hand, tile)) actions.push("kong");
      if (canPong(hand, tile)) actions.push("pong");
      if (chiCombos.length) actions.push("chi");
    }
    claims.push({
      seat,
      actions,
      chiCombos,
      totalFan: fan.win ? fan.totalFan : 0,
      patternName: fan.patternName || "",
      response: null,
    });
  }
  return claims;
}

export function openClaims(state) {
  if (!state.pending) return [];
  return state.pending.claims.filter((claim) => claim.response == null);
}

/** 呢個座位有嘢要自己決定：上／碰／開槓／食糊，或者要睇「未夠番」。 */
export function claimIsActionable(claim) {
  if (!claim) return false;
  return claim.actions.some((action) => (
    action === "win" || action === "kong" || action === "pong" || action === "chi" || action === "win-low"
  ));
}

export function actionableOpenClaims(state) {
  return openClaims(state).filter(claimIsActionable);
}

/** 冇得上／碰／槓／食糊（亦唔係未夠番提示）嘅座位即刻當過，但唔會結束考慮窗。 */
export function autoPassInertClaims(state) {
  if (!state.pending) return state;
  for (const claim of state.pending.claims) {
    if (!claim.response && !claimIsActionable(claim)) {
      claim.response = { action: "pass" };
    }
  }
  return state;
}

export function answerClaim(state, seat, response, opts = {}) {
  const claim = state.pending && state.pending.claims.find((item) => item.seat === seat);
  if (!claim || claim.response) return { ok: false, reason: "冇呢個回應" };
  const action = response.action;
  if (action !== "pass" && !claim.actions.includes(action)) {
    return { ok: false, reason: action === "win" ? "未夠番" : "唔可以咁樣食" };
  }
  if (action === "chi") {
    const combo = response.combo;
    const ok = claim.chiCombos.some((item) => item.tiles.every((tile, index) => tile.id === combo.tiles[index].id));
    if (!ok) return { ok: false, reason: "上牌組合唔啱" };
  }
  claim.response = response;
  // defer：等晒 20 秒考慮窗（或所有人都答咗）先一齊結算，避免下家提早摸牌。
  if (!opts.defer) resolveClaims(state);
  return { ok: true };
}

function actionRank(action) {
  if (action === "win") return 3;
  if (action === "kong" || action === "pong") return 2;
  if (action === "chi") return 1;
  return 0;
}

/**
 * 由近到遠處理回應。
 * 未回應但已經唔會改變結果嘅座位會自動過（例如前面已經有人食糊）。
 * 未夠番會停低等玩家自己撳「過」，等畫面顯示到「未夠番」。
 */
export function resolveClaims(state, opts = {}) {
  if (!state.pending || state.phase === "settlement") return state;
  if (opts.forcePass) {
    for (const claim of state.pending.claims) {
      if (!claim.response) claim.response = { action: "pass" };
    }
    finalizeClaims(state);
    return state;
  }
  let best = 0;
  for (const claim of state.pending.claims) {
    if (claim.response) {
      best = Math.max(best, actionRank(claim.response.action));
      continue;
    }
    const possible = claim.actions.reduce((max, action) => Math.max(max, actionRank(action)), 0);
    const showShort = claim.actions.includes("win-low") && best === 0 && possible === 0;
    if (possible > best || showShort) return state;
    claim.response = { action: "pass" };
  }
  finalizeClaims(state);
  return state;
}

function finalizeClaims(state) {
  const claims = state.pending.claims;
  const chosen = (action) => claims.find((claim) => claim.response && claim.response.action === action);
  const win = chosen("win");
  if (win) return applyWin(state, win.seat, false);
  const kong = chosen("kong");
  if (kong) return applyMingKong(state, kong.seat);
  const pong = chosen("pong");
  if (pong) return applyExposedMeld(state, pong.seat, "pong", 2);
  const chi = chosen("chi");
  if (chi) return applyChi(state, chi.seat, chi.response.combo);
  if (state.pending.kind === "rob") return finishAddedKong(state);
  return advanceAndDraw(state);
}

function takeDiscardOffRiver(state) {
  const from = state.pending.fromSeat;
  const river = state.rivers[from];
  const tile = state.pending.tile;
  const index = river.findIndex((item) => item.id === tile.id);
  if (index >= 0) river.splice(index, 1);
  return tile;
}

function applyKongPayout(state, kind, kongSeat, fromSeat = null) {
  if (!isPaoMaZai(state.rules)) return null;
  const base = state.rules.baseScore || PAOMAZI_BASE;
  const deltas = [0, 0, 0, 0];
  let note = "";
  if (kind === "ming") {
    // 明槓（點槓）：打出者一家即時畀 2 倍底分。
    const pay = base * 2;
    if (fromSeat == null || fromSeat === kongSeat) return null;
    deltas[fromSeat] -= pay;
    deltas[kongSeat] += pay;
    note = `明槓：打出者畀 ${pay} 分`;
  } else if (kind === "added") {
    // 補槓（加槓）：三家各畀 1 倍底分。
    const pay = base;
    for (let seat = 0; seat < 4; seat += 1) {
      if (seat === kongSeat) continue;
      deltas[seat] -= pay;
      deltas[kongSeat] += pay;
    }
    note = `補槓：三家各畀 ${pay} 分`;
  } else if (kind === "concealed") {
    // 暗槓：三家各畀 2 倍底分。
    const pay = base * 2;
    for (let seat = 0; seat < 4; seat += 1) {
      if (seat === kongSeat) continue;
      deltas[seat] -= pay;
      deltas[kongSeat] += pay;
    }
    note = `暗槓：三家各畀 ${pay} 分`;
  } else {
    return null;
  }
  deltas.forEach((delta, seat) => {
    state.scores[seat] += delta;
  });
  state.lastPayout = { kind, kongSeat, fromSeat, deltas: deltas.slice(), note };
  pushLog(state, {
    type: "kong_payout",
    kind,
    seat: kongSeat,
    fromSeat,
    deltas: deltas.slice(),
    note,
  });
  return state.lastPayout;
}

function applyExposedMeld(state, seat, type, removeCount) {
  const tile = takeDiscardOffRiver(state);
  const taken = [];
  for (let i = 0; i < removeCount; i += 1) {
    const index = state.hands[seat].findIndex((item) => sameKind(item, tile));
    if (index < 0) return { ok: false, reason: "手牌唔夠碰" };
    taken.push(state.hands[seat].splice(index, 1)[0]);
  }
  const tiles = sortHand([tile, ...taken]);
  state.melds[seat].push({ type, tiles, concealed: false, added: false });
  pushLog(state, { type, seat, tiles: tiles.map(tileCode), labels: tiles.map(tileLabel) });
  afterMeld(state, seat, type === "kong");
  return state;
}

function applyMingKong(state, seat) {
  const fromSeat = state.pending ? state.pending.fromSeat : null;
  const result = applyExposedMeld(state, seat, "kong", 3);
  applyKongPayout(state, "ming", seat, fromSeat);
  return result;
}

function applyChi(state, seat, combo) {
  const tile = takeDiscardOffRiver(state);
  const taken = [];
  combo.tiles.forEach((need) => {
    const removed = removeById(state.hands[seat], need.id);
    if (removed) taken.push(removed);
  });
  if (taken.length !== 2) return { ok: false, reason: "上牌失敗" };
  const tiles = sortHand([tile, ...taken]);
  state.melds[seat].push({ type: "chi", tiles, concealed: false, added: false });
  pushLog(state, { type: "chi", seat, tiles: tiles.map(tileCode), labels: tiles.map(tileLabel) });
  afterMeld(state, seat, false);
  return state;
}

function afterMeld(state, seat, replacement) {
  state.currentTurn = seat;
  state.lastDiscard = null;
  state.pending = null;
  state.drawnTileId = null;
  state.kongDraw = false;
  if (replacement) {
    drawTo(state, seat, true);
    return;
  }
  state.phase = "discard";
}

export function declareConcealedKong(state, seat, tileCodeWanted) {
  const actions = legalSelfActions(state, seat);
  const option = actions.concealedKongs.find((item) => item.code === tileCodeWanted);
  if (!option) return { ok: false, reason: "唔可以暗槓" };
  option.tiles.forEach((tile) => removeById(state.hands[seat], tile.id));
  const tiles = sortHand(option.tiles.slice());
  state.melds[seat].push({ type: "kong", tiles, concealed: true, added: false });
  pushLog(state, { type: "concealed_kong", seat, tiles: tiles.map(tileCode) });
  applyKongPayout(state, "concealed", seat);
  drawTo(state, seat, true);
  return { ok: true };
}

export function declareAddedKong(state, seat, code) {
  const actions = legalSelfActions(state, seat);
  const option = actions.addedKongs.find((item) => item.code === code);
  if (!option) return { ok: false, reason: "唔可以加槓" };
  state.phase = "rob";
  state.pending = {
    kind: "rob",
    tile: option.tile,
    fromSeat: seat,
    meldIndex: option.meldIndex,
    claims: buildClaims(state, seat, option.tile, "rob"),
  };
  pushLog(state, { type: "added_kong_offer", seat, tile: code, label: tileLabel(option.tile) });
  resolveClaims(state);
  return { ok: true };
}

function finishAddedKong(state) {
  const { tile, fromSeat, meldIndex } = state.pending;
  const removed = removeById(state.hands[fromSeat], tile.id);
  if (!removed) return declareDraw(state);
  const meld = state.melds[fromSeat][meldIndex];
  meld.tiles = sortHand(meld.tiles.concat([removed]));
  meld.type = "kong";
  meld.added = true;
  meld.concealed = false;
  pushLog(state, { type: "added_kong", seat: fromSeat, tiles: meld.tiles.map(tileCode) });
  state.pending = null;
  applyKongPayout(state, "added", fromSeat);
  drawTo(state, fromSeat, true);
  return state;
}

export function declareSelfWin(state, seat) {
  const actions = legalSelfActions(state, seat);
  if (!actions.canWin) return { ok: false, reason: actions.winBlocked ? "未夠番" : "未食到" };
  return applyWin(state, seat, true);
}

function applyPaoMaZaiWin(state, seat, isSelfDraw, rob) {
  let winningTile = null;
  const payerSeat = !isSelfDraw && state.pending ? state.pending.fromSeat : null;
  if (!isSelfDraw) {
    winningTile = state.pending.tile;
    if (rob) {
      removeById(state.hands[state.pending.fromSeat], winningTile.id);
    } else {
      takeDiscardOffRiver(state);
    }
    state.hands[seat].push(winningTile);
  }
  if (!checkPaoMaZaiWin(state.hands[seat], state.melds[seat])) {
    return { ok: false, reason: "未食到" };
  }
  const horseTile = isSelfDraw ? flipHorseFromWall(state) : null;
  const horseHit = !!(horseTile && isWinnerHorse(horseTile, seat, state.dealerSeat));
  const scored = calculatePaoMaZaiScore({
    horseHit,
    isSelfDraw,
    isRobKong: rob,
    baseScore: state.rules.baseScore,
  });
  const deltas = paoMaZaiDeltas(seat, scored.unit, {
    isSelfDraw,
    isRobKong: rob,
    payerSeat,
  });
  deltas.forEach((delta, index) => {
    state.scores[index] += delta;
  });
  const horseLabel = horseTile ? tileLabel(horseTile) : (isSelfDraw ? "無（牌牆已空）" : "");
  const breakdown = [
    { name: "基本分", points: scored.baseScore, note: `底分 ${scored.baseScore} 分` },
  ];
  if (horseTile) {
    breakdown.push({
      name: horseHit ? "中馬" : "唔中馬",
      points: horseHit ? scored.baseScore : 0,
      note: horseHit
        ? `獎馬 ${horseLabel}，中咗，每份加 ${scored.baseScore} 分`
        : `獎馬 ${horseLabel}，唔中`,
    });
  }
  if (isSelfDraw) breakdown.push({ name: "自摸", points: 0, note: `三家各畀 ${scored.unit} 分` });
  else if (rob) breakdown.push({ name: "搶槓胡", points: 0, note: `開槓者包三家，共畀 ${scored.winnerGain} 分` });
  else breakdown.push({ name: "點炮", points: 0, note: `出銃者畀 ${scored.unit} 分` });
  state.settlement = {
    kind: "win",
    variant: VARIANT_PAOMAZI,
    winnerSeat: seat,
    isSelfDraw,
    isRobKong: rob,
    patternName: (isSelfDraw && horseTile) ? (horseHit ? "推倒胡 · 中馬" : "推倒胡 · 唔中馬") : "推倒胡",
    breakdown,
    rawFan: 0,
    scoredFan: 0,
    capped: false,
    payPerPlayer: scored.unit,
    winnerGain: scored.winnerGain,
    horseHit,
    horseTile: horseTile ? tileCode(horseTile) : null,
    horseLabel,
    unit: scored.unit,
    baseScore: scored.baseScore,
    deltas,
    scores: state.scores.slice(),
    hand: state.hands[seat].map(tileCode),
    melds: state.melds[seat].map((meld) => ({
      type: meld.type,
      concealed: meld.concealed,
      tiles: meld.tiles.map(tileCode),
    })),
  };
  state.phase = "settlement";
  state.pending = null;
  state.drawnTileId = null;
  pushLog(state, {
    type: isSelfDraw ? "self_draw" : (rob ? "rob_kong_win" : "win"),
    seat,
    patternName: state.settlement.patternName,
    horseHit,
    horseTile: state.settlement.horseTile,
    unit: scored.unit,
    winnerGain: scored.winnerGain,
  });
  return { ok: true };
}

function applyWin(state, seat, isSelfDraw) {
  const rob = !isSelfDraw && state.pending && state.pending.kind === "rob";
  if (isPaoMaZai(state.rules)) return applyPaoMaZaiWin(state, seat, isSelfDraw, rob);
  let winningTile = null;
  if (!isSelfDraw) {
    winningTile = rob ? state.pending.tile : state.pending.tile;
    if (rob) {
      removeById(state.hands[state.pending.fromSeat], winningTile.id);
    } else {
      takeDiscardOffRiver(state);
    }
    state.hands[seat].push(winningTile);
  }
  const fan = calculateFan(fanContext(state, seat, state.hands[seat], {
    isSelfDraw,
    isRobKong: rob,
    isKongDraw: isSelfDraw && state.kongDraw,
    isLastLiveTile: !rob && state.drewLastLive && !state.kongDraw,
  }));
  const score = calculateScore(fan.totalFan, isSelfDraw, seat === state.dealerSeat, state.rules);
  if (!score.legal) return { ok: false, reason: "未夠番" };
  const payerSeat = !isSelfDraw && state.pending ? state.pending.fromSeat : null;
  const deltas = scoreDeltas(seat, score.unit, {
    chongMode: state.rules.chongMode,
    isSelfDraw,
    isRobKong: rob,
    fromSeat: payerSeat,
  });
  deltas.forEach((delta, index) => {
    state.scores[index] += delta;
  });
  state.settlement = {
    kind: "win",
    winnerSeat: seat,
    isSelfDraw,
    isRobKong: rob,
    patternName: fan.patternName,
    breakdown: fan.breakdown,
    rawFan: score.rawFan,
    scoredFan: score.scoredFan,
    capped: score.capped,
    unit: score.unit,
    chongMode: normalizeChongMode(state.rules.chongMode),
    payPerPlayer: score.unit,
    winnerGain: deltas[seat],
    payerSeat,
    deltas,
    scores: state.scores.slice(),
    hand: state.hands[seat].map(tileCode),
    melds: state.melds[seat].map((meld) => ({
      type: meld.type,
      concealed: meld.concealed,
      tiles: meld.tiles.map(tileCode),
    })),
  };
  state.phase = "settlement";
  state.pending = null;
  state.drawnTileId = null;
  pushLog(state, {
    type: isSelfDraw ? "self_draw" : "win",
    seat,
    patternName: fan.patternName,
    rawFan: score.rawFan,
    scoredFan: score.scoredFan,
    capped: score.capped,
  });
  return { ok: true };
}

function kongPayoutSummary(state) {
  const events = (state.log || []).filter((event) => event.type === "kong_payout");
  const deltas = [0, 0, 0, 0];
  const breakdown = [];
  events.forEach((event) => {
    const row = event.deltas || [];
    row.forEach((delta, seat) => {
      deltas[seat] += delta || 0;
    });
    breakdown.push({
      name: event.kind === "ming" ? "明槓" : event.kind === "added" ? "補槓" : "暗槓",
      fan: 0,
      points: event.deltas ? event.deltas[event.seat] || 0 : 0,
      note: event.note || "",
    });
  });
  return { deltas, breakdown };
}

/** 牌牆摸完、無人食糊：流局。跑馬仔會帶出本局已即時計過嘅開槓分（不再重複加減）。 */
export function declareDraw(state) {
  const pao = isPaoMaZai(state.rules);
  const payout = pao ? kongPayoutSummary(state) : { deltas: [0, 0, 0, 0], breakdown: [] };
  state.phase = "settlement";
  state.pending = null;
  state.drawnTileId = null;
  state.settlement = {
    kind: "draw",
    variant: pao ? "paomazi" : (state.rules && state.rules.variant) || "hk",
    winnerSeat: null,
    deltas: payout.deltas.slice(),
    scores: state.scores.slice(),
    patternName: "流局",
    breakdown: payout.breakdown,
    rawFan: 0,
    scoredFan: 0,
    capped: false,
    winnerGain: 0,
  };
  pushLog(state, { type: "draw_game" });
  return state;
}

function advanceAndDraw(state) {
  const next = (state.currentTurn + 1) % 4;
  state.pending = null;
  state.lastDiscard = null;
  if (liveCount(state.wall, state.deadReserve) <= 0) return declareDraw(state);
  return drawTo(state, next, false);
}

export function prepareNextRound(state) {
  const winner = state.settlement && state.settlement.kind === "win" ? state.settlement.winnerSeat : null;
  const adv = advanceDealer(state, winner);
  state.dealerSeat = adv.dealerSeat;
  state.roundWind = adv.roundWind;
  state.roundNumber = adv.roundNumber;
  state.dealerStreak = adv.renchan ? (state.dealerStreak || 0) + 1 : 0;
  return state;
}

/** 流局結算先會公開四家閉口手牌；進行中同食糊結算都唔好把其他人手牌傳出畫面。 */
export function isDrawSettlement(state) {
  return !!(state && state.phase === "settlement" && state.settlement && state.settlement.kind === "draw");
}

export function revealedHandsFor(state) {
  if (!isDrawSettlement(state)) return null;
  return (state.hands || []).map((hand) => {
    const tiles = (hand || []).map((tile) => ({ ...tile }));
    sortHand(tiles);
    return tiles;
  });
}

/**
 * 只俾畫面用。其他座位得手牌張數，冇牌面；牌牆完全唔出現。
 * 離線局嘅完整手牌仍然喺 state 入面俾 AI 計，但唔經呢個函數出街。
 * 流局結算例外：畫面可以攞 revealedHands 公開四家剩低嘅閉口牌。
 */
export function viewFor(state, viewerSeat) {
  const mine = state.hands[viewerSeat] || [];
  return {
    mySeat: viewerSeat,
    dealerSeat: state.dealerSeat,
    roundWind: state.roundWind,
    roundNumber: state.roundNumber,
    rules: state.rules,
    scores: state.scores.slice(),
    currentTurn: state.currentTurn,
    phase: state.phase,
    dice: state.dice.slice(),
    tilesLeft: liveCount(state.wall, state.deadReserve),
    handCounts: state.hands.map((hand) => hand.length),
    myHand: mine.map((tile) => ({ ...tile })),
    drawnTileId: state.currentTurn === viewerSeat ? state.drawnTileId : null,
    revealedHands: revealedHandsFor(state),
    melds: state.melds.map((list) => list.map((meld) => ({
      type: meld.type,
      concealed: !!meld.concealed,
      added: !!meld.added,
      // 暗槓牌面要俾四家睇（畫面掀開三隻、合埋最右一隻）；流局先四隻都掀開。
      tiles: meld.tiles.map((tile) => ({ ...tile })),
    }))),
    rivers: state.rivers.map((river) => river.map((tile) => ({ ...tile }))),
    flowers: state.flowers.map((list) => list.map((tile) => ({ ...tile }))),
    lastDiscard: state.lastDiscard
      ? { seat: state.lastDiscard.seat, tile: { ...state.lastDiscard.tile } }
      : null,
    selfActions: legalSelfActions(state, viewerSeat),
    claim: claimView(state, viewerSeat),
    settlement: state.settlement ? { ...state.settlement, deltas: state.settlement.deltas.slice() } : null,
    eventSeq: state.eventSeq,
    log: state.log.slice(),
  };
}

function claimView(state, viewerSeat) {
  if (!state.pending) return null;
  const mine = state.pending.claims.find((claim) => claim.seat === viewerSeat && !claim.response);
  if (!mine) return null;
  return {
    kind: state.pending.kind,
    tile: { ...state.pending.tile },
    fromSeat: state.pending.fromSeat,
    actions: mine.actions.slice(),
    totalFan: mine.totalFan,
    patternName: mine.patternName,
    chiCombos: mine.chiCombos.map((combo) => ({
      label: combo.label,
      tiles: combo.tiles.map((tile) => ({ ...tile })),
    })),
  };
}

export function countTiles(state) {
  const meldCount = state.melds.reduce((sum, list) => sum + list.reduce((inner, meld) => inner + meld.tiles.length, 0), 0);
  const handCount = state.hands.reduce((sum, hand) => sum + hand.length, 0);
  const riverCount = state.rivers.reduce((sum, river) => sum + river.length, 0);
  const flowerCount = state.flowers.reduce((sum, list) => sum + list.length, 0);
  return state.wall.length + handCount + meldCount + riverCount + flowerCount;
}

const SUIT_CODES = ["w", "t", "s"].flatMap((suit) => Array.from({ length: 9 }, (_, i) => `${i + 1}${suit}`));
const HONOR_CODES = ["E", "S", "W", "N", "Z", "F", "B"];
const FLOWER_CODES = ["H1", "H2", "H3", "H4", "H5", "H6", "H7", "H8"];

function inventoryCodeOf(tile) {
  return typeof tile === "string" ? tile : tileCode(tile);
}

function pushInventoryTiles(counts, tiles) {
  (tiles || []).forEach((tile) => {
    if (!tile) return;
    const code = inventoryCodeOf(tile);
    counts[code] = (counts[code] || 0) + 1;
  });
}

/** 統計牆／手牌／副露／河牌／花牌每一種嘅實際隻數。 */
export function tileInventory(state) {
  const counts = {};
  pushInventoryTiles(counts, state.wall);
  (state.hands || []).forEach((hand) => pushInventoryTiles(counts, hand));
  (state.melds || []).forEach((list) => {
    (list || []).forEach((meld) => pushInventoryTiles(counts, meld.tiles));
  });
  (state.rivers || []).forEach((river) => pushInventoryTiles(counts, river));
  (state.flowers || []).forEach((list) => pushInventoryTiles(counts, list));
  return counts;
}

export function inventoryViolations(state, rules = state.rules || {}) {
  const includeFlowers = !!normalizeRules(rules).includeFlowers;
  const counts = tileInventory(state);
  const violations = [];
  const expect = (code, expected) => {
    const count = counts[code] || 0;
    if (count !== expected) violations.push({ code, count, expected });
  };
  SUIT_CODES.forEach((code) => expect(code, 4));
  HONOR_CODES.forEach((code) => expect(code, 4));
  FLOWER_CODES.forEach((code) => expect(code, includeFlowers ? 1 : 0));
  const extras = Object.keys(counts).filter((code) => !SUIT_CODES.includes(code) && !HONOR_CODES.includes(code) && !FLOWER_CODES.includes(code));
  extras.forEach((code) => violations.push({ code, count: counts[code], expected: 0 }));
  const total = Object.values(counts).reduce((sum, n) => sum + n, 0);
  const expectedTotal = includeFlowers ? 144 : 136;
  if (total !== expectedTotal) violations.push({ code: "*", count: total, expected: expectedTotal });
  return violations;
}

export function handFingerprint(hand) {
  return (hand || [])
    .map((tile) => `${tile.id}:${tileCode(tile)}`)
    .sort()
    .join(",");
}

/** 連莊：只有莊家食糊先連莊。流局必須過莊，由現任東家嘅下家擲骰做東。閒家食糊亦過莊；過完一圈先轉圈風。 */
export function advanceDealer(state, winnerSeat) {
  const dealerWon = winnerSeat != null && winnerSeat === state.dealerSeat;
  if (dealerWon) {
    return {
      dealerSeat: state.dealerSeat,
      roundWind: state.roundWind,
      roundNumber: state.roundNumber,
      renchan: true,
    };
  }
  const dealerSeat = (state.dealerSeat + 1) % 4;
  let roundWind = state.roundWind;
  let roundNumber = state.roundNumber;
  if (dealerSeat === 0) {
    roundWind = nextWind(state.roundWind);
    roundNumber += 1;
  }
  return { dealerSeat, roundWind, roundNumber, renchan: false };
}

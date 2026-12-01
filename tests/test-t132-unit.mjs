// t163 定稿包：點炮／搶槓胡斷言已改為新規則（無馬、+10／+30、pattern「推倒胡」）。
// 引擎由本包 ../js/mahjong_engine.js 載入。ai.js／ai_paomazi.js 唔喺呢個定稿包內（同 t161 一樣未改）；
// 喺倉根／測試替身目錄要有 js/ai.js 同 js/ai_paomazi.js。
import { writeFileSync, mkdirSync } from "fs";
import {
  createTable, beginRound, finishDice, discardById, answerClaim, resolveClaims,
  declareSelfWin, declareConcealedKong, declareAddedKong, legalSelfActions,
  openClaims, tilesFromCodes, parseCode, resetTileIds, tileCode, sortHand,
  createDeck, checkPaoMaZaiWin, isPaoMaZai, normalizeRules, horseOffset,
  horseSeat, isWinnerHorse, calculatePaoMaZaiScore, paoMaZaiDeltas,
  canPong, chiCombinations, addedKongOptions,
} from "../js/mahjong_engine.js";
import { decideClaim as decideClaimHk, decideSelfTurn as decideSelfTurnHk } from "../js/ai.js";
import { decideClaimPao, decideSelfTurnPao, pickDiscardPao } from "../js/ai_paomazi.js";

const results = [];
function ok(name, cond, info) {
  results.push({ name, ok: !!cond, info: info || "" });
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${info ? " — " + JSON.stringify(info) : ""}`);
}

function hand(codes) {
  return tilesFromCodes(codes);
}

function paoTable() {
  resetTileIds(1);
  const state = createTable({ variant: "paomazi", winMode: "both" }, [1000, 1000, 1000, 1000]);
  state.phase = "discard";
  state.currentTurn = 0;
  state.dealerSeat = 0;
  state.wall = [];
  state.deadReserve = 0;
  state.hands = [[], [], [], []];
  state.melds = [[], [], [], []];
  state.rivers = [[], [], [], []];
  state.flowers = [[], [], [], []];
  return state;
}

// ---- rules / deck ----
{
  const rules = normalizeRules({ variant: "paomazi", winMode: "selfdraw" });
  ok("normalize paomazi: no flowers, minFan 0", rules.includeFlowers === false && rules.minFan === 0 && rules.variant === "paomazi" && rules.winMode === "selfdraw");
  const hk = normalizeRules({ minFan: 2, maxFan: 8, includeFlowers: true });
  ok("normalize hk unchanged", hk.variant === "hk" && hk.minFan === 2 && hk.maxFan === 8 && hk.includeFlowers === true);
  ok("isPaoMaZai", isPaoMaZai(rules) && !isPaoMaZai(hk));
}

{
  resetTileIds(1);
  const deck = createDeck(false);
  ok("136 tiles, no flowers", deck.length === 136 && deck.every((t) => t.suit !== "flower"));
  resetTileIds(1);
  const withH = createDeck(true);
  ok("HK with flowers still 144", withH.length === 144);
}

// ---- 雞糊 / no chi ----
{
  const codes = ["1w","2w","3w","4w","5w","6w","7w","8w","9w","1t","2t","3t","E","E"];
  ok("chicken hand can win", checkPaoMaZaiWin(hand(codes), []));
  const almost = ["1w","2w","3w","4w","5w","6w","7w","8w","9w","1t","2t","4t","E","E"];
  ok("non-winning hand cannot", !checkPaoMaZaiWin(hand(almost), []));
}

{
  const state = paoTable();
  state.hands[1] = hand(["1w","3w","5w","5w","7t","8t","9t","1s","2s","3s","E","S","W"]);
  state.currentTurn = 0;
  state.phase = "discard";
  state.hands[0] = hand(["1w","1w","1w","4t","5t","6t","7s","8s","9s","Z","Z","B","B","2w"]);
  const res = discardById(state, 0, state.hands[0].find((t) => tileCode(t) === "2w").id, { defer: true });
  ok("discard ok", res.ok);
  const claims = state.pending && state.pending.claims;
  const chiOn = claims && claims.some((c) => c.actions.includes("chi") || (c.chiCombos && c.chiCombos.length));
  ok("paomazi claims have no 上", !chiOn, { actions: claims && claims.map((c) => c.actions) });
}

{
  const hk = createTable({ minFan: 0, includeFlowers: false }, [1000,1000,1000,1000]);
  // chi still exists as a function for HK
  const combos = chiCombinations(hand(["2w","3w","5w","5w"]), parseCode("1w"));
  ok("chi helper still works for HK tiles", combos.length > 0);
}

// ---- horse mapping ----
{
  ok("1/5/9/東/中 → offset 0", [horseOffset("1w"), horseOffset("5t"), horseOffset("9s"), horseOffset("E"), horseOffset("Z")].every((n) => n === 0));
  ok("2/6/南/發 → offset 1", [horseOffset("2w"), horseOffset("6t"), horseOffset("S"), horseOffset("F")].every((n) => n === 1));
  ok("3/7/西/白 → offset 2", [horseOffset("3w"), horseOffset("7t"), horseOffset("W"), horseOffset("B")].every((n) => n === 2));
  ok("4/8/北 → offset 3", [horseOffset("4w"), horseOffset("8t"), horseOffset("N")].every((n) => n === 3));
  ok("winner horse: dealer hits 5筒", isWinnerHorse(parseCode("5t"), 0, 0));
  ok("winner horse: seat 1 hits 南", isWinnerHorse(parseCode("S"), 1, 0));
  ok("winner horse: seat 2 misses 東", !isWinnerHorse(parseCode("E"), 2, 0));
}

// ---- win scoring: 1 horse, hit / miss ----
{
  const miss = calculatePaoMaZaiScore({ horseHit: false, isSelfDraw: true });
  ok("self-draw miss unit 10 gain 30", miss.unit === 10 && miss.winnerGain === 30);
  const hit = calculatePaoMaZaiScore({ horseHit: true, isSelfDraw: true });
  ok("self-draw hit unit 20 gain 60", hit.unit === 20 && hit.winnerGain === 60);
  const dmiss = calculatePaoMaZaiScore({ horseHit: false, isSelfDraw: false });
  ok("discard miss unit 10 gain 10", dmiss.unit === 10 && dmiss.winnerGain === 10);
  const dhit = calculatePaoMaZaiScore({ horseHit: true, isSelfDraw: false });
  ok("discard hit unit 20 gain 20", dhit.unit === 20 && dhit.winnerGain === 20);
  const robHit = calculatePaoMaZaiScore({ horseHit: true, isRobKong: true });
  ok("rob hit gain 60", robHit.winnerGain === 60);
  const robD = paoMaZaiDeltas(2, 20, { isRobKong: true, payerSeat: 1 });
  ok("rob deltas: winner +60, kong player -60, others 0",
    robD[2] === 60 && robD[1] === -60 && robD[0] === 0 && robD[3] === 0);
  const sd = paoMaZaiDeltas(0, 20, { isSelfDraw: true });
  ok("self-draw hit deltas +60/-20/-20/-20", sd[0] === 60 && sd[1] === -20 && sd[2] === -20 && sd[3] === -20);
  const dc = paoMaZaiDeltas(0, 10, { isSelfDraw: false, payerSeat: 3 });
  ok("discard miss deltas +10 from discarder", dc[0] === 10 && dc[3] === -10 && dc[1] === 0 && dc[2] === 0);
}

{
  // Full applyWin self-draw with horse hit (1筒, dealer)
  const state = paoTable();
  state.hands[0] = hand(["1w","2w","3w","4w","5w","6w","7w","8w","9w","1t","2t","3t","E","E"]);
  state.wall = [parseCode("1s"), parseCode("5t")]; // tail is 5t → dealer horse
  const r = declareSelfWin(state, 0);
  ok("self-draw apply ok", r.ok);
  ok("one horse flipped", state.settlement.horseTile === "5t" && state.settlement.horseHit === true, state.settlement);
  ok("self-draw mid horse scores +60/-20", state.settlement.winnerGain === 60 && state.settlement.deltas[0] === 60 && state.settlement.deltas[1] === -20);
  ok("settlement uses 分 fields not 籌碼", !JSON.stringify(state.settlement).includes("籌碼") && !JSON.stringify(state.settlement).includes("現金"));
}

{
  const state = paoTable();
  state.hands[0] = hand(["1w","2w","3w","4w","5w","6w","7w","8w","9w","1t","2t","3t","E","E"]);
  state.wall = [parseCode("2s")]; // 2 → 下家馬, dealer misses
  declareSelfWin(state, 0);
  ok("self-draw miss horse +30/-10", state.settlement.horseHit === false && state.settlement.winnerGain === 30 && state.settlement.deltas[1] === -10);
}

{
  // Discard win, horse hit. Winner seat 1, discarder 0, horse 6筒 (下家)
  const state = paoTable();
  state.hands[1] = hand(["1w","2w","3w","4w","5w","6w","7w","8w","9w","1t","2t","3t","E"]);
  state.hands[0] = hand(["9s","8s","7s","1s","2s","3s","4t","5t","6t","F","F","B","B","6s"]);
  state.wall = [parseCode("6t")];
  const tile = state.hands[0].find((x) => tileCode(x) === "E") || null;
  // discarder plays E, seat 1 can win
  // actually seat 1 needs E for the pair. Put E in seat 0 to discard.
  // rebuild
}
{
  const state = paoTable();
  state.hands[1] = hand(["1w","2w","3w","4w","5w","6w","7w","8w","9w","1t","2t","3t","E"]);
  state.hands[0] = hand(["9s","8s","7s","1s","2s","3s","4s","5s","6s","F","F","B","B","E"]);
  state.wall = [parseCode("S")]; // 南 → 下家, winner seat 1 hits
  const id = state.hands[0].find((x) => tileCode(x) === "E").id;
  discardById(state, 0, id, { defer: true });
  const claim = state.pending.claims.find((c) => c.seat === 1);
  ok("discard offers win to seat 1", claim && claim.actions.includes("win"));
  answerClaim(state, 1, { action: "win" }, { defer: true });
  resolveClaims(state);
  ok("discard win no horse: +10 from discarder only, wall kept, pattern 推倒胡",
    state.settlement && state.settlement.horseHit === false && !state.settlement.horseTile
    && state.settlement.patternName === "推倒胡"
    && state.settlement.deltas[1] === 10 && state.settlement.deltas[0] === -10 && state.settlement.deltas[2] === 0
    && state.wall.length === 1,
    state.settlement);
}

// ---- 只能自摸 cannot 點炮 ----
{
  const state = paoTable();
  state.rules.winMode = "selfdraw";
  state.hands[1] = hand(["1w","2w","3w","4w","5w","6w","7w","8w","9w","1t","2t","3t","E"]);
  state.hands[0] = hand(["9s","8s","7s","1s","2s","3s","4s","5s","6s","F","F","B","B","E"]);
  state.wall = [parseCode("1s")];
  const id = state.hands[0].find((x) => tileCode(x) === "E").id;
  discardById(state, 0, id, { defer: true });
  const claim = state.pending.claims.find((c) => c.seat === 1);
  ok("selfdraw-only: no discard win", claim && !claim.actions.includes("win"), claim);
}

// ---- 三種槓即時分 ----
{
  const state = paoTable();
  // seat 0 has 3 白板, seat 1 discards B
  state.hands[0] = hand(["B","B","B","1w","2w","3w","4t","5t","6t","7s","8s","9s","E"]);
  state.hands[1] = hand(["1s","2s","3s","4s","5s","6s","7t","8t","9t","F","F","Z","Z","B"]);
  state.currentTurn = 1;
  const id = state.hands[1].find((x) => tileCode(x) === "B").id;
  discardById(state, 1, id, { defer: true });
  answerClaim(state, 0, { action: "kong" }, { defer: true });
  resolveClaims(state);
  const ev = state.log.find((e) => e.type === "kong_payout");
  ok("ming kong: discarder pays 20", ev && ev.kind === "ming" && ev.deltas[1] === -20 && ev.deltas[0] === 20, ev);
  ok("ming kong scores applied", state.scores[0] === 1020 && state.scores[1] === 980);
  ok("payout note uses 分", ev && ev.note.includes("分") && !ev.note.includes("籌碼"));
}

{
  const state = paoTable();
  // concealed kong: seat 0 in discard phase with 4 東 in 14-tile hand
  state.hands[0] = hand(["E","E","E","E","1w","2w","3w","4t","5t","6t","7s","8s","9s","Z"]);
  state.currentTurn = 0;
  state.phase = "discard";
  const r = declareConcealedKong(state, 0, "E");
  ok("concealed kong ok", r.ok);
  const ev = state.log.find((e) => e.type === "kong_payout");
  ok("concealed kong: each of 3 pays 20, winner +60", ev && ev.kind === "concealed" && ev.deltas[0] === 60 && ev.deltas[1] === -20 && ev.deltas[2] === -20 && ev.deltas[3] === -20, ev);
}

{
  const state = paoTable();
  // added kong: already ponged 5w, draws 5w
  state.hands[0] = hand(["5w","1w","2w","3w","4t","5t","6t","7s","8s","9s","E","E","Z","Z"]);
  state.melds[0] = [{ type: "pong", tiles: tilesFromCodes(["5w","5w","5w"]), concealed: false, added: false }];
  // wait, that's 3 more 5w plus 1 in hand = 4, but we already used 3 in meld. hand should have 1 5w only. And 13+meld? After pong, hand has 11 + draw 1 = 12? 
  // After a pong, 13-2=11 in hand, not yet drawn extra. Added kong is on self turn after drawing the 4th. 
  // legalSelfActions needs phase discard, 14 tiles total equivalent: 11 in hand + 3 meld... actually hand length after pong before discard is 11. After drawing next turn it would be 12? 
  // Standard: start 13, pong takes 2 from hand + 1 discard = 3 meld, 11 in hand, then you discard. Next time you draw to 12. When you draw the 4th, hand is 12 including the 5w, plus 3 pong.
  // legalSelfActions addedKongOptions looks at hand + pong melds.
  // After pong you must discard immediately (11 tiles). So added kong happens after a later draw (12 tiles in hand).
  // Let me check addedKongOptions.
}

{
  const state = paoTable();
  // 11 tiles + 1 drawn 5w = 12, plus pong of 5w
  state.hands[0] = hand(["5w","1w","2w","3w","4t","5t","6t","7s","8s","9s","E","Z"]);
  state.melds[0] = [{ type: "pong", tiles: tilesFromCodes(["5w","5w","5w"]), concealed: false, added: false }];
  state.currentTurn = 0;
  state.phase = "discard";
  const opts = addedKongOptions(state.hands[0], state.melds[0]);
  ok("added kong option present", opts.length === 1 && opts[0].code === "5w", opts);
  const r = declareAddedKong(state, 0, "5w");
  ok("added kong declared", r.ok);
  // nobody robs (no one can win on 5w)
  if (state.phase === "rob" || state.pending) {
    resolveClaims(state, { forcePass: true });
  }
  const ev = state.log.find((e) => e.type === "kong_payout");
  ok("added kong: each of 3 pays 10, +30", ev && ev.kind === "added" && ev.deltas[0] === 30 && ev.deltas[1] === -10 && ev.deltas[2] === -10 && ev.deltas[3] === -10, ev);
}

// ---- 搶槓胡包三家 ----
{
  const state = paoTable();
  // Seat 0 adds kong 5w; seat 1 is waiting on 5w
  state.hands[0] = hand(["5w","1w","2w","3w","4t","5t","6t","7s","8s","9s","E","Z"]);
  state.melds[0] = [{ type: "pong", tiles: tilesFromCodes(["5w","5w","5w"]), concealed: false, added: false }];
  state.hands[1] = hand(["4w","6w","1t","2t","3t","7t","8t","9t","1s","2s","3s","S","S"]); // 456 wait 5w? 4w+6w is kanchan 5w, plus 123t 789t 123s SS = 2+3+3+3+2=13. Yes waits 5w.
  state.currentTurn = 0;
  state.phase = "discard";
  state.wall = [parseCode("Z")]; // horse: 中 → dealer, winner is seat 1, miss? 中 is dealer (seat 0). Winner seat 1 does not hit.
  // For testing 包三家 with horse: put 南 at tail so seat 1 hits.
  state.wall = [parseCode("S")];
  declareAddedKong(state, 0, "5w");
  const claim = (state.pending && state.pending.claims || []).find((c) => c.seat === 1);
  ok("rob kong offered to waiting seat", claim && claim.actions.includes("win"), claim);
  if (claim) answerClaim(state, 1, { action: "win" }, { defer: true });
  resolveClaims(state);
  ok("rob kong win by seat 1", state.settlement && state.settlement.isRobKong && state.settlement.winnerSeat === 1, state.settlement);
  ok("rob kong no horse, opener pays 30, others 0, wall kept, pattern 推倒胡",
    state.settlement && state.settlement.horseHit === false && !state.settlement.horseTile
    && state.settlement.patternName === "推倒胡"
    && state.settlement.deltas[1] === 30 && state.settlement.deltas[0] === -30 && state.settlement.deltas[2] === 0 && state.settlement.deltas[3] === 0
    && state.wall.length === 1,
    state.settlement);
  ok("no added-kong payout when robbed", !state.log.some((e) => e.type === "kong_payout"));
}

// ---- AI never chis ----
{
  const handTiles = hand(["2w","3w","5w","5w","7t","8t","9t","1s","2s","3s","E","S","W"]);
  const decision = decideClaimPao({
    rules: { variant: "paomazi", winMode: "both" },
    level: "雀神",
    seat: 1,
    hand: handTiles,
    claim: {
      actions: ["chi", "pong"],
      chiCombos: [{ tiles: handTiles.slice(0, 2), label: "123" }],
      tile: parseCode("1w"),
    },
    random: () => 0,
  });
  ok("AI will not 上 in paomazi", decision.action !== "chi", decision);
}

{
  // 45667 example: 4w5w6w6w7w + 123t + 789s + EE
  const tiles = hand(["4w","5w","6w","6w","7w","1t","2t","3t","7s","8s","9s","E","E","9w"]);
  // 14 tiles? 5+3+3+2+1=14, the extra 9w is an isolated terminal, might be discarded instead.
  // Use no extra junk: the 14th is the drawn  — hand is exactly those 13 plus we need 14. 45667+123+789+EE = 13. Add a second copy? 
  // Make the 14th also in the group — it's already 13. For pickDiscard we need 14 tiles. Add nothing that is worse than 6? 
  // Use 4w5w6w6w7w 1t2t3t 7s8s9s E E and... if I add 3w that also forms. 
  // 13-tile complete shape except the 5-tile group: must discard from 45667. 14th tile could be a duplicate of a complete set which shouldn't be thrown first... 
  // I'll use exactly 14 by adding one more 2t (breaks 123? 1,2,2,3 still has 123 + extra 2). Extra 2t might be thrown.
  // Best: 4w5w6w6w7w 1t2t3t 7s8s9s E E  — that's 13. For 14-tile decide, the "drawn" is already in the 45667 (we drew a 6). So 14 tiles = 45667 (5) +123 (3) +789 (3) +EE (2) + ? 
  // 5+3+3+2=13. The example is a 13-tile waiting analysis? "打走 6萬 可以叫 3、8萬" is choosing which of the 5 to drop from a 14-tile hand that is 45667 + 8 complete tiles... 5+8=13. Hmm.
  // 14-tile: 4,5,6,6,7 + two chows + a pair + one extra mid? 
  // I'll add 8w: 4w5w6w6w7w8w is 456678, even more reason to drop extras.
  // Simplest clean 14: two chows, pair, and 45667 plus one completely isolated 2s (no 1s/3s). Isolated 2s should maybe be thrown first... that's not the test.
  // Force the "only reasonable discards are from 45667" by making everything else locked: 11t? can't.
  // Use three concealed pongs in melds + 45667 in hand (5) + one extra? Pongs are 3 sets, need pair too.
  // Hand 5 tiles (45667) + pair (EE) = 7, plus two pong melds = 7+6? Melds don't count in hand. 14 - 3*2 = 8 tiles in hand: 45667 + E? that's 6. 14-6=8, so 2 melds → hand should be 8 tiles. 45667+EEE? 
  // 2 melds → hand 8 for a complete 14? 8 + 2*3 = 14, no pair leftover if 45667 (5) + 3 = 8, e.g. 45667 + EEE or 45667+123.
  // Let's do 0 melds, 14 tiles: 123w already used. 
  // 4w5w6w6w7w 1t2t3t 7s8s9s Z Z N  — isolated N may be discarded first (isolated honor)!
  // That's the early-game rule: dump isolated honor. So the AI might discard N, not 6w.
  // To test the 45667 choice, the 14th tile must not be more dumpable than 6. So the 14th should be something we want to keep even more, which is impossible if 6 is the correct discard from a complete-ready hand.
  // Wait: if the hand is 13-tile tenpai already... no, 45667+two sets+pair is 13 tiles, already tenpai? 45667 as 5 tiles isn't a complete set+pair. 13 tiles with two sets (6) + pair (2) + 45667 (5) = 13. Shanten: the 5 tiles need to become 1 set + 1 tile discarded? 5 tiles → discard 1 → 4 tiles = 1 set + pair? or 1 set + 1 wait.
  // 45667 discard 6 → 4567, which with the existing pair EE is: 45 + 67 two ryanmen, waiting 3,8. The two chows are complete. Yes 13-tile tenpai. For 14-tile we have drawn one more tile.
  // If we just drew e.g. 2w, then we have 14 and should discard 2w or 6w? 2w is isolated... 2w can form with 4? no. Dump 2w.
  // If we just drew another 6? already have 66.
  // The decision "discard 6 not 4" is when choosing the tenpai wait from the 13-tile 45667 shape... actually from 14-tile if the 14th is one of 45667 itself (we started with 4567 + drew 6).
  // Starting 13: 4w5w6w7w + 123t + 789s + EE + 9w? messy.
  // 13-tile: 4,5,6,7,x + two sets + pair? 
  // I'll test pickDiscard on the 14-tile hand: 4w5w6w6w7w 1t2t3t 7s8s9s E E 5w (another 5). 455667? 
  // 4w 5w 6w 6w 7w 1t 2t 3t 7s 8s 9s E E 4t — 4t isolated?
  // Let me just compute which of {4w,6w} scores higher when those are the only candidates, by building hand 4w5w6w6w7w 1t2t3t 7s8s9s E E and temporarily testing explain scores.
  const base = ["4w","5w","6w","6w","7w","1t","2t","3t","7s","8s","9s","E","E"];
  const tiles14 = hand([...base, "4w"]); // 4465667 — not ideal
}

{
  const tiles = hand(["4w","5w","6w","6w","7w","1t","2t","3t","7s","8s","9s","E","E","3s"]);
  // 3s is isolated-ish (9s is in 789s, not 3s). Isolated 3s mid might still be kept? Mid isolated vs discarding 6 to tenpai.
  // After discarding 6w: 4w5w6w7w + 123t + 789s + EE + isolated 3s, shanten worse.
  // After discarding 3s: 45667 + two sets + pair, tenpai 3,8. That's clearly best.
  // This tests "get to the 3-8 wait" but by discarding 3s, not the 6. So not the example.
}

{
  // 14 tiles that are exactly 45667 + two complete sets + pair, meaning one of 45667 was the draw and the 13 already contained 4567 + sets + pair? That's 4+3+3+2=12, not 13.
  // 13 = 45667 (5) + two sets (6) + pair (2). The 14th is a drawn tile that is a 4, 5, 6, or 7 already in the group, OR we evaluate 13-tile? pickDiscard requires a tile to throw from the current 14.
  // Drawn tile is 4w (now 445667): still the example "don't throw 4 to call 6,7".
  // Hand: 4w4w5w6w6w7w + 123t + 789s + E  — that's 6+3+3+1=13. Need pair.
  // 4w5w6w6w7w +123t+789s+EE + 4w = 4w×2,5,6×2,7 + complete. pickDiscard should prefer 6w (or the extra 4w?). Extra 4w makes 445667.
  // Standard 45667 plus drawn 4 = 445667. Discard 6 → 44567. Discard 4 → 45667.
  // I'll just score 4w vs 6w on hand 4w5w6w6w7w +123t+789s+EE, plus a 2w that we'll ignore by checking relative scores of 4w and 6w via pick if I remove better dumps...
  // 14 隻：45667 + 兩組順 + 眼 + 孤張 9萬。雀神應打走 9萬，留 45667 聽牌面。
  const tiles = hand(["4w","5w","6w","6w","7w","1t","2t","3t","7s","8s","9s","E","E","9w"]);
  const picked = pickDiscardPao(tiles, { rules: { variant: "paomazi", winMode: "both" }, level: "雀神", seat: 0, rivers: [[],[],[],[]], melds: [[],[],[],[]], visit: 6, random: () => 0 });
  const code = tileCode(picked);
  ok("雀神早拆孤張么九，留 45667 中張搭", code === "9w", { code });

  // 比較：由 45667 + 兩順 + 眼 呢 13 隻入面，打走 6 嘅聽牌面多過打走 4（多飛優先）
  const thirteen = hand(["4w","5w","6w","6w","7w","1t","2t","3t","7s","8s","9s","E","E"]);
  function waitsIfDrop(drop) {
    let used = false;
    const rest = thirteen.filter((tile) => {
      if (!used && tileCode(tile) === drop) { used = true; return false; }
      return true;
    });
    const codes = ["1w","2w","3w","4w","5w","6w","7w","8w","9w","1t","2t","3t","4t","5t","6t","7t","8t","9t","1s","2s","3s","4s","5s","6s","7s","8s","9s","E","S","W","N","Z","F","B"];
    return codes.filter((c) => checkPaoMaZaiWin(rest.concat([parseCode(c)]), []));
  }
  const w6 = waitsIfDrop("6w");
  const w4 = waitsIfDrop("4w");
  ok("打走 6萬 嘅聽牌面不少過打走 4萬（多飛優先）", w6.length >= w4.length, { w6, w4 });
}

// HK AI unchanged: still can chi
{
  const handTiles = hand(["2w","3w","5t","5t","7t","8t","9t","1s","2s","3s","E","S","W"]);
  const decision = decideClaimHk({
    rules: { variant: "hk", minFan: 0 },
    level: "魚腩",
    seat: 1,
    hand: handTiles,
    claim: {
      actions: ["chi"],
      chiCombos: [{ tiles: handTiles.slice(0, 2), label: "123萬" }],
      tile: parseCode("1w"),
    },
    random: () => 0, // 魚腩 chi if random < 0.12 — 0 < 0.12 so it WOULD chi
  });
  ok("HK AI can still 上 (魚腩 with random 0)", decision.action === "chi", decision);
}

const outDir = "/workspace/mahjong-test-screenshots/t132";
mkdirSync(outDir, { recursive: true });
const failed = results.filter((r) => !r.ok);
writeFileSync(`${outDir}/unit-results.json`, JSON.stringify({ total: results.length, failed: failed.length, results }, null, 2));
console.log(`\nUNIT ${results.length - failed.length}/${results.length} passed, ${failed.length} failed`);
if (failed.length) process.exit(1);

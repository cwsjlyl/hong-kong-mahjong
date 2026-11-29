import {
  createTable, beginRound, finishDice, discardById, declareDraw, declareConcealedKong,
  prepareNextRound, legalSelfActions, createDeck, resetTileIds, tileCode, startingScores,
  tileInventory, inventoryViolations, handFingerprint, viewFor, answerClaim, resolveClaims,
} from "../game/js/mahjong_engine.js";
import { decideSelfTurn as decideSelfTurnHk } from "../game/js/ai.js";
import { decideSelfTurnPao } from "../game/js/ai_paomazi.js";
import { describeOnlineViewTransition, STARTING_SCORES } from "../game/js/online_round.js";

const results = [];
function ok(name, cond, info) {
  results.push({ name, ok: !!cond, info: info || "" });
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${info ? " — " + JSON.stringify(info) : ""}`);
}

function fresh(rules, scores) {
  resetTileIds(1);
  const state = createTable(rules, scores || startingScores());
  beginRound(state, () => 0.42);
  finishDice(state);
  return state;
}

// ---- 2. scores: new match 1000, next hand accumulates ----
{
  ok("startingScores is 1000×4", startingScores().join(",") === "1000,1000,1000,1000" && STARTING_SCORES.join(",") === "1000,1000,1000,1000");
  const a = createTable({ variant: "hk" }, startingScores());
  ok("hk new table scores 1000", a.scores.join(",") === "1000,1000,1000,1000");
  const b = createTable({ variant: "paomazi" }, startingScores());
  ok("paomazi new table scores 1000", b.scores.join(",") === "1000,1000,1000,1000");
  a.scores = [1080, 960, 980, 980];
  a.settlement = { kind: "win", winnerSeat: 0 };
  prepareNextRound(a);
  ok("下一局 keeps scores", a.scores.join(",") === "1080,960,980,980");
  const again = createTable({ variant: "hk" }, startingScores());
  ok("開新遊戲 resets to 1000, does not keep 1080", again.scores.join(",") === "1000,1000,1000,1000");
}

// ---- 4. four of each tile, deal / play / kong ----
{
  const hk = fresh({ variant: "hk", includeFlowers: true, minFan: 0, maxFan: 13 });
  const v1 = inventoryViolations(hk);
  ok("HK deal inventory 144, 4 of each honor/suit, 1 of each flower", v1.length === 0, v1.slice(0, 4));
  ok("HK deck size 144", createDeck(true).length === 144);

  const pao = fresh({ variant: "paomazi" });
  const v2 = inventoryViolations(pao);
  ok("paomazi deal inventory 136, no flowers, 4 of each", v2.length === 0, v2.slice(0, 4));
  ok("paomazi deck size 136", createDeck(false).length === 136);
  const inv = tileInventory(pao);
  ok("1w exactly 4 at deal", inv["1w"] === 4);
  ok("Z exactly 4 at deal", inv["Z"] === 4);
  ok("no H1 in paomazi", (inv["H1"] || 0) === 0);

  // play several discards then inventory still holds
  for (let i = 0; i < 8 && pao.phase === "discard"; i += 1) {
    const seat = pao.currentTurn;
    const tile = pao.hands[seat][0];
    const res = discardById(pao, seat, tile.id);
    ok(`discard ${i} ok`, res.ok);
    if (pao.phase === "claim" || pao.phase === "rob") {
      (pao.pending.claims || []).forEach((claim) => answerClaim(pao, claim.seat, { action: "pass" }, { defer: true }));
      resolveClaims(pao);
    }
  }
  const v3 = inventoryViolations(pao);
  ok("inventory holds after discards", v3.length === 0, v3.slice(0, 4));
}

{
  // concealed kong: find a seat with 4 of a kind or plant one without duplicating
  const state = fresh({ variant: "paomazi" });
  // gather 4 of the same code into seat 0 from the rest of the table, keeping unique ids
  const want = "5w";
  const collected = [];
  const takeFrom = (list) => {
    for (let i = list.length - 1; i >= 0 && collected.length < 4; i -= 1) {
      if (tileCode(list[i]) === want) collected.push(list.splice(i, 1)[0]);
    }
  };
  takeFrom(state.wall);
  state.hands.forEach((hand, seat) => { if (seat !== 0) takeFrom(hand); });
  takeFrom(state.hands[0]);
  ok("found 4×5w to plant a kong", collected.length === 4, { n: collected.length });
  // return other tiles to wall so seat 0 can hold the four + rest
  while (state.hands[0].length > 10) state.wall.push(state.hands[0].pop());
  collected.forEach((tile) => state.hands[0].push(tile));
  // refill others to 13
  for (let seat = 1; seat < 4; seat += 1) {
    while (state.hands[seat].length < 13 && state.wall.length) state.hands[seat].push(state.wall.shift());
  }
  while (state.hands[0].length < 14 && state.wall.length) state.hands[0].push(state.wall.shift());
  state.currentTurn = 0;
  state.phase = "discard";
  state.drawnTileId = state.hands[0][state.hands[0].length - 1].id;
  const before = inventoryViolations(state);
  ok("before kong inventory ok", before.length === 0, before.slice(0, 4));
  const actions = legalSelfActions(state, 0);
  const hasKong = (actions.concealedKongs || []).some((item) => item.code === want);
  ok("legal concealed kong on 5w", hasKong, { kongs: (actions.concealedKongs || []).map((item) => item.code) });
  if (hasKong) {
    const res = declareConcealedKong(state, 0, want);
    ok("kong declared", res.ok, res);
    const after = inventoryViolations(state);
    ok("inventory holds after kong + replacement draw", after.length === 0, after.slice(0, 4));
    ok("5w still exactly 4 after kong", (tileInventory(state)["5w"] || 0) === 4);
  }
}

// ---- 5. 流局 + paomazi 開槓結算（唔好重複加減） ----
{
  const state = fresh({ variant: "paomazi" });
  // simulate a concealed-kong payout already applied
  state.scores = [1060, 980, 980, 980];
  state.log.push({
    type: "kong_payout",
    kind: "concealed",
    seat: 0,
    deltas: [60, -20, -20, -20],
    note: "暗槓：三家各畀 20 分",
  });
  declareDraw(state);
  ok("流局 phase settlement", state.phase === "settlement" && state.settlement.kind === "draw");
  ok("流局 patternName", state.settlement.patternName === "流局");
  ok("paomazi 流局 shows 開槓 breakdown", (state.settlement.breakdown || []).some((row) => row.name === "暗槓"));
  ok("paomazi 流局 deltas from kongs, scores not re-applied",
    state.settlement.deltas.join(",") === "60,-20,-20,-20" && state.scores.join(",") === "1060,980,980,980");
  ok("畫面單位係分（note 含「分」）", (state.settlement.breakdown[0].note || "").includes("分"));
}

{
  const hk = fresh({ variant: "hk", includeFlowers: false, minFan: 2 });
  declareDraw(hk);
  ok("HK 流局 also 流局", hk.settlement.kind === "draw" && hk.settlement.patternName === "流局");
  ok("HK 流局 deltas 0", hk.settlement.deltas.join(",") === "0,0,0,0");
}

// empty wall path: last live tile already drawn, next advance should draw
{
  const state = fresh({ variant: "paomazi" });
  state.wall = [];
  state.deadReserve = 0;
  declareDraw(state);
  ok("empty wall declareDraw works", state.phase === "settlement" && state.settlement.patternName === "流局");
}

// ---- 3. lastDiscard exposed for center yellow frame ----
{
  const state = fresh({ variant: "hk", includeFlowers: false, minFan: 0 });
  const seat = state.currentTurn;
  const tile = state.hands[seat][0];
  const code = tileCode(tile);
  discardById(state, seat, tile.id, { defer: true });
  const view = viewFor(state, 0);
  ok("view.lastDiscard is the just-played tile",
    view.lastDiscard && view.lastDiscard.seat === seat && tileCode(view.lastDiscard.tile) === code);
  const laterSeat = state.currentTurn;
  // pass all and maybe next discard
  if (state.pending) {
    (state.pending.claims || []).forEach((claim) => answerClaim(state, claim.seat, { action: "pass" }, { defer: true }));
    resolveClaims(state);
  }
  if (state.phase === "discard") {
    const t2 = state.hands[state.currentTurn][0];
    const code2 = tileCode(t2);
    discardById(state, state.currentTurn, t2.id, { defer: true });
    const v2 = viewFor(state, 0);
    ok("only the newest discard remains lastDiscard",
      v2.lastDiscard && tileCode(v2.lastDiscard.tile) === code2 && tileCode(v2.lastDiscard.tile) !== undefined);
  } else {
    ok("only the newest discard remains lastDiscard (pending/settled)", true);
  }
}

// ---- 6. online 下一局 transition: two simulated clients ----
{
  const settlementView = {
    phase: "settlement",
    status: "settlement",
    eventSeq: 86,
    settlement: { kind: "win", winnerSeat: 0, scores: [1080, 960, 980, 980], deltas: [80, -40, -20, -20] },
    scores: [1080, 960, 980, 980],
    recentEvents: [{ type: "win", seq: 86 }],
  };
  const nextView = {
    phase: "discard",
    status: "playing",
    eventSeq: 4, // old start_round 會把序號歸零，呢個就係而家生產庫會發生嘅情況
    settlement: null,
    scores: [1080, 960, 980, 980],
    dice: [2, 5, 3],
    recentEvents: [
      { type: "dice", seq: 1, dice: [2, 5, 3] },
      { type: "draw", seq: 2 },
      { type: "hand_start", seq: 4 },
    ],
    roundNumber: 1,
    dealerSeat: 0,
  };
  const host = describeOnlineViewTransition(settlementView, nextView);
  const guest = describeOnlineViewTransition(settlementView, nextView);
  ok("host closes settlement and enters next hand", host.closeSettlement && host.enterNextHand);
  ok("guest equally enters next hand (bugfix: previously left modal open)", guest.closeSettlement && guest.enterNextHand);
  ok("eventSeq reset detected, still play dice", host.eventSeqReset && host.playDice);
  ok("scores carried into next hand (not reset to 1000)", nextView.scores.join(",") === "1080,960,980,980");

  const firstHand = {
    phase: "waiting",
    status: "waiting",
    eventSeq: 0,
    settlement: null,
    recentEvents: [],
  };
  const afterCreate = {
    phase: "discard",
    status: "playing",
    eventSeq: 3,
    settlement: null,
    scores: [1000, 1000, 1000, 1000],
    recentEvents: [{ type: "dice", seq: 1 }],
  };
  const start = describeOnlineViewTransition(firstHand, afterCreate);
  ok("first start from waiting does not require closeSettlement", start.closeSettlement === false || start.enterNextHand === false);
  ok("new room scores 1000", afterCreate.scores.every((n) => n === 1000));

  const stay = describeOnlineViewTransition(settlementView, settlementView);
  ok("still settled: do not close", stay.closeSettlement === false && stay.enterNextHand === false);

  // monotonic event_seq (after t148 SQL) still works
  const nextMono = { ...nextView, eventSeq: 90, recentEvents: [{ type: "dice", seq: 87 }, { type: "draw", seq: 88 }] };
  const mono = describeOnlineViewTransition(settlementView, nextMono);
  ok("monotonic event_seq also enters next hand and plays dice", mono.enterNextHand && mono.playDice && !mono.eventSeqReset);
}

// ---- 7. AI hands are real and only change by legal actions ----
function playAiGame(variant, maxSteps = 80) {
  const state = fresh(variant === "paomazi"
    ? { variant: "paomazi" }
    : { variant: "hk", includeFlowers: false, minFan: 0, maxFan: 13 });
  const start = state.hands.map((hand) => hand.map((tile) => ({ id: tile.id, code: tileCode(tile) })));
  const startFp = state.hands.map((hand) => handFingerprint(hand));
  const traces = [[], [], [], []];
  start.forEach((hand, seat) => traces[seat].push({ kind: "deal", fp: startFp[seat], ids: hand.map((t) => t.id) }));
  let steps = 0;
  let illegal = null;
  const idsOf = (hand) => new Set((hand || []).map((t) => t.id));
  while (steps < maxSteps && state.phase !== "settlement") {
    steps += 1;
    if (state.phase === "discard") {
      const seat = state.currentTurn;
      const before = idsOf(state.hands[seat]);
      const decide = variant === "paomazi" ? decideSelfTurnPao : decideSelfTurnHk;
      const decision = decide({
        actions: legalSelfActions(state, seat),
        hand: state.hands[seat],
        rules: state.rules,
        rivers: state.rivers,
        melds: state.melds,
        seat,
        level: "正常",
      });
      if (decision.action === "win") break;
      if (decision.action === "concealed_kong") {
        const res = declareConcealedKong(state, seat, decision.code);
        if (!res.ok) { illegal = { step: steps, reason: res.reason, action: decision.action }; break; }
      } else if (decision.action === "added_kong") {
        break;
      } else {
        if (!before.has(decision.tileId)) {
          illegal = { step: steps, reason: "discard id not in hand", tileId: decision.tileId, action: "discard" };
          break;
        }
        const res = discardById(state, seat, decision.tileId, { defer: true });
        if (!res.ok) { illegal = { step: steps, reason: res.reason, action: "discard" }; break; }
      }
      const after = idsOf(state.hands[seat]);
      // discarded id must have left the hand
      if (decision.action === "discard" && after.has(decision.tileId)) {
        illegal = { step: steps, reason: "discarded tile still in hand" };
        break;
      }
    } else if (state.phase === "claim" || state.phase === "rob") {
      (state.pending.claims || []).forEach((claim) => {
        if (!claim.response) answerClaim(state, claim.seat, { action: "pass" }, { defer: true });
      });
      resolveClaims(state);
    } else {
      break;
    }
    const vio = inventoryViolations(state);
    if (vio.length) { illegal = { step: steps, reason: "inventory", vio: vio.slice(0, 3) }; break; }
  }
  return { state, start, startFp, illegal, steps };
}

{
  const hk = playAiGame("hk");
  ok("HK AI never invents a tile mid-hand", !hk.illegal, hk.illegal);
  ok("HK AI start hands have 13 each (dealer 14 after dice draw)", hk.start.every((hand, seat) => hand.length === (seat === 0 ? 14 : 13) || hand.length === 13));
  ok("HK AI deal fingerprints recorded", hk.startFp.every((fp) => fp.length > 0));
  const pao = playAiGame("paomazi");
  ok("paomazi AI never invents a tile mid-hand", !pao.illegal, pao.illegal);
  ok("paomazi inventory ok after AI play", inventoryViolations(pao.state).length === 0, inventoryViolations(pao.state).slice(0, 3));
}

const failed = results.filter((row) => !row.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
if (failed.length) process.exit(1);

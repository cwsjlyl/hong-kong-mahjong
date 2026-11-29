import {
  createTable, beginRound, finishDice, declareDraw, prepareNextRound, advanceDealer,
  startingScores, viewFor, isDrawSettlement, revealedHandsFor, tileCode, nextWind,
} from "../game/js/mahjong_engine.js";

const results = [];
function ok(name, cond, info) {
  results.push({ name, ok: !!cond, info: info || "" });
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${info ? " — " + JSON.stringify(info) : ""}`);
}

function fresh(rules) {
  const state = createTable(rules || { variant: "hk" }, startingScores());
  beginRound(state, () => 0.37);
  finishDice(state);
  return state;
}

// ---- 流局過莊：東位移到下家 ----
{
  const base = { dealerSeat: 0, roundWind: "東", roundNumber: 1 };
  const draw = advanceDealer(base, null);
  ok("流局過莊 0→1", draw.dealerSeat === 1 && draw.roundWind === "東" && draw.roundNumber === 1 && draw.renchan === false, draw);

  const from1 = advanceDealer({ dealerSeat: 1, roundWind: "東", roundNumber: 1 }, null);
  ok("流局過莊 1→2", from1.dealerSeat === 2 && from1.renchan === false, from1);

  const from3 = advanceDealer({ dealerSeat: 3, roundWind: "東", roundNumber: 1 }, null);
  ok("流局過莊 3→0 並轉圈風", from3.dealerSeat === 0 && from3.roundWind === "南" && from3.roundNumber === 2 && from3.renchan === false, from3);

  const paoDraw = advanceDealer({ dealerSeat: 2, roundWind: "西", roundNumber: 3 }, undefined);
  ok("跑馬仔流局一樣過莊 2→3", paoDraw.dealerSeat === 3 && paoDraw.roundWind === "西" && paoDraw.renchan === false, paoDraw);
}

// ---- 非流局路徑不要誤傳／不要打破連莊 ----
{
  const dealerWin = advanceDealer({ dealerSeat: 0, roundWind: "東", roundNumber: 1 }, 0);
  ok("莊家食糊連莊", dealerWin.dealerSeat === 0 && dealerWin.roundWind === "東" && dealerWin.renchan === true, dealerWin);

  const dealerWin2 = advanceDealer({ dealerSeat: 2, roundWind: "南", roundNumber: 2 }, 2);
  ok("莊家食糊（東位 2）仍然連莊", dealerWin2.dealerSeat === 2 && dealerWin2.roundWind === "南" && dealerWin2.renchan === true, dealerWin2);

  const otherWin = advanceDealer({ dealerSeat: 0, roundWind: "東", roundNumber: 1 }, 2);
  ok("閒家食糊過莊 0→1", otherWin.dealerSeat === 1 && otherWin.renchan === false, otherWin);

  const otherWinWrap = advanceDealer({ dealerSeat: 3, roundWind: "北", roundNumber: 4 }, 1);
  ok("閒家食糊過莊 3→0 轉圈風", otherWinWrap.dealerSeat === 0 && otherWinWrap.roundWind === "東" && otherWinWrap.roundNumber === 5 && otherWinWrap.renchan === false, otherWinWrap);
}

// ---- prepareNextRound：流局過莊、食糊連莊，分數累積 ----
{
  const hk = fresh({ variant: "hk" });
  hk.dealerSeat = 0;
  hk.roundWind = "東";
  hk.roundNumber = 1;
  hk.scores = [1080, 960, 980, 980];
  declareDraw(hk);
  ok("declareDraw is draw settlement", isDrawSettlement(hk) && hk.settlement.kind === "draw" && hk.settlement.winnerSeat == null);
  prepareNextRound(hk);
  ok("HK 流局下一局過莊", hk.dealerSeat === 1 && hk.roundWind === "東" && hk.dealerStreak === 0, { dealerSeat: hk.dealerSeat, streak: hk.dealerStreak });
  ok("下一局分數仍然累積，唔重置 1000", hk.scores.join(",") === "1080,960,980,980", hk.scores);

  const pao = fresh({ variant: "paomazi" });
  pao.dealerSeat = 3;
  pao.roundWind = "東";
  pao.roundNumber = 1;
  pao.scores = [940, 1020, 1010, 1030];
  declareDraw(pao);
  prepareNextRound(pao);
  ok("跑馬仔流局過莊 3→0 轉圈風", pao.dealerSeat === 0 && pao.roundWind === nextWind("東") && pao.roundNumber === 2, { dealerSeat: pao.dealerSeat, wind: pao.roundWind, n: pao.roundNumber });
  ok("跑馬仔下一局分數累積", pao.scores.join(",") === "940,1020,1010,1030", pao.scores);

  const stay = fresh({ variant: "hk" });
  stay.dealerSeat = 1;
  stay.roundWind = "南";
  stay.settlement = { kind: "win", winnerSeat: 1 };
  stay.phase = "settlement";
  stay.scores = [900, 1200, 950, 950];
  stay.dealerStreak = 2;
  prepareNextRound(stay);
  ok("莊家食糊唔好當成流局過莊", stay.dealerSeat === 1 && stay.roundWind === "南" && stay.dealerStreak === 3, { dealerSeat: stay.dealerSeat, streak: stay.dealerStreak });
}

// ---- 畫面資料：只有流局先公開手牌；進行中／食糊唔好傳其他人牌面 ----
{
  const playing = fresh({ variant: "hk" });
  const mid = viewFor(playing, 0);
  ok("進行中冇 revealedHands", mid.revealedHands == null, mid.revealedHands);
  ok("進行中 view 只有自家手牌", Array.isArray(mid.myHand) && mid.myHand.length > 0);
  const otherCodesLeak = (mid.hands || mid.allHands || mid.revealedHands);
  ok("進行中唔好誤傳完整四家手牌欄", otherCodesLeak == null);

  declareDraw(playing);
  const opened = revealedHandsFor(playing);
  ok("流局 revealedHandsFor 有四家", Array.isArray(opened) && opened.length === 4 && opened.every((hand) => Array.isArray(hand) && hand.length > 0), opened && opened.map((h) => h.length));
  const view = viewFor(playing, 0);
  ok("流局 view 帶 revealedHands", Array.isArray(view.revealedHands) && view.revealedHands.length === 4);
  const matchCodes = [0, 1, 2, 3].every((seat) => {
    const fromState = playing.hands[seat].map(tileCode).sort().join(",");
    const fromView = view.revealedHands[seat].map(tileCode).sort().join(",");
    return fromState === fromView;
  });
  ok("公開手牌同引擎手牌一致", matchCodes);

  const winState = fresh({ variant: "paomazi" });
  winState.phase = "settlement";
  winState.settlement = { kind: "win", winnerSeat: 2, deltas: [0, 0, 0, 0] };
  const winView = viewFor(winState, 0);
  ok("食糊結算唔好傳 revealedHands", winView.revealedHands == null && !isDrawSettlement(winState), winView.revealedHands);
}

const failed = results.filter((row) => !row.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
if (failed.length) {
  failed.forEach((row) => console.log("FAILED", row.name, row.info));
  process.exit(1);
}

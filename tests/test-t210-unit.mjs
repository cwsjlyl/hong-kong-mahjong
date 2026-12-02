import { readFileSync } from "fs";
import {
  calculateFan, calculateScore, scoreDeltas, fanUnit, tilesFromCodes,
  createTable, declareSelfWin, startingScores, FAN_TABLE, advanceDealer,
} from "../game/js/mahjong_engine.js";

const results = [];
function ok(name, cond, info) {
  results.push({ name, ok: !!cond, info: info || "" });
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${info ? " — " + JSON.stringify(info) : ""}`);
}

const root = "/workspace/edu-games/hong-kong-mahjong/game";
const engineSrc = readFileSync(`${root}/js/mahjong_engine.js`, "utf8");
const appSrc = readFileSync(`${root}/js/app.js`, "utf8");
const schemaSrc = readFileSync(`${root}/sql/schema.sql`, "utf8");
const migSrc = readFileSync(`${root}/sql/t210_no_dealer_fan.sql`, "utf8");

const RULES = { minFan: 0, maxFan: 13 };

function noDealerFanItem(breakdown) {
  return !(breakdown || []).some((item) => item && item.name === "莊家" && Number(item.fan) > 0);
}

function chickenCtx(isDealer, isSelfDraw = true) {
  return {
    hand: tilesFromCodes(["5w", "5w"]),
    melds: [
      { type: "chi", tiles: tilesFromCodes(["1w", "2w", "3w"]), concealed: false, added: false },
      { type: "chi", tiles: tilesFromCodes(["4t", "5t", "6t"]), concealed: false, added: false },
      { type: "chi", tiles: tilesFromCodes(["7s", "8s", "9s"]), concealed: false, added: false },
      { type: "pong", tiles: tilesFromCodes(["2s", "2s", "2s"]), concealed: false, added: false },
    ],
    flowers: [],
    flowersEnabled: false,
    isSelfDraw,
    isDealer,
    isRobKong: false,
    isKongDraw: false,
    isLastLiveTile: false,
    roundWind: "東",
    seatWind: isDealer ? "東" : "南",
  };
}

function pingHuCtx(isDealer, isSelfDraw = true) {
  return {
    hand: tilesFromCodes(["5w", "5w"]),
    melds: [
      { type: "chi", tiles: tilesFromCodes(["1w", "2w", "3w"]), concealed: false, added: false },
      { type: "chi", tiles: tilesFromCodes(["4w", "5w", "6w"]), concealed: false, added: false },
      { type: "chi", tiles: tilesFromCodes(["1t", "2t", "3t"]), concealed: false, added: false },
      { type: "chi", tiles: tilesFromCodes(["7s", "8s", "9s"]), concealed: false, added: false },
    ],
    flowers: [],
    flowersEnabled: false,
    isSelfDraw,
    isDealer,
    isRobKong: false,
    isKongDraw: false,
    isLastLiveTile: false,
    roundWind: "東",
    seatWind: isDealer ? "東" : "南",
  };
}

function thirteenCtx(isDealer, isSelfDraw = true) {
  return {
    hand: tilesFromCodes(["1w", "1w", "9w", "1t", "9t", "1s", "9s", "E", "S", "W", "N", "Z", "F", "B"]),
    melds: [],
    flowers: [],
    flowersEnabled: false,
    isSelfDraw,
    isDealer,
    isRobKong: false,
    isKongDraw: false,
    isLastLiveTile: false,
    roundWind: "東",
    seatWind: isDealer ? "東" : "南",
  };
}

function compareDealerNonDealer(label, makeCtx, expectedFan, expectSelfDraw) {
  const dealer = calculateFan(makeCtx(true));
  const other = calculateFan(makeCtx(false));
  ok(`${label}：莊閒都食得`, dealer.win && other.win, { dealer, other });
  ok(`${label}：莊閒 totalFan 相同`, dealer.totalFan === other.totalFan && dealer.totalFan === expectedFan, {
    dealerFan: dealer.totalFan, otherFan: other.totalFan, expectedFan,
  });
  ok(`${label}：breakdown 冇「莊家」且 fan>0`, noDealerFanItem(dealer.breakdown) && noDealerFanItem(other.breakdown), {
    dealerBreakdown: dealer.breakdown, otherBreakdown: other.breakdown,
  });
  const dScore = calculateScore(dealer.totalFan, expectSelfDraw, true, RULES);
  const oScore = calculateScore(other.totalFan, expectSelfDraw, false, RULES);
  ok(`${label}：calculateScore 莊閒相同`,
    dScore.unit === oScore.unit && dScore.winnerGain === oScore.winnerGain && dScore.scoredFan === oScore.scoredFan,
    { dScore, oScore });
  const dDelta = scoreDeltas(0, dScore.unit, { chongMode: "full", isSelfDraw: expectSelfDraw });
  const oDelta = scoreDeltas(0, oScore.unit, { chongMode: "full", isSelfDraw: expectSelfDraw });
  ok(`${label}：scoreDeltas 莊閒相同`, dDelta.join(",") === oDelta.join(","), { dDelta, oDelta });
  return { dealer, other, dScore, oScore, dDelta, oDelta };
}

{
  const r = compareDealerNonDealer("自摸雞糊", (d) => chickenCtx(d, true), 1, true);
  ok("自摸雞糊係 1 番（只有自摸）", r.dealer.totalFan === 1 && r.dealer.breakdown.some((i) => i.name === "自摸" && i.fan === 1), r.dealer.breakdown);
  ok("自摸雞糊全銃收 30，三家各付 10", r.dScore.unit === 5 && r.dScore.winnerGain === 30 && r.dDelta.join(",") === "30,-10,-10,-10", {
    unit: r.dScore.unit, gain: r.dScore.winnerGain, deltas: r.dDelta,
  });
}

{
  const r = compareDealerNonDealer("自摸平糊", (d) => pingHuCtx(d, true), 2, true);
  ok("自摸平糊有平糊 1 同自摸 1",
    r.dealer.breakdown.some((i) => i.name === "平糊" && i.fan === 1)
    && r.dealer.breakdown.some((i) => i.name === "自摸" && i.fan === 1),
    r.dealer.breakdown);
  ok("自摸平糊全銃收 60，三家各付 20", r.dScore.unit === 10 && r.dScore.winnerGain === 60 && r.dDelta.join(",") === "60,-20,-20,-20", {
    unit: r.dScore.unit, gain: r.dScore.winnerGain, deltas: r.dDelta,
  });
}

{
  const r = compareDealerNonDealer("十三幺自摸", (d) => thirteenCtx(d, true), 14, true);
  ok("十三幺自摸 raw 14 番（13+自摸），封頂按 13 計",
    r.dealer.totalFan === 14 && r.dScore.rawFan === 14 && r.dScore.scoredFan === 13 && r.dScore.capped === true,
    { totalFan: r.dealer.totalFan, scored: r.dScore });
}

// applyWin／declareSelfWin：同一手莊／閒結算一致
function readyChickenState(dealerSeat) {
  const state = createTable({ variant: "hk", minFan: 0, maxFan: 13, chongMode: "full", includeFlowers: false }, startingScores());
  state.dealerSeat = dealerSeat;
  state.phase = "discard";
  state.currentTurn = 0;
  state.melds[0] = chickenCtx(dealerSeat === 0).melds;
  state.hands[0] = tilesFromCodes(["5w", "5w"]);
  state.drawnTileId = state.hands[0][1].id;
  state.kongDraw = false;
  state.drewLastLive = false;
  return state;
}

{
  const dealerState = readyChickenState(0);
  const otherState = readyChickenState(1);
  const dealerRes = declareSelfWin(dealerState, 0);
  const otherRes = declareSelfWin(otherState, 0);
  const ds = dealerState.settlement;
  const os = otherState.settlement;
  ok("applyWin 莊家／閒家自摸雞糊都成功", dealerRes.ok && otherRes.ok, { dealerRes, otherRes });
  ok("applyWin 莊閒 rawFan／scoredFan／winnerGain／deltas 完全相同",
    ds && os
    && ds.rawFan === os.rawFan && ds.scoredFan === os.scoredFan
    && ds.winnerGain === os.winnerGain
    && ds.deltas.join(",") === os.deltas.join(",")
    && ds.rawFan === 1 && ds.winnerGain === 30
    && ds.deltas.join(",") === "30,-10,-10,-10",
    { dealer: ds, other: os });
  ok("applyWin breakdown 冇莊家加番", noDealerFanItem(ds.breakdown) && noDealerFanItem(os.breakdown), {
    dealerBreakdown: ds.breakdown, otherBreakdown: os.breakdown,
  });
}

// 連莊邏輯唔改：只有莊家食糊先連莊
{
  const stay = advanceDealer({ dealerSeat: 0, roundWind: "東", roundNumber: 1, dealerStreak: 1 }, 0);
  const pass = advanceDealer({ dealerSeat: 0, roundWind: "東", roundNumber: 1, dealerStreak: 1 }, 2);
  ok("連莊：莊家食糊仍然連莊", stay.dealerSeat === 0 && stay.renchan === true, stay);
  ok("連莊：閒家食糊仍然過莊", pass.dealerSeat === 1 && pass.renchan !== true, pass);
}

ok("FAN_TABLE.莊家 係 0 或不加番", !FAN_TABLE.莊家, { fan: FAN_TABLE.莊家 });
ok("引擎唔再因 isDealer pushFan 莊家",
  !/if \(ctx\.isDealer\)\s*\{?\s*pushFan\(breakdown,\s*"莊家"/.test(engineSrc)
  && !/if \(ctx\.isDealer\) pushFan\(breakdown,\s*"莊家"/.test(engineSrc));
ok("過時註釋「自摸同莊家已經各 +1 番」已刪", !/自摸同莊家已經/.test(engineSrc));
ok("schema／遷移已移走 isDealer 加莊家番",
  !/name', '莊家', 'fan', 1/.test(schemaSrc)
  && !/name', '莊家', 'fan', 1/.test(migSrc)
  && /莊閒一樣計番/.test(migSrc)
  && /未部署/.test(migSrc));
ok("舊遷移 t194 未當歷史改寫", (() => {
  const t194 = readFileSync(`${root}/sql/t194_chong_mode.sql`, "utf8");
  return !/t210/.test(t194);
})());
ok("結算畫面冇硬編「莊家 1番」", !/莊家 1番/.test(appSrc) && !/莊家.*1\s*番/.test(appSrc));
ok("自摸加番仍然保留", /pushFan\(breakdown, "自摸", FAN_TABLE\.自摸/.test(engineSrc));
ok("isDealer 仍留喺 fanContext", /isDealer: seat === state\.dealerSeat/.test(engineSrc));

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.filter((r) => r.ok).length}/${results.length} passed`);
if (failed.length) process.exitCode = 1;

import {
  AI_DISCARD_REVEAL_MS, isAiSeat, listAiDiscardEvents, lastDiscardCode, lastDiscardIsAi,
  applyDiscardEvent, planAiDiscardReveals,
} from "../game/js/ai_discard_reveal.js";

const results = [];
function ok(name, cond, info) {
  results.push({ name, ok: !!cond, info: info || "" });
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${info ? " — " + JSON.stringify(info) : ""}`);
}

const players = [
  { seat: 0, name: "李主任", isAi: false, isEmpty: false },
  { seat: 1, name: "電腦一", isAi: true, isEmpty: false },
  { seat: 2, name: "電腦二", isAi: true, isEmpty: false },
  { seat: 3, name: "電腦三", isAi: true, isEmpty: false },
];

ok("預設等候係 2000 毫秒", AI_DISCARD_REVEAL_MS === 2000, AI_DISCARD_REVEAL_MS);
ok("isAiSeat 認得電腦", isAiSeat(players, 1) && isAiSeat(players, 2) && !isAiSeat(players, 0));
ok("空位唔當電腦", !isAiSeat([{ seat: 1, isAi: false, isEmpty: true }], 1));

const events = [
  { type: "discard", seat: 0, tile: "5w", seq: 10, label: "五萬" },
  { type: "draw", seat: 1, seq: 11 },
  { type: "discard", seat: 1, tile: "Z", seq: 12, label: "紅中" },
  { type: "discard", seat: 2, tile: "3t", seq: 13, label: "三筒" },
  { type: "pong", seat: 3, seq: 14 },
];
const aiEvents = listAiDiscardEvents(events, players);
ok("只抽出電腦出牌事件", aiEvents.length === 2 && aiEvents[0].tile === "Z" && aiEvents[1].tile === "3t", aiEvents.map((e) => e.tile));

const previous = {
  rivers: [["5s"], ["1s"], ["2s"], ["9s"]],
  lastDiscard: { seat: 0, tile: "5s" },
  phase: "discard",
  currentTurn: 1,
  scores: [1000, 1000, 1000, 1000],
  handCounts: [13, 13, 13, 13],
  myHand: ["1w"],
  players,
};
const stepped = applyDiscardEvent(previous, { type: "discard", seat: 1, tile: "Z" });
ok("display view 黃框係電腦剛打嗰隻", lastDiscardCode(stepped) === "Z" && stepped.lastDiscard.seat === 1, stepped.lastDiscard);
ok("河牌會加上呢隻，唔好蓋掉舊河", (stepped.rivers[1] || []).map((t) => (typeof t === "string" ? t : t)).join(",") === "1s,Z", stepped.rivers[1]);
ok("中途播畫面唔可以立即出牌", stepped.selfActions && stepped.selfActions.canDiscard === false);

const nextView = {
  ...previous,
  rivers: [["5s"], ["1s", "Z"], ["2s", "3t"], ["9s"]],
  lastDiscard: { seat: 2, tile: "3t" },
  phase: "claim",
  claim: { actions: ["pong"], tile: "3t", fromSeat: 2 },
  players,
};
const plan = planAiDiscardReveals({
  previousView: previous,
  nextView,
  events,
  players,
  revealMs: AI_DISCARD_REVEAL_MS,
  isFirstPaint: false,
});
ok("連線多手電腦出牌會逐隻排期", plan.steps.length === 2, plan.steps.map((s) => s.tile));
ok("每步都等 2000 毫秒", plan.steps.every((s) => s.waitMs === 2000), plan.steps.map((s) => s.waitMs));
ok("第一步提示紅中", plan.steps[0].tile === "Z" && lastDiscardCode(plan.steps[0].view) === "Z");
ok("第二步提示三筒", plan.steps[1].tile === "3t" && lastDiscardCode(plan.steps[1].view) === "3t");
ok("最後一步用實況，之後先開始食牌倒數", plan.delayedClaim === true && lastDiscardCode(plan.steps[1].view) === "3t");
ok("真人出牌唔會做成等候步", !plan.steps.some((s) => s.seat === 0));

const first = planAiDiscardReveals({
  previousView: null,
  nextView,
  events,
  players,
  revealMs: AI_DISCARD_REVEAL_MS,
  isFirstPaint: true,
});
ok("剛進房唔好重播歷史全部出牌", first.steps.length === 1 && first.steps[0].reason === "first-paint-hold", first.steps.map((s) => s.reason));
ok("剛進房只為當前電腦出牌停 2 秒", first.steps[0].tile === "3t" && first.steps[0].waitMs === 2000);

const humanOnly = planAiDiscardReveals({
  previousView: previous,
  nextView: { ...previous, lastDiscard: { seat: 0, tile: "5w" }, claim: { actions: ["pong"], tile: "5w", fromSeat: 0 } },
  events: [{ type: "discard", seat: 0, tile: "5w", seq: 10 }],
  players,
  isFirstPaint: false,
});
ok("真人出牌唔拖慢、唔額外等 2 秒", humanOnly.steps.length === 0 && humanOnly.delayedClaim === false, humanOnly);

const paoPlayers = players;
const paoNext = { ...nextView, rules: { variant: "paomazi", winMode: "both" } };
const paoPlan = planAiDiscardReveals({
  previousView: { ...previous, rules: { variant: "paomazi" } },
  nextView: paoNext,
  events,
  players: paoPlayers,
  revealMs: 2000,
  isFirstPaint: false,
});
ok("跑馬仔同樣逐隻等黃框", paoPlan.steps.length === 2 && paoPlan.steps[0].tile === "Z" && paoPlan.steps[1].tile === "3t");

ok("lastDiscardIsAi 只在電腦打出時成立", lastDiscardIsAi(nextView, players) && !lastDiscardIsAi({ lastDiscard: { seat: 0, tile: "5w" } }, players));

const shortPlan = planAiDiscardReveals({
  previousView: previous,
  nextView,
  events,
  players,
  revealMs: 0,
  isFirstPaint: false,
});
ok("測試 hook 可以把等候設為 0", shortPlan.steps.length === 2 && shortPlan.steps.every((s) => s.waitMs === 0), shortPlan.steps.map((s) => s.waitMs));

const failed = results.filter((row) => !row.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
if (failed.length) process.exit(1);

import { readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import { applyDiscardEvent, planAiDiscardReveals } from "../js/ai_discard_reveal.js";

const results = [];
function ok(name, cond, info) {
  results.push({ name, ok: !!cond, info: info || "" });
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${info ? " — " + JSON.stringify(info) : ""}`);
}

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const app = readFileSync(join(root, "js/app.js"), "utf8");
ok("單機打出用 defer，並即刻 renderBoard",
  /discardById\(ui\.match, ui\.mySeat, tile\.id, \{ defer: true \}\)/.test(app)
  && /renderBoard\(viewFor\(ui\.match, ui\.mySeat\)\)/.test(app));
ok("連線打出先 applyDiscardEvent 再送伺服器",
  /applyDiscardEvent\(previous, \{ type: "discard", seat: ui\.mySeat, tile \}\)/.test(app)
  && /Net\.discardTile/.test(app));

const players = [
  { seat: 0, name: "我", isAi: false, isEmpty: false },
  { seat: 1, name: "電腦一", isAi: true, isEmpty: false },
  { seat: 2, name: "電腦二", isAi: true, isEmpty: false },
  { seat: 3, name: "電腦三", isAi: true, isEmpty: false },
];

const before = {
  mySeat: 0,
  myHand: ["1w", "5w", "2t", "7s"],
  handCounts: [14, 13, 13, 13],
  rivers: [[], ["1s"], [], []],
  lastDiscard: null,
  phase: "discard",
  currentTurn: 0,
  players,
  selfActions: { canDiscard: true },
};
const self = applyDiscardEvent(before, { type: "discard", seat: 0, tile: "5w" });
ok("自己打出：手牌即刻冇嗰隻",
  self.myHand.join(",") === "1w,2t,7s" && !self.myHand.includes("5w"), self.myHand);
ok("自己打出：手牌數減 1，牌入河並成為 lastDiscard",
  self.handCounts[0] === 13 && self.rivers[0].join(",") === "5w"
  && self.lastDiscard && self.lastDiscard.seat === 0 && self.lastDiscard.tile === "5w",
  { handCounts: self.handCounts, rivers: self.rivers, last: self.lastDiscard });
ok("自己打出之後唔可以再打出", self.selfActions && self.selfActions.canDiscard === false);

const other = applyDiscardEvent(before, { type: "discard", seat: 1, tile: "Z" });
ok("別人打出唔會刪自己手牌", other.myHand.join(",") === "1w,5w,2t,7s" && other.handCounts[1] === 12, {
  myHand: other.myHand, handCounts: other.handCounts,
});

const nextView = {
  ...before,
  myHand: ["1w", "2t", "7s"],
  handCounts: [13, 13, 13, 13],
  rivers: [["5w"], ["Z"], [], []],
  lastDiscard: { seat: 1, tile: "Z" },
  phase: "claim",
  selfActions: { canDiscard: false },
};
const plan = planAiDiscardReveals({
  previousView: before,
  nextView,
  events: [
    { type: "discard", seat: 0, tile: "5w" },
    { type: "discard", seat: 1, tile: "Z" },
  ],
  players,
  revealMs: 2000,
  isFirstPaint: false,
});
ok("連線播片：自己先打出再播電腦出牌時，中途畫面手牌已冇自己打出嗰隻",
  plan.steps.length >= 1
  && plan.steps.every((step) => Array.isArray(step.view.myHand) && !step.view.myHand.includes("5w") && step.view.myHand.includes("1w")),
  plan.steps.map((s) => ({ tile: s.tile, myHand: s.view.myHand, last: s.view.lastDiscard })));

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.filter((r) => r.ok).length}/${results.length} passed`);
if (failed.length) process.exitCode = 1;

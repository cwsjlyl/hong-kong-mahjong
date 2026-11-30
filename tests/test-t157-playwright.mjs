import { chromium } from "playwright-core";
import { mkdirSync, writeFileSync } from "fs";
import { join } from "path";

const out = "/workspace/edu-games/hong-kong-mahjong/refs/t157-score-fx-nextround";
mkdirSync(out, { recursive: true });

const browser = await chromium.launch({
  executablePath: "/usr/bin/google-chrome-stable",
  headless: true,
  args: ["--no-sandbox", "--disable-gpu"],
});

const results = [];
function push(name, ok, info) {
  results.push({ name, ok, info });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${info ? " " + JSON.stringify(info).slice(0, 900) : ""}`);
}

const VIEWPORTS = [
  { name: "desktop", width: 1280, height: 800, isMobile: false },
  { name: "phone-portrait", width: 390, height: 844, isMobile: true },
  { name: "phone-landscape", width: 844, height: 390, isMobile: true },
  { name: "ipad-portrait", width: 768, height: 1024, isMobile: true },
  { name: "ipad-landscape", width: 1024, height: 768, isMobile: true },
];

async function tap(page, selector) {
  const el = await page.waitForSelector(selector, { timeout: 20000, state: "visible" });
  const box = await el.boundingBox();
  if (!box) throw new Error("no box " + selector);
  await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
}

async function openPage(viewport) {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    deviceScaleFactor: viewport.width <= 500 ? 2 : 1,
    isMobile: viewport.isMobile,
    hasTouch: true,
    locale: "zh-HK",
  });
  const page = await context.newPage();
  page.on("pageerror", (err) => console.log("PAGEERROR", err.message));
  await page.goto("http://127.0.0.1:8765/?v=t157", { waitUntil: "networkidle", timeout: 40000 });
  await page.waitForFunction(() => window.__mjTest && window.__mjTest.launchLocal, { timeout: 20000 });
  return { context, page };
}

async function settleDice(page) {
  await page.waitForTimeout(1900);
  await page.evaluate(() => {
    if (window.__mjTest && window.__mjTest.hideDice) window.__mjTest.hideDice();
  });
}

async function startGame(page, variant) {
  await page.waitForSelector("#screen-lobby.active", { timeout: 25000 });
  await page.waitForTimeout(300);
  await page.evaluate((v) => {
    window.__mjTest.setVariant(v, "both");
  }, variant);
  await tap(page, "#btn-quick");
  await page.waitForSelector("#screen-game.active", { timeout: 25000 });
  await settleDice(page);
}

function scoreTexts(page) {
  return page.evaluate(() => [0, 1, 2, 3].map((i) => (document.getElementById(`score-p${i}`) || {}).textContent || ""));
}

const settlementView = {
  roomId: "t157-room",
  code: "12345",
  mySeat: 0,
  amHost: false,
  status: "settlement",
  phase: "settlement",
  eventSeq: 86,
  version: 12,
  roundNumber: 1,
  dealerSeat: 0,
  roundWind: "東",
  scores: [80, -40, -20, -20],
  dice: [2, 5, 3],
  tilesLeft: 0,
  handCounts: [0, 0, 0, 0],
  myHand: [],
  melds: [[], [], [], []],
  rivers: [[], [], [], []],
  flowers: [[], [], [], []],
  lastDiscard: null,
  claim: null,
  settlement: {
    kind: "win",
    isSelfDraw: false,
    winnerSeat: 0,
    patternName: "平胡",
    breakdown: [{ name: "平胡", fan: 0 }],
    rawFan: 3,
    scoredFan: 3,
    deltas: [80, -40, -20, -20],
    scores: [80, -40, -20, -20],
    hand: ["5s", "6s", "7s"],
    melds: [],
  },
  recentEvents: [{ type: "win", seq: 86 }],
  rules: { variant: "hk", minFan: 0, maxFan: 13, includeFlowers: false, winMode: "both" },
  players: [
    { seat: 0, name: "同學甲", avatar: "", isAi: false, isEmpty: false, ready: true, score: 80, connected: true },
    { seat: 1, name: "同學乙", avatar: "", isAi: false, isEmpty: false, ready: true, score: -40, connected: true },
    { seat: 2, name: "電腦二", avatar: "", isAi: true, isEmpty: false, ready: true, score: -20, connected: true },
    { seat: 3, name: "電腦三", avatar: "", isAi: true, isEmpty: false, ready: true, score: -20, connected: true },
  ],
};

const nextHandView = {
  ...settlementView,
  status: "playing",
  phase: "discard",
  eventSeq: 90,
  version: 13,
  settlement: null,
  tilesLeft: 83,
  handCounts: [14, 13, 13, 13],
  myHand: ["1w", "2w", "3w", "4w", "5w", "6w", "7w", "8w", "9w", "1t", "2t", "3t", "4t", "5t"],
  recentEvents: [
    { type: "dice", seq: 87, dice: [2, 5, 3] },
    { type: "hand_start", seq: 90 },
  ],
  currentTurn: 0,
  selfActions: { canDiscard: true, canWin: false, concealedKongs: [], addedKongs: [] },
};

// ---- desktop HK start 0 + negative scores ----
{
  const { context, page } = await openPage(VIEWPORTS[0]);
  await startGame(page, "hk");
  const scores = await page.evaluate(() => window.__mjTest.scores());
  const labels = await scoreTexts(page);
  push("desktop HK start scores 0×4", Array.isArray(scores) && scores.every((n) => n === 0), { scores });
  push("desktop HK labels are 0 分, no $", labels.every((t) => t === "0 分") && labels.every((t) => !t.includes("$")), { labels });
  await page.screenshot({ path: join(out, "desktop-hk-start-0.png"), fullPage: true });

  await page.evaluate(() => window.__mjTest.setScores([-40, 80, -20, -20]));
  const negScores = await page.evaluate(() => window.__mjTest.scores());
  const negLabels = await scoreTexts(page);
  const negClass = await page.evaluate(() => {
    const node = document.getElementById("score-p0");
    return { text: node && node.textContent, negative: node && node.classList.contains("is-negative") };
  });
  push("negative scores stay negative", negScores.join(",") === "-40,80,-20,-20", { negScores });
  push("negative score visible as -40 分", negLabels.some((t) => t === "-40 分") && !negLabels.join("").includes("$"), { negLabels, negClass });
  await page.screenshot({ path: join(out, "desktop-hk-negative.png"), fullPage: true });
  await context.close();
}

// ---- desktop paomazi start 0 ----
{
  const { context, page } = await openPage(VIEWPORTS[0]);
  await startGame(page, "paomazi");
  const scores = await page.evaluate(() => window.__mjTest.scores());
  const labels = await scoreTexts(page);
  const variant = await page.evaluate(() => window.__mjTest.variant());
  push("desktop paomazi start 0×4", scores.every((n) => n === 0) && variant.variant === "paomazi", { scores, variant });
  push("desktop paomazi labels are 0 分", labels.every((t) => t === "0 分"), { labels });
  await page.screenshot({ path: join(out, "desktop-paomazi-start-0.png"), fullPage: true });

  await page.evaluate(() => window.__mjTest.setScores([-20, 60, -20, -20]));
  await page.screenshot({ path: join(out, "desktop-paomazi-negative.png"), fullPage: true });
  const paoNeg = await scoreTexts(page);
  push("paomazi negative score visible", paoNeg.some((t) => t === "-20 分"), { paoNeg });
  await context.close();
}

// ---- FX on all viewports; HK must not play ----
for (const vp of VIEWPORTS) {
  const { context, page } = await openPage(vp);
  await startGame(page, "paomazi");
  await page.evaluate(() => window.__mjTest.hideDice());
  await page.evaluate(() => window.__mjTest.setPaomaziFxMs(0));

  const kong = await page.evaluate(() => {
    window.__mjTest.playPaomaziFx("kong", ["Z", "Z", "Z", "Z"], 0);
    return window.__mjTest.paomaziFxState();
  });
  push(`${vp.name} 開槓 FX visible, label 開槓, no click intercept`,
    kong.playing && kong.label === "開槓" && kong.pointerEvents === "none" && !kong.ribbonOverflow,
    kong);
  await page.screenshot({ path: join(out, `${vp.name}-paomazi-fx-kong.png`), fullPage: true });

  const concealed = await page.evaluate(() => {
    window.__mjTest.clearPaomaziFx();
    window.__mjTest.playPaomaziFx("concealed_kong", ["F", "F", "F", "F"], 0);
    return window.__mjTest.paomaziFxState();
  });
  push(`${vp.name} 暗槓 FX visible`,
    concealed.playing && concealed.label === "暗槓" && concealed.pointerEvents === "none" && !concealed.ribbonOverflow,
    concealed);
  if (vp.name === "desktop" || vp.name === "phone-portrait" || vp.name === "ipad-landscape") {
    await page.screenshot({ path: join(out, `${vp.name}-paomazi-fx-concealed.png`), fullPage: true });
  }

  const selfDraw = await page.evaluate(() => {
    window.__mjTest.clearPaomaziFx();
    window.__mjTest.playPaomaziFx("self_draw", ["Z", "5w", "5t", "5s"], 0);
    return window.__mjTest.paomaziFxState();
  });
  push(`${vp.name} 自摸 FX visible`,
    selfDraw.playing && selfDraw.label === "自摸" && selfDraw.pointerEvents === "none" && !selfDraw.ribbonOverflow,
    selfDraw);
  await page.screenshot({ path: join(out, `${vp.name}-paomazi-fx-selfdraw.png`), fullPage: true });

  const win = await page.evaluate(() => {
    window.__mjTest.clearPaomaziFx();
    window.__mjTest.playPaomaziFx("win", ["Z", "1w", "9w", "E"], 0);
    return window.__mjTest.paomaziFxState();
  });
  push(`${vp.name} 食糊 FX visible`,
    win.playing && win.label === "食糊" && win.pointerEvents === "none" && !win.ribbonOverflow,
    win);
  if (vp.name === "desktop" || vp.name === "phone-landscape" || vp.name === "ipad-portrait") {
    await page.screenshot({ path: join(out, `${vp.name}-paomazi-fx-win.png`), fullPage: true });
  }

  await page.evaluate(() => window.__mjTest.clearPaomaziFx());
  await context.close();
}

{
  const { context, page } = await openPage(VIEWPORTS[0]);
  await startGame(page, "hk");
  await page.evaluate(() => window.__mjTest.setPaomaziFxMs(0));
  const selfDraw = await page.evaluate(() => {
    const played = window.__mjTest.maybePlayPaomaziFx({ type: "self_draw", tiles: ["Z", "5w", "5t", "5s"] });
    return { played, state: window.__mjTest.paomaziFxState() };
  });
  push("HK 自摸 plays FX", selfDraw.played === true && selfDraw.state.playing && selfDraw.state.label === "自摸", selfDraw);
  const kong = await page.evaluate(() => {
    window.__mjTest.clearPaomaziFx();
    const played = window.__mjTest.maybePlayPaomaziFx({ type: "kong", tiles: ["Z", "Z", "Z", "Z"] });
    return { played, state: window.__mjTest.paomaziFxState() };
  });
  push("HK 開槓 does not play FX", kong.played === false && !kong.state.playing, kong);
  await page.screenshot({ path: join(out, "desktop-hk-no-kong-fx.png"), fullPage: true });
  await context.close();
}

// ---- lagging next-round client ----
{
  const { context, page } = await openPage(VIEWPORTS[0]);
  await page.waitForSelector("#screen-lobby.active", { timeout: 25000 });
  const first = await page.evaluate((views) => {
    return window.__mjTest.presentOnlineRefresh(views.settlementView, null, { failed: true });
  }, { settlementView, nextHandView });
  const openAfterFail = await page.evaluate(() => document.getElementById("modal-score")?.classList.contains("active"));
  push("lagging client first refresh fails, stays on settlement", first.poll.retry === true && first.poll.treatAsDisconnect === false && openAfterFail === true, first);
  await page.screenshot({ path: join(out, "desktop-nextround-lagging-settlement.png"), fullPage: true });

  const second = await page.evaluate((views) => {
    return window.__mjTest.presentOnlineRefresh(views.settlementView, views.nextHandView, { skipDice: true });
  }, { settlementView, nextHandView });
  const openAfter = await page.evaluate(() => document.getElementById("modal-score")?.classList.contains("active"));
  const screen = await page.evaluate(() => document.getElementById("screen-game")?.classList.contains("active"));
  push("lagging client retry closes settlement and enters next hand",
    second.poll.apply && second.poll.closeSettlement && second.poll.enterNextHand && openAfter === false && screen === true,
    { second, openAfter, screen });
  push("lagging retry is not treated as 10s disconnect", second.poll.treatAsDisconnect === false, second.poll);
  push("下一局 keeps accumulated scores including negatives", (second.scores || []).join(",") === "80,-40,-20,-20", second.scores);
  await page.screenshot({ path: join(out, "desktop-nextround-lagging-followed.png"), fullPage: true });
  await context.close();
}

const failed = results.filter((r) => !r.ok);
writeFileSync(join(out, "results.json"), JSON.stringify({ passed: results.length - failed.length, total: results.length, results }, null, 2));
console.log(`\n${results.length - failed.length}/${results.length} passed`);
await browser.close();
if (failed.length) process.exit(1);

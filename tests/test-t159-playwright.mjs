import { chromium } from "playwright-core";
import { mkdirSync, writeFileSync } from "fs";
import { join } from "path";

const out = "/workspace/edu-games/hong-kong-mahjong/refs/t159-hk-fx-score";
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
  await page.goto("http://127.0.0.1:8765/?v=t159", { waitUntil: "networkidle", timeout: 40000 });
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

function fxLooksRight(state, label) {
  return !!(
    state
    && state.playing
    && state.label === label
    && state.pointerEvents === "none"
    && !state.ribbonOverflow
    && state.usesImageFrames
    && state.frameCount >= 3
    && state.hasStreaks
  );
}

async function midFx(page, type, tiles, label) {
  await page.evaluate(() => window.__mjTest.clearPaomaziFx());
  await page.evaluate(() => window.__mjTest.setPaomaziFxMs(2000));
  const played = await page.evaluate((spec) => {
    return window.__mjTest.maybePlayPaomaziFx({ type: spec.type, tiles: spec.tiles });
  }, { type, tiles });
  await page.waitForTimeout(800);
  const state = await page.evaluate(() => window.__mjTest.paomaziFxState());
  const mid = await page.evaluate(() => {
    const tiles = Array.from(document.querySelectorAll(".paomazi-fx-tile"));
    const frames = Array.from(document.querySelectorAll(".paomazi-fx-frame"));
    const visibleTiles = tiles.filter((el) => {
      const r = el.getBoundingClientRect();
      const op = Number(getComputedStyle(el).opacity);
      return r.width > 0 && r.height > 0 && op > 0.2;
    }).length;
    const visibleFrames = frames.filter((el) => Number(getComputedStyle(el).opacity) > 0.15).length;
    return { visibleTiles, visibleFrames };
  });
  return { played, state, mid, ok: played && fxLooksRight(state, label) && state.animated && mid.visibleTiles > 0 && mid.visibleFrames > 0 };
}

// ---- desktop HK start 0 + negative ----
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
  push("HK negative scores stay negative and show -40 分",
    negScores.join(",") === "-40,80,-20,-20" && negLabels.some((t) => t === "-40 分") && negClass.negative && !negLabels.join("").includes("$"),
    { negScores, negLabels, negClass });
  await page.screenshot({ path: join(out, "desktop-hk-negative.png"), fullPage: true });
  await context.close();
}

// ---- HK 自摸／食糊 mid-animation on all viewports; 開槓無特效 ----
for (const vp of VIEWPORTS) {
  const { context, page } = await openPage(vp);
  const fxHits = [];
  page.on("request", (req) => {
    if (/\/assets\/fx\//.test(req.url())) fxHits.push(req.url());
  });
  await startGame(page, "hk");
  await page.evaluate(() => window.__mjTest.hideDice());

  const selfDraw = await midFx(page, "self_draw", ["Z", "5w", "5t", "5s"], "自摸");
  push(`${vp.name} HK 自摸 mid-animation uses magenta frames`, selfDraw.ok, { selfDraw, hits: fxHits.length });
  await page.screenshot({ path: join(out, `${vp.name}-hk-fx-selfdraw.png`), fullPage: true });

  const win = await midFx(page, "win", ["Z", "1w", "9w", "E"], "食糊");
  push(`${vp.name} HK 食糊 mid-animation uses red frames`, win.ok, win);
  await page.screenshot({ path: join(out, `${vp.name}-hk-fx-win.png`), fullPage: true });

  const kong = await page.evaluate(() => {
    window.__mjTest.clearPaomaziFx();
    const played = window.__mjTest.maybePlayPaomaziFx({ type: "kong", tiles: ["Z", "Z", "Z", "Z"] });
    const concealed = window.__mjTest.maybePlayPaomaziFx({ type: "concealed_kong", tiles: ["F", "F", "F", "F"] });
    return { played, concealed, state: window.__mjTest.paomaziFxState() };
  });
  push(`${vp.name} HK 開槓／暗槓 do not play FX`,
    kong.played === false && kong.concealed === false && !kong.state.playing, kong);
  if (vp.name === "desktop") {
    await page.screenshot({ path: join(out, "desktop-hk-no-kong-fx.png"), fullPage: true });
  }

  const kongHits = fxHits.filter((url) => /kong-gold|concealed-purple/.test(url));
  push(`${vp.name} HK game does not request 開槓／暗槓 frames`, kongHits.length === 0, { kongHits });
  await page.evaluate(() => window.__mjTest.clearPaomaziFx());
  await context.close();
}

// ---- 跑馬仔仍有開槓特效 ----
{
  const { context, page } = await openPage(VIEWPORTS[0]);
  await startGame(page, "paomazi");
  await page.evaluate(() => window.__mjTest.hideDice());
  await page.evaluate(() => window.__mjTest.setPaomaziFxMs(2000));
  const kong = await midFx(page, "kong", ["Z", "Z", "Z", "Z"], "開槓");
  push("desktop paomazi still plays 開槓 FX", kong.ok, kong);
  await page.screenshot({ path: join(out, "desktop-paomazi-fx-kong.png"), fullPage: true });
  await page.evaluate(() => window.__mjTest.clearPaomaziFx());
  await context.close();
}

// ---- 連線路徑：playNetEvent（refreshOnline／onlineAction 共用）同樣觸發 ----
{
  const { context, page } = await openPage(VIEWPORTS[0]);
  await page.waitForSelector("#screen-lobby.active", { timeout: 25000 });
  const onlineView = {
    roomId: "t159-room",
    code: "15901",
    mySeat: 0,
    amHost: true,
    status: "playing",
    phase: "discard",
    eventSeq: 20,
    version: 4,
    roundNumber: 1,
    dealerSeat: 0,
    roundWind: "東",
    scores: [0, 0, 0, 0],
    dice: [2, 5, 3],
    tilesLeft: 80,
    handCounts: [14, 13, 13, 13],
    myHand: ["1w", "2w", "3w", "4w", "5w", "6w", "7w", "8w", "9w", "1t", "2t", "3t", "4t", "5t"],
    melds: [[], [], [], []],
    rivers: [[], [], [], []],
    flowers: [[], [], [], []],
    lastDiscard: null,
    claim: null,
    settlement: null,
    recentEvents: [],
    rules: { variant: "hk", minFan: 0, maxFan: 13, includeFlowers: true, winMode: "both" },
    players: [
      { seat: 0, name: "同學甲", avatar: "", isAi: false, isEmpty: false, ready: true, score: 0, connected: true },
      { seat: 1, name: "同學乙", avatar: "", isAi: false, isEmpty: false, ready: true, score: 0, connected: true },
      { seat: 2, name: "電腦二", avatar: "", isAi: true, isEmpty: false, ready: true, score: 0, connected: true },
      { seat: 3, name: "電腦三", avatar: "", isAi: true, isEmpty: false, ready: true, score: 0, connected: true },
    ],
    currentTurn: 0,
    selfActions: { canDiscard: true, canWin: false, concealedKongs: [], addedKongs: [] },
  };
  const entered = await page.evaluate((view) => {
    const first = window.__mjTest.presentOnlineRefresh(null, view, { skipDice: true });
    window.__mjTest.setPaomaziFxMs(2000);
    return { variant: window.__mjTest.variant(), scores: window.__mjTest.scores && window.__mjTest.scores(), first };
  }, onlineView);
  push("online hook enters HK room at 0 分",
    entered.variant && entered.variant.variant === "hk"
    && (entered.scores || []).join(",") === "0,0,0,0",
    entered);

  await page.evaluate(() => window.__mjTest.clearPaomaziFx());
  const netWin = await page.evaluate(() => {
    window.__mjTest.playNetEvent({ type: "win", seat: 0, tiles: ["Z", "1w", "9w", "E"] });
    return window.__mjTest.paomaziFxState();
  });
  await page.waitForTimeout(800);
  const netWinMid = await page.evaluate(() => window.__mjTest.paomaziFxState());
  push("online playNetEvent 食糊 plays same red FX", fxLooksRight(netWinMid, "食糊") && netWinMid.animated, { netWin, netWinMid });
  await page.screenshot({ path: join(out, "desktop-hk-online-fx-win.png"), fullPage: true });

  const netSelf = await page.evaluate(() => {
    window.__mjTest.clearPaomaziFx();
    window.__mjTest.playNetEvent({ type: "self_draw", seat: 0, tiles: ["Z", "5w", "5t", "5s"] });
    return window.__mjTest.paomaziFxState();
  });
  await page.waitForTimeout(800);
  const netSelfMid = await page.evaluate(() => window.__mjTest.paomaziFxState());
  push("online playNetEvent 自摸 plays same magenta FX", fxLooksRight(netSelfMid, "自摸") && netSelfMid.animated, { netSelf, netSelfMid });
  await page.screenshot({ path: join(out, "desktop-hk-online-fx-selfdraw.png"), fullPage: true });

  const netKong = await page.evaluate(() => {
    window.__mjTest.clearPaomaziFx();
    window.__mjTest.playNetEvent({ type: "kong", seat: 0, tiles: ["Z", "Z", "Z", "Z"] });
    const kong = window.__mjTest.paomaziFxState();
    window.__mjTest.playNetEvent({ type: "concealed_kong", seat: 1, tiles: ["F", "F", "F", "F"] });
    return { kong, after: window.__mjTest.paomaziFxState() };
  });
  push("online playNetEvent 開槓／暗槓 do not play FX in HK room",
    !netKong.kong.playing && !netKong.after.playing, netKong);

  await page.evaluate(() => window.__mjTest.clearPaomaziFx());
  await context.close();
}

const failed = results.filter((r) => !r.ok);
writeFileSync(join(out, "results.json"), JSON.stringify({ passed: results.length - failed.length, total: results.length, results }, null, 2));
console.log(`\n${results.length - failed.length}/${results.length} passed`);
await browser.close();
if (failed.length) process.exit(1);

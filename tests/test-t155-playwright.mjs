import { chromium } from "playwright-core";
import { mkdirSync } from "fs";
import { join } from "path";

const out = "/workspace/edu-games/hong-kong-mahjong/refs/t155-ai-discard-reveal";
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
  await page.goto("http://127.0.0.1:8765/?v=t155", { waitUntil: "networkidle", timeout: 40000 });
  await page.waitForFunction(() => window.__mjTest && window.__mjTest.simulateOnlineViews, { timeout: 20000 });
  return { context, page };
}

function players() {
  return [
    { seat: 0, name: "李主任", avatar: "", isAi: false, isEmpty: false, ready: true, score: 1000, connected: true },
    { seat: 1, name: "電腦一", avatar: "", isAi: true, isEmpty: false, ready: true, score: 1000, connected: true },
    { seat: 2, name: "電腦二", avatar: "", isAi: true, isEmpty: false, ready: true, score: 1000, connected: true },
    { seat: 3, name: "電腦三", avatar: "", isAi: true, isEmpty: false, ready: true, score: 1000, connected: true },
  ];
}

function baseView(overrides = {}) {
  return {
    roomId: "t155-demo",
    code: "T155",
    mySeat: 0,
    amHost: true,
    dealerSeat: 0,
    roundWind: "東",
    roundNumber: 1,
    rules: { variant: "hk", winMode: "both", minFan: 2, maxFan: 8, includeFlowers: false, aiLevel: "正常" },
    scores: [1000, 1000, 1000, 1000],
    currentTurn: 1,
    phase: "claim",
    status: "playing",
    dice: [3, 5, 2],
    tilesLeft: 68,
    handCounts: [13, 13, 13, 13],
    myHand: ["1w", "2w", "3w", "4w", "5w", "6w", "7w", "8w", "1t", "2t", "3t", "4t", "5t"],
    drawnTile: null,
    melds: [[], [], [], []],
    rivers: [["1s", "4s"], ["7s", "8s"], ["2t", "6t"], ["9s"]],
    flowers: [[], [], [], []],
    lastDiscard: { seat: 3, tile: "9s" },
    selfActions: { canDiscard: false, canWin: false, concealedKongs: [], addedKongs: [] },
    claim: null,
    settlement: null,
    version: 4,
    eventSeq: 10,
    recentEvents: [],
    players: players(),
    log: [],
    ...overrides,
  };
}

async function readFrame(page) {
  return page.evaluate(() => {
    const wrap = document.getElementById("latest-discard-wrap");
    const frame = document.getElementById("latest-discard");
    const center = document.querySelector(".table-center");
    const screen = document.getElementById("screen-game");
    if (!wrap || !frame) return { visible: false };
    const wr = wrap.getBoundingClientRect();
    const fr = frame.getBoundingClientRect();
    const scr = screen ? screen.getBoundingClientRect() : wr;
    const img = frame.querySelector("img.tile-img");
    const overflow = wr.right > scr.right + 2 || wr.bottom > scr.bottom + 2 || wr.left < scr.left - 2 || wr.top < 0;
    return {
      visible: !wrap.hidden && wr.width > 0 && wr.height > 0,
      hidden: !!wrap.hidden,
      tile: wrap.dataset.tile || "",
      aiReveal: wrap.dataset.aiReveal || "",
      hasClass: wrap.classList.contains("is-ai-reveal"),
      img: img ? img.getAttribute("src") : "",
      label: wrap.querySelector(".latest-discard-label")?.textContent || "",
      hint: document.getElementById("hint")?.textContent || "",
      timer: document.getElementById("claim-timer")?.textContent || "",
      overflow,
      inCenter: !!(center && center.contains(wrap)),
      width: Math.round(wr.width),
      height: Math.round(wr.height),
    };
  });
}

async function injectReveal(page, options = {}) {
  const variant = options.variant || "hk";
  const revealMs = options.revealMs != null ? options.revealMs : 20000;
  const withClaim = !!options.withClaim;
  const twoDiscards = !!options.twoDiscards;
  const previous = baseView({
    rules: { variant, winMode: "both", minFan: variant === "paomazi" ? 0 : 2, maxFan: variant === "paomazi" ? 13 : 8, includeFlowers: false, aiLevel: "正常" },
  });
  const events = twoDiscards
    ? [
      { type: "discard", seat: 1, tile: "Z", seq: 11, label: "紅中" },
      { type: "discard", seat: 2, tile: "5w", seq: 12, label: "五萬" },
    ]
    : [
      { type: "discard", seat: 1, tile: "Z", seq: 11, label: "紅中" },
    ];
  const last = twoDiscards
    ? { seat: 2, tile: "5w" }
    : { seat: 1, tile: "Z" };
  const rivers = twoDiscards
    ? [["1s", "4s"], ["7s", "8s", "Z"], ["2t", "6t", "5w"], ["9s"]]
    : [["1s", "4s"], ["7s", "8s", "Z"], ["2t", "6t"], ["9s"]];
  const next = baseView({
    ...previous,
    eventSeq: twoDiscards ? 12 : 11,
    version: 5,
    rivers,
    lastDiscard: last,
    currentTurn: last.seat,
    phase: withClaim ? "claim" : "claim",
    claim: withClaim
      ? { kind: "discard", tile: last.tile, fromSeat: last.seat, actions: ["pong"], chiCombos: [], patternName: "", totalFan: 0 }
      : null,
  });
  return page.evaluate(({ previous, next, events, revealMs }) => {
    window.__mjTest.setAiDiscardRevealMs(revealMs);
    return window.__mjTest.simulateOnlineViews(previous, next, events);
  }, { previous, next, events, revealMs });
}

async function runViewport(viewport, { screenshot, variant, withClaim }) {
  const { context, page } = await openPage(viewport);
  try {
    const timing = await injectReveal(page, { revealMs: 20000, variant, withClaim });
    await page.waitForTimeout(250);
    const frame = await readFrame(page);
    const hook = await page.evaluate(() => window.__mjTest.aiDiscardTiming());
    const okFrame = frame.visible && frame.tile === "Z" && (frame.img || "").includes("dragon_c.png")
      && frame.hasClass && frame.aiReveal === "1" && !frame.overflow && frame.inCenter;
    push(`${viewport.name}${variant === "paomazi" ? " 跑馬仔" : ""} 電腦出牌黃框可見且係紅中`, okFrame, { frame, hook, timing });
    if (screenshot) {
      await page.screenshot({ path: join(out, screenshot), fullPage: true });
    }
    if (withClaim) {
      const claimOk = (frame.timer || "").includes("睇清楚") || (frame.hint || "").includes("黃框");
      push(`${viewport.name} 食牌倒數未開始，先提示睇清楚`, claimOk, { timer: frame.timer, hint: frame.hint });
    }
    const hookDefault = await page.evaluate(() => window.__mjTest.aiDiscardTiming());
    push(`${viewport.name} hook 預設 2000、而家拉長方便截圖`, hookDefault.defaultRevealMs === 2000 && hookDefault.revealMs === 20000, hookDefault);
  } catch (err) {
    push(`${viewport.name} threw`, false, String(err && err.message || err));
    try { await page.screenshot({ path: join(out, `${viewport.name}-error.png`), fullPage: true }); } catch (e) {}
  } finally {
    await context.close();
  }
}

// 視覺：桌面、手機直向必須拍；橫向／iPad 一併拍。
await runViewport(VIEWPORTS[0], { screenshot: "desktop-ai-discard-reveal.png", variant: "hk", withClaim: true });
await runViewport(VIEWPORTS[1], { screenshot: "phone-portrait-ai-discard-reveal.png", variant: "hk", withClaim: true });
await runViewport(VIEWPORTS[2], { screenshot: "phone-landscape-ai-discard-reveal.png", variant: "hk" });
await runViewport(VIEWPORTS[3], { screenshot: "ipad-portrait-ai-discard-reveal.png", variant: "hk" });
await runViewport(VIEWPORTS[4], { screenshot: "ipad-landscape-ai-discard-reveal.png", variant: "hk" });
await runViewport(VIEWPORTS[0], { screenshot: "desktop-paomazi-ai-discard-reveal.png", variant: "paomazi" });

// 真 2 秒：第一隻紅中要留夠 2 秒，之後先換成五萬。
{
  const { context, page } = await openPage(VIEWPORTS[0]);
  try {
    await injectReveal(page, { revealMs: 2000, twoDiscards: true });
    await page.waitForTimeout(400);
    const at400 = await readFrame(page);
    const t400 = await page.evaluate(() => window.__mjTest.aiDiscardTiming());
    push("2000ms 設定下 0.4 秒仍顯示紅中而且等候未完", at400.visible && at400.tile === "Z" && t400.active && t400.remainingMs > 1000, { at400, t400 });
    await page.waitForTimeout(800);
    const at1200 = await readFrame(page);
    const t1200 = await page.evaluate(() => window.__mjTest.aiDiscardTiming());
    push("1.2 秒仍然係紅中，未跳去下一手", at1200.visible && at1200.tile === "Z" && t1200.active, { at1200, t1200 });
    await page.waitForTimeout(1100);
    const at2300 = await readFrame(page);
    const t2300 = await page.evaluate(() => window.__mjTest.aiDiscardTiming());
    push("2.3 秒之後先提示下一隻電腦出牌（五萬）", at2300.visible && at2300.tile === "5w" && (at2300.img || "").includes("man_5.png"), { at2300, t2300 });
    await page.screenshot({ path: join(out, "desktop-second-ai-discard.png"), fullPage: true });
  } catch (err) {
    push("2 秒時序 threw", false, String(err && err.message || err));
    try { await page.screenshot({ path: join(out, "timing-error.png"), fullPage: true }); } catch (e) {}
  } finally {
    await context.close();
  }
}

const failed = results.filter((row) => !row.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
await browser.close();
if (failed.length) process.exit(1);

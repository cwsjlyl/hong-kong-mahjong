// t163 定稿包 Playwright：對齊 t161 黃框／6 秒食牌窗（唔依賴 t162 8 秒或放大黃框）。
// 必須以定稿套用後、含牌面 assets 嘅目錄做靜態根（本包只有 fx 圖，唔好直接用帶 t162 嘅 game/）。
import { chromium } from "playwright-core";
import { mkdirSync, writeFileSync } from "fs";
import { join } from "path";

const out = process.env.MJ_SHOTS || "/workspace/edu-games/hong-kong-mahjong/refs/t163-publish-screens";
mkdirSync(out, { recursive: true });

const PORT = process.env.MJ_PORT || "8765";
const BASE = `http://127.0.0.1:${PORT}`;

const browser = await chromium.launch({
  executablePath: "/usr/bin/google-chrome-stable",
  headless: true,
  args: ["--no-sandbox", "--disable-gpu"],
});

const results = [];
function push(name, ok, info) {
  results.push({ name, ok, info });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${info ? " " + JSON.stringify(info).slice(0, 1400) : ""}`);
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

async function openPage(viewport, query = "v=t163") {
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    deviceScaleFactor: viewport.width <= 500 ? 2 : 1,
    isMobile: viewport.isMobile,
    hasTouch: true,
    locale: "zh-HK",
  });
  const page = await context.newPage();
  page.on("pageerror", (err) => console.log("PAGEERROR", err.message));
  await page.goto(`${BASE}/?${query}`, { waitUntil: "networkidle", timeout: 40000 });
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
  await page.waitForTimeout(400);
  await page.evaluate((v) => {
    if (window.__mjTest && window.__mjTest.setVariant) {
      window.__mjTest.setVariant(v === "paomazi" ? "paomazi" : "hk", "both");
    }
  }, variant);
  await tap(page, "#btn-quick");
  await page.waitForSelector("#screen-game.active", { timeout: 25000 });
  await settleDice(page);
}

function inspectFn() {
  const overlapArea = (a, b, pad = 1) => {
    if (!a || !b) return 0;
    const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
    const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
    return (w > pad && h > pad) ? Math.round(w * h) : 0;
  };
  const hud = document.getElementById("game-hud");
  const brand = document.querySelector(".brand");
  const title = document.querySelector(".brand-titles h1");
  const controls = document.querySelector(".header-controls");
  const topbar = document.querySelector("header.topbar");
  const sound = document.getElementById("btn-sound-toggle");
  const settings = document.getElementById("btn-settings");
  const badge = document.getElementById("db-status-badge");
  const table = document.querySelector(".table-center");
  const screen = document.getElementById("screen-game");
  const lobby = document.getElementById("screen-lobby");
  const horse = document.getElementById("score-horse");
  const pattern = document.getElementById("score-pattern");
  const scoreModal = document.getElementById("modal-score");
  const hr = hud ? hud.getBoundingClientRect() : null;
  const cr = controls ? controls.getBoundingClientRect() : null;
  const tr = topbar ? topbar.getBoundingClientRect() : null;
  const styleHud = hud ? getComputedStyle(hud) : null;
  const styleBrand = brand ? getComputedStyle(brand) : null;
  const controlsOverflow = cr && (cr.right > window.innerWidth + 2 || cr.top < -2);
  const hudOverflowViewport = hr && (hr.left < -2 || hr.right > window.innerWidth + 2);
  const hudOverflowTopbar = hr && tr && (hr.top + 1 < tr.top || hr.bottom - 1 > tr.bottom + 8);
  return {
    inGame: document.body.classList.contains("in-game"),
    lobbyActive: !!(lobby && lobby.classList.contains("active")),
    gameActive: !!(screen && screen.classList.contains("active")),
    pageTitle: document.title,
    brandDisplay: styleBrand ? styleBrand.display : "missing",
    hudDisplay: styleHud ? styleHud.display : "missing",
    title: title ? title.textContent : "",
    heroAlt: (document.getElementById("hero-title-logo") && document.getElementById("hero-title-logo").alt) || "",
    heroFallback: (document.getElementById("hero-title-fallback") && document.getElementById("hero-title-fallback").textContent) || "",
    round: (document.getElementById("round-label") && document.getElementById("round-label").textContent) || "",
    dealer: (document.getElementById("dealer-label") && document.getElementById("dealer-label").textContent) || "",
    turn: (document.getElementById("turn-label") && document.getElementById("turn-label").textContent) || "",
    tiles: (document.getElementById("tiles-label") && document.getElementById("tiles-label").textContent) || "",
    labelsInTableCenter: !!(table && table.querySelector("#round-label, #dealer-label, #tiles-label, #turn-label")),
    hudInTopbar: !!(hud && hud.closest("header.topbar")),
    hudRect: hr ? { x: Math.round(hr.x), y: Math.round(hr.y), w: Math.round(hr.width), h: Math.round(hr.height) } : null,
    controlsRect: cr ? { x: Math.round(cr.x), y: Math.round(cr.y), w: Math.round(cr.width), h: Math.round(cr.height) } : null,
    overlapControls: overlapArea(hr, cr),
    overlapSound: sound ? overlapArea(hr, sound.getBoundingClientRect()) : 0,
    overlapSettings: settings ? overlapArea(hr, settings.getBoundingClientRect()) : 0,
    overlapBadge: badge ? overlapArea(hr, badge.getBoundingClientRect()) : 0,
    hudOverflowViewport,
    hudOverflowTopbar,
    controlsOverflow,
    soundVisible: !!(sound && getComputedStyle(sound).display !== "none" && sound.getBoundingClientRect().width > 0),
    settingsVisible: !!(settings && getComputedStyle(settings).display !== "none" && settings.getBoundingClientRect().width > 0),
    tableBare: !!(table && table.classList.contains("is-bare")),
    settlementOpen: !!(scoreModal && scoreModal.classList.contains("active")),
    horseHidden: !horse || horse.classList.contains("hidden") || getComputedStyle(horse).display === "none",
    horseText: horse ? horse.textContent : "",
    patternText: pattern ? pattern.textContent : "",
    scoreTitle: (document.getElementById("score-title") && document.getElementById("score-title").textContent) || "",
  };
}

async function inspect(page) {
  return page.evaluate(inspectFn);
}

function hudOk(info, { inGame = true } = {}) {
  if (!inGame) {
    return info.lobbyActive
      && info.pageTitle === "放左工，開枱啦！"
      && info.title === "放左工，開枱啦！"
      && info.brandDisplay !== "none"
      && (info.hudDisplay === "none" || !info.gameActive);
  }
  return info.inGame
    && info.gameActive
    && info.brandDisplay === "none"
    && info.hudDisplay === "flex"
    && info.hudInTopbar
    && !info.labelsInTableCenter
    && /風圈/.test(info.round)
    && /^莊家 /.test(info.dealer)
    && (/到 .+ 出牌/.test(info.turn) || /等食牌/.test(info.turn) || /計緊分|流局|擲緊骰/.test(info.turn))
    && /牌牆 \d+ 隻/.test(info.tiles)
    && info.overlapControls === 0
    && info.overlapSound === 0
    && info.overlapSettings === 0
    && !info.hudOverflowViewport
    && info.soundVisible
    && info.settingsVisible
    && !info.title.includes("放咗工");
}

const selfDrawSettlement = {
  kind: "win",
  variant: "paomazi",
  isSelfDraw: true,
  isRobKong: false,
  winnerSeat: 0,
  patternName: "推倒胡 · 中馬",
  horseHit: true,
  horseTile: "5t",
  horseLabel: "五筒",
  breakdown: [
    { name: "基本分", points: 10, note: "底分 10 分" },
    { name: "中馬", points: 10, note: "獎馬 五筒，中咗，每份加 10 分" },
    { name: "自摸", points: 0, note: "三家各畀 20 分" },
  ],
  rawFan: 0,
  scoredFan: 0,
  capped: false,
  payPerPlayer: 20,
  winnerGain: 60,
  unit: 20,
  baseScore: 10,
  deltas: [60, -20, -20, -20],
  scores: [60, -20, -20, -20],
  hand: ["1w", "2w", "3w", "4w", "5w", "6w", "7w", "8w", "9w", "1t", "2t", "3t", "E", "E"],
  melds: [],
};

const discardSettlement = {
  kind: "win",
  variant: "paomazi",
  isSelfDraw: false,
  isRobKong: false,
  winnerSeat: 0,
  patternName: "推倒胡",
  horseHit: false,
  horseTile: null,
  horseLabel: "",
  breakdown: [
    { name: "基本分", points: 10, note: "底分 10 分" },
    { name: "點炮", points: 0, note: "出銃者畀 10 分" },
  ],
  rawFan: 0,
  scoredFan: 0,
  capped: false,
  payPerPlayer: 10,
  winnerGain: 10,
  unit: 10,
  baseScore: 10,
  deltas: [10, -10, 0, 0],
  scores: [10, -10, 0, 0],
  hand: ["1w", "2w", "3w", "4w", "5w", "6w", "7w", "8w", "9w", "1t", "2t", "3t", "E", "E"],
  melds: [],
};

async function showPaoSettlement(page, settlement) {
  await page.evaluate((data) => {
    if (window.__mjTest && window.__mjTest.setPaomaziFxMs) window.__mjTest.setPaomaziFxMs(0);
    if (window.__mjTest && window.__mjTest.clearPaomaziFx) window.__mjTest.clearPaomaziFx();
    if (window.__mjTest && window.__mjTest.setVariant) window.__mjTest.setVariant("paomazi", "both");
    window.__mjTest.forceSelfDrawSettlement(data);
  }, settlement);
  await page.waitForSelector("#modal-score.active", { timeout: 10000 });
}

// ---- lobby still shows game title ----
for (const vp of VIEWPORTS) {
  const { context, page } = await openPage(vp);
  await page.waitForSelector("#screen-lobby.active", { timeout: 25000 });
  const info = await inspect(page);
  push(`${vp.name} lobby keeps 放左工，開枱啦！ and brand, HUD hidden`,
    hudOk(info, { inGame: false }) && (info.heroAlt === "放左工，開枱啦！" || info.heroFallback.includes("放左工")),
    { pageTitle: info.pageTitle, title: info.title, brandDisplay: info.brandDisplay, hudDisplay: info.hudDisplay, heroAlt: info.heroAlt });
  await page.screenshot({ path: join(out, `${vp.name}-lobby.png`), fullPage: true });
  await context.close();
}

// ---- in-game HUD: HK + paomazi, all viewports ----
for (const variant of ["hk", "paomazi"]) {
  for (const vp of VIEWPORTS) {
    const { context, page } = await openPage(vp);
    await startGame(page, variant);
    const info = await inspect(page);
    const okHud = hudOk(info, { inGame: true });
    push(`${vp.name} ${variant} in-game HUD in top-left, brand hidden, no overlap`,
      okHud,
      {
        round: info.round, dealer: info.dealer, turn: info.turn, tiles: info.tiles,
        brandDisplay: info.brandDisplay, hudDisplay: info.hudDisplay,
        overlapControls: info.overlapControls, overlapSound: info.overlapSound,
        overlapSettings: info.overlapSettings, hudOverflowViewport: info.hudOverflowViewport,
        hudOverflowTopbar: info.hudOverflowTopbar, labelsInTableCenter: info.labelsInTableCenter,
        tableBare: info.tableBare, hudRect: info.hudRect, controlsRect: info.controlsRect,
      });
    await page.screenshot({ path: join(out, `${vp.name}-${variant}-hud.png`), fullPage: true });
    await context.close();
  }
}

// ---- claim phase wording: 等食牌 ----
{
  const { context, page } = await openPage(VIEWPORTS[0], "demoClaim=1&v=t163");
  await page.waitForSelector("#screen-game.active", { timeout: 25000 });
  await settleDice(page);
  await page.waitForFunction(() => {
    const turn = document.getElementById("turn-label");
    return turn && /等食牌/.test(turn.textContent || "");
  }, { timeout: 12000 }).catch(() => {});
  await page.evaluate(() => { if (window.__mjTest && window.__mjTest.holdClaim) window.__mjTest.holdClaim(180000); });
  const info = await inspect(page);
  push("desktop HK demoClaim turn HUD says 等食牌, not that it is the discarder's turn to play",
    info.inGame && /等食牌/.test(info.turn) && !/^到 .+ 出牌$/.test(info.turn),
    { turn: info.turn, dealer: info.dealer, tiles: info.tiles });
  await page.screenshot({ path: join(out, "desktop-hk-claim-hud.png"), fullPage: true });
  await context.close();
}

// ---- paomazi settlements: self-draw shows horse, discard does not ----
for (const vp of VIEWPORTS) {
  const { context, page } = await openPage(vp);
  await startGame(page, "paomazi");
  await showPaoSettlement(page, selfDrawSettlement);
  const info = await inspect(page);
  push(`${vp.name} paomazi self-draw settlement shows 獎馬 and 中馬 pattern`,
    info.settlementOpen && !info.horseHidden && /獎馬/.test(info.horseText) && /中馬/.test(info.horseText + info.patternText)
    && info.patternText === "推倒胡 · 中馬" && info.scoreTitle === "自摸",
    { horseHidden: info.horseHidden, horseText: info.horseText, patternText: info.patternText, scoreTitle: info.scoreTitle });
  await page.screenshot({ path: join(out, `${vp.name}-paomazi-selfdraw-horse.png`), fullPage: true });
  await context.close();
}

for (const vp of [VIEWPORTS[0], VIEWPORTS[1], VIEWPORTS[2], VIEWPORTS[4]]) {
  const { context, page } = await openPage(vp);
  await startGame(page, "paomazi");
  await showPaoSettlement(page, discardSettlement);
  const info = await inspect(page);
  push(`${vp.name} paomazi discard settlement has no 獎馬, pattern is 推倒胡`,
    info.settlementOpen && info.horseHidden && !/獎馬/.test(info.horseText)
    && info.patternText === "推倒胡" && info.scoreTitle === "食糊",
    { horseHidden: info.horseHidden, horseText: info.horseText, patternText: info.patternText, scoreTitle: info.scoreTitle });
  await page.screenshot({ path: join(out, `${vp.name}-paomazi-discard-no-horse.png`), fullPage: true });
  await context.close();
}

// HK settlement should also not show horse
{
  const { context, page } = await openPage(VIEWPORTS[0]);
  await startGame(page, "hk");
  await page.evaluate(() => {
    window.__mjTest.forceSelfDrawSettlement({
      kind: "win",
      isSelfDraw: true,
      isRobKong: false,
      winnerSeat: 0,
      patternName: "平胡",
      breakdown: [{ name: "平胡", fan: 1 }],
      rawFan: 1,
      scoredFan: 1,
      capped: false,
      deltas: [3, -1, -1, -1],
      scores: [3, -1, -1, -1],
      hand: ["1w", "2w", "3w", "4w", "5w", "6w", "7w", "8w", "9w", "E", "E"],
      melds: [],
    });
  });
  const info = await inspect(page);
  push("desktop HK self-draw settlement does not show 獎馬",
    info.settlementOpen && info.horseHidden && !/獎馬/.test(info.horseText),
    { horseHidden: info.horseHidden, horseText: info.horseText, patternText: info.patternText });
  await page.screenshot({ path: join(out, "desktop-hk-selfdraw-no-horse.png"), fullPage: true });
  await context.close();
}

const failed = results.filter((row) => !row.ok);
writeFileSync(join(out, "playwright-results.json"), JSON.stringify({
  port: PORT,
  passed: results.length - failed.length,
  total: results.length,
  results,
}, null, 2));
console.log(`\n${results.length - failed.length}/${results.length} passed (port ${PORT})`);
await browser.close();
if (failed.length) process.exit(1);

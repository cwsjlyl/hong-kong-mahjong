import { chromium } from "playwright-core";
import { mkdirSync } from "fs";
import { join } from "path";

const out = "/workspace/edu-games/hong-kong-mahjong/refs/t151-draw-pass-dealer";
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
  await page.goto("http://127.0.0.1:8765/?v=t151", { waitUntil: "networkidle", timeout: 40000 });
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

async function drawUi(page) {
  return page.evaluate(() => {
    const banner = document.getElementById("draw-banner");
    const modal = document.getElementById("modal-score");
    const hint = document.getElementById("hint");
    const oppTiles = [...document.querySelectorAll(".opp .backs .tile")];
    const openFaces = oppTiles.filter((tile) => tile.dataset.code && !tile.classList.contains("back"));
    const backs = oppTiles.filter((tile) => tile.classList.contains("back"));
    const openBoxes = [...document.querySelectorAll(".opp .backs.is-open")];
    const winds = [0, 1, 2, 3].map((v) => document.getElementById(`wind-p${v}`)?.textContent || "");
    const dealer = document.getElementById("dealer-label")?.textContent || "";
    const dice = document.getElementById("dice");
    const screen = document.getElementById("screen-game");
    const overflow = [...document.querySelectorAll(".opp .backs.is-open, .wind-badge, #dealer-label")].map((el) => {
      const r = el.getBoundingClientRect();
      const felt = document.getElementById("felt")?.getBoundingClientRect();
      const clipped = felt
        ? r.left < felt.left - 4 || r.right > felt.right + 4 || r.top < felt.top - 4 || r.bottom > felt.bottom + 8
        : false;
      return {
        id: el.id || el.className,
        w: Math.round(r.width),
        h: Math.round(r.height),
        clipped,
        offscreen: r.width > 0 && (r.right < 0 || r.left > (window.innerWidth + 2) || r.bottom < 0 || r.top > window.innerHeight + 2),
      };
    });
    return {
      bannerText: banner && banner.textContent.trim(),
      bannerHidden: !banner || banner.hidden,
      modalOpen: !!(modal && modal.classList.contains("active")),
      hint: hint ? hint.textContent : "",
      openFaceCount: openFaces.length,
      backCount: backs.length,
      openBoxCount: openBoxes.length,
      codes: openFaces.map((tile) => tile.dataset.code),
      winds,
      dealer,
      diceHidden: !dice || dice.hidden || dice.classList.contains("is-away"),
      dealing: !!(screen && screen.classList.contains("is-dealing")),
      revealClass: !!(screen && screen.classList.contains("is-draw-reveal")),
      timing: window.__mjTest && window.__mjTest.drawTiming ? window.__mjTest.drawTiming() : null,
      view: window.__mjTest && window.__mjTest.view ? (() => {
        const v = window.__mjTest.view();
        return v ? {
          dealerSeat: v.dealerSeat,
          phase: v.phase,
          kind: v.settlement && v.settlement.kind,
          scores: v.scores,
          revealed: Array.isArray(v.revealedHands) ? v.revealedHands.map((h) => (h || []).length) : null,
        } : null;
      })() : null,
      overflow,
    };
  });
}

function layoutOk(info) {
  return Array.isArray(info.overflow) && info.overflow.every((row) => !row.offscreen);
}

// Production defaults stay 5s; hook exists for tests only.
{
  const { context, page } = await openPage(VIEWPORTS[0]);
  await startGame(page, "hk");
  const timing = await page.evaluate(() => window.__mjTest.drawTiming());
  push("生產開牌等候預設 5 秒，橫額約 1.6 秒", timing && timing.defaultRevealMs === 5000 && timing.defaultBannerMs === 1600 && timing.revealMs === 5000, timing);
  await context.close();
}

// Timing order: reveal first (no banner), then 流局 banner, then settlement. HK + paomazi.
async function runTimingAndPass(variant, viewport, shoot) {
  const { context, page } = await openPage(viewport);
  await startGame(page, variant);
  const before = await page.evaluate(() => {
    const v = window.__mjTest.view();
    return { dealerSeat: v.dealerSeat, scores: v.scores.slice(), mySeat: v.mySeat };
  });
  await page.evaluate(() => {
    window.__mjTest.setScores([1080, 960, 980, 980]);
    // 用生產 5 秒開牌等候；橫額拉長以便截圖。中段檢查要喺截圖前做，避免截圖耗時食咗等候。
    window.__mjTest.setDrawRevealMs(5000);
    window.__mjTest.setDrawBannerMs(20000);
    window.__mjTest.hideDice();
  });
  const forced = await page.evaluate(() => window.__mjTest.forceDraw());
  push(`${viewport.name} ${variant} forceDraw`, forced === true);
  await page.waitForTimeout(200);
  const reveal = await drawUi(page);
  push(`${viewport.name} ${variant} 先公開手牌、未出流局字、未結算`,
    reveal.openFaceCount >= 12 && reveal.backCount === 0 && reveal.bannerHidden === true && reveal.modalOpen === false && reveal.revealClass === true,
    { open: reveal.openFaceCount, backs: reveal.backCount, bannerHidden: reveal.bannerHidden, modal: reveal.modalOpen, hint: reveal.hint, codes: (reveal.codes || []).slice(0, 8) });
  push(`${viewport.name} ${variant} 開牌布局無越出畫面`, layoutOk(reveal), reveal.overflow);

  await page.waitForTimeout(800);
  const still = await drawUi(page);
  push(`${viewport.name} ${variant} 開牌期間仍未進入流局程序`,
    still.bannerHidden === true && still.modalOpen === false && still.openFaceCount >= 12,
    { bannerHidden: still.bannerHidden, modal: still.modalOpen, open: still.openFaceCount, timing: still.timing });
  if (shoot) await page.screenshot({ path: join(out, `${viewport.name}-${variant}-reveal.png`), fullPage: true });

  await page.waitForFunction(() => {
    const el = document.getElementById("draw-banner");
    return el && !el.hidden && (el.textContent || "").includes("流局");
  }, null, { timeout: 8000 });
  const banner = await drawUi(page);
  push(`${viewport.name} ${variant} 5秒後先出流局字、仍未結算`,
    banner.bannerText === "流局" && banner.bannerHidden === false && banner.modalOpen === false && banner.openFaceCount >= 12,
    { text: banner.bannerText, hidden: banner.bannerHidden, modal: banner.modalOpen, open: banner.openFaceCount });
  if (shoot) await page.screenshot({ path: join(out, `${viewport.name}-${variant}-banner.png`), fullPage: true });

  await page.evaluate(() => window.__mjTest.setDrawBannerMs(0));
  await page.evaluate(() => window.__mjTest.forceDraw());
  await page.waitForTimeout(250);
  const settle = await page.evaluate(() => {
    const modal = document.getElementById("modal-score");
    return {
      open: modal && modal.classList.contains("active"),
      title: document.getElementById("score-title")?.textContent,
      pays: [...document.querySelectorAll("#score-pays .pay-row")].map((row) => row.textContent),
      next: document.getElementById("btn-next")?.textContent,
      unitOk: [...document.querySelectorAll("#score-pays .pay-row")].every((row) => row.textContent.includes("分") && !row.textContent.includes("畎")),
    };
  });
  push(`${viewport.name} ${variant} 結算標題流局，單位用分，有下一局`,
    settle.open && settle.title === "流局" && settle.next === "下一局" && settle.unitOk,
    settle);
  if (shoot) await page.screenshot({ path: join(out, `${viewport.name}-${variant}-settlement.png`), fullPage: true });

  const scoresBeforeNext = await page.evaluate(() => window.__mjTest.scores());
  await tap(page, "#btn-next");
  await page.waitForTimeout(400);
  const dice = await drawUi(page);
  push(`${viewport.name} ${variant} 下一局新東擲骰`,
    dice.dealing === true || dice.diceHidden === false,
    { dealing: dice.dealing, diceHidden: dice.diceHidden, dealerSeat: dice.view && dice.view.dealerSeat, winds: dice.winds, dealer: dice.dealer });
  if (shoot) await page.screenshot({ path: join(out, `${viewport.name}-${variant}-next-dice.png`), fullPage: true });

  const expectedDealer = (before.dealerSeat + 1) % 4;
  // wait until dice animation maps to board if needed
  await page.waitForTimeout(900);
  const after = await page.evaluate(() => {
    const v = window.__mjTest.view();
    const winds = [0, 1, 2, 3].map((n) => document.getElementById(`wind-p${n}`)?.textContent || "");
    return {
      dealerSeat: v && v.dealerSeat,
      scores: v && v.scores,
      winds,
      dealerLabel: document.getElementById("dealer-label")?.textContent || "",
      eastVisual: winds.findIndex((w) => w === "東"),
    };
  });
  const mySeat = before.mySeat ?? 0;
  const expectedEastVisual = (expectedDealer - mySeat + 4) % 4;
  push(`${viewport.name} ${variant} 過莊後東位喺下家`,
    after.dealerSeat === expectedDealer && after.winds[expectedEastVisual] === "東",
    { before: before.dealerSeat, after: after.dealerSeat, expectedDealer, winds: after.winds, expectedEastVisual, dealerLabel: after.dealerLabel });
  push(`${viewport.name} ${variant} 下一局分數累積唔重置`,
    Array.isArray(after.scores) && after.scores.join(",") === scoresBeforeNext.join(","),
    { before: scoresBeforeNext, after: after.scores });
  await context.close();
}

await runTimingAndPass("hk", VIEWPORTS[0], true);
await runTimingAndPass("paomazi", VIEWPORTS[0], true);

// Layout / reveal screenshots for remaining viewports (HK), plus one paomazi phone landscape.
for (const viewport of VIEWPORTS.slice(1)) {
  const { context, page } = await openPage(viewport);
  await startGame(page, "hk");
  await page.evaluate(() => {
    window.__mjTest.setDrawRevealMs(30000);
    window.__mjTest.setDrawBannerMs(30000);
    window.__mjTest.hideDice();
  });
  await page.evaluate(() => window.__mjTest.forceDraw());
  await page.waitForTimeout(250);
  const reveal = await drawUi(page);
  push(`${viewport.name} HK 開牌可見且無遮擋`,
    reveal.openFaceCount >= 12 && reveal.backCount === 0 && reveal.bannerHidden && !reveal.modalOpen && layoutOk(reveal),
    { open: reveal.openFaceCount, backs: reveal.backCount, overflow: reveal.overflow, winds: reveal.winds });
  await page.screenshot({ path: join(out, `${viewport.name}-hk-reveal.png`), fullPage: true });

  await page.evaluate(() => {
    window.__mjTest.setDrawRevealMs(0);
    window.__mjTest.setDrawBannerMs(30000);
    window.__mjTest.forceDraw();
  });
  await page.waitForTimeout(200);
  const banner = await drawUi(page);
  push(`${viewport.name} HK 流局字清晰`, banner.bannerText === "流局" && banner.bannerHidden === false && banner.modalOpen === false, { text: banner.bannerText, hidden: banner.bannerHidden });
  await page.screenshot({ path: join(out, `${viewport.name}-hk-banner.png`), fullPage: true });
  await context.close();
}

{
  const viewport = VIEWPORTS[2]; // phone landscape
  const { context, page } = await openPage(viewport);
  await startGame(page, "paomazi");
  await page.evaluate(() => {
    window.__mjTest.setDrawRevealMs(30000);
    window.__mjTest.setDrawBannerMs(30000);
    window.__mjTest.hideDice();
  });
  await page.evaluate(() => window.__mjTest.forceDraw());
  await page.waitForTimeout(250);
  const reveal = await drawUi(page);
  push("phone-landscape paomazi 開牌可見且無遮擋",
    reveal.openFaceCount >= 12 && reveal.backCount === 0 && layoutOk(reveal),
    { open: reveal.openFaceCount, overflow: reveal.overflow });
  await page.screenshot({ path: join(out, "phone-landscape-paomazi-reveal.png"), fullPage: true });
  await context.close();
}

const failed = results.filter((row) => !row.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
if (failed.length) {
  failed.forEach((row) => console.log("FAILED", row.name, row.info));
  await browser.close();
  process.exit(1);
}
await browser.close();

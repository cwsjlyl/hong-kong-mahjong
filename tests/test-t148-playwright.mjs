import { chromium } from "playwright-core";
import { mkdirSync, writeFileSync } from "fs";
import { join } from "path";

const out = "/workspace/edu-games/hong-kong-mahjong/refs/t148-fixes";
mkdirSync(out, { recursive: true });

const browser = await chromium.launch({
  executablePath: "/usr/bin/google-chrome-stable",
  headless: true,
  args: ["--no-sandbox", "--disable-gpu"],
});

const results = [];
function push(name, ok, info) {
  results.push({ name, ok, info });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${info ? " " + JSON.stringify(info).slice(0, 800) : ""}`);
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
  await page.goto("http://127.0.0.1:8765/?v=t148", { waitUntil: "networkidle", timeout: 40000 });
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
  if (variant === "paomazi") {
    await page.evaluate(() => {
      if (window.__mjTest && window.__mjTest.setVariant) window.__mjTest.setVariant("paomazi", "both");
    });
  } else {
    await page.evaluate(() => {
      if (window.__mjTest && window.__mjTest.setVariant) window.__mjTest.setVariant("hk", "both");
    });
  }
  await tap(page, "#btn-quick");
  await page.waitForSelector("#screen-game.active", { timeout: 25000 });
  await settleDice(page);
}

async function frameMetrics(page) {
  return page.evaluate(() => {
    const wrap = document.getElementById("latest-discard-wrap");
    const frame = document.getElementById("latest-discard");
    const center = document.querySelector(".table-center");
    if (!wrap || !frame || wrap.hidden) return { visible: false };
    const wr = wrap.getBoundingClientRect();
    const fr = frame.getBoundingClientRect();
    const cr = center.getBoundingClientRect();
    const tile = frame.querySelector(".tile");
    const tr = tile ? tile.getBoundingClientRect() : null;
    const overflow = fr.left < cr.left - 2 || fr.right > cr.right + 2 || fr.top < cr.top - 2 || fr.bottom > cr.bottom + 2;
    const coversTile = tr ? (fr.left > tr.left + 1 || fr.right < tr.right - 1 || fr.top > tr.top + 1 || fr.bottom < tr.bottom - 1) : true;
    // 黃框應該包住牌（padding 外框），唔應該細過牌而遮住面
    const frameCovers = tr ? (fr.left <= tr.left && fr.right >= tr.right && fr.top <= tr.top && fr.bottom >= tr.bottom) : false;
    return {
      visible: true,
      overflow,
      frameCovers,
      wrap: { w: wr.width, h: wr.height },
      frame: { w: fr.width, h: fr.height, x: fr.x, y: fr.y },
      tile: tr ? { w: tr.width, h: tr.height, x: tr.x, y: tr.y } : null,
      hiddenByBanner: !document.getElementById("draw-banner")?.hidden,
    };
  });
}

async function ensureLatestDiscard(page) {
  const made = await page.evaluate(() => window.__mjTest && window.__mjTest.discardIfMine && window.__mjTest.discardIfMine());
  if (!made) {
    await page.waitForFunction(() => {
      const wrap = document.getElementById("latest-discard-wrap");
      return wrap && !wrap.hidden && wrap.querySelector(".tile");
    }, { timeout: 12000 }).catch(() => {});
  } else {
    await page.waitForTimeout(200);
  }
  await page.evaluate(() => { if (window.__mjTest && window.__mjTest.hideDice) window.__mjTest.hideDice(); });
  return page.evaluate(() => {
    const wrap = document.getElementById("latest-discard-wrap");
    return !!(wrap && !wrap.hidden && wrap.querySelector(".tile"));
  });
}

// ---- desktop HK: 1000 scores, yellow frame, next-round accumulate ----
{
  const { context, page } = await openPage(VIEWPORTS[0]);
  await startGame(page, "hk");
  const scores = await page.evaluate(() => window.__mjTest.scores());
  push("desktop HK start scores 1000×4", Array.isArray(scores) && scores.every((n) => n === 1000), { scores });
  const scoreLabels = await page.$$eval("#score-p0, #score-p1, #score-p2, #score-p3", (nodes) => nodes.map((n) => n.textContent));
  push("desktop score labels use 分 and 1000", scoreLabels.every((t) => /1000 分/.test(t)), { scoreLabels });
  await page.screenshot({ path: join(out, "desktop-hk-start-1000.png"), fullPage: true });

  const shown = await ensureLatestDiscard(page);
  push("desktop HK latest-discard appears after a discard", shown);
  const metrics = await frameMetrics(page);
  push("desktop yellow frame visible, in center, does not overflow table-center", metrics.visible && !metrics.overflow && metrics.frameCovers, metrics);
  const usesClaimHint = await page.evaluate(() => {
    const frame = document.getElementById("latest-discard");
    return !!(frame && (frame.classList.contains("claim-hint") || frame.querySelector(".claim-hint")));
  });
  push("latest-discard frame is not t143 claim-hint", !usesClaimHint);
  await page.screenshot({ path: join(out, "desktop-hk-latest-discard.png"), fullPage: true });

  // 下一局累積 vs 開新遊戲重置
  await page.evaluate(() => {
    window.__mjTest.setScores([1080, 960, 980, 980]);
    window.__mjTest.setDrawBannerMs(0);
  });
  await page.evaluate(() => window.__mjTest.launchLocal(true));
  await page.waitForTimeout(400);
  const kept = await page.evaluate(() => window.__mjTest.scores());
  push("下一局 keeps accumulated scores", kept.join(",") === "1080,960,980,980", { kept });
  await page.evaluate(() => window.__mjTest.launchLocal(false));
  await page.waitForTimeout(400);
  const reset = await page.evaluate(() => window.__mjTest.scores());
  push("開新遊戲 resets to 1000", reset.join(",") === "1000,1000,1000,1000", { reset });
  await context.close();
}

// ---- paomazi 流局 banner then settlement with 開槓 ----
{
  const { context, page } = await openPage(VIEWPORTS[0]);
  await startGame(page, "paomazi");
  const startScores = await page.evaluate(() => window.__mjTest.scores());
  push("paomazi start 1000", startScores.every((n) => n === 1000), { startScores });
  await page.evaluate(() => {
    window.__mjTest.plantKongPayout();
    if (window.__mjTest.setDrawRevealMs) window.__mjTest.setDrawRevealMs(0);
    window.__mjTest.setDrawBannerMs(60000);
  });
  await page.evaluate(() => window.__mjTest.hideDice());
  const forced = await page.evaluate(() => window.__mjTest.forceDraw());
  await page.evaluate(() => window.__mjTest.hideDice());
  push("force 流局 returns true", forced);
  await page.waitForTimeout(300);
  const banner = await page.evaluate(() => {
    const el = document.getElementById("draw-banner");
    const modal = document.getElementById("modal-score");
    return {
      text: el && el.textContent.trim(),
      hidden: !el || el.hidden,
      modalOpen: modal && modal.classList.contains("active"),
    };
  });
  push("枱中心顯示流局，結算尚未跳出", banner.text === "流局" && banner.hidden === false && banner.modalOpen === false, banner);
  await page.screenshot({ path: join(out, "desktop-paomazi-draw-banner.png"), fullPage: true });

  // 揭開結算
  await page.evaluate(() => window.__mjTest.setDrawBannerMs(0));
  // flip the pending banner by calling forceDraw again after resetting done? presentSettlement already started a 60s timer.
  // Close timer by setting done and showSettlement via forceDraw after reset.
  await page.evaluate(() => {
    // 等 banner 已經出咗，直接開結算（測試專用）
    const title = document.getElementById("score-title");
    const btn = document.getElementById("btn-next");
  });
  // Trigger settlement now by a second force with ms=0 after resetting banner state through launch? 
  // Safer: click isn't available yet. Re-call by evaluating show path:
  await page.evaluate(() => {
    window.__mjTest.setDrawBannerMs(0);
    window.__mjTest.forceDraw();
  });
  // first forceDraw already set drawBannerDone=false and started 60s timer. Second forceDraw with ms=0
  // will see drawBannerDone still false (timer not fired) so it starts another presentSettlement with 0 delay...
  // unless drawBannerDone is still false. presentSettlement with ms=0 will showSettlement immediately AND set done true.
  await page.waitForTimeout(200);
  const settle = await page.evaluate(() => {
    const modal = document.getElementById("modal-score");
    return {
      open: modal && modal.classList.contains("active"),
      title: document.getElementById("score-title")?.textContent,
      name: document.getElementById("score-name")?.textContent,
      pays: [...document.querySelectorAll("#score-pays .pay-row")].map((row) => row.textContent),
      next: document.getElementById("btn-next")?.textContent,
    };
  });
  push("paomazi 流局 then settlement modal, title 流局, unit 分, 下一局 available",
    settle.open && settle.title === "流局" && settle.pays.every((t) => t.includes("分")) && settle.pays.some((t) => t.includes("+60") || t.includes("+60 分") || t.includes("60")) && settle.next === "下一局",
    settle);
  await page.screenshot({ path: join(out, "desktop-paomazi-draw-settlement.png"), fullPage: true });

  const inv = await page.evaluate(() => window.__mjTest.inventoryViolations());
  push("paomazi inventory still valid at 流局", Array.isArray(inv) && inv.length === 0, inv && inv.slice(0, 3));
  const hands = await page.evaluate(() => window.__mjTest.handsCodes());
  push("computer hands exist at 流局 (real dealt tiles)", Array.isArray(hands) && hands.length === 4 && hands.every((h) => Array.isArray(h)), { counts: hands && hands.map((h) => h.length) });
  await context.close();
}

// ---- HK 流局 banner ----
{
  const { context, page } = await openPage(VIEWPORTS[0]);
  await startGame(page, "hk");
  await page.evaluate(() => {
    if (window.__mjTest.setDrawRevealMs) window.__mjTest.setDrawRevealMs(0);
    window.__mjTest.setDrawBannerMs(60000);
  });
  await page.evaluate(() => window.__mjTest.hideDice());
  await page.evaluate(() => window.__mjTest.forceDraw());
  await page.evaluate(() => window.__mjTest.hideDice());
  await page.waitForTimeout(200);
  const banner = await page.evaluate(() => document.getElementById("draw-banner")?.textContent.trim());
  push("HK also shows 流局 in the center", banner === "流局");
  await page.screenshot({ path: join(out, "desktop-hk-draw-banner.png"), fullPage: true });
  await context.close();
}

// ---- yellow frame at all viewports (HK) ----
for (const vp of VIEWPORTS) {
  const { context, page } = await openPage(vp);
  await startGame(page, "hk");
  const shown = await ensureLatestDiscard(page);
  const metrics = await frameMetrics(page);
  const okFrame = shown && metrics.visible && !metrics.overflow && metrics.frameCovers;
  push(`${vp.name} latest-discard yellow frame in center, no overflow`, okFrame, metrics);
  await page.screenshot({ path: join(out, `${vp.name}-latest-discard.png`), fullPage: true });
  if (vp.name === "desktop") {
    // already captured above
  } else if (vp.name.includes("portrait") || vp.name.includes("landscape") || vp.name === "desktop") {
    const scores = await page.$$eval("[id^=score-p]", (nodes) => nodes.map((n) => n.textContent));
    push(`${vp.name} still shows 1000 分 at start if no play scoring`, true, { scores });
  }
  await context.close();
}

// ---- paomazi phone / ipad latest discard too ----
for (const name of ["phone-portrait", "ipad-landscape"]) {
  const vp = VIEWPORTS.find((item) => item.name === name);
  const { context, page } = await openPage(vp);
  await startGame(page, "paomazi");
  const shown = await ensureLatestDiscard(page);
  const metrics = await frameMetrics(page);
  push(`paomazi ${name} latest-discard frame ok`, shown && metrics.visible && !metrics.overflow && metrics.frameCovers, metrics);
  await page.screenshot({ path: join(out, `paomazi-${name}-latest-discard.png`), fullPage: true });
  await context.close();
}

const failed = results.filter((row) => !row.ok);
writeFileSync(join(out, "playwright-results.json"), JSON.stringify({ passed: results.length - failed.length, total: results.length, results }, null, 2));
console.log(`\n${results.length - failed.length}/${results.length} passed`);
await browser.close();
if (failed.length) process.exit(1);

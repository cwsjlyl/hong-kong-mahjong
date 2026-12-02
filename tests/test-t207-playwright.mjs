import { chromium } from "playwright-core";
import { spawn } from "child_process";
import { existsSync, mkdirSync, writeFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, "..");
const game = root;
const shotDir = join(root, "refs/t207-wall-count-exhaustive-draw/screenshots");
mkdirSync(shotDir, { recursive: true });

const PORT = process.env.MJ_PORT || "8807";
const ORIGIN = `http://127.0.0.1:${PORT}`;

const results = [];
function ok(name, cond, info) {
  results.push({ name, ok: !!cond, info: info || "" });
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${info ? " — " + JSON.stringify(info).slice(0, 1200) : ""}`);
}

function startServer() {
  return spawn("python3", ["-m", "http.server", PORT, "--bind", "127.0.0.1"], { cwd: game, stdio: "pipe" });
}
async function waitServer() {
  const t0 = Date.now();
  while (Date.now() - t0 < 8000) {
    try { if ((await fetch(ORIGIN + "/index.html")).ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error("server not ready " + ORIGIN);
}

async function boot(page, query) {
  await page.goto(`${ORIGIN}/?${query}`, { waitUntil: "networkidle", timeout: 40000 });
  await page.waitForSelector("#screen-lobby.active", { timeout: 25000 });
  await page.evaluate(() => {
    window.__mjTest.setSound(false);
    window.__mjTest.setAiLevel("魚腩");
  });
}

async function startUntilDiscard(page, opts = {}) {
  await page.evaluate((opts) => {
    if (opts.variant === "paomazi") window.__mjTest.setVariant("paomazi", "both");
    else window.__mjTest.setVariant("hk", "both", "full");
    if (Object.prototype.hasOwnProperty.call(opts, "flowers")) window.__mjTest.setIncludeFlowers(!!opts.flowers);
    window.__mjTest.launchLocal(false);
  }, opts);
  await page.waitForSelector("#screen-game.active", { timeout: 30000 });
  await page.evaluate(() => window.__mjTest.hideDice && window.__mjTest.hideDice());
  await page.waitForFunction(() => {
    const v = window.__mjTest && window.__mjTest.view && window.__mjTest.view();
    return v && v.phase === "discard" && v.currentTurn === 0 && v.selfActions && v.selfActions.canDiscard;
  }, { timeout: 25000 });
}

function hud() {
  const v = window.__mjTest.view();
  const flowers = (v.flowers || []).reduce((n, list) => n + (list ? list.length : 0), 0);
  const hands = (v.handCounts || []).reduce((n, c) => n + (c || 0), 0);
  return {
    tilesLabel: (document.getElementById("tiles-label") && document.getElementById("tiles-label").textContent) || "",
    tilesLeft: v.tilesLeft,
    phase: v.phase,
    hands,
    flowers,
    settlement: v.settlement && v.settlement.kind,
    pattern: v.settlement && v.settlement.patternName,
  };
}

const server = startServer();
let browser;
try {
  await waitServer();
  browser = await chromium.launch({
    executablePath: "/usr/bin/google-chrome-stable",
    headless: true,
    args: ["--no-sandbox", "--disable-gpu"],
  });

  // 1. 無花香港牌開局 83
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "zh-HK" });
    const page = await context.newPage();
    page.on("pageerror", (err) => console.log("PAGEERROR", err.message));
    await boot(page, "v=t207-noflower");
    await startUntilDiscard(page, { variant: "hk", flowers: false });
    const info = await page.evaluate(hud);
    ok("單機無花開局牌牆 83，標籤一致",
      info.tilesLeft === 83 && info.tilesLabel === "牌牆 83 隻" && info.hands === 53 && info.flowers === 0,
      info);
    await page.screenshot({ path: join(shotDir, "offline-hk-no-flower-wall-83.png"), type: "png" });
    ok("screenshot offline-hk-no-flower-wall-83", existsSync(join(shotDir, "offline-hk-no-flower-wall-83.png")));
    await context.close();
  }

  // 2. 有花香港牌開局 = 144 - 已發 - 補花
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "zh-HK" });
    const page = await context.newPage();
    await boot(page, "v=t207-flower");
    await startUntilDiscard(page, { variant: "hk", flowers: true });
    const info = await page.evaluate(hud);
    const expected = 144 - info.hands - info.flowers;
    ok("單機有花開局：總 144 體系，牌牆 = 144 - 已發 - 已補花",
      info.hands === 53 && info.tilesLeft === expected && info.tilesLabel === `牌牆 ${expected} 隻` && expected <= 91,
      { ...info, expected, used: info.hands + info.flowers });
    await page.screenshot({ path: join(shotDir, "offline-hk-with-flowers-wall.png"), type: "png" });
    ok("screenshot offline-hk-with-flowers-wall", existsSync(join(shotDir, "offline-hk-with-flowers-wall.png")));
    await context.close();
  }

  // 3. 跑馬仔開局 83
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "zh-HK" });
    const page = await context.newPage();
    await boot(page, "v=t207-pao");
    await startUntilDiscard(page, { variant: "paomazi" });
    const info = await page.evaluate(hud);
    ok("單機跑馬仔開局牌牆 83（無花 136 體系）",
      info.tilesLeft === 83 && info.tilesLabel === "牌牆 83 隻" && info.flowers === 0,
      info);
    await page.screenshot({ path: join(shotDir, "offline-paomazi-wall-83.png"), type: "png" });
    ok("screenshot offline-paomazi-wall-83", existsSync(join(shotDir, "offline-paomazi-wall-83.png")));
    await context.close();
  }

  // 4. 連線視圖開局 83 與有花剩餘
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "zh-HK" });
    const page = await context.newPage();
    await boot(page, "v=t207-online");
    await startUntilDiscard(page, { variant: "hk", flowers: false });
    await page.evaluate(() => {
      const players = [0, 1, 2, 3].map((seat) => ({
        seat, name: seat === 0 ? "我" : `電腦${seat}`, isAi: seat !== 0, avatar: "",
      }));
      const base = {
        mySeat: 0, phase: "discard", currentTurn: 0, players,
        scores: [0, 0, 0, 0],
        myHand: ["1w", "2w", "3w", "4w", "5w", "6w", "7w", "8w", "9w", "1t", "2t", "3t", "4t"],
        rivers: [[], [], [], []], melds: [[], [], [], []], flowers: [[], [], [], []],
        lastDiscard: null, handCounts: [14, 13, 13, 13], dealerSeat: 0,
        roundWind: "東", roundNumber: 1,
        selfActions: { canWin: false, canDiscard: true, concealedKongs: [], addedKongs: [] },
        claim: null,
      };
      const noFlower = { ...base, tilesLeft: 83, rules: { variant: "hk", minFan: 2, maxFan: 8, includeFlowers: false, chongMode: "full" } };
      window.__mjTest.simulateOnlineViews(null, noFlower, []);
    });
    await page.waitForTimeout(200);
    const online83 = await page.evaluate(hud);
    ok("連線視圖無花開局牌牆 83",
      online83.tilesLeft === 83 && online83.tilesLabel === "牌牆 83 隻", online83);
    await page.screenshot({ path: join(shotDir, "online-hk-no-flower-wall-83.png"), type: "png" });
    ok("screenshot online-hk-no-flower-wall-83", existsSync(join(shotDir, "online-hk-no-flower-wall-83.png")));

    await page.evaluate(() => {
      const v = window.__mjTest.view();
      const players = [0, 1, 2, 3].map((seat) => ({
        seat, name: seat === 0 ? "我" : `電腦${seat}`, isAi: seat !== 0, avatar: "",
      }));
      const flowers = [["H1"], [], ["H8"], []];
      const used = 53 + 2;
      const view = {
        mySeat: 0, phase: "discard", currentTurn: 0, players,
        scores: [0, 0, 0, 0],
        myHand: ["1w", "2w", "3w", "4w", "5w", "6w", "7w", "8w", "9w", "1t", "2t", "3t", "4t"],
        rivers: [[], [], [], []], melds: [[], [], [], []], flowers,
        lastDiscard: null, handCounts: [14, 13, 13, 13], tilesLeft: 144 - used,
        dealerSeat: 0, roundWind: "東", roundNumber: 1,
        selfActions: { canWin: false, canDiscard: true, concealedKongs: [], addedKongs: [] },
        claim: null,
        rules: { variant: "hk", minFan: 2, maxFan: 8, includeFlowers: true, chongMode: "full" },
      };
      window.__mjTest.simulateOnlineViews(null, view, []);
    });
    await page.waitForTimeout(200);
    const onlineF = await page.evaluate(hud);
    ok("連線視圖有花開局牌牆 = 144 - 53 - 2 = 89",
      onlineF.tilesLeft === 89 && onlineF.tilesLabel === "牌牆 89 隻" && onlineF.flowers === 2, onlineF);
    await page.screenshot({ path: join(shotDir, "online-hk-with-flowers-wall.png"), type: "png" });
    ok("screenshot online-hk-with-flowers-wall", existsSync(join(shotDir, "online-hk-with-flowers-wall.png")));
    await context.close();
  }

  async function playToDraw(page, flowers, variant, shot) {
    await startUntilDiscard(page, { variant, flowers });
    const planted = flowers
      ? await page.evaluate(() => {
          const v = window.__mjTest.view();
          const tile = (v.myHand || []).slice(-1)[0];
          if (!tile) return false;
          window.__mjTest.selectHandById(tile.id);
          return { ok: true, id: tile.id, keepFlowers: true };
        })
      : await page.evaluate(() => window.__mjTest.setupNoClaimSelfDiscard());
    const wall = await page.evaluate(() => window.__mjTest.setWallLeft(0));
    ok(`${shot} 佈局：牆已 0，尚未流局`,
      planted && planted.ok && wall && wall.left === 0 && wall.tilesLeft === 0, { planted, wall });
    if (!flowers) await page.evaluate((id) => window.__mjTest.selectHandById(id), planted.id);
    await page.waitForSelector("#btn-discard", { state: "visible", timeout: 5000 });
    const stillPlaying = await page.evaluate(hud);
    ok(`${shot} 牌牆 0 但仍未流局（等打出後無人食糊）`,
      stillPlaying.tilesLeft === 0 && stillPlaying.tilesLabel === "牌牆 0 隻" && stillPlaying.phase === "discard"
      && stillPlaying.settlement !== "draw", stillPlaying);
    await page.locator("#btn-discard").click();
    const passBtn = page.locator(".claim-buttons .act-pass, .claim-window button.act-pass");
    try {
      await passBtn.waitFor({ state: "visible", timeout: 1500 });
      await passBtn.click();
    } catch (err) { /* 無人可食，唔使撳過 */ }
    await page.waitForSelector("#modal-score.active", { timeout: 10000 });
    const after = await page.evaluate(() => {
      const modal = document.getElementById("modal-score");
      return {
        open: !!(modal && modal.classList.contains("active")),
        text: (modal && modal.innerText) || "",
        kind: window.__mjTest.view() && window.__mjTest.view().settlement && window.__mjTest.view().settlement.kind,
        pattern: window.__mjTest.view() && window.__mjTest.view().settlement && window.__mjTest.view().settlement.patternName,
      };
    });
    ok(`${shot} 摸完（牆 0）打出後無人食糊先流局`,
      after.open && after.kind === "draw" && /流局/.test(after.pattern || after.text), after);
    await page.screenshot({ path: join(shotDir, shot), type: "png" });
    ok(`screenshot ${shot}`, existsSync(join(shotDir, shot)));
  }

  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "zh-HK" });
    const page = await context.newPage();
    await boot(page, "v=t207-draw-nof");
    await playToDraw(page, false, "hk", "offline-no-flower-exhaustive-draw.png");
    await context.close();
  }
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "zh-HK" });
    const page = await context.newPage();
    await boot(page, "v=t207-draw-f");
    await playToDraw(page, true, "hk", "offline-with-flowers-exhaustive-draw.png");
    await context.close();
  }
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "zh-HK" });
    const page = await context.newPage();
    await boot(page, "v=t207-draw-pao");
    await playToDraw(page, false, "paomazi", "offline-paomazi-exhaustive-draw.png");
    await context.close();
  }
} catch (err) {
  ok("playwright crashed", false, { message: err.message, stack: String(err.stack || "").slice(0, 700) });
} finally {
  if (browser) await browser.close();
  if (server && !server.killed) {
    server.kill("SIGTERM");
    await new Promise((r) => setTimeout(r, 300));
    try { server.kill("SIGKILL"); } catch {}
  }
}

const failed = results.filter((r) => !r.ok);
const report = { failed: failed.length, passed: results.filter((r) => r.ok).length, total: results.length, failedNames: failed.map((r) => r.name) };
writeFileSync(join(shotDir, "report.json"), JSON.stringify(report, null, 2));
console.log(`\n${report.passed}/${report.total} passed`);
if (failed.length) process.exitCode = 1;

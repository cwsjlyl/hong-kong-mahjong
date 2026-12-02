import { chromium } from "playwright-core";
import { spawn } from "child_process";
import { existsSync, mkdirSync, writeFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, "..");
const game = root;
const shotDir = join(root, "refs/t206-claim-wait-20s/screenshots");
mkdirSync(shotDir, { recursive: true });

const PORT = process.env.MJ_PORT || "8806";
const ORIGIN = `http://127.0.0.1:${PORT}`;

const results = [];
function ok(name, cond, info) {
  results.push({ name, ok: !!cond, info: info || "" });
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${info ? " — " + JSON.stringify(info).slice(0, 1100) : ""}`);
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

function claimInfo() {
  const timing = window.__mjTest.claimTiming();
  const timer = document.getElementById("claim-timer");
  const win = document.querySelector(".claim-window");
  return {
    waitMs: timing && timing.waitMs,
    thinkMs: timing && timing.thinkMs,
    deadline: timing && timing.deadline,
    secondsLeft: timing && timing.secondsLeft,
    remainingMs: timing && timing.remainingMs,
    timerText: timer ? timer.textContent.replace(/\s+/g, " ").trim() : "",
    hasWindow: !!(win && win.getClientRects().length),
    revealing: !!(timer && /睇清楚/.test(timer.textContent)),
    phase: window.__mjTest.view() && window.__mjTest.view().phase,
    currentTurn: window.__mjTest.view() && window.__mjTest.view().currentTurn,
    claimActions: window.__mjTest.view() && window.__mjTest.view().claim && window.__mjTest.view().claim.actions,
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

  // ---- 1. 單機有食牌機會：20 秒倒數 ----
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "zh-HK" });
    const page = await context.newPage();
    page.on("pageerror", (err) => console.log("PAGEERROR", err.message));
    await page.goto(`${ORIGIN}/?demoClaim=1&v=t206`, { waitUntil: "networkidle", timeout: 40000 });
    // ?demoClaim=1 會自動開單機局，唔經大廳。
    await page.waitForSelector("#screen-game.active", { timeout: 30000 });
    await page.evaluate(() => {
      window.__mjTest.setSound(false);
      window.__mjTest.setAiLevel("魚腩");
      window.__mjTest.setAiDiscardRevealMs(0);
      window.__mjTest.hideDice && window.__mjTest.hideDice();
    });
    await page.waitForFunction(() => {
      const t = window.__mjTest && window.__mjTest.claimTiming && window.__mjTest.claimTiming();
      const timer = document.getElementById("claim-timer");
      const text = timer ? timer.textContent : "";
      return t && t.deadline > 0 && t.secondsLeft >= 19 && /秒/.test(text) && !/睇清楚/.test(text);
    }, { timeout: 20000 });
    const info = await page.evaluate(claimInfo);
    const secs = info.secondsLeft;
    ok("單機有食牌機會：waitMs=20000，倒數 20 或 19 秒，畫面顯示 20 秒",
      info.waitMs === 20000 && info.thinkMs === 5000 && info.hasWindow
      && (secs === 20 || secs === 19)
      && /仲有/.test(info.timerText) && /(20|19)/.test(info.timerText) && /秒諗清楚/.test(info.timerText)
      && Array.isArray(info.claimActions) && info.claimActions.length > 0,
      info);
    await page.screenshot({ path: join(shotDir, "offline-claim-wait-20s.png"), type: "png" });
    ok("screenshot offline-claim-wait-20s", existsSync(join(shotDir, "offline-claim-wait-20s.png")));
    await page.evaluate(() => window.__mjTest.holdClaim && window.__mjTest.holdClaim(180000));
    await context.close();
  }

  // ---- 2. 單機無人可食：唔開 20 秒窗，約 2 秒揭示後繼續 ----
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "zh-HK" });
    const page = await context.newPage();
    await page.goto(`${ORIGIN}/?v=t206-noclaim`, { waitUntil: "networkidle", timeout: 40000 });
    await page.waitForSelector("#screen-lobby.active", { timeout: 25000 });
    await page.evaluate(() => {
      window.__mjTest.setSound(false);
      window.__mjTest.setAiLevel("魚腩");
      window.__mjTest.setVariant("hk", "both", "full");
      window.__mjTest.launchLocal(false);
    });
    await page.waitForSelector("#screen-game.active", { timeout: 30000 });
    await page.evaluate(() => {
      window.__mjTest.hideDice && window.__mjTest.hideDice();
      window.__mjTest.setAiDiscardRevealMs(2000);
    });
    const planted = await page.evaluate(() => window.__mjTest.setupNoClaimSelfDiscard());
    ok("已佈局無人可食嘅自打出", !!(planted && planted.ok && planted.code === "9s"), planted);
    await page.evaluate((id) => window.__mjTest.selectHandById(id), planted.id);
    await page.waitForSelector("#btn-discard", { state: "visible", timeout: 5000 });
    const t0 = Date.now();
    await page.locator("#btn-discard").click();
    const immediately = await page.evaluate(claimInfo);
    ok("打出當下：冇 20 秒食牌考慮窗（無人可上／碰／開槓／食糊）",
      immediately.hasWindow === false && !immediately.deadline
      && immediately.timerText === ""
      && immediately.phase === "claim",
      immediately);
    await page.screenshot({ path: join(shotDir, "offline-no-claim-no-20s.png"), type: "png" });
    ok("screenshot offline-no-claim-no-20s", existsSync(join(shotDir, "offline-no-claim-no-20s.png")));
    await page.waitForFunction(() => {
      const v = window.__mjTest.view();
      return v && v.phase === "discard" && v.currentTurn !== 0;
    }, { timeout: 8000 });
    const elapsed = Date.now() - t0;
    const after = await page.evaluate(claimInfo);
    ok("無人可食時約 2 秒揭示後已過牌，冇等滿 20 秒",
      elapsed >= 1500 && elapsed < 8000 && after.phase === "discard" && after.currentTurn !== 0 && !after.hasWindow,
      { elapsed, after });
    await context.close();
  }

  // ---- 3. 連線視圖：有機會 20 秒；跑馬仔碰亦 20 秒 ----
  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "zh-HK" });
    const page = await context.newPage();
    await page.goto(`${ORIGIN}/?v=t206-online`, { waitUntil: "networkidle", timeout: 40000 });
    await page.waitForSelector("#screen-lobby.active", { timeout: 25000 });
    await page.evaluate(() => {
      window.__mjTest.setSound(false);
      window.__mjTest.setAiLevel("魚腩");
      window.__mjTest.setVariant("hk", "both", "full");
      window.__mjTest.launchLocal(false);
    });
    await page.waitForSelector("#screen-game.active", { timeout: 30000 });
    await page.evaluate(() => {
      window.__mjTest.hideDice && window.__mjTest.hideDice();
      window.__mjTest.setAiDiscardRevealMs(0);
    });

    const onlineClaim = await page.evaluate(() => {
      const players = [0, 1, 2, 3].map((seat) => ({
        seat, name: seat === 0 ? "我" : `電腦${seat}`, isAi: seat !== 0, avatar: "",
      }));
      const view = {
        mySeat: 0,
        phase: "claim",
        currentTurn: 2,
        players,
        scores: [0, 0, 0, 0],
        myHand: ["1w", "2w", "3w", "4w", "5w", "6w", "7w", "8w", "9w", "1t", "2t", "3t", "3t"],
        rivers: [[], [], ["3t"], []],
        melds: [[], [], [], []],
        flowers: [[], [], [], []],
        lastDiscard: { seat: 2, tile: "3t" },
        handCounts: [13, 13, 13, 13],
        tilesLeft: 40,
        dealerSeat: 0,
        roundWind: "東",
        roundNumber: 1,
        selfActions: { canWin: false, canDiscard: false, concealedKongs: [], addedKongs: [] },
        claim: {
          kind: "claim", fromSeat: 2, tile: "3t",
          actions: ["pong", "chi"], chiCombos: [], totalFan: 0, patternName: "",
        },
        rules: { variant: "hk", minFan: 2, maxFan: 8, chongMode: "full" },
        recentEvents: [{ type: "discard", seat: 2, tile: "3t" }],
      };
      window.__mjTest.simulateOnlineViews(null, view, view.recentEvents);
      return true;
    });
    await page.waitForFunction(() => {
      const t = window.__mjTest.claimTiming();
      const timer = document.getElementById("claim-timer");
      return t && t.deadline > 0 && t.secondsLeft >= 19 && timer && /秒諗清楚/.test(timer.textContent);
    }, { timeout: 10000 });
    const info = await page.evaluate(claimInfo);
    ok("連線視圖有食牌機會：20 秒倒數",
      onlineClaim && info.waitMs === 20000 && info.hasWindow && (info.secondsLeft === 20 || info.secondsLeft === 19)
      && /20|19/.test(info.timerText),
      info);
    await page.screenshot({ path: join(shotDir, "online-claim-wait-20s.png"), type: "png" });
    ok("screenshot online-claim-wait-20s", existsSync(join(shotDir, "online-claim-wait-20s.png")));

    const pao = await page.evaluate(() => {
      window.__mjTest.setVariant("paomazi", "both");
      window.__mjTest.setAiDiscardRevealMs(0);
      const players = [0, 1, 2, 3].map((seat) => ({
        seat, name: seat === 0 ? "我" : `電腦${seat}`, isAi: seat !== 0, avatar: "",
      }));
      const view = {
        mySeat: 0,
        phase: "claim",
        currentTurn: 1,
        players,
        scores: [0, 0, 0, 0],
        myHand: ["5w", "5w", "1t", "2t", "3t", "4t", "6t", "7t", "8t", "1s", "2s", "3s", "4s"],
        rivers: [[], ["5w"], [], []],
        melds: [[], [], [], []],
        flowers: [[], [], [], []],
        lastDiscard: { seat: 1, tile: "5w" },
        handCounts: [13, 13, 13, 13],
        tilesLeft: 40,
        dealerSeat: 0,
        roundWind: "東",
        roundNumber: 1,
        selfActions: { canWin: false, canDiscard: false, concealedKongs: [], addedKongs: [] },
        claim: { kind: "claim", fromSeat: 1, tile: "5w", actions: ["pong"], chiCombos: [], totalFan: 0, patternName: "" },
        rules: { variant: "paomazi", winMode: "both", minFan: 0, maxFan: 13 },
        recentEvents: [{ type: "discard", seat: 1, tile: "5w" }],
      };
      window.__mjTest.simulateOnlineViews(null, view, view.recentEvents);
      return true;
    });
    await page.waitForFunction(() => {
      const t = window.__mjTest.claimTiming();
      const timer = document.getElementById("claim-timer");
      return t && t.deadline > 0 && t.secondsLeft >= 19 && timer && /秒諗清楚/.test(timer.textContent);
    }, { timeout: 10000 });
    const paoInfo = await page.evaluate(claimInfo);
    ok("跑馬仔有碰機會亦用 20 秒考慮窗",
      pao && paoInfo.waitMs === 20000 && paoInfo.hasWindow && (paoInfo.secondsLeft === 20 || paoInfo.secondsLeft === 19)
      && (paoInfo.claimActions || []).includes("pong") && !(paoInfo.claimActions || []).includes("chi"),
      paoInfo);
    await page.screenshot({ path: join(shotDir, "online-paomazi-pong-wait-20s.png"), type: "png" });
    ok("screenshot online-paomazi-pong-wait-20s", existsSync(join(shotDir, "online-paomazi-pong-wait-20s.png")));

    const noClaim = await page.evaluate(() => {
      const players = [0, 1, 2, 3].map((seat) => ({
        seat, name: seat === 0 ? "我" : `電腦${seat}`, isAi: seat !== 0, avatar: "",
      }));
      const view = {
        mySeat: 0,
        phase: "discard",
        currentTurn: 1,
        players,
        scores: [0, 0, 0, 0],
        myHand: ["1w", "2w", "3w", "4w", "5w", "6w", "7w", "8w", "9w", "1t", "2t", "3t", "4t"],
        rivers: [["9s"], [], [], []],
        melds: [[], [], [], []],
        flowers: [[], [], [], []],
        lastDiscard: { seat: 0, tile: "9s" },
        handCounts: [13, 13, 14, 13],
        tilesLeft: 40,
        dealerSeat: 0,
        roundWind: "東",
        roundNumber: 1,
        selfActions: { canWin: false, canDiscard: false, concealedKongs: [], addedKongs: [] },
        claim: null,
        rules: { variant: "hk", minFan: 2, maxFan: 8, chongMode: "full" },
        recentEvents: [{ type: "discard", seat: 0, tile: "9s" }],
      };
      window.__mjTest.simulateOnlineViews(null, view, view.recentEvents);
      return true;
    });
    await page.waitForTimeout(200);
    const none = await page.evaluate(claimInfo);
    ok("連線視圖無人可食：唔開 20 秒考慮窗",
      noClaim && !none.hasWindow && !none.deadline && none.timerText === "" && none.phase === "discard",
      none);
    await page.screenshot({ path: join(shotDir, "online-no-claim-no-20s.png"), type: "png" });
    ok("screenshot online-no-claim-no-20s", existsSync(join(shotDir, "online-no-claim-no-20s.png")));
    await context.close();
  }
} catch (err) {
  ok("playwright crashed", false, { message: err.message, stack: String(err.stack || "").slice(0, 600) });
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

import { chromium } from "playwright-core";
import { spawn } from "child_process";
import { existsSync, mkdirSync, writeFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, "..");
const game = root;
const shotDir = join(root, "refs/t201-discard-removes-hand/screenshots");
mkdirSync(shotDir, { recursive: true });

const PORT = process.env.MJ_PORT || "8799";
const ORIGIN = `http://127.0.0.1:${PORT}`;

const results = [];
function ok(name, cond, info) {
  results.push({ name, ok: !!cond, info: info || "" });
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${info ? " — " + JSON.stringify(info).slice(0, 1000) : ""}`);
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

function inspect({ discardedId, discardedCode }) {
  const tiles = [...document.querySelectorAll(".my-hand .tile")];
  const v = window.__mjTest.view();
  const wrap = document.getElementById("latest-discard-wrap");
  const frame = wrap && wrap.querySelector(".latest-discard-frame, #latest-discard");
  const frameCss = frame ? getComputedStyle(frame) : null;
  const river = [...document.querySelectorAll("#river-p0 .tile")].map((t) => ({
    code: t.dataset.code, id: t.dataset.tileId, last: t.classList.contains("last-discard"),
  }));
  const parseRgb = (c) => {
    const m = String(c || "").match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
    return m ? { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]) } : null;
  };
  const isRed = (c) => {
    const p = parseRgb(c);
    return !!(p && p.r >= 200 && p.r > p.g + 60 && p.r > p.b + 60);
  };
  return {
    phase: v && v.phase,
    currentTurn: v && v.currentTurn,
    viewHandLen: (v && v.myHand || []).length,
    stillInView: !!(v && v.myHand || []).some((t) => t.id === discardedId),
    viewCodes: (v && v.myHand || []).map((t) => (t.suit === "w" || t.suit === "t" || t.suit === "s") ? `${t.value}${t.suit}` : String(t.value)),
    domLen: tiles.length,
    stillInDom: tiles.some((t) => t.dataset.tileId === String(discardedId)),
    domCodes: tiles.map((t) => t.dataset.code),
    selectedId: window.__mjTest.selectedHandId(),
    river,
    riverHas: river.some((t) => t.id === String(discardedId) || t.code === discardedCode),
    wrapHidden: !!(wrap && wrap.hidden),
    wrapTile: wrap && wrap.dataset.tile,
    frameRed: frameCss ? isRed(frameCss.borderTopColor) : false,
    lastDiscard: v && v.lastDiscard && { seat: v.lastDiscard.seat, id: v.lastDiscard.tile && v.lastDiscard.tile.id, code: wrap && wrap.dataset.tile },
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

  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "zh-HK" });
    const page = await context.newPage();
    page.on("pageerror", (err) => console.log("PAGEERROR", err.message));
    await page.goto(`${ORIGIN}/?v=t201`, { waitUntil: "networkidle", timeout: 40000 });
    await page.waitForSelector("#screen-lobby.active", { timeout: 25000 });
    await page.evaluate(() => {
      window.__mjTest.setSound(false);
      window.__mjTest.setAiLevel("魚腩");
      window.__mjTest.setVariant("hk", "both", "full");
      window.__mjTest.launchLocal(false);
    });
    await page.waitForSelector("#screen-game.active", { timeout: 30000 });
    await page.evaluate(() => window.__mjTest.hideDice && window.__mjTest.hideDice());
    await page.waitForFunction(() => {
      const v = window.__mjTest.view();
      return v && v.phase === "discard" && v.currentTurn === 0 && v.selfActions && v.selfActions.canDiscard;
    }, { timeout: 25000 });

    const picked = await page.evaluate(() => {
      const v = window.__mjTest.view();
      const counts = {};
      for (const tile of v.myHand) {
        const code = (tile.suit === "w" || tile.suit === "t" || tile.suit === "s")
          ? `${tile.value}${tile.suit}` : String(tile.value);
        counts[code] = (counts[code] || 0) + 1;
      }
      const tile = v.myHand.find((item) => {
        const code = (item.suit === "w" || item.suit === "t" || item.suit === "s")
          ? `${item.value}${item.suit}` : String(item.value);
        return counts[code] === 1;
      }) || v.myHand[v.myHand.length - 1];
      const code = (tile.suit === "w" || tile.suit === "t" || tile.suit === "s")
        ? `${tile.value}${tile.suit}` : String(tile.value);
      window.__mjTest.selectHandById(tile.id);
      return { id: tile.id, code, handLen: v.myHand.length };
    });
    await page.waitForSelector("#btn-discard", { state: "visible", timeout: 5000 });
    await page.locator("#btn-discard").click();
    const after = await page.evaluate(inspect, { discardedId: picked.id, discardedCode: picked.code });
    ok("單機撳打出當下：手牌（engine 同 DOM）已冇嗰隻",
      after.viewHandLen === picked.handLen - 1 && !after.stillInView && after.domLen === picked.handLen - 1 && !after.stillInDom,
      { picked, after });
    ok("單機撳打出當下：河牌同中央放大紅框已有嗰隻",
      after.riverHas && !after.wrapHidden && after.wrapTile === picked.code && after.frameRed
      && after.lastDiscard && after.lastDiscard.seat === 0,
      after);
    await page.screenshot({ path: join(shotDir, "offline-after-discard-hand-cleared.png"), type: "png" });
    ok("screenshot offline-after-discard-hand-cleared", existsSync(join(shotDir, "offline-after-discard-hand-cleared.png")));
    await context.close();
  }

  {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "zh-HK" });
    const page = await context.newPage();
    await page.goto(`${ORIGIN}/?v=t201-online`, { waitUntil: "networkidle", timeout: 40000 });
    await page.waitForSelector("#screen-lobby.active", { timeout: 25000 });
    await page.evaluate(() => {
      window.__mjTest.setSound(false);
      window.__mjTest.setAiLevel("魚腩");
      window.__mjTest.setVariant("hk", "both", "full");
      window.__mjTest.launchLocal(false);
    });
    await page.waitForSelector("#screen-game.active", { timeout: 30000 });
    await page.evaluate(() => window.__mjTest.hideDice && window.__mjTest.hideDice());
    await page.waitForFunction(() => window.__mjTest.view() && window.__mjTest.view().myHand, { timeout: 25000 });

    const online = await page.evaluate(() => {
      const players = [0, 1, 2, 3].map((seat) => ({
        seat, name: seat === 0 ? "我" : `電腦${seat}`, isAi: seat !== 0, avatar: "",
      }));
      const myHand = ["1w", "2w", "3w", "4w", "5w", "6w", "7w", "8w", "9w", "1t", "2t", "3t", "7s"];
      const discarded = "7s";
      const previous = {
        mySeat: 0,
        phase: "discard",
        currentTurn: 0,
        players,
        scores: [0, 0, 0, 0],
        myHand: myHand.slice(),
        rivers: [[], [], [], []],
        melds: [[], [], [], []],
        flowers: [[], [], [], []],
        lastDiscard: null,
        handCounts: [13, 13, 13, 13],
        tilesLeft: 40,
        dealerSeat: 0,
        roundWind: "東",
        roundNumber: 1,
        selfActions: { canWin: false, canDiscard: true, concealedKongs: [], addedKongs: [] },
        rules: { variant: "hk", minFan: 2, maxFan: 8, chongMode: "full" },
      };
      window.__mjTest.simulateOnlineViews(null, previous, []);
      window.__mjTest.selectHandByCode(discarded);
      const beforeLen = window.__mjTest.view().myHand.length;
      const tile = window.__mjTest.view().myHand.find((t) => {
        const code = (t.suit === "w" || t.suit === "t" || t.suit === "s") ? `${t.value}${t.suit}` : String(t.value);
        return code === discarded;
      });
      const previewed = window.__mjTest.applySelfDiscardPreview(tile);
      const v = window.__mjTest.view();
      const tiles = [...document.querySelectorAll(".my-hand .tile")];
      const wrap = document.getElementById("latest-discard-wrap");
      const frame = wrap && wrap.querySelector(".latest-discard-frame, #latest-discard");
      const border = frame ? getComputedStyle(frame).borderTopColor : "";
      return {
        previewed,
        beforeLen,
        viewHandLen: (v.myHand || []).length,
        stillInView: (v.myHand || []).some((t) => t.id === tile.id),
        stillInDom: tiles.some((t) => t.dataset.tileId === String(tile.id) || t.dataset.code === discarded),
        domLen: tiles.length,
        wrapHidden: !!(wrap && wrap.hidden),
        wrapTile: wrap && wrap.dataset.tile,
        frameBorder: border,
        river: [...document.querySelectorAll("#river-p0 .tile")].map((t) => t.dataset.code),
        lastSeat: v.lastDiscard && v.lastDiscard.seat,
      };
    });
    ok("連線視圖打出當下：手牌已冇嗰隻，河同中央紅框已有",
      online.previewed && online.viewHandLen === online.beforeLen - 1 && !online.stillInView && !online.stillInDom
      && online.wrapTile === "7s" && !online.wrapHidden && online.river.includes("7s") && online.lastSeat === 0
      && /255,\s*82,\s*82/.test(online.frameBorder),
      online);
    await page.screenshot({ path: join(shotDir, "online-after-discard-hand-cleared.png"), type: "png" });
    ok("screenshot online-after-discard-hand-cleared", existsSync(join(shotDir, "online-after-discard-hand-cleared.png")));
    await context.close();
  }
} catch (err) {
  ok("playwright crashed", false, { message: err.message, stack: String(err.stack || "").slice(0, 500) });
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

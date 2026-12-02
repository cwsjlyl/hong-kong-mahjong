import { chromium } from "playwright-core";
import { spawn } from "child_process";
import { existsSync, mkdirSync, writeFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, "..");
const game = root;
const shotDir = join(root, "refs/t199-red-discard-yellow-select/screenshots");
mkdirSync(shotDir, { recursive: true });

const PORT = process.env.MJ_PORT || "8796";
const ORIGIN = `http://127.0.0.1:${PORT}`;

const results = [];
function ok(name, cond, info) {
  results.push({ name, ok: !!cond, info: info || "" });
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${info ? " — " + JSON.stringify(info).slice(0, 900) : ""}`);
}

const VIEWPORTS = [
  { name: "desktop-1280x800", width: 1280, height: 800, isMobile: false, file: "desktop-1280x800.png", minRiver: 33 },
  { name: "phone-portrait-390x844", width: 390, height: 844, isMobile: true, file: "phone-portrait-390x844.png", minRiver: 22 },
  { name: "phone-landscape-844x390", width: 844, height: 390, isMobile: true, file: "phone-landscape-844x390.png", minRiver: 20 },
  { name: "ipad-portrait-820x1180", width: 820, height: 1180, isMobile: true, file: "ipad-portrait-820x1180.png", minRiver: 28 },
  { name: "ipad-landscape-1180x820", width: 1180, height: 820, isMobile: true, file: "ipad-landscape-1180x820.png", minRiver: 33 },
];

function startServer() {
  return spawn("python3", ["-m", "http.server", PORT, "--bind", "127.0.0.1"], { cwd: game, stdio: "pipe" });
}

async function waitServer() {
  const t0 = Date.now();
  while (Date.now() - t0 < 8000) {
    try {
      if ((await fetch(ORIGIN + "/index.html")).ok) return;
    } catch (err) { /* retry */ }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error("server not ready " + ORIGIN);
}

async function openPage(browser, vp, query = "v=t199") {
  const context = await browser.newContext({
    viewport: { width: vp.width, height: vp.height },
    deviceScaleFactor: vp.width <= 500 ? 2 : 1,
    isMobile: vp.isMobile,
    hasTouch: true,
    locale: "zh-HK",
  });
  const page = await context.newPage();
  page.on("pageerror", (err) => console.log("PAGEERROR", err.message));
  await page.goto(`${ORIGIN}/?${query}`, { waitUntil: "networkidle", timeout: 40000 });
  await page.waitForSelector("#screen-lobby.active", { timeout: 25000 });
  await page.evaluate(() => {
    if (window.__mjTest && window.__mjTest.setSound) window.__mjTest.setSound(false);
  });
  return { context, page };
}

async function startUntilDiscard(page) {
  await page.evaluate(() => {
    window.__mjTest.setAiLevel("魚腩");
    window.__mjTest.setVariant("hk", "both", "full");
    const quick = document.getElementById("btn-quick");
    if (quick) quick.click();
    else window.__mjTest.launchLocal(false);
  });
  await page.waitForSelector("#screen-game.active", { timeout: 30000 });
  await page.waitForTimeout(500);
  await page.evaluate(() => window.__mjTest.hideDice && window.__mjTest.hideDice());
  await page.waitForFunction(() => {
    const v = window.__mjTest && window.__mjTest.view && window.__mjTest.view();
    return v && v.phase === "discard" && v.currentTurn === 0 && v.selfActions && v.selfActions.canDiscard;
  }, { timeout: 25000 });
}

const inspectColorsFn = () => {
  const parseRgb = (c) => {
    const m = String(c || "").match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
    return m ? { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]) } : null;
  };
  const isRed = (c) => {
    const p = parseRgb(c);
    return !!(p && p.r >= 200 && p.r > p.g + 60 && p.r > p.b + 60);
  };
  const isYellow = (c) => {
    const p = parseRgb(c);
    return !!(p && p.r >= 200 && p.g >= 160 && p.b < 140 && p.g > p.b + 40);
  };
  const wrap = document.getElementById("latest-discard-wrap");
  const frame = wrap && wrap.querySelector(".latest-discard-frame, #latest-discard");
  const frameCss = frame ? getComputedStyle(frame) : null;
  const last = document.querySelector(".river-pos .tile.last-discard");
  const lastCss = last ? getComputedStyle(last) : null;
  const matches = [...document.querySelectorAll(".river-pos .tile.is-river-match")].map((t) => ({
    code: t.dataset.code || "",
    last: t.classList.contains("last-discard"),
    outline: getComputedStyle(t).outlineColor,
    red: isRed(getComputedStyle(t).outlineColor),
    yellow: isYellow(getComputedStyle(t).outlineColor),
  }));
  const selected = [...document.querySelectorAll(".my-hand .tile.selected")].map((t) => ({
    code: t.dataset.code || "",
    outline: getComputedStyle(t).outlineColor,
    yellow: isYellow(getComputedStyle(t).outlineColor),
    red: isRed(getComputedStyle(t).outlineColor),
  }));
  const river = document.querySelector(".river-pos .tile.small");
  const riverBox = river ? river.getBoundingClientRect() : null;
  const frameTile = wrap && wrap.querySelector(".tile");
  const frameTileBox = frameTile ? frameTile.getBoundingClientRect() : null;
  const meld = document.querySelector(".melds .tile.small");
  const meldBox = meld ? meld.getBoundingClientRect() : null;
  const hand = document.querySelector(".my-hand .tile");
  const handBox = hand ? hand.getBoundingClientRect() : null;
  return {
    wrapVisible: !!(wrap && !wrap.hidden),
    wrapTile: wrap && wrap.dataset.tile,
    frameBorder: frameCss ? frameCss.borderTopColor : null,
    frameRed: frameCss ? isRed(frameCss.borderTopColor) : false,
    frameYellow: frameCss ? isYellow(frameCss.borderTopColor) : false,
    lastOutline: lastCss ? lastCss.outlineColor : null,
    lastRed: lastCss ? isRed(lastCss.outlineColor) : false,
    lastYellow: lastCss ? isYellow(lastCss.outlineColor) : false,
    lastCode: last && last.dataset.code,
    matches,
    selected,
    riverW: riverBox ? Math.round(riverBox.width) : 0,
    frameW: frameTileBox ? Math.round(frameTileBox.width) : 0,
    meldW: meldBox ? Math.round(meldBox.width) : 0,
    handW: handBox ? Math.round(handBox.width) : 0,
    overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth + 4,
  };
};

const server = startServer();
let browser;
try {
  await waitServer();
  browser = await chromium.launch({
    executablePath: "/usr/bin/google-chrome-stable",
    headless: true,
    args: ["--no-sandbox", "--disable-gpu"],
  });

  // ---- 1. 單機：中央紅框；選牌黃框 + 同款舊河牌黃框；剛打出若同款仍紅 ----
  {
    const { context, page } = await openPage(browser, VIEWPORTS[0]);
    await startUntilDiscard(page);
    const prepared = await page.evaluate(() => {
      const v = window.__mjTest.view();
      const tile = v.myHand[0];
      const code = (tile.suit === "w" || tile.suit === "t" || tile.suit === "s")
        ? `${tile.value}${tile.suit}` : String(tile.value);
      window.__mjTest.plantDemo({
        phase: "discard",
        currentTurn: 0,
        rivers: [[code], [code, "3t"], ["7t"], [code]],
        lastDiscard: { seat: 2, tile: "7t" },
        selectedCode: code,
      });
      return { code };
    });
    await page.waitForTimeout(200);
    const info = await page.evaluate(inspectColorsFn);
    const oldMatches = info.matches.filter((m) => !m.last);
    const latestMatch = info.matches.filter((m) => m.last);
    ok("中央最新出牌係紅框，唔係黃框", info.wrapVisible && info.wrapTile === "7t" && info.frameRed && !info.frameYellow, info);
    ok("河裏剛打出（七筒）係紅框", info.lastCode === "7t" && info.lastRed && !info.lastYellow, { lastCode: info.lastCode, lastOutline: info.lastOutline });
    ok("選手牌同同款舊河牌係黃框",
      info.selected.length === 1 && info.selected[0].code === prepared.code && info.selected[0].yellow && !info.selected[0].red
      && oldMatches.length >= 2 && oldMatches.every((m) => m.code === prepared.code && m.yellow && !m.red),
      { selected: info.selected, oldMatches });
    ok("中央放大框明顯大於河牌", info.frameW >= 64 && info.riverW > 0 && info.frameW > info.riverW + 20, { frameW: info.frameW, riverW: info.riverW, meldW: info.meldW, handW: info.handW });
    await page.screenshot({ path: join(shotDir, "center-red-latest-discard.png"), type: "png" });
    await page.screenshot({ path: join(shotDir, "select-yellow-and-center-red.png"), type: "png" });
    ok("screenshot center-red-latest-discard", existsSync(join(shotDir, "center-red-latest-discard.png")));
    ok("screenshot select-yellow-and-center-red", existsSync(join(shotDir, "select-yellow-and-center-red.png")));

    // 剛打出與所選同款：河裏那隻剛打出仍紅，其他舊河牌黃，手牌黃，中央紅
    await page.evaluate((code) => {
      window.__mjTest.plantDemo({
        phase: "discard",
        currentTurn: 0,
        rivers: [[code], [code], [code], ["9s"]],
        lastDiscard: { seat: 2, tile: code },
        selectedCode: code,
      });
    }, prepared.code);
    await page.waitForTimeout(150);
    const same = await page.evaluate(inspectColorsFn);
    const sameOld = same.matches.filter((m) => !m.last);
    const sameNew = same.matches.filter((m) => m.last);
    ok("同款時：中央同河裏剛打出仍紅，其他舊河牌同手牌黃",
      same.frameRed && sameNew.length === 1 && sameNew[0].red && !sameNew[0].yellow
      && sameOld.length >= 2 && sameOld.every((m) => m.yellow && !m.red)
      && same.selected.length === 1 && same.selected[0].yellow,
      { frameRed: same.frameRed, sameNew, sameOld, selected: same.selected });
    await page.screenshot({ path: join(shotDir, "same-code-red-priority.png"), type: "png" });
    await context.close();
  }

  // ---- 2. 未輪到：選牌黃框，中央仍紅 ----
  {
    const { context, page } = await openPage(browser, VIEWPORTS[0]);
    await startUntilDiscard(page);
    await page.evaluate(() => {
      const v = window.__mjTest.view();
      const tile = v.myHand[0];
      const code = (tile.suit === "w" || tile.suit === "t" || tile.suit === "s")
        ? `${tile.value}${tile.suit}` : String(tile.value);
      window.__mjTest.plantDemo({
        phase: "discard",
        currentTurn: 1,
        drawnTileId: null,
        rivers: [[code], [code], ["7t"], [code]],
        lastDiscard: { seat: 2, tile: "7t" },
        selectedCode: code,
      });
    });
    await page.waitForTimeout(200);
    const info = await page.evaluate(inspectColorsFn);
    const btn = await page.evaluate(() => !!document.getElementById("btn-discard"));
    ok("未輪到：手牌黃框、舊河牌黃框、中央同剛打出紅框、冇打出掣",
      info.selected.length === 1 && info.selected[0].yellow
      && info.frameRed && info.lastRed && !btn
      && info.matches.filter((m) => !m.last).every((m) => m.yellow),
      { selected: info.selected, frameRed: info.frameRed, lastRed: info.lastRed, btn, matches: info.matches });
    await page.screenshot({ path: join(shotDir, "select-not-turn-center-red.png"), type: "png" });
    ok("screenshot select-not-turn-center-red", existsSync(join(shotDir, "select-not-turn-center-red.png")));

    const tile = await page.waitForSelector(".my-hand .tile.selected", { state: "visible" });
    const box = await tile.boundingBox();
    const hit = await page.evaluate(({ x, y }) => {
      const el = document.elementFromPoint(x, y);
      return { isTile: !!(el && el.closest && el.closest(".tile.selected")) };
    }, { x: box.x + box.width / 2, y: box.y + box.height / 2 });
    ok("觸控點擊位對住手牌黃框", hit.isTile, hit);
    await context.close();
  }

  // ---- 3. 連線：他人剛打出亦紅框 ----
  {
    const { context, page } = await openPage(browser, VIEWPORTS[0]);
    await startUntilDiscard(page);
    await page.evaluate(() => {
      const players = [0, 1, 2, 3].map((seat) => ({
        seat, name: seat === 0 ? "我" : `電腦${seat}`, isAi: seat !== 0, avatar: "",
      }));
      const view = {
        mySeat: 0,
        phase: "discard",
        currentTurn: 0,
        players,
        scores: [0, 0, 0, 0],
        myHand: ["1w", "2w", "3w", "4w", "5w", "6w", "7w", "8w", "9w", "1t", "2t", "3t", "4t"],
        rivers: [[], [], ["7t"], []],
        melds: [[], [], [], []],
        flowers: [[], [], [], []],
        lastDiscard: { seat: 2, tile: "7t" },
        handCounts: [13, 13, 13, 13],
        tilesLeft: 40,
        dealerSeat: 0,
        roundWind: "東",
        roundNumber: 1,
        selfActions: { canWin: false, canDiscard: false, concealedKongs: [], addedKongs: [] },
        claim: null,
        rules: { variant: "hk", minFan: 2, maxFan: 8, chongMode: "full" },
        recentEvents: [{ type: "discard", seat: 2, tile: "7t" }],
      };
      window.__mjTest.simulateOnlineViews(null, view, view.recentEvents);
    });
    await page.waitForTimeout(200);
    const info = await page.evaluate(inspectColorsFn);
    ok("連線視圖：對家剛打出，中央同河裏都係紅框",
      info.wrapVisible && info.wrapTile === "7t" && info.frameRed && !info.frameYellow && info.lastRed,
      info);
    await page.screenshot({ path: join(shotDir, "online-other-discard-red.png"), type: "png" });
    ok("screenshot online-other-discard-red", existsSync(join(shotDir, "online-other-discard-red.png")));
    await context.close();
  }

  // ---- 4. 五個裝置佈局：細河牌 vs 中央放大紅框 ----
  for (const vp of VIEWPORTS) {
    const { context, page } = await openPage(browser, vp);
    await startUntilDiscard(page);
    await page.evaluate(() => {
      const v = window.__mjTest.view();
      const tile = v.myHand[0];
      const code = (tile.suit === "w" || tile.suit === "t" || tile.suit === "s")
        ? `${tile.value}${tile.suit}` : String(tile.value);
      window.__mjTest.plantDemo({
        phase: "discard",
        currentTurn: 0,
        rivers: [[code], [code], ["7t"], [code]],
        lastDiscard: { seat: 2, tile: "7t" },
        selectedCode: code,
      });
    });
    await page.waitForTimeout(200);
    const layout = await page.evaluate(inspectColorsFn);
    const dock = await page.evaluate(() => {
      const btn = document.getElementById("btn-discard");
      const handDock = document.getElementById("hand-dock");
      const handTiles = [...document.querySelectorAll(".my-hand .tile")];
      const box = (el) => {
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
      };
      const overlap = (a, b) => a && b && !(a.right <= b.left + 2 || a.left >= b.right - 2 || a.bottom <= b.top + 2 || a.top >= b.bottom - 2);
      const btnBox = box(btn);
      const dockBox = box(handDock);
      const hands = handTiles.map(box);
      return {
        btnVisible: !!(btn && btn.getClientRects().length),
        btnOverHand: hands.some((h) => overlap(btnBox, h)),
        btnInDock: !!(btnBox && dockBox && btnBox.top >= dockBox.top - 6 && btnBox.bottom <= dockBox.bottom + 10),
        handOverflow: hands.some((h) => h.right > window.innerWidth + 16 || h.left < -16),
      };
    });
    ok(`${vp.name} 紅框／黃框顏色正確，河牌細過中央放大框且可辨，無遮擋溢出`,
      layout.frameRed && layout.lastRed
      && layout.selected.length === 1 && layout.selected[0].yellow
      && layout.riverW >= vp.minRiver && layout.frameW > layout.riverW + 16
      && !layout.overflowX && dock.btnVisible && !dock.btnOverHand && dock.btnInDock && !dock.handOverflow,
      { layout, dock, minRiver: vp.minRiver });
    const dest = join(shotDir, vp.file);
    await page.screenshot({ path: dest, type: "png" });
    ok(`${vp.name} screenshot`, existsSync(dest), { dest, riverW: layout.riverW, frameW: layout.frameW });
    await context.close();
  }
} catch (err) {
  ok("playwright crashed", false, { message: err.message, stack: String(err.stack || "").slice(0, 500) });
} finally {
  if (browser) await browser.close();
  if (server && !server.killed) {
    server.kill("SIGTERM");
    await new Promise((r) => setTimeout(r, 300));
    try { server.kill("SIGKILL"); } catch (err) { /* ignore */ }
  }
}

const failed = results.filter((r) => !r.ok);
const report = {
  failed: failed.length,
  passed: results.filter((r) => r.ok).length,
  total: results.length,
  failedNames: failed.map((r) => r.name),
};
writeFileSync(join(shotDir, "report.json"), JSON.stringify(report, null, 2));
console.log(`\n${report.passed}/${report.total} passed`);
if (failed.length) process.exitCode = 1;

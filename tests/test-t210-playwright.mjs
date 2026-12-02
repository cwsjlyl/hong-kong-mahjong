import { chromium } from "playwright-core";
import { spawn } from "child_process";
import { existsSync, mkdirSync, writeFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, "..");
const game = join(root, "game");
const shotDir = join(root, "shots/t210-dealer-same-fan");
mkdirSync(shotDir, { recursive: true });

const PORT = process.env.MJ_PORT || "8810";
const ORIGIN = `http://127.0.0.1:${PORT}`;

const results = [];
function ok(name, cond, info) {
  results.push({ name, ok: !!cond, info: info || "" });
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${info ? " — " + JSON.stringify(info).slice(0, 1600) : ""}`);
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

const CHICKEN = {
  minFan: 0,
  chongMode: "full",
  hand: ["5w", "5w"],
  melds: [
    { type: "chi", tiles: ["1w", "2w", "3w"], concealed: false },
    { type: "chi", tiles: ["4t", "5t", "6t"], concealed: false },
    { type: "chi", tiles: ["7s", "8s", "9s"], concealed: false },
    { type: "pong", tiles: ["2s", "2s", "2s"], concealed: false },
  ],
};

const VIEWPORTS = [
  { name: "desktop", width: 1280, height: 800, isMobile: false },
  { name: "ipad-landscape", width: 1024, height: 768, isMobile: true },
  { name: "phone-landscape", width: 844, height: 390, isMobile: true },
];

async function boot(page, query) {
  await page.goto(`${ORIGIN}/?${query}`, { waitUntil: "networkidle", timeout: 40000 });
  await page.waitForSelector("#screen-lobby.active", { timeout: 25000 });
  await page.evaluate(() => {
    window.__mjTest.setSound(false);
    window.__mjTest.setAiLevel("魚腩");
    window.__mjTest.setVariant("hk", "both", "full");
    window.__mjTest.setIncludeFlowers(false);
  });
}

async function startUntilDiscard(page) {
  await page.evaluate(() => window.__mjTest.launchLocal(false));
  await page.waitForSelector("#screen-game.active", { timeout: 30000 });
  await page.evaluate(() => window.__mjTest.hideDice && window.__mjTest.hideDice());
  await page.waitForFunction(() => {
    const v = window.__mjTest && window.__mjTest.view && window.__mjTest.view();
    return v && (v.phase === "discard" || v.phase === "dice");
  }, { timeout: 25000 });
}

async function plantAndWin(page, dealerSeat) {
  const planted = await page.evaluate(({ chicken, dealerSeat }) => {
    if (window.__mjTest.setPaomaziFxMs) window.__mjTest.setPaomaziFxMs(0);
    return window.__mjTest.plantSelfDrawWin({ ...chicken, dealerSeat, winnerSeat: 0 });
  }, { chicken: CHICKEN, dealerSeat });
  if (!planted || !planted.canWin) return { planted, clicked: false, ui: null };
  await page.waitForSelector(".act-win", { timeout: 8000, state: "visible" });
  await page.click(".act-win");
  await page.waitForSelector("#modal-score.active", { timeout: 8000 });
  await page.evaluate(() => {
    if (window.__mjTest.clearPaomaziFx) window.__mjTest.clearPaomaziFx();
    document.querySelectorAll(".speech").forEach((el) => el.classList.remove("show"));
    const fx = document.getElementById("paomazi-fx");
    if (fx) fx.remove();
  });
  await page.waitForFunction(() => document.querySelectorAll("#score-pays .pay-row").length >= 4, { timeout: 8000 });
  const ui = await page.evaluate(() => {
    const fans = [...document.querySelectorAll("#score-fans .fan-row")].map((r) => r.textContent.trim());
    const pays = [...document.querySelectorAll("#score-pays .pay-row")].map((r) => r.textContent.trim());
    const modal = document.getElementById("modal-score");
    return {
      title: (document.getElementById("score-title") || {}).textContent || "",
      name: (document.getElementById("score-name") || {}).textContent || "",
      pattern: (document.getElementById("score-pattern") || {}).textContent || "",
      total: (document.getElementById("score-total") || {}).textContent || "",
      fans,
      pays,
      dealerHud: (document.getElementById("dealer-label") || {}).textContent || "",
      settlement: (window.__mjTest.view() && window.__mjTest.view().settlement) || null,
      modalOpen: !!(modal && modal.classList.contains("active")),
    };
  });
  return { planted, clicked: true, ui };
}

function assertSameChicken(ui, label) {
  const st = ui && ui.settlement;
  const noDealerFan = !((st && st.breakdown) || []).some((i) => i && i.name === "莊家" && Number(i.fan) > 0);
  const noDealerText = !/莊家\s*1\s*番/.test((ui.fans || []).join(" ")) && !/莊家\s*1\s*番/.test(ui.total || "");
  ok(`${label}：走真正 applyWin 結算`, !!(st && st.kind === "win" && st.isSelfDraw && st.rawFan === 1 && st.winnerGain === 30), st);
  ok(`${label}：總番同收分係 1番／30 分`,
    /1\s*番/.test(ui.total || "") && /收\s*30\s*分/.test(ui.total || "") && !/2\s*番/.test(ui.total || ""),
    { total: ui.total, pays: ui.pays });
  ok(`${label}：畫面唔列「莊家 1番」`, noDealerFan && noDealerText, { fans: ui.fans, breakdown: st && st.breakdown });
  ok(`${label}：三家各付 10 分`,
    (ui.pays || []).some((t) => t.includes("+30")) && (ui.pays || []).filter((t) => t.includes("-10")).length >= 3,
    ui.pays);
  return st;
}

const server = startServer();
let browser;
const captured = {};
try {
  await waitServer();
  browser = await chromium.launch({
    executablePath: "/usr/bin/google-chrome-stable",
    headless: true,
    args: ["--no-sandbox", "--disable-gpu"],
  });

  // 主畫面橫向：莊家食糊 vs 閒家食糊，同一副自摸雞糊
  for (const [key, dealerSeat] of [["dealer", 0], ["nondealer", 1]]) {
    const { context, page } = await (async () => {
      const context = await browser.newContext({
        viewport: { width: 1280, height: 800 },
        deviceScaleFactor: 1,
        isMobile: false,
        hasTouch: true,
        locale: "zh-HK",
      });
      const page = await context.newPage();
      page.on("pageerror", (err) => console.log("PAGEERROR", err.message));
      return { context, page };
    })();
    await boot(page, "v=t210");
    await startUntilDiscard(page);
    const { planted, clicked, ui } = await plantAndWin(page, dealerSeat);
    ok(`${key}：已種牌並且可自摸`, !!(planted && planted.ok && planted.canWin && clicked), planted);
    const st = assertSameChicken(ui, key === "dealer" ? "莊家食糊" : "閒家食糊");
    captured[key] = { planted, ui, st };
    const file = join(shotDir, key === "dealer" ? "desktop-dealer-selfdraw-chicken.png" : "desktop-nondealer-selfdraw-chicken.png");
    await page.screenshot({ path: file, type: "png" });
    ok(`截圖 ${file}`, existsSync(file));
    await context.close();
  }

  if (captured.dealer && captured.nondealer) {
    const a = captured.dealer.st;
    const b = captured.nondealer.st;
    ok("同一手莊／閒 totalFan、收分、deltas 完全相同",
      a && b && a.rawFan === b.rawFan && a.scoredFan === b.scoredFan
      && a.winnerGain === b.winnerGain && a.deltas.join(",") === b.deltas.join(","),
      { dealer: a, nondealer: b });
    ok("兩張畫面總計文案相同", captured.dealer.ui.total === captured.nondealer.ui.total, {
      dealer: captured.dealer.ui.total,
      nondealer: captured.nondealer.ui.total,
    });
  }

  // 額外裝置：時間允許就拍 iPad／手機橫向（莊家食糊）
  for (const vp of VIEWPORTS.slice(1)) {
    const context = await browser.newContext({
      viewport: { width: vp.width, height: vp.height },
      deviceScaleFactor: 1,
      isMobile: vp.isMobile,
      hasTouch: true,
      locale: "zh-HK",
    });
    const page = await context.newPage();
    await boot(page, `v=t210-${vp.name}`);
    await startUntilDiscard(page);
    const { planted, clicked, ui } = await plantAndWin(page, 0);
    ok(`${vp.name}：可自摸並打開結算`, !!(planted && planted.canWin && clicked && ui && ui.modalOpen), { planted, total: ui && ui.total });
    const file = join(shotDir, `${vp.name}-dealer-selfdraw-chicken.png`);
    await page.screenshot({ path: file, type: "png" });
    ok(`截圖 ${file}`, existsSync(file));
    await context.close();
  }
} finally {
  if (browser) await browser.close();
  server.kill("SIGTERM");
}

const failed = results.filter((r) => !r.ok);
const summary = { passed: results.filter((r) => r.ok).length, total: results.length, failed: failed.map((r) => r.name) };
console.log(`\n${summary.passed}/${summary.total} passed`);
writeFileSync(join(shotDir, "results.json"), JSON.stringify({ summary, results, captured: {
  dealer: captured.dealer && { total: captured.dealer.ui && captured.dealer.ui.total, settlement: captured.dealer.st },
  nondealer: captured.nondealer && { total: captured.nondealer.ui && captured.nondealer.ui.total, settlement: captured.nondealer.st },
} }, null, 2));
if (failed.length) process.exitCode = 1;

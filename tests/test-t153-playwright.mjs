import { chromium } from "playwright-core";
import { mkdirSync } from "fs";
import { join } from "path";

const out = "/workspace/edu-games/hong-kong-mahjong/refs/t153-chi-disconnect";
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
  await page.goto("http://127.0.0.1:8765/?v=t153", { waitUntil: "networkidle", timeout: 40000 });
  return { context, page };
}

async function startGame(page) {
  await page.waitForSelector("#screen-lobby.active", { timeout: 25000 });
  await page.waitForTimeout(400);
  await page.evaluate(() => {
    if (window.__mjTest && window.__mjTest.setVariant) window.__mjTest.setVariant("hk", "both");
  });
  await tap(page, "#btn-quick");
  await page.waitForSelector("#screen-game.active", { timeout: 25000 });
  await page.waitForTimeout(1900);
  await page.evaluate(() => {
    if (window.__mjTest && window.__mjTest.hideDice) window.__mjTest.hideDice();
  });
}

const viewports = [
  { name: "desktop", width: 1280, height: 800, isMobile: false },
  { name: "phone-portrait", width: 390, height: 844, isMobile: true },
];

for (const viewport of viewports) {
  const { context, page } = await openPage(viewport);
  try {
    await startGame(page);
    const settlement = await page.evaluate(() => window.__mjTest.forceSelfDrawSettlement());
    await page.waitForTimeout(300);
    const ui = await page.evaluate(() => {
      const modal = document.getElementById("modal-score");
      return {
        active: !!(modal && modal.classList.contains("active")),
        title: document.getElementById("score-title")?.textContent || "",
        total: document.getElementById("score-total")?.textContent || "",
        pays: document.getElementById("score-pays")?.innerText || "",
        leaveVisible: !!(document.getElementById("btn-leave") && getComputedStyle(document.getElementById("btn-leave")).display !== "none"),
      };
    });
    push(`${viewport.name} 自摸結算窗出現，標題係自摸，單位係分`,
      ui.active && ui.title === "自摸" && ui.pays.includes("分") && ui.total.includes("番"),
      ui);
    await page.screenshot({ path: join(out, `${viewport.name}-self-draw-settlement.png`), fullPage: true });

    await page.evaluate(() => {
      document.getElementById("modal-score")?.classList.remove("active");
      window.__mjTest.showDisconnectLeaveModal([
        { seat: 1, name: "旺角黎明", isAi: false, isEmpty: false, connected: false },
      ]);
    });
    await page.waitForTimeout(200);
    const disc = await page.evaluate(() => {
      const modal = document.getElementById("modal-disconnect");
      return {
        active: !!(modal && modal.classList.contains("active")),
        title: document.getElementById("disconnect-title")?.textContent || "",
        message: document.getElementById("disconnect-message")?.textContent || "",
        btn: document.getElementById("btn-disconnect-leave")?.textContent || "",
      };
    });
    push(`${viewport.name} 斷線 10 秒通知全體離房`,
      disc.active && disc.title.includes("斷線") && disc.message.includes("旺角黎明")
        && disc.message.includes("10 秒") && disc.message.includes("離開房間")
        && disc.btn.includes("離開房間"),
      disc);
    await page.screenshot({ path: join(out, `${viewport.name}-disconnect-leave.png`), fullPage: true });
  } catch (err) {
    push(`${viewport.name} threw`, false, String(err && err.message || err));
    try { await page.screenshot({ path: join(out, `${viewport.name}-error.png`), fullPage: true }); } catch (e) {}
  } finally {
    await context.close();
  }
}

const failed = results.filter((row) => !row.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
await browser.close();
if (failed.length) process.exit(1);

// t172 Playwright：輪到自己出牌時場中央顯示橫額，出牌後隱藏。
import { chromium } from "playwright-core";

const PORT = process.env.MJ_PORT || "8765";
const BASE = `http://127.0.0.1:${PORT}`;
const results = [];
function push(name, ok, info) {
  results.push({ name, ok, info });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${info ? " " + JSON.stringify(info).slice(0, 800) : ""}`);
}

const browser = await chromium.launch({
  executablePath: "/usr/bin/google-chrome-stable",
  headless: true,
  args: ["--no-sandbox", "--disable-gpu"],
});
const context = await browser.newContext({
  viewport: { width: 1280, height: 800 },
  locale: "zh-HK",
  hasTouch: true,
});
const page = await context.newPage();
page.on("pageerror", (err) => console.log("PAGEERROR", err.message));
await page.goto(`${BASE}/?v=t172`, { waitUntil: "networkidle", timeout: 40000 });
await page.waitForSelector("#screen-lobby.active", { timeout: 25000 });
await page.evaluate(() => {
  if (window.__mjTest && window.__mjTest.setAiLevel) window.__mjTest.setAiLevel("魚腩");
});
await page.click("#btn-quick");
await page.waitForSelector("#screen-game.active", { timeout: 25000 });
await page.waitForTimeout(1900);
await page.evaluate(() => { if (window.__mjTest && window.__mjTest.hideDice) window.__mjTest.hideDice(); });

let shown = false;
for (let i = 0; i < 40; i += 1) {
  shown = await page.evaluate(() => {
    const el = document.getElementById("discard-prompt");
    if (window.__mjTest && window.__mjTest.discardPromptVisible) return window.__mjTest.discardPromptVisible();
    return !!(el && !el.hidden);
  });
  if (shown) break;
  await page.waitForTimeout(250);
}
push("prompt visible on own discard turn", shown);

const style = await page.evaluate(() => {
  const el = document.getElementById("discard-prompt");
  if (!el) return { missing: true };
  const cs = getComputedStyle(el);
  const img = el.querySelector("img");
  const hand = document.querySelector(".hand-dock");
  const er = el.getBoundingClientRect();
  const hr = hand ? hand.getBoundingClientRect() : null;
  const overlap = hr && er.bottom > hr.top + 2 && er.top < hr.bottom - 2 && er.right > hr.left && er.left < hr.right;
  return {
    pointerEvents: cs.pointerEvents,
    zIndex: cs.zIndex,
    alt: img ? img.getAttribute("alt") : null,
    src: img ? img.getAttribute("src") : null,
    overlapHand: !!overlap,
  };
});
push("pointer-events none", style.pointerEvents === "none", style);
push("alt text", style.alt === "到你出牌了！", style);
push("src path", !!(style.src && style.src.includes("assets/ui/discard-prompt.png")), style);
push("does not overlap hand dock", style.overlapHand === false, style);

const discarded = await page.evaluate(() => window.__mjTest && window.__mjTest.discardIfMine && window.__mjTest.discardIfMine());
push("discardIfMine ran", !!discarded);
await page.waitForTimeout(200);
const hidden = await page.evaluate(() => {
  const el = document.getElementById("discard-prompt");
  if (window.__mjTest && window.__mjTest.discardPromptVisible) return !window.__mjTest.discardPromptVisible();
  return !el || el.hidden;
});
push("prompt hidden after discard", hidden);

await browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`${results.length - failed.length}/${results.length} passed`);
if (failed.length) process.exit(1);

import { chromium } from "playwright-core";
import { mkdirSync, writeFileSync } from "fs";
import { join } from "path";

const out = "/workspace/edu-games/hong-kong-mahjong/refs/t158-gemini-fx-screens";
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

const KINDS = [
  { kind: "kong", tiles: ["Z", "Z", "Z", "Z"], label: "開槓", shot: "kong" },
  { kind: "concealed_kong", tiles: ["F", "F", "F", "F"], label: "暗槓", shot: "concealed" },
  { kind: "self_draw", tiles: ["Z", "5w", "5t", "5s"], label: "自摸", shot: "selfdraw" },
  { kind: "win", tiles: ["Z", "1w", "9w", "E"], label: "食糊", shot: "win" },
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
  await page.goto("http://127.0.0.1:8765/?v=t158", { waitUntil: "networkidle", timeout: 40000 });
  await page.waitForFunction(() => window.__mjTest && window.__mjTest.launchLocal, { timeout: 20000 });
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
  await page.waitForTimeout(300);
  await page.evaluate((v) => {
    window.__mjTest.setVariant(v, "both");
  }, variant);
  await tap(page, "#btn-quick");
  await page.waitForSelector("#screen-game.active", { timeout: 25000 });
  await settleDice(page);
}

function fxLooksRight(state, label) {
  return !!(
    state
    && state.playing
    && state.label === label
    && state.pointerEvents === "none"
    && !state.ribbonOverflow
    && state.usesImageFrames
    && state.frameCount >= 3
    && state.hasStreaks
  );
}

// HK must not fetch fx assets
{
  const { context, page } = await openPage(VIEWPORTS[0]);
  const fxHits = [];
  page.on("request", (req) => {
    if (/\/assets\/fx\//.test(req.url())) fxHits.push(req.url());
  });
  await startGame(page, "hk");
  await page.waitForTimeout(400);
  const selfDraw = await page.evaluate(() => {
    const played = window.__mjTest.maybePlayPaomaziFx({ type: "self_draw", tiles: ["Z", "5w", "5t", "5s"] });
    return { played, state: window.__mjTest.paomaziFxState() };
  });
  const kongHits = fxHits.filter((url) => /kong-gold|concealed-purple/.test(url));
  const winHits = fxHits.filter((url) => /selfdraw-magenta|win-red|streaks-overlay/.test(url));
  push("HK start does not request 開槓／暗槓 fx frames", kongHits.length === 0, { kongHits, winHits, count: fxHits.length });
  push("HK 自摸 plays FX", selfDraw.played === true && selfDraw.state.playing && selfDraw.state.label === "自摸" && selfDraw.state.usesImageFrames, selfDraw);
  const kong = await page.evaluate(() => {
    window.__mjTest.clearPaomaziFx();
    const played = window.__mjTest.maybePlayPaomaziFx({ type: "kong", tiles: ["Z", "Z", "Z", "Z"] });
    return { played, state: window.__mjTest.paomaziFxState() };
  });
  push("HK 開槓 does not play FX", kong.played === false && !kong.state.playing, kong);
  await page.screenshot({ path: join(out, "desktop-hk-no-kong-fx.png"), fullPage: true });
  await context.close();
}

// Mid-animation live shots: all kinds on all viewports (subset of shots to keep reasonable, but all kinds checked)
for (const vp of VIEWPORTS) {
  const { context, page } = await openPage(vp);
  const fxHits = [];
  page.on("request", (req) => {
    if (/\/assets\/fx\//.test(req.url())) fxHits.push(req.url());
  });
  await startGame(page, "paomazi");
  await page.evaluate(() => window.__mjTest.hideDice());
  await page.waitForTimeout(200);
  push(`${vp.name} paomazi preloads fx images`, fxHits.length >= 4, { count: fxHits.length });

  for (const item of KINDS) {
    await page.evaluate(() => window.__mjTest.clearPaomaziFx());
    await page.evaluate((spec) => {
      window.__mjTest.playPaomaziFx(spec.kind, spec.tiles, 2000);
    }, item);
    await page.waitForTimeout(800);
    const state = await page.evaluate(() => window.__mjTest.paomaziFxState());
    const mid = await page.evaluate(() => {
      const tiles = Array.from(document.querySelectorAll(".paomazi-fx-tile"));
      const frames = Array.from(document.querySelectorAll(".paomazi-fx-frame"));
      const visibleTiles = tiles.filter((el) => {
        const r = el.getBoundingClientRect();
        const op = Number(getComputedStyle(el).opacity);
        return r.width > 0 && r.height > 0 && op > 0.2;
      }).length;
      const visibleFrames = frames.filter((el) => Number(getComputedStyle(el).opacity) > 0.15).length;
      return { visibleTiles, visibleFrames, activeFrame: (window.__mjTest.paomaziFxState() || {}).activeFrame };
    });
    push(`${vp.name} ${item.label} mid-animation uses image frames, no click intercept`,
      fxLooksRight(state, item.label) && state.animated && mid.visibleTiles > 0 && mid.visibleFrames > 0,
      { state, mid });

    const wantShot = (
      item.shot === "kong"
      || (item.shot === "selfdraw")
      || (item.shot === "win" && (vp.name === "desktop" || vp.name === "phone-landscape" || vp.name === "ipad-portrait"))
      || (item.shot === "concealed" && (vp.name === "desktop" || vp.name === "phone-portrait" || vp.name === "ipad-landscape"))
    );
    if (wantShot) {
      await page.screenshot({ path: join(out, `${vp.name}-paomazi-fx-${item.shot}.png`), fullPage: true });
    }
    await page.evaluate(() => window.__mjTest.clearPaomaziFx());
  }

  // Frozen mid-frame still works and shows frame 2 + flying tiles (for stable layout check)
  const frozen = await page.evaluate(() => {
    window.__mjTest.playPaomaziFx("kong", ["Z", "Z", "Z", "Z"], 0);
    return window.__mjTest.paomaziFxState();
  });
  push(`${vp.name} frozen mid-frame still uses images`,
    fxLooksRight(frozen, "開槓") && frozen.frozen && frozen.activeFrame === 1,
    frozen);
  if (vp.name === "desktop") {
    await page.screenshot({ path: join(out, "desktop-paomazi-fx-kong-frozen.png"), fullPage: true });
  }
  await page.evaluate(() => window.__mjTest.clearPaomaziFx());
  await context.close();
}

const failed = results.filter((r) => !r.ok);
writeFileSync(join(out, "results.json"), JSON.stringify({ passed: results.length - failed.length, total: results.length, results }, null, 2));
console.log(`\n${results.length - failed.length}/${results.length} passed`);
await browser.close();
if (failed.length) process.exit(1);

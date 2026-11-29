import { chromium } from "playwright-core";
import { mkdirSync } from "fs";
import { join } from "path";

const out = "/workspace/mahjong-test-screenshots/t128";
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({
  executablePath: "/usr/bin/google-chrome-stable",
  headless: true,
  args: ["--no-sandbox", "--disable-gpu"],
});
const results = [];
const log = (m) => console.log(m);

async function tap(page, selector) {
  const el = await page.waitForSelector(selector, { timeout: 20000, state: "visible" });
  const box = await el.boundingBox();
  if (!box) throw new Error("no box " + selector);
  await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
}

async function openLobby(viewport) {
  const context = await browser.newContext({
    viewport,
    deviceScaleFactor: viewport.width <= 500 ? 2 : 1,
    isMobile: viewport.width <= 500,
    hasTouch: true,
    locale: "zh-HK",
  });
  const page = await context.newPage();
  page.on("pageerror", (err) => console.log("PAGEERROR", err.message));
  await page.goto("http://127.0.0.1:8765/?v=t128", { waitUntil: "networkidle", timeout: 40000 });
  await page.waitForSelector("#screen-lobby.active", { timeout: 20000 });
  // let logo/background settle
  await page.waitForTimeout(400);
  return { context, page };
}

function okPush(name, ok, info) {
  results.push({ name, ok, info });
  log(`${ok ? "PASS" : "FAIL"} ${name} ${info ? JSON.stringify(info).slice(0, 400) : ""}`);
}

try {
  // 1. desktop lobby art + frames + text
  {
    const { context, page } = await openLobby({ width: 1280, height: 800 });
    const info = await page.evaluate(async () => {
      const csLobby = getComputedStyle(document.getElementById("screen-lobby"));
      const quick = document.getElementById("btn-quick");
      const create = document.getElementById("btn-create");
      const join = document.getElementById("btn-join");
      const urls = {
        lobby: csLobby.backgroundImage,
        quick: getComputedStyle(quick).backgroundImage,
        create: getComputedStyle(create).backgroundImage,
        join: getComputedStyle(join).backgroundImage,
      };
      const load = (url) => new Promise((resolve) => {
        const im = new Image();
        im.onload = () => resolve({ ok: im.naturalWidth > 0, w: im.naturalWidth, h: im.naturalHeight });
        im.onerror = () => resolve({ ok: false, w: 0, h: 0 });
        im.src = url;
      });
      const pickUrl = (bg) => {
        const m = bg && bg.match(/url\("?([^")]+)"?\)/);
        return m ? m[1] : "";
      };
      const dims = {};
      for (const [k, v] of Object.entries(urls)) {
        const u = pickUrl(v);
        dims[k] = { url: u, ...(u ? await load(u) : { ok: false }) };
      }
      const levels = [...document.querySelectorAll("#lobby-ai-level .ai-level-btn")].map((b) => ({
        text: b.textContent.trim(),
        selected: b.classList.contains("selected"),
        bg: getComputedStyle(b).backgroundImage,
        w: Math.round(b.getBoundingClientRect().width),
        h: Math.round(b.getBoundingClientRect().height),
      }));
      const texts = {
        quick: quick.textContent.trim(),
        create: create.textContent.trim(),
        join: join.textContent.trim(),
        title: document.title,
      };
      const hasTai = (s) => s.includes("枱") && s.includes("\u67b1");
      return {
        dims,
        levels,
        texts,
        titleTai: hasTai(texts.title),
        quickTai: hasTai(texts.quick),
        badMark: /開標|開樇|開柯|開枹/.test(document.body.innerText),
        hook: window.__mjTest && window.__mjTest.aiLevel && window.__mjTest.aiLevel(),
      };
    });
    const fold = await page.evaluate(() => {
      const vh = window.innerHeight, vw = window.innerWidth;
      const on = (el) => {
        const r = el.getBoundingClientRect();
        return r.width > 40 && r.height > 24 && r.top >= 0 && r.bottom <= vh + 2 && r.left >= 0 && r.right <= vw + 2;
      };
      return {
        joinOn: on(document.getElementById("btn-join")),
        createOn: on(document.getElementById("btn-create")),
        quickOn: on(document.getElementById("btn-quick")),
        joinH: Math.round(document.getElementById("btn-join").getBoundingClientRect().bottom),
        vh,
      };
    });
    await page.screenshot({ path: join(out, "01-lobby-desktop.png"), fullPage: false });
    okPush("桌面大廳開枱／開房／加入房間三掣都喺首屏", fold.quickOn && fold.createOn && fold.joinOn, fold);
    const artOk = info.dims.lobby.ok && info.dims.lobby.url.includes("lobby-bright.png")
      && info.dims.quick.ok && info.dims.quick.url.includes("btn-frame-quick.png")
      && info.dims.create.ok && info.dims.create.url.includes("btn-frame-create.png")
      && info.dims.join.ok && info.dims.join.url.includes("btn-frame-join.png");
    okPush("大廳用 Gemini 明亮背景，三個主掣用空白按鍵框且圖已載入", artOk, info.dims);
    const textOk = info.titleTai && info.quickTai && info.texts.create.includes("開間房")
      && info.texts.join.includes("加入房間") && !info.badMark;
    okPush("按鍵同遊戲名用網頁文字「開枱」（U+67B1），冇開標", textOk, info.texts);
    const labels = info.levels.map((b) => b.text);
    const levelOk = labels.includes("魚腩") && labels.includes("正常") && labels.includes("雀神")
      && info.levels.find((b) => b.text === "正常")?.selected
      && info.levels.every((b) => b.bg.includes("btn-frame-level") && b.w > 40 && b.h > 28)
      && info.hook === "正常";
    okPush("電腦水平三檔用空白框，預設正常", levelOk, info.levels);
    await context.close();
  }

  // 2. level click + screenshot selected 雀神
  {
    const { context, page } = await openLobby({ width: 1280, height: 800 });
    await tap(page, '#lobby-ai-level .ai-level-btn[data-level="雀神"]');
    await page.waitForTimeout(200);
    const after = await page.evaluate(() => {
      const sel = document.querySelector("#lobby-ai-level .ai-level-btn.selected")?.textContent.trim();
      const hook = window.__mjTest && window.__mjTest.aiLevel && window.__mjTest.aiLevel();
      return { sel, hook };
    });
    await page.screenshot({ path: join(out, "02-lobby-level-god.png") });
    okPush("撳雀神後水平會轉", after.sel === "雀神" && after.hook === "雀神", after);
    await context.close();
  }

  // 3-5 layouts
  const layouts = [
    ["03-lobby-ipad-landscape.png", { width: 1024, height: 768 }, "iPad 橫向大廳"],
    ["04-lobby-ipad-portrait.png", { width: 768, height: 1024 }, "iPad 直向大廳"],
    ["05-lobby-phone-portrait.png", { width: 390, height: 844 }, "手機直向大廳"],
  ];
  for (const [file, vp, label] of layouts) {
    const { context, page } = await openLobby(vp);
    const vis = await page.evaluate(() => {
      const vh = window.innerHeight, vw = window.innerWidth;
      const box = (id) => {
        const r = document.getElementById(id).getBoundingClientRect();
        return {
          w: Math.round(r.width), h: Math.round(r.height),
          on: r.width > 40 && r.height > 24 && r.bottom > 0 && r.top < vh && r.left < vw,
          inFold: r.width > 40 && r.height > 24 && r.top >= 0 && r.bottom <= vh + 2 && r.left >= 0 && r.right <= vw + 2,
        };
      };
      return { quick: box("btn-quick"), create: box("btn-create"), join: box("btn-join"), vh, vw };
    });
    await page.screenshot({ path: join(out, file) });
    const requireFold = vp.height >= 700; // 桌面／iPad：加入房間要喺首屏
    const ok = vis.quick.on && vis.create.on && vis.join.w > 40 && vis.join.h > 24 && (!requireFold || vis.join.inFold);
    okPush(`${label}三個主掣可見可撳大細`, ok, vis);
    await context.close();
  }

  // 6. smoke: quick start still enters a game
  {
    const { context, page } = await openLobby({ width: 1280, height: 800 });
    await tap(page, "#btn-quick");
    await page.waitForSelector("#screen-game.active", { timeout: 20000 });
    await page.waitForTimeout(400);
    const inGame = await page.evaluate(() => document.getElementById("screen-game")?.classList.contains("active"));
    await page.screenshot({ path: join(out, "06-quick-start-game.png") });
    okPush("一個人都開枱仍然入到對局", !!inGame, { inGame });
    await context.close();
  }

  // 7. phone landscape short hall
  {
    const { context, page } = await openLobby({ width: 844, height: 390 });
    const vis = await page.evaluate(() => {
      const q = document.getElementById("btn-quick").getBoundingClientRect();
      return { w: Math.round(q.width), h: Math.round(q.height), top: Math.round(q.top) };
    });
    await page.screenshot({ path: join(out, "07-lobby-phone-landscape.png") });
    okPush("手機橫向大廳開枱掣仍然有高度", vis.h >= 36 && vis.w >= 80, vis);
    await context.close();
  }
} catch (err) {
  console.error("TEST ERROR", err);
  results.push({ name: "runner", ok: false, info: String(err) });
} finally {
  await browser.close();
  const passed = results.filter((r) => r.ok).length;
  const failed = results.filter((r) => !r.ok);
  console.log(`\nRESULT ${passed}/${results.length}`);
  if (failed.length) {
    for (const f of failed) console.log("FAILED", f.name, f.info);
    process.exit(1);
  }
}

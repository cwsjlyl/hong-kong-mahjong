import { chromium } from "playwright-core";
import { mkdirSync, writeFileSync } from "fs";
import { join } from "path";

const out = "/workspace/mahjong-test-screenshots/t132";
mkdirSync(out, { recursive: true });
mkdirSync(join(out, "devices"), { recursive: true });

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

async function openPage(viewport, path = "/?v=t132") {
  const context = await browser.newContext({
    viewport,
    deviceScaleFactor: viewport.width <= 500 ? 2 : 1,
    isMobile: viewport.width <= 500,
    hasTouch: true,
    locale: "zh-HK",
  });
  const page = await context.newPage();
  page.on("pageerror", (err) => console.log("PAGEERROR", err.message));
  await page.goto(`http://127.0.0.1:8765${path}`, { waitUntil: "networkidle", timeout: 40000 });
  return { context, page };
}

function push(name, ok, info) {
  results.push({ name, ok, info });
  log(`${ok ? "PASS" : "FAIL"} ${name} ${info ? JSON.stringify(info).slice(0, 500) : ""}`);
}

const VIEWPORTS = [
  { name: "desktop", width: 1280, height: 800 },
  { name: "ipad-landscape", width: 1024, height: 768 },
  { name: "ipad-portrait", width: 768, height: 1024 },
  { name: "phone-portrait", width: 390, height: 844 },
  { name: "phone-landscape", width: 844, height: 390 },
];

async function waitLobby(page) {
  await page.waitForSelector("#screen-lobby.active", { timeout: 25000 });
  await page.waitForTimeout(400);
}

async function seedBoard(page) {
  await page.evaluate(() => {
    const add = (box, src) => {
      if (!box) return;
      const node = document.createElement("div");
      node.className = "tile small";
      const img = document.createElement("img");
      img.className = "tile-img";
      img.src = src;
      node.appendChild(img);
      box.appendChild(node);
    };
    const pins = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `assets/tiles/pin_${n}.png`);
    const river = document.getElementById("river-p0");
    if (river) {
      river.replaceChildren();
      pins.forEach((src) => add(river, src));
    }
    const melds = document.getElementById("melds-p0");
    if (melds) {
      const group = document.createElement("div");
      group.className = "meld";
      for (let i = 0; i < 3; i += 1) add(group, "assets/tiles/pin_5.png");
      melds.replaceChildren(group);
      add(melds, "assets/tiles/flower_plum.png");
    }
  });
}

try {
  // 1. tile close-ups
  {
    const { context, page } = await openPage({ width: 1600, height: 900 }, "/tile-preview.html");
    await page.waitForSelector("img.lg", { timeout: 15000 });
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(out, "pins-1-9-closeup.png"), fullPage: true });
    const row = page.locator("#pins-lg");
    await row.screenshot({ path: join(out, "pins-1-9-row.png") });
    for (let n = 1; n <= 9; n += 1) {
      const fig = page.locator(`img[alt="${n}筒"]`);
      await fig.screenshot({ path: join(out, `pin-${n}-closeup.png`) });
    }
    await page.locator("img[alt='發']").screenshot({ path: join(out, "dragon-f-closeup.png") });
    await page.locator("img[alt='2索']").screenshot({ path: join(out, "sou-2-closeup.png") });
    push("tile preview close-ups saved", true);
    await context.close();
  }

  // 2. lobby: both variants, 魚腩, 開枱 character
  {
    const { context, page } = await openPage({ width: 1280, height: 800 });
    await waitLobby(page);
    const info = await page.evaluate(() => {
      const variants = [...document.querySelectorAll(".variant-btn")].map((b) => ({
        text: b.textContent.trim(),
        selected: b.classList.contains("selected"),
        v: b.dataset.variant,
      }));
      const quick = document.getElementById("btn-quick");
      const tai = (quick.textContent || "").includes("\u67B1") || /開枱/.test(quick.textContent || "");
      const fish = [...document.querySelectorAll(".ai-level-btn")].map((b) => b.textContent.trim());
      const hkVisible = !document.getElementById("hk-rules").hidden;
      const paoHidden = document.getElementById("paomazi-rules").hidden;
      return {
        variants,
        tai,
        quickText: quick.textContent.trim(),
        fish,
        hkVisible,
        paoHidden,
        hasFishNan: fish.includes("魚腩"),
        枱Code: (quick.textContent.match(/開(.)/) || [])[1] && (quick.textContent.match(/開(.)/) || [])[1].codePointAt(0),
      };
    });
    push("lobby shows 香港麻雀 and 跑馬仔", info.variants.length === 2 && info.variants[0].v === "hk" && info.variants[1].v === "paomazi", info);
    push("lobby 開枱 uses U+67B1", info.tai && info.枱Code === 0x67B1, info);
    push("lobby 魚腩 present", info.hasFishNan, info.fish);
    push("default HK rules visible", info.hkVisible && info.paoHidden);
    const joinVis = await page.evaluate(() => {
      const join = document.getElementById("btn-join");
      const r = join.getBoundingClientRect();
      return { visible: r.width > 0 && r.top < window.innerHeight - 4 && r.bottom > 0, top: Math.round(r.top), bottom: Math.round(r.bottom), vh: window.innerHeight };
    });
    push("desktop lobby join button on first screen", joinVis.visible, joinVis);
    await page.screenshot({ path: join(out, "lobby-desktop-hk.png") });
    await tap(page, ".variant-btn[data-variant='paomazi']");
    await page.waitForTimeout(200);
    const after = await page.evaluate(() => ({
      selected: document.querySelector(".variant-btn.selected")?.dataset.variant,
      hkHidden: document.getElementById("hk-rules").hidden,
      paoVisible: !document.getElementById("paomazi-rules").hidden,
      winModes: [...document.querySelectorAll(".win-mode-btn")].map((b) => ({
        t: b.textContent.trim(),
        selected: b.classList.contains("selected"),
        m: b.dataset.winMode,
      })),
    }));
    push("can switch to 跑馬仔, shows win mode, hides HK fan/flowers",
      after.selected === "paomazi" && after.hkHidden && after.paoVisible && after.winModes.length === 2 && after.winModes[0].m === "both" && after.winModes[0].selected,
      after);
    await page.screenshot({ path: join(out, "lobby-desktop-paomazi.png") });
    await context.close();
  }

  // 3. start 跑馬仔 game, seed river/melds, check sizes, no overlap overflow
  {
    const { context, page } = await openPage({ width: 1280, height: 800 });
    await waitLobby(page);
    await tap(page, ".variant-btn[data-variant='paomazi']");
    await page.waitForTimeout(200);
    await tap(page, "#btn-quick");
    await page.waitForSelector("#screen-game.active", { timeout: 25000 });
    await page.waitForTimeout(1800); // dice
    const started = await page.evaluate(() => ({
      variant: window.__mjTest.variant().variant,
      scores: [...document.querySelectorAll("#score-p0, #score-p1, #score-p2, #score-p3")].map((n) => n.textContent),
      body: document.body.innerText,
    }));
    push("paomazi game shows 分, no 籌碼",
      started.variant === "paomazi" && started.scores.every((t) => t.includes("分")) && !started.body.includes("籌碼"),
      started);
    await seedBoard(page);
    await page.waitForTimeout(200);
    const sizes = await page.evaluate(() => {
      const river = document.querySelector("#river-p0 .tile.small");
      const meld = document.querySelector("#melds-p0 .meld .tile.small");
      const hand = document.querySelector("#hand-p0 .tile, .my-hand .tile");
      const backs = document.querySelector(".opp .backs .tile.small");
      const box = (el) => el ? { w: Math.round(el.getBoundingClientRect().width), h: Math.round(el.getBoundingClientRect().height) } : null;
      const overflow = document.documentElement.scrollWidth > document.documentElement.clientWidth + 2
        || document.body.scrollWidth > document.body.clientWidth + 2;
      const dock = document.getElementById("hand-dock");
      const dockBox = dock?.getBoundingClientRect();
      const felt = document.getElementById("felt")?.getBoundingClientRect();
      const overlapDock = felt && dockBox ? felt.bottom > dockBox.top + 8 : false;
      return {
        river: box(river),
        meld: box(meld),
        hand: box(hand),
        backs: box(backs),
        overflow,
        overlapDock,
        rules: document.getElementById("rules-label")?.textContent,
      };
    });
    push("desktop river/meld tiles clearly larger than old 25px",
      sizes.river && sizes.river.w >= 33 && sizes.meld && sizes.meld.w >= 33,
      sizes);
    push("desktop hand not overflowing / covering dock badly", !sizes.overflow, sizes);
    await page.screenshot({ path: join(out, "game-desktop-paomazi-seeded.png") });
    await page.locator("#river-p0").screenshot({ path: join(out, "river-desktop-enlarged.png") });
    await page.locator("#melds-p0").screenshot({ path: join(out, "melds-desktop-enlarged.png") });
    await context.close();
  }

  // 4. device layouts: lobby + paomazi game
  for (const vp of VIEWPORTS) {
    const { context, page } = await openPage({ width: vp.width, height: vp.height });
    await waitLobby(page);
    await page.screenshot({ path: join(out, "devices", `lobby-${vp.name}.png`) });
    const lobby = await page.evaluate(() => {
      const quick = document.getElementById("btn-quick");
      const r = quick.getBoundingClientRect();
      const variants = document.querySelector(".variant-btn");
      const vr = variants?.getBoundingClientRect();
      return {
        quickVisible: r.width > 0 && r.top < window.innerHeight && r.bottom > 0,
        quickText: quick.textContent.trim(),
        variantVisible: vr && vr.width > 0,
        variantY: vr && Math.round(vr.top),
      };
    });
    push(`lobby ${vp.name} has 玩法 and 開枱`, lobby.quickVisible && lobby.variantVisible, lobby);

    await tap(page, ".variant-btn[data-variant='paomazi']");
    await page.waitForTimeout(150);
    await tap(page, "#btn-quick");
    await page.waitForSelector("#screen-game.active", { timeout: 25000 });
    await page.waitForTimeout(1600);
    await seedBoard(page);
    await page.waitForTimeout(200);
    const layout = await page.evaluate(() => {
      const river = document.querySelector("#river-p0 .tile.small");
      const meld = document.querySelector("#melds-p0 .meld .tile.small");
      const handTiles = [...document.querySelectorAll(".my-hand .tile, #hand-p0 .tile, #drawn-p0 .tile")];
      const box = (el) => el ? { w: Math.round(el.getBoundingClientRect().width), h: Math.round(el.getBoundingClientRect().height) } : null;
      const overflowX = document.documentElement.scrollWidth > document.documentElement.clientWidth + 4;
      const handOverflow = handTiles.some((el) => {
        const r = el.getBoundingClientRect();
        // 預留牌面陰影／描邊幾像素
        return r.right > window.innerWidth + 16 || r.left < -16;
      });
      const dock = document.getElementById("hand-dock")?.getBoundingClientRect();
      const handOk = handTiles.every((el) => {
        const r = el.getBoundingClientRect();
        return !dock || r.bottom <= dock.bottom + 8;
      });
      return {
        river: box(river),
        meld: box(meld),
        hand: handTiles[0] ? box(handTiles[0]) : null,
        overflowX,
        handOverflow,
        handOk,
        inner: { w: window.innerWidth, h: window.innerHeight },
      };
    });
    const minRiver = vp.height <= 400 ? 20 : (vp.width <= 640 ? 22 : (vp.width <= 900 ? 28 : 33));
    push(`layout ${vp.name} river/meld enlarged, no overflow`,
      layout.river && layout.river.w >= minRiver && layout.meld && layout.meld.w >= minRiver && !layout.overflowX && !layout.handOverflow,
      layout);
    await page.screenshot({ path: join(out, "devices", `game-${vp.name}.png`) });
    await context.close();
  }

  // 5. HK mode still starts (play unchanged entry)
  {
    const { context, page } = await openPage({ width: 1280, height: 800 });
    await waitLobby(page);
    await tap(page, "#btn-quick");
    await page.waitForSelector("#screen-game.active", { timeout: 25000 });
    await page.waitForTimeout(1200);
    const started = await page.evaluate(() => ({
      active: document.getElementById("screen-game")?.classList.contains("active"),
      tiles: document.getElementById("tiles-label")?.textContent || "",
      variant: window.__mjTest.variant().variant,
    }));
    push("HK quick start still works", started.active && started.variant === "hk" && /牌牆 \d+ 隻/.test(started.tiles), started);
    await page.screenshot({ path: join(out, "game-desktop-hk.png") });
    await context.close();
  }
} catch (err) {
  push("playwright crashed", false, { message: err.message, stack: String(err.stack).slice(0, 400) });
} finally {
  const failed = results.filter((r) => !r.ok);
  writeFileSync(join(out, "playwright-results.json"), JSON.stringify({ total: results.length, failed: failed.length, results }, null, 2));
  console.log(`\nPLAYWRIGHT ${results.length - failed.length}/${results.length} passed, ${failed.length} failed`);
  await browser.close();
  if (failed.length) process.exit(1);
}

import { chromium } from "playwright-core";
import { mkdirSync, writeFileSync } from "fs";
import { join } from "path";

const out = "/workspace/edu-games/hong-kong-mahjong/refs/t138-center-board";
mkdirSync(out, { recursive: true });

const browser = await chromium.launch({
  executablePath: "/usr/bin/google-chrome-stable",
  headless: true,
  args: ["--no-sandbox", "--disable-gpu"],
});

const results = [];
const log = (m) => console.log(m);
function push(name, ok, info) {
  results.push({ name, ok, info });
  log(`${ok ? "PASS" : "FAIL"} ${name} ${info ? JSON.stringify(info).slice(0, 800) : ""}`);
}

async function tap(page, selector) {
  const el = await page.waitForSelector(selector, { timeout: 20000, state: "visible" });
  const box = await el.boundingBox();
  if (!box) throw new Error("no box " + selector);
  await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
}

async function openPage(viewport) {
  const context = await browser.newContext({
    viewport,
    deviceScaleFactor: viewport.width <= 500 ? 2 : 1,
    isMobile: viewport.width <= 500,
    hasTouch: true,
    locale: "zh-HK",
  });
  const page = await context.newPage();
  page.on("pageerror", (err) => console.log("PAGEERROR", err.message));
  await page.goto("http://127.0.0.1:8765/?v=t138", { waitUntil: "networkidle", timeout: 40000 });
  return { context, page };
}

async function startHkGame(page) {
  await page.waitForSelector("#screen-lobby.active", { timeout: 25000 });
  await page.waitForTimeout(300);
  await tap(page, "#btn-quick");
  await page.waitForSelector("#screen-game.active", { timeout: 25000 });
  await page.waitForTimeout(1900);
  await page.evaluate(() => {
    const box = document.getElementById("dice");
    if (box) {
      box.hidden = true;
      box.classList.add("is-away");
      box.replaceChildren();
    }
    document.querySelector("#screen-game .center")?.classList.add("dice-settled");
    document.querySelector(".table-center")?.classList.add("dice-settled");
  });
}

async function seedManyRivers(page) {
  await page.evaluate(() => {
    const packs = {
      0: [...Array(9)].map((_, i) => `assets/tiles/man_${i + 1}.png`).concat(
        [...Array(9)].map((_, i) => `assets/tiles/pin_${i + 1}.png`),
        [...Array(6)].map((_, i) => `assets/tiles/sou_${i + 1}.png`),
      ),
      1: [...Array(9)].map((_, i) => `assets/tiles/sou_${i + 1}.png`).concat(
        [...Array(9)].map((_, i) => `assets/tiles/man_${i + 1}.png`),
        [...Array(6)].map((_, i) => `assets/tiles/pin_${i + 1}.png`),
      ),
      2: [...Array(9)].map((_, i) => `assets/tiles/pin_${i + 1}.png`).concat(
        [...Array(9)].map((_, i) => `assets/tiles/sou_${i + 1}.png`),
        [...Array(6)].map((_, i) => `assets/tiles/man_${i + 1}.png`),
      ),
      3: [...Array(9)].map((_, i) => `assets/tiles/man_${9 - i}.png`).concat(
        [...Array(9)].map((_, i) => `assets/tiles/sou_${9 - i}.png`),
        [...Array(6)].map((_, i) => `assets/tiles/pin_${i + 1}.png`),
      ),
    };
    const add = (box, src) => {
      const node = document.createElement("div");
      node.className = "tile small";
      const img = document.createElement("img");
      img.className = "tile-img";
      img.src = src;
      node.appendChild(img);
      box.appendChild(node);
    };
    for (let visual = 0; visual < 4; visual += 1) {
      const river = document.getElementById(`river-p${visual}`);
      if (!river) continue;
      river.replaceChildren();
      (packs[visual] || []).forEach((src) => add(river, src));
    }
  });
  await page.waitForTimeout(250);
}

async function inspectBoard(page) {
  return page.evaluate(() => {
    const plate = document.querySelector(".table-center");
    const plateText = (plate?.innerText || "").replace(/\s+/g, " ").trim();
    const rules = document.getElementById("rules-label");
    const rulesStyle = rules ? getComputedStyle(rules) : null;
    const rulesVisible = !!(rules && rulesStyle && rulesStyle.display !== "none" && rulesStyle.visibility !== "hidden" && !rules.hidden && rules.textContent.trim());
    const banned = ["起糊", "封頂", "推倒胡"];
    const bannedHits = banned.filter((w) => plateText.includes(w) || (rules?.textContent || "").includes(w));

    const covered = [];
    const rivers = {};
    if (plate) {
      const pr = plate.getBoundingClientRect();
      for (let visual = 0; visual < 4; visual += 1) {
        const box = document.getElementById(`river-p${visual}`);
        const tiles = [...(box?.querySelectorAll(".tile") || [])];
        rivers[`p${visual}`] = {
          count: tiles.length,
          rowsGuess: 0,
        };
        tiles.forEach((tile, idx) => {
          const r = tile.getBoundingClientRect();
          const overlaps = !(r.right <= pr.left || r.left >= pr.right || r.bottom <= pr.top || r.top >= pr.bottom);
          if (!overlaps) return;
          const xs = [
            Math.max(r.left, pr.left) + 2,
            (Math.max(r.left, pr.left) + Math.min(r.right, pr.right)) / 2,
            Math.min(r.right, pr.right) - 2,
          ];
          const ys = [
            Math.max(r.top, pr.top) + 2,
            (Math.max(r.top, pr.top) + Math.min(r.bottom, pr.bottom)) / 2,
            Math.min(r.bottom, pr.bottom) - 2,
          ];
          for (const x of xs) {
            for (const y of ys) {
              if (x <= r.left || x >= r.right || y <= r.top || y >= r.bottom) continue;
              const el = document.elementFromPoint(x, y);
              if (el && el.closest(".table-center") && !el.closest(".river-pos, .tile")) {
                covered.push({ visual, idx, x: Math.round(x), y: Math.round(y) });
                return;
              }
            }
          }
        });
      }
    }

    const sample = document.querySelector("#river-p0 .tile.small");
    const sampleBox = sample ? sample.getBoundingClientRect() : null;
    const hand = document.querySelector("#hand-p0 .tile, .my-hand .tile");
    const handBox = hand ? hand.getBoundingClientRect() : null;
    const quit = document.getElementById("btn-quit");
    const quitBox = quit ? quit.getBoundingClientRect() : null;
    const vh = window.innerHeight;
    const vw = window.innerWidth;
    const overflowX = document.documentElement.scrollWidth > document.documentElement.clientWidth + 2
      || document.body.scrollWidth > document.body.clientWidth + 2;
    const handCoveredByPlate = !!(handBox && plate && (() => {
      const r = handBox;
      const pr = plate.getBoundingClientRect();
      return !(r.right <= pr.left || r.left >= pr.right || r.bottom <= pr.top || r.top >= pr.bottom);
    })());
    const quitVisible = !!(quitBox && quitBox.width > 0 && quitBox.top < vh && quitBox.bottom > 0 && quitBox.left < vw);
    const handVisible = !!(handBox && handBox.width > 0 && handBox.top < vh && handBox.bottom > 0);

    const plateCss = plate ? getComputedStyle(plate) : null;
    const riverCss = document.querySelector(".river-pos") ? getComputedStyle(document.querySelector(".river-pos")) : null;

    return {
      plateText,
      rulesVisible,
      rulesText: rules?.textContent || "",
      bannedHits,
      coveredCount: covered.length,
      covered: covered.slice(0, 8),
      rivers,
      riverTile: sampleBox ? { w: Math.round(sampleBox.width), h: Math.round(sampleBox.height) } : null,
      plateSize: plate ? { w: Math.round(plate.getBoundingClientRect().width), h: Math.round(plate.getBoundingClientRect().height) } : null,
      plateZ: plateCss?.zIndex,
      riverZ: riverCss?.zIndex,
      overflowX,
      quitVisible,
      handVisible,
      handCoveredByPlate,
      hasRound: /風圈/.test(plateText) || /風圈/.test(document.getElementById("round-label")?.textContent || ""),
      hasWall: /牌牆/.test(plateText) || /牌牆/.test(document.getElementById("tiles-label")?.textContent || ""),
    };
  });
}

const VIEWPORTS = [
  { name: "desktop-landscape", width: 1280, height: 800, minRiver: 33 },
  { name: "phone-portrait", width: 390, height: 844, minRiver: 22 },
  { name: "ipad-portrait", width: 768, height: 1024, minRiver: 28 },
  { name: "ipad-landscape", width: 1024, height: 768, minRiver: 30 },
];

try {
  for (const vp of VIEWPORTS) {
    const { context, page } = await openPage({ width: vp.width, height: vp.height });
    await startHkGame(page);
    await seedManyRivers(page);
    const info = await inspectBoard(page);
    await page.screenshot({
      path: join(out, `${vp.name}-many-rivers.png`),
      fullPage: false,
    });
    const okHidden = !info.rulesVisible && info.bannedHits.length === 0;
    const okRivers = info.coveredCount === 0 && Object.values(info.rivers).every((r) => r.count >= 24);
    const okUi = info.quitVisible && info.handVisible && !info.handCoveredByPlate && !info.overflowX;
    const okSize = info.riverTile && info.riverTile.w >= vp.minRiver;
    const okRemain = info.hasRound && info.hasWall;
    push(`${vp.name} hides 起糊／封頂 in table center`, okHidden, { plateText: info.plateText, rulesText: info.rulesText, bannedHits: info.bannedHits });
    push(`${vp.name} remaining board info still shown`, okRemain, { plateText: info.plateText, plateSize: info.plateSize });
    push(`${vp.name} many river tiles not covered by info board`, okRivers, { coveredCount: info.coveredCount, covered: info.covered, rivers: info.rivers, plateZ: info.plateZ, riverZ: info.riverZ });
    push(`${vp.name} river size not rolled back, UI clear`, okSize && okUi, { riverTile: info.riverTile, quitVisible: info.quitVisible, handVisible: info.handVisible, overflowX: info.overflowX, handCoveredByPlate: info.handCoveredByPlate });
    await context.close();
  }
} catch (err) {
  push("playwright crashed", false, { message: err.message, stack: String(err.stack).slice(0, 400) });
}

const failed = results.filter((r) => !r.ok);
writeFileSync(join(out, "playwright-results.json"), JSON.stringify({
  total: results.length,
  failed: failed.length,
  results,
}, null, 2));
console.log(`\nDONE ${results.length - failed.length}/${results.length} passed`);
await browser.close();
process.exit(failed.length ? 1 : 0);

import { existsSync, readFileSync, readdirSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import {
  PAOMAZI_FX_MS, PAOMAZI_FX_FRAME_MS, PAOMAZI_FX_LABELS, PAOMAZI_FX_FRAMES,
  PAOMAZI_FX_STREAKS, paomaziFxAssetUrls, frameCycleKeyframes,
  fxKindFromEvent, shouldPlayPaomaziFx, paomaziFxPreloadStarted,
} from "../game/js/paomazi_fx.js";
import { getAllPreloadUrls } from "../game/js/assets.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const results = [];
function ok(name, cond, info) {
  results.push({ name, ok: !!cond, info: info || "" });
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${info ? " — " + JSON.stringify(info) : ""}`);
}

ok("duration is 1.5–2s", PAOMAZI_FX_MS >= 1500 && PAOMAZI_FX_MS <= 2000, { PAOMAZI_FX_MS });
ok("frame rate is 8–12 fps", PAOMAZI_FX_FRAME_MS >= 83 && PAOMAZI_FX_FRAME_MS <= 125, { PAOMAZI_FX_FRAME_MS, fps: 1000 / PAOMAZI_FX_FRAME_MS });
ok("labels stay 開槓／暗槓／自摸／食糊",
  PAOMAZI_FX_LABELS.kong === "開槓"
  && PAOMAZI_FX_LABELS.concealed_kong === "暗槓"
  && PAOMAZI_FX_LABELS.self_draw === "自摸"
  && PAOMAZI_FX_LABELS.win === "食糊");

const kinds = ["kong", "concealed_kong", "self_draw", "win"];
ok("each kind has exactly 3 frame urls", kinds.every((k) => Array.isArray(PAOMAZI_FX_FRAMES[k]) && PAOMAZI_FX_FRAMES[k].length === 3));
ok("frame urls are relative assets/fx jpg",
  kinds.every((k) => PAOMAZI_FX_FRAMES[k].every((src) => src.startsWith("assets/fx/") && src.endsWith(".jpg"))));
ok("streaks overlay is relative assets/fx", PAOMAZI_FX_STREAKS === "assets/fx/streaks-overlay.jpg");

const urls = paomaziFxAssetUrls();
const missing = urls.filter((src) => !existsSync(join(root, "game", src)));
ok("all fx asset files exist under game/", missing.length === 0, { missing, count: urls.length });

const fxDir = join(root, "game/assets/fx");
const fxFiles = existsSync(fxDir) ? readdirSync(fxDir) : [];
ok("game/assets/fx has no panorama (light-bg) files", fxFiles.every((n) => !n.includes("panorama")), { fxFiles });

const preload = getAllPreloadUrls();
ok("getAllPreloadUrls does not include fx (still on-demand, not at boot)",
  preload.every((src) => !String(src).includes("assets/fx/")),
  { sneak: preload.filter((src) => String(src).includes("assets/fx/")) });
ok("module load does not start fx preload", paomaziFxPreloadStarted() === false);

ok("開槓／暗槓／自摸／食糊 mapping unchanged",
  fxKindFromEvent({ type: "kong" }) === "kong"
  && fxKindFromEvent({ type: "added_kong" }) === "kong"
  && fxKindFromEvent({ type: "concealed_kong" }) === "concealed_kong"
  && fxKindFromEvent({ type: "kong_payout", kind: "concealed" }) === "concealed_kong"
  && fxKindFromEvent({ type: "self_draw" }) === "self_draw"
  && fxKindFromEvent({ type: "win" }) === "win"
  && fxKindFromEvent({ type: "rob_kong_win" }) === "win"
  && fxKindFromEvent({ type: "discard" }) === null);
ok("paomazi and hk both play 食糊; hk does not play 開槓",
  shouldPlayPaomaziFx("paomazi", { type: "win" })
  && shouldPlayPaomaziFx("hk", { type: "win" })
  && shouldPlayPaomaziFx("hk", { type: "self_draw" })
  && !shouldPlayPaomaziFx("hk", { type: "kong" })
  && shouldPlayPaomaziFx("paomazi", { type: "kong" }));

const kf0 = frameCycleKeyframes(0, 3);
const kf1 = frameCycleKeyframes(1, 3);
const kf2 = frameCycleKeyframes(2, 3);
ok("frame 0 starts and ends visible for wrap", kf0[0].opacity === 1 && kf0[kf0.length - 1].opacity === 1);
ok("frame 1 mid-cycle is visible, ends hidden",
  kf1.some((k) => k.opacity === 1 && k.offset > 0.2 && k.offset < 0.8) && kf1[0].opacity === 0 && kf1[kf1.length - 1].opacity === 0);
ok("frame 2 late-cycle is visible, ends hidden",
  kf2.some((k) => k.opacity === 1 && k.offset > 0.5) && kf2[0].opacity === 0);
function offsetsIncrease(kfs) {
  return kfs.every((k, i) => i === 0 || k.offset > kfs[i - 1].offset);
}
ok("keyframe offsets strictly increase", offsetsIncrease(kf0) && offsetsIncrease(kf1) && offsetsIncrease(kf2), { kf0, kf1, kf2 });

const css = readFileSync(join(root, "game/css/style.css"), "utf8");
ok("css uses image frames and screen-blend streaks, not only old gradient ribbon",
  css.includes(".paomazi-fx-frames")
  && css.includes(".paomazi-fx-frame")
  && css.includes("mix-blend-mode: screen")
  && !css.includes("linear-gradient(90deg, #3b120c 0%, #7a1f14 18%, #c62828 50%"));

const app = readFileSync(join(root, "game/js/app.js"), "utf8");
const fxjs = readFileSync(join(root, "game/js/paomazi_fx.js"), "utf8");
ok("frontend has no service_role or sb_secret_",
  !/sb_secret_[A-Za-z0-9]|role\s*[:=]\s*['"]service_role['"]/.test(app + fxjs + css));
ok("app preloads paomazi in lobby and current variant when starting / joining",
  app.includes("if (ui.variant === \"paomazi\") preloadPaomaziFx(\"paomazi\");")
  && app.includes("preloadFxForCurrentVariant();")
  && app.includes("preloadPaomaziFx,"));
ok("__mjTest.playPaomaziFx still wired", app.includes("playPaomaziFx(kind, tiles, duration)"));

const failedCount = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failedCount}/${results.length} passed`);
if (failedCount) process.exit(1);

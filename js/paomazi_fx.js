/**
 * 跑馬仔（大陸麻雀）專用特效：開槓、暗槓、自摸、食糊時，
 * 畫面中間出現一條好似寶可夢出特別招式嘅橫向特效帶，麻雀由左至右飛過。
 * 特效帶用 Gemini 生成嘅 3 幀光帶循環，再疊速度線同程式字。
 * 只用現有牌面 PNG、CSS／Web Animations 同 Web Audio 短音；零外部音檔。
 * 跑馬仔播開槓／暗槓／自摸／食糊；香港麻雀只播自摸（粉紅）同食糊（紅）。
 * pointer-events: none，播完清走。
 */

export const PAOMAZI_FX_MS = 1800;
/** 3 幀循環，約 10 fps（每幀 100ms）。 */
export const PAOMAZI_FX_FRAME_MS = 100;

export const PAOMAZI_FX_LABELS = {
  kong: "開槓",
  concealed_kong: "暗槓",
  self_draw: "自摸",
  win: "食糊",
};

export const PAOMAZI_FX_FRAMES = {
  kong: [
    "assets/fx/kong-gold-1.jpg",
    "assets/fx/kong-gold-2.jpg",
    "assets/fx/kong-gold-3.jpg",
  ],
  concealed_kong: [
    "assets/fx/concealed-purple-1.jpg",
    "assets/fx/concealed-purple-2.jpg",
    "assets/fx/concealed-purple-3.jpg",
  ],
  self_draw: [
    "assets/fx/selfdraw-magenta-1.jpg",
    "assets/fx/selfdraw-magenta-2.jpg",
    "assets/fx/selfdraw-magenta-3.jpg",
  ],
  win: [
    "assets/fx/win-red-1.jpg",
    "assets/fx/win-red-2.jpg",
    "assets/fx/win-red-3.jpg",
  ],
};

export const PAOMAZI_FX_STREAKS = "assets/fx/streaks-overlay.jpg";

const DEFAULT_TILES = {
  kong: ["Z", "Z", "Z", "Z"],
  concealed_kong: ["F", "F", "F", "F"],
  self_draw: ["Z", "5w", "5t", "5s"],
  win: ["Z", "1w", "9w", "E"],
};

const MID_FRAME_INDEX = 1;

let active = null;
let hostEl = null;
let fxPreloadStarted = false;
const preloadedUrls = new Set();

export function paomaziFxAssetUrls() {
  const urls = [PAOMAZI_FX_STREAKS];
  Object.values(PAOMAZI_FX_FRAMES).forEach((list) => {
    list.forEach((src) => urls.push(src));
  });
  return urls;
}

/** 跑馬仔預載四色；香港麻雀只預載自摸粉紅、食糊紅同速度線。 */
export function fxAssetUrlsForVariant(variantOrRules) {
  if (isPaomaziVariant(variantOrRules)) return paomaziFxAssetUrls();
  return [PAOMAZI_FX_STREAKS, ...PAOMAZI_FX_FRAMES.self_draw, ...PAOMAZI_FX_FRAMES.win];
}

export function paomaziFxPreloadStarted() {
  return fxPreloadStarted;
}

function loadFxUrls(urls) {
  const pending = (urls || []).filter((src) => src && !preloadedUrls.has(src));
  pending.forEach((src) => preloadedUrls.add(src));
  if (!pending.length && fxPreloadStarted) return Promise.resolve();
  fxPreloadStarted = true;
  if (typeof Image === "undefined") return Promise.resolve();
  return Promise.all(pending.map((src) => new Promise((resolve) => {
    const img = new Image();
    img.decoding = "async";
    const done = () => resolve(img);
    img.onload = () => {
      if (typeof img.decode === "function") img.decode().then(done).catch(done);
      else done();
    };
    img.onerror = done;
    img.src = src;
  })));
}

/**
 * 按玩法預載特效圖。可重入、可先香港後跑馬仔再補其餘幀。
 * 瀏覽器無 Image 時（例如單元測試）直接完成。
 */
export function preloadPaomaziFx(variantOrRules) {
  return loadFxUrls(fxAssetUrlsForVariant(variantOrRules));
}

/** 3 幀循環嘅透明度關鍵幀；頭尾交叉淡化，減輕 3→1 回跳。offset 嚴格遞增。 */
export function frameCycleKeyframes(index, count = 3) {
  const fade = 0.1;
  const slot = 1 / count;
  let raw;
  if (index === 0) {
    raw = [
      { offset: 0, opacity: 1 },
      { offset: Math.max(0, slot - fade * 0.5), opacity: 1 },
      { offset: Math.min(1, slot + fade * 0.5), opacity: 0 },
      { offset: Math.max(0, 1 - fade), opacity: 0 },
      { offset: 1, opacity: 1 },
    ];
  } else {
    const on = index * slot;
    const off = on + slot;
    raw = [
      { offset: 0, opacity: 0 },
      { offset: Math.max(0, on - fade * 0.5), opacity: 0 },
      { offset: Math.min(1, on + fade * 0.5), opacity: 1 },
      { offset: Math.max(0, off - fade * 0.5), opacity: 1 },
      { offset: Math.min(0.999, off + fade * 0.5), opacity: index === count - 1 ? 0 : 0 },
      { offset: 1, opacity: 0 },
    ];
  }
  const deduped = [];
  raw.forEach((kf) => {
    const offset = Math.max(0, Math.min(1, kf.offset));
    const prev = deduped[deduped.length - 1];
    if (prev && Math.abs(prev.offset - offset) < 0.0001) {
      prev.opacity = kf.opacity;
    } else {
      deduped.push({ offset, opacity: kf.opacity });
    }
  });
  return deduped;
}

export function fxKindFromEvent(event) {
  if (!event || !event.type) return null;
  const type = event.type;
  if (type === "concealed_kong") return "concealed_kong";
  if (type === "kong" || type === "added_kong") return "kong";
  if (type === "kong_payout") {
    return event.kind === "concealed" ? "concealed_kong" : "kong";
  }
  if (type === "self_draw") return "self_draw";
  if (type === "win" || type === "rob_kong_win") return "win";
  return null;
}

export function isPaomaziVariant(variantOrRules) {
  if (!variantOrRules) return false;
  if (typeof variantOrRules === "string") return variantOrRules === "paomazi";
  return variantOrRules.variant === "paomazi" || variantOrRules === "paomazi";
}

export function allowedFxKinds(variantOrRules) {
  if (isPaomaziVariant(variantOrRules)) return ["kong", "concealed_kong", "self_draw", "win"];
  if (!variantOrRules) return [];
  return ["self_draw", "win"];
}

export function shouldPlayPaomaziFx(variantOrRules, event) {
  const kind = fxKindFromEvent(event);
  if (!kind) return false;
  return allowedFxKinds(variantOrRules).includes(kind);
}

export function tilesFromEvent(event, kind) {
  const raw = event && (event.tiles || event.hand || event.codes);
  const list = Array.isArray(raw) ? raw.map((item) => {
    if (!item) return null;
    if (typeof item === "string") return item;
    if (item.code) return item.code;
    return null;
  }).filter(Boolean) : [];
  if (list.length) {
    if (kind === "kong" || kind === "concealed_kong") return list.slice(0, 4);
    return list.slice(0, 6);
  }
  if (event && event.tile) return [event.tile, event.tile, event.tile, event.tile];
  return (DEFAULT_TILES[kind] || DEFAULT_TILES.win).slice();
}

function mostVisibleFrameIndex(frames) {
  let best = 0;
  let bestOp = -1;
  frames.forEach((el, i) => {
    let op = 0;
    try { op = Number(getComputedStyle(el).opacity); } catch (err) { op = el.classList.contains("is-on") ? 1 : 0; }
    if (Number.isNaN(op)) op = 0;
    if (op > bestOp) {
      bestOp = op;
      best = i;
    }
  });
  return frames.length ? best : -1;
}

export function fxState() {
  const node = hostEl || document.getElementById("paomazi-fx");
  const playing = !!(node && !node.hidden && node.classList.contains("is-on"));
  const label = node && node.querySelector(".paomazi-fx-label");
  const tiles = node ? Array.from(node.querySelectorAll(".paomazi-fx-tile img")).map((img) => img.getAttribute("data-code") || "") : [];
  const rect = node && playing ? node.getBoundingClientRect() : null;
  const ribbon = node && node.querySelector(".paomazi-fx-ribbon");
  const ribbonRect = ribbon ? ribbon.getBoundingClientRect() : null;
  const frames = node ? Array.from(node.querySelectorAll(".paomazi-fx-frame")) : [];
  const streaks = node && node.querySelector(".paomazi-fx-streaks");
  const streakSrc = streaks
    ? (streaks.getAttribute("data-src") || (streaks.querySelector("img") && streaks.querySelector("img").getAttribute("src")) || "")
    : "";
  const frameSrcs = frames.map((img) => img.getAttribute("src") || "");
  const usesImageFrames = frames.length >= 3 && frameSrcs.every((src) => /assets\/fx\//.test(src));
  let animated = false;
  if (playing && node && !node.classList.contains("is-frozen") && typeof node.getAnimations === "function") {
    try {
      animated = node.getAnimations({ subtree: true }).some((anim) => {
        const state = anim.playState;
        return state === "running" || state === "pending";
      });
    } catch (err) { animated = false; }
  }
  return {
    playing,
    kind: node ? node.getAttribute("data-kind") || "" : "",
    label: label ? label.textContent : "",
    tiles,
    pointerEvents: node ? getComputedStyle(node).pointerEvents : "none",
    overflowX: rect ? rect.left < -2 || rect.right > (window.innerWidth + 2) : false,
    ribbonOverflow: ribbonRect
      ? ribbonRect.left < -8 || ribbonRect.right > window.innerWidth + 8
        || ribbonRect.top < -8 || ribbonRect.bottom > window.innerHeight + 8
      : false,
    usesImageFrames,
    frameSrcs,
    frameCount: frames.length,
    activeFrame: mostVisibleFrameIndex(frames),
    hasStreaks: /assets\/fx\//.test(streakSrc),
    animated,
    frozen: !!(node && node.classList.contains("is-frozen")),
  };
}

function ensureHost() {
  if (hostEl && hostEl.isConnected) return hostEl;
  let node = document.getElementById("paomazi-fx");
  if (!node) {
    node = document.createElement("div");
    node.id = "paomazi-fx";
    document.body.appendChild(node);
  }
  node.className = "paomazi-fx";
  node.setAttribute("aria-hidden", "true");
  node.hidden = true;
  hostEl = node;
  return node;
}

function stopFx(node) {
  if (active && active.timer) {
    clearTimeout(active.timer);
  }
  if (active && active.intervals) {
    active.intervals.forEach((id) => clearInterval(id));
  }
  if (active && active.anims) {
    active.anims.forEach((anim) => {
      try { anim.cancel(); } catch (err) { /* ignore */ }
    });
  }
  active = null;
  if (!node) node = hostEl || document.getElementById("paomazi-fx");
  if (!node) return;
  node.classList.remove("is-on", "is-frozen");
  node.hidden = true;
  node.removeAttribute("data-kind");
  node.replaceChildren();
}

export function clearPaomaziFx() {
  stopFx();
}

function playWhoosh(enabled) {
  if (!enabled) return;
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    const ctx = playWhoosh.ctx || new Ctx();
    playWhoosh.ctx = ctx;
    if (ctx.state === "suspended") ctx.resume().catch(() => {});
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const filter = ctx.createBiquadFilter();
    osc.type = "sawtooth";
    osc.frequency.setValueAtTime(280, now);
    osc.frequency.exponentialRampToValueAtTime(880, now + 0.22);
    osc.frequency.exponentialRampToValueAtTime(420, now + 0.5);
    filter.type = "lowpass";
    filter.frequency.setValueAtTime(1800, now);
    filter.frequency.exponentialRampToValueAtTime(700, now + 0.5);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(0.05, now + 0.05);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.55);
    osc.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.58);
  } catch (err) { /* 課堂機可能禁咗音訊 */ }
}

/**
 * @param {object} options
 * @param {string} options.kind
 * @param {string[]} [options.tiles]
 * @param {number} [options.duration]
 * @param {(code: string) => string} [options.getTileSrc]
 * @param {boolean} [options.sound]
 */
export function playPaomaziFx(options = {}) {
  const kind = options.kind && PAOMAZI_FX_LABELS[options.kind] ? options.kind : null;
  if (!kind) return { ok: false, duration: 0 };
  preloadPaomaziFx(kind === "kong" || kind === "concealed_kong" ? "paomazi" : "hk");
  const duration = Number.isFinite(options.duration) ? Math.max(0, options.duration) : PAOMAZI_FX_MS;
  const tiles = (options.tiles && options.tiles.length ? options.tiles : DEFAULT_TILES[kind]).slice(0, 6);
  const getSrc = options.getTileSrc || ((code) => `assets/tiles/${code}.png`);
  const node = ensureHost();
  stopFx(node);

  if (duration === 0) {
    // 測試用：停在動畫中間幀（光脈衝同飛牌都在），隨即可以由呼叫方決定幾時清。
    paintRibbon(node, kind, tiles, getSrc, { frozen: true });
    node.hidden = false;
    node.classList.add("is-on", "is-frozen");
    return { ok: true, duration: 0, node, stop: () => stopFx(node) };
  }

  paintRibbon(node, kind, tiles, getSrc, { frozen: false });
  node.hidden = false;
  node.classList.add("is-on");
  playWhoosh(options.sound !== false);

  const ribbon = node.querySelector(".paomazi-fx-ribbon");
  const framesWrap = node.querySelector(".paomazi-fx-frames");
  const frameNodes = Array.from(node.querySelectorAll(".paomazi-fx-frame"));
  const tileNodes = Array.from(node.querySelectorAll(".paomazi-fx-tile"));
  const streaks = node.querySelector(".paomazi-fx-streaks img");
  const anims = [];
  const reduced = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
  const cycleMs = PAOMAZI_FX_FRAME_MS * Math.max(1, frameNodes.length);

  if (ribbon && ribbon.animate && !reduced) {
    anims.push(ribbon.animate([
      { transform: "translateY(12px) scaleY(0.2)", opacity: 0 },
      { transform: "translateY(0) scaleY(1)", opacity: 1, offset: 0.12 },
      { transform: "translateY(0) scaleY(1)", opacity: 1, offset: 0.84 },
      { transform: "translateY(-6px) scaleY(0.85)", opacity: 0 },
    ], { duration, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)", fill: "forwards" }));
  }
  if (framesWrap && framesWrap.animate && !reduced) {
    anims.push(framesWrap.animate([
      { filter: "brightness(1)", transform: "scale(1.06) translateX(0)" },
      { filter: "brightness(1.18)", transform: "scale(1.08) translateX(-2%)", offset: 0.45 },
      { filter: "brightness(1.05)", transform: "scale(1.1) translateX(-4%)" },
    ], { duration, easing: "ease-in-out", fill: "forwards" }));
  }
  if (!reduced && frameNodes.length && frameNodes[0].animate) {
    frameNodes.forEach((frame, index) => {
      anims.push(frame.animate(frameCycleKeyframes(index, frameNodes.length), {
        duration: cycleMs,
        iterations: Infinity,
        easing: "linear",
      }));
    });
  } else if (frameNodes[MID_FRAME_INDEX]) {
    frameNodes.forEach((frame, index) => {
      frame.classList.toggle("is-on", index === MID_FRAME_INDEX);
    });
  }
  if (streaks && streaks.animate && !reduced) {
    anims.push(streaks.animate([
      { transform: "translateX(-28%)", opacity: 0.55 },
      { transform: "translateX(8%)", opacity: 0.95, offset: 0.55 },
      { transform: "translateX(36%)", opacity: 0.6 },
    ], { duration, easing: "linear", fill: "forwards" }));
  }
  tileNodes.forEach((tile, index) => {
    if (!tile.animate || reduced) {
      tile.style.transform = "translateX(28%) rotate(4deg)";
      tile.style.opacity = "1";
      return;
    }
    const delay = 70 * index;
    anims.push(tile.animate([
      { transform: "translateX(-130%) rotate(-18deg)", opacity: 0, offset: 0 },
      { transform: "translateX(-8%) rotate(-4deg)", opacity: 1, offset: 0.28 },
      { transform: "translateX(55%) rotate(6deg)", opacity: 1, offset: 0.7 },
      { transform: "translateX(140%) rotate(16deg)", opacity: 0, offset: 1 },
    ], { duration, delay, easing: "cubic-bezier(0.22, 0.7, 0.2, 1)", fill: "forwards" }));
  });

  const handle = {
    ok: true,
    duration,
    node,
    anims,
    intervals: [],
    timer: 0,
    stop: () => stopFx(node),
  };
  handle.timer = setTimeout(() => stopFx(node), duration + 80);
  active = handle;
  return handle;
}

function paintRibbon(node, kind, tiles, getSrc, options = {}) {
  const frozen = !!options.frozen;
  node.setAttribute("data-kind", kind);
  node.className = `paomazi-fx is-on kind-${kind}${frozen ? " is-frozen" : ""}`;
  const ribbon = document.createElement("div");
  ribbon.className = "paomazi-fx-ribbon";

  const framesWrap = document.createElement("div");
  framesWrap.className = "paomazi-fx-frames";
  const frameSrcs = PAOMAZI_FX_FRAMES[kind] || PAOMAZI_FX_FRAMES.win;
  const shown = frozen ? MID_FRAME_INDEX : 0;
  frameSrcs.forEach((src, i) => {
    const img = document.createElement("img");
    img.className = "paomazi-fx-frame" + (i === shown ? " is-on" : "");
    img.setAttribute("data-frame", String(i));
    img.alt = "";
    img.decoding = "async";
    img.draggable = false;
    img.src = src;
    framesWrap.appendChild(img);
  });

  const streaks = document.createElement("div");
  streaks.className = "paomazi-fx-streaks";
  streaks.setAttribute("data-src", PAOMAZI_FX_STREAKS);
  const streakImg = document.createElement("img");
  streakImg.alt = "";
  streakImg.decoding = "async";
  streakImg.draggable = false;
  streakImg.src = PAOMAZI_FX_STREAKS;
  streaks.appendChild(streakImg);

  const label = document.createElement("div");
  label.className = "paomazi-fx-label";
  label.textContent = PAOMAZI_FX_LABELS[kind];
  const track = document.createElement("div");
  track.className = "paomazi-fx-track";
  tiles.forEach((code) => {
    const wrap = document.createElement("div");
    wrap.className = "paomazi-fx-tile";
    const img = document.createElement("img");
    img.alt = code;
    img.decoding = "async";
    img.setAttribute("data-code", code);
    img.src = getSrc(code);
    wrap.appendChild(img);
    track.appendChild(wrap);
  });
  ribbon.append(framesWrap, streaks, label, track);
  node.replaceChildren(ribbon);
}

export default {
  PAOMAZI_FX_MS,
  PAOMAZI_FX_FRAME_MS,
  PAOMAZI_FX_LABELS,
  PAOMAZI_FX_FRAMES,
  PAOMAZI_FX_STREAKS,
  paomaziFxAssetUrls,
  fxAssetUrlsForVariant,
  preloadPaomaziFx,
  frameCycleKeyframes,
  fxKindFromEvent,
  allowedFxKinds,
  shouldPlayPaomaziFx,
  tilesFromEvent,
  playPaomaziFx,
  clearPaomaziFx,
  fxState,
  isPaomaziVariant,
};

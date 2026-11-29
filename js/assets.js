/**
 * 美術資源映射、預載與圖片解碼快取模組（純 ES Module，無需 bundler）
 */

export const UI_ASSETS = {
  lobbyBg: "assets/ui/lobby-manga.png",
  tableBg: "assets/ui/table-overhead.png",
};

export const TILE_BACK_SRC = "assets/tiles/back.png";

const FLOWER_MAP = {
  H1: "flower_spring.png",
  H2: "flower_summer.png",
  H3: "flower_autumn.png",
  H4: "flower_winter.png",
  H5: "flower_plum.png",
  H6: "flower_orchid.png",
  H7: "flower_chrys.png",
  H8: "flower_bamboo.png",
};

const HONOR_MAP = {
  E: "wind_e.png",
  S: "wind_s.png",
  W: "wind_w.png",
  N: "wind_n.png",
  Z: "dragon_c.png",
  F: "dragon_f.png",
  B: "dragon_p.png",
};

/** 建立完整牌面代碼 -> PNG 相對路徑對照表 */
export const TILE_ASSET_MAP = (() => {
  const map = {};
  for (let n = 1; n <= 9; n += 1) {
    map[`${n}w`] = `assets/tiles/man_${n}.png`;
    map[`${n}t`] = `assets/tiles/pin_${n}.png`;
    map[`${n}s`] = `assets/tiles/sou_${n}.png`;
  }
  Object.entries(HONOR_MAP).forEach(([code, file]) => {
    map[code] = `assets/tiles/${file}`;
  });
  Object.entries(FLOWER_MAP).forEach(([code, file]) => {
    map[code] = `assets/tiles/${file}`;
  });
  return Object.freeze(map);
})();

/** 12 款日式漫畫預設頭像（avatar_01.png 至 avatar_12.png） */
export const AVATARS = Array.from({ length: 12 }, (_, idx) => {
  const num = String(idx + 1).padStart(2, "0");
  return {
    id: `avatar_${num}`,
    uri: `assets/avatars/avatar_${num}.png`,
  };
});

/** 判斷是否為合法圖片路徑或玩家上傳之 data:image */
export function isValidAvatarSrc(src) {
  if (typeof src !== "string" || !src.trim()) return false;
  return (
    src.startsWith("data:image/") ||
    src.startsWith("assets/") ||
    src.startsWith("./assets/") ||
    /\.(png|jpe?g|webp|gif)$/i.test(src)
  );
}

/** 根據牌面代碼取得對應 PNG 路徑（找不到時退回牌背防破圖） */
export function getTileSrcByCode(code) {
  if (!code) return TILE_BACK_SRC;
  return TILE_ASSET_MAP[code] || TILE_BACK_SRC;
}

/** 記憶體內保留已載入及解碼嘅 Image 實例，避免 GC 回收導致打牌閃白 */
const decodedCache = new Map();

function loadSingleImage(src) {
  if (decodedCache.has(src)) {
    return Promise.resolve(decodedCache.get(src));
  }
  return new Promise((resolve) => {
    const img = new Image();
    img.decoding = "async";
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      decodedCache.set(src, img);
      resolve(img);
    };
    img.onload = () => {
      if (typeof img.decode === "function") {
        img.decode().then(finish).catch(finish);
      } else {
        finish();
      }
    };
    img.onerror = () => {
      // 即使個別圖片載入失敗亦不卡死進度條
      finish();
    };
    img.src = src;
  });
}

/** 取得所有必須預載嘅資源清單（共 57 張：42 牌面 + 1 牌背 + 12 頭像 + 2 背景） */
export function getAllPreloadUrls() {
  const urls = new Set([
    UI_ASSETS.lobbyBg,
    UI_ASSETS.tableBg,
    TILE_BACK_SRC,
    ...Object.values(TILE_ASSET_MAP),
    ...AVATARS.map((a) => a.uri),
  ]);
  return Array.from(urls);
}

/**
 * 批次並行預載所有圖片資源（限制併發數保護行動裝置及 iPad 記憶體峰值）
 * @param {(loaded: number, total: number, percent: number) => void} onProgress
 */
export async function preloadAllAssets(onProgress) {
  const urls = getAllPreloadUrls();
  const total = urls.length;
  let loaded = 0;
  const concurrency = 8;
  let cursor = 0;

  const report = () => {
    if (typeof onProgress === "function") {
      const pct = total > 0 ? Math.round((loaded / total) * 100) : 100;
      onProgress(loaded, total, pct);
    }
  };

  report();

  async function worker() {
    while (cursor < total) {
      const currentIdx = cursor;
      cursor += 1;
      await loadSingleImage(urls[currentIdx]);
      loaded += 1;
      report();
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, total) }, () => worker());
  await Promise.all(workers);
}

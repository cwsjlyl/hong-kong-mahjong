/**
 * 美術資源映射、預載與圖片解碼快取模組（純 ES Module，無需 bundler）
 */

export const UI_ASSETS = {
  lobbyBg: "assets/ui/lobby-manga.png",
  tableBg: "assets/ui/table-overhead.png",
  // 大廳標題圖：由 gemini-art/title-logo.png 複製為 title-logo.png。未到檔時大廳會顯示文字「放左工，開枱啦！」。
  titleLogo: "assets/ui/title-logo.png",
  // t172：輪到本機玩家出牌時場中央顯示嘅橫額（去咗米色底，帶 alpha）。
  discardPrompt: "assets/ui/discard-prompt.png",
};

/** 上／碰／開槓／食糊／自摸 漫畫氣泡。來源 gemini-art/bubble-*.png，未到檔時用文字氣球。 */
export const BUBBLE_ASSETS = {
  chi: "assets/ui/bubbles/chi.png",
  pong: "assets/ui/bubbles/pong.png",
  kong: "assets/ui/bubbles/kong.png",
  win: "assets/ui/bubbles/win.png",
  self: "assets/ui/bubbles/self.png",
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

/**
 * 12 款日式漫畫預設頭像（avatar_01.png 至 avatar_12.png）
 *
 * 頭像掛鉤：avatar_01 預留俾「李主任盛裝」——
 * 來源 /workspace/edu-games/hong-kong-mahjong/gemini-art/lee-god-of-gamblers.png
 * 到檔後 resize 成 256×256 PNG，寫入 assets/avatars/avatar_01.png。
 * 舊檔備份喺 assets/avatars/avatar_01.bak.png。未到檔就沿用舊頭像，唔好自己造一張假臉。
 * 可用 game/assets/apply-new-art.sh 一次過套入標題圖、氣泡同頭像。
 */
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

/** 取得所有必須預載嘅資源清單（牌面、牌背、頭像、背景、標題圖、氣泡；缺檔唔會卡死進度條） */
export function getAllPreloadUrls() {
  const urls = new Set([
    "assets/ui/lobby-bright.png",
    UI_ASSETS.tableBg,
    UI_ASSETS.titleLogo,
    UI_ASSETS.discardPrompt,
    TILE_BACK_SRC,
    ...Object.values(TILE_ASSET_MAP),
    ...Object.values(BUBBLE_ASSETS),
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

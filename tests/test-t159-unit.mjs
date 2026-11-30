import { readFileSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";
import {
  createTable, prepareNextRound, startingScores, STARTING_SCORE, scoreDeltas, calculateScore,
} from "../game/js/mahjong_engine.js";
import { STARTING_SCORES } from "../game/js/online_round.js";
import {
  shouldPlayPaomaziFx, allowedFxKinds, fxKindFromEvent, fxAssetUrlsForVariant,
  PAOMAZI_FX_LABELS, paomaziFxPreloadStarted,
} from "../game/js/paomazi_fx.js";
import { getAllPreloadUrls } from "../game/js/assets.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const results = [];
function ok(name, cond, info) {
  results.push({ name, ok: !!cond, info: info || "" });
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${info ? " — " + JSON.stringify(info) : ""}`);
}

// ---- 本金 0，香港麻雀同跑馬仔一様；可負數；下一局累積 ----
ok("STARTING_SCORE is 0", STARTING_SCORE === 0);
ok("startingScores / STARTING_SCORES are 0×4", startingScores().join(",") === "0,0,0,0" && STARTING_SCORES.join(",") === "0,0,0,0");
const hkTable = createTable({ variant: "hk" }, startingScores());
const paoTable = createTable({ variant: "paomazi" }, startingScores());
ok("hk and paomazi new tables start at 0", hkTable.scores.join(",") === "0,0,0,0" && paoTable.scores.join(",") === "0,0,0,0");
const after = startingScores().map((n, i) => n + scoreDeltas(0, calculateScore(3, false, false, { minFan: 0, maxFan: 13 }).payPerPlayer)[i]);
ok("from 0, losers can go negative", after[0] > 0 && after.slice(1).every((n) => n < 0), { after });
hkTable.scores = after.slice();
hkTable.settlement = { kind: "win", winnerSeat: 0 };
prepareNextRound(hkTable);
ok("下一局 keeps accumulated including negatives", hkTable.scores.join(",") === after.join(","));
ok("開新遊戲 resets to 0", createTable({ variant: "hk" }, startingScores()).scores.join(",") === "0,0,0,0");

// ---- 特效觸發：單機／連線同一套 shouldPlayPaomaziFx ----
ok("labels stay 自摸／食糊／開槓／暗槓",
  PAOMAZI_FX_LABELS.self_draw === "自摸" && PAOMAZI_FX_LABELS.win === "食糊"
  && PAOMAZI_FX_LABELS.kong === "開槓" && PAOMAZI_FX_LABELS.concealed_kong === "暗槓");
ok("hk allowed kinds are only 自摸／食糊", allowedFxKinds("hk").join(",") === "self_draw,win" && allowedFxKinds({ variant: "hk" }).join(",") === "self_draw,win");
ok("paomazi allowed kinds include 開槓／暗槓／自摸／食糊", allowedFxKinds("paomazi").join(",") === "kong,concealed_kong,self_draw,win");
ok("missing variant plays nothing", allowedFxKinds(null).length === 0 && shouldPlayPaomaziFx(null, { type: "win" }) === false);
ok("hk plays 自摸 and 食糊 and 搶槓胡",
  shouldPlayPaomaziFx("hk", { type: "self_draw" })
  && shouldPlayPaomaziFx({ variant: "hk" }, { type: "win" })
  && shouldPlayPaomaziFx("hk", { type: "rob_kong_win" }));
ok("hk does not play 開槓／暗槓／補槓／槓分",
  !shouldPlayPaomaziFx("hk", { type: "kong" })
  && !shouldPlayPaomaziFx("hk", { type: "added_kong" })
  && !shouldPlayPaomaziFx("hk", { type: "concealed_kong" })
  && !shouldPlayPaomaziFx("hk", { type: "kong_payout", kind: "ming" })
  && !shouldPlayPaomaziFx("hk", { type: "kong_payout", kind: "concealed" }));
ok("paomazi still plays all four",
  shouldPlayPaomaziFx("paomazi", { type: "kong" })
  && shouldPlayPaomaziFx("paomazi", { type: "concealed_kong" })
  && shouldPlayPaomaziFx("paomazi", { type: "self_draw" })
  && shouldPlayPaomaziFx("paomazi", { type: "win" }));
ok("rob_kong_win maps to 食糊", fxKindFromEvent({ type: "rob_kong_win" }) === "win");

const hkUrls = fxAssetUrlsForVariant("hk");
const paoUrls = fxAssetUrlsForVariant("paomazi");
ok("hk preload has 自摸粉紅、食糊紅、速度線, no 開槓／暗槓",
  hkUrls.some((u) => u.includes("selfdraw-magenta"))
  && hkUrls.some((u) => u.includes("win-red"))
  && hkUrls.some((u) => u.includes("streaks-overlay"))
  && !hkUrls.some((u) => u.includes("kong-gold") || u.includes("concealed-purple")),
  { hkUrls });
ok("paomazi preload still has all four colours",
  paoUrls.some((u) => u.includes("kong-gold")) && paoUrls.some((u) => u.includes("concealed-purple"))
  && paoUrls.some((u) => u.includes("selfdraw-magenta")) && paoUrls.some((u) => u.includes("win-red")));
ok("boot preload list still has no fx", getAllPreloadUrls().every((src) => !String(src).includes("assets/fx/")));
ok("module load does not start fx preload", paomaziFxPreloadStarted() === false);

const app = readFileSync(join(root, "game/js/app.js"), "utf8");
const fxjs = readFileSync(join(root, "game/js/paomazi_fx.js"), "utf8");
ok("offline claim log, AI/self win, and online playNetEvent all call maybePlayPaomaziFx",
  app.includes("if (fxEvent) maybePlayPaomaziFx(fxEvent);")
  && app.includes('maybePlayPaomaziFx({ type: "self_draw"')
  && /function playNetEvent\(event\)[\s\S]*maybePlayPaomaziFx\(event\);/.test(app));
ok("__mjTest exposes maybePlayPaomaziFx and playNetEvent for the same path",
  app.includes("maybePlayPaomaziFx,") && app.includes("playNetEvent,"));
ok("frontend has no service_role or sb_secret_",
  !/sb_secret_[A-Za-z0-9]|role\s*[:=]\s*['"]service_role['"]/.test(app + fxjs));

// ---- SQL already covers HK create_room (not only paomazi); no new migration ----
const sql = readFileSync(join(root, "game/sql/t157_starting_score_zero.sql"), "utf8");
ok("SQL sets column default 0", /alter table public\.room_players alter column score set default 0/.test(sql));
ok("SQL HK create_room (no variant arg) inserts score 0",
  /create or replace function mj_private\.create_room\(/.test(sql)
  && /insert into public\.room_players\(room_id, seat, display_name, avatar, is_ai, is_ready, score, player_id\)\s*values \(room_id, 0,[\s\S]*?false, true, 0, uid\)/.test(sql));
ok("SQL join_room and set_seat_ai also insert 0",
  sql.includes("false, false, 0, uid") && sql.includes("'🀄', true, true, 0, null"));
ok("SQL create_room_paomazi also inserts 0", sql.includes("false, true, 0, uid"));
ok("SQL fallbacks use [0,0,0,0] and empty seat score 0",
  sql.includes("'[0,0,0,0]'::jsonb") && sql.includes("'score', 0") && !sql.includes("'score', 1000"));
ok("SQL does not include service_role or sb_secret", !/sb_secret_[A-Za-z0-9]|role\s*[:=]\s*['"]service_role['"]/.test(sql));

const failedCount = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failedCount}/${results.length} passed`);
if (failedCount) process.exit(1);

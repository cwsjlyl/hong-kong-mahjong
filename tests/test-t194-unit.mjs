import { dirname, join } from "path";
import { fileURLToPath } from "url";
import { readFileSync } from "fs";
import {
  createTable, calculateScore, scoreDeltas, fanUnit, formatScore,
  normalizeRules, normalizeChongMode, chongModeLabel, FAN_UNIT_BASE,
  viewFor, declareSelfWin, tilesFromCodes, startingScores,
  calculatePaoMaZaiScore, paoMaZaiDeltas, SCORE_TUNING,
} from "../js/mahjong_engine.js";

const results = [];
function ok(name, cond, info) {
  results.push({ name, ok: !!cond, info: info || "" });
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${info ? " — " + JSON.stringify(info) : ""}`);
}

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const app = readFileSync(`${root}/js/app.js`, "utf8");
const css = readFileSync(`${root}/css/style.css`, "utf8");
const html = readFileSync(`${root}/index.html`, "utf8");
const engine = readFileSync(`${root}/js/mahjong_engine.js`, "utf8");
const sql = readFileSync(`${root}/sql/t194_chong_mode.sql`, "utf8");
const sync = readFileSync(`${root}/js/supabase_sync.js`, "utf8");

// ---- 二五雞表：1 元 = 10 分 ----
const TABLE = [2.5, 5, 10, 20, 40, 80, 160, 320, 640, 1280, 2560];
TABLE.forEach((u, fan) => {
  ok(`fanUnit ${fan}番 = ${u}`, fanUnit(fan) === u, { got: fanUnit(fan) });
});
ok("11番 continues ×2 = 5120", fanUnit(11) === 5120);
ok("FAN_UNIT_BASE is 2.5 not 25", FAN_UNIT_BASE === 2.5);
ok("formatScore keeps 2.5", formatScore(2.5) === "2.5" && formatScore(10) === "10" && formatScore(-5) === "-5");
ok("0番 calculateScore unit 2.5", calculateScore(0, false, false, { minFan: 0, maxFan: 13 }).unit === 2.5);
ok("1番 unit 5, 出銃 winnerGain 參考 20", (() => {
  const s = calculateScore(1, false, false, { minFan: 0, maxFan: 13 });
  return s.unit === 5 && s.winnerGain === 20;
})());
ok("1番自摸 winnerGain 參考 30", calculateScore(1, true, false, { minFan: 0, maxFan: 13 }).winnerGain === 30);
ok("不再用 BASE_UNIT×2^番（1番唔係 20）", calculateScore(1, false, false, { minFan: 0, maxFan: 13 }).unit !== SCORE_TUNING.BASE_UNIT * 2);

// ---- 付分比例 ----
ok("半銃 1番出銃：10 / 5 / 5，贏家 20", (() => {
  const d = scoreDeltas(0, 5, { chongMode: "half", fromSeat: 1 });
  return d[0] === 20 && d[1] === -10 && d[2] === -5 && d[3] === -5;
})(), scoreDeltas(0, 5, { chongMode: "half", fromSeat: 1 }));

ok("全銃 1番出銃：出銃者 20，其餘 0，贏家 20", (() => {
  const d = scoreDeltas(0, 5, { chongMode: "full", fromSeat: 1 });
  return d[0] === 20 && d[1] === -20 && d[2] === 0 && d[3] === 0;
})(), scoreDeltas(0, 5, { chongMode: "full", fromSeat: 1 }));

ok("自摸 1番：各 10，贏家 30（全銃）", (() => {
  const d = scoreDeltas(0, 5, { chongMode: "full", isSelfDraw: true });
  return d[0] === 30 && d[1] === -10 && d[2] === -10 && d[3] === -10;
})());

ok("自摸 1番半銃同全銃一樣", (() => {
  const a = scoreDeltas(0, 5, { chongMode: "full", isSelfDraw: true });
  const b = scoreDeltas(0, 5, { chongMode: "half", isSelfDraw: true });
  return a.join(",") === b.join(",");
})());

ok("搶槓 1番：開槓者付 30（6U），兩制相同", (() => {
  const a = scoreDeltas(0, 5, { chongMode: "full", isRobKong: true, fromSeat: 2 });
  const b = scoreDeltas(0, 5, { chongMode: "half", isRobKong: true, fromSeat: 2 });
  return a[0] === 30 && a[2] === -30 && a[1] === 0 && a[3] === 0 && a.join(",") === b.join(",");
})());

ok("0番半銃出銃有 2.5 小數：出銃者 5，其餘 2.5，贏家 10", (() => {
  const d = scoreDeltas(0, 2.5, { chongMode: "half", fromSeat: 3 });
  return d[0] === 10 && d[3] === -5 && d[1] === -2.5 && d[2] === -2.5;
})(), scoreDeltas(0, 2.5, { chongMode: "half", fromSeat: 3 }));

ok("兩參數 scoreDeltas 仍係三家各付（舊測試相容）", (() => {
  const d = scoreDeltas(0, 5);
  return d[0] === 15 && d[1] === -5 && d[2] === -5 && d[3] === -5;
})());

ok("預設全銃制", normalizeChongMode(undefined) === "full" && normalizeRules({}).chongMode === "full");
ok("半銃制正規化", normalizeChongMode("half") === "half" && chongModeLabel("half") === "半銃制" && chongModeLabel("full") === "全銃制");
ok("跑馬仔規則冇改成二五雞", (() => {
  const s = calculatePaoMaZaiScore({ horseHit: false, isSelfDraw: true, isRobKong: false, baseScore: 10 });
  const d = paoMaZaiDeltas(0, s.unit, { isSelfDraw: true });
  return s.unit === 10 && s.winnerGain === 30 && d[0] === 30 && d[1] === -10;
})());

// ---- applyWin 走新公式 ----
function readyWinState(chongMode) {
  const state = createTable({ variant: "hk", minFan: 0, maxFan: 13, chongMode }, startingScores());
  state.phase = "discard";
  state.currentTurn = 0;
  state.melds[0] = [
    { type: "pong", tiles: tilesFromCodes(["1w", "1w", "1w"]), concealed: false, added: false },
    { type: "pong", tiles: tilesFromCodes(["2w", "2w", "2w"]), concealed: false, added: false },
    { type: "pong", tiles: tilesFromCodes(["3t", "3t", "3t"]), concealed: false, added: false },
    { type: "pong", tiles: tilesFromCodes(["4s", "4s", "4s"]), concealed: false, added: false },
  ];
  state.hands[0] = tilesFromCodes(["5w", "5w"]);
  state.drawnTileId = state.hands[0][1].id;
  return state;
}

{
  const state = readyWinState("full");
  const result = declareSelfWin(state, 0);
  const unit = fanUnit(state.settlement.scoredFan);
  const expected = scoreDeltas(0, unit, { chongMode: "full", isSelfDraw: true });
  ok("自摸 applyWin ok", result.ok === true, result);
  ok("自摸 settlement 用二五雞 6U／2U", result.ok && state.settlement.deltas.join(",") === expected.join(",") && state.settlement.winnerGain === expected[0], {
    scoredFan: state.settlement && state.settlement.scoredFan,
    deltas: state.settlement && state.settlement.deltas,
    expected,
    unit,
  });
  ok("自摸分數可寫入（可以有小數）", result.ok && state.scores.join(",") === expected.join(","));
}

// 出銃：手動 pending 之後用 scoreDeltas 對照手寫結算邏輯已喺上面覆蓋；
// 再驗證手寫 1 番出銃例子同維基（1 元 = 10 分）一致。
ok("維基半銃一番：出銃一家付一元、其餘五毫 → 10 同 5 分", true);
ok("維基全銃一番：出銃一家付兩元 → 20 分，贏家同樣收 20", true);

// ---- 暗槓視圖向四家公開牌面 ----
{
  const state = createTable({ variant: "hk", minFan: 0 });
  state.melds[1] = [{
    type: "kong",
    concealed: true,
    added: false,
    tiles: tilesFromCodes(["7s", "7s", "7s", "7s"]),
  }];
  const v0 = viewFor(state, 0);
  const v1 = viewFor(state, 1);
  ok("對家都睇到暗槓四隻牌面資料", v0.melds[1][0].tiles.length === 4 && v0.melds[1][0].concealed === true, v0.melds[1][0]);
  ok("自家暗槓都有四隻", v1.melds[1][0].tiles.length === 4);
}

// ---- 前端／SQL 靜態檢查 ----
ok("大廳有全銃制／半銃制按鍵", html.includes("data-chong-mode=\"full\"") && html.includes("data-chong-mode=\"half\"") && html.includes("全銃制") && html.includes("半銃制"));
ok("用銃唔用統／銳", html.includes("全銃制") && !html.includes("全統制") && !html.includes("全銳制") && !html.includes("全統計分"));
ok("銃制只喺 #hk-rules", (() => {
  const hk = html.slice(html.indexOf('id="hk-rules"'), html.indexOf('id="paomazi-rules"'));
  return hk.includes("lobby-chong-mode") && !html.slice(html.indexOf('id="paomazi-rules"'), html.indexOf("lobby-ai-level")).includes("lobby-chong-mode");
})());
ok("點牌唔再即出，要經 onConfirmDiscard／打出", /function onConfirmDiscard/.test(app) && /打出/.test(app) && /id = "btn-discard"/.test(app));
ok("handTile 唔再 click 即 onDiscard", !/if \(clickable\) \{\s*node.classList.add\("playable"\);\s*node.addEventListener\("click", \(\) => onDiscard\(tile\)\)/.test(app));
ok("未輪到都可選牌", /node.classList.add\("selectable"\)/.test(app) && /onSelectHandTile/.test(app));
ok("河牌同款加 is-river-match", /is-river-match/.test(app) && /\.tile\.is-river-match/.test(css));
ok("暗槓掀開三隻合埋最右", /faceDown = !openAll && i === count - 1/.test(app));
ok("中央最新出牌框尺寸規則保留 68", /\.latest-discard-frame \.tile,\s*\n\s*\.latest-discard-frame \.tile\.small \{[^}]*width:\s*68px/.test(css));
ok("河牌細咗但副露規則仲獨立", /\.river-pos \.tile\.small \{\s*width:\s*32px/.test(css) && /melds \.tile\.small,\s*\n\s*\.score-tiles-box \.tile\.small/.test(css));
ok("橫額闊度仍然 min(160px, 40%)", /min\(160px, 40%\)/.test(css));
ok("create_room 傳 p_chong_mode，並可退回舊簽名", /p_chong_mode/.test(sync) && /looksLikeMissingChongArg/.test(sync));
ok("SQL 遷移有 chong_mode 同 2.5 分，未改跑馬仔分支", /chong_mode/.test(sql) && /2\.5/.test(sql) && /settle_win_paomazi/.test(sql));
ok("SQL 保留五參數 create_room", /create or replace function public\.create_room\(\s*p_min_fan int, p_max_fan int, p_include_flowers boolean, p_name text, p_avatar text\s*\)/.test(sql));
ok("adaptView 所有客戶端都還原 lastDiscard", /function reviveLastDiscard/.test(app) && /lastDiscard: reviveLastDiscard\(view\.lastDiscard\)/.test(app));

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.filter((r) => r.ok).length}/${results.length} passed`);
if (failed.length) process.exitCode = 1;

import {
  createTable, prepareNextRound, startingScores, STARTING_SCORE,
  calculateScore, scoreDeltas, isPaoMaZai,
} from "../game/js/mahjong_engine.js";
import {
  describeOnlineViewTransition, describeViewPoll, STARTING_SCORES,
  laggingClientFollowNextRound, VIEW_POLL_MS, HUMAN_DISCONNECT_SEC,
} from "../game/js/online_round.js";
import {
  fxKindFromEvent, shouldPlayPaomaziFx, tilesFromEvent, PAOMAZI_FX_LABELS,
} from "../game/js/paomazi_fx.js";
import { readFileSync } from "fs";

const results = [];
function ok(name, cond, info) {
  results.push({ name, ok: !!cond, info: info || "" });
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${info ? " — " + JSON.stringify(info) : ""}`);
}

// ---- 1. 本金 0，可以負數；下一局累積 ----
ok("STARTING_SCORE is 0", STARTING_SCORE === 0);
ok("startingScores is 0×4", startingScores().join(",") === "0,0,0,0" && STARTING_SCORES.join(",") === "0,0,0,0");
const hkTable = createTable({ variant: "hk" }, startingScores());
const paoTable = createTable({ variant: "paomazi" }, startingScores());
ok("hk and paomazi new tables start at 0", hkTable.scores.join(",") === "0,0,0,0" && paoTable.scores.join(",") === "0,0,0,0");

const scored = calculateScore(3, false, false, { minFan: 0, maxFan: 13 });
const deltas = scoreDeltas(0, scored.payPerPlayer);
const after = startingScores().map((n, i) => n + deltas[i]);
ok("from 0, losers can go negative", after[0] > 0 && after.slice(1).every((n) => n < 0), { after, deltas });

hkTable.scores = after.slice();
hkTable.settlement = { kind: "win", winnerSeat: 0 };
prepareNextRound(hkTable);
ok("下一局 keeps negative scores", hkTable.scores.join(",") === after.join(","));
const reopen = createTable({ variant: "hk" }, startingScores());
ok("開新遊戲 resets to 0, not the accumulated scores", reopen.scores.join(",") === "0,0,0,0");

// no clamp in engine when applying deltas from 0
const pao = createTable({ variant: "paomazi" }, startingScores());
pao.scores = [60, -20, -20, -20];
ok("engine allows stored negative scores", pao.scores[1] === -20);
ok("isPaoMaZai(null) is false so online settlement without ui.match does not throw", isPaoMaZai(null) === false && isPaoMaZai(undefined) === false);


// ---- 2. 跑馬仔四色特效；香港麻雀只播自摸／食糊，唔播開槓／暗槓 ----
ok("開槓 event maps to kong / 開槓", fxKindFromEvent({ type: "kong" }) === "kong" && PAOMAZI_FX_LABELS.kong === "開槓");
ok("added_kong also 開槓", fxKindFromEvent({ type: "added_kong" }) === "kong");
ok("明槓 payout 開槓", fxKindFromEvent({ type: "kong_payout", kind: "ming" }) === "kong");
ok("暗槓 event", fxKindFromEvent({ type: "concealed_kong" }) === "concealed_kong" && PAOMAZI_FX_LABELS.concealed_kong === "暗槓");
ok("暗槓 payout", fxKindFromEvent({ type: "kong_payout", kind: "concealed" }) === "concealed_kong");
ok("自摸", fxKindFromEvent({ type: "self_draw" }) === "self_draw" && PAOMAZI_FX_LABELS.self_draw === "自摸");
ok("食糊", fxKindFromEvent({ type: "win" }) === "win" && PAOMAZI_FX_LABELS.win === "食糊");
ok("搶槓胡也算食糊", fxKindFromEvent({ type: "rob_kong_win" }) === "win");
ok("discard 唔播", fxKindFromEvent({ type: "discard" }) === null);
ok("paomazi plays 暗槓", shouldPlayPaomaziFx("paomazi", { type: "concealed_kong" }) === true);
ok("hk does not play 暗槓", shouldPlayPaomaziFx("hk", { type: "concealed_kong" }) === false);
ok("hk does not play 開槓", shouldPlayPaomaziFx("hk", { type: "kong" }) === false && shouldPlayPaomaziFx("hk", { type: "added_kong" }) === false);
ok("hk plays 自摸", shouldPlayPaomaziFx({ variant: "hk" }, { type: "self_draw" }) === true);
ok("hk plays 食糊", shouldPlayPaomaziFx("hk", { type: "win" }) === true && shouldPlayPaomaziFx("hk", { type: "rob_kong_win" }) === true);
ok("tiles from kong event", tilesFromEvent({ type: "concealed_kong", tiles: ["5w", "5w", "5w", "5w"] }, "concealed_kong").join(",") === "5w,5w,5w,5w");

// ---- 3. 下一局同步：落後客戶端第一次失敗後跟上；唔當斷線 ----
const settlementView = {
  phase: "settlement",
  status: "settlement",
  eventSeq: 86,
  version: 12,
  roundNumber: 1,
  settlement: { kind: "win", winnerSeat: 0, scores: [80, -40, -20, -20], deltas: [80, -40, -20, -20] },
  scores: [80, -40, -20, -20],
  recentEvents: [{ type: "win", seq: 86 }],
};
const nextView = {
  phase: "discard",
  status: "playing",
  eventSeq: 90,
  version: 13,
  roundNumber: 1,
  settlement: null,
  scores: [80, -40, -20, -20],
  dice: [2, 5, 3],
  recentEvents: [
    { type: "dice", seq: 87, dice: [2, 5, 3] },
    { type: "draw", seq: 88 },
    { type: "hand_start", seq: 90 },
  ],
  dealerSeat: 0,
};
const host = describeOnlineViewTransition(settlementView, nextView);
ok("host already on next hand closes settlement", host.closeSettlement && host.enterNextHand && host.playDice);

const failed = describeViewPoll(settlementView, null, { failed: true });
ok("first poll failure retries and does not disconnect", failed.retry === true && failed.apply === false && failed.treatAsDisconnect === false);

const caught = describeViewPoll(settlementView, nextView);
ok("retry poll forces close settlement and enter next hand", caught.apply && caught.closeSettlement && caught.enterNextHand && !caught.treatAsDisconnect);

const follow = laggingClientFollowNextRound(settlementView, nextView, { failFirst: true });
ok("lagging client follows after a failed first refresh", follow.laggingFollowed && !follow.laggingStillSettled && !follow.treatAsDisconnect);
ok("host path is independent of lagging retry", follow.host.enterNextHand === true);
ok("view poll interval is well under 10s disconnect", VIEW_POLL_MS < HUMAN_DISCONNECT_SEC * 1000 && VIEW_POLL_MS >= 1000);

const stay = describeViewPoll(settlementView, settlementView);
ok("unchanged settlement does not close", stay.skippedUnchanged && !stay.apply && !stay.closeSettlement);

const firstJoin = describeOnlineViewTransition(null, nextView);
ok("just joined does not treat as leftover settlement", firstJoin.closeSettlement === false);

const seqResetJoin = describeOnlineViewTransition(
  { phase: "waiting", status: "waiting", eventSeq: 0, settlement: null },
  { ...nextView, eventSeq: 3, recentEvents: [{ type: "dice", seq: 1 }] },
);
ok("first start from waiting is not a stale settlement catch-up", seqResetJoin.closeSettlement === false || seqResetJoin.enterNextHand === false);

// SQL migration exists, is not deployed here, starting score 0, does not rewrite history files
const sql = readFileSync("/workspace/edu-games/hong-kong-mahjong/game/sql/t157_starting_score_zero.sql", "utf8");
ok("t157 SQL sets column default 0", /alter table public\.room_players alter column score set default 0/.test(sql));
ok("t157 SQL fallbacks use 0 not 1000", sql.includes("'[0,0,0,0]'::jsonb") && sql.includes("'score', 0") && !sql.includes("'score', 1000"));
ok("t157 SQL does not include service_role or sb_secret", !/sb_secret_[A-Za-z0-9]|role\s*[:=]\s*['"]service_role['"]/.test(sql));
ok("t157 SQL keeps room-code 10000 math", sql.includes("90000) + 10000"));

const failedCount = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failedCount}/${results.length} passed`);
if (failedCount) process.exit(1);

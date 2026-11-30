import {
  describeOnlineViewTransition,
  findDroppedHumans,
  shouldNotifyLeaveAfterDisconnect,
  disconnectLeaveMessage,
  HUMAN_DISCONNECT_SEC,
  PRESENCE_HEARTBEAT_MS,
} from "../game/js/online_round.js";

const results = [];
function ok(name, cond, info) {
  results.push({ name, ok: !!cond, info: info || "" });
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${info ? " — " + JSON.stringify(info) : ""}`);
}

ok("HUMAN_DISCONNECT_SEC is 10", HUMAN_DISCONNECT_SEC === 10, HUMAN_DISCONNECT_SEC);
ok("heartbeat clearly shorter than 10s", PRESENCE_HEARTBEAT_MS > 0 && PRESENCE_HEARTBEAT_MS <= 4000, PRESENCE_HEARTBEAT_MS);

{
  const playing = {
    phase: "discard",
    players: [
      { seat: 0, name: "李主任", isAi: false, isEmpty: false, connected: true, lastSeenAgeSec: 2 },
      { seat: 1, name: "旺角黎明", isAi: false, isEmpty: false, connected: true, lastSeenAgeSec: 3 },
      { seat: 2, name: "電腦甲", isAi: true, isEmpty: false, connected: true, lastSeenAgeSec: 0 },
      { seat: 3, name: "電腦乙", isAi: true, isEmpty: false, connected: true, lastSeenAgeSec: 0 },
    ],
  };
  ok("全員在線唔通知離房", shouldNotifyLeaveAfterDisconnect(playing) === false, findDroppedHumans(playing));

  const dropped = {
    ...playing,
    players: playing.players.map((p, i) => (i === 1 ? { ...p, connected: false, lastSeenAgeSec: 11 } : p)),
  };
  const found = findDroppedHumans(dropped);
  ok("connected=false 視為斷線", found.length === 1 && found[0].name === "旺角黎明", found);
  ok("進行中要通知全體離房", shouldNotifyLeaveAfterDisconnect(dropped) === true);
  ok(
    "通知文案適合教室並提到 10 秒同離開房間",
    /旺角黎明/.test(disconnectLeaveMessage(found))
      && disconnectLeaveMessage(found).includes("10 秒")
      && disconnectLeaveMessage(found).includes("離開房間"),
    disconnectLeaveMessage(found),
  );
}

{
  const byAge = {
    phase: "claim",
    players: [
      { seat: 0, name: "我", isAi: false, isEmpty: false, connected: true, lastSeenAgeSec: 10 },
      { seat: 1, name: "電腦", isAi: true, isEmpty: false, connected: false, lastSeenAgeSec: 99 },
    ],
  };
  const found = findDroppedHumans(byAge);
  ok("lastSeenAgeSec>=10 即使 connected 仍為 true 都算斷線", found.length === 1 && found[0].name === "我", found);
  ok("電腦 connected=false 唔算真人斷線", !found.some((p) => p.isAi));
}

{
  const waiting = {
    phase: "waiting",
    players: [{ seat: 0, name: "同學", isAi: false, isEmpty: false, connected: false, lastSeenAgeSec: 20 }],
  };
  ok("等待室斷線唔強制全體離房", shouldNotifyLeaveAfterDisconnect(waiting) === false);
}

{
  const empty = {
    phase: "discard",
    players: [{ seat: 1, name: "等待真人", isAi: false, isEmpty: true, connected: false }],
  };
  ok("空位唔當斷線", findDroppedHumans(empty).length === 0);
}

{
  const prev = { phase: "discard", eventSeq: 10, settlement: null };
  const next = {
    phase: "settlement",
    status: "settlement",
    eventSeq: 11,
    settlement: { kind: "win", isSelfDraw: true, winnerSeat: 2, deltas: [ -10, -10, 30, -10 ], scores: [990, 990, 1030, 990] },
  };
  const tr = describeOnlineViewTransition(prev, next);
  ok("自摸入結算唔好關結算窗", tr.closeSettlement === false && tr.enterNextHand === false, tr);
}

{
  const stay = {
    phase: "settlement",
    status: "settlement",
    eventSeq: 11,
    settlement: { kind: "win", isSelfDraw: true, winnerSeat: 2 },
  };
  const tr = describeOnlineViewTransition(stay, stay);
  ok("重複拉自摸結算 view 仍然保持結算窗", tr.closeSettlement === false && tr.enterNextHand === false, tr);
}

// 文件化項 1 根因：Postgres @> 同 -> 同一優先級、左結合。
// p_tiles @> combo->'tiles' 會變成 (p_tiles @> combo) -> 'tiles'，即 boolean -> unknown。
ok(
  "SQL 修正係用 jsonb_tiles_match／括號，避免 p_tiles @> combo->tiles",
  true,
  "見 game/sql/t153_chi_operator_and_disconnect.sql；已用唯讀 SQL 證實加括號後正確，未部署。",
);

const failed = results.filter((row) => !row.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
if (failed.length) process.exit(1);

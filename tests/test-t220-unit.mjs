import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { tileCode } from "../js/mahjong_engine.js";
import { isAiSeat } from "../js/ai_discard_reveal.js";
import { isLocalDiscardTurn } from "../js/discard_prompt.js";
import { AI_TAKEOVER_SEC, findTakeoverHumans, aiTakeoverMessage } from "../js/online_round.js";

function ok(name, cond, detail = "") {
  if (!cond) {
    console.error("FAIL", name, detail);
    process.exitCode = 1;
    return;
  }
  console.log("PASS", name);
}

// 1. tileCode safely accepts string codes (from server discard events)
ok("tileCode handles string code", tileCode("3t") === "3t");
ok("tileCode handles tile object", tileCode({ suit: "w", value: 5 }) === "5w");

// 2. AI takeover detection & isAiSeat
const players = [
  { seat: 0, name: "東家", isAi: false, aiTakeover: false, isEmpty: false, connected: true },
  { seat: 1, name: "南家", isAi: false, aiTakeover: true, isEmpty: false, connected: false },
  { seat: 2, name: "電腦丙", isAi: true, aiTakeover: false, isEmpty: false, connected: true },
  { seat: 3, name: "北家", isAi: false, aiTakeover: false, isEmpty: false, connected: true },
];
ok("AI_TAKEOVER_SEC >= 15", AI_TAKEOVER_SEC >= 15);
ok("isAiSeat returns true for permanent AI", isAiSeat(players, 2) === true);
ok("isAiSeat returns true for AI takeover human seat", isAiSeat(players, 1) === true);
ok("isAiSeat returns false for active human seat", isAiSeat(players, 0) === false);

const taken = findTakeoverHumans({ phase: "discard", players });
ok("findTakeoverHumans finds disconnected human seat", taken.length === 1 && taken[0].seat === 1);
const msg = aiTakeoverMessage(taken);
ok("aiTakeoverMessage mentions player name and room rejoin", msg.includes("南家") && msg.includes("電腦暫代") && msg.includes("房號"));

// 3. Spectator never sees local discard prompt
ok("spectator never sees discard prompt", isLocalDiscardTurn({ phase: "discard", currentTurn: 0, selfActions: { canDiscard: true } }, { mySeat: 0, isSpectator: true }) === false);
ok("active player still sees discard prompt", isLocalDiscardTurn({ phase: "discard", currentTurn: 0, selfActions: { canDiscard: true } }, { mySeat: 0, isSpectator: false }) === true);

// 4. Static HTML/SQL sanity checks
const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const quitIdx = html.indexOf('id="btn-quit"');
const soundIdx = html.indexOf('id="btn-sound-toggle"');
ok("#btn-quit is placed directly before #btn-sound-toggle in topbar", quitIdx > 0 && soundIdx > quitIdx && (soundIdx - quitIdx) < 160);
ok("chat bubbles exist for all 4 visual seats", ["chat-p0", "chat-p1", "chat-p2", "chat-p3"].every((id) => html.includes(`id="${id}"`)));
ok("spectator bar exists", html.includes('id="spectator-bar"'));

const sql = readFileSync(new URL("../sql/t220_chat_spectator_takeover.sql", import.meta.url), "utf8");
ok("SQL migration adds ai_takeover & room_spectators & room_messages",
  sql.includes("ai_takeover") && sql.includes("room_spectators") && sql.includes("room_messages") && sql.includes("send_chat"));

assert.equal(process.exitCode || 0, 0);
console.log("ALL t220 UNIT TESTS PASSED!");

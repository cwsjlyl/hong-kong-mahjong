import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { isRoomTerminatedError } from "../js/online_round.js";
import { SoundManager } from "../js/sound.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");

// 1. isRoomTerminatedError unit tests
assert.equal(isRoomTerminatedError("找不到房間"), true);
assert.equal(isRoomTerminatedError("找不到呢個房號"), true);
assert.equal(isRoomTerminatedError("你唔喺呢間房"), true);
assert.equal(isRoomTerminatedError("牌局已終止"), true);
assert.equal(isRoomTerminatedError("房間已關閉"), true);
assert.equal(isRoomTerminatedError("Failed to fetch"), false);
assert.equal(isRoomTerminatedError("version_conflict"), false);
assert.equal(isRoomTerminatedError(""), false);
console.log("PASS: isRoomTerminatedError");

// 2. SoundManager background music lifecycle & scheduling tests with mock Web Audio
function createMockAudioContext() {
  const scheduledFreqs = [];
  const stateListeners = [];
  const makeParam = (initial = 0) => ({
    value: initial,
    setValueAtTime(v) { this.value = v; },
    linearRampToValueAtTime(v) { this.value = v; },
    exponentialRampToValueAtTime(v) { this.value = v; },
    cancelScheduledValues() {},
  });
  const ctx = {
    state: "running",
    currentTime: 0,
    sampleRate: 44100,
    destination: { kind: "dest" },
    addEventListener(type, fn) {
      if (type === "statechange") stateListeners.push(fn);
    },
    resume() {
      this.state = "running";
      stateListeners.forEach((fn) => fn());
      return Promise.resolve();
    },
    createGain() {
      return { gain: makeParam(1), connect() {}, disconnect() {} };
    },
    createBiquadFilter() {
      return { type: "lowpass", frequency: makeParam(1000), Q: makeParam(1), connect() {}, disconnect() {} };
    },
    createOscillator() {
      const freqParam = makeParam(440);
      return {
        type: "sine",
        frequency: freqParam,
        connect() {},
        disconnect() {},
        start() { scheduledFreqs.push(freqParam.value); },
        stop() {},
      };
    },
    createBuffer(ch, len) {
      return { getChannelData: () => new Float32Array(len) };
    },
    createBufferSource() {
      return { buffer: null, connect() {}, disconnect() {}, start() {}, stop() {} };
    },
    _scheduledFreqs: scheduledFreqs,
  };
  return ctx;
}

const mockCtx = createMockAudioContext();
globalThis.window = {
  AudioContext: function MockAudioContext() { return mockCtx; },
  addEventListener() {},
};

SoundManager.ctx = null;
SoundManager.stopBackground();
SoundManager.setEnabled(true);
assert.equal(SoundManager.enabled, true);
assert.equal(SoundManager.isBackgroundPlaying(), true);
assert.ok(SoundManager.bgStep > 0, "scheduler should advance bgStep immediately when running");
assert.ok(mockCtx._scheduledFreqs.length > 0, "should schedule melodic notes");
for (const f of mockCtx._scheduledFreqs) {
  assert.ok(Number.isFinite(f) && f > 50 && f < 4000, `invalid scheduled frequency: ${f}`);
}

// Advance through the entire 64-step loop to verify every note in all arrays is valid
for (let i = 0; i < 64; i += 1) {
  mockCtx.currentTime += 0.35;
  SoundManager._scheduleBgWindow();
}
assert.ok(mockCtx._scheduledFreqs.length > 100, "full loop should schedule >100 notes across melody/arp/bass");
for (const f of mockCtx._scheduledFreqs) {
  assert.ok(Number.isFinite(f) && f > 50 && f < 4000, `invalid loop frequency: ${f}`);
}

SoundManager.setEnabled(false);
assert.equal(SoundManager.enabled, false);
assert.equal(SoundManager.isBackgroundPlaying(), false);
assert.equal(SoundManager.bgTimer, 0);
console.log("PASS: SoundManager melodic BGM scheduling & clean teardown");

// 3. Static SQL / JS / HTML checks
const sql = fs.readFileSync(path.join(root, "sql/t221_terminate_empty_room.sql"), "utf8");
assert.match(sql, /select \* into room from public\.rooms where id = p_room for update/);
assert.match(sql, /remaining_humans\s*=\s*0/);
assert.match(sql, /delete from public\.rooms where id = p_room/);
assert.match(sql, /'terminated',\s*true/);
assert.match(sql, /'terminated',\s*false/);

const syncJs = fs.readFileSync(path.join(root, "js/supabase_sync.js"), "utf8");
assert.match(syncJs, /broadcastRoomClosed/);
assert.match(syncJs, /unsubscribeIfRoom/);
assert.match(syncJs, /event:\s*"room_closed"/);
assert.match(syncJs, /terminated:\s*!!\(/);

const appJs = fs.readFileSync(path.join(root, "js/app.js"), "utf8");
assert.match(appJs, /handleOnlineRoomTerminated/);
assert.match(appJs, /isRoomTerminatedError/);
assert.match(appJs, /broadcastRoomClosed/);

const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
assert.match(html, /id="global-toast"/);

console.log("PASS: t221 static SQL / JS / HTML assertions");

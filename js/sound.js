/**
 * 音效用 Web Audio 現場合成，語音用瀏覽器 Speech Synthesis。
 * 規格係零外部音檔：背景音樂同出牌聲都現場合成，唔會下載任何音檔。
 */

const PHRASE = {
  chi: "上",
  pong: "碰",
  kong: "槓",
  win: "食糊",
  self: "自摸",
};

const SEAT_PITCH = [1, 1.16, 0.84, 1.06];

// G 大調五聲音階（廣東小調／茶樓雀館輕音樂風格）
const N = {
  G2: 98.00,
  A2: 110.00,
  B2: 123.47,
  C3: 130.81,
  D3: 146.83,
  E3: 164.81,
  G3: 196.00,
  A3: 220.00,
  B3: 246.94,
  C4: 261.63,
  D4: 293.66,
  E4: 329.63,
  G4: 392.00,
  A4: 440.00,
  B4: 493.88,
  D5: 587.33,
  E5: 659.25,
  G5: 783.99,
};

// 8 小節（64 個八分音符），約 21 秒一個樂段無縫循環
const BG_STEP_SEC = 0.325;
const BG_LOOKAHEAD_MS = 100;
const BG_SCHEDULE_AHEAD_SEC = 0.28;
const BG_MASTER_GAIN = 0.22;

// 古箏／揚琴風格主旋律（0 代表休止或延音）
const BG_MELODY = [
  // Bar 1 (G)
  N.G4, 0, N.A4, N.B4, N.D5, 0, N.B4, N.A4,
  // Bar 2 (Em)
  N.G4, 0, N.E4, N.G4, N.A4, 0, 0, 0,
  // Bar 3 (C)
  N.E5, 0, N.D5, N.B4, N.A4, 0, N.G4, N.A4,
  // Bar 4 (D)
  N.B4, 0, N.A4, N.G4, N.A4, 0, 0, 0,
  // Bar 5 (G)
  N.D5, 0, N.E5, N.G5, N.E5, 0, N.D5, N.B4,
  // Bar 6 (Em)
  N.A4, 0, N.B4, N.D5, N.B4, 0, N.G4, 0,
  // Bar 7 (C -> D)
  N.E4, N.G4, N.A4, N.B4, N.D5, 0, N.B4, N.A4,
  // Bar 8 (G)
  N.G4, 0, N.E4, N.D4, N.G4, 0, 0, 0,
];

// 柔和分解和弦伴奏
const BG_ARP = [
  // Bar 1 (G)
  N.G3, N.B3, N.D4, N.B3, N.G3, N.D4, N.B3, N.D4,
  // Bar 2 (Em)
  N.E3, N.G3, N.B3, N.G3, N.E3, N.B3, N.G3, N.B3,
  // Bar 3 (C)
  N.C3, N.E3, N.G3, N.E3, N.C3, N.G3, N.E3, N.G3,
  // Bar 4 (D)
  N.D3, N.A3, N.D4, N.A3, N.D3, N.A3, N.B3, N.A3,
  // Bar 5 (G)
  N.G3, N.B3, N.D4, N.B3, N.G3, N.D4, N.B3, N.D4,
  // Bar 6 (Em)
  N.E3, N.G3, N.B3, N.G3, N.E3, N.B3, N.G3, N.B3,
  // Bar 7 (C -> D)
  N.C3, N.G3, N.E3, N.G3, N.D3, N.A3, N.D4, N.A3,
  // Bar 8 (G)
  N.G3, N.B3, N.D4, N.B3, N.G3, 0, N.D3, 0,
];

// 低音脈動（每小節第 1、5 步）
const BG_BASS = [
  N.G2, 0, 0, 0, N.D3, 0, 0, 0,
  N.E3, 0, 0, 0, N.B2, 0, 0, 0,
  N.C3, 0, 0, 0, N.G2, 0, 0, 0,
  N.D3, 0, 0, 0, N.A2, 0, 0, 0,
  N.G2, 0, 0, 0, N.D3, 0, 0, 0,
  N.E3, 0, 0, 0, N.B2, 0, 0, 0,
  N.C3, 0, 0, 0, N.D3, 0, 0, 0,
  N.G2, 0, 0, 0, N.G2, 0, 0, 0,
];

function voiceRank(voice) {
  const lang = String(voice.lang || "").toLowerCase();
  if (lang.includes("zh-hk") || lang.includes("yue")) return 0;
  if (lang.includes("zh-tw") || lang.includes("zh-hant")) return 1;
  if (lang.includes("zh-cn") || lang.includes("zh-hans") || lang.startsWith("zh")) return 2;
  return 9;
}

export const SoundManager = {
  enabled: true,
  ctx: null,
  noise: null,
  bgNodes: [],
  bgGain: null,
  bgFilter: null,
  bgTimer: 0,
  bgRunning: false,
  bgStep: 0,
  bgNextTime: 0,
  tileHitCount: 0,
  _unlockInstalled: false,

  setEnabled(on) {
    this.enabled = !!on;
    if (this.enabled) {
      this.ensure();
      this.startBackground();
    } else {
      this.stopBackground();
      try { window.speechSynthesis && window.speechSynthesis.cancel(); } catch (err) { /* ignore */ }
    }
  },

  ensure() {
    if (typeof window === "undefined") return null;
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    if (!this.ctx) {
      this.ctx = new Ctx();
      this.ctx.addEventListener?.("statechange", () => {
        if (this.ctx && this.ctx.state === "running" && this.enabled) {
          if (!this.bgRunning) {
            this.startBackground();
          } else {
            this.bgNextTime = this.ctx.currentTime + 0.05;
            this._scheduleBgWindow();
          }
        }
      });
    }
    if (this.ctx.state === "suspended" || this.ctx.state === "interrupted") {
      this.ctx.resume().then(() => {
        if (this.enabled && this.bgRunning && this.ctx && this.ctx.state === "running") {
          if (this.bgNextTime < this.ctx.currentTime) {
            this.bgNextTime = this.ctx.currentTime + 0.05;
          }
          this._scheduleBgWindow();
        }
      }).catch(() => {});
    }
    return this.ctx;
  },

  isBackgroundPlaying() {
    return this.enabled && this.bgRunning && !!this.bgGain;
  },

  stopBackground() {
    this.bgRunning = false;
    if (this.bgTimer) {
      clearInterval(this.bgTimer);
      this.bgTimer = 0;
    }
    this.bgNodes.forEach((node) => {
      try { node.stop(); } catch (err) { /* already stopped */ }
      try { node.disconnect(); } catch (err) { /* ignore */ }
    });
    this.bgNodes = [];
    if (this.bgGain && this.ctx) {
      const oldGain = this.bgGain;
      const oldFilter = this.bgFilter;
      this.bgGain = null;
      this.bgFilter = null;
      try {
        const now = this.ctx.currentTime;
        oldGain.gain.cancelScheduledValues(now);
        oldGain.gain.setValueAtTime(Math.max(0.0001, oldGain.gain.value), now);
        oldGain.gain.linearRampToValueAtTime(0.0001, now + 0.08);
        setTimeout(() => {
          try { oldGain.disconnect(); } catch (err) { /* ignore */ }
          try { oldFilter && oldFilter.disconnect(); } catch (err) { /* ignore */ }
        }, 120);
      } catch (err) {
        try { oldGain.disconnect(); } catch (e) { /* ignore */ }
        try { oldFilter && oldFilter.disconnect(); } catch (e) { /* ignore */ }
      }
    } else {
      if (this.bgGain) {
        try { this.bgGain.disconnect(); } catch (err) { /* ignore */ }
        this.bgGain = null;
      }
      if (this.bgFilter) {
        try { this.bgFilter.disconnect(); } catch (err) { /* ignore */ }
        this.bgFilter = null;
      }
    }
  },

  _schedulePluck(ctx, dest, time, freq, duration, peakGain, type = "triangle") {
    const osc = ctx.createOscillator();
    const harm = ctx.createOscillator();
    const gain = ctx.createGain();
    const harmGain = ctx.createGain();

    osc.type = type;
    osc.frequency.setValueAtTime(freq, time);
    harm.type = "sine";
    harm.frequency.setValueAtTime(freq * 2, time);

    harmGain.gain.setValueAtTime(0.18, time);
    harmGain.gain.exponentialRampToValueAtTime(0.001, time + Math.min(0.22, duration * 0.5));

    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.linearRampToValueAtTime(peakGain, time + 0.015);
    gain.gain.exponentialRampToValueAtTime(Math.max(0.0008, peakGain * 0.28), time + duration * 0.45);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + duration);

    osc.connect(gain);
    harm.connect(harmGain);
    harmGain.connect(gain);
    gain.connect(dest);

    const stopAt = time + duration + 0.03;
    osc.onended = () => {
      try { osc.disconnect(); harm.disconnect(); harmGain.disconnect(); gain.disconnect(); } catch (err) { /* ignore */ }
    };
    osc.start(time);
    harm.start(time);
    osc.stop(stopAt);
    harm.stop(stopAt);
  },

  _scheduleSoftTone(ctx, dest, time, freq, duration, peakGain, type = "sine") {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, time);

    gain.gain.setValueAtTime(0.0001, time);
    gain.gain.linearRampToValueAtTime(peakGain, time + 0.025);
    gain.gain.exponentialRampToValueAtTime(0.0001, time + duration);

    osc.connect(gain);
    gain.connect(dest);

    const stopAt = time + duration + 0.03;
    osc.onended = () => {
      try { osc.disconnect(); gain.disconnect(); } catch (err) { /* ignore */ }
    };
    osc.start(time);
    osc.stop(stopAt);
  },

  _scheduleBgStep(step, time) {
    const ctx = this.ctx;
    const dest = this.bgFilter || this.bgGain;
    if (!ctx || !dest || !this.bgRunning) return;

    const idx = step % BG_MELODY.length;
    const lead = BG_MELODY[idx];
    const arp = BG_ARP[idx];
    const bass = BG_BASS[idx];

    if (lead > 0) {
      // 若下一步為休止符，令音符自然延音更長
      const nextLead = BG_MELODY[(idx + 1) % BG_MELODY.length];
      const dur = nextLead === 0 ? BG_STEP_SEC * 2.3 : BG_STEP_SEC * 1.15;
      this._schedulePluck(ctx, dest, time, lead, dur, 0.36, "triangle");
    }
    if (arp > 0) {
      this._scheduleSoftTone(ctx, dest, time, arp, BG_STEP_SEC * 1.5, 0.14, "sine");
    }
    if (bass > 0) {
      this._scheduleSoftTone(ctx, dest, time, bass, BG_STEP_SEC * 3.4, 0.24, "sine");
    }
  },

  _scheduleBgWindow() {
    if (!this.enabled || !this.bgRunning || !this.ctx || !this.bgGain) return;
    if (this.ctx.state !== "running") return;
    const now = this.ctx.currentTime;
    // 若分頁曾經掛起太久，跳回目前時間以免一次過補播一大串音符
    if (this.bgNextTime < now - 0.5) {
      this.bgNextTime = now + 0.05;
    }
    const horizon = now + BG_SCHEDULE_AHEAD_SEC;
    while (this.bgNextTime < horizon) {
      this._scheduleBgStep(this.bgStep, this.bgNextTime);
      this.bgStep = (this.bgStep + 1) % BG_MELODY.length;
      this.bgNextTime += BG_STEP_SEC;
    }
  },

  /**
   * 雀館輕快五聲音階背景音樂：古箏／揚琴風格主旋律配柔和分解和弦與低音。
   * 完全用 Web Audio 現場合成並無縫循環，零外部音檔、唔會蓋過出牌同報牌聲。
   */
  startBackground() {
    if (!this.enabled) return;
    const ctx = this.ensure();
    if (!ctx) return;
    if (this.bgRunning && this.bgGain) {
      if (ctx.state === "running") this._scheduleBgWindow();
      return;
    }
    this.stopBackground();

    const filter = ctx.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.value = 2400;
    filter.Q.value = 0.7;

    const master = ctx.createGain();
    const now = ctx.currentTime;
    master.gain.setValueAtTime(0.0001, now);
    master.gain.linearRampToValueAtTime(BG_MASTER_GAIN, now + 0.25);

    filter.connect(master);
    master.connect(ctx.destination);

    this.bgFilter = filter;
    this.bgGain = master;
    this.bgRunning = true;
    this.bgStep = 0;
    this.bgNextTime = now + 0.06;

    this._scheduleBgWindow();
    this.bgTimer = setInterval(() => this._scheduleBgWindow(), BG_LOOKAHEAD_MS);
  },

  _duckBackground(durationSec = 0.75) {
    if (!this.bgGain || !this.ctx || !this.bgRunning) return;
    try {
      const now = this.ctx.currentTime;
      const g = this.bgGain.gain;
      g.cancelScheduledValues(now);
      g.setValueAtTime(Math.max(0.0001, g.value), now);
      g.linearRampToValueAtTime(BG_MASTER_GAIN * 0.35, now + 0.06);
      g.linearRampToValueAtTime(BG_MASTER_GAIN, now + durationSec);
    } catch (err) { /* ignore */ }
  },

  installAutoplayUnlock() {
    if (typeof window === "undefined" || this._unlockInstalled) return;
    this._unlockInstalled = true;
    const unlock = (evt) => {
      if (!this.enabled) return;
      const target = evt && evt.target;
      if (target && typeof target.closest === "function" && target.closest("#btn-sound-toggle")) {
        return;
      }
      const ctx = this.ensure();
      if (!ctx) return;
      if (!this.bgRunning) {
        this.startBackground();
      } else if (ctx.state === "running") {
        this._scheduleBgWindow();
      }
    };
    ["pointerdown", "touchstart", "keydown"].forEach((evt) => {
      window.addEventListener(evt, unlock, { passive: true, capture: true });
    });
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible" && this.enabled && this.bgRunning) {
          this.ensure();
        }
      });
    }
  },

  noiseBuffer(ctx) {
    if (this.noise) return this.noise;
    const length = Math.floor(ctx.sampleRate * 0.08);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i += 1) data[i] = Math.random() * 2 - 1;
    this.noise = buffer;
    return buffer;
  },

  /** 三粒骰喺碗入面嘅碰撞。回傳秒數，方便同骰仔動畫對齊。 */
  playDiceRoll() {
    if (!this.enabled) return 1.15;
    try {
      const ctx = this.ensure();
      if (!ctx) return 1.15;
      if (!this.isBackgroundPlaying()) this.startBackground();
      const now = ctx.currentTime + 0.02;
      const duration = 1.15;
      const bursts = 30;
      for (let i = 0; i < bursts; i += 1) {
        const progress = i / (bursts - 1);
        const time = now + duration * (progress ** 0.78);
        const dice = i % 3;
        this.clack(ctx, time, 220 + dice * 90 + Math.random() * 700, 0.018 + Math.random() * 0.02, 0.16);
      }
      return duration;
    } catch (err) {
      return 1.15;
    }
  },

  clack(ctx, time, freq, decay, gainValue) {
    const buffer = this.noiseBuffer(ctx);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    const filter = ctx.createBiquadFilter();
    filter.type = "bandpass";
    filter.frequency.setValueAtTime(Math.max(120, freq), time);
    filter.Q.value = 4;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(gainValue, time);
    gain.gain.exponentialRampToValueAtTime(0.001, time + decay);
    source.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    source.onended = () => {
      try { source.disconnect(); filter.disconnect(); gain.disconnect(); } catch (err) { /* ignore */ }
    };
    source.start(time);
    source.stop(time + decay + 0.02);

    const body = ctx.createOscillator();
    const bodyGain = ctx.createGain();
    body.type = "triangle";
    body.frequency.setValueAtTime(Math.max(80, freq * 0.45), time);
    body.frequency.exponentialRampToValueAtTime(70, time + decay);
    bodyGain.gain.setValueAtTime(gainValue * 0.45, time);
    bodyGain.gain.exponentialRampToValueAtTime(0.001, time + decay);
    body.connect(bodyGain);
    bodyGain.connect(ctx.destination);
    body.onended = () => {
      try { body.disconnect(); bodyGain.disconnect(); } catch (err) { /* ignore */ }
    };
    body.start(time);
    body.stop(time + decay + 0.02);
  },

  playTileHit() {
    if (!this.enabled) return;
    try {
      const ctx = this.ensure();
      if (!ctx) return;
      if (this.enabled && !this.isBackgroundPlaying()) this.startBackground();
      this.tileHitCount += 1;
      // 短促出牌聲，比報牌聲輕，以免蓋過嬌語。
      this.clack(ctx, ctx.currentTime, 540, 0.06, 0.18);
    } catch (err) {
      /* 瀏覽器未俾音訊都唔好中斷牌局 */
    }
  },

  playVictory() {
    if (!this.enabled) return;
    try {
      const ctx = this.ensure();
      if (!ctx) return;
      const now = ctx.currentTime;
      [523.25, 659.25, 783.99, 1046.5].forEach((freq, index) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(freq, now + index * 0.11);
        gain.gain.setValueAtTime(0.0001, now + index * 0.11);
        gain.gain.exponentialRampToValueAtTime(0.14, now + index * 0.11 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, now + index * 0.11 + 0.42);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.onended = () => {
          try { osc.disconnect(); gain.disconnect(); } catch (err) { /* ignore */ }
        };
        osc.start(now + index * 0.11);
        osc.stop(now + index * 0.11 + 0.45);
      });
    } catch (err) {
      /* ignore */
    }
  },

  /**
   * 上／碰／槓／食糊／自摸。優先粵語 zh-HK，其次繁體，再其次普通話。
   * 每個 AI 座位用唔同 pitch，聽落似幾個人。任何失敗都靜靜放棄。
   */
  speak(action, seat = 0) {
    if (!this.enabled) return;
    const text = PHRASE[action];
    if (!text || !("speechSynthesis" in window)) return;
    try {
      this._duckBackground(0.8);
      const synth = window.speechSynthesis;
      const utter = new SpeechSynthesisUtterance(text);
      const voices = synth.getVoices ? synth.getVoices() : [];
      const voice = voices.slice().sort((a, b) => voiceRank(a) - voiceRank(b)).find((item) => voiceRank(item) < 9);
      if (voice) {
        utter.voice = voice;
        utter.lang = voice.lang;
      } else {
        utter.lang = "zh-HK";
      }
      utter.rate = 1.05;
      utter.pitch = SEAT_PITCH[((seat % 4) + 4) % 4];
      utter.volume = 1;
      synth.cancel();
      synth.speak(utter);
    } catch (err) {
      /* 冇語音包都唔好拋錯 */
    }
  },
};

SoundManager.installAutoplayUnlock();

if (typeof window !== "undefined" && "speechSynthesis" in window) {
  window.speechSynthesis.addEventListener?.("voiceschanged", () => {
    window.speechSynthesis.getVoices();
  });
  window.speechSynthesis.getVoices();
}

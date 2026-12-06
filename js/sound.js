/**
 * 音效用 Web Audio 現場合成，語音用瀏覽器 Speech Synthesis。
 * 規格係零外部音檔：背景同出牌聲都現場合成，唔會下載任何音檔。
 */

const PHRASE = {
  chi: "上",
  pong: "碰",
  kong: "槓",
  win: "食糊",
  self: "自摸",
};

const SEAT_PITCH = [1, 1.16, 0.84, 1.06];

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
  tileHitCount: 0,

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
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    if (!this.ctx) this.ctx = new Ctx();
    if (this.ctx.state === "suspended") this.ctx.resume().catch(() => {});
    return this.ctx;
  },

  isBackgroundPlaying() {
    return this.enabled && !!this.bgGain && this.bgNodes.length > 0;
  },

  stopBackground() {
    this.bgNodes.forEach((node) => {
      try { node.stop(); } catch (err) { /* already stopped */ }
      try { node.disconnect(); } catch (err) { /* ignore */ }
    });
    this.bgNodes = [];
    if (this.bgGain) {
      try { this.bgGain.disconnect(); } catch (err) { /* ignore */ }
      this.bgGain = null;
    }
  },

  /**
   * 少許課堂背景：輕柔五聲音階循環，音量很低，唔好掩過報牌聲。
   * 完全用 Web Audio 合成，零外部音檔。
   */
  startBackground() {
    if (!this.enabled) return;
    const ctx = this.ensure();
    if (!ctx) return;
    this.stopBackground();
    const master = ctx.createGain();
    master.gain.value = 0.028;
    master.connect(ctx.destination);
    this.bgGain = master;
    const notes = [196.00, 220.00, 261.63, 293.66, 329.63];
    const now = ctx.currentTime + 0.05;
    notes.forEach((freq, index) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = index % 2 ? "sine" : "triangle";
      osc.frequency.value = freq;
      const beat = 5.5;
      const start = now + index * 0.9;
      gain.gain.setValueAtTime(0.0001, start);
      const pulses = 64;
      for (let i = 0; i < pulses; i += 1) {
        const t = start + i * beat;
        gain.gain.linearRampToValueAtTime(0.11, t + 1.2);
        gain.gain.linearRampToValueAtTime(0.015, t + beat - 0.2);
      }
      osc.connect(gain);
      gain.connect(master);
      osc.start(start);
      this.bgNodes.push(osc);
    });
    const pad = ctx.createOscillator();
    const padGain = ctx.createGain();
    pad.type = "sine";
    pad.frequency.value = 110;
    padGain.gain.value = 0.07;
    pad.connect(padGain);
    padGain.connect(master);
    pad.start(now);
    this.bgNodes.push(pad);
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
      this.clack(ctx, ctx.currentTime, 540, 0.06, 0.16);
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
        gain.gain.exponentialRampToValueAtTime(0.12, now + index * 0.11 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, now + index * 0.11 + 0.42);
        osc.connect(gain);
        gain.connect(ctx.destination);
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

if (typeof window !== "undefined" && "speechSynthesis" in window) {
  window.speechSynthesis.addEventListener?.("voiceschanged", () => {
    window.speechSynthesis.getVoices();
  });
  window.speechSynthesis.getVoices();
}

/**
 * 音效用 Web Audio 現場合成，語音用瀏覽器 Speech Synthesis。
 * 冇任何外部音檔，GitHub Pages 唔會因為檔案失效而冇聲。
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

  setEnabled(on) {
    this.enabled = !!on;
    if (this.enabled) this.ensure();
  },

  ensure() {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    if (!this.ctx) this.ctx = new Ctx();
    if (this.ctx.state === "suspended") this.ctx.resume().catch(() => {});
    return this.ctx;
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
    body.start(time);
    body.stop(time + decay + 0.02);
  },

  playTileHit() {
    if (!this.enabled) return;
    try {
      const ctx = this.ensure();
      if (!ctx) return;
      this.clack(ctx, ctx.currentTime, 520, 0.07, 0.28);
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

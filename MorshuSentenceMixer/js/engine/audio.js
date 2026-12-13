// Rendering + playback for the sentence mixer.
// Equivalent of MorshuTalk's pydub/sounddevice code, built on the Web Audio API.

import { G2p } from './g2p.js';
import { MorshuMixer } from './morshu.js';
import { stripVarMarks } from './words.js';

export const MORSHU_FPS = 10; // the sprite video is 10 fps (1 frame per 100 ms)
export const FRAME_COUNT = 154;

/** Minimal PCM WAV parser (morshu.wav is 16-bit mono 18900 Hz). */
export function parseWav(buf) {
  const v = new DataView(buf);
  let pos = 12;
  let fmt = null;
  while (pos + 8 <= v.byteLength) {
    const id = String.fromCharCode(v.getUint8(pos), v.getUint8(pos + 1), v.getUint8(pos + 2), v.getUint8(pos + 3));
    const size = v.getUint32(pos + 4, true);
    if (id === 'fmt ') {
      fmt = {
        channels: v.getUint16(pos + 10, true),
        rate: v.getUint32(pos + 12, true),
        bits: v.getUint16(pos + 22, true),
      };
    } else if (id === 'data' && fmt) {
      const frames = Math.floor(size / (fmt.bits / 8) / fmt.channels);
      const out = new Float32Array(frames);
      for (let i = 0; i < frames; i++) {
        // first channel only
        out[i] = v.getInt16(pos + 8 + i * fmt.channels * 2, true) / 32768;
      }
      return { rate: fmt.rate, samples: out };
    }
    pos += 8 + size + (size & 1);
  }
  throw new Error('Unsupported WAV file');
}

/**
 * Pitch-preserving time stretch (WSOLA). speed > 1 = faster.
 */
export function timeStretch(x, speed, rate) {
  if (Math.abs(speed - 1) < 1e-6 || x.length === 0) return x;
  const L = Math.max(64, Math.round(rate * 0.03) & ~1); // ~30 ms frames
  const Hs = L / 2; // synthesis hop (50% overlap)
  const Ha = Hs * speed; // analysis hop
  const tol = Math.round(rate * 0.008); // search +-8 ms
  const win = new Float32Array(L);
  for (let n = 0; n < L; n++) win[n] = 0.5 - 0.5 * Math.cos((2 * Math.PI * n) / L);

  // pad input so frames near the ends are complete
  const pad = L + tol;
  const xp = new Float32Array(x.length + 2 * pad);
  xp.set(x, pad);
  const outLen = Math.ceil(x.length / speed);
  const y = new Float32Array(outLen + L);

  let prevSel = pad;
  const frames = Math.ceil(outLen / Hs) + 1;
  for (let k = 0; k < frames; k++) {
    // frame k is written at output offset (k-1)*Hs, so read it from input (k-1)*Ha
    const ideal = Math.round(pad + (k - 1) * Ha);
    let sel = ideal;
    if (k > 0) {
      const nat = prevSel + Hs; // natural continuation of the previous frame
      const lo = Math.max(0, ideal - tol);
      const hi = Math.min(xp.length - L, ideal + tol);
      let best = -Infinity;
      // coarse search (stride 4 on samples, step 2 on lags) then refine
      for (let c = lo; c <= hi; c += 2) {
        let s = 0;
        for (let n = 0; n < L; n += 4) s += xp[c + n] * xp[nat + n];
        if (s > best) { best = s; sel = c; }
      }
      const c0 = sel;
      best = -Infinity;
      for (let c = Math.max(lo, c0 - 2); c <= Math.min(hi, c0 + 2); c++) {
        let s = 0;
        for (let n = 0; n < L; n++) s += xp[c + n] * xp[nat + n];
        if (s > best) { best = s; sel = c; }
      }
    }
    if (sel + L > xp.length) break;
    const o = k * Hs - Hs; // first frame centred at 0
    for (let n = 0; n < L; n++) {
      const oi = o + n;
      if (oi >= 0 && oi < y.length) y[oi] += xp[sel + n] * win[n];
    }
    prevSel = sel;
  }
  return y.subarray(0, outLen);
}

/** Speed change by resampling (pitch goes up/down with speed). */
export function resample(x, speed) {
  if (Math.abs(speed - 1) < 1e-6) return x;
  const outLen = Math.max(1, Math.floor(x.length / speed));
  const y = new Float32Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const p = i * speed;
    const i0 = Math.floor(p);
    const f = p - i0;
    y[i] = (x[i0] || 0) * (1 - f) + (x[i0 + 1] || 0) * f;
  }
  return y;
}

export class MorshuVoice {
  constructor() {
    this.g2p = new G2p();
    this.mixer = new MorshuMixer();
    this.wav = null;
    this.ctx = null;
    this.gain = null;
    this.current = null;
    this.volume = 1;
  }

  async load(assetsBase) {
    const [wavBuf] = await Promise.all([
      fetch(new URL('morshu.wav', assetsBase)).then((r) => {
        if (!r.ok) throw new Error(`Could not load morshu.wav (${r.status})`);
        return r.arrayBuffer();
      }),
      this.g2p.load(assetsBase),
    ]);
    this.wav = parseWav(wavBuf);
  }

  ensureContext() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AC();
      this.gain = this.ctx.createGain();
      this.gain.gain.value = this.volume;
      this.gain.connect(this.ctx.destination);
    }
    return this.ctx;
  }

  /** Resume audio (must be called from a user gesture in normal browsers; OBS allows autoplay). */
  async unlock() {
    const ctx = this.ensureContext();
    if (this.held) return false; // paused on purpose
    if (ctx.state !== 'running') {
      try { await ctx.resume(); } catch { /* ignore */ }
    }
    return ctx.state === 'running';
  }

  /** Freeze playback where it is (the audio clock stops too, so the sprite freezes with it). */
  pause() {
    this.held = true;
    this.ctx?.suspend();
  }

  resume() {
    this.held = false;
    this.ctx?.resume();
  }

  get audioBlocked() {
    return !this.ctx || this.ctx.state !== 'running';
  }

  setVolume(v) {
    this.volume = v;
    if (this.gain) this.gain.gain.value = v;
  }

  /**
   * Text -> rendered audio + sprite timing.
   * opts: { speed, preservePitch, spaceLength, stopLength, varDelay }
   * varDelay: ms to wait before each {variable} (see VAR_MARK), the same at any speed.
   */
  render(text, opts = {}) {
    const { speed = 1, preservePitch = true, spaceLength = 20, stopLength = 100, varDelay = 0 } = opts;
    const sp = Math.min(2, Math.max(0.01, Number(speed) || 1));
    const rate = this.wav.rate;
    const src = this.wav.samples;
    this.mixer.spaceLength = spaceLength;
    this.mixer.stopLength = stopLength;
    this.mixer.varDelay = varDelay * sp; // the whole line is stretched by 1/sp below

    if (!(varDelay > 0)) text = stripVarMarks(text);
    const tokens = this.g2p.run(String(text).replace(/\n/g, ',,,'));
    const segs = this.mixer.mix(tokens);

    // like pydub: slice positions are floor(ms * rate / 1000)
    const toSample = (ms) => Math.floor((ms * rate) / 1000);
    let total = 0;
    for (const s of segs) {
      s.len = s.silence !== undefined
        ? Math.round((s.silence * rate) / 1000)
        : Math.max(0, Math.min(src.length, toSample(s.end)) - Math.min(src.length, toSample(s.start)));
      total += s.len;
    }
    const out = new Float32Array(total);
    const timings = []; // { out: sample offset, morshu: ms in morshu.wav or -1, rest: mouth closed }
    let pos = 0;
    for (const s of segs) {
      timings.push({ out: pos, morshu: s.silence !== undefined ? -1 : s.start, rest: s.rest });
      if (s.silence === undefined) out.set(src.subarray(toSample(s.start), toSample(s.start) + s.len), pos);
      pos += s.len;
    }

    const samples = preservePitch ? timeStretch(out, sp, rate) : resample(out, sp);
    return {
      text: stripVarMarks(text),
      tokens,
      samples,
      rate,
      speed: sp,
      timings,
      sourceLength: out.length,
      duration: samples.length / rate,
    };
  }

  /** Sprite frame for a time (seconds) into the rendered (stretched) audio. -1 = keep previous */
  frameAt(rendered, t) {
    if (!rendered.timings.length) return 0;
    const srcSample = t * rendered.speed * rendered.rate;
    const tm = rendered.timings;
    // last segment starting at or before srcSample
    let lo = 0;
    let hi = tm.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (tm[mid].out <= srcSample) lo = mid; else hi = mid - 1;
    }
    const seg = tm[lo];
    if (seg.rest) return 0;
    if (seg.morshu === -1) return -1;
    const ms = seg.morshu + ((srcSample - seg.out) / rendered.rate) * 1000;
    return Math.min(FRAME_COUNT - 1, Math.max(0, Math.floor(ms / (1000 / MORSHU_FPS))));
  }

  /**
   * Play rendered audio. Returns a promise that resolves when playback ends or is stopped.
   * `onStart(startTime)` gets the AudioContext time playback begins.
   */
  play(rendered) {
    const ctx = this.ensureContext();
    this.stop();
    const buffer = ctx.createBuffer(1, Math.max(1, rendered.samples.length), rendered.rate);
    buffer.copyToChannel(rendered.samples instanceof Float32Array ? rendered.samples : new Float32Array(rendered.samples), 0);
    const node = ctx.createBufferSource();
    node.buffer = buffer;
    node.connect(this.gain);
    const startAt = ctx.currentTime + 0.03;
    const playback = { rendered, node, startAt, stopped: false };
    playback.done = new Promise((resolve) => {
      node.onended = () => {
        if (this.current === playback) this.current = null;
        resolve();
      };
    });
    node.start(startAt);
    this.current = playback;
    return playback;
  }

  /** Seconds elapsed in the current playback (or null). */
  elapsed() {
    if (!this.current || !this.ctx) return null;
    return Math.max(0, this.ctx.currentTime - this.current.startAt);
  }

  stop() {
    if (this.current) {
      const c = this.current;
      c.stopped = true;
      try { c.node.stop(); } catch { /* already stopped */ }
      this.current = null;
    }
  }
}

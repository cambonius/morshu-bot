// Speech queue: renders text with the sentence mixer, plays it, animates Morshu.

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class Speaker {
  constructor(voice, stage, { onStatus = () => {}, onAudioBlocked = () => {} } = {}) {
    this.voice = voice;
    this.stage = stage;
    this.cfg = null;
    this.queue = [];
    this.busy = false;
    this.onStatus = onStatus;
    this.onAudioBlocked = onAudioBlocked;
    this.raf = 0;
    this.playing = null;
  }

  setConfig(cfg) {
    this.cfg = cfg;
    this.voice.setVolume(cfg.voice.volume / 100);
  }

  /** item: { text, kind: 'chat' | 'alert' | 'custom' | 'test', caption? } */
  enqueue(item) {
    if (!item.text || !item.text.trim()) return false;
    const q = this.cfg.queue;
    if (item.kind === 'chat' && this.queue.length >= q.max) return false;
    if (this.queue.length >= q.max + 10) this.queue.shift(); // hard cap
    if (q.alertsFirst && item.kind !== 'chat') {
      const firstChat = this.queue.findIndex((i) => i.kind === 'chat');
      if (firstChat === -1) this.queue.push(item);
      else this.queue.splice(firstChat, 0, item);
    } else {
      this.queue.push(item);
    }
    this.onStatus({ queued: this.queue.length });
    this.run();
    return true;
  }

  /** Interrupt everything and say this now (used by the Test button). */
  sayNow(item) {
    this.queue = [];
    this.skip();
    this.queue.push(item);
    this.run();
  }

  skip() {
    if (this.currentItem) this.currentItem.cancelled = true; // in case its audio has not started yet
    this.voice.stop();
  }

  clear() {
    this.queue = [];
    this.skip();
  }

  async run() {
    if (this.busy) return;
    this.busy = true;
    try {
      while (this.queue.length) {
        const item = this.queue.shift();
        this.onStatus({ queued: this.queue.length, speaking: item.text });
        this.currentItem = item;
        await this.speak(item);
        this.currentItem = null;
        this.onStatus({ queued: this.queue.length, speaking: null });
        if (this.queue.length) await sleep(this.cfg.voice.gapMs);
      }
    } finally {
      this.busy = false;
    }
  }

  async speak(item) {
    const v = this.cfg.voice;
    let rendered;
    try {
      rendered = this.voice.render(item.text, {
        speed: v.speed,
        preservePitch: v.preservePitch,
        spaceLength: v.spaceLength,
        stopLength: v.stopLength,
      });
    } catch (err) {
      console.error('[morshu] render failed', err);
      return;
    }
    if (!rendered.samples.length) return;

    if (!(await this.voice.unlock())) {
      // Normal browsers block audio until the page is clicked. (OBS doesn't.)
      this.onAudioBlocked(true);
      while (!(await this.voice.unlock())) await sleep(250);
      this.onAudioBlocked(false);
    }

    if (item.cancelled) return;
    this.stage.setActive(true);
    this.stage.showCaption(item.caption ?? item.text);
    // let the "enter" transition get going before he starts talking
    await sleep(Math.min(250, this.cfg.morshu.transition.duration * 0.5));
    if (item.cancelled) {
      this.stage.hideCaption();
      this.stage.setActive(false);
      return;
    }

    const playback = this.voice.play(rendered);
    this.playing = playback;
    const animate = () => {
      const t = this.voice.elapsed();
      if (t !== null && this.voice.current === playback) {
        this.stage.drawFrame(this.voice.frameAt(rendered, t));
        this.raf = requestAnimationFrame(animate);
      }
    };
    this.raf = requestAnimationFrame(animate);
    // safety net in case `ended` never fires (e.g. audio device lost)
    await Promise.race([playback.done, sleep(rendered.duration * 1000 + 3000)]);
    cancelAnimationFrame(this.raf);
    if (this.voice.current === playback) this.voice.stop();
    this.playing = null;

    this.stage.hideCaption();
    this.stage.setActive(false);
  }
}

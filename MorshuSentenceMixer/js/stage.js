// Renders the stage: background layer, Morshu (sprite frames on a canvas), caption.
// Morshu's brightness/scale/position/opacity effects only touch his own layer,
// so the background is never affected.

import { FRAME_COUNT } from './engine/audio.js';

const SPRITE_W = 384;
const SPRITE_H = 240;

export class Stage {
  constructor(container, assetsBase) {
    this.assetsBase = assetsBase;
    this.frames = [];
    this.frame = 0;
    this.state = 'idle';
    this.cfg = null;

    this.viewport = document.createElement('div');
    this.viewport.className = 'mx-viewport';
    this.viewport.innerHTML = `
      <div class="mx-stage">
        <div class="mx-bg"></div>
        <div class="mx-morshu">
          <div class="mx-hop"><canvas class="mx-sprite" width="${SPRITE_W}" height="${SPRITE_H}"></canvas></div>
        </div>
        <div class="mx-caption" hidden><span></span></div>
      </div>`;
    container.appendChild(this.viewport);
    this.stageEl = this.viewport.querySelector('.mx-stage');
    this.bgEl = this.viewport.querySelector('.mx-bg');
    this.morshuEl = this.viewport.querySelector('.mx-morshu');
    this.morshuEl.style.visibility = 'hidden'; // until applyConfig, so he can't flash up before a fade-in
    this.hopEl = this.viewport.querySelector('.mx-hop');
    this.canvas = this.viewport.querySelector('canvas');
    this.ctx2d = this.canvas.getContext('2d');
    this.captionEl = this.viewport.querySelector('.mx-caption');

    this.resizeObserver = new ResizeObserver(() => this.fit());
    this.resizeObserver.observe(this.viewport);
  }

  async load() {
    const loads = [];
    for (let i = 0; i < FRAME_COUNT; i++) {
      const img = new Image();
      img.decoding = 'async';
      img.src = new URL(`frames/${i}.png`, this.assetsBase).href;
      this.frames.push(img);
      loads.push(img.decode().catch(() => new Promise((res) => { img.onload = res; img.onerror = res; })));
    }
    await loads[0];
    this.drawFrame(0, true);
    await Promise.all(loads);
  }

  drawFrame(i, force = false) {
    if (i === -1 || (!force && i === this.frame)) return;
    const img = this.frames[i];
    if (!img || !img.complete) return;
    this.frame = i;
    this.ctx2d.clearRect(0, 0, SPRITE_W, SPRITE_H);
    this.ctx2d.drawImage(img, 0, 0);
  }

  /** Scale the fixed-size stage to fit its container (1:1 in OBS when sizes match). */
  fit() {
    if (!this.cfg) return;
    const { width, height } = this.cfg.stage;
    const r = this.viewport.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const s = Math.min(r.width / width, r.height / height);
    this.stageEl.style.transform = `translate(-50%, -50%) scale(${s})`;
  }

  applyConfig(cfg) {
    this.cfg = cfg;
    const { stage, background: bg, morshu: m, caption } = cfg;
    this.stageEl.style.width = `${stage.width}px`;
    this.stageEl.style.height = `${stage.height}px`;

    // Background
    this.bgEl.style.background = '';
    this.bgEl.style.backgroundImage = '';
    if (bg.mode === 'color') {
      this.bgEl.style.background = bg.color;
    } else if (bg.mode === 'image' && bg.image) {
      const fit = { cover: 'cover', contain: 'contain', stretch: '100% 100%', center: 'auto' }[bg.fit] || 'cover';
      this.bgEl.style.backgroundImage = `url("${bg.image.replace(/"/g, '%22')}")`;
      this.bgEl.style.backgroundSize = fit;
      this.bgEl.style.backgroundPosition = 'center';
      this.bgEl.style.backgroundRepeat = 'no-repeat';
    }

    // Morshu placement
    const h = (stage.height * m.size) / 100;
    this.canvas.style.height = `${h}px`;
    this.canvas.style.width = `${(h * SPRITE_W) / SPRITE_H}px`;
    this.canvas.style.transform = m.flip ? 'scaleX(-1)' : '';
    this.morshuEl.style.left = `${m.x}%`;
    this.morshuEl.style.top = `${m.y}%`;
    const t = m.transition;
    this.transitionCss = ['transform', 'filter', 'opacity']
      .map((p) => `${p} ${Math.max(0, t.duration)}ms ${t.easing}`).join(', ');
    this.morshuEl.style.transition = this.transitionCss;
    this.hopEl.style.setProperty('--hop-height', `${-Math.abs(t.jumpHeight)}px`);
    this.hopEl.style.setProperty('--hop-duration', `${Math.max(50, t.jumpDuration)}ms`);

    // Caption
    this.captionEl.dataset.position = caption.position;
    const span = this.captionEl.firstElementChild;
    span.style.fontSize = `${caption.fontSize}px`;
    span.style.color = caption.color;
    span.style.background = hexToRgba(caption.box, caption.boxOpacity / 100);
    if (!caption.enabled) this.captionEl.hidden = true;

    this.applyState(this.state, false);
    this.morshuEl.style.visibility = '';
    this.fit();
  }

  applyState(state, animate = true) {
    const prev = this.state;
    this.state = state;
    if (!this.cfg) return;
    const s = this.cfg.morshu[state];
    if (!animate) this.morshuEl.style.transition = 'none';
    this.morshuEl.style.transform = `translate(-50%, -50%) translate(${s.x}px, ${s.y}px) scale(${s.scale / 100})`;
    this.morshuEl.style.filter = `brightness(${s.brightness / 100})`;
    this.morshuEl.style.opacity = String(s.opacity / 100);
    if (!animate) {
      void this.morshuEl.offsetWidth; // commit the jump before re-enabling transitions
      this.morshuEl.style.transition = this.transitionCss;
    }

    if (animate && state === 'active' && prev !== 'active' && this.cfg.morshu.transition.jump) {
      this.hopEl.classList.remove('hopping');
      void this.hopEl.offsetWidth; // restart the animation
      this.hopEl.classList.add('hopping');
    }
  }

  setActive(active) {
    this.applyState(active ? 'active' : 'idle');
    if (!active) this.drawFrame(0);
  }

  showCaption(text) {
    if (!this.cfg?.caption.enabled || !text) {
      this.captionEl.hidden = true;
      return;
    }
    this.captionEl.firstElementChild.textContent = text;
    this.captionEl.hidden = false;
  }

  hideCaption() {
    this.captionEl.hidden = true;
  }
}

function hexToRgba(hex, a) {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || '');
  if (!m) return `rgba(0,0,0,${a})`;
  return `rgba(${parseInt(m[1], 16)},${parseInt(m[2], 16)},${parseInt(m[3], 16)},${a})`;
}

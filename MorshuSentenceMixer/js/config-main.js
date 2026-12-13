// Setup page: edits settings, runs the live preview, generates the OBS link.

import {
  defaultConfig, normalizeConfig, encodeConfig, decodeConfig, readHashParam,
  applyJumpPreset, applyFadePreset, clampSpeed, SIGNATURE_LINES, EMPTY_MESSAGE_LINE,
} from './config.js';
import { MorshuOverlay } from './overlay-core.js';
import { formatTemplate, TEMPLATE_VARS, METRICS } from './events.js';
import { twitchAuthUrl, validateTwitchToken } from './connectors/twitch-eventsub.js';
import { formatMoney } from './connectors/util.js';
import { G2p } from './engine/g2p.js';

const STORE_KEY = 'morshu-mixer-config';
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

// ---------------------------------------------------------------------------
// Settings state
// ---------------------------------------------------------------------------
let cfg = loadStored();

function loadStored() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (raw) return normalizeConfig(JSON.parse(raw));
  } catch { /* fall through */ }
  return defaultConfig();
}

let saveTimer = 0;
function save(now = false) {
  clearTimeout(saveTimer);
  const write = () => {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(cfg)); } catch (e) {
      toast('Could not save settings in this browser (image too big?)');
    }
  };
  if (now) write(); else saveTimer = setTimeout(write, 300);
}

const getPath = (obj, path) => path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
function setPath(obj, path, value) {
  const keys = path.split('.');
  const last = keys.pop();
  const target = keys.reduce((o, k) => o[k], obj);
  target[last] = value;
}

// Called after any settings change
let applyTimer = 0;
function changed({ immediate = false } = {}) {
  save();
  updateShowIf();
  updateDerived();
  clearTimeout(applyTimer);
  const apply = () => {
    if (overlay) {
      overlay.setConfig(cfg);
      if (livePreview) overlay.startConnections();
    }
    sizePreview();
  };
  if (immediate) apply(); else applyTimer = setTimeout(apply, livePreview ? 600 : 60);
  $('#link-out').dataset.stale = '1';
  if (!$('#link-out').hidden) $('#link-info').textContent = 'Settings changed. Generate the link again.';
}

// ---------------------------------------------------------------------------
// Two-way binding: <input data-bind="voice.volume">
// ---------------------------------------------------------------------------
function readInput(el) {
  if (el.type === 'checkbox') return el.checked;
  if (el.type === 'number' || el.type === 'range') {
    const n = parseFloat(el.value);
    return Number.isFinite(n) ? n : 0;
  }
  return el.value;
}

function writeInput(el, value) {
  if (el.type === 'checkbox') el.checked = !!value;
  else if (el.type === 'radio') el.checked = el.value === String(value);
  else el.value = value ?? '';
  updateOutput(el);
}

function updateOutput(el) {
  if (el.type !== 'range') return;
  const out = el.parentElement.querySelector('output');
  if (out) out.textContent = `${el.value}${el.dataset.suffix || ''}`;
}

function bindAll(root = document) {
  for (const el of $$('[data-bind]', root)) {
    if (el.dataset.bound) { writeInput(el, getPath(cfg, el.dataset.bind)); continue; }
    el.dataset.bound = '1';
    writeInput(el, getPath(cfg, el.dataset.bind));
    const evt = el.type === 'checkbox' || el.type === 'radio' || el.tagName === 'SELECT' ? 'change' : 'input';
    el.addEventListener(evt, () => {
      if (el.type === 'radio' && !el.checked) return;
      const value = readInput(el);
      setPath(cfg, el.dataset.bind, value);
      updateOutput(el);
      if (el.hasAttribute('data-state') && cfg.morshu.transition.preset !== 'custom') {
        cfg.morshu.transition.preset = 'custom';
        writeInput($('#transition-preset'), 'custom');
      }
      changed();
    });
    // When dragging a state slider, show that state in the preview
    const m = /^morshu\.(idle|active)\./.exec(el.dataset.bind);
    if (m) el.addEventListener('pointerdown', () => peekState(m[1]));
    // If he is invisible while idle, show him while he is being placed
    if (/^morshu\.(x|y|size|flip)$/.test(el.dataset.bind)) {
      for (const type of ['pointerdown', 'input']) {
        el.addEventListener(type, () => cfg.morshu.idle.opacity === 0 && peekState('active'));
      }
    }
  }
}

function refreshAll() {
  bindAll();
  renderCustom();
  renderMilestones();
  syncSpeed();
  updateShowIf();
  updateDerived();
}

function updateShowIf() {
  for (const el of $$('[data-show-if]')) {
    const [path, want] = el.dataset.showIf.split('=');
    el.hidden = String(getPath(cfg, path)) !== want;
  }
}

function updateDerived() {
  // YouTube quota estimate
  const s = cfg.youtube.pollSeconds;
  const perHour = Math.round((3600 / s) * 5);
  const hours = (10000 / perHour).toFixed(1);
  $('#yt-quota').textContent = `≈ ${perHour.toLocaleString()} quota units per hour. The free 10,000 units/day lasts about ${hours} hours of live chat. Raise the interval for longer streams.`;
  $('#obs-size').textContent = `${cfg.stage.width} × ${cfg.stage.height}`;
}

// ---------------------------------------------------------------------------
// Tabs
// ---------------------------------------------------------------------------
function showTab(name) {
  for (const b of $$('.tabs button')) b.setAttribute('aria-selected', String(b.dataset.tab === name));
  for (const p of $$('.panel')) p.hidden = p.dataset.panel !== name;
  try { localStorage.setItem('morshu-mixer-tab', name); } catch { /* ignore */ }
}
$$('.tabs button').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));

// ---------------------------------------------------------------------------
// Template variable hints
// ---------------------------------------------------------------------------
for (const el of $$('.vars[data-vars]')) {
  const vars = TEMPLATE_VARS[el.dataset.vars] || [];
  el.innerHTML = `Variables: ${vars.map((v) => `<code>{${v}}</code>`).join(' ')}`;
}

// ---------------------------------------------------------------------------
// Speed: slider 0-2 step 0.1, box 0.01-2 step 0.01
// ---------------------------------------------------------------------------
const speedSlider = $('#speed-slider');
const speedInput = $('#speed-input');
function syncSpeed() {
  speedSlider.value = String(cfg.voice.speed);
  speedInput.value = cfg.voice.speed.toFixed(2);
}
speedSlider.addEventListener('input', () => {
  cfg.voice.speed = clampSpeed(speedSlider.value);
  speedInput.value = cfg.voice.speed.toFixed(2);
  changed();
});
speedInput.addEventListener('change', () => {
  cfg.voice.speed = clampSpeed(speedInput.value);
  syncSpeed();
  changed();
});
speedInput.addEventListener('input', () => {
  const n = parseFloat(speedInput.value);
  if (Number.isFinite(n) && n >= 0.01 && n <= 2) {
    cfg.voice.speed = clampSpeed(n);
    speedSlider.value = String(cfg.voice.speed);
    changed();
  }
});

// ---------------------------------------------------------------------------
// Transition preset
// ---------------------------------------------------------------------------
$('#transition-preset').addEventListener('change', (e) => {
  const v = e.target.value;
  if (v === 'jump') {
    applyJumpPreset(cfg);
  } else if (v === 'fade') {
    applyFadePreset(cfg);
  } else if (v === 'none') {
    const neutral = { brightness: 100, scale: 100, x: 0, y: 0, opacity: 100 };
    cfg.morshu.idle = { ...neutral };
    cfg.morshu.active = { ...neutral };
    cfg.morshu.transition = { ...cfg.morshu.transition, preset: 'none', jump: false, duration: 250, hold: 0 };
  }
  bindAll();
  updateShowIf();
  changed({ immediate: true });
  if (v !== 'custom') demoTransition();
});

function demoTransition() {
  if (!overlay || overlay.speaker.busy) return;
  overlay.stage.applyState('idle');
  setTimeout(() => overlay.stage.applyState('active'), 450);
  setTimeout(() => !overlay.speaker.busy && overlay.stage.applyState('idle'), 1700);
}

let peekTimer = 0;
function peekState(state) {
  if (!overlay || overlay.speaker.busy) return;
  overlay.stage.applyState(state);
  clearTimeout(peekTimer);
  peekTimer = setTimeout(() => !overlay.speaker.busy && overlay.stage.applyState('idle'), 2500);
}
$('#peek-idle').addEventListener('click', () => peekState('idle'));
$('#peek-active').addEventListener('click', () => peekState('active'));

// ---------------------------------------------------------------------------
// Stage size + background image
// ---------------------------------------------------------------------------
$('#stage-preset').addEventListener('change', (e) => {
  if (!e.target.value) return;
  const [w, h] = e.target.value.split('x').map(Number);
  cfg.stage.width = w;
  cfg.stage.height = h;
  e.target.value = '';
  bindAll();
  changed({ immediate: true });
});

function updateBgInfo() {
  const img = cfg.background.image;
  const info = $('#bg-info');
  if (!img) info.textContent = 'No image chosen';
  else if (img.startsWith('data:')) info.textContent = `Uploaded image (${Math.round((img.length * 3) / 4 / 1024)} KB)`;
  else info.textContent = 'Using image URL';
  $('#bg-url').value = img.startsWith('data:') ? '' : img;
}

async function shrinkImage(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    let maxDim = Math.min(1920, Math.max(cfg.stage.width, cfg.stage.height));
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    for (let attempt = 0; attempt < 6; attempt++) {
      const scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      for (const q of [0.85, 0.7, 0.55]) {
        let data = canvas.toDataURL('image/webp', q);
        if (!data.startsWith('data:image/webp')) data = canvas.toDataURL('image/jpeg', q);
        if (data.length < 400 * 1024) return data;
      }
      maxDim *= 0.75;
    }
    return canvas.toDataURL('image/jpeg', 0.5);
  } finally {
    URL.revokeObjectURL(url);
  }
}

$('#bg-file').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  $('#bg-info').textContent = 'Processing…';
  try {
    cfg.background.image = await shrinkImage(file);
    cfg.background.mode = 'image';
    bindAll();
    updateBgInfo();
    changed({ immediate: true });
  } catch (err) {
    $('#bg-info').textContent = 'Could not read that image';
  }
});
$('#bg-url').addEventListener('change', (e) => {
  cfg.background.image = e.target.value.trim();
  updateBgInfo();
  changed({ immediate: true });
});
$('#bg-clear').addEventListener('click', () => {
  cfg.background.image = '';
  updateBgInfo();
  changed({ immediate: true });
});

// ---------------------------------------------------------------------------
// Custom messages
// ---------------------------------------------------------------------------
const CUSTOM_TEMPLATE = { enabled: true, text: '', trigger: 'interval', minutes: 15, time: '20:00', command: '!lamp', keyword: '', count: 50, delay: 1, wait: 0 };
const TRIGGERS = {
  interval: 'Repeat every few minutes',
  time: 'Every day at a set time',
  onLoad: 'Once, a while after the overlay starts',
  command: 'When someone types a chat command',
  keyword: 'When a chat message contains a word',
  chatCount: 'After every N chat messages',
};

function renderCustom() {
  const list = $('#custom-list');
  list.innerHTML = '';
  cfg.custom.forEach((c, i) => {
    cfg.custom[i] = { ...CUSTOM_TEMPLATE, ...c };
    const p = `custom.${i}`;
    const el = document.createElement('div');
    el.className = 'item';
    el.innerHTML = `
      <div class="item-head">
        <label class="switch"><input type="checkbox" data-bind="${p}.enabled"><span class="num">#${i + 1}</span></label>
        <div class="row tight">
          <button type="button" class="btn small" data-act="test">Test</button>
          <button type="button" class="btn small ghost danger" data-act="del" aria-label="Delete">Delete</button>
        </div>
      </div>
      <div class="with-delay">
        <label class="field"><span>Morshu says</span><input type="text" data-bind="${p}.text" spellcheck="false" placeholder="Lamp oil, rope, bombs…"></label>
        <label class="field" title="Seconds Morshu waits after the event before saying this"><span>Delay (sec)</span><input type="number" min="0" max="3600" step="0.5" data-bind="${p}.wait"></label>
      </div>
      <div class="grid2">
        <label class="field"><span>When</span><select data-bind="${p}.trigger">
          ${Object.entries(TRIGGERS).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}
        </select></label>
        <label class="field" data-show-if="${p}.trigger=interval"><span>Every (minutes)</span><input type="number" min="1" step="1" data-bind="${p}.minutes"></label>
        <label class="field" data-show-if="${p}.trigger=time"><span>Time (24h, your computer's clock)</span><input type="time" data-bind="${p}.time"></label>
        <label class="field" data-show-if="${p}.trigger=onLoad"><span>Minutes after start</span><input type="number" min="0" step="0.5" data-bind="${p}.delay"></label>
        <label class="field" data-show-if="${p}.trigger=command"><span>Command</span><input type="text" data-bind="${p}.command" spellcheck="false"></label>
        <label class="field" data-show-if="${p}.trigger=keyword"><span>Word or phrase</span><input type="text" data-bind="${p}.keyword" spellcheck="false"></label>
        <label class="field" data-show-if="${p}.trigger=chatCount"><span>Every N messages</span><input type="number" min="1" step="1" data-bind="${p}.count"></label>
      </div>`;
    el.querySelector('[data-act="del"]').addEventListener('click', () => {
      cfg.custom.splice(i, 1);
      renderCustom();
      changed();
    });
    el.querySelector('[data-act="test"]').addEventListener('click', () => {
      sayTest(formatTemplate(cfg.custom[i].text, { user: 'Link', message: 'lamp oil', time: new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) }), cfg.custom[i].wait);
    });
    list.appendChild(el);
  });
  if (!cfg.custom.length) list.innerHTML = '<p class="hint">No custom messages yet.</p>';
  bindAll(list);
  updateShowIf();
}
$('#add-custom').addEventListener('click', () => {
  cfg.custom.push({ ...CUSTOM_TEMPLATE });
  renderCustom();
  changed();
});

// ---------------------------------------------------------------------------
// Milestones
// ---------------------------------------------------------------------------
function renderMilestones() {
  const list = $('#milestones');
  list.innerHTML = '';
  cfg.events.goal.milestones.forEach((m, i) => {
    m.wait ??= 0;
    const p = `events.goal.milestones.${i}`;
    const el = document.createElement('div');
    el.className = 'item milestone';
    el.innerHTML = `
      <label class="field"><span>Count</span><select data-bind="${p}.metric">
        ${Object.entries(METRICS).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}
      </select></label>
      <label class="field"><span>When</span><select data-bind="${p}.mode">
        <option value="every">Every multiple of</option><option value="at">Exactly at</option>
      </select></label>
      <label class="field"><span>Number(s)</span><input type="text" data-bind="${p}.value" inputmode="numeric" placeholder="10 or 100, 500, 1000"></label>
      <button type="button" class="btn small ghost danger" aria-label="Delete milestone">✕</button>
      <div class="with-delay tpl">
        <label class="field"><span>Morshu says</span><input type="text" data-bind="${p}.template" spellcheck="false"></label>
        <label class="field" title="Seconds Morshu waits after the event before saying this"><span>Delay (sec)</span><input type="number" min="0" max="3600" step="0.5" data-bind="${p}.wait"></label>
      </div>`;
    el.querySelector('button').addEventListener('click', () => {
      cfg.events.goal.milestones.splice(i, 1);
      renderMilestones();
      changed();
    });
    list.appendChild(el);
  });
  bindAll(list);
}
$('#add-milestone').addEventListener('click', () => {
  cfg.events.goal.milestones.push({ metric: 'subs', mode: 'every', value: 5, template: '{count} {metric} this stream! Mmm, richer!', wait: 0 });
  renderMilestones();
  changed();
});

// ---------------------------------------------------------------------------
// Twitch login (OAuth implicit grant: token returns in the URL hash)
// ---------------------------------------------------------------------------
const redirectUri = `${location.origin}${location.pathname}`;
$('#redirect-url').textContent = redirectUri;

async function showTwitchAuth() {
  const status = $('#twitch-auth-status');
  const connected = !!cfg.twitch.token;
  $('#twitch-disconnect').hidden = !connected;
  $('#twitch-connect').textContent = connected ? 'Reconnect' : 'Connect Twitch';
  if (!connected) { status.textContent = 'Not logged in'; status.className = 'status-text'; return; }
  status.textContent = 'Checking…';
  const info = await validateTwitchToken(cfg.twitch.token).catch(() => null);
  if (!info) {
    status.textContent = 'Login expired. Click Reconnect.';
    status.className = 'status-text err';
    return;
  }
  const days = Math.floor((info.expires_in || 0) / 86400);
  status.textContent = `Logged in as ${info.login}${info.expires_in ? ` · expires in ${days} day${days === 1 ? '' : 's'}` : ''}`;
  status.className = 'status-text ok';
}

$('#twitch-connect').addEventListener('click', () => {
  if (!cfg.twitch.clientId.trim()) { toast('Paste your Twitch app Client ID first'); return; }
  const state = crypto.getRandomValues(new Uint32Array(4)).join('-');
  sessionStorage.setItem('morshu-twitch-state', state);
  save(true);
  location.href = twitchAuthUrl(cfg.twitch.clientId.trim(), redirectUri, state);
});
$('#twitch-disconnect').addEventListener('click', async () => {
  const token = cfg.twitch.token;
  cfg.twitch.token = '';
  changed();
  showTwitchAuth();
  try {
    await fetch('https://id.twitch.tv/oauth2/revoke', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: cfg.twitch.clientId, token }),
    });
  } catch { /* ignore */ }
});

async function handleOAuthReturn() {
  const p = new URLSearchParams(location.hash.slice(1));
  if (!p.has('access_token') && !p.has('error')) return;
  const expected = sessionStorage.getItem('morshu-twitch-state');
  sessionStorage.removeItem('morshu-twitch-state');
  history.replaceState(null, '', location.pathname + location.search);
  showTab('connect');
  $('details.sub').open = true;
  if (p.has('error')) { toast(`Twitch login cancelled: ${p.get('error_description') || p.get('error')}`); return; }
  if (!expected || p.get('state') !== expected) { toast('Twitch login failed (state mismatch). Try again.'); return; }
  cfg.twitch.token = p.get('access_token');
  cfg.twitch.enabled = true;
  const info = await validateTwitchToken(cfg.twitch.token).catch(() => null);
  if (info && !cfg.twitch.channel) cfg.twitch.channel = info.login;
  save(true);
  toast('Twitch connected!');
}

// ---------------------------------------------------------------------------
// Preview
// ---------------------------------------------------------------------------
let overlay = null;
let livePreview = false;
let testIndex = 0;
const statuses = new Map();

function log(line) {
  const el = $('#log');
  const lines = el.textContent.split('\n');
  lines.push(`${new Date().toLocaleTimeString()}  ${line}`);
  el.textContent = lines.slice(-300).join('\n').trim();
  el.scrollTop = el.scrollHeight;
}

function renderStatuses() {
  const el = $('#conn-status');
  el.innerHTML = '';
  if (!livePreview) return;
  for (const [name, { state, detail }] of statuses) {
    const row = document.createElement('div');
    row.className = 'conn';
    row.innerHTML = '<span class="dot"></span><span><b></b> <span class="status-text"></span></span>';
    row.querySelector('.dot').classList.add(state);
    row.querySelector('b').textContent = name;
    row.querySelector('.status-text').textContent = detail || state;
    el.appendChild(row);
  }
}

function sizePreview() {
  $('#preview').style.aspectRatio = `${cfg.stage.width} / ${cfg.stage.height}`;
}

async function initPreview() {
  const box = $('#preview');
  box.innerHTML = '<div class="loading">Loading Morshu… (dictionary + sprites)</div>';
  overlay = new MorshuOverlay(box, {
    persist: false,
    onLog: log,
    onStatus: (name, state, detail) => {
      statuses.set(name, { state, detail });
      if (state !== 'off') log(`${name}: ${detail || state}`);
      renderStatuses();
    },
    onSpeakerStatus: ({ speaking, queued }) => {
      $('#now-saying').textContent = speaking ? `Saying: "${speaking}"${queued ? ` (+${queued} waiting)` : ''}` : (queued ? `${queued} waiting` : '');
    },
    onSpeakerState: showTestState,
    onAudioBlocked: (blocked) => { if (blocked) toast('Click the page to allow audio'); },
  });
  window.morshu = overlay;
  try {
    await overlay.load();
  } catch (e) {
    box.querySelector('.loading').textContent = `Could not load Morshu: ${e.message}. (Open this page through a web server or GitHub Pages, not as a file.)`;
    return;
  }
  box.querySelector('.loading')?.remove();
  overlay.setConfig(cfg);
  sizePreview();
}

const waitToast = (seconds) => toast(`Morshu will say it in ${seconds} second${Number(seconds) === 1 ? '' : 's'}`);

/** Say a custom message (after its delay, if any), replacing whatever he is saying. */
function sayTest(text, wait = 0) {
  if (!overlay?.voice.wav) { toast('Morshu is still loading…'); return; }
  overlay.voice.unlock();
  const hasWords = (t) => /[a-z]/.test(G2p.normalize(t));
  const line = hasWords(text) ? overlay.router.prepare(text) : { text: EMPTY_MESSAGE_LINE };
  if (overlay.router.after(wait, () => overlay.speaker.sayNow({ ...line, kind: 'test' }))) waitToast(wait);
}

// "Test Current Settings": says whatever the Simulate drop-down is set to.
// While Morshu is talking the same button pauses and resumes him.
const testBtn = $('#test-btn');
const sayBox = $('#say-text');
const simType = $('#sim-type');

function showTestState(state) {
  testBtn.textContent = { speaking: 'Pause', paused: 'Resume' }[state] || 'Test Current Settings';
}

testBtn.addEventListener('click', () => {
  const speaker = overlay?.speaker;
  if (speaker?.paused) speaker.resume();
  else if (speaker?.busy) speaker.pause();
  else if (simType.value === 'custom') sayTest(sayBox.value);
  else simulate(simType.value);
});
// Enter reads the text; Shift+Enter starts a new line
sayBox.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
  e.preventDefault();
  sayTest(sayBox.value);
});
$('#stop-btn').addEventListener('click', () => {
  overlay?.router.cancelWaiting();
  overlay?.speaker.clear();
});

// Grow and shrink the box so all of its text is always visible
function fitSayBox() {
  sayBox.style.height = 'auto';
  sayBox.style.height = `${sayBox.scrollHeight + sayBox.offsetHeight - sayBox.clientHeight}px`;
}
sayBox.addEventListener('input', fitSayBox);
let sayBoxWidth = 0;
new ResizeObserver(() => { // the text wraps differently when the page is resized
  if (sayBox.offsetWidth === sayBoxWidth) return;
  sayBoxWidth = sayBox.offsetWidth;
  fitSayBox();
}).observe(sayBox);

// The text box only applies to "Simulate: custom message"
function updateSayBox() { sayBox.disabled = simType.value !== 'custom'; }
simType.addEventListener('change', updateSayBox);
updateSayBox();

function simulate(kind) {
  if (!overlay?.voice.wav) { toast('Morshu is still loading…'); return; }
  overlay.voice.unlock();
  const evt = simulatedEvent(kind);
  log(`Simulated ${evt.type}${evt.kind ? `/${evt.kind}` : ''} event`);
  overlay.router.lastChatAt = 0; // a test should not be held back by the chat cooldown
  const { waiting } = overlay.router;
  const before = waiting.size;
  overlay.handleEvent(evt);
  if (waiting.size > before) waitToast(cfg.events.delays[evt.type === 'goal' || (evt.type === 'sub' && evt.kind !== 'new') ? evt.kind : evt.type]);
  else if (!overlay.speaker.busy) toast('Nothing to say: check that this event is enabled and its template and minimum');
}

function simulatedEvent(kind) {
  const P = 'Twitch';
  switch (kind) {
    case 'chat': {
      const c = cfg.events.chat;
      // alternate between Morshu's two signature lines
      let message = SIGNATURE_LINES[testIndex % SIGNATURE_LINES.length];
      testIndex += 1;
      if (c.mode === 'command') message = `${c.command} ${message}`;
      return { type: 'chat', platform: P, user: 'Link', login: `link${Date.now() % 1000}`, message, rewardId: c.mode === 'reward' ? (c.rewardId || 'test-reward') : '', isBroadcaster: true, firstMsg: true };
    }
    case 'follow': return { type: 'follow', platform: P, user: 'Link' };
    case 'donation': return { type: 'donation', platform: 'Streamlabs', source: 'Streamlabs', user: 'Zelda', amountValue: 5, currency: 'USD', amount: formatMoney(5, 'USD'), message: 'Here are some rubies.' };
    case 'cheer': return { type: 'cheer', platform: P, user: 'Link', amount: 100, message: 'Cheer100 Can I get credit now?' };
    case 'sub': return { type: 'sub', platform: P, kind: 'new', user: 'Link', months: 1, tier: 'tier one', message: 'Lamp oil please' };
    case 'resub': return { type: 'sub', platform: P, kind: 'resub', user: 'Link', months: 12, tier: 'tier one', message: 'A whole year of rope!' };
    case 'gift': return { type: 'sub', platform: P, kind: 'gift', user: 'Zelda', recipient: 'Link', count: 1 };
    case 'community': return { type: 'sub', platform: P, kind: 'community', user: 'Zelda', count: 5 };
    case 'raid': return { type: 'raid', platform: P, user: 'Ganon', viewers: 42 };
    case 'goalAchieved': return { type: 'goal', platform: P, kind: 'goalAchieved', goaltype: 'follower', current: 100, target: 100 };
    case 'hypeBegin': return { type: 'goal', platform: P, kind: 'hypeBegin', level: 1 };
    default: return null;
  }
}
$('#live-preview').addEventListener('change', (e) => {
  livePreview = e.target.checked;
  statuses.clear();
  if (!overlay) return;
  if (livePreview) {
    overlay.voice.unlock();
    overlay.startConnections();
    if (!overlay.connectors.length) log('No connections are set up yet (see the Connections tab).');
  } else {
    overlay.stopConnections();
    overlay.router.cancelWaiting();
  }
  renderStatuses();
});

// ---------------------------------------------------------------------------
// Link generation
// ---------------------------------------------------------------------------
$('#gen-link').addEventListener('click', async () => {
  const code = await encodeConfig(cfg);
  const base = new URL('overlay.html', location.href);
  const url = `${base.origin}${base.pathname}#c=${code}`;
  $('#link-text').value = url;
  $('#link-open').href = url;
  $('#link-out').hidden = false;
  $('#link-out').dataset.stale = '';
  const kb = (url.length / 1024).toFixed(1);
  const secrets = cfg.twitch.token || cfg.youtube.apiKey || cfg.streamlabs.token || cfg.streamelements.token;
  $('#link-info').textContent = `${kb} KB${secrets ? ' · contains your tokens, keep it private' : ''}`;
  if (location.protocol === 'file:') toast('Tip: host this on GitHub Pages so OBS can open the link');
});

document.addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-copy]');
  if (!btn) return;
  const src = $(btn.dataset.copy);
  const text = src.value ?? src.textContent;
  try {
    await navigator.clipboard.writeText(text);
    toast('Copied!');
  } catch {
    if (src.select) { src.select(); document.execCommand('copy'); toast('Copied!'); }
  }
});

// ---------------------------------------------------------------------------
// Save / load / reset
// ---------------------------------------------------------------------------
function replaceConfig(next) {
  cfg = normalizeConfig(next);
  save(true);
  refreshAll();
  updateBgInfo();
  showTwitchAuth();
  changed({ immediate: true });
}

$('#export-btn').addEventListener('click', () => {
  const blob = new Blob([JSON.stringify(cfg, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'morshu-settings.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});
$('#import-file').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    replaceConfig(JSON.parse(await file.text()));
    toast('Settings imported');
  } catch { toast('That file is not a Morshu settings file'); }
});
$('#import-link-btn').addEventListener('click', async () => {
  try {
    const url = new URL($('#import-link').value.trim());
    const next = await decodeConfig(readHashParam('c', url.hash));
    if (!next) throw new Error('no settings');
    replaceConfig(next);
    $('#import-link').value = '';
    toast('Settings loaded from link');
  } catch { toast('Could not read settings from that link'); }
});
$('#reset-btn').addEventListener('click', () => {
  if (!confirm('Reset all settings (including logins and tokens) to defaults?')) return;
  replaceConfig(defaultConfig());
});

// ---------------------------------------------------------------------------
// Misc
// ---------------------------------------------------------------------------
let toastTimer = 0;
function toast(msg) {
  let el = $('.toast');
  if (!el) {
    el = document.createElement('div');
    el.className = 'toast';
    el.setAttribute('role', 'status');
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 2600);
}

document.addEventListener('pointerdown', () => overlay?.voice.unlock(), { once: true });

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------
(async () => {
  await handleOAuthReturn();
  let tab = 'connect';
  try { tab = localStorage.getItem('morshu-mixer-tab') || tab; } catch { /* ignore */ }
  if (!$(`.tabs button[data-tab="${tab}"]`)) tab = 'connect';
  showTab(tab);
  refreshAll();
  updateBgInfo();
  showTwitchAuth();
  await initPreview();
})();

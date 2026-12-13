// Settings schema, defaults, and link encoding.

export const CONFIG_VERSION = 3;

export const SIGNATURE_LINES = [
  "Lamp oil? Rope? Bombs? You want it? It's yours my friend, as long as you have enough rubies.",
  "Sorry Link, I can't give credit. Come back when you're a little mmmm...richer.",
];

/** What Morshu says when asked to test an empty message. */
export const EMPTY_MESSAGE_LINE = "Sorry Link, I can't give a voice mix without input! Come back when you're a little... mmm... richer!";

export const DEFAULT_IGNORED_USERS = ['nightbot', 'streamelements', 'streamlabs', 'moobot', 'fossabot',
  'wizebot', 'sery_bot', 'soundalerts', 'botrixoficial', 'kofistreambot', 'pokemoncommunitygame'];

export function defaultConfig() {
  return {
    v: CONFIG_VERSION,
    stage: { width: 800, height: 500 },
    background: { mode: 'transparent', color: '#1f2a44', image: '', fit: 'cover' },
    morshu: {
      x: 50, // centre, % of stage width
      y: 54, // centre, % of stage height (bottom edge flush with the stage, like the original shot)
      size: 92, // sprite height, % of stage height
      flip: false,
      idle: { brightness: 100, scale: 100, x: 0, y: 0, opacity: 100 },
      active: { brightness: 100, scale: 100, x: 0, y: 0, opacity: 100 },
      transition: { preset: 'none', duration: 250, easing: 'ease-out', jump: false, jumpHeight: 16, jumpDuration: 380, hold: 0 }, // hold: ms he stays active after talking
    },
    voice: {
      speed: 1,
      preservePitch: true,
      volume: 80,
      spaceLength: 20,
      stopLength: 100,
      varDelay: 0, // ms to wait before a {variable} in a template
      maxChars: 200,
      gapMs: 500,
    },
    caption: { enabled: false, position: 'bottom', fontSize: 26, color: '#ffffff', box: '#000000', boxOpacity: 60 },
    queue: { max: 15, alertsFirst: true, chatCooldown: 0, userCooldown: 0 },
    filters: {
      stripUrls: true,
      urlReplacement: 'link',
      stripEmotes: true,
      ignoreCommands: true,
      ignoreUsers: DEFAULT_IGNORED_USERS.join(', '),
      blockWords: '',
      censorWords: '',
      censorReplacement: 'mmm',
      skipCommand: '!morshuskip',
    },
    twitch: { enabled: false, channel: '', clientId: '', token: '' },
    youtube: { enabled: false, apiKey: '', channel: '', video: '', pollSeconds: 10 },
    streamlabs: { enabled: false, token: '' },
    streamelements: { enabled: false, token: '' },
    events: {
      // seconds to wait after each event before its line is queued
      delays: {
        chat: 0, follow: 0, donation: 0, cheer: 0, sub: 0, resub: 0, gift: 0, community: 0, raid: 0,
        goalBegin: 0, goalProgress: 0, goalAchieved: 0, hypeBegin: 0, hypeLevel: 0, hypeEnd: 0,
      },
      chat: {
        enabled: true,
        template: '{user} says {message}',
        mode: 'all', // all | command | reward | bits
        command: '!morshu',
        rewardId: '',
        who: 'everyone', // everyone | subs | vips | mods
        firstTimeOnly: false,
      },
      follow: { enabled: true, template: 'Thanks for the follow, {user}!' },
      donation: { enabled: true, template: '{user} donated {amount}! {message}', minAmount: 0, readMessage: true },
      cheer: { enabled: true, template: '{user} cheered {amount} bits! {message}', minAmount: 1, readMessage: true },
      sub: {
        enabled: true,
        template: '{user} just subscribed! {message}',
        resubTemplate: '{user} has been subscribed for {months} months! {message}',
        giftTemplate: '{user} gifted a sub to {recipient}!',
        communityTemplate: '{user} gifted {count} subs to the community!',
        readMessage: true,
        groupGifts: true,
      },
      raid: { enabled: true, template: '{user} is raiding with {viewers} viewers!', minViewers: 1 },
      goal: {
        enabled: true,
        goalBegin: 'A new {goaltype} goal has started. The target is {target}!',
        goalProgress: '',
        goalAchieved: 'We reached the {goaltype} goal of {target}! Lamp oil for everyone!',
        hypeBegin: 'A hype train has started!',
        hypeLevel: 'The hype train reached level {level}!',
        hypeEnd: 'The hype train ended at level {level}.',
        milestones: [
          { metric: 'followers', mode: 'every', value: 10, template: 'That is {count} new followers this stream!', wait: 0 },
        ],
      },
    },
    custom: [
      { enabled: false, text: 'Lamp oil? Rope? Bombs? Follow the stream, it is yours my friend!', trigger: 'interval', minutes: 30, time: '20:00', command: '!lamp', keyword: '', count: 100, delay: 5, wait: 0 }, // delay: minutes (onLoad trigger); wait: seconds before he says it
    ],
  };
}

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);

/** Deep-merge saved settings onto defaults so new options get sane values. */
export function mergeConfig(base, saved) {
  if (!isObj(saved)) return base;
  const out = Array.isArray(base) ? [...base] : { ...base };
  for (const [k, v] of Object.entries(saved)) {
    if (isObj(base[k]) && isObj(v)) out[k] = mergeConfig(base[k], v);
    else if (v !== undefined && (base[k] === undefined || typeof base[k] === typeof v || base[k] === null)) out[k] = v;
  }
  return out;
}

// Endings dropped from the default messages: [settings version, event, template, old ending]
const OLD_ENDINGS = [
  [2, 'sub', 'communityTemplate', ' Mmm, richer.'],
  [2, 'raid', 'template', ' Welcome, my friends.'],
  [2, 'goal', 'hypeBegin', ' Choo choo!'],
  [2, 'goal', 'hypeEnd', ' Thank you, my friends!'],
  [3, 'follow', 'template', " You want it? It's yours my friend."],
];

export function normalizeConfig(saved) {
  const defaults = defaultConfig();
  const cfg = mergeConfig(defaults, saved);
  // Saved settings contain the old defaults; update the ones that were never edited.
  for (const [version, event, key, ending] of OLD_ENDINGS) {
    if (saved?.v >= version) continue;
    const now = defaults.events[event][key];
    if (cfg.events[event][key] === now + ending) cfg.events[event] = { ...cfg.events[event], [key]: now };
  }
  cfg.v = CONFIG_VERSION;
  if (!Array.isArray(cfg.custom)) cfg.custom = [];
  if (!Array.isArray(cfg.events.goal.milestones)) cfg.events.goal.milestones = [];
  cfg.voice.speed = clampSpeed(cfg.voice.speed);
  return cfg;
}

export function clampSpeed(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 1;
  return Math.min(2, Math.max(0.01, Math.round(n * 100) / 100));
}

/** Apply the "Jump into frame" preset. */
export function applyJumpPreset(cfg) {
  cfg.morshu.idle = { ...cfg.morshu.idle, brightness: 75, scale: 100, x: 0, y: 0, opacity: 100 };
  cfg.morshu.active = { ...cfg.morshu.active, brightness: 100, scale: 104, x: 0, y: 0, opacity: 100 };
  cfg.morshu.transition = { ...cfg.morshu.transition, preset: 'jump', duration: 220, easing: 'ease-out', jump: true, jumpHeight: 18, jumpDuration: 380, hold: 0 };
  return cfg;
}

/** Apply the "Fade in" preset: invisible until he has something to say. */
export function applyFadePreset(cfg) {
  const neutral = { brightness: 100, scale: 100, x: 0, y: 0 };
  cfg.morshu.idle = { ...neutral, opacity: 0 };
  cfg.morshu.active = { ...neutral, opacity: 100 };
  cfg.morshu.transition = { ...cfg.morshu.transition, preset: 'fade', duration: 300, easing: 'ease-in-out', jump: false, hold: 400 };
  return cfg;
}

// ---------------------------------------------------------------------------
// Link encoding: JSON -> deflate-raw -> base64url, stored in the URL hash
// (the hash never leaves the browser, so tokens aren't sent to GitHub's servers).
// ---------------------------------------------------------------------------
const b64url = (bytes) => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const unb64url = (str) => {
  const s = atob(str.replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
};

async function pipe(bytes, stream) {
  const res = new Response(new Blob([bytes]).stream().pipeThrough(stream));
  return new Uint8Array(await res.arrayBuffer());
}

/** Strip values equal to the defaults so links stay short. */
export function diffConfig(cfg, base = defaultConfig()) {
  if (Array.isArray(cfg)) return JSON.stringify(cfg) === JSON.stringify(base) ? undefined : cfg;
  if (!isObj(cfg)) return cfg === base ? undefined : cfg;
  const out = {};
  for (const [k, v] of Object.entries(cfg)) {
    const d = isObj(base) ? diffConfig(v, base[k]) : v;
    if (d !== undefined && !(isObj(d) && Object.keys(d).length === 0)) out[k] = d;
  }
  return out;
}

export async function encodeConfig(cfg) {
  const json = JSON.stringify({ ...diffConfig(cfg), v: CONFIG_VERSION });
  const bytes = new TextEncoder().encode(json);
  if (typeof CompressionStream !== 'undefined') {
    return 'z' + b64url(await pipe(bytes, new CompressionStream('deflate-raw')));
  }
  return 'j' + b64url(bytes);
}

export async function decodeConfig(str) {
  if (!str) return null;
  const kind = str[0];
  const bytes = unb64url(str.slice(1));
  const raw = kind === 'z' ? await pipe(bytes, new DecompressionStream('deflate-raw')) : bytes;
  return normalizeConfig(JSON.parse(new TextDecoder().decode(raw)));
}

export function readHashParam(name, hash = location.hash) {
  const params = new URLSearchParams(hash.replace(/^#/, ''));
  return params.get(name);
}

// Turns normalized platform events into lines for Morshu to say.
//
// Normalized event shapes (produced by js/connectors/*):
//   chat     { platform, user, login, message, isMod, isSub, isVip, isBroadcaster, firstMsg, bits, rewardId, emotes }
//   follow   { platform, user }
//   donation { platform, source, user, amount, amountValue, currency, message }
//   cheer    { platform, user, amount, message }
//   sub      { platform, kind: new|resub|gift|community, user, months, tier, message, recipient, count, fromCommunity }
//   raid     { platform, user, viewers }
//   goal     { platform, kind: goalBegin|goalProgress|goalAchieved|hypeBegin|hypeLevel|hypeEnd, goaltype, description, current, target, level }
//   metric   { platform, metric, value }   (absolute totals, e.g. YouTube subscriber count)

import { stripVarMarks, VAR_MARK } from './engine/words.js';

export const TEMPLATE_VARS = {
  chat: ['user', 'message', 'platform'],
  follow: ['user', 'platform'],
  donation: ['user', 'amount', 'currency', 'message', 'platform'],
  cheer: ['user', 'amount', 'message'],
  sub: ['user', 'message', 'months', 'tier', 'recipient', 'count', 'platform'],
  raid: ['user', 'viewers', 'platform'],
  goal: ['goaltype', 'description', 'current', 'target', 'level'],
  milestone: ['count', 'metric'],
  custom: ['user', 'message', 'time'],
};

export const METRICS = {
  followers: 'new followers (this stream)',
  subs: 'new subs + gifted subs (this stream)',
  bits: 'bits cheered (this stream)',
  donations: 'donations (count, this stream)',
  donationTotal: 'donation total (amount, this stream)',
  raids: 'raids (this stream)',
  messages: 'chat messages (this stream)',
  twitchFollowers: 'Twitch follower total (needs Twitch login)',
  ytSubscribers: 'YouTube subscriber total',
};

const METRIC_WORDS = {
  followers: 'followers', subs: 'subs', bits: 'bits', donations: 'donations', donationTotal: 'dollars',
  raids: 'raids', messages: 'messages', twitchFollowers: 'followers', ytSubscribers: 'subscribers',
};

const SESSION_KEY = 'morshu-mixer-session';
const SESSION_RESET_MS = 6 * 60 * 60 * 1000;

/**
 * Fills in {variables}. Each value gets an invisible VAR_MARK in front (before any
 * attached symbol, as in "${amount}") unless it is glued to the previous word.
 * Use stripVarMarks() on the result before showing it anywhere.
 */
export function formatTemplate(template, vars) {
  return String(template || '')
    .replace(/([$\u00a3\u20ac@#("'*[]*)\{(\w+)\}/g, (_, prefix, k, at, all) => {
      const value = stripVarMarks(vars[k] ?? '').trim();
      const glued = at > 0 && /[\p{L}\p{N}}]/u.test(all[at - 1]);
      return (value && !glued ? VAR_MARK : '') + prefix + value;
    })
    .replace(/\s+([,.!?])/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

const splitList = (s) => String(s || '').split(/[,\n]/).map((x) => x.trim().toLowerCase()).filter(Boolean);
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const CHEERMOTE_RE = /(?:^|\s)(?:cheer|biblethump|cheerwhal|corgo|uni|showlove|party|seemsgood|pride|kappa|frankerz|heyguys|dansgame|elegiggle|trihard|kreygasm|4head|swiftrage|notlikethis|failfish|vohiyo|pjsalt|mrdestructoid|bday|ripcheer|shamrock|bitboss|streamlabs|muxy|holidaycheer|goal|anon|charity)\d+(?=\s|$)/gi;

export class EventRouter {
  constructor({ speaker, log = () => {}, persist = true }) {
    this.speaker = speaker;
    this.log = log;
    this.persist = persist;
    this.cfg = null;
    this.timers = [];
    this.waiting = new Set(); // timeouts of lines held back by an event's delay
    this.lastChatAt = 0;
    this.userLastAt = new Map();
    this.customLastAt = new Map();
    this.chatCount = 0;
    this.firedTimes = new Set();
    this.session = this.loadSession();
  }

  setConfig(cfg) {
    this.cfg = cfg;
    this.ignore = new Set(splitList(cfg.filters.ignoreUsers));
    const block = splitList(cfg.filters.blockWords);
    this.blockRe = block.length ? new RegExp(`(^|[^\\w])(?:${block.map(escapeRe).join('|')})(?=$|[^\\w])`, 'gi') : null;
    const censor = splitList(cfg.filters.censorWords);
    this.censorRe = censor.length ? new RegExp(`\\b(?:${censor.map(escapeRe).join('|')})\\w*`, 'gi') : null;
    if (this.started) this.startTimers();
  }

  // -------------------------------------------------------------------------
  // Session counters (for milestones)
  // -------------------------------------------------------------------------
  loadSession() {
    const fresh = { counts: {}, totals: {}, fired: {}, updated: Date.now() };
    if (!this.persist) return fresh;
    try {
      const s = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
      if (s && Date.now() - s.updated < SESSION_RESET_MS) return { ...fresh, ...s };
    } catch { /* storage unavailable */ }
    return fresh;
  }

  saveSession() {
    this.session.updated = Date.now();
    if (!this.persist) return;
    try { localStorage.setItem(SESSION_KEY, JSON.stringify(this.session)); } catch { /* ignore */ }
  }

  resetSession() {
    this.session = { counts: {}, totals: {}, fired: {}, updated: Date.now() };
    this.saveSession();
  }

  bump(metric, by = 1) {
    // While handling an event, defer so the alert itself is queued before any milestone line.
    if (this.deferred) { this.deferred.push([metric, by]); return; }
    const old = this.session.counts[metric] || 0;
    const now = old + by;
    this.session.counts[metric] = now;
    this.checkMilestones(metric, old, now);
    this.saveSession();
  }

  setTotal(metric, value) {
    if (!Number.isFinite(value)) return;
    const old = this.session.totals[metric];
    this.session.totals[metric] = value;
    // first reading is just a baseline
    if (old !== undefined && value > old) this.checkMilestones(metric, old, value);
    this.saveSession();
  }

  checkMilestones(metric, old, now) {
    const g = this.cfg.events.goal;
    if (!g.enabled) return;
    g.milestones.forEach((ms) => {
      if (ms.metric !== metric || !ms.template) return;
      let hit = null;
      if (ms.mode === 'every') {
        const step = Number(ms.value);
        if (step > 0 && Math.floor(now / step) > Math.floor(old / step)) hit = Math.floor(now / step) * step;
      } else {
        const marks = String(ms.value).split(/[,\s]+/).map(Number).filter((n) => n > 0).sort((a, b) => a - b);
        for (const mk of marks) if (old < mk && now >= mk) hit = mk;
      }
      if (hit !== null) {
        const key = `${metric}:${ms.mode}:${hit}`;
        if (this.session.fired[key]) return;
        this.session.fired[key] = true;
        const count = metric === 'donationTotal' ? Math.round(hit) : hit;
        this.say(formatTemplate(ms.template, { count, metric: METRIC_WORDS[metric] || metric }), 'alert', 'milestone', ms.wait);
      }
    });
  }

  // -------------------------------------------------------------------------
  // Filtering helpers
  // -------------------------------------------------------------------------
  cleanMessage(msg, evt = {}) {
    const f = this.cfg.filters;
    let text = String(msg || '');
    if (f.stripEmotes && Array.isArray(evt.emotes) && evt.emotes.length) {
      const chars = Array.from(text);
      for (const [s, e] of evt.emotes) for (let i = s; i <= e && i < chars.length; i++) chars[i] = '';
      text = chars.join('');
    }
    if (evt.bits) text = text.replace(CHEERMOTE_RE, ' ');
    if (f.stripUrls) {
      text = text.replace(/\b(?:https?:\/\/|www\.)\S+|\b[\w-]+(?:\.[\w-]+)*\.(?:com|net|org|tv|gg|io|ly|be|co|me|app|dev|xyz)\b\S*/gi, ` ${f.urlReplacement || ''} `);
    }
    if (this.blockRe) text = text.replace(this.blockRe, '$1');
    text = text.replace(/\s+/g, ' ').trim();
    const max = this.cfg.voice.maxChars;
    if (max > 0 && text.length > max) {
      const cut = text.slice(0, max);
      text = cut.slice(0, Math.max(cut.lastIndexOf(' '), max * 0.6)).trim();
    }
    return text;
  }

  finalize(text) {
    if (this.censorRe) text = text.replace(this.censorRe, this.cfg.filters.censorReplacement || '');
    return text.replace(/\s+/g, ' ').trim();
  }

  /**
   * Finished line -> { text, speech }. `text` is what people see; `speech` is the same
   * line with VAR_MARKs. If a mark sits inside a censored phrase, censoring wins.
   */
  prepare(marked) {
    const text = this.finalize(stripVarMarks(marked));
    const speech = this.finalize(marked);
    return { text, speech: stripVarMarks(speech).replace(/\s+/g, ' ').trim() === text ? speech : text };
  }

  /** wait: seconds before the line joins the queue */
  say(line, kind = 'alert', label = '', wait = 0) {
    const { text, speech } = this.prepare(line);
    if (!text) return;
    const tag = `${label ? ` [${label}]` : ''}: ${text}`;
    const held = this.after(wait, () => {
      const ok = this.speaker.enqueue({ text, speech, kind });
      this.log(`${ok ? 'Queued' : 'Dropped (queue full)'}${tag}`);
    });
    if (held) this.log(`Waiting ${wait} s${tag}`);
  }

  /** Run fn after a delay, or right away if there is none. Returns whether it has to wait. */
  after(seconds, fn) {
    const ms = Math.min(86400, Number(seconds) || 0) * 1000;
    if (ms <= 0) { fn(); return false; }
    const timer = setTimeout(() => { this.waiting.delete(timer); fn(); }, ms);
    this.waiting.add(timer);
    return true;
  }

  /** Forget every line that is still waiting for its delay. */
  cancelWaiting() {
    this.waiting.forEach((t) => clearTimeout(t));
    this.waiting.clear();
  }

  // -------------------------------------------------------------------------
  // Event handling
  // -------------------------------------------------------------------------
  handle(evt) {
    if (!this.cfg) return;
    this.deferred = [];
    try {
      this.route(evt);
    } finally {
      const pending = this.deferred;
      this.deferred = null;
      pending.forEach(([metric, by]) => this.bump(metric, by));
    }
  }

  route(evt) {
    const E = this.cfg.events;
    try {
      switch (evt.type) {
        case 'chat': return this.handleChat(evt);
        case 'follow':
          if (E.follow.enabled) this.say(formatTemplate(E.follow.template, evt), 'alert', 'follow', E.delays.follow);
          this.bump('followers');
          if (this.session.totals.twitchFollowers !== undefined) {
            this.setTotal('twitchFollowers', this.session.totals.twitchFollowers + 1);
          }
          return;
        case 'donation': {
          this.bump('donations');
          if (Number.isFinite(evt.amountValue)) this.bump('donationTotal', evt.amountValue);
          const d = E.donation;
          if (!d.enabled || (Number(evt.amountValue) || 0) < Number(d.minAmount || 0)) return;
          const message = d.readMessage ? this.cleanMessage(evt.message) : '';
          return this.say(formatTemplate(d.template, { ...evt, message }), 'alert', 'donation', E.delays.donation);
        }
        case 'cheer': {
          this.bump('bits', Number(evt.amount) || 0);
          const c = E.cheer;
          if (!c.enabled || Number(evt.amount) < Number(c.minAmount || 0)) return;
          const message = c.readMessage ? this.cleanMessage(evt.message, { ...evt, bits: evt.amount }) : '';
          return this.say(formatTemplate(c.template, { ...evt, message }), 'alert', 'cheer', E.delays.cheer);
        }
        case 'sub': return this.handleSub(evt);
        case 'raid':
          this.bump('raids');
          if (E.raid.enabled && Number(evt.viewers || 0) >= Number(E.raid.minViewers || 0)) {
            this.say(formatTemplate(E.raid.template, evt), 'alert', 'raid', E.delays.raid);
          }
          return;
        case 'goal': {
          if (!E.goal.enabled) return;
          const tpl = E.goal[evt.kind];
          if (tpl) this.say(formatTemplate(tpl, evt), 'alert', 'goal', E.delays[evt.kind]);
          return;
        }
        case 'metric':
          return this.setTotal(evt.metric, Number(evt.value));
        default:
      }
    } catch (err) {
      console.error('[morshu] event error', err, evt);
    }
  }

  handleSub(evt) {
    const s = this.cfg.events.sub;
    if (evt.kind === 'community') this.bump('subs', Number(evt.count) || 1);
    else if (!(evt.kind === 'gift' && evt.fromCommunity)) this.bump('subs');
    if (!s.enabled) return;
    if (evt.kind === 'gift' && evt.fromCommunity && s.groupGifts) return; // already announced as a community gift
    const tpl = { new: s.template, resub: s.resubTemplate, gift: s.giftTemplate, community: s.communityTemplate }[evt.kind];
    const message = s.readMessage ? this.cleanMessage(evt.message) : '';
    this.say(formatTemplate(tpl, { ...evt, message }), 'alert', `sub/${evt.kind}`, this.cfg.events.delays[evt.kind === 'new' ? 'sub' : evt.kind]);
  }

  handleChat(evt) {
    const c = this.cfg.events.chat;
    const f = this.cfg.filters;
    const login = String(evt.login || evt.user || '').toLowerCase();
    const raw = String(evt.message || '').trim();
    const isMod = evt.isMod || evt.isBroadcaster;

    // moderator skip command
    if (f.skipCommand && isMod && raw.toLowerCase() === f.skipCommand.toLowerCase()) {
      this.speaker.skip();
      this.log(`Skipped by ${evt.user}`);
      return;
    }
    if (this.ignore.has(login)) return;

    this.chatCount += 1;
    this.bump('messages');
    this.handleCustomChatTriggers(evt, raw);

    if (!c.enabled) return;
    if (evt.bits && this.cfg.events.cheer.enabled) return; // the cheer alert reads it
    if (c.firstTimeOnly && !evt.firstMsg) return;
    const allowed = {
      everyone: true,
      subs: evt.isSub || evt.isVip || isMod,
      vips: evt.isVip || isMod,
      mods: isMod,
    }[c.who] ?? true;
    if (!allowed) return;

    let message = raw;
    if (c.mode === 'command') {
      const cmd = (c.command || '').trim().toLowerCase();
      if (!cmd || !(raw.toLowerCase() === cmd || raw.toLowerCase().startsWith(`${cmd} `))) return;
      message = raw.slice(cmd.length).trim();
    } else if (c.mode === 'reward') {
      if (!evt.rewardId || (c.rewardId && c.rewardId.trim() !== evt.rewardId)) return;
    } else if (f.ignoreCommands && raw.startsWith('!')) {
      return;
    }

    const now = Date.now();
    if (c.mode === 'all' && this.cfg.queue.chatCooldown > 0 && now - this.lastChatAt < this.cfg.queue.chatCooldown * 1000) return;
    const ul = this.userLastAt.get(login) || 0;
    if (this.cfg.queue.userCooldown > 0 && now - ul < this.cfg.queue.userCooldown * 1000) return;

    message = this.cleanMessage(message, evt);
    if (!message) return;
    this.lastChatAt = now;
    this.userLastAt.set(login, now);
    this.say(formatTemplate(c.template, { ...evt, message }), 'chat', `chat/${evt.platform}`, this.cfg.events.delays.chat);
  }

  // -------------------------------------------------------------------------
  // Custom / timed messages
  // -------------------------------------------------------------------------
  customVars(extra = {}) {
    const d = new Date();
    return { time: d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }), ...extra };
  }

  sayCustom(c, idx, vars = {}) {
    this.customLastAt.set(idx, Date.now());
    this.say(formatTemplate(c.text, this.customVars(vars)), 'custom', `custom #${idx + 1}`, c.wait);
  }

  handleCustomChatTriggers(evt, raw) {
    const lower = raw.toLowerCase();
    (this.cfg.custom || []).forEach((c, idx) => {
      if (!c.enabled) return;
      const last = this.customLastAt.get(idx) || 0;
      const cooledDown = Date.now() - last > 15000;
      const vars = { user: evt.user, message: this.cleanMessage(raw, evt) };
      if (c.trigger === 'command' && c.command && cooledDown) {
        const cmd = c.command.trim().toLowerCase();
        if (lower === cmd || lower.startsWith(`${cmd} `)) {
          this.sayCustom(c, idx, { ...vars, message: this.cleanMessage(raw.slice(cmd.length), evt) });
        }
      } else if (c.trigger === 'keyword' && c.keyword && cooledDown) {
        const re = new RegExp(`(^|\\W)${escapeRe(c.keyword.trim())}(\\W|$)`, 'i');
        if (re.test(raw)) this.sayCustom(c, idx, vars);
      } else if (c.trigger === 'chatCount' && Number(c.count) > 0 && this.chatCount % Number(c.count) === 0) {
        this.sayCustom(c, idx, vars);
      }
    });
  }

  start() {
    this.started = true;
    this.startTimers();
  }

  stop() {
    this.started = false;
    this.timers.forEach((t) => clearInterval(t));
    this.timers = [];
  }

  startTimers() {
    this.timers.forEach((t) => { clearInterval(t); clearTimeout(t); });
    this.timers = [];
    (this.cfg.custom || []).forEach((c, idx) => {
      if (!c.enabled) return;
      if (c.trigger === 'interval' && Number(c.minutes) > 0) {
        this.timers.push(setInterval(() => this.sayCustom(c, idx), Number(c.minutes) * 60000));
      } else if (c.trigger === 'onLoad') {
        this.timers.push(setTimeout(() => this.sayCustom(c, idx), Math.max(0, Number(c.delay) || 0) * 60000));
      } else if (c.trigger === 'time' && /^\d{1,2}:\d{2}$/.test(c.time || '')) {
        this.timers.push(setInterval(() => {
          const d = new Date();
          const hhmm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
          const key = `${idx}:${d.toDateString()}`;
          if (hhmm === c.time.padStart(5, '0') && !this.firedTimes.has(key)) {
            this.firedTimes.add(key);
            this.sayCustom(c, idx);
          }
        }, 15000));
      }
    });
  }
}

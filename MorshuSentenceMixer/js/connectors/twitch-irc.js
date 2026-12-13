// Twitch chat over IRC WebSocket. Anonymous (read-only) login, no token needed.
// Provides: chat messages, bits (cheers), subs/resubs/gift subs, raids.

import { Connector } from './util.js';

const IRC_URL = 'wss://irc-ws.chat.twitch.tv:443';

function unescapeTag(v = '') {
  return v.replace(/\\(.)/g, (_, c) => ({ s: ' ', ':': ';', '\\': '\\', r: '\r', n: '\n' }[c] ?? c));
}

export function parseIrc(line) {
  const msg = { tags: {}, prefix: '', command: '', params: [] };
  let i = 0;
  if (line[0] === '@') {
    const sp = line.indexOf(' ');
    for (const kv of line.slice(1, sp).split(';')) {
      const eq = kv.indexOf('=');
      msg.tags[eq === -1 ? kv : kv.slice(0, eq)] = eq === -1 ? '' : unescapeTag(kv.slice(eq + 1));
    }
    i = sp + 1;
  }
  if (line[i] === ':') {
    const sp = line.indexOf(' ', i);
    msg.prefix = line.slice(i + 1, sp);
    i = sp + 1;
  }
  const rest = line.slice(i);
  const trailingAt = rest.indexOf(' :');
  const head = trailingAt === -1 ? rest : rest.slice(0, trailingAt);
  const parts = head.split(' ').filter(Boolean);
  msg.command = parts.shift() || '';
  msg.params = parts;
  if (trailingAt !== -1) msg.params.push(rest.slice(trailingAt + 2));
  return msg;
}

function parseEmotes(tag) {
  // "25:0-4,12-16/1902:6-10" -> [[0,4],[12,16],[6,10]]
  if (!tag) return [];
  const out = [];
  for (const part of tag.split('/')) {
    const ranges = part.split(':')[1];
    if (!ranges) continue;
    for (const r of ranges.split(',')) {
      const [s, e] = r.split('-').map(Number);
      if (Number.isFinite(s) && Number.isFinite(e)) out.push([s, e]);
    }
  }
  return out;
}

const tierName = (plan) => ({ Prime: 'Prime', 1000: 'tier one', 2000: 'tier two', 3000: 'tier three' }[plan] || '');

export class TwitchIrc extends Connector {
  constructor(cfg, handlers) {
    super('Twitch chat', handlers);
    this.channel = String(cfg.channel || '').trim().replace(/^#/, '').replace(/^.*twitch\.tv\//i, '').toLowerCase();
    this.ws = null;
  }

  start() {
    if (!this.channel) {
      this.status('error', 'No channel name set');
      return;
    }
    this.connect();
  }

  connect() {
    if (this.stopped) return;
    this.status('connecting');
    const ws = new WebSocket(IRC_URL);
    this.ws = ws;
    ws.onopen = () => {
      ws.send('CAP REQ :twitch.tv/tags twitch.tv/commands');
      ws.send('PASS SCHMOOPIIE');
      ws.send(`NICK justinfan${Math.floor(10000 + Math.random() * 80000)}`);
      ws.send(`JOIN #${this.channel}`);
    };
    ws.onmessage = (e) => {
      for (const line of String(e.data).split('\r\n')) if (line) this.handleLine(line);
    };
    ws.onclose = () => {
      if (this.ws !== ws || this.stopped) return;
      const ms = this.backoff();
      this.status('error', `Disconnected, retrying in ${Math.round(ms / 1000)}s`);
      this.later(() => this.connect(), ms);
    };
    ws.onerror = () => { /* onclose handles it */ };
  }

  handleLine(line) {
    const m = parseIrc(line);
    const t = m.tags;
    switch (m.command) {
      case 'PING':
        this.ws.send(`PONG :${m.params[0] || 'tmi.twitch.tv'}`);
        break;
      case 'RECONNECT':
        this.ws.close();
        break;
      case 'JOIN':
        this.retry = 0;
        this.status('ok', `Reading #${this.channel}`);
        break;
      case 'NOTICE':
        this.log(m.params[1] || 'notice');
        break;
      case 'PRIVMSG': {
        let message = m.params[1] || '';
        // /me actions arrive as \x01ACTION text\x01
        const action = /^\u0001ACTION (.*)\u0001$/.exec(message);
        if (action) message = action[1];
        const badges = t.badges || '';
        const login = m.prefix.split('!')[0];
        const user = t['display-name'] || login;
        const bits = Number(t.bits || 0);
        const evt = {
          type: 'chat',
          platform: 'Twitch',
          user,
          login,
          message,
          isBroadcaster: /(^|,)broadcaster\//.test(badges),
          isMod: t.mod === '1' || /(^|,)moderator\//.test(badges),
          isSub: t.subscriber === '1' || /(^|,)(subscriber|founder)\//.test(badges),
          isVip: 'vip' in t || /(^|,)vip\//.test(badges),
          firstMsg: t['first-msg'] === '1',
          bits,
          rewardId: t['custom-reward-id'] || '',
          emotes: parseEmotes(t.emotes),
        };
        if (evt.rewardId) this.log(`Channel point redemption from ${user} (reward ID: ${evt.rewardId})`);
        this.emit(evt);
        if (bits > 0) this.emit({ type: 'cheer', platform: 'Twitch', user, amount: bits, message, emotes: evt.emotes });
        break;
      }
      case 'USERNOTICE':
        this.handleUserNotice(t, m.params[1] || '');
        break;
      default:
    }
  }

  handleUserNotice(t, message) {
    const id = t['msg-id'];
    const user = t['display-name'] || t.login || 'Someone';
    const tier = tierName(t['msg-param-sub-plan']);
    switch (id) {
      case 'sub':
        this.emit({ type: 'sub', platform: 'Twitch', kind: 'new', user, months: 1, tier, message });
        break;
      case 'resub':
        this.emit({ type: 'sub', platform: 'Twitch', kind: 'resub', user, months: Number(t['msg-param-cumulative-months'] || 0), tier, message });
        break;
      case 'subgift':
      case 'anonsubgift':
        this.emit({
          type: 'sub', platform: 'Twitch', kind: 'gift',
          user: id === 'anonsubgift' ? 'An anonymous gifter' : user,
          recipient: t['msg-param-recipient-display-name'] || t['msg-param-recipient-user-name'] || 'someone',
          months: Number(t['msg-param-months'] || 1), tier, count: 1,
          fromCommunity: !!t['msg-param-community-gift-id'],
        });
        break;
      case 'submysterygift':
      case 'anonsubmysterygift':
        this.emit({
          type: 'sub', platform: 'Twitch', kind: 'community',
          user: id.startsWith('anon') ? 'An anonymous gifter' : user,
          count: Number(t['msg-param-mass-gift-count'] || 1), tier,
        });
        break;
      case 'giftpaidupgrade':
      case 'anongiftpaidupgrade':
      case 'primepaidupgrade':
        this.emit({ type: 'sub', platform: 'Twitch', kind: 'new', user, months: 1, tier, message });
        break;
      case 'raid':
        this.emit({
          type: 'raid', platform: 'Twitch',
          user: t['msg-param-displayName'] || t['msg-param-login'] || user,
          viewers: Number(t['msg-param-viewerCount'] || 0),
        });
        break;
      default:
    }
  }

  stop() {
    super.stop();
    if (this.ws) { const ws = this.ws; this.ws = null; try { ws.close(); } catch { /* ignore */ } }
  }
}

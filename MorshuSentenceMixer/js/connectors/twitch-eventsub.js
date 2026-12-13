// Twitch EventSub over WebSocket (needs a user access token).
// Provides: follows, creator goals, hype trains, charity donations, follower total.

import { Connector, formatMoney } from './util.js';

export const TWITCH_SCOPES = [
  'moderator:read:followers',
  'channel:read:goals',
  'channel:read:hype_train',
  'channel:read:charity',
];

const EVENTSUB_URL = 'wss://eventsub.wss.twitch.tv/ws';

/** Build the OAuth implicit-grant URL (token comes back in the redirect's #hash). */
export function twitchAuthUrl(clientId, redirectUri, state) {
  const p = new URLSearchParams({
    response_type: 'token',
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: TWITCH_SCOPES.join(' '),
    state,
    force_verify: 'true',
  });
  return `https://id.twitch.tv/oauth2/authorize?${p}`;
}

export async function validateTwitchToken(token) {
  const r = await fetch('https://id.twitch.tv/oauth2/validate', { headers: { Authorization: `OAuth ${token}` } });
  if (!r.ok) return null;
  return r.json(); // { client_id, login, user_id, scopes, expires_in }
}

const GOAL_TYPES = {
  follow: 'follower', follower: 'follower',
  subscription: 'sub', subscription_count: 'sub', new_subscription: 'new sub', new_subscription_count: 'new sub',
  new_bit: 'bits', new_cheerer: 'cheerer',
};

export class TwitchEventSub extends Connector {
  constructor(cfg, handlers) {
    super('Twitch alerts', handlers);
    this.token = cfg.token;
    this.channel = String(cfg.channel || '').trim().replace(/^#/, '').replace(/^.*twitch\.tv\//i, '').toLowerCase();
    this.ws = null;
    this.hypeLevel = 0;
  }

  async api(path, opts = {}) {
    const r = await fetch(`https://api.twitch.tv/helix/${path}`, {
      ...opts,
      headers: {
        'Client-Id': this.clientId,
        Authorization: `Bearer ${this.token}`,
        'Content-Type': 'application/json',
        ...(opts.headers || {}),
      },
    });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(body.message || `HTTP ${r.status}`);
    return body;
  }

  async start() {
    if (!this.token) return;
    this.status('connecting');
    let info;
    try {
      info = await validateTwitchToken(this.token);
    } catch (e) {
      this.status('error', 'Could not reach Twitch');
      this.later(() => this.start(), this.backoff());
      return;
    }
    if (!info) {
      this.status('error', 'Twitch login expired. Reconnect Twitch on the setup page and copy a new link.');
      return;
    }
    this.clientId = info.client_id;
    this.userId = info.user_id;
    this.login = info.login;
    this.scopes = info.scopes || [];
    try {
      if (!this.channel || this.channel === this.login) {
        this.broadcasterId = this.userId;
        this.channel = this.login;
      } else {
        const u = await this.api(`users?login=${encodeURIComponent(this.channel)}`);
        this.broadcasterId = u.data?.[0]?.id;
      }
      if (!this.broadcasterId) throw new Error(`Channel "${this.channel}" not found`);
      try {
        const f = await this.api(`channels/followers?broadcaster_id=${this.broadcasterId}&first=1`);
        if (Number.isFinite(f.total)) this.emit({ type: 'metric', platform: 'Twitch', metric: 'twitchFollowers', value: f.total });
      } catch { /* optional */ }
    } catch (e) {
      this.status('error', e.message);
      return;
    }
    // Twitch asks apps to re-validate tokens hourly
    this.validateTimer = setInterval(async () => {
      const ok = await validateTwitchToken(this.token).catch(() => true);
      if (!ok) this.status('error', 'Twitch login expired. Reconnect Twitch on the setup page and copy a new link.');
    }, 3600 * 1000);
    this.connect(EVENTSUB_URL, false);
  }

  connect(url, isReconnect) {
    if (this.stopped) return;
    const ws = new WebSocket(url);
    const old = this.ws;
    this.ws = ws;
    ws.onmessage = (e) => this.handle(ws, JSON.parse(e.data), isReconnect, old);
    ws.onclose = () => {
      if (this.ws !== ws || this.stopped) return;
      clearTimeout(this.keepalive);
      const ms = this.backoff();
      this.status('error', `Disconnected, retrying in ${Math.round(ms / 1000)}s`);
      this.later(() => this.connect(EVENTSUB_URL, false), ms);
    };
  }

  armKeepalive(seconds) {
    clearTimeout(this.keepalive);
    this.keepalive = setTimeout(() => {
      if (this.ws) this.ws.close();
    }, (seconds + 10) * 1000);
  }

  async handle(ws, msg, isReconnect, oldWs) {
    const type = msg.metadata?.message_type;
    if (this.ws === ws) this.armKeepalive(this.keepaliveSeconds || 30);
    switch (type) {
      case 'session_welcome': {
        this.keepaliveSeconds = msg.payload.session.keepalive_timeout_seconds || 30;
        this.armKeepalive(this.keepaliveSeconds);
        if (isReconnect) {
          if (oldWs) { oldWs.onclose = null; oldWs.close(); }
          this.status('ok', `Listening to ${this.channel}`);
          return;
        }
        await this.subscribeAll(msg.payload.session.id);
        break;
      }
      case 'session_reconnect':
        this.connect(msg.payload.session.reconnect_url, true);
        break;
      case 'revocation':
        this.log(`Subscription revoked: ${msg.payload.subscription.type} (${msg.payload.subscription.status})`);
        break;
      case 'notification':
        this.notify(msg.payload.subscription.type, msg.payload.event);
        break;
      default:
    }
  }

  async subscribeAll(sessionId) {
    const b = this.broadcasterId;
    const isOwner = b === this.userId;
    const subs = [['channel.follow', '2', { broadcaster_user_id: b, moderator_user_id: this.userId }]];
    if (isOwner) {
      subs.push(
        ['channel.goal.begin', '1', { broadcaster_user_id: b }],
        ['channel.goal.progress', '1', { broadcaster_user_id: b }],
        ['channel.goal.end', '1', { broadcaster_user_id: b }],
        ['channel.hype_train.begin', '2', { broadcaster_user_id: b }],
        ['channel.hype_train.progress', '2', { broadcaster_user_id: b }],
        ['channel.hype_train.end', '2', { broadcaster_user_id: b }],
        ['channel.charity_campaign.donate', '1', { broadcaster_user_id: b }],
      );
    }
    const failed = [];
    for (const [type, version, condition] of subs) {
      try {
        await this.api('eventsub/subscriptions', {
          method: 'POST',
          body: JSON.stringify({ type, version, condition, transport: { method: 'websocket', session_id: sessionId } }),
        });
      } catch (e) {
        failed.push(type);
        this.log(`Could not subscribe to ${type}: ${e.message}`);
      }
    }
    this.retry = 0;
    const note = isOwner ? '' : ' (follows only: goals/hype trains need the broadcaster\'s own login)';
    if (failed.length === subs.length) this.status('error', 'Could not subscribe to any Twitch events');
    else this.status('ok', `Listening to ${this.channel}${note}${failed.length ? ` (${failed.length} unavailable)` : ''}`);
  }

  notify(type, e) {
    switch (type) {
      case 'channel.follow':
        this.emit({ type: 'follow', platform: 'Twitch', user: e.user_name || e.user_login });
        break;
      case 'channel.goal.begin':
      case 'channel.goal.progress':
      case 'channel.goal.end': {
        const kind = type.endsWith('begin') ? 'goalBegin' : type.endsWith('progress') ? 'goalProgress' : (e.is_achieved ? 'goalAchieved' : null);
        if (!kind) return;
        this.emit({
          type: 'goal', platform: 'Twitch', kind,
          goaltype: GOAL_TYPES[e.type] || 'stream', description: e.description || '',
          current: e.current_amount, target: e.target_amount,
        });
        break;
      }
      case 'channel.hype_train.begin':
        this.hypeLevel = e.level || 1;
        this.emit({ type: 'goal', platform: 'Twitch', kind: 'hypeBegin', level: this.hypeLevel });
        break;
      case 'channel.hype_train.progress':
        if ((e.level || 0) > this.hypeLevel) {
          this.hypeLevel = e.level;
          this.emit({ type: 'goal', platform: 'Twitch', kind: 'hypeLevel', level: e.level });
        }
        break;
      case 'channel.hype_train.end':
        this.emit({ type: 'goal', platform: 'Twitch', kind: 'hypeEnd', level: e.level || this.hypeLevel });
        this.hypeLevel = 0;
        break;
      case 'channel.charity_campaign.donate': {
        const a = e.amount || {};
        const value = Number(a.value) / 10 ** Number(a.decimal_places || 0);
        this.emit({
          type: 'donation', platform: 'Twitch', source: 'Twitch Charity',
          user: e.user_name || 'Someone', amountValue: value, currency: a.currency,
          amount: formatMoney(value, a.currency), message: '',
        });
        break;
      }
      default:
    }
  }

  stop() {
    super.stop();
    clearTimeout(this.keepalive);
    clearInterval(this.validateTimer);
    if (this.ws) { const ws = this.ws; this.ws = null; try { ws.close(); } catch { /* ignore */ } }
  }
}

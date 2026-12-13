// YouTube Live via the YouTube Data API v3 with an API key.
// Provides: chat, Super Chats / Super Stickers (donations), memberships (subs),
// membership milestones (resubs), gifted memberships, subscriber total.
//
// Quota (default 10,000 units/day per key):
//   finding the live stream  ~2 units per check (uploads playlist + videos.list)
//   chat polling             5 units per poll  -> 10 s interval ≈ 1,800 units/hour
//   subscriber count         1 unit every 5 minutes

import { Connector, formatMoney } from './util.js';

const API = 'https://www.googleapis.com/youtube/v3/';

export function parseVideoId(s) {
  s = String(s || '').trim();
  if (!s) return '';
  const m = /(?:v=|youtu\.be\/|\/live\/|\/shorts\/|\/embed\/)([\w-]{11})/.exec(s);
  if (m) return m[1];
  return /^[\w-]{11}$/.test(s) ? s : '';
}

export function parseChannel(s) {
  s = String(s || '').trim();
  const id = /(UC[\w-]{22})/.exec(s);
  if (id) return { id: id[1] };
  const handle = /@([\w.\-·]+)/.exec(s);
  if (handle) return { handle: `@${handle[1]}` };
  if (s && !s.includes('/')) return { handle: `@${s}` };
  return null;
}

export class YouTubeLive extends Connector {
  constructor(cfg, handlers, { wantSubscriberCount = false } = {}) {
    super('YouTube', handlers);
    this.key = String(cfg.apiKey || '').trim();
    this.channelInput = cfg.channel;
    this.videoInput = cfg.video;
    this.pollMs = Math.max(5, Number(cfg.pollSeconds) || 10) * 1000;
    this.wantSubscriberCount = wantSubscriberCount;
    this.liveChatId = null;
    this.pageToken = null;
  }

  async get(path, params) {
    const p = new URLSearchParams({ ...params, key: this.key });
    const r = await fetch(`${API}${path}?${p}`);
    const body = await r.json().catch(() => ({}));
    if (!r.ok) {
      const reason = body.error?.errors?.[0]?.reason || '';
      const err = new Error(body.error?.message || `HTTP ${r.status}`);
      err.reason = reason;
      err.status = r.status;
      throw err;
    }
    return body;
  }

  async start() {
    if (!this.key) {
      this.status('error', 'No API key set');
      return;
    }
    this.status('connecting', 'Looking up channel...');
    try {
      const ch = parseChannel(this.channelInput);
      if (ch) {
        const res = await this.get('channels', {
          part: 'id,contentDetails,statistics,snippet',
          ...(ch.id ? { id: ch.id } : { forHandle: ch.handle }),
        });
        const c = res.items?.[0];
        if (!c) throw new Error(`Channel "${this.channelInput}" not found`);
        this.channelId = c.id;
        this.channelTitle = c.snippet?.title;
        this.uploads = c.contentDetails?.relatedPlaylists?.uploads;
        this.reportSubs(c.statistics);
        if (this.wantSubscriberCount) this.subTimer = setInterval(() => this.pollSubscribers(), 5 * 60 * 1000);
      }
    } catch (e) {
      return this.fail(e);
    }
    this.findLive();
  }

  reportSubs(stats) {
    if (!stats || stats.hiddenSubscriberCount) return;
    const n = Number(stats.subscriberCount);
    if (Number.isFinite(n)) this.emit({ type: 'metric', platform: 'YouTube', metric: 'ytSubscribers', value: n });
  }

  async pollSubscribers() {
    try {
      const res = await this.get('channels', { part: 'statistics', id: this.channelId });
      this.reportSubs(res.items?.[0]?.statistics);
    } catch { /* ignore */ }
  }

  fail(e) {
    if (e.reason === 'quotaExceeded' || e.reason === 'dailyLimitExceeded') {
      this.status('error', 'YouTube API quota used up for today. Raise the chat check interval.');
      this.later(() => this.findLive(), 30 * 60 * 1000);
      return;
    }
    if (e.status === 400 || e.status === 403) {
      this.status('error', e.message);
      return;
    }
    const ms = this.backoff();
    this.status('error', `${e.message}, retrying in ${Math.round(ms / 1000)}s`);
    this.later(() => this.start(), ms);
  }

  async findLive() {
    if (this.stopped) return;
    this.status('connecting', 'Waiting for a live stream...');
    try {
      let ids = [];
      const vid = parseVideoId(this.videoInput);
      if (vid) {
        ids = [vid];
      } else if (this.uploads) {
        const pl = await this.get('playlistItems', { part: 'contentDetails', playlistId: this.uploads, maxResults: 10 });
        ids = (pl.items || []).map((i) => i.contentDetails.videoId);
      } else {
        this.status('error', 'Enter your channel (@handle) or a live video link');
        return;
      }
      if (ids.length) {
        const v = await this.get('videos', { part: 'liveStreamingDetails,snippet', id: ids.join(',') });
        const live = (v.items || []).find((x) => x.liveStreamingDetails?.activeLiveChatId && !x.liveStreamingDetails.actualEndTime);
        if (live) {
          this.liveChatId = live.liveStreamingDetails.activeLiveChatId;
          this.pageToken = null;
          this.retry = 0;
          this.status('ok', `Reading chat: ${live.snippet?.title || live.id}`);
          this.poll(true);
          return;
        }
      }
    } catch (e) {
      return this.fail(e);
    }
    // not live yet: check again in a minute
    this.later(() => this.findLive(), 60000);
  }

  async poll(first = false) {
    if (this.stopped || !this.liveChatId) return;
    let wait = this.pollMs;
    try {
      const res = await this.get('liveChat/messages', {
        liveChatId: this.liveChatId,
        part: 'snippet,authorDetails',
        ...(this.pageToken ? { pageToken: this.pageToken } : {}),
      });
      this.pageToken = res.nextPageToken;
      wait = Math.max(this.pollMs, Number(res.pollingIntervalMillis) || 0);
      // The first page is chat history from before we connected: skip it.
      if (!first) for (const item of res.items || []) this.handleItem(item);
      if (res.offlineAt) {
        this.liveChatId = null;
        this.status('connecting', 'Stream ended. Waiting for the next one...');
        this.later(() => this.findLive(), 60000);
        return;
      }
    } catch (e) {
      if (['liveChatEnded', 'liveChatNotFound', 'liveChatDisabled'].includes(e.reason)) {
        this.liveChatId = null;
        this.later(() => this.findLive(), 60000);
        this.status('connecting', 'Chat ended. Waiting for the next stream...');
        return;
      }
      if (e.reason === 'quotaExceeded') return this.fail(e);
      if (e.status === 403) {
        this.status('error', `YouTube refused the chat request: ${e.message}`);
        return;
      }
      wait = this.backoff();
    }
    this.later(() => this.poll(false), wait);
  }

  handleItem(item) {
    const s = item.snippet || {};
    const a = item.authorDetails || {};
    const user = a.displayName || 'Someone';
    const base = { platform: 'YouTube', user };
    switch (s.type) {
      case 'textMessageEvent':
        this.emit({
          ...base, type: 'chat', login: a.channelId || user,
          message: s.textMessageDetails?.messageText ?? s.displayMessage ?? '',
          isBroadcaster: !!a.isChatOwner, isMod: !!a.isChatModerator, isSub: !!a.isChatSponsor, isVip: false,
        });
        break;
      case 'superChatEvent': {
        const d = s.superChatDetails || {};
        const value = Number(d.amountMicros) / 1e6;
        this.emit({ ...base, type: 'donation', source: 'Super Chat', amountValue: value, currency: d.currency, amount: formatMoney(value, d.currency), message: d.userComment || '' });
        break;
      }
      case 'superStickerEvent': {
        const d = s.superStickerDetails || {};
        const value = Number(d.amountMicros) / 1e6;
        this.emit({ ...base, type: 'donation', source: 'Super Sticker', amountValue: value, currency: d.currency, amount: formatMoney(value, d.currency), message: '' });
        break;
      }
      case 'newSponsorEvent':
        this.emit({ ...base, type: 'sub', kind: 'new', months: 1, tier: s.newSponsorDetails?.memberLevelName || '', message: '' });
        break;
      case 'memberMilestoneChatEvent': {
        const d = s.memberMilestoneChatDetails || {};
        this.emit({ ...base, type: 'sub', kind: 'resub', months: Number(d.memberMonth || 0), tier: d.memberLevelName || '', message: d.userComment || '' });
        break;
      }
      case 'membershipGiftingEvent': {
        const d = s.membershipGiftingDetails || {};
        this.emit({ ...base, type: 'sub', kind: 'community', count: Number(d.giftMembershipsCount || 1), tier: d.giftMembershipsLevelName || '' });
        break;
      }
      case 'giftMembershipReceivedEvent':
        this.emit({ ...base, type: 'sub', kind: 'gift', user: 'Someone', recipient: user, count: 1, fromCommunity: true });
        break;
      default:
    }
  }

  stop() {
    super.stop();
    clearInterval(this.subTimer);
  }
}

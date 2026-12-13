// Donation services.
//  * Streamlabs: Socket API (socket.io v2 / Engine.IO 3), spoken directly over a WebSocket.
//  * StreamElements: Astro WebSocket gateway, topic "channel.tips".

import { Connector, formatMoney } from './util.js';

export class StreamlabsDonations extends Connector {
  constructor(cfg, handlers) {
    super('Streamlabs', handlers);
    this.token = String(cfg.token || '').trim();
  }

  start() {
    if (!this.token) return this.status('error', 'No socket token set');
    this.connect();
  }

  connect() {
    if (this.stopped) return;
    this.status('connecting');
    const ws = new WebSocket(`wss://sockets.streamlabs.com/socket.io/?token=${encodeURIComponent(this.token)}&EIO=3&transport=websocket`);
    this.ws = ws;
    ws.onmessage = (e) => {
      const data = String(e.data);
      if (data[0] === '0') {
        // engine.io open packet: { sid, pingInterval, pingTimeout }
        const info = JSON.parse(data.slice(1));
        clearInterval(this.ping);
        this.ping = setInterval(() => ws.readyState === 1 && ws.send('2'), info.pingInterval || 25000);
      } else if (data === '40') {
        this.retry = 0;
        this.status('ok', 'Listening for donations');
      } else if (data.startsWith('44')) {
        this.status('error', 'Streamlabs rejected the socket token');
      } else if (data.startsWith('42')) {
        try {
          const [name, payload] = JSON.parse(data.slice(2));
          if (name === 'event') this.handleEvent(payload);
        } catch { /* ignore malformed */ }
      }
    };
    ws.onclose = () => {
      clearInterval(this.ping);
      if (this.ws !== ws || this.stopped) return;
      const ms = this.backoff();
      this.status('error', `Disconnected, retrying in ${Math.round(ms / 1000)}s`);
      this.later(() => this.connect(), ms);
    };
  }

  handleEvent(ev) {
    // Only Streamlabs' own donations; Twitch/YouTube alerts come from those connectors.
    if (ev?.type !== 'donation' || (ev.for && ev.for !== 'streamlabs')) return;
    for (const d of ev.message || []) {
      const value = Number(d.amount);
      this.emit({
        type: 'donation', platform: 'Streamlabs', source: 'Streamlabs',
        user: d.name || d.from || 'Someone', amountValue: value, currency: d.currency,
        amount: formatMoney(value, d.currency), message: d.message || '',
      });
    }
  }

  stop() {
    super.stop();
    clearInterval(this.ping);
    if (this.ws) { const ws = this.ws; this.ws = null; try { ws.close(); } catch { /* ignore */ } }
  }
}

function jwtChannel(token) {
  try {
    const payload = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    return payload.channel || payload.channel_id || '';
  } catch {
    return '';
  }
}

export class StreamElementsDonations extends Connector {
  constructor(cfg, handlers) {
    super('StreamElements', handlers);
    this.token = String(cfg.token || '').trim();
    this.seen = new Set();
  }

  start() {
    if (!this.token) return this.status('error', 'No JWT token set');
    this.connect();
  }

  connect(reconnectToken) {
    if (this.stopped) return;
    this.status('connecting');
    const url = `wss://astro.streamelements.com/${reconnectToken ? `?reconnect_token=${encodeURIComponent(reconnectToken)}` : ''}`;
    const prev = this.ws;
    if (prev) { prev.onclose = null; try { prev.close(); } catch { /* ignore */ } }
    const ws = new WebSocket(url);
    this.ws = ws;
    ws.onopen = () => {
      const room = jwtChannel(this.token);
      ws.send(JSON.stringify({
        type: 'subscribe',
        nonce: `morshu-${Date.now()}`,
        data: { topic: 'channel.tips', ...(room ? { room } : {}), token: this.token, token_type: 'jwt' },
      }));
    };
    ws.onmessage = (e) => {
      let msg;
      try { msg = JSON.parse(e.data); } catch { return; }
      if (msg.type === 'welcome' && msg.data?.reconnect_token) this.reconnectToken = msg.data.reconnect_token;
      if (msg.type === 'response') {
        if (msg.error) this.status('error', `StreamElements: ${msg.data?.message || msg.error}`);
        else { this.retry = 0; this.status('ok', 'Listening for tips'); }
      } else if (msg.type === 'reconnect') {
        this.connect(msg.data?.reconnect_token || this.reconnectToken);
      } else if (msg.type === 'message' && msg.topic === 'channel.tips') {
        this.handleTip(msg);
      }
    };
    ws.onclose = () => {
      if (this.ws !== ws || this.stopped) return;
      const ms = this.backoff();
      this.status('error', `Disconnected, retrying in ${Math.round(ms / 1000)}s`);
      this.later(() => this.connect(this.reconnectToken), ms);
    };
  }

  handleTip(msg) {
    const d = msg.data || {};
    const id = d._id || msg.id;
    if (id && this.seen.has(id)) return;
    if (id) this.seen.add(id);
    if (d.approved && d.approved !== 'allowed') return;
    if (d.status && d.status !== 'success') return;
    const don = d.donation || d;
    const value = Number(don.amount);
    this.emit({
      type: 'donation', platform: 'StreamElements', source: 'StreamElements',
      user: don.user?.username || don.username || don.name || 'Someone',
      amountValue: value, currency: don.currency, amount: formatMoney(value, don.currency),
      message: don.message || '',
    });
  }

  stop() {
    super.stop();
    if (this.ws) { const ws = this.ws; this.ws = null; try { ws.close(); } catch { /* ignore */ } }
  }
}

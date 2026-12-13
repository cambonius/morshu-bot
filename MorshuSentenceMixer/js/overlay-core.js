// Wires the engine, stage, speaker, event router and platform connectors together.
// Used by both overlay.html (the OBS browser source) and the setup page's preview.

import { MorshuVoice } from './engine/audio.js';
import { Stage } from './stage.js';
import { Speaker } from './speaker.js';
import { EventRouter } from './events.js';
import { TwitchIrc } from './connectors/twitch-irc.js';
import { TwitchEventSub } from './connectors/twitch-eventsub.js';
import { YouTubeLive } from './connectors/youtube.js';
import { StreamlabsDonations, StreamElementsDonations } from './connectors/donations.js';

export const ASSETS_BASE = new URL('../assets/', import.meta.url);

export class MorshuOverlay {
  constructor(container, { persist = true, onLog, onStatus, onSpeakerStatus, onSpeakerState, onAudioBlocked } = {}) {
    this.voice = new MorshuVoice();
    this.stage = new Stage(container, ASSETS_BASE);
    this.speaker = new Speaker(this.voice, this.stage, { onStatus: onSpeakerStatus, onState: onSpeakerState, onAudioBlocked });
    this.log = onLog || ((m) => console.log('[morshu]', m));
    this.onStatus = onStatus || ((name, state, detail) => console.log(`[morshu] ${name}: ${state} ${detail}`));
    this.router = new EventRouter({ speaker: this.speaker, log: this.log, persist });
    this.connectors = [];
    this.cfg = null;
  }

  async load() {
    await Promise.all([this.voice.load(ASSETS_BASE), this.stage.load()]);
  }

  setConfig(cfg) {
    this.cfg = cfg;
    this.stage.applyConfig(cfg);
    this.speaker.setConfig(cfg);
    this.router.setConfig(cfg);
  }

  /** Feed a normalized event (from connectors or the setup page's simulators). */
  handleEvent(evt) {
    this.router.handle(evt);
  }

  startConnections() {
    this.stopConnections();
    const cfg = this.cfg;
    const handlers = {
      onEvent: (evt) => this.handleEvent(evt),
      onStatus: this.onStatus,
      log: this.log,
    };
    if (cfg.twitch.enabled && cfg.twitch.channel) {
      this.connectors.push(new TwitchIrc(cfg.twitch, handlers));
      if (cfg.twitch.token) this.connectors.push(new TwitchEventSub(cfg.twitch, handlers));
    }
    if (cfg.youtube.enabled && cfg.youtube.apiKey) {
      const wantSubs = cfg.events.goal.milestones.some((m) => m.metric === 'ytSubscribers');
      this.connectors.push(new YouTubeLive(cfg.youtube, handlers, { wantSubscriberCount: wantSubs }));
    }
    if (cfg.streamlabs.enabled && cfg.streamlabs.token) this.connectors.push(new StreamlabsDonations(cfg.streamlabs, handlers));
    if (cfg.streamelements.enabled && cfg.streamelements.token) this.connectors.push(new StreamElementsDonations(cfg.streamelements, handlers));
    this.connectors.forEach((c) => c.start());
    this.router.start();
  }

  stopConnections() {
    this.connectors.forEach((c) => c.stop());
    this.connectors = [];
    this.router.stop();
  }
}

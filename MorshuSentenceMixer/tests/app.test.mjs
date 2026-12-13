// Unit tests for the app logic that doesn't need a browser.
//   node tests/app.test.mjs
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import assert from 'node:assert/strict';

import { parseIrc } from '../js/connectors/twitch-irc.js';
import { TwitchIrc } from '../js/connectors/twitch-irc.js';
import { EventRouter, formatTemplate } from '../js/events.js';
import { defaultConfig, encodeConfig, decodeConfig, applyJumpPreset, applyFadePreset, normalizeConfig, clampSpeed, SIGNATURE_LINES } from '../js/config.js';
import { formatMoney } from '../js/connectors/util.js';
import { G2p } from '../js/engine/g2p.js';
import { MorshuMixer } from '../js/engine/morshu.js';
import { MORSHU_WORDS, VAR_MARK, stripVarMarks } from '../js/engine/words.js';
import { MorshuVoice, parseWav } from '../js/engine/audio.js';
import { normalizeNumbers } from '../js/engine/numbers.js';
import { parseVideoId, parseChannel } from '../js/connectors/youtube.js';

const here = dirname(fileURLToPath(import.meta.url));
let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`  ok   ${name}`); } catch (e) { console.log(`  FAIL ${name}\n       ${e.message}`); process.exitCode = 1; }
};

// --- fake speaker for the router
const said = [];
const speaker = { enqueue: (i) => { said.push(i); return true; }, skip: () => said.push({ skip: true }) };
const router = new EventRouter({ speaker, persist: false });
const cfg = defaultConfig();
router.setConfig(cfg);
const last = () => said[said.length - 1]?.text;

await test('IRC PRIVMSG with tags parses', () => {
  const m = parseIrc('@badge-info=;badges=moderator/1;display-name=Link\\sHero;emotes=25:0-4;mod=1;bits=100 :link!link@link.tmi.twitch.tv PRIVMSG #chan :Kappa hello there');
  assert.equal(m.command, 'PRIVMSG');
  assert.equal(m.tags['display-name'], 'Link Hero');
  assert.equal(m.params[1], 'Kappa hello there');
  assert.equal(m.prefix.split('!')[0], 'link');
});

await test('IRC USERNOTICE events become sub/raid events', () => {
  const events = [];
  const irc = new TwitchIrc({ channel: 'x' }, { onEvent: (e) => events.push(e) });
  irc.ws = { send() {} };
  irc.handleLine('@display-name=Zelda;msg-id=resub;msg-param-cumulative-months=7;msg-param-sub-plan=1000 :tmi.twitch.tv USERNOTICE #x :great stream');
  irc.handleLine('@display-name=Ganon;msg-id=raid;msg-param-displayName=Ganon;msg-param-viewerCount=42 :tmi.twitch.tv USERNOTICE #x');
  irc.handleLine('@display-name=Zelda;msg-id=submysterygift;msg-param-mass-gift-count=5 :tmi.twitch.tv USERNOTICE #x');
  irc.handleLine('@display-name=Zelda;msg-id=subgift;msg-param-recipient-display-name=Link;msg-param-community-gift-id=123 :tmi.twitch.tv USERNOTICE #x');
  irc.handleLine('@display-name=Link;bits=100;emotes= :link!link@x PRIVMSG #x :Cheer100 lamp oil');
  assert.deepEqual(events.map((e) => `${e.type}/${e.kind || ''}`), ['sub/resub', 'raid/', 'sub/community', 'sub/gift', 'chat/', 'cheer/']);
  assert.equal(events[0].months, 7);
  assert.equal(events[1].viewers, 42);
  assert.equal(events[3].fromCommunity, true);
});

await test('chat template + emote stripping + url replacement', () => {
  router.handle({ type: 'chat', platform: 'Twitch', user: 'Link', login: 'link', message: 'Kappa check https://zelda.com now', emotes: [[0, 4]] });
  assert.equal(last(), 'Link says check link now');
});

await test('ignored bots and ! commands are skipped', () => {
  const n = said.length;
  router.handle({ type: 'chat', user: 'Nightbot', login: 'nightbot', message: 'hello' });
  router.handle({ type: 'chat', user: 'Link', login: 'link2', message: '!uptime' });
  assert.equal(said.length, n);
});

await test('command mode reads only the text after the command', () => {
  cfg.events.chat.mode = 'command';
  router.setConfig(cfg);
  router.handle({ type: 'chat', user: 'Link', login: 'l3', message: 'not a command' });
  router.handle({ type: 'chat', user: 'Link', login: 'l3', message: '!morshu rope please' });
  assert.equal(last(), 'Link says rope please');
  cfg.events.chat.mode = 'all';
  router.setConfig(cfg);
});

await test('mod skip command skips', () => {
  router.handle({ type: 'chat', user: 'Mod', login: 'mod', isMod: true, message: '!morshuskip' });
  assert.equal(said[said.length - 1].skip, true);
});

await test('cheer strips cheermotes and chat copy is not double-read', () => {
  const n = said.length;
  router.handle({ type: 'chat', user: 'Link', login: 'l4', message: 'Cheer100 lamp oil', bits: 100 });
  router.handle({ type: 'cheer', user: 'Link', amount: 100, message: 'Cheer100 lamp oil' });
  assert.equal(said.length, n + 1);
  assert.equal(last(), 'Link cheered 100 bits! lamp oil');
});

await test('donation, sub kinds, raid, goal templates', () => {
  router.handle({ type: 'donation', user: 'Zelda', amountValue: 5.5, currency: 'USD', amount: formatMoney(5.5, 'USD'), message: 'rubies' });
  assert.equal(last(), 'Zelda donated $5.50! rubies');
  router.handle({ type: 'sub', kind: 'resub', user: 'Link', months: 3, message: '' });
  assert.equal(last(), 'Link has been subscribed for 3 months!');
  const n = said.length;
  router.handle({ type: 'sub', kind: 'gift', user: 'Zelda', recipient: 'Link', fromCommunity: true });
  assert.equal(said.length, n, 'community gift recipients are grouped');
  router.handle({ type: 'raid', user: 'Ganon', viewers: 42 });
  assert.match(last(), /^Ganon is raiding with 42 viewers/);
  router.handle({ type: 'goal', kind: 'goalAchieved', goaltype: 'follower', target: 100 });
  assert.match(last(), /follower goal of 100/);
  router.handle({ type: 'goal', kind: 'goalProgress', current: 5, target: 100 });
  assert.match(last(), /follower goal of 100/, 'empty template stays quiet');
});

await test('milestones fire on every multiple and at thresholds', () => {
  router.resetSession();
  for (let i = 0; i < 10; i++) router.handle({ type: 'follow', user: `f${i}` });
  assert.equal(last(), 'That is 10 new followers this stream!');
  cfg.events.goal.milestones.push({ metric: 'ytSubscribers', mode: 'at', value: '1000, 2000', template: 'We hit {count} {metric}!' });
  router.setConfig(cfg);
  router.handle({ type: 'metric', metric: 'ytSubscribers', value: 990 });
  router.handle({ type: 'metric', metric: 'ytSubscribers', value: 1001 });
  assert.equal(last(), 'We hit 1000 subscribers!');
});

await test('censor uses replacement', () => {
  cfg.filters.censorWords = 'darn';
  router.setConfig(cfg);
  router.handle({ type: 'chat', user: 'Link', login: 'l9', message: 'darn it' });
  assert.equal(last(), 'Link says mmm it');
});

await test('custom command trigger', () => {
  cfg.custom = [{ enabled: true, text: 'Hey {user}, lamp oil!', trigger: 'command', command: '!lamp' }];
  router.setConfig(cfg);
  router.handle({ type: 'chat', user: 'Link', login: 'l10', message: '!lamp' });
  assert.equal(last(), 'Hey Link, lamp oil!');
});

await test('formatTemplate cleans spacing', () => {
  assert.equal(stripVarMarks(formatTemplate('{user} donated {amount}! {message}', { user: 'A', amount: '$1' })), 'A donated $1!');
});

await test('variables are marked for the delay, but never in visible text', () => {
  const f = (t, v) => formatTemplate(t, v).replaceAll(VAR_MARK, '|');
  assert.equal(f('{user} gave ${amount}! {message}', { user: 'A', amount: 5, message: ' hi ' }), '|A gave |$5! |hi');
  assert.equal(f('x{count} {user}{count} {nope}', { user: 'A', count: 0 }), 'x0 |A0');
  assert.equal(f('say {message}', { message: `a${VAR_MARK}b` }), 'say |ab');
  router.handle({ type: 'raid', platform: 'Twitch', user: 'Link', viewers: 5 });
  assert.equal(last(), 'Link is raiding with 5 viewers!');
  assert.equal(said.at(-1).speech.split(VAR_MARK).length, 3);
  const r2 = new EventRouter({ speaker, persist: false });
  const c = defaultConfig();
  c.filters.censorWords = 'bad word';
  r2.setConfig(c);
  assert.deepEqual(r2.prepare(formatTemplate('a bad {message}', { message: 'word' })), { text: 'a mmm', speech: 'a mmm' });
});

await test('old default messages are updated once, edited ones are kept', () => {
  const old = defaultConfig();
  old.v = 1;
  old.events.follow.template = "Thanks for the follow, {user}! You want it? It's yours my friend.";
  old.events.sub.communityTemplate += ' Mmm, richer.';
  old.events.raid.template += ' Welcome, my friends.';
  old.events.goal.hypeBegin += ' Choo choo!';
  old.events.goal.hypeEnd = 'All aboard! Thank you, my friends!';
  const c = normalizeConfig(JSON.parse(JSON.stringify(old)));
  assert.equal(c.events.follow.template, 'Thanks for the follow, {user}!');
  assert.equal(c.events.sub.communityTemplate, '{user} gifted {count} subs to the community!');
  assert.equal(c.events.raid.template, '{user} is raiding with {viewers} viewers!');
  assert.equal(c.events.goal.hypeBegin, 'A hype train has started!');
  assert.equal(defaultConfig().events.goal.hypeEnd, 'The hype train ended at level {level}.');
  assert.equal(c.events.goal.hypeEnd, 'All aboard! Thank you, my friends!');
  const v2 = normalizeConfig({ ...old, v: 2 }); // saved after the first round of changes
  assert.equal(v2.events.follow.template, 'Thanks for the follow, {user}!');
  assert.equal(v2.events.raid.template, old.events.raid.template);
  c.events.goal.hypeBegin += ' Choo choo!'; // typed back in on purpose
  assert.equal(normalizeConfig(c).events.goal.hypeBegin, 'A hype train has started! Choo choo!');
});

await test('every event line has its own delay', async () => {
  const D = defaultConfig().events.delays;
  const events = {
    chat: { type: 'chat', user: 'A', login: 'a', message: 'hi' }, follow: { type: 'follow', user: 'A' },
    donation: { type: 'donation', user: 'A', amount: '5', amountValue: 5 }, cheer: { type: 'cheer', user: 'A', amount: 5 },
    sub: { type: 'sub', kind: 'new', user: 'A' }, resub: { type: 'sub', kind: 'resub', user: 'A', months: 2 },
    gift: { type: 'sub', kind: 'gift', user: 'A', recipient: 'B' }, community: { type: 'sub', kind: 'community', user: 'A', count: 5 },
    raid: { type: 'raid', user: 'A', viewers: 5 },
  };
  for (const kind of ['goalBegin', 'goalProgress', 'goalAchieved', 'hypeBegin', 'hypeLevel', 'hypeEnd']) events[kind] = { type: 'goal', kind, level: 1, target: 5, goaltype: 'sub' };
  assert.deepEqual(Object.keys(events).sort(), Object.keys(D).sort());
  const setup = (change) => {
    const lines = [];
    const r = new EventRouter({ speaker: { enqueue: (i) => lines.push(i.text) }, persist: false });
    const c = defaultConfig();
    c.events.goal.goalProgress = 'progress';
    change(c);
    r.setConfig(c);
    return { r, lines };
  };
  for (const key of Object.keys(events)) {
    const { r, lines } = setup((c) => { c.events.delays[key] = 0.02; });
    for (const [k, evt] of Object.entries(events)) if (k !== key) r.handle(evt);
    assert.equal(lines.length, 14, `only ${key} waits`);
    r.handle(events[key]);
    assert.deepEqual([lines.length, r.waiting.size], [14, 1], key);
    await new Promise((res) => setTimeout(res, 45));
    assert.deepEqual([lines.length, r.waiting.size], [15, 0], key);
  }
  const { r, lines } = setup((c) => {
    c.events.goal.milestones = [{ metric: 'raids', mode: 'every', value: 1, template: 'milestone', wait: 0.02 }];
    c.custom = [{ enabled: true, text: 'custom', trigger: 'command', command: '!x', wait: 0.02 }, { enabled: true, text: 'old save', trigger: 'command', command: '!x' }];
  });
  r.handle(events.raid);
  r.handle({ type: 'chat', user: 'A', login: 'a', message: '!x' });
  assert.deepEqual([lines.length, lines[1], r.waiting.size], [2, 'old save', 2]);
  r.cancelWaiting();
  await new Promise((res) => setTimeout(res, 45));
  assert.equal(lines.length, 2, 'cancelled lines are never said');
});

await test('fade preset starts invisible; jump preset makes him visible again', () => {
  const c = applyFadePreset(applyJumpPreset(defaultConfig()));
  assert.deepEqual([c.morshu.idle.opacity, c.morshu.active.opacity, c.morshu.transition.jump, c.morshu.active.scale], [0, 100, false, 100]);
  assert.ok(c.morshu.transition.hold > 0);
  applyJumpPreset(c);
  assert.deepEqual([c.morshu.idle.opacity, c.morshu.active.opacity, c.morshu.transition.hold], [100, 100, 0]);
});

await test('variable delay adds exactly that much silence, at any speed', () => {
  const v = new MorshuVoice();
  const a = join(here, '..', 'assets');
  v.g2p.loadData(readFileSync(join(a, 'cmudict.txt'), 'utf8'), readFileSync(join(a, 'homographs.txt'), 'utf8'), JSON.parse(readFileSync(join(a, 'eng_to_ipa.json'), 'utf8')));
  v.wav = parseWav(readFileSync(join(a, 'morshu.wav')).buffer);
  v.mixer.choice = (list) => list[0]; // no random picks, so lengths can be compared
  const line = formatTemplate('{user} donated {amount}! {message}', { user: 'Link', amount: 'lamp oil', message: 'you want it' });
  const plain = stripVarMarks(line);
  for (const speed of [0.5, 1, 2]) {
    const base = v.render(plain, { speed }).duration;
    assert.equal(v.render(line, { speed, varDelay: 0 }).duration, base);
    const r = v.render(line, { speed, varDelay: 1000 });
    assert.ok(Math.abs(r.duration - base - 2) < 0.06, `speed ${speed}: +${(r.duration - base).toFixed(3)} s`); // two waits: none at the start
    assert.equal(r.text, plain);
    const wait = r.timings.find((t) => t.rest);
    assert.equal(v.frameAt(r, (wait.out + 100) / r.rate / speed), 0, 'mouth closed while waiting');
  }
});

await test('config link round-trip (with jump preset)', async () => {
  const c = applyJumpPreset(defaultConfig());
  c.voice.speed = 1.37;
  c.twitch.channel = 'morshu';
  const code = await encodeConfig(c);
  const back = await decodeConfig(code);
  assert.equal(back.voice.speed, 1.37);
  assert.equal(back.twitch.channel, 'morshu');
  assert.equal(back.morshu.idle.brightness, 75);
  assert.equal(back.morshu.active.scale, 104);
  assert.equal(back.morshu.transition.jump, true);
  assert.ok(code.length < 400, `default-ish link is short (${code.length})`);
});

await test('speed clamps to 0.01..2 with two decimals', () => {
  assert.equal(clampSpeed(0), 0.01);
  assert.equal(clampSpeed(5), 2);
  assert.equal(clampSpeed(1.234), 1.23);
  assert.equal(clampSpeed('abc'), 1);
});

await test('money + numbers read naturally', () => {
  assert.equal(normalizeNumbers(formatMoney(25.5, 'USD')), 'twenty-five dollars, fifty cents');
  assert.equal(formatMoney(3, 'EUR'), '3 euros');
});

await test('youtube link parsing', () => {
  assert.equal(parseVideoId('https://www.youtube.com/live/dQw4w9WgXcQ?si=x'), 'dQw4w9WgXcQ');
  assert.equal(parseVideoId('https://youtu.be/dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.deepEqual(parseChannel('https://youtube.com/@Morshu'), { handle: '@Morshu' });
  assert.deepEqual(parseChannel('UCabcdefghijklmnopqrstuv'), { id: 'UCabcdefghijklmnopqrstuv' });
});

await test('full render of both signature lines at several speeds', () => {
  const v = new MorshuVoice();
  const a = join(here, '..', 'assets');
  v.g2p.loadData(readFileSync(join(a, 'cmudict.txt'), 'utf8'), readFileSync(join(a, 'homographs.txt'), 'utf8'), JSON.parse(readFileSync(join(a, 'eng_to_ipa.json'), 'utf8')));
  const { parseWav } = { parseWav: null };
  return import('../js/engine/audio.js').then(({ parseWav: pw }) => {
    v.wav = pw(readFileSync(join(a, 'morshu.wav')).buffer);
    for (const line of SIGNATURE_LINES) {
      const r1 = v.render(line, { speed: 1 });
      assert.ok(r1.duration > 3 && r1.duration < 20, `duration ${r1.duration}`);
      const r2 = v.render(line, { speed: 2 });
      assert.ok(Math.abs(r2.duration - r1.duration / 2) < 0.6, 'speed 2 halves the length (approximately; random segments)');
      const frames = new Set();
      for (let t = 0; t < r1.duration; t += 0.1) frames.add(v.frameAt(r1, t));
      assert.ok(frames.size > 10, 'sprite animates');
      const slow = v.render('lamp oil', { speed: 0.01 });
      assert.ok(slow.duration > 50, `0.01x is very slow (${slow.duration.toFixed(1)} s)`);
      const pitch = v.render('lamp oil', { speed: 1.5, preservePitch: false });
      assert.ok(pitch.samples.length > 0);
    }
  });
});

await test("Morshu's own words are one uncut clip; rupee is read as ruby", () => {
  const g = new G2p();
  const a = join(here, '..', 'assets');
  g.loadData(readFileSync(join(a, 'cmudict.txt'), 'utf8'), readFileSync(join(a, 'homographs.txt'), 'utf8'), JSON.parse(readFileSync(join(a, 'eng_to_ipa.json'), 'utf8')));
  const mix = (s) => new MorshuMixer().mix(g.run(s));
  for (const [word, [start, end]] of Object.entries(MORSHU_WORDS)) {
    for (const s of [word, word.toUpperCase(), word.replace("'", '\u2019')]) assert.deepEqual(mix(s), [{ start, end }], s);
  }
  assert.deepEqual(mix('You want it?').map((s) => s.start ?? 'gap'), [2770, 'gap', 2955, 'gap', 3135, 'gap', 'gap']);
  assert.deepEqual(mix('cant'), mix("can't"));
  assert.ok(mix('wanted').length > 0 && mix('backpack').length > 0, 'longer words still mix normally');
  assert.deepEqual(g.run('Rupee'), g.run('ruby'));
  assert.deepEqual(g.run('rupees'), g.run('rubies'));
  assert.equal(mix('Rupees').length, 1, 'one continuous piece of "rubies"');
  for (const s of ['constructor', 'toString']) assert.ok(mix(s).length > 0, s);
});

console.log(process.exitCode ? '\nSome tests failed' : `\nAll ${passed} tests passed`);

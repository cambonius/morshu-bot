// Compares the JS port against reference output from the original Python MorshuTalk.
//   python tests/make_reference.py && node tests/parity.test.mjs
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { G2p, BREAK, options } from '../js/engine/g2p.js';
import { MorshuMixer } from '../js/engine/morshu.js';
import { parseWav, timeStretch } from '../js/engine/audio.js';

const here = dirname(fileURLToPath(import.meta.url));
const assets = join(here, '..', 'assets');
const ref = JSON.parse(readFileSync(join(here, 'reference.json'), 'utf8'));
const phonemeSet = new Set(ref[0].g2p_phoneme_set);

const g2p = new G2p();
g2p.loadData(
  readFileSync(join(assets, 'cmudict.txt'), 'utf8'),
  readFileSync(join(assets, 'homographs.txt'), 'utf8'),
  JSON.parse(readFileSync(join(assets, 'eng_to_ipa.json'), 'utf8')),
);

// Python token -> JS token
const conv = (p) => {
  if (phonemeSet.has(p)) return p.replace(/[012]$/, '');
  if (/[a-z]/i.test(p) || /^[A-Z<>\-,.?]*0$/.test(p)) return BREAK; // NRL non-phoneme (e.g. "0", "<->0")
  return p;
};
const show = (t) => t.map((x) => (x === BREAK ? '|' : x === ' ' ? '_' : x)).join(' ');

let failures = 0;
const fail = (msg) => { failures++; console.log('  FAIL', msg); };

// 1. Mixer parity: feed Python's phonemes through the JS mixer
console.log('Mixer parity (segment selection, random pinned):');
for (const r of ref) {
  const mixer = new MorshuMixer({ random: () => 0 });
  const tokens = r.phonemes.map(conv);
  const segs = mixer.mix(tokens);
  const starts = segs.map((s) => (s.silence !== undefined ? -1 : s.start));
  const ok = JSON.stringify(starts) === JSON.stringify(r.morshu_starts);
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${r.text.slice(0, 60)}`);
  if (!ok) {
    failures++;
    console.log('    py:', r.morshu_starts.join(','));
    console.log('    js:', starts.join(','));
  }
}

// 2. G2P parity in faithful mode (homographs excluded: Python uses an NLTK POS tagger)
console.log('\nG2P parity (NRL_FAITHFUL = true):');
options.NRL_FAITHFUL = true;
for (const r of ref) {
  const js = g2p.run(r.text);
  const py = r.phonemes.map(conv);
  const ok = show(js) === show(py);
  console.log(`  ${ok ? 'ok  ' : 'DIFF'} ${r.text.slice(0, 60)}`);
  if (!ok) {
    console.log('    py:', show(py));
    console.log('    js:', show(js));
  }
}
options.NRL_FAITHFUL = false;

// 3. Audio sanity
const wav = parseWav(readFileSync(join(assets, 'morshu.wav')).buffer);
if (wav.rate !== 18900) fail(`wav rate ${wav.rate}`);
const st = timeStretch(wav.samples.subarray(0, 18900 * 3), 1.5, wav.rate);
if (Math.abs(st.length - (18900 * 3) / 1.5) > 2) fail(`stretch length ${st.length}`);
const slow = timeStretch(wav.samples.subarray(0, 18900), 0.5, wav.rate);
if (Math.abs(slow.length - 18900 * 2) > 2) fail(`slow stretch length ${slow.length}`);
let rmsIn = 0; let rmsOut = 0;
for (const v of wav.samples.subarray(0, 18900 * 3)) rmsIn += v * v;
for (const v of st) rmsOut += v * v;
rmsIn = Math.sqrt(rmsIn / (18900 * 3)); rmsOut = Math.sqrt(rmsOut / st.length);
console.log(`\nWSOLA rms in ${rmsIn.toFixed(4)} out ${rmsOut.toFixed(4)}`);
if (Math.abs(rmsOut / rmsIn - 1) > 0.2) fail('stretch changed loudness a lot');

console.log(failures ? `\n${failures} failure(s)` : '\nAll mixer checks passed');
process.exit(failures ? 1 : 0);

// Port of MorshuTalk's morshu.py: stitches together the pieces of Morshu's two
// lines of dialogue where he says each phoneme. No synthetic voice is involved;
// every sample in the output comes straight from morshu.wav.

import { isPhoneme } from './g2p.js';
import { MORSHU_WORDS, VAR_MARK, WORD_MARK } from './words.js';

// [phoneme, end time (ms) in morshu.wav, priority] — copied verbatim from morshu.py
// (typos in comments are intentional, as in the original)
export const MORSHU_REC = [
  ['', 160, 0], ['L', 250, 2], ['AE', 348, 2], ['M', 420, 2], ['P', 510, 1], // lamp
  ['OY', 700, 2], ['L', 835, 1], ['', 1090, 0], // oil
  ['R', 1180, 2], ['OW', 1300, 2], ['', 1390, 0], ['P', 1490, 2], ['', 1850, 0], // rope
  ['B', 1895, 2], ['AA', 2090, 2], ['M', 2235, 2], ['Z', 2390, 2], // bombs
  ['', 2780, 0], ['Y', 2840, 2], ['UW', 2960, 2], // you
  ['W', 3030, 2], ['AA', 3110, 2], ['N', 3150, 1], ['IH', 3240, 2], ['T', 3370, 2], ['', 3810, 0], // won it
  ['IH', 3960, 2], ['T', 4070, 2], ['Y', 4260, 2], ['UH', 4400, 2], ['R', 4510, 2], ['Z', 4600, 2], // it yours
  ['M', 4675, 2], ['AY', 4810, 2], ['', 4885, 0], // my
  ['F', 4930, 2], ['R', 4980, 2], ['EH', 5100, 2], ['N', 5240, 2], ['D', 5300, 2], ['', 5520, 0], // friend
  ['AE', 5630, 2], ['Z', 5740, 2], ['L', 5870, 2], ['AO', 6000, 2], ['NG', 6140, 2], // as long
  ['AE', 6170, 1], ['Z', 6265, 2], ['Y', 6300, 2], ['UW', 6380, 2], // as you
  ['HH', 6450, 2], ['AE', 6510, 1], ['V', 6580, 2], // have
  ['IH', 6640, 2], ['N', 6670, 2], ['AH', 6747, 2], ['F', 6855, 2], // enough
  ['R', 6960, 2], ['UW', 7060, 2], ['B', 7170, 1], ['IY', 7340, 2], ['Z', 7520, 2], ['', 8236, 0], // rubies

  ['S', 8407, 2], ['AA', 8495, 2], ['R', 8570, 2], ['IY', 8630, 1], // sorry
  ['L', 8740, 2], ['IH', 8811, 2], ['NG', 8942, 2], ['K', 9014, 2], ['', 9251, 0], // link
  ['AY', 9384, 2], ['', 9467, 0], ['K', 9512, 2], ['AE', 9640, 2], ['N', 9716, 2], ['', 9844, 0], // i can
  ['G', 9894, 2], ['IH', 9985, 2], ['V', 10060, 2], ['', 10149, 0], // give
  ['K', 10256, 2], ['R', 10297, 2], ['EH', 10383, 2], ['IH', 10482, 1], ['', 10564, 0], ['T', 10617, 2], // cre-it
  ['', 10962, 0], ['K', 11019, 2], ['AH', 11100, 2], ['M', 11229, 2], ['B', 11246, 2], ['AE', 11369, 2], // come ba-
  ['', 11511, 0], ['W', 11590, 2], ['EH', 11622, 1], ['N', 11705, 2], // when
  ['Y', 11755, 2], ['UH', 11808, 2], ['R', 11864, 2], ['AH', 11959, 2], // you're a
  ['L', 12095, 2], ['IH', 12202, 2], ['L', 12386, 2], // lil
  ['', 12596, 0], ['M', 12748, 2], ['M', 12888, 2], ['M', 13037, 2], ['M', 13196, 2], ['', 13426, 0], // MMMM
  ['R', 13494, 2], ['IH', 13589, 2], ['', 13632, 0], ['CH', 13773, 2], ['ER', 13991, 2], ['', 13992, 0], // richer
];
const REC_P = MORSHU_REC.map((r) => r[0]);
const REC_T = MORSHU_REC.map((r) => r[1]);
const REC_PRI = MORSHU_REC.map((r) => r[2]);
const N = MORSHU_REC.length;
// Python's negative indexing: rec[-1] is the last entry
const recT = (i) => REC_T[(i + N) % N];

// Substitutes for phonemes Morshu never says
export const SIMILAR_PHONEMES = {
  AW: ['AE', 'UW'],
  DH: ['D'],
  EY: ['EH', 'IY'],
  JH: ['CH'],
  SH: ['CH'],
  TH: ['D'],
  ZH: ['CH'],
};

const hasVowel = (p) => /[AEIOU]/.test(p);

export const SEGMENT_SILENCE = -1;

/**
 * Turns phoneme tokens into a "cut list" of pieces of morshu.wav.
 * The result is a list of segments: { start, end } in morshu.wav milliseconds,
 * or { silence: ms }. Rendering to samples happens in audio.js.
 */
export class MorshuMixer {
  constructor({ random = Math.random } = {}) {
    this.random = random;
    this.stopChars = '.,?!:;()\n';
    this.spaceLength = 20;
    this.stopLength = 100;
    this.usePhonemePriority = true;
  }

  choice(arr) {
    return arr[Math.floor(this.random() * arr.length)];
  }

  static substituteSimilarPhonemes(phonemes) {
    const out = [];
    for (let p of phonemes) {
      if (/[012]$/.test(p)) p = p.slice(0, -1);
      if (SIMILAR_PHONEMES[p]) out.push(...SIMILAR_PHONEMES[p]);
      else out.push(p);
    }
    return out;
  }

  static getPhonemeSequenceOccurrences(phonemes) {
    const occ = [];
    const len = phonemes.length;
    for (let i = 0; i < N - len; i++) {
      let ok = true;
      for (let j = 0; j < len; j++) {
        if (REC_P[i + j] !== phonemes[j]) { ok = false; break; }
      }
      if (ok) occ.push([recT(i - 1), REC_T[i + len - 1]]);
    }
    return occ;
  }

  getBestSingle(phoneme, preceding = '', succeeding = '') {
    let best = [];
    let highest = 0;
    let found = false;
    for (let i = 0; i < N; i++) {
      if (REC_P[i] !== phoneme) continue;
      found = true;
      const mp = REC_P[(i - 1 + N) % N];
      let priority = this.usePhonemePriority ? REC_PRI[i] : 0;
      if (mp === preceding) priority += 10;
      else if (hasVowel(mp) && hasVowel(preceding)) priority += 5;

      const ms = REC_P[i + 1] ?? '';
      if (ms === succeeding) priority += 10;
      else if (hasVowel(ms) && hasVowel(succeeding)) priority += 1;

      if (priority < highest) continue;
      if (priority > highest) { highest = priority; best = []; }
      best.push(i);
    }
    if (!found) return null;
    const idx = this.choice(best);
    return { start: recT(idx - 1), end: REC_T[idx] };
  }

  appendBestSegment(out, phonemes) {
    phonemes = MorshuMixer.substituteSimilarPhonemes(phonemes);
    if (phonemes.length === 1) {
      const seg = this.getBestSingle(phonemes[0]);
      if (seg) out.push(seg);
      return;
    }
    let preceding = '';
    while (phonemes.length > 0) {
      let seqLen = 1;
      let seg = null;
      while (seqLen <= phonemes.length) {
        const occ = MorshuMixer.getPhonemeSequenceOccurrences(phonemes.slice(0, seqLen));
        if (occ.length === 0) break;
        const [start, end] = this.choice(occ);
        seg = { start, end };
        seqLen += 1;
      }
      seqLen -= 1;
      if (seqLen <= 1) {
        // (index +1 instead of +0 mirrors the original code)
        const succeeding = seqLen + 1 < phonemes.length ? phonemes[seqLen + 1] : '';
        seg = this.getBestSingle(phonemes[0], preceding, succeeding);
        seqLen = 1;
      }
      if (seg) out.push(seg);
      preceding = phonemes[seqLen - 1];
      phonemes.splice(0, seqLen);
    }
  }

  /** Token list from G2p.run -> segment list */
  mix(tokens) {
    tokens = tokens.slice();
    const out = [];
    let wordSeg = [];
    while (tokens.length > 0) {
      const p = tokens.shift();
      const phon = isPhoneme(p);
      if (phon) wordSeg.push(p);
      if (!phon || tokens.length === 0) {
        if (wordSeg.length) this.appendBestSegment(out, wordSeg);
        wordSeg = [];
      }
      if (p[0] === WORD_MARK) {
        const [start, end] = MORSHU_WORDS[p.slice(1)];
        out.push({ start, end });
        continue;
      }
      if (p === VAR_MARK) {
        if (this.varDelay > 0) out.push({ silence: this.varDelay, rest: true });
        continue;
      }
      if (p === ' ') out.push({ silence: this.spaceLength });
      else if (!phon && p.length && this.stopChars.includes(p)) out.push({ silence: this.stopLength });
    }
    return out;
  }
}

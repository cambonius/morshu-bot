// Grapheme-to-phoneme conversion, ported from MorshuTalk's g2p.py (which is
// derived from g2p_en + p5-NRL-TextToPhoneme).
//
// Pipeline (same as MorshuTalk):
//   normalize numbers -> strip accents -> lowercase -> keep [ a-z'.,?!-]
//   -> TweetTokenizer-style tokens -> homographs -> CMU dict -> NRL rules
//
// Output is a list of tokens: ARPAbet phonemes (no stress numbers), ' ' between
// words, punctuation tokens as-is, and BREAK for things that aren't phonemes.
//
// Deliberate deviations from the Python original (all improve unknown words):
//  * Words Morshu says himself are kept whole, and "rupee" is read as "ruby" (words.js).
//  * NLTK's POS tagger is replaced by a small heuristic for homographs.
//  * Hyphenated/possessive words missing from the dictionary are split and looked
//    up piece by piece before falling back to the NRL rules ("twenty-five").
//  * NRL left-context rules use "ends with" matching as the original NRL paper
//    intends (MorshuTalk's port anchored them at the start of the word, so most
//    never fired). Set NRL_FAITHFUL = true to reproduce MorshuTalk exactly.

import { normalizeNumbers } from './numbers.js';
import { morshuWord, PRONUNCIATIONS, VAR_MARK, WORD_MARK } from './words.js';

export const PHONEMES = [
  'AA', 'AE', 'AH', 'AO', 'AW', 'AY', 'B', 'CH', 'D', 'DH', 'EH', 'ER', 'EY',
  'F', 'G', 'HH', 'IH', 'IY', 'JH', 'K', 'L', 'M', 'N', 'NG', 'OW', 'OY', 'P',
  'R', 'S', 'SH', 'T', 'TH', 'UH', 'UW', 'V', 'W', 'Y', 'Z', 'ZH',
];
const PHONEME_CODES = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLM';
const PHONEME_SET = new Set(PHONEMES);
export const BREAK = '\u0000';

export const options = { NRL_FAITHFUL: false };

const decode = (codes) => Array.from(codes, (c) => PHONEMES[PHONEME_CODES.indexOf(c)]);

export function isPhoneme(token) {
  return PHONEME_SET.has(token);
}

// ---------------------------------------------------------------------------
// NRL letter-to-sound rules
// ---------------------------------------------------------------------------
const NRL_CLASSES = {
  '#': '[AEIOUY]+',
  '.': '[BDVGJLMNRWZ]',
  '%': '(?:ER|E|ES|ED|ING|ELY)',
  '&': '(?:S|C|G|Z|X|J|CH|SH)',
  '@': '(?:T|S|R|D|L|Z|N|J|TH|CH|SH)',
  '^': '[BCDFGHJKLMNPQRSTVWXZ]',
  '+': '[EIY]',
  ':': '[BCDFGHJKLMNPQRSTVWXZ]*',
};

function expandClasses(s) {
  return Array.from(s, (c) => NRL_CLASSES[c] ?? c.replace(/[-\\^$*+?.()|[\]{}]/g, '\\$&')).join('');
}

function prepareRules(json) {
  const lineRe = /^([#.%&@^+: A-Z']*)\[([^\]]+)\]([#.%&@^+: A-Z']*)=\/(.+)\/$/;
  const rules = [];
  for (const line of Object.values(json).flat()) {
    const m = lineRe.exec(line);
    if (!m) continue;
    const [, prev, current, next, resultStr] = m;
    if (current === '.' || current === '?') continue;
    const prevPat = expandClasses(prev);
    const result = resultStr.replace(/AX/g, 'AH').replace(/NX/g, 'NG').replace(/WH/g, 'W').split(' ');
    rules.push({
      prevStart: prevPat ? new RegExp(`^(?:${prevPat})$`, 'i') : null,
      prevEnd: prevPat ? new RegExp(`(?:${prevPat})$`, 'i') : null,
      next: new RegExp(`^${expandClasses(current)}${expandClasses(next)}`, 'i'),
      length: current.length,
      // Results that aren't phonemes (silent letters, "<->", etc.) become breaks,
      // matching how MorshuTalk treats them.
      result: result.map((p) => (PHONEME_SET.has(p) ? p : BREAK)),
    });
  }
  return rules;
}

// ---------------------------------------------------------------------------
// Homograph heuristic (stands in for NLTK's perceptron POS tagger)
// ---------------------------------------------------------------------------
const VERB_CUES = new Set(['to', 'will', "won't", 'would', "wouldn't", 'can', "can't", 'cannot',
  'could', "couldn't", 'should', "shouldn't", 'must', 'might', 'may', 'i', 'you', 'we', 'they',
  "don't", "didn't", 'do', 'did', 'please', "let's", 'let', 'gonna', 'wanna', 'never', 'always',
  'just', "i'll", "you'll", "we'll", "they'll", "i'd", "you'd", 'lets']);
const PAST_CUES = new Set(['have', 'has', 'had', 'was', 'were', 'been', 'be', 'is', 'are',
  "i've", "you've", "we've", "they've", 'already', 'i', 'he', 'she', 'it', 'they', 'we', 'you']);
const DETERMINERS = new Set(['the', 'a', 'an', 'my', 'your', 'his', 'her', 'our', 'their', 'this',
  'that', 'these', 'those', 'its', 'some', 'no', 'any', 'every', 'each']);

function pickHomograph([p1, p2, pos], prevWord, nextWord) {
  if (pos === 'V') return VERB_CUES.has(prevWord) ? p1 : p2;
  if (pos === 'VBD' || pos === 'VBN') return PAST_CUES.has(prevWord) ? p1 : p2;
  if (pos === 'N') return DETERMINERS.has(prevWord) ? p1 : p2;
  if (pos === 'ADJ') return (nextWord && /^[a-z]/.test(nextWord) && !VERB_CUES.has(prevWord)) ? p1 : p2;
  return p2;
}

// ---------------------------------------------------------------------------
// Tokenizer (subset of NLTK's TweetTokenizer relevant to [ a-z'.,?!-])
// ---------------------------------------------------------------------------
const TOKEN_RE = /[a-z](?:[a-z'\-_])+[a-z]|[a-z]+|\.(?:\s*\.)+|\S/g;

export class G2p {
  constructor() {
    this.cmu = new Map();
    this.homographs = new Map();
    this.rules = [];
    this.ready = false;
  }

  /** Load dictionary + rules. `base` is the URL of the assets folder. */
  async load(base) {
    const [dict, homographs, rules] = await Promise.all([
      fetch(new URL('cmudict.txt', base)).then((r) => r.text()),
      fetch(new URL('homographs.txt', base)).then((r) => r.text()),
      fetch(new URL('eng_to_ipa.json', base)).then((r) => r.json()),
    ]);
    this.loadData(dict, homographs, rules);
  }

  loadData(dictText, homographText, rulesJson) {
    for (const line of dictText.split('\n')) {
      const sp = line.indexOf(' ');
      if (sp > 0) this.cmu.set(line.slice(0, sp), line.slice(sp + 1));
    }
    for (const line of homographText.split('\n')) {
      const [head, p1, p2, pos] = line.split('|');
      if (head) this.homographs.set(head, [decode(p1), decode(p2), pos]);
    }
    this.rules = prepareRules(rulesJson);
    this.ready = true;
  }

  static normalize(text) {
    text = normalizeNumbers(String(text).replace(/[\u2018\u2019]/g, "'")); // phones type curly apostrophes
    text = text.normalize('NFD').replace(/\p{Mn}/gu, '');
    text = text.toLowerCase();
    text = text.replace(/[^ a-z'.,?!\-]/g, '');
    text = text.replace(/i\.e\./g, 'that is').replace(/e\.g\./g, 'for example');
    return text;
  }

  static tokenize(text) {
    return text.match(TOKEN_RE) || [];
  }

  lookup(word) {
    const codes = this.cmu.get(word);
    return codes === undefined ? null : decode(codes);
  }

  /** Pronounce a single word token (contains at least one letter). */
  pronounce(word, prevWord = '', nextWord = '') {
    if (!options.NRL_FAITHFUL) {
      const own = morshuWord(word);
      if (own) return [WORD_MARK + own];
      if (Object.hasOwn(PRONUNCIATIONS, word)) return [...PRONUNCIATIONS[word]];
    }
    const h = this.homographs.get(word);
    if (h) return pickHomograph(h, prevWord, nextWord);
    const direct = this.lookup(word);
    if (direct) return direct;

    // Split hyphenated words and look up each part.
    if (word.includes('-') || word.includes('_')) {
      const parts = word.split(/[-_]+/).filter(Boolean);
      if (parts.length > 1) {
        const out = [];
        parts.forEach((p, i) => {
          if (i) out.push(BREAK);
          out.push(...this.pronounce(p));
        });
        return out;
      }
    }
    // Possessive / contraction not in the dictionary: "morshu's" -> morshu + Z
    const m = /^(.+)'(s|ll|re|ve|d)$/.exec(word);
    if (m) {
      const base = this.pronounce(m[1]);
      const tail = { s: ['Z'], ll: ['L'], re: ['R'], ve: ['V'], d: ['D'] }[m[2]];
      return [...base, ...tail];
    }
    return this.predict(word.replace(/['_]/g, (c) => (c === '_' ? '-' : c)));
  }

  /** NRL rule-based predictor for out-of-vocabulary words. */
  predict(word) {
    const prons = [];
    const text = ` ${word} `;
    let i = 1;
    while (i < text.length - 1) {
      const rest = text.slice(i);
      const before = text.slice(0, i);
      let matched = false;
      for (const rule of this.rules) {
        const prevRe = options.NRL_FAITHFUL ? rule.prevStart : rule.prevEnd;
        if ((prevRe === null || prevRe.test(before)) && rule.next.test(rest)) {
          matched = true;
          prons.push(...rule.result);
          i += rule.length;
          break;
        }
      }
      if (!matched) {
        i += 1;
        prons.push('UH');
      }
    }
    // Silent letters produce breaks; in fixed mode keep the word in one piece.
    return options.NRL_FAITHFUL ? prons : prons.filter((p) => p !== BREAK);
  }

  /** Full text -> token list (phonemes, ' ', punctuation, BREAK). */
  run(text) {
    if (!this.ready) throw new Error('G2p not loaded');
    const words = [];
    const marks = new Set(); // word positions that start a {variable}
    for (const chunk of String(text).split(VAR_MARK)) {
      marks.add(words.length);
      words.push(...G2p.tokenize(G2p.normalize(chunk)));
    }
    const prons = [];
    let spoken = false;
    words.forEach((word, idx) => {
      if (marks.has(idx) && spoken) prons.push(VAR_MARK); // no wait at the start of a line
      if (/[a-z]/.test(word)) spoken = true;
      if (!/[a-z]/.test(word)) {
        prons.push(word);
      } else {
        const prev = idx > 0 ? words[idx - 1] : '';
        const next = idx < words.length - 1 ? words[idx + 1] : '';
        prons.push(...this.pronounce(word, prev, next));
      }
      prons.push(' ');
    });
    prons.pop();
    return prons;
  }
}

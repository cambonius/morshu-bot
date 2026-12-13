// Word-level exceptions to the sentence mixer.

/**
 * Words Morshu says himself. They are played as one untouched piece of morshu.wav
 * ([start ms, end ms]) instead of being assembled from separate phonemes.
 */
export const MORSHU_WORDS = {
  you: [2770, 2955], // "YOU want it?"
  want: [2955, 3135], // "you WANT it?" (he runs "want it" together, so the T is very soft)
  it: [3135, 3400], // "you want IT?"
  as: [5515, 5730], // "AS long as you have"
  "can't": [9455, 9760], // "I CAN'T give credit"
  credit: [10145, 10630], // "give CREDIT"
  back: [11215, 11420], // "come BACK"
  "you're": [11705, 11875], // "when YOU'RE a little"
  little: [11965, 12395], // "you're a LITTLE mmmm"
  richer: [13430, 14000], // "mmmm RICHER"
};

// Common chat spellings of the same words
const ALIASES = { cant: "can't", youre: "you're" };

/** Returns the MORSHU_WORDS key for a word, or null. */
export function morshuWord(word) {
  const key = Object.hasOwn(ALIASES, word) ? ALIASES[word] : word;
  return Object.hasOwn(MORSHU_WORDS, key) ? key : null;
}

/** Pronunciations that replace the dictionary's. "Rupees" are what captions call his "rubies". */
export const PRONUNCIATIONS = {
  rupee: ['R', 'UW', 'B', 'IY'],
  rupees: ['R', 'UW', 'B', 'IY', 'Z'],
};

/** Token that stands for a whole recorded word in the G2p output. */
export const WORD_MARK = '\u0001';

/**
 * Invisible character that formatTemplate puts in front of every filled-in {variable},
 * so the mixer knows where to wait. Only ever sent to the voice, never shown.
 */
export const VAR_MARK = '\uE000';

export const stripVarMarks = (text) => String(text).replaceAll(VAR_MARK, '');

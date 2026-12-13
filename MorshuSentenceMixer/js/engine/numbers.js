// Port of g2p_en's expand.py (normalize_numbers) plus the parts of Python's
// `inflect.number_to_words` it relies on.

const ONES = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine',
  'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen',
  'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const MILLS = ['', ' thousand', ' million', ' billion', ' trillion', ' quadrillion',
  ' quintillion', ' sextillion', ' septillion', ' octillion', ' nonillion', ' decillion'];

function tensWords(n) {
  if (n < 20) return ONES[n];
  return TENS[Math.floor(n / 10)] + (n % 10 ? '-' + ONES[n % 10] : '');
}

function hundredsWords(n, andword) {
  const h = Math.floor(n / 100);
  const rest = n % 100;
  if (h && rest) return `${ONES[h]} hundred ${andword ? andword + ' ' : ''}${tensWords(rest)}`;
  if (h) return `${ONES[h]} hundred`;
  return tensWords(rest);
}

/** inflect.number_to_words(num, andword=...) for non-negative integers (as digit strings). */
export function numberToWords(digits, { andword = 'and' } = {}) {
  digits = String(digits).replace(/^0+(?=\d)/, '');
  if (/^0+$/.test(digits)) return 'zero';
  // Very long numbers: inflect reads them digit by digit beyond its scale table.
  if (digits.length > MILLS.length * 3) {
    return digits.split('').map(d => (d === '0' ? 'zero' : ONES[+d])).join(', ');
  }
  const groups = [];
  for (let end = digits.length; end > 0; end -= 3) {
    groups.unshift(+digits.slice(Math.max(0, end - 3), end));
  }
  const parts = [];
  groups.forEach((g, i) => {
    if (!g) return;
    const scale = MILLS[groups.length - 1 - i];
    parts.push(hundredsWords(g, andword) + scale);
  });
  // inflect joins thousand-groups with ", "
  return parts.join(', ');
}

/** inflect.number_to_words(num, group=2, zero='oh') used for years like 1999. */
function yearWords(n) {
  const hi = Math.floor(n / 100);
  const lo = n % 100;
  const loWords = lo === 0 ? 'oh oh' : lo < 10 ? `oh ${ONES[lo]}` : tensWords(lo);
  return `${tensWords(hi)} ${loWords}`;
}

const ORDINAL_SUFFIX = {
  one: 'first', two: 'second', three: 'third', five: 'fifth', eight: 'eighth',
  nine: 'ninth', twelve: 'twelfth',
};

function ordinalWords(n) {
  const words = numberToWords(n);
  return words.replace(/([a-z]+)$/, (w) => {
    if (ORDINAL_SUFFIX[w]) return ORDINAL_SUFFIX[w];
    if (w.endsWith('y')) return w.slice(0, -1) + 'ieth';
    return w + 'th';
  });
}

function expandDollars(match) {
  const parts = match.split('.');
  if (parts.length > 2) return match + ' dollars';
  const dollars = parts[0] ? parseInt(parts[0].replace(/,/g, ''), 10) : 0;
  const cents = parts.length > 1 && parts[1] ? parseInt(parts[1], 10) : 0;
  const du = dollars === 1 ? 'dollar' : 'dollars';
  const cu = cents === 1 ? 'cent' : 'cents';
  if (dollars && cents) return `${dollars} ${du}, ${cents} ${cu}`;
  if (dollars) return `${dollars} ${du}`;
  if (cents) return `${cents} ${cu}`;
  return 'zero dollars';
}

function expandNumber(m) {
  const num = parseInt(m, 10);
  if (m.length > 15) return numberToWords(m, { andword: '' });
  if (num > 1000 && num < 3000) {
    if (num === 2000) return 'two thousand';
    if (num > 2000 && num < 2010) return 'two thousand ' + numberToWords(num % 100, { andword: '' });
    if (num % 100 === 0) return numberToWords(Math.floor(num / 100), { andword: '' }) + ' hundred';
    return yearWords(num);
  }
  return numberToWords(m, { andword: '' });
}

export function normalizeNumbers(text) {
  text = text.replace(/([0-9][0-9,]+[0-9])/g, (_, g) => g.replace(/,/g, ''));
  text = text.replace(/£([0-9,]*[0-9]+)/g, '$1 pounds');
  text = text.replace(/\$([0-9.,]*[0-9]+)/g, (_, g) => expandDollars(g));
  text = text.replace(/([0-9]+\.[0-9]+)/g, (_, g) => g.replace('.', ' point '));
  text = text.replace(/[0-9]+(st|nd|rd|th)/g, (m) => ordinalWords(m.replace(/\D/g, '')));
  text = text.replace(/[0-9]+/g, expandNumber);
  return text;
}

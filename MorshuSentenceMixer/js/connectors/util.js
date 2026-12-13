// Shared helpers for connectors.

/** Money -> text that the number normaliser reads nicely ("$5.50" -> "five dollars, fifty cents"). */
export function formatMoney(value, currency = 'USD') {
  const v = Number(value);
  if (!Number.isFinite(v)) return String(value ?? '');
  const cur = String(currency || 'USD').toUpperCase();
  const num = Number.isInteger(v) ? String(v) : v.toFixed(2);
  if (cur === 'USD') return `$${num}`;
  if (cur === 'GBP') return `${num} pounds`;
  if (cur === 'EUR') return `${num} euros`;
  if (cur === 'JPY') return `${num} yen`;
  if (['CAD', 'AUD', 'NZD', 'SGD', 'HKD', 'MXN'].includes(cur)) {
    const where = { CAD: 'Canadian', AUD: 'Australian', NZD: 'New Zealand', SGD: 'Singapore', HKD: 'Hong Kong', MXN: 'Mexican' }[cur];
    return `${num} ${where} ${cur === 'MXN' ? 'pesos' : 'dollars'}`;
  }
  try {
    const name = new Intl.DisplayNames(['en'], { type: 'currency' }).of(cur);
    return `${num} ${name}`;
  } catch {
    return `${num} ${cur}`;
  }
}

/**
 * Base class: manages a status string and reconnect backoff.
 * Subclasses call this.emit(evt) with normalized events.
 */
export class Connector {
  constructor(name, { onEvent, onStatus, log }) {
    this.name = name;
    this.onEvent = onEvent || (() => {});
    this.onStatus = onStatus || (() => {});
    this.logFn = log || (() => {});
    this.stopped = false;
    this.retry = 0;
    this.timers = new Set();
  }

  emit(evt) { this.onEvent(evt); }

  status(state, detail = '') {
    this.onStatus(this.name, state, detail);
  }

  log(msg) { this.logFn(`[${this.name}] ${msg}`); }

  later(fn, ms) {
    const t = setTimeout(() => { this.timers.delete(t); if (!this.stopped) fn(); }, ms);
    this.timers.add(t);
    return t;
  }

  backoff() {
    const ms = Math.min(60000, 1000 * 2 ** Math.min(this.retry, 6)) + Math.random() * 500;
    this.retry += 1;
    return ms;
  }

  stop() {
    this.stopped = true;
    this.timers.forEach((t) => clearTimeout(t));
    this.timers.clear();
    this.status('off');
  }
}

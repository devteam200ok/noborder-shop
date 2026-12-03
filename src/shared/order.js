// Prices, shipping and totals. Shared by the browser (cart page) and the
// Worker (checkout), so both always agree. No dependencies.
//
// All money is handled in integer minor units of the shop currency
// (cents for USD, yen for JPY). The exponents follow Stripe's rules.

const STRIPE_ZERO = ['BIF', 'CLP', 'DJF', 'GNF', 'JPY', 'KMF', 'KRW', 'MGA', 'PYG', 'RWF', 'UGX', 'VND', 'VUV', 'XAF', 'XOF', 'XPF'];
const THREE = ['BHD', 'JOD', 'KWD', 'OMR', 'TND'];
// Shown without decimals even though Stripe counts them in hundredths.
const SHOW_ZERO = ['HUF', 'ISK', 'TWD'];

// Currencies PayPal accepts for checkout, and the ones it wants without decimals.
export const PAYPAL_CURRENCIES = ['AUD', 'BRL', 'CAD', 'CNY', 'CZK', 'DKK', 'EUR', 'HKD', 'HUF', 'ILS', 'JPY', 'MYR', 'MXN', 'TWD', 'NZD', 'NOK', 'PHP', 'PLN', 'GBP', 'SGD', 'SEK', 'CHF', 'THB', 'USD'];
const PAYPAL_ZERO = ['HUF', 'JPY', 'TWD'];

export const MAX_LINES = 50;
export const MAX_QTY = 99;

export function exponent(currency) {
  const c = String(currency).toUpperCase();
  if (STRIPE_ZERO.includes(c)) return 0;
  if (THREE.includes(c)) return 3;
  return 2;
}

export function toMinor(amount, currency) {
  const n = Number(amount);
  if (!Number.isFinite(n) || n < 0) return NaN;
  return Math.round(n * 10 ** exponent(currency));
}

export function fromMinor(minor, currency) {
  return minor / 10 ** exponent(currency);
}

// "35.00" style value for the PayPal API.
export function paypalValue(minor, currency) {
  const c = String(currency).toUpperCase();
  const major = fromMinor(minor, c);
  return major.toFixed(PAYPAL_ZERO.includes(c) ? 0 : 2);
}

export function paypalDecimals(currency) {
  return PAYPAL_ZERO.includes(String(currency).toUpperCase()) ? 0 : 2;
}

export function paypalSupports(currency) {
  return PAYPAL_CURRENCIES.includes(String(currency).toUpperCase());
}

const formatters = new Map();
export function formatMoney(minor, currency, locale = 'en') {
  const c = String(currency).toUpperCase();
  const major = fromMinor(minor, c);
  const whole = Number.isInteger(major);
  const digits = SHOW_ZERO.includes(c) && whole ? 0 : exponent(c);
  const key = locale + c + digits;
  let f = formatters.get(key);
  if (!f) {
    try {
      f = new Intl.NumberFormat(locale, { style: 'currency', currency: c, minimumFractionDigits: digits, maximumFractionDigits: digits });
    } catch {
      f = new Intl.NumberFormat('en', { style: 'currency', currency: c, minimumFractionDigits: digits, maximumFractionDigits: digits });
    }
    formatters.set(key, f);
  }
  return f.format(major);
}

// Picks the shipping zone for a country: an exact country match first, then "*".
export function findZone(zones, country) {
  const cc = String(country || '').toUpperCase();
  if (!Array.isArray(zones)) return -1;
  if (cc) {
    const exact = zones.findIndex((z) => (z.countries || []).map((x) => String(x).toUpperCase()).includes(cc));
    if (exact >= 0) return exact;
  }
  return zones.findIndex((z) => (z.countries || []).includes('*'));
}

// shop: { currency, products: { id: { price, options, soldOut, ship } }, shipping }
// items: [{ id, qty, opt: [valueIndex, ...] }]
// where: { country, pickup }
export function priceOrder(shop, items, where = {}) {
  const currency = shop.currency;
  const lines = [];
  const errors = [];
  const list = Array.isArray(items) ? items.slice(0, MAX_LINES) : [];

  for (const it of list) {
    const id = String(it && it.id || '');
    const p = shop.products && Object.prototype.hasOwnProperty.call(shop.products, id) ? shop.products[id] : null;
    if (!p) { errors.push({ code: 'gone', id }); continue; }
    if (p.soldOut) { errors.push({ code: 'soldout', id }); continue; }
    const qty = Math.trunc(Number(it.qty));
    if (!(qty >= 1 && qty <= MAX_QTY)) { errors.push({ code: 'qty', id }); continue; }
    const options = Array.isArray(p.options) ? p.options : [];
    const sel = Array.isArray(it.opt) ? it.opt.map((n) => Math.trunc(Number(n))) : [];
    if (sel.length !== options.length) { errors.push({ code: 'options', id }); continue; }
    let unit = toMinor(p.price, currency);
    let ok = Number.isFinite(unit);
    options.forEach((o, i) => {
      const v = Array.isArray(o.values) ? o.values[sel[i]] : null;
      if (!v || v.soldOut) { ok = false; return; }
      const add = toMinor(v.price || 0, currency);
      if (!Number.isFinite(add)) ok = false; else unit += add;
    });
    if (!ok) { errors.push({ code: 'options', id }); continue; }
    lines.push({ id, opt: sel, qty, unit, total: unit * qty, ship: p.ship !== false });
  }

  const subtotal = lines.reduce((s, l) => s + l.total, 0);
  const cfg = shop.shipping || {};
  const needsShipping = !!cfg.enabled && lines.some((l) => l.ship);
  let shipping = 0;
  let zone = null;
  let deliverable = true;
  if (needsShipping) {
    if (where.pickup && cfg.pickup && cfg.pickup.enabled) {
      zone = 'pickup';
    } else {
      const zi = findZone(cfg.zones, where.country);
      if (zi < 0) {
        deliverable = false;
      } else {
        zone = zi;
        const z = cfg.zones[zi];
        const free = Number(z.freeOver) > 0 && subtotal >= toMinor(z.freeOver, currency);
        shipping = free ? 0 : toMinor(z.price || 0, currency);
      }
    }
  }
  return { currency, lines, subtotal, shipping, total: subtotal + shipping, needsShipping, zone, deliverable, errors };
}

// Short, readable order reference: 261204-K7QX
export function orderRef(date = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  const d = `${String(date.getUTCFullYear()).slice(2)}${p(date.getUTCMonth() + 1)}${p(date.getUTCDate())}`;
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  return `${d}-${Array.from(bytes, (b) => abc[b % abc.length]).join('')}`;
}

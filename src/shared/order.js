// Prices, shipping and totals. Shared by the browser (cart page) and the
// Worker (checkout), so both always agree. No dependencies.
//
// All money is handled in integer minor units of the shop currency
// (cents for USD, yen for JPY). The exponents follow Stripe's rules.

const STRIPE_ZERO = ['BIF', 'CLP', 'DJF', 'GNF', 'JPY', 'KMF', 'KRW', 'MGA', 'PYG', 'RWF', 'UGX', 'VND', 'VUV', 'XAF', 'XOF', 'XPF'];
const THREE = ['BHD', 'JOD', 'KWD', 'OMR', 'TND'];
// Counted in hundredths (Stripe's rule) but always whole units: Stripe
// cannot charge fractions of ISK, and PayPal takes HUF and TWD without
// decimals. Every amount in these currencies is rounded to whole units.
const SHOW_ZERO = ['HUF', 'ISK', 'TWD'];

// Currencies PayPal accepts for checkout, and the ones it wants without decimals.
export const PAYPAL_CURRENCIES = ['AUD', 'BRL', 'CAD', 'CNY', 'CZK', 'DKK', 'EUR', 'HKD', 'HUF', 'ILS', 'JPY', 'MYR', 'MXN', 'TWD', 'NZD', 'NOK', 'PHP', 'PLN', 'GBP', 'SGD', 'SEK', 'CHF', 'THB', 'USD'];
const PAYPAL_ZERO = ['HUF', 'JPY', 'TWD'];

export const MAX_LINES = 50;
export const MAX_QTY = 99;
// Products with a wholesale block can be bought in larger quantities.
export const MAX_QTY_WHOLESALE = 9999;
export const maxQty = (p) => (p && p.wholesale ? MAX_QTY_WHOLESALE : MAX_QTY);

// Wholesale vocabulary (the same lists as NoBorder Talk).
export const UNITS = ['piece', 'set', 'pair', 'dozen', 'box', 'carton', 'bag', 'roll', 'sheet', 'kilogram', 'meter'];
export const CUSTOM = ['color', 'logo', 'size', 'packaging', 'label'];
export const PERIODS = ['day', 'week', 'month'];
export const INCOTERMS = ['EXW', 'FOB', 'CIF', 'DAP', 'DDP'];
export const SHIP_METHODS = ['air', 'sea', 'express', 'post', 'truck'];
export const QUOTE_STATUS = ['draft', 'sent', 'accepted', 'deposit', 'production', 'ready', 'shipped', 'delivered', 'canceled'];
export const QUOTE_PARTS = ['deposit', 'balance', 'full'];
export const MAX_RFQ_ROWS = 20;
export const MAX_RFQ_QTY = 999999;

export const COUNTRIES = 'AD AE AF AG AI AL AM AO AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GT GU GW GY HK HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG US UY UZ VA VC VE VG VI VN VU WF WS XK YE YT ZA ZM ZW'.split(' ');

// Known mistakes in the Unicode CLDR data that browsers and Node.js use:
// Yoruba has the names of South and North Korea swapped ("Ariwa" = north,
// "Guusu" = south) and shortens day and week to "ọj" and "ọṣ".
export const REGION_FIX = { yo: { KR: 'Guusu Kọria', KP: 'Ariwa Kọria' } };
export const DURATION_FIX = { yo: { day: 'ọjọ́ {n}', week: 'ọ̀sẹ̀ {n}', month: 'oṣù {n}' } };

export function exponent(currency) {
  const c = String(currency).toUpperCase();
  if (STRIPE_ZERO.includes(c)) return 0;
  if (THREE.includes(c)) return 3;
  return 2;
}

// Decimals that prices really have: 0 for HUF, ISK and TWD.
export function decimals(currency) {
  return SHOW_ZERO.includes(String(currency).toUpperCase()) ? 0 : exponent(currency);
}
const stepOf = (currency) => 10 ** (exponent(currency) - decimals(currency));

// Rounds an amount in minor units to one that can be charged (whole forints).
export function roundMinor(minor, currency) {
  const step = stepOf(currency);
  return Math.round(minor / step) * step;
}

export function toMinor(amount, currency) {
  const n = Number(amount);
  if (!Number.isFinite(n) || n < 0) return NaN;
  return Math.round(n * 10 ** decimals(currency)) * stepOf(currency);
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

// A unit price, which can have up to four more decimals than the currency
// (0.035 USD a piece). Line totals are rounded, unit prices are shown as typed.
export function unitPrice(amount, currency, locale = 'en') {
  const c = String(currency).toUpperCase();
  const e = exponent(c);
  const n = Number(amount);
  const scaled = n * 10 ** e;
  if (Math.abs(scaled - Math.round(scaled)) < 1e-6) return formatMoney(Math.round(scaled), c, locale);
  try {
    return new Intl.NumberFormat(locale, { style: 'currency', currency: c, minimumFractionDigits: e, maximumFractionDigits: e + 4 }).format(n);
  } catch {
    return `${n} ${c}`;
  }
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

// The volume price for a quantity: the tier with the highest "min" that the
// quantity reaches, or null below the first tier.
export function tierFor(tiers, qty) {
  let best = null;
  for (const t of Array.isArray(tiers) ? tiers : []) {
    if (t && Number(t.min) <= qty && (!best || Number(t.min) > Number(best.min))) best = t;
  }
  return best;
}

// shop: { currency, products: { id: { price, options, soldOut, ship, wholesale, tiers, cart } }, shipping }
// items: [{ id, qty, opt: [valueIndex, ...] }]
// where: { country, pickup }
// Volume prices (tiers) count the quantity of a product across all its lines,
// so 6 green and 6 blue hammocks reach the "10 or more" price together.
export function priceOrder(shop, items, where = {}) {
  const currency = shop.currency;
  const lines = [];
  const adds = [];
  const errors = [];
  const list = Array.isArray(items) ? items.slice(0, MAX_LINES) : [];

  for (const it of list) {
    const id = String(it && it.id || '');
    const p = shop.products && Object.prototype.hasOwnProperty.call(shop.products, id) ? shop.products[id] : null;
    if (!p) { errors.push({ code: 'gone', id }); continue; }
    if (p.soldOut) { errors.push({ code: 'soldout', id }); continue; }
    const qty = Math.trunc(Number(it.qty));
    if (!(qty >= 1 && qty <= maxQty(p))) { errors.push({ code: 'qty', id }); continue; }
    const options = Array.isArray(p.options) ? p.options : [];
    const sel = Array.isArray(it.opt) ? it.opt.map((n) => Math.trunc(Number(n))) : [];
    if (sel.length !== options.length) { errors.push({ code: 'options', id }); continue; }
    const base = toMinor(p.price, currency);
    let add = 0;
    let ok = Number.isFinite(base);
    options.forEach((o, i) => {
      const v = Array.isArray(o.values) ? o.values[sel[i]] : null;
      if (!v || v.soldOut) { ok = false; return; }
      const a = toMinor(v.price || 0, currency);
      if (!Number.isFinite(a)) ok = false; else add += a;
    });
    if (!ok) { errors.push({ code: 'options', id }); continue; }
    lines.push({ id, opt: sel, qty, unit: base + add, total: (base + add) * qty, ship: p.ship !== false });
    adds.push(add);
  }

  const totalQty = new Map();
  for (const l of lines) totalQty.set(l.id, (totalQty.get(l.id) || 0) + l.qty);
  lines.forEach((l, i) => {
    const p = shop.products[l.id];
    if (p.cart === false || !Array.isArray(p.tiers) || !p.tiers.length) return;
    const tier = tierFor(p.tiers, totalQty.get(l.id));
    const base = tier ? toMinor(tier.price, currency) : NaN;
    if (!Number.isFinite(base)) return;
    l.unit = base + adds[i];
    l.total = l.unit * l.qty;
    l.tier = Number(tier.min);
  });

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

// ---------------------------------------------------------------- wholesale quotes
// A quote file (shop/quotes/<id>.json) holds prices in the shop currency as
// the seller typed them. Totals are always calculated here, by the build for
// the quote page and by the Worker before a payment, in integer minor units.

// Unguessable quote id: 12 characters a-z 0-9 from crypto random numbers.
export function quoteId() {
  const abc = 'abcdefghijklmnopqrstuvwxyz0123456789';
  const out = [];
  const b = new Uint8Array(16);
  while (out.length < 12) {
    crypto.getRandomValues(b);
    for (const x of b) if (x < 252 && out.length < 12) out.push(abc[x % 36]); // 252 = 7 × 36, no bias
  }
  return out.join('');
}

// A quote line in minor units. Wholesale unit prices may have up to four more
// decimals than the currency (0.035 USD a piece); the line total is rounded
// once, to whole units for HUF, ISK and TWD.
export function lineMinor(price, qty, currency) {
  const p = Number(price);
  const q = Number(qty);
  if (!Number.isFinite(p) || p < 0 || !Number.isInteger(q) || q < 0) return NaN;
  const scaled = Math.round(p * 10 ** (exponent(currency) + 4));
  return roundMinor((scaled * q) / 1e4, currency);
}

// { items, samples, subtotal, discount, shipping, total, deposit, balance }
// "deposit" is the deposit percentage of the total; 0 or 100 means one payment.
// A deposit that was received keeps its amount ("depositAmount", recorded by
// the admin), so if the quote changes later the balance is the new total
// minus what was really paid. Bad numbers give NaN: a broken quote can never be paid.
export function quoteTotals(q, currency) {
  const sum = (list) => (Array.isArray(list) ? list : []).reduce((s, it) => s + lineMinor(it && it.price, it && it.qty, currency), 0);
  const items = sum(q.items);
  const samples = sum(q.samples);
  const subtotal = items + samples;
  const discount = Math.min(toMinor(q.discount || 0, currency), subtotal);
  const shipping = toMinor((q.shipping && q.shipping.price) || 0, currency);
  const total = subtotal - discount + shipping;
  const pct = Number(q.deposit) || 0;
  const split = pct > 0 && pct < 100;
  const fixed = split && q.depositAmount != null && q.depositAmount !== '' ? toMinor(q.depositAmount, currency) : null;
  const deposit = !split ? 0 : fixed !== null ? fixed : roundMinor((total * pct) / 100, currency);
  return { items, samples, subtotal, discount, shipping, total, deposit, balance: Math.max(0, total - deposit) };
}

export const isSplit = (q) => { const pct = Number(q && q.deposit) || 0; return pct > 0 && pct < 100; };

// Which parts of a quote can be paid now: "deposit", "balance" and/or "full".
// today is "YYYY-MM-DD" (UTC, in the build, the browser and the Worker alike);
// validUntil is the last day the quote can be accepted. A part with nothing
// to pay (a balance of 0 after a large deposit) is never due.
export function quoteDue(q, today = new Date().toISOString().slice(0, 10)) {
  if (!q || !['sent', 'accepted', 'deposit', 'production', 'ready', 'shipped'].includes(q.status)) return [];
  const paid = q.paid || {};
  const anyPaid = !!(paid.deposit || paid.balance || paid.full);
  if (paid.full) return [];
  if (!anyPaid && q.validUntil && today > q.validUntil) return [];
  let parts;
  if (!isSplit(q)) parts = anyPaid ? [] : ['full'];
  else if (!paid.deposit) parts = paid.balance ? [] : ['deposit', 'full'];
  else parts = paid.balance ? [] : ['balance'];
  if (!parts.length) return parts;
  const totals = quoteTotals(q, q.currency);
  return parts.filter((part) => { const a = partAmount(totals, part); return Number.isInteger(a) && a > 0; });
}

// A real calendar day as "YYYY-MM-DD" (2026-02-31 is not one).
export function isDay(v) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v || ''))) return false;
  const t = Date.parse(`${v}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === v;
}

// Amount of one part in minor units.
export function partAmount(totals, part) {
  return part === 'deposit' ? totals.deposit : part === 'balance' ? totals.balance : part === 'full' ? totals.total : NaN;
}

// Checks of numbers the owner typed, shared by the build (src/lib/data.js)
// and the admin, so the admin never publishes a file the build refuses.
// A number the owner typed, or NaN when it is missing or not a number.
export const typedAmount = (v) => (v === '' || v === null || v === undefined || typeof v === 'boolean' ? NaN : Number(v));
export const amountOk = (v) => { const n = typedAmount(v); return Number.isFinite(n) && n >= 0; };
// Discount and shipping cost: empty means 0.
export const optionalAmountOk = (v) => v === '' || v == null || amountOk(v);
// A product's normal price.
export const priceOk = (v) => { const n = Number(v); return Number.isFinite(n) && n >= 0; };
export const quoteQtyOk = (v) => { const n = Number(v); return Number.isInteger(n) && n >= 1 && n <= MAX_RFQ_QTY; };
// The quantity a volume price starts at.
export const tierMinOk = (v) => { const n = Number(v); return Number.isInteger(n) && n >= 2 && n <= MAX_RFQ_QTY; };

// "20 pieces" with the plural rules of the language. table is
// { <lang>: { piece: { name, one, other, … } } } from the "_units" of the
// language packs; a language without the unit falls back to English.
export function unitText(table, lang, unit, n) {
  const forms = (code) => { const u = table && table[code] && table[code][unit]; return u && typeof u === 'object' ? u : null; };
  let code = lang;
  let f = forms(lang);
  if (!f) { code = 'en'; f = forms('en'); }
  const num = Number(n);
  let shown = String(n);
  let cat = 'other';
  try { shown = new Intl.NumberFormat(code).format(num); } catch { /* keep the digits */ }
  try { cat = new Intl.PluralRules(code).select(num); } catch { /* old browser */ }
  const tpl = f && (f[cat] || f.other);
  return tpl ? tpl.replace('{n}', shown) : `${shown} ${unit}`;
}

export function unitName(table, lang, unit) {
  const f = (table && table[lang] && table[lang][unit]) || (table && table.en && table.en[unit]);
  return (f && f.name) || unit;
}

// Text <-> base64url, for links such as /admin/#rfq=…
export function toBase64Url(text) {
  let bin = '';
  for (const b of new TextEncoder().encode(text)) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function fromBase64Url(s) {
  const b64 = String(s).replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

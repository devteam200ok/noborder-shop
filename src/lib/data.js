// Loads and checks the shop data in /shop. Problems are collected with the file
// name so the build log can say exactly what to fix. If the build fails,
// Cloudflare keeps the last working version of the shop online.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pick } from './i18n.js';
import { UNITS, CUSTOM, PERIODS, INCOTERMS, SHIP_METHODS, QUOTE_STATUS, MAX_RFQ_QTY, exponent, quoteTotals, isDay } from '../shared/order.js';

export const CONTACT_TYPES = ['whatsapp', 'telegram', 'line', 'messenger', 'instagram', 'email', 'phone', 'sms', 'kakao', 'viber', 'zalo', 'wechat', 'signal'];
export const SOCIAL_TYPES = ['facebook', 'instagram', 'tiktok', 'youtube', 'x', 'line', 'website'];
export const PAYMENT_METHODS = ['stripe', 'paypal', 'bank', 'cod', 'chat'];
// NoBorder Talk: a free phrasebook for trade messages. settings.wholesale.talkUrl can point elsewhere.
export const TALK_URL = 'https://talk.nobordermarket.org';
const ID = /^[a-z0-9][a-z0-9-]{0,79}$/;
const QUOTE_ID = /^[a-z0-9]{12}$/;

function readJson(file, label, errors) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    const m = /position (\d+)/.exec(e.message);
    let where = '';
    if (m) {
      const text = readFileSync(file, 'utf8').slice(0, Number(m[1]));
      where = ` (line ${text.split('\n').length})`;
    }
    errors.push(`${label}: this file is not valid JSON${where}. ${e.message}`);
    return null;
  }
}

const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const arr = (v) => (Array.isArray(v) ? v : []);
const text = (v) => (typeof v === 'string' || (v && typeof v === 'object' && !Array.isArray(v)) ? v : '');
const num = (v, d = 0) => (Number.isFinite(Number(v)) && v !== '' && v !== null ? Number(v) : d);
const str = (v, max) => String(v ?? '').trim().slice(0, max);
// A number the owner typed, or NaN when it is missing or not a number.
const amount = (v) => (v === '' || v === null || v === undefined || typeof v === 'boolean' ? NaN : Number(v));
const day = (v) => (isDay(v) ? v : '');

// [3, "week"] for production time and capacity.
function period(v, name, label, warnings) {
  if (v == null || v === '') return null;
  if (Array.isArray(v) && v.length === 2 && Number(v[0]) > 0 && Number(v[0]) <= 9999 && PERIODS.includes(v[1])) return [Number(v[0]), v[1]];
  warnings.push(`${label}: "${name}" must look like [3, "week"] (day, week or month). It was ignored.`);
  return null;
}

// The optional "wholesale" block of a product. Prices that would reach the
// cart must be right, so bad volume prices stop the build; other mistakes are
// dropped with a warning.
function wholesaleBlock(r, label, currency, errors, warnings) {
  if (r == null) return null;
  if (typeof r !== 'object' || Array.isArray(r)) { warnings.push(`${label}: "wholesale" must be an object. It was ignored.`); return null; }
  const unit = UNITS.includes(r.unit) ? r.unit : 'piece';
  if (r.unit != null && r.unit !== unit) warnings.push(`${label}: wholesale unit "${r.unit}" is not one of ${UNITS.join(', ')}. "piece" is used.`);
  const moq = Number(r.moq ?? 1);
  if (!(Number.isInteger(moq) && moq >= 1 && moq <= MAX_RFQ_QTY)) warnings.push(`${label}: wholesale "moq" must be a whole number like 10. It was ignored.`);
  if (r.tiers != null && !Array.isArray(r.tiers)) errors.push(`${label}: wholesale "tiers" must be a list like [{ "min": 10, "price": 12 }].`);
  const tiers = [];
  arr(r.tiers).forEach((t, i) => {
    const min = Number(obj(t).min);
    const price = amount(obj(t).price);
    if (!(Number.isInteger(min) && min >= 2 && min <= MAX_RFQ_QTY)) { errors.push(`${label}: wholesale tiers[${i}].min must be a whole number of 2 or more (the quantity the price starts at).`); return; }
    if (!(Number.isFinite(price) && price >= 0)) { errors.push(`${label}: wholesale tiers[${i}].price must be a number like 12.5.`); return; }
    if (tiers.some((x) => x.min === min)) { errors.push(`${label}: two wholesale prices start at ${min}.`); return; }
    if (Math.abs(price * 10 ** exponent(currency) - Math.round(price * 10 ** exponent(currency))) > 1e-6) warnings.push(`${label}: the volume price ${price} has more decimals than ${currency} uses; the cart rounds it.`);
    tiers.push({ min, price });
  });
  tiers.sort((a, b) => a.min - b.min);
  let sample = null;
  if (r.sample != null && r.sample !== '') {
    const sp = amount(r.sample);
    if (Number.isFinite(sp) && sp >= 0) sample = sp;
    else warnings.push(`${label}: wholesale "sample" must be a price like 15 (leave it out if you do not send samples). It was ignored.`);
  }
  const custom = [];
  for (const c of arr(r.custom)) {
    if (!CUSTOM.includes(c)) warnings.push(`${label}: "${c}" is not one of ${CUSTOM.join(', ')}. It was ignored.`);
    else if (!custom.includes(c)) custom.push(c);
  }
  return {
    unit,
    moq: Number.isInteger(moq) && moq >= 1 && moq <= MAX_RFQ_QTY ? moq : 1,
    tiers,
    cart: r.cart !== false,
    sample,
    leadTime: period(r.leadTime, 'leadTime', label, warnings),
    capacity: period(r.capacity, 'capacity', label, warnings),
    custom,
    note: text(r.note),
  };
}

// A quote file, shop/quotes/<id>.json. The file name is the secret part of
// the quote link. Quote files may be in a public repository, so only the
// buyer's name, company and country are used.
function quoteFile(r, id, label, s, products, packs, dir, errors, warnings) {
  const bad = (msg) => { errors.push(`${label}: ${msg}`); return null; };
  const known = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('currency') : [s.currency];
  const currency = String(r.currency || s.currency).toUpperCase();
  if (!known.includes(currency)) return bad(`"currency" must be a 3-letter code such as USD.`);
  const b = obj(r.buyer);
  for (const k of Object.keys(b)) if (!['name', 'company', 'country'].includes(k) && b[k]) warnings.push(`${label}: buyer.${k} is not used. Quote files may be public, so please remove it (keep only name, company and country).`);
  if (/[^\s@"]+@[^\s@"]+\.[a-z]{2,}/i.test(JSON.stringify(r))) warnings.push(`${label}: contains an email address. Quote files may be public, so please remove it.`);
  const product = (pid) => (typeof pid === 'string' ? products.find((p) => p.id === pid) : null);
  const lines = (list, kind) => {
    const out = [];
    for (const [i, it] of arr(list).entries()) {
      const o = obj(it);
      const p = product(o.product);
      const own = text(o.name);
      const name = pick(own, s.language, s.language) ? own : p ? p.name : '';
      if (!pick(name, s.language, s.language)) return bad(`${kind}[${i}] needs a "name" or a "product" that exists.`);
      const qty = Number(o.qty);
      if (!(Number.isInteger(qty) && qty >= 1 && qty <= MAX_RFQ_QTY)) return bad(`${kind}[${i}].qty must be a whole number from 1 to ${MAX_RFQ_QTY}.`);
      const price = amount(o.price);
      if (!(Number.isFinite(price) && price >= 0)) return bad(`${kind}[${i}].price must be a number like 12.5.`);
      const line = { product: p ? p.id : '', name, qty, price };
      if (kind === 'items') Object.assign(line, { options: text(o.options), unit: UNITS.includes(o.unit) ? o.unit : (p && p.wholesale && p.wholesale.unit) || 'piece', hs: str(o.hs, 20).replace(/[^\d.\s]/g, '') });
      out.push(line);
    }
    return out;
  };
  const items = lines(r.items, 'items');
  const samples = lines(r.samples, 'samples');
  if (!items || !samples) return null;
  const sh = obj(r.shipping);
  const shipPrice = sh.price == null || sh.price === '' ? 0 : amount(sh.price);
  if (!(Number.isFinite(shipPrice) && shipPrice >= 0)) return bad('shipping.price must be a number like 85.');
  const discount = r.discount == null || r.discount === '' ? 0 : amount(r.discount);
  if (!(Number.isFinite(discount) && discount >= 0)) return bad('"discount" must be an amount like 10 (or 0).');
  const deposit = r.deposit == null || r.deposit === '' ? 0 : amount(r.deposit);
  if (!(Number.isFinite(deposit) && deposit >= 0 && deposit <= 100)) return bad('"deposit" must be a percentage from 0 to 100.');
  // The amount of a deposit that was received (set by the admin when you record it).
  const depositAmount = r.depositAmount == null || r.depositAmount === '' ? null : amount(r.depositAmount);
  if (depositAmount !== null && !(Number.isFinite(depositAmount) && depositAmount >= 0)) return bad('"depositAmount" must be the amount received, like 238.20.');
  const weight = Array.isArray(sh.weight) && Number(sh.weight[0]) > 0 && ['kilogram', 'pound'].includes(sh.weight[1]) ? [Number(sh.weight[0]), sh.weight[1]] : null;
  const box = Array.isArray(sh.boxSize) && sh.boxSize.length === 4 && sh.boxSize.slice(0, 3).every((x) => Number(x) > 0) && ['centimeter', 'inch'].includes(sh.boxSize[3]) ? [...sh.boxSize.slice(0, 3).map(Number), sh.boxSize[3]] : null;
  if (sh.weight && !weight) warnings.push(`${label}: shipping.weight must look like [42, "kilogram"]. It was ignored.`);
  if (sh.boxSize && !box) warnings.push(`${label}: shipping.boxSize must look like [60, 40, 40, "centimeter"]. It was ignored.`);
  const status = QUOTE_STATUS.includes(r.status) ? r.status : 'draft';
  if (r.status && r.status !== status) warnings.push(`${label}: status "${r.status}" is unknown; "draft" is used. Use one of ${QUOTE_STATUS.join(', ')}.`);
  const lang = packs[r.lang] ? r.lang : s.language;
  if (r.lang && lang !== r.lang) warnings.push(`${label}: there is no language pack "${r.lang}"; the quote is shown in ${s.language}.`);
  const p = obj(r.paid);
  const q = {
    id,
    ref: str(r.ref, 40) || id.toUpperCase(),
    created: day(r.created),
    lang,
    currency,
    buyer: { name: str(b.name, 100), company: str(b.company, 100), country: /^[A-Z]{2}$/.test(b.country || '') ? b.country : '' },
    items,
    samples,
    shipping: {
      price: shipPrice,
      method: SHIP_METHODS.includes(sh.method) ? sh.method : '',
      incoterm: INCOTERMS.includes(sh.incoterm) ? sh.incoterm : '',
      weight,
      boxes: Number.isInteger(Number(sh.boxes)) && Number(sh.boxes) > 0 ? Number(sh.boxes) : 0,
      boxSize: box,
    },
    discount,
    deposit,
    depositAmount,
    leadTime: period(r.leadTime, 'leadTime', label, warnings),
    validUntil: day(r.validUntil),
    origin: /^[A-Z]{2}$/.test(r.origin || '') ? r.origin : s.wholesale.origin,
    terms: text(r.terms),
    status,
    paid: { deposit: day(p.deposit) || null, balance: day(p.balance) || null, full: day(p.full) || null },
    timeline: arr(r.timeline).map((e) => {
      const o = obj(e);
      const photos = arr(o.photos).filter((x) => typeof x === 'string');
      for (const x of photos) if (!existsSync(join(dir, x))) warnings.push(`${label}: photo "${x}" was not found in /shop.`);
      return { date: day(o.date), step: QUOTE_STATUS.includes(o.step) ? o.step : 'update', note: text(o.note), photos: photos.filter((x) => existsSync(join(dir, x))), tracking: str(o.tracking, 80) };
    }),
  };
  if (!Number.isFinite(quoteTotals(q, currency).total)) return bad('the totals could not be calculated. Check the prices and quantities.');
  return q;
}

export function loadShop(root, packs) {
  const errors = [];
  const warnings = [];
  const dir = join(root, 'shop');
  const raw = existsSync(join(dir, 'settings.json')) ? readJson(join(dir, 'settings.json'), 'shop/settings.json', errors) || {} : {};
  if (!existsSync(join(dir, 'settings.json'))) errors.push('shop/settings.json is missing.');

  const s = {};
  s.name = String(raw.name || 'My Shop').trim();
  s.tagline = text(raw.tagline);
  s.description = text(raw.description);
  s.about = text(raw.about);
  s.logo = typeof raw.logo === 'string' ? raw.logo : '';
  s.cover = typeof raw.cover === 'string' ? raw.cover : '';
  s.color = /^#[0-9a-f]{6}$/i.test(raw.color || '') ? raw.color : '#0f766e';
  s.address = text(raw.address);
  s.country = /^[A-Z]{2}$/.test(raw.country || '') ? raw.country : '';
  // SHOP_URL (environment variable) wins, for builds made outside the admin.
  const url = process.env.SHOP_URL || raw.url || '';
  s.url = /^https?:\/\/[^/\s]+/i.test(url) ? String(url).replace(/\/+$/, '') : '';
  s.repo = /^[\w.-]+\/[\w.-]+$/.test(raw.repo || '') ? raw.repo : '';
  s.demo = raw.demo === true;
  s.poweredBy = raw.poweredBy !== false;

  // Languages
  s.language = packs[raw.language] ? raw.language : 'en';
  if (raw.language && !packs[raw.language]) errors.push(`shop/settings.json: "language" is "${raw.language}", but there is no locales/${raw.language}.json.`);
  // SHOP_LANGUAGES=all builds every language pack (used for testing layouts).
  const langs = raw.languages === 'all' || process.env.SHOP_LANGUAGES === 'all' ? Object.keys(packs) : arr(raw.languages);
  s.languages = [s.language];
  for (const l of langs) {
    if (!packs[l]) { warnings.push(`shop/settings.json: language "${l}" has no pack in /locales and was skipped.`); continue; }
    if (!s.languages.includes(l)) s.languages.push(l);
  }

  // Currency
  const cur = String(raw.currency || 'USD').toUpperCase();
  const known = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('currency') : [cur];
  s.currency = known.includes(cur) ? cur : 'USD';
  if (!known.includes(cur)) errors.push(`shop/settings.json: "${raw.currency}" is not a currency code. Use a 3-letter code such as USD, EUR, THB or KRW.`);

  // Contact channels and social links
  s.contacts = arr(raw.contacts)
    .map((c) => ({ type: String(obj(c).type || '').toLowerCase(), value: String(obj(c).value || '').trim() }))
    .filter((c) => {
      if (!c.value) return false;
      if (!CONTACT_TYPES.includes(c.type)) { warnings.push(`shop/settings.json: unknown contact type "${c.type}".`); return false; }
      return true;
    });
  s.social = arr(raw.social)
    .map((c) => ({ type: String(obj(c).type || '').toLowerCase(), url: String(obj(c).url || '').trim() }))
    .filter((c) => SOCIAL_TYPES.includes(c.type) && /^https:\/\//.test(c.url));

  // Categories
  s.categories = arr(raw.categories)
    .map((c) => ({ id: String(obj(c).id || ''), name: text(obj(c).name) }))
    .filter((c) => {
      if (!ID.test(c.id)) { errors.push(`shop/settings.json: category id "${c.id}" may only use a-z, 0-9 and "-".`); return false; }
      return true;
    });

  // Reviews and reputation
  const rv = obj(raw.reviews);
  const g = obj(rv.google);
  const embed = String(g.embed || '').match(/https:\/\/www\.google\.com\/maps\/embed\?[^"'\s<>]+/);
  s.reviews = {
    google: {
      url: /^https:\/\/(maps\.app\.goo\.gl|goo\.gl\/maps|(www\.)?google\.[a-z.]+\/maps|maps\.google\.[a-z.]+|g\.page)\//.test(g.url || '') ? g.url : '',
      embed: embed ? embed[0].replace(/&amp;/g, '&') : '',
      write: /^https:\/\/(g\.page|search\.google\.com|www\.google\.com|maps\.app\.goo\.gl)\//.test(g.write || '') ? g.write : '',
    },
    facebook: /^https:\/\/(www\.|m\.|web\.)?(facebook|fb)\.com\/[^\s"'<>]+$/.test(rv.facebook || '') ? rv.facebook : '',
    featured: arr(rv.featured)
      .map((r) => ({
        name: String(obj(r).name || '').trim(),
        rating: Math.max(0, Math.min(5, Math.round(num(obj(r).rating, 0)))),
        text: text(obj(r).text),
        source: String(obj(r).source || '').trim(),
        url: /^https:\/\//.test(obj(r).url || '') ? obj(r).url : '',
        date: String(obj(r).date || '').trim(),
        sample: obj(r).sample === true,
      }))
      .filter((r) => r.name && pick(r.text, 'en', s.language)),
  };
  if (g.embed && !embed) warnings.push('shop/settings.json: reviews.google.embed must be the src of a Google Maps embed (https://www.google.com/maps/embed?...).');

  // Payments
  const p = obj(raw.payments);
  s.payments = {
    stripe: { enabled: obj(p.stripe).enabled !== false },
    paypal: { enabled: obj(p.paypal).enabled !== false },
    bank: { enabled: obj(p.bank).enabled === true, details: text(obj(p.bank).details), qr: typeof obj(p.bank).qr === 'string' ? obj(p.bank).qr : '' },
    cod: { enabled: obj(p.cod).enabled === true, note: text(obj(p.cod).note) },
    chat: { enabled: obj(p.chat).enabled !== false },
  };
  if (s.payments.bank.enabled && !pick(s.payments.bank.details, s.language, s.language)) warnings.push('shop/settings.json: bank transfer is on, but payments.bank.details is empty.');

  // Shipping
  const sh = obj(raw.shipping);
  s.shipping = {
    enabled: sh.enabled !== false,
    zones: arr(sh.zones)
      .map((z) => ({
        name: text(obj(z).name),
        countries: arr(obj(z).countries).map((c) => String(c).toUpperCase()).filter((c) => c === '*' || /^[A-Z]{2}$/.test(c)),
        price: Math.max(0, num(obj(z).price)),
        freeOver: Math.max(0, num(obj(z).freeOver)),
        days: String(obj(z).days || '').trim(),
      }))
      .filter((z) => z.countries.length),
    pickup: { enabled: obj(sh.pickup).enabled === true, note: text(obj(sh.pickup).note) },
  };
  if (s.shipping.enabled && !s.shipping.zones.length && !s.shipping.pickup.enabled) {
    warnings.push('shop/settings.json: shipping is on but has no zones; customers cannot order items that need shipping.');
  }

  const po = obj(raw.policies);
  s.policies = { shipping: text(po.shipping), returns: text(po.returns), privacy: text(po.privacy), terms: text(po.terms) };

  // Wholesale: volume prices, quote requests and quotations. Off by default.
  const w = obj(raw.wholesale);
  s.wholesale = {
    enabled: w.enabled === true,
    origin: /^[A-Z]{2}$/.test(w.origin || '') ? w.origin : s.country,
    taxId: str(w.taxId, 60),
    talk: w.talk !== false,
    talkUrl: /^https:\/\/[^\s"'<>]+$/.test(w.talkUrl || '') ? String(w.talkUrl).replace(/\/+$/, '') : TALK_URL,
  };

  // Products: one JSON file per product, the file name is the URL slug.
  const pdir = join(dir, 'products');
  const products = [];
  if (existsSync(pdir)) {
    for (const f of readdirSync(pdir).filter((x) => x.endsWith('.json')).sort()) {
      const id = f.slice(0, -5);
      const label = `shop/products/${f}`;
      if (!ID.test(id)) { errors.push(`${label}: the file name may only use a-z, 0-9 and "-" (it becomes the web address).`); continue; }
      const r = readJson(join(pdir, f), label, errors);
      if (!r) continue;
      if (r.hidden === true) continue;
      if (!pick(r.name, s.language, s.language)) { errors.push(`${label}: "name" is empty.`); continue; }
      const price = Number(r.price);
      if (!Number.isFinite(price) || price < 0) { errors.push(`${label}: "price" must be a number like 12.5.`); continue; }
      const images = arr(r.images).filter((x) => typeof x === 'string');
      for (const img of images) if (!existsSync(join(dir, img))) warnings.push(`${label}: image "${img}" was not found in /shop.`);
      const category = typeof r.category === 'string' ? r.category : '';
      if (category && !s.categories.some((c) => c.id === category)) warnings.push(`${label}: category "${category}" is not listed in settings.json categories.`);
      products.push({
        id,
        name: text(r.name),
        description: text(r.description),
        price,
        compareAt: Number(r.compareAt) > price ? Number(r.compareAt) : 0,
        category,
        images: images.filter((x) => existsSync(join(dir, x))),
        options: arr(r.options)
          .map((o) => ({
            name: text(obj(o).name),
            values: arr(obj(o).values).map((v) => ({ name: text(obj(v).name), price: num(obj(v).price), soldOut: obj(v).soldOut === true })).filter((v) => pick(v.name, s.language, s.language)),
          }))
          .filter((o) => o.values.length),
        soldOut: r.soldOut === true,
        ship: r.shipping !== false,
        order: num(r.order, 1000),
        wholesale: wholesaleBlock(r.wholesale, label, s.currency, errors, warnings),
      });
    }
  }
  products.sort((a, b) => a.order - b.order || pick(a.name, s.language).localeCompare(pick(b.name, s.language)));

  // Quotes: one JSON file per quotation, made in the admin.
  const qdir = join(dir, 'quotes');
  const quotes = [];
  if (existsSync(qdir)) {
    for (const f of readdirSync(qdir).filter((x) => x.endsWith('.json')).sort()) {
      const id = f.slice(0, -5);
      const label = `shop/quotes/${f}`;
      if (!QUOTE_ID.test(id)) { errors.push(`${label}: the file name must be 12 letters (a-z) and numbers. It is the secret part of the quote link; the admin makes it.`); continue; }
      const r = readJson(join(qdir, f), label, errors);
      if (!r) continue;
      const q = quoteFile(r, id, label, s, products, packs, dir, errors, warnings);
      if (q) quotes.push(q);
    }
  }

  return { settings: s, products, quotes, errors, warnings };
}

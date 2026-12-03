// Loads and checks the shop data in /shop. Problems are collected with the file
// name so the build log can say exactly what to fix. If the build fails,
// Cloudflare keeps the last working version of the shop online.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pick } from './i18n.js';

export const CONTACT_TYPES = ['whatsapp', 'telegram', 'line', 'messenger', 'instagram', 'email', 'phone', 'sms', 'kakao', 'viber', 'zalo', 'wechat', 'signal'];
export const SOCIAL_TYPES = ['facebook', 'instagram', 'tiktok', 'youtube', 'x', 'line', 'website'];
export const PAYMENT_METHODS = ['stripe', 'paypal', 'bank', 'cod', 'chat'];
const ID = /^[a-z0-9][a-z0-9-]{0,79}$/;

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
      });
    }
  }
  products.sort((a, b) => a.order - b.order || pick(a.name, s.language).localeCompare(pick(b.name, s.language)));

  return { settings: s, products, errors, warnings };
}

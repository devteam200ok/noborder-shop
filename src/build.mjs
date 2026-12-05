#!/usr/bin/env node
// NoBorder Shop build: turns /shop (your data) and /locales (language packs)
// into a static website in /dist. Node.js 18+ only, no dependencies.
//
//   node src/build.mjs          build the shop into dist/
//   node src/build.mjs --check  only check the data and language packs

import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { html, minify, attrs, plain } from './lib/html.js';
import { loadLocales, translator, pick, unitTable } from './lib/i18n.js';
import { loadShop } from './lib/data.js';
import { imageSize } from './lib/images.js';
import { PAYPAL_CURRENCIES, QUOTE_PARTS, UNITS, unitText } from './shared/order.js';
import * as shopPages from './pages/shop.js';
import * as checkoutPages from './pages/checkout.js';
import * as wholesalePages from './pages/wholesale.js';
import { admin as adminPage } from './pages/admin.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'dist');
const CHECK = process.argv.includes('--check');
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const t0 = Date.now();

// ---------------------------------------------------------------- load + check
const packs = loadLocales(join(ROOT, 'locales'));
const shop = loadShop(ROOT, packs);
for (const w of shop.warnings) console.warn(`  ! ${w}`);
if (shop.errors.length) {
  console.error('\nThe shop could not be built. Please fix:\n');
  for (const e of shop.errors) console.error(`  ✗ ${e}`);
  console.error('\nYour shop stays online with its last working version until this is fixed.\n');
  process.exit(1);
}
if (CHECK) {
  console.log(`✓ Data OK: ${shop.products.length} products, ${shop.quotes.length} quotes, ${shop.settings.languages.length} languages, ${Object.keys(packs).length} language packs.`);
  process.exit(0);
}

const s = shop.settings;
const products = shop.products;
const quotes = shop.quotes;
// Wholesale (volume prices, quote requests) is shown only when the owner turns it on.
// Quote pages are built in any case: buyers may still have their links.
const WS = s.wholesale.enabled;
const UNIT_TABLE = unitTable(packs);
const units = (lang, unit, n) => unitText(UNIT_TABLE, lang, unit, n);

// ---------------------------------------------------------------- build info
function readGit() {
  const info = { sha: '', repo: '', branch: '' };
  try {
    const cfg = readFileSync(join(ROOT, '.git', 'config'), 'utf8');
    const url = /\[remote "origin"\][^[]*?url\s*=\s*(\S+)/.exec(cfg)?.[1] || '';
    const m = /github\.com[:/]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(url);
    if (m) info.repo = `${m[1]}/${m[2]}`;
    const head = readFileSync(join(ROOT, '.git', 'HEAD'), 'utf8').trim();
    if (head.startsWith('ref: ')) {
      const ref = head.slice(5);
      info.branch = ref.replace('refs/heads/', '');
      const loose = join(ROOT, '.git', ref);
      if (existsSync(loose)) info.sha = readFileSync(loose, 'utf8').trim();
      else {
        const packed = readFileSync(join(ROOT, '.git', 'packed-refs'), 'utf8');
        info.sha = new RegExp(`^([0-9a-f]{40}) ${ref}$`, 'm').exec(packed)?.[1] || '';
      }
    } else info.sha = head;
  } catch { /* not a git checkout */ }
  return info;
}
const git = readGit();
let workerName = '';
try {
  const w = readFileSync(join(ROOT, 'wrangler.jsonc'), 'utf8').replace(/^\s*\/\/.*$/gm, '');
  workerName = /"name"\s*:\s*"([^"]+)"/.exec(w)?.[1] || '';
} catch { /* optional */ }
const build = {
  id: (process.env.WORKERS_CI_COMMIT_SHA || process.env.CF_PAGES_COMMIT_SHA || git.sha || String(Date.now())).slice(0, 12),
  time: new Date().toISOString(),
  repo: s.repo || git.repo,
  branch: process.env.WORKERS_CI_BRANCH || process.env.CF_PAGES_BRANCH || git.branch || 'main',
  host: process.env.CF_PAGES ? 'pages' : 'workers',
  worker: workerName,
  version: pkg.version,
};

// ---------------------------------------------------------------- output helpers
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
let fileCount = 0;
function write(rel, content) {
  const file = join(OUT, rel);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
  fileCount++;
}
const hash = (buf) => createHash('sha256').update(buf).digest('hex').slice(0, 10);

// Plain browser scripts: shared modules are inlined, "export" is dropped.
function bundle(files) {
  const body = files.map((f) => readFileSync(join(ROOT, f), 'utf8')
    .replace(/^import .*$/gm, '')
    .replace(/^export (?=(const|let|function|async function|class) )/gm, '')
  ).join('\n');
  return `(() => {\n'use strict';\n${body}\n})();\n`;
}

// Readable text colour on the brand colour.
function ink(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return lum > 0.4 ? '#111827' : '#ffffff';
}

const assets = {};
function emit(name, content) {
  const ext = name.split('.').pop();
  const base = name.slice(0, -ext.length - 1);
  const file = `assets/${base}.${hash(content)}.${ext}`;
  write(file, content);
  assets[name] = '/' + file;
}
emit('shop.css', `:root{--brand:${s.color};--brand-ink:${ink(s.color)}}\n` + readFileSync(join(ROOT, 'src/assets/shop.css'), 'utf8'));
emit('shop.js', bundle(['src/assets/shop.js']));
emit('checkout.js', bundle(['src/shared/order.js', 'src/assets/checkout.js']));
emit('admin.css', readFileSync(join(ROOT, 'src/assets/admin.css'), 'utf8'));
emit('admin.js', bundle(['src/shared/icons.js', 'src/shared/order.js', 'src/assets/admin.js']));
emit('wholesale.js', bundle(['src/shared/order.js', 'src/assets/wholesale.js']));
emit('doc.css', readFileSync(join(ROOT, 'src/assets/doc.css'), 'utf8'));
emit('doc.js', bundle(['src/assets/doc.js']));

// Shop images are copied as they are. A file named "x.sm.webp" next to
// "x.webp" is used as the small version in product grids.
const shopDir = join(ROOT, 'shop');
if (existsSync(join(shopDir, 'images'))) cpSync(join(shopDir, 'images'), join(OUT, 'images'), { recursive: true });

const sizeCache = new Map();
function size(rel) {
  if (!sizeCache.has(rel)) sizeCache.set(rel, imageSize(join(shopDir, rel)));
  return sizeCache.get(rel);
}
const urlOf = (rel) => '/' + rel.split('/').map(encodeURIComponent).join('/');
function img(rel, o = {}) {
  const dim = size(rel);
  const smRel = rel.replace(/(\.[a-z0-9]+)$/i, '.sm$1');
  const sm = existsSync(join(shopDir, smRel)) ? size(smRel) : null;
  const a = {
    src: o.small && sm ? urlOf(smRel) : urlOf(rel),
    srcset: sm && dim ? `${urlOf(smRel)} ${sm.w}w, ${urlOf(rel)} ${dim.w}w` : null,
    sizes: sm && dim ? o.sizes || '100vw' : null,
    width: dim ? dim.w : null,
    height: dim ? dim.h : null,
    alt: o.alt ?? '',
    class: o.cls || null,
    loading: o.eager ? null : 'lazy',
    decoding: 'async',
    fetchpriority: o.priority ? 'high' : null,
  };
  return html`<img${attrs(a)}>`;
}

// Favicon: the logo if there is one, otherwise the first letter on the brand colour.
let favicon = '/favicon.svg';
if (s.logo && existsSync(join(shopDir, s.logo))) favicon = urlOf(s.logo);
const letter = [...(s.name.trim() || 'S')][0].toUpperCase().replace(/[<&>"]/g, '');
write('favicon.svg', `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="${s.color}"/><text x="32" y="43" font-family="system-ui,sans-serif" font-size="34" font-weight="700" text-anchor="middle" fill="${ink(s.color)}">${letter}</text></svg>`);

// ---------------------------------------------------------------- pages
const langs = s.languages.map((c) => packs[c]);
function makeCtx(code) {
  const pack = packs[code];
  const prefix = code === s.language ? '' : '/' + pack.path;
  return {
    s, packs, pack, lang: code, locale: code, langs, products, build, favicon,
    t: translator(packs, code),
    tFor: (c) => translator(packs, c),
    prefix,
    href: (p) => prefix + p,
    hrefFor: (c, p) => (c === s.language ? '' : '/' + packs[c].path) + p,
    abs: (p) => (s.url ? s.url + p : ''),
    img,
    asset: (n) => assets[n],
    units: (unit, n, lang = code) => units(lang, unit, n),
  };
}

// Quote pages can be in any of the 52 languages, also ones the shop does not
// offer. Their header and footer link to the shop in the default language then.
function makeQuoteCtx(code) {
  const ctx = makeCtx(code);
  if (!s.languages.includes(code)) {
    ctx.prefix = '';
    ctx.href = (p) => p;
  }
  return ctx;
}

const sitemap = [];
let pageCount = 0;
function out(ctx, path, doc, index = true) {
  const rel = (ctx.prefix + path).replace(/^\//, '');
  write(rel.endsWith('/') || rel === '' ? `${rel}index.html` : rel, minify(String(doc)));
  pageCount++;
  if (index) sitemap.push(path);
}

for (const l of langs) {
  const ctx = makeCtx(l.code);
  out(ctx, '/', shopPages.home(ctx));
  for (const c of s.categories) if (products.some((p) => p.category === c.id)) out(ctx, `/category/${c.id}/`, shopPages.category(ctx, c));
  for (const p of products) out(ctx, `/product/${p.id}/`, shopPages.product(ctx, p));
  out(ctx, '/about/', shopPages.about(ctx));
  out(ctx, '/policies/', shopPages.policies(ctx));
  out(ctx, '/cart/', checkoutPages.cart(ctx), false);
  out(ctx, '/order/', checkoutPages.order(ctx), false);
  if (WS) out(ctx, '/quote/', wholesalePages.rfq(ctx));
}
const def = makeCtx(s.language);
write('404.html', minify(String(shopPages.notFound(def))));

// Quotations: /q/<id>/ in the buyer's language, /q/<id>/<seller language>/ when
// the seller's language is different, and three printable documents.
const today = build.time.slice(0, 10);
for (const q of quotes) {
  const two = q.lang !== s.language;
  const buyerPath = `/q/${q.id}/`;
  const sellerPath = two ? `/q/${q.id}/${packs[s.language].path}/` : buyerPath;
  const docs = { proforma: `/q/${q.id}/proforma/`, invoice: `/q/${q.id}/invoice/`, packing: `/q/${q.id}/packing/` };
  const page = (path, doc) => { write(`${path.slice(1)}index.html`, minify(String(doc))); pageCount++; };
  const tS = translator(packs, s.language);
  // Chat messages from the buyer's page are repeated in the seller's language.
  const sellerMsg = two ? { lang: s.language, t: Object.fromEntries(['quote.msgAsk', 'quote.msgPay', 'quote.msgPaid', ...QUOTE_PARTS.map((x) => `quote.part.${x}`)].map((k) => [k, tS(k)])) } : null;
  page(buyerPath, wholesalePages.quote(makeQuoteCtx(q.lang), q, { today, self: buyerPath, docs, partner: s.language, seller: sellerMsg, other: two ? { lang: s.language, native: packs[s.language].native, href: sellerPath } : null }));
  if (two) page(sellerPath, wholesalePages.quote(makeQuoteCtx(s.language), q, { today, self: sellerPath, docs, partner: q.lang, seller: null, other: { lang: q.lang, native: packs[q.lang].native, href: buyerPath } }));
  for (const kind of Object.keys(docs)) page(docs[kind], wholesalePages.doc(makeQuoteCtx(s.language), q, kind, { tB: translator(packs, q.lang), bPack: packs[q.lang], back: buyerPath, units }));
  // What the Worker needs to take a payment: numbers, status and labels.
  const labels = {};
  for (const code of new Set([q.lang, s.language])) {
    const tr = translator(packs, code);
    const pct = new Intl.NumberFormat(code).format(q.deposit);
    labels[code] = Object.fromEntries(QUOTE_PARTS.map((part) => [part, tr('quote.payLine', { ref: q.ref, part: tr(`quote.part.${part}`, { pct }) }).slice(0, 200)]));
  }
  write(`data/quotes/${q.id}.json`, JSON.stringify({
    ...wholesalePages.quoteNumbers(q),
    title: (q.buyer.company || q.buyer.name).slice(0, 100),
    labels,
    paths: { [q.lang]: buyerPath, [s.language]: sellerPath },
  }));
}

// ---------------------------------------------------------------- data for the browser and the Worker
const L = (v, code) => pick(v, code, s.language);
const prodData = (code) => Object.fromEntries(products.map((p) => {
  const w = WS ? p.wholesale : null;
  return [p.id, {
    name: code ? L(p.name, code) : p.name,
    price: p.price,
    soldOut: p.soldOut,
    ship: p.ship,
    image: p.images[0] ? urlOf(existsSync(join(shopDir, p.images[0].replace(/(\.[a-z0-9]+)$/i, '.sm$1'))) ? p.images[0].replace(/(\.[a-z0-9]+)$/i, '.sm$1') : p.images[0]) : '',
    options: p.options.map((o) => ({ name: code ? L(o.name, code) : o.name, values: o.values.map((v) => ({ name: code ? L(v.name, code) : v.name, price: v.price, soldOut: v.soldOut })) })),
    // Volume prices: priceOrder() uses tiers and cart in the browser and the Worker alike.
    ...(w ? { wholesale: true, cart: w.cart, tiers: w.tiers, unit: w.unit, moq: w.moq, custom: w.custom, sample: w.sample } : {}),
  }];
}));
const usedUnits = [...new Set(['piece', 'box', ...products.filter((p) => p.wholesale).map((p) => p.wholesale.unit)])];

const sellerT = translator(packs, s.language);
const pickKeys = (tr, prefixes) => {
  const out = {};
  for (const k of Object.keys(packs.en.strings)) if (prefixes.some((p) => k.startsWith(p))) out[k] = tr(k);
  return out;
};

write('data/shop.json', JSON.stringify({
  build: build.id,
  repo: build.repo,
  name: s.name,
  lang: s.language,
  langs: s.languages,
  currency: s.currency,
  url: s.url,
  demo: s.demo,
  payments: Object.fromEntries(Object.entries(s.payments).map(([k, v]) => [k, v.enabled])),
  shipping: s.shipping,
  contacts: s.contacts,
  products: prodData(''),
  locales: Object.fromEntries(Object.values(packs).map((p) => [p.code, { name: p.name, native: p.native, stripe: p.stripe, paypal: p.paypal, ai: p.ai, shipping: translator(packs, p.code)('cart.shipping') }])),
  t: pickKeys(sellerT, ['notify.', 'checkout.pay.', 'cart.', 'checkout.name', 'checkout.phone', 'checkout.email', 'checkout.note', 'checkout.address', 'checkout.pickup', 'order.ref', ...(WS || quotes.length ? ['rfq.msg.', 'ws.custom.', 'quote.part.'] : [])]),
  wholesale: WS,
  units: WS || quotes.length ? unitTable(packs, { units: UNITS, langs: [s.language, 'en'] }) : undefined,
}));

for (const l of langs) {
  const ctx = makeCtx(l.code);
  const seller = l.code === s.language ? null : {
    lang: s.language,
    t: pickKeys(sellerT, ['msg.', 'cart.', 'checkout.', 'order.ref', ...(WS ? ['rfq.msg.', 'ws.custom.'] : [])]),
    products: Object.fromEntries(products.map((p) => [p.id, { name: L(p.name, s.language), options: p.options.map((o) => ({ name: L(o.name, s.language), values: o.values.map((v) => L(v.name, s.language)) })) }])),
  };
  write(`data/${l.code}.json`, JSON.stringify({
    build: build.id,
    lang: l.code,
    currency: s.currency,
    products: Object.fromEntries(Object.entries(prodData(l.code)).map(([id, p]) => [id, { ...p, url: ctx.href(`/product/${id}/`) }])),
    shipping: {
      enabled: s.shipping.enabled,
      zones: s.shipping.zones.map((z) => ({ ...z, name: L(z.name, l.code) })),
      pickup: { enabled: s.shipping.pickup.enabled, note: L(s.shipping.pickup.note, l.code) },
    },
    seller,
    // Unit words with plural forms ("20 pieces") for the cart and the quote request.
    units: WS ? unitTable(packs, { units: usedUnits, langs: [l.code, s.language, 'en'] }) : undefined,
  }));
}

// ---------------------------------------------------------------- admin
for (const p of Object.values(packs)) write(`locales/${p.code}.json`, JSON.stringify(p.strings));
const adminMeta = {
  build,
  shop: { name: s.name, language: s.language, languages: s.languages, url: s.url, demo: s.demo, currency: s.currency },
  langs: Object.values(packs).map((p) => ({ code: p.code, name: p.name, native: p.native, dir: p.dir, ai: p.ai })),
  currencies: typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('currency') : [],
  paypalCurrencies: PAYPAL_CURRENCIES,
  docs: 'https://www.nobordermarket.org/docs/',
  upstream: 'devteam200ok/noborder-shop',
};
write('admin/index.html', minify(String(adminPage(def, adminMeta))));
if (s.demo) {
  // Demo shops let visitors look around the admin without saving anything.
  // Real quotes stay out: only files marked "sample": true are shown.
  const raw = { 'shop/settings.json': readFileSync(join(shopDir, 'settings.json'), 'utf8') };
  for (const f of readdirSync(join(shopDir, 'products')).filter((x) => x.endsWith('.json'))) raw[`shop/products/${f}`] = readFileSync(join(shopDir, 'products', f), 'utf8');
  const sample = (text) => { try { return JSON.parse(text).sample === true; } catch { return false; } };
  if (existsSync(join(shopDir, 'quotes'))) {
    for (const f of readdirSync(join(shopDir, 'quotes')).filter((x) => x.endsWith('.json'))) {
      const text = readFileSync(join(shopDir, 'quotes', f), 'utf8');
      if (sample(text)) raw[`shop/quotes/${f}`] = text;
    }
  }
  write('admin/demo.json', JSON.stringify(raw));
}

// ---------------------------------------------------------------- site files
const robots = ['User-agent: *', 'Allow: /', 'Disallow: /api/', 'Disallow: /admin/', 'Disallow: /cart/', 'Disallow: /order/', 'Disallow: /*/cart/', 'Disallow: /*/order/'];
if (s.url) robots.push('', `Sitemap: ${s.url}/sitemap.xml`);
write('robots.txt', robots.join('\n') + '\n');

if (s.url) {
  const day = build.time.slice(0, 10);
  const alt = (p) => langs.length > 1 ? langs.map((l) => `<xhtml:link rel="alternate" hreflang="${l.code}" href="${s.url}${def.hrefFor(l.code, p)}"/>`).join('') : '';
  const urls = [...new Set(sitemap)].flatMap((p) => langs.map((l) => `<url><loc>${s.url}${def.hrefFor(l.code, p)}</loc><lastmod>${day}</lastmod>${alt(p)}</url>`));
  write('sitemap.xml', `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${urls.join('\n')}\n</urlset>\n`);
}

write('manifest.webmanifest', JSON.stringify({
  name: s.name, short_name: s.name.slice(0, 24), start_url: '/', display: 'minimal-ui',
  background_color: '#ffffff', theme_color: s.color,
  icons: [{ src: favicon, sizes: 'any', type: favicon.endsWith('.svg') ? 'image/svg+xml' : 'image/png' }],
}));

const llms = [`# ${s.name}`, '', `> ${plain(L(s.tagline, s.language) || L(s.description, s.language))}`, '', '## Products', ''];
for (const p of products) llms.push(`- [${L(p.name, s.language)}](${def.abs(def.href(`/product/${p.id}/`)) || `/product/${p.id}/`}): ${p.price} ${s.currency}${p.soldOut ? ' (sold out)' : ''}`);
write('llms.txt', llms.join('\n') + '\n');

const frames = ['https://www.google.com', 'https://www.facebook.com'].join(' ');
const csp = (extra = {}) => Object.entries({
  'default-src': "'self'",
  'img-src': "'self' data: blob:",
  'style-src': "'self'",
  // Cloudflare Web Analytics (cookie-free) is allowed in case the owner turns it on.
  'script-src': "'self' https://static.cloudflareinsights.com",
  'connect-src': "'self' https://cloudflareinsights.com",
  'frame-src': frames,
  'form-action': "'self'",
  'base-uri': "'self'",
  'object-src': "'none'",
  'frame-ancestors': "'self'",
  ...extra,
}).map(([k, v]) => `${k} ${v}`).join('; ');
write('_headers', `/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
  Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=()
  Content-Security-Policy: ${csp()}

/assets/*
  Cache-Control: public, max-age=31536000, immutable

/data/*
  Cache-Control: public, max-age=0, must-revalidate

/q/*
  X-Robots-Tag: noindex, nofollow

/images/quotes/*
  X-Robots-Tag: noindex, nofollow

/admin/*
  ! Content-Security-Policy
  X-Robots-Tag: noindex, nofollow
  Cache-Control: no-cache
  Content-Security-Policy: ${csp({ 'connect-src': "'self' https://api.github.com https://api.telegram.org https://cloudflareinsights.com", 'img-src': "'self' data: blob: https://avatars.githubusercontent.com", 'frame-src': "'none'", 'frame-ancestors': "'none'" })}
`);
write('_routes.json', JSON.stringify({ version: 1, include: ['/api/*'], exclude: [] }));

console.log(`✓ Built ${s.name}: ${pageCount} pages in ${langs.length} language(s), ${products.length} products${quotes.length ? `, ${quotes.length} quote(s)` : ''}, ${fileCount} files → ${relative(process.cwd(), OUT) || 'dist'}/ (${Date.now() - t0} ms)`);
if (!s.url) console.log('  i Tip: set "url" in shop/settings.json (the admin does it for you) to get a sitemap and share previews.');

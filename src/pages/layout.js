import { html, raw, attrs, json, plain } from '../lib/html.js';
import { pick } from '../lib/i18n.js';
import { svg } from '../shared/icons.js';
import { COUNTRIES, REGION_FIX } from '../shared/order.js';
import { contactLinks } from './parts.js';

export const icon = (name, cls) => raw(svg(name, cls));

// Strings the browser scripts need, per page type. "x." and "x*" are
// prefixes, anything else is one key.
const CLIENT_KEYS = {
  base: ['product.added', 'product.viewCart', 'common.close', 'lang.dismiss'],
  product: ['product.chooseOptions', 'product.from', 'msg.ask', 'order.copied', 'cart.volume'],
  cart: ['cart.', 'checkout.', 'msg.', 'order.copied', 'product.soldOut'],
  order: ['order.', 'cart.', 'checkout.', 'msg.'],
  rfq: ['rfq.', 'ws.custom.', 'ws.terms.', 'order.copied', 'checkout.processing'],
  quote: ['quote.part.', 'quote.pay*', 'quote.bank*', 'quote.msg*', 'quote.err.', 'quote.paid', 'quote.paidOn', 'quote.paidLocal', 'quote.dueNow', 'quote.dueLater', 'quote.expired', 'quote.canceledPay', 'quote.allPaid', 'checkout.processing', 'checkout.err.', 'checkout.error', 'order.copied'],
};

const regionTables = new Map();
function regionTable(lang) {
  if (!regionTables.has(lang)) {
    let dn = null;
    try { dn = new Intl.DisplayNames([lang], { type: 'region' }); } catch { dn = null; }
    const fix = REGION_FIX[lang] || {};
    regionTables.set(lang, Object.fromEntries(COUNTRIES.map((c) => { let n = c; try { n = fix[c] || (dn && dn.of(c)) || c; } catch { n = c; } return [c, n]; })));
  }
  return regionTables.get(lang);
}

function clientStrings(ctx, kind) {
  const keys = [...CLIENT_KEYS.base, ...(CLIENT_KEYS[kind] || [])];
  const all = { ...ctx.packs.en.strings, ...ctx.pack.strings };
  const out = {};
  for (const k of Object.keys(all)) {
    if (k.startsWith('_')) continue;
    if (keys.some((p) => (p.endsWith('*') ? k.startsWith(p.slice(0, -1)) : p.endsWith('.') ? k.startsWith(p) : k === p))) out[k] = ctx.t(k);
  }
  return out;
}

export function page(ctx, o) {
  const { s, lang, pack, t } = ctx;
  const path = o.path; // path without language prefix, e.g. "/product/mug/"
  const url = o.url || ctx.abs(ctx.href(path));
  const title = o.title;
  const description = plain(o.description || pick(s.description, lang, s.language) || pick(s.tagline, lang, s.language), 170);
  const ogImage = o.image ? ctx.abs('/' + o.image.replace(/^\//, '')) : s.cover ? ctx.abs('/' + s.cover) : s.logo ? ctx.abs('/' + s.logo) : '';
  const alternates = o.noindex || !s.url ? [] : ctx.langs.map((l) => ({ lang: l.code, href: ctx.abs(ctx.hrefFor(l.code, path)) }));

  // Offer the visitor's language if this page exists in it (shown by shop.js).
  // Quote pages exist only in the buyer's and the seller's language: no tips, no menu.
  const tips = {};
  for (const l of o.langMenu === false ? [] : ctx.langs) {
    if (l.code === lang) continue;
    const tl = ctx.tFor(l.code);
    tips[l.code] = { text: tl('lang.available', { language: l.native }), btn: tl('lang.switch'), close: tl('lang.dismiss'), href: ctx.hrefFor(l.code, path), dir: l.dir };
  }

  // Country names written at build time (Node.js has the data for every
  // language; Chrome has none for Khmer, Lao, Burmese and some others).
  const regions = ['cart', 'order', 'rfq', 'quote'].includes(o.kind)
    ? Object.fromEntries([...new Set([ctx.locale, s.language])].map((l) => [l, regionTable(l)]))
    : undefined;

  const data = {
    page: o.kind || 'page',
    regions,
    lang,
    locale: ctx.locale,
    prefix: ctx.prefix,
    currency: s.currency,
    build: ctx.build.id,
    demo: s.demo,
    t: clientStrings(ctx, o.kind),
    tips,
    ...(o.data || {}),
  };

  const langMenu = ctx.langs.length > 1 && o.langMenu !== false
    ? html`<details class="lang-menu">
        <summary aria-label="${t('nav.language')}">${icon('globe')}<span class="lang-code">${pack.native}</span></summary>
        <ul class="lang-list" role="list">
          ${ctx.langs.map((l) => html`<li><a ${attrs({ href: ctx.hrefFor(l.code, path), hreflang: l.code, lang: l.code, 'aria-current': l.code === lang ? 'true' : null })}>${l.native}</a></li>`)}
        </ul>
      </details>`
    : '';

  const logo = s.logo ? ctx.img(s.logo, { alt: '', cls: 'brand-logo', sizes: '40px', eager: true }) : '';
  const contacts = contactLinks(ctx, { compact: true });

  return html`<!doctype html>
<html ${attrs({ lang, dir: pack.dir })}>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${title}</title>
${description ? html`<meta name="description" content="${description}">` : ''}
${o.noindex ? raw('<meta name="robots" content="noindex">') : ''}
${s.url && !o.noindex ? html`<link rel="canonical" href="${url}">` : ''}
${alternates.map((a) => html`<link rel="alternate" hreflang="${a.lang}" href="${a.href}">`)}
${alternates.length > 1 ? html`<link rel="alternate" hreflang="x-default" href="${ctx.abs(ctx.hrefFor(s.language, path))}">` : ''}
<meta property="og:type" content="${o.ogType || 'website'}">
<meta property="og:title" content="${title}">
${description ? html`<meta property="og:description" content="${description}">` : ''}
${s.url ? html`<meta property="og:url" content="${url}">` : ''}
${ogImage ? html`<meta property="og:image" content="${ogImage}">` : ''}
<meta property="og:site_name" content="${s.name}">
${pack.og ? html`<meta property="og:locale" content="${pack.og}">` : ''}
<meta name="twitter:card" content="${ogImage ? 'summary_large_image' : 'summary'}">
<meta name="theme-color" content="${s.color}">
<link rel="icon" href="${ctx.favicon}">
<link rel="manifest" href="/manifest.webmanifest">
<link rel="stylesheet" href="${ctx.asset('shop.css')}">
${o.jsonld ? html`<script type="application/ld+json">${json(o.jsonld)}</script>` : ''}
</head>
<body class="${o.bodyClass || ''}">
<a class="skip" href="#main">${t('nav.skip')}</a>
${s.demo ? html`<aside class="demo-bar" aria-labelledby="demo-msg"><span id="demo-msg">${t('demo.banner')}</span></aside>` : ''}
<header class="hd">
  <div class="wrap hd-in">
    <a class="brand" href="${ctx.href('/')}">${logo}<span class="brand-name">${s.name}</span></a>
    <nav class="nav" aria-label="${t('nav.menu')}">
      <a href="${ctx.href('/')}#products">${t('nav.products')}</a>
      <a href="${ctx.href('/about/')}">${t('nav.about')}</a>
    </nav>
    <div class="hd-act">
      ${langMenu}
      <a class="cart-btn" href="${ctx.href('/cart/')}" aria-label="${t('nav.cart')}">${icon('cart')}<span class="cart-count" data-cart-count hidden>0</span></a>
    </div>
  </div>
</header>
<main id="main">
${o.body}
</main>
<footer class="ft">
  <div class="wrap ft-in">
    <div class="ft-brand">
      <strong>${s.name}</strong>
      ${pick(s.tagline, lang, s.language) ? html`<p>${pick(s.tagline, lang, s.language)}</p>` : ''}
      ${contacts ? html`<div class="ft-contact">${contacts}</div>` : ''}
    </div>
    <nav class="ft-nav" aria-label="${t('nav.policies')}">
      <a href="${ctx.href('/about/')}">${t('nav.about')}</a>
      <a href="${ctx.href('/policies/')}#shipping">${t('policies.shipping')}</a>
      <a href="${ctx.href('/policies/')}#returns">${t('policies.returns')}</a>
      <a href="${ctx.href('/policies/')}#privacy">${t('policies.privacy')}</a>
      ${s.wholesale.enabled ? html`<a href="${ctx.href('/quote/')}">${t('ws.footer')}</a>` : ''}
      <a href="${ctx.href('/cart/')}">${t('nav.cart')}</a>
    </nav>
    ${s.social.length ? html`<div class="ft-social">${s.social.map((x) => html`<a href="${x.url}" rel="noopener me" target="_blank" aria-label="${x.type}">${icon(x.type === 'website' ? 'globe' : x.type)}</a>`)}</div>` : ''}
  </div>
  <div class="wrap ft-bot">
    <span>© ${new Date().getUTCFullYear()} ${s.name}</span>
    ${s.poweredBy ? html`<a href="https://www.nobordermarket.org/" rel="noopener">${t('footer.poweredBy', { name: 'NoBorder Shop' })}</a>` : ''}
  </div>
</footer>
<div class="toast" data-toast role="status" aria-live="polite" hidden></div>
<script type="application/json" id="nb-data">${json(data)}</script>
<script src="${ctx.asset('shop.js')}" defer></script>
${o.script ? html`<script src="${ctx.asset(o.script)}" defer></script>` : ''}
</body>
</html>`;
}

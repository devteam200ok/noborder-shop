// Storefront pages: home, category, product, about, policies, 404.

import { html, raw, md, plain } from '../lib/html.js';
import { pick } from '../lib/i18n.js';
import { page, icon } from './layout.js';
import { grid, productCard, priceHtml, priceRange, contactLinks, reviewCards, trustLinks } from './parts.js';
import { box as wholesaleBox } from './wholesale.js';
import { formatMoney, toMinor, MAX_QTY, MAX_QTY_WHOLESALE } from '../shared/order.js';
import * as schema from '../lib/schema.js';

const L = (ctx, v) => pick(v, ctx.lang, ctx.s.language);

function chips(ctx, active = '') {
  if (ctx.s.categories.length < 1) return '';
  const used = ctx.s.categories.filter((c) => ctx.products.some((p) => p.category === c.id));
  if (used.length < 2) return '';
  return html`<nav class="cats" aria-label="${ctx.t('nav.products')}">
    <a class="cat${active ? '' : ' on'}" href="${ctx.href('/')}#products"${active ? '' : raw(' aria-current="page"')}>${ctx.t('home.all')}</a>
    ${used.map((c) => html`<a class="cat${active === c.id ? ' on' : ''}" href="${ctx.href(`/category/${c.id}/`)}"${active === c.id ? raw(' aria-current="page"') : ''}>${L(ctx, c.name)}</a>`)}
  </nav>`;
}

export function home(ctx) {
  const { s, t } = ctx;
  const tagline = L(ctx, s.tagline);
  const about = L(ctx, s.about);
  const firstPara = about.split(/\n{2,}/)[0] || '';
  const hasReviews = s.reviews.featured.length || s.reviews.google.url || s.reviews.facebook;
  const body = html`
<section class="hero${s.cover ? ' hero-cover' : ''}">
  ${s.cover ? ctx.img(s.cover, { alt: '', cls: 'hero-pic', sizes: '100vw', eager: true, priority: true }) : ''}
  <div class="wrap hero-in">
    <h1>${s.name}</h1>
    ${tagline ? html`<p class="hero-tag">${tagline}</p>` : ''}
    <a class="btn btn-primary btn-lg" href="#products">${t('home.shopNow')}${icon('arrowRight', 'i flip')}</a>
  </div>
</section>
<section id="products" class="wrap sec">
  <h2 class="sec-t">${t('home.products')}</h2>
  ${chips(ctx)}
  ${grid(ctx, ctx.products)}
</section>
${hasReviews ? html`<section class="sec sec-alt" aria-labelledby="h-reviews"><div class="wrap">
  <h2 class="sec-t" id="h-reviews">${t('home.reviews')}</h2>
  ${reviewCards(ctx, 3)}
  ${trustLinks(ctx)}
</div></section>` : ''}
${firstPara ? html`<section class="wrap sec about-snip" aria-labelledby="h-about">
  <h2 class="sec-t" id="h-about">${t('home.about')}</h2>
  <div class="prose">${md(firstPara)}</div>
  <a class="link-more" href="${ctx.href('/about/')}">${t('home.readMore')}${icon('arrowRight', 'i sm flip')}</a>
</section>` : ''}
${s.contacts.length ? html`<section class="sec sec-alt" aria-labelledby="h-contact"><div class="wrap center">
  <h2 class="sec-t" id="h-contact">${t('contact.title')}</h2>
  <p class="muted">${t('contact.text')}</p>
  ${contactLinks(ctx)}
</div></section>` : ''}`;

  return page(ctx, {
    kind: 'home',
    path: '/',
    title: tagline ? `${s.name} — ${tagline}` : s.name,
    description: L(ctx, s.description) || tagline,
    body,
    jsonld: schema.home(ctx),
  });
}

export function category(ctx, c) {
  const name = L(ctx, c.name);
  const items = ctx.products.filter((p) => p.category === c.id);
  const body = html`<section class="wrap sec">
  <nav class="crumbs" aria-label="Breadcrumb"><a href="${ctx.href('/')}">${ctx.t('nav.home')}</a><span aria-hidden="true">/</span><span>${name}</span></nav>
  <h1 class="page-t">${name}</h1>
  ${chips(ctx, c.id)}
  ${grid(ctx, items)}
</section>`;
  return page(ctx, {
    kind: 'category',
    path: `/category/${c.id}/`,
    title: `${name} — ${ctx.s.name}`,
    description: `${name}: ${items.map((p) => L(ctx, p.name)).slice(0, 6).join(', ')}`,
    body,
    jsonld: schema.category(ctx, c, items),
  });
}

export function product(ctx, p) {
  const { s, t } = ctx;
  const name = L(ctx, p.name);
  const desc = L(ctx, p.description);
  const cat = s.categories.find((c) => c.id === p.category);
  const cur = s.currency;
  const fmt = (n) => formatMoney(toMinor(n, cur), cur, ctx.locale);
  const { min, max } = priceRange(p);
  const ws = s.wholesale.enabled ? p.wholesale : null;

  const gallery = p.images.length
    ? html`<div class="gallery">
        <div class="g-main" data-gallery tabindex="0" aria-label="${name}">
          ${p.images.map((img, i) => html`<div class="g-slide" id="img-${i + 1}">${ctx.img(img, { alt: i === 0 ? name : `${name} (${i + 1})`, cls: 'g-pic', sizes: '(min-width: 900px) 560px, 100vw', eager: i === 0, priority: i === 0 })}</div>`)}
        </div>
        ${p.images.length > 1 ? html`<div class="g-thumbs">${p.images.map((img, i) => html`<a class="g-thumb${i === 0 ? ' on' : ''}" href="#img-${i + 1}" data-thumb="${i}" aria-label="${i + 1} / ${p.images.length}">${ctx.img(img, { alt: '', cls: 'g-tpic', sizes: '72px', small: true })}</a>`)}</div>` : ''}
      </div>`
    : html`<div class="gallery"><div class="g-main g-none">${icon('photo')}</div></div>`;

  const options = p.options.map((o, oi) => html`<fieldset class="opt">
    <legend>${L(ctx, o.name)}</legend>
    <div class="opt-vals">${o.values.map((v, vi) => html`<label class="pill${v.soldOut ? ' pill-out' : ''}">
      <input type="radio" name="o${oi}" value="${vi}"${v.soldOut ? raw(' disabled') : ''}${o.values.length === 1 ? raw(' checked') : ''} required>
      <span>${L(ctx, v.name)}${v.price ? html` <small>(${v.price > 0 ? '+' : '−'}${fmt(Math.abs(v.price))})</small>` : ''}</span>
    </label>`)}</div>
  </fieldset>`);

  const ship = !p.ship || !s.shipping.enabled
    ? html`<li>${icon('check')}<span>${t('product.noShipping')}</span></li>`
    : html`${s.shipping.zones.length ? html`<li>${icon('truck')}<span>${t('product.shipsTo', { places: s.shipping.zones.map((z) => L(ctx, z.name) || z.countries.join(', ')).join(' · ') })}</span></li>` : ''}
      ${s.shipping.pickup.enabled ? html`<li>${icon('store')}<span>${t('product.pickupOk')}</span></li>` : ''}`;

  const related = ctx.products.filter((x) => x.id !== p.id && (!p.category || x.category === p.category)).slice(0, 4);

  const body = html`<div class="wrap pd">
  <nav class="crumbs" aria-label="Breadcrumb"><a href="${ctx.href('/')}">${t('nav.home')}</a><span aria-hidden="true">/</span>${cat ? html`<a href="${ctx.href(`/category/${cat.id}/`)}">${L(ctx, cat.name)}</a><span aria-hidden="true">/</span>` : ''}<span>${name}</span></nav>
  <div class="pd-grid">
    ${gallery}
    <div class="pd-info">
      <h1 class="pd-t">${name}</h1>
      <p class="pd-price" data-price>${priceHtml(ctx, p)}</p>
      ${p.soldOut ? html`<p class="badge badge-out badge-lg">${t('product.soldOut')}</p>` : ''}
      <form class="pd-form" data-add="${p.id}" novalidate${p.soldOut ? raw(' hidden') : ''}>
        ${options}
        <div class="qty-row">
          <label for="qty" class="qty-l">${t('product.quantity')}</label>
          <div class="qty" data-qty>
            <button type="button" class="qty-b" data-step="-1" aria-label="${t('cart.decrease')}">${icon('minus')}</button>
            <input id="qty" name="qty" type="number" inputmode="numeric" min="1" max="${ws ? MAX_QTY_WHOLESALE : MAX_QTY}" value="1">
            <button type="button" class="qty-b" data-step="1" aria-label="${t('cart.increase')}">${icon('plus')}</button>
          </div>
        </div>
        <p class="hint tier-note" data-tier-note hidden></p>
        <p class="form-err" data-form-err role="alert" hidden></p>
        <div class="pd-btns">
          <button type="submit" class="btn btn-primary btn-lg">${icon('cart')}<span>${t('product.addToCart')}</span></button>
          <button type="submit" class="btn btn-lg btn-line" data-buy>${t('product.buyNow')}</button>
        </div>
      </form>
      <ul class="pd-facts">${ship}</ul>
      ${ws ? wholesaleBox(ctx, p) : ''}
      ${desc ? html`<div class="prose pd-desc">${md(desc)}</div>` : ''}
      ${s.contacts.length ? html`<div class="ask">
        <p><strong>${t('product.askTitle')}</strong><br><span class="muted">${t('product.askText')}</span></p>
        ${contactLinks(ctx, { purpose: 'ask' })}
      </div>` : ''}
    </div>
  </div>
  ${related.length ? html`<section class="sec" aria-labelledby="h-rel"><h2 class="sec-t" id="h-rel">${t('product.related')}</h2><div class="grid">${related.map((x) => productCard(ctx, x))}</div></section>` : ''}
</div>`;

  return page(ctx, {
    kind: 'product',
    path: `/product/${p.id}/`,
    title: `${name} — ${s.name}`,
    description: plain(desc, 160) || `${name} — ${fmt(min)}${max > min ? '+' : ''}`,
    image: p.images[0],
    ogType: 'product',
    body,
    jsonld: schema.product(ctx, p),
    data: {
      product: {
        id: p.id,
        name,
        price: toMinor(p.price, cur),
        options: p.options.map((o) => o.values.map((v) => toMinor(v.price || 0, cur))),
        compareAt: p.compareAt ? toMinor(p.compareAt, cur) : 0,
        max: ws ? MAX_QTY_WHOLESALE : MAX_QTY,
        // Volume prices for the quantity chosen here; "{price}" is filled in by shop.js.
        tiers: ws && ws.cart ? ws.tiers.map((x) => ({ min: x.min, price: toMinor(x.price, cur), note: t('cart.volume', { qty: ctx.units(ws.unit, x.min) }) })) : [],
      },
    },
  });
}

export function about(ctx) {
  const { s, t } = ctx;
  const text = L(ctx, s.about);
  const { google, facebook } = s.reviews;
  const fbSrc = facebook
    ? `https://www.facebook.com/plugins/page.php?href=${encodeURIComponent(facebook)}&tabs=timeline&width=500&height=560&small_header=false&adapt_container_width=true&hide_cover=false&show_facepile=true`
    : '';
  const hasReviews = s.reviews.featured.length || google.embed || google.url || facebook;
  const body = html`<div class="wrap sec narrow">
  <h1 class="page-t">${t('about.title')}</h1>
  ${text ? html`<div class="prose">${md(text)}</div>` : ''}
</div>
${hasReviews ? html`<section class="sec sec-alt" aria-labelledby="h-reviews"><div class="wrap">
  <h2 class="sec-t" id="h-reviews">${t('about.reviews')}</h2>
  ${reviewCards(ctx)}
  ${google.embed || fbSrc ? html`<div class="embeds">
    ${google.embed ? html`<div class="embed"><h3>${icon('google')}<span>${t('about.google')}</span></h3><iframe src="${google.embed}" title="${t('about.mapTitle', { shop: s.name })}" loading="lazy" referrerpolicy="no-referrer-when-downgrade" allowfullscreen></iframe></div>` : ''}
    ${fbSrc ? html`<div class="embed embed-fb"><h3>${icon('facebook')}<span>${t('about.facebook')}</span></h3><iframe src="${fbSrc}" title="${t('about.fbTitle', { shop: s.name })}" loading="lazy" scrolling="no" allow="encrypted-media"></iframe></div>` : ''}
  </div>` : ''}
  ${trustLinks(ctx)}
</div></section>` : ''}
${s.contacts.length || L(ctx, s.address) ? html`<section class="wrap sec narrow" aria-labelledby="h-contact">
  <h2 class="sec-t" id="h-contact">${t('contact.title')}</h2>
  <p class="muted">${t('contact.text')}</p>
  ${contactLinks(ctx)}
  ${L(ctx, s.address) ? html`<p class="addr">${icon('pin')}<span>${L(ctx, s.address)}</span></p>` : ''}
</section>` : ''}`;
  return page(ctx, {
    kind: 'about',
    path: '/about/',
    title: `${t('about.title')} — ${s.name}`,
    description: plain(text, 160),
    body,
    jsonld: schema.home(ctx),
  });
}

export function policies(ctx) {
  const { s, t } = ctx;
  const cur = s.currency;
  const fmt = (n) => formatMoney(toMinor(n, cur), cur, ctx.locale);
  const custom = (k) => L(ctx, s.policies[k]);
  const zones = s.shipping.enabled && (s.shipping.zones.length || s.shipping.pickup.enabled)
    ? html`<div class="table-wrap"><table class="table">
        <thead><tr><th scope="col">${t('policies.zone')}</th><th scope="col">${t('policies.rate')}</th><th scope="col">${t('policies.freeOver')}</th><th scope="col">${t('policies.days')}</th></tr></thead>
        <tbody>
          ${s.shipping.zones.map((z) => html`<tr><td>${L(ctx, z.name) || z.countries.join(', ')}</td><td>${z.price ? fmt(z.price) : t('cart.free')}</td><td>${z.freeOver ? fmt(z.freeOver) : '—'}</td><td>${z.days || '—'}</td></tr>`)}
          ${s.shipping.pickup.enabled ? html`<tr><td>${t('checkout.pickup')}</td><td>${t('cart.free')}</td><td>—</td><td>${L(ctx, s.shipping.pickup.note) || '—'}</td></tr>` : ''}
        </tbody>
      </table></div>`
    : html`<p>${t('product.noShipping')}</p>`;
  const privacy = custom('privacy') || t('policies.privacyDefault', { shop: s.name });
  const body = html`<div class="wrap sec narrow">
  <h1 class="page-t">${t('policies.title')}</h1>
  <nav class="toc"><a href="#shipping">${t('policies.shipping')}</a><a href="#returns">${t('policies.returns')}</a><a href="#privacy">${t('policies.privacy')}</a>${custom('terms') ? html`<a href="#terms">${t('policies.terms')}</a>` : ''}</nav>
  <section id="shipping" class="pol"><h2>${t('policies.shipping')}</h2>${zones}${custom('shipping') ? html`<div class="prose">${md(custom('shipping'))}</div>` : ''}</section>
  <section id="returns" class="pol"><h2>${t('policies.returns')}</h2><div class="prose">${custom('returns') ? md(custom('returns')) : html`<p>${t('policies.returnsDefault')}</p>`}</div></section>
  <section id="privacy" class="pol"><h2>${t('policies.privacy')}</h2><div class="prose">${md(privacy)}</div></section>
  ${custom('terms') ? html`<section id="terms" class="pol"><h2>${t('policies.terms')}</h2><div class="prose">${md(custom('terms'))}</div></section>` : ''}
</div>`;
  return page(ctx, { kind: 'policies', path: '/policies/', title: `${t('policies.title')} — ${s.name}`, description: `${t('policies.shipping')}, ${t('policies.returns')}, ${t('policies.privacy')} — ${s.name}`, body });
}

export function notFound(ctx) {
  const body = html`<div class="wrap sec narrow center">
  <h1 class="page-t">${ctx.t('notFound.title')}</h1>
  <p class="muted">${ctx.t('notFound.text')}</p>
  <p><a class="btn btn-primary" href="${ctx.href('/')}">${ctx.t('notFound.home')}</a></p>
</div>`;
  // Language links on the 404 page lead to each language's home page.
  return page(ctx, { kind: '404', path: '/', title: `${ctx.t('notFound.title')} — ${ctx.s.name}`, noindex: true, body });
}

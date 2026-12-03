import { html, raw, attrs } from '../lib/html.js';
import { pick } from '../lib/i18n.js';
import { svg } from '../shared/icons.js';
import { formatMoney, toMinor } from '../shared/order.js';

const icon = (n, c) => raw(svg(n, c));
const digits = (v) => String(v).replace(/[^\d]/g, '');
const handle = (v) => String(v).trim().replace(/^https?:\/\/(www\.)?[^/]+\//i, '').replace(/^@/, '').replace(/[/?#].*$/, '');

const LABEL = {
  whatsapp: 'WhatsApp', telegram: 'Telegram', line: 'LINE', messenger: 'Messenger', instagram: 'Instagram',
  kakao: 'KakaoTalk', viber: 'Viber', zalo: 'Zalo', wechat: 'WeChat', signal: 'Signal',
};

// How to open each chat app, and how the order text can be passed to it:
// wa/line/mail/sms put the text in the link, copy puts it on the clipboard first.
export function contactTarget(c) {
  const v = c.value;
  switch (c.type) {
    case 'whatsapp': return { href: `https://wa.me/${digits(v)}`, fill: 'wa' };
    case 'telegram': return /^\+?[\d\s()-]{6,}$/.test(v) ? { href: `https://t.me/+${digits(v)}`, fill: 'copy' } : { href: `https://t.me/${handle(v)}`, fill: 'copy' };
    case 'line':
      if (/^https:\/\//.test(v)) return { href: v, fill: 'copy' };
      if (v.startsWith('@')) return { href: `https://line.me/R/ti/p/${encodeURIComponent(v)}`, fill: 'line', id: v };
      return { href: `https://line.me/ti/p/~${encodeURIComponent(v)}`, fill: 'copy' };
    case 'messenger': return { href: `https://m.me/${handle(v)}`, fill: 'copy' };
    case 'instagram': return { href: `https://ig.me/m/${handle(v)}`, fill: 'copy' };
    case 'email': return { href: `mailto:${v}`, fill: 'mail' };
    case 'phone': return { href: `tel:+${digits(v)}`, fill: '' };
    case 'sms': return { href: `sms:+${digits(v)}`, fill: 'sms' };
    case 'kakao': return { href: /^https:\/\//.test(v) ? `${v.replace(/\/+$/, '')}/chat` : `https://pf.kakao.com/${handle(v)}/chat`, fill: 'copy' };
    case 'viber': return { href: `viber://chat?number=%2B${digits(v)}`, fill: 'copy' };
    case 'zalo': return { href: `https://zalo.me/${digits(v)}`, fill: 'copy' };
    case 'signal': return { href: `https://signal.me/#p/+${digits(v)}`, fill: 'copy' };
    case 'wechat': return { href: '', fill: 'id' };
    default: return { href: '', fill: '' };
  }
}

export function contactLabel(ctx, type) {
  if (type === 'email') return ctx.t('contact.email');
  if (type === 'phone') return ctx.t('contact.phone');
  if (type === 'sms') return ctx.t('contact.sms');
  return LABEL[type] || type;
}

const ICON = { email: 'mail', phone: 'phone', sms: 'chat' };

// Buttons for the shop's chat apps. shop.js adds the order or question text when needed.
export function contactLinks(ctx, { compact = false, purpose = '' } = {}) {
  const list = ctx.s.contacts.filter((c) => !(purpose && c.type === 'phone'));
  if (!list.length) return '';
  return html`<div class="${compact ? 'chips' : 'contact-btns'}">${list.map((c) => {
    const tg = contactTarget(c);
    const label = contactLabel(ctx, c.type);
    const a = {
      class: compact ? 'chip-ico' : `cbtn cbtn-${c.type}`,
      href: tg.href || null,
      'data-chat': c.type,
      'data-fill': tg.fill,
      'data-id': c.type === 'wechat' || c.type === 'line' ? c.value : null,
      'data-purpose': purpose || null,
      'aria-label': compact ? `${label}: ${c.value}` : null,
      rel: tg.href && /^https?:/.test(tg.href) ? 'noopener' : null,
      target: tg.href && /^https?:/.test(tg.href) ? '_blank' : null,
      role: tg.href ? null : 'button',
      tabindex: tg.href ? null : '0',
    };
    return html`<a ${attrs(a)}>${icon(ICON[c.type] || c.type)}${compact ? '' : html`<span>${label}</span>`}</a>`;
  })}</div>`;
}

export function priceRange(p) {
  let min = p.price;
  let max = p.price;
  for (const o of p.options) {
    const prices = o.values.map((v) => v.price || 0);
    min += Math.min(...prices);
    max += Math.max(...prices);
  }
  return { min, max };
}

export function priceHtml(ctx, p) {
  const cur = ctx.s.currency;
  const { min, max } = priceRange(p);
  const f = (n) => formatMoney(toMinor(n, cur), cur, ctx.locale);
  // "From $36.00": the words may wrap on small screens, the amount never does.
  let main = html`<span class="nw">${f(min)}</span>`;
  if (max > min) {
    const [before, after = ''] = ctx.t('product.from', { price: '\u0000' }).split('\u0000');
    main = html`${before}<span class="nw">${f(min)}</span>${after}`;
  }
  return html`<span class="price-now">${main}</span>${p.compareAt ? html` <s class="price-was nw">${f(p.compareAt + (min - p.price))}</s>` : ''}`;
}

export function productCard(ctx, p, { eager = false } = {}) {
  const name = pick(p.name, ctx.lang, ctx.s.language);
  const img = p.images[0]
    ? ctx.img(p.images[0], { alt: '', cls: 'card-pic', sizes: '(min-width: 1100px) 260px, (min-width: 700px) 30vw, 46vw', eager, small: true })
    : html`<span class="card-pic card-none">${icon('photo')}</span>`;
  return html`<a class="card" href="${ctx.href(`/product/${p.id}/`)}">
    <span class="card-img">${img}${p.soldOut ? html`<span class="badge badge-out">${ctx.t('product.soldOut')}</span>` : ''}</span>
    <span class="card-body"><span class="card-t">${name}</span><span class="price">${priceHtml(ctx, p)}</span></span>
  </a>`;
}

export function grid(ctx, products) {
  if (!products.length) return html`<p class="muted">${ctx.t('product.none')}</p>`;
  return html`<div class="grid">${products.map((p, i) => productCard(ctx, p, { eager: i < 2 }))}</div>`;
}

export function stars(n) {
  return html`<span class="stars" aria-hidden="true">${[1, 2, 3, 4, 5].map((i) => icon(i <= n ? 'starFill' : 'star', i <= n ? 'i on' : 'i'))}</span>`;
}

export function reviewCards(ctx, max = 0) {
  const list = max ? ctx.s.reviews.featured.slice(0, max) : ctx.s.reviews.featured;
  if (!list.length) return '';
  return html`<div class="reviews">${list.map((r) => html`<figure class="review">
    ${r.rating ? html`<div class="review-stars">${stars(r.rating)}<span class="vh">${r.rating}/5</span></div>` : ''}
    <blockquote>${pick(r.text, ctx.lang, ctx.s.language)}</blockquote>
    <figcaption><strong>${r.name}</strong>${r.date ? html`<span class="muted"> · ${r.date}</span>` : ''}
      ${r.sample ? html`<span class="badge">${ctx.t('about.sample')}</span>` : ''}
      ${r.url ? html`<a class="review-src" href="${r.url}" rel="noopener" target="_blank">${ctx.t('about.verify', { source: r.source || new URL(r.url).hostname })}${icon('external', 'i sm')}</a>` : r.source ? html`<span class="muted"> · ${r.source}</span>` : ''}
    </figcaption>
  </figure>`)}</div>`;
}

// Links to the shop's public profiles, shown under the reviews.
export function trustLinks(ctx) {
  const { google, facebook } = ctx.s.reviews;
  const items = [];
  if (google.url) items.push(html`<a class="btn btn-soft" href="${google.url}" rel="noopener" target="_blank">${icon('google')}<span>${ctx.t('about.seeAll')}</span></a>`);
  if (google.write) items.push(html`<a class="btn btn-soft" href="${google.write}" rel="noopener" target="_blank">${icon('star')}<span>${ctx.t('about.writeReview')}</span></a>`);
  if (facebook) items.push(html`<a class="btn btn-soft" href="${facebook}" rel="noopener" target="_blank">${icon('facebook')}<span>${ctx.t('about.facebook')}</span></a>`);
  return items.length ? html`<div class="trust-links">${items}</div>` : '';
}

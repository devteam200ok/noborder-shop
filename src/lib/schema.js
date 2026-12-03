// JSON-LD for search engines. No ratings are declared here: review stars must
// come from Google or Facebook themselves, not from the shop.

import { pick } from './i18n.js';
import { plain } from './html.js';
import { priceRange } from '../pages/parts.js';

const L = (ctx, v) => pick(v, ctx.lang, ctx.s.language);

function store(ctx) {
  const { s } = ctx;
  const sameAs = [...s.social.map((x) => x.url), s.reviews.google.url, s.reviews.facebook].filter(Boolean);
  const email = s.contacts.find((c) => c.type === 'email')?.value;
  const phone = s.contacts.find((c) => c.type === 'phone' || c.type === 'whatsapp')?.value;
  const o = {
    '@type': 'OnlineStore',
    '@id': ctx.abs('/#store') || undefined,
    name: s.name,
    url: ctx.abs(ctx.href('/')) || undefined,
    description: plain(L(ctx, s.description) || L(ctx, s.tagline), 300) || undefined,
    logo: s.logo ? ctx.abs('/' + s.logo) || undefined : undefined,
    image: s.cover ? ctx.abs('/' + s.cover) || undefined : undefined,
    email: email || undefined,
    telephone: phone || undefined,
    address: L(ctx, s.address) || undefined,
    currenciesAccepted: s.currency,
    sameAs: sameAs.length ? sameAs : undefined,
  };
  return o;
}

export function home(ctx) {
  const graph = [store(ctx)];
  if (ctx.s.url) graph.push({ '@type': 'WebSite', '@id': ctx.abs('/#website'), url: ctx.abs(ctx.href('/')), name: ctx.s.name, inLanguage: ctx.lang, publisher: { '@id': ctx.abs('/#store') } });
  return { '@context': 'https://schema.org', '@graph': graph };
}

export function category(ctx, c, items) {
  if (!ctx.s.url) return null;
  return {
    '@context': 'https://schema.org',
    '@graph': [
      { '@type': 'CollectionPage', name: L(ctx, c.name), url: ctx.abs(ctx.href(`/category/${c.id}/`)), inLanguage: ctx.lang, isPartOf: { '@id': ctx.abs('/#website') } },
      { '@type': 'ItemList', itemListElement: items.map((p, i) => ({ '@type': 'ListItem', position: i + 1, url: ctx.abs(ctx.href(`/product/${p.id}/`)) })) },
    ],
  };
}

export function product(ctx, p) {
  const { s } = ctx;
  const { min, max } = priceRange(p);
  const availability = p.soldOut ? 'https://schema.org/OutOfStock' : 'https://schema.org/InStock';
  const url = ctx.abs(ctx.href(`/product/${p.id}/`)) || undefined;
  const offers = max > min
    ? { '@type': 'AggregateOffer', lowPrice: min, highPrice: max, priceCurrency: s.currency, offerCount: p.options.reduce((n, o) => n * o.values.length, 1), availability, url }
    : { '@type': 'Offer', price: min, priceCurrency: s.currency, availability, url, seller: ctx.s.url ? { '@id': ctx.abs('/#store') } : { '@type': 'Organization', name: s.name } };
  const graph = [{
    '@type': 'Product',
    name: L(ctx, p.name),
    sku: p.id,
    description: plain(L(ctx, p.description), 500) || undefined,
    image: p.images.length && s.url ? p.images.map((x) => ctx.abs('/' + x)) : undefined,
    brand: { '@type': 'Brand', name: s.name },
    offers,
  }];
  if (s.url) {
    const cat = s.categories.find((c) => c.id === p.category);
    const items = [{ name: s.name, item: ctx.abs(ctx.href('/')) }];
    if (cat) items.push({ name: L(ctx, cat.name), item: ctx.abs(ctx.href(`/category/${cat.id}/`)) });
    items.push({ name: L(ctx, p.name), item: url });
    graph.push({ '@type': 'BreadcrumbList', itemListElement: items.map((x, i) => ({ '@type': 'ListItem', position: i + 1, ...x })) });
  }
  return { '@context': 'https://schema.org', '@graph': graph };
}

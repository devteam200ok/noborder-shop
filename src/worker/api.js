// NoBorder Shop API. Runs as a Cloudflare Worker (src/worker/index.js) or as
// a Pages Function (functions/api/[[path]].js). There is no database: prices
// come from /data/shop.json (built from your shop files), payments are kept
// by Stripe or PayPal, and order notices go to Telegram or a webhook.
// Wholesale quotes come from /data/quotes/<id>.json, built from shop/quotes/.
//
// Secrets (Cloudflare → your Worker → Settings → Variables and Secrets):
//   STRIPE_SECRET_KEY      sk_live_… / rk_live_… (or _test_ keys while testing)
//   STRIPE_WEBHOOK_SECRET  optional, whsec_… for /api/stripe/webhook (with it,
//                          card payment notices come from the webhook only)
//   PAYPAL_CLIENT_ID       PayPal REST app client ID
//   PAYPAL_CLIENT_SECRET   PayPal REST app secret
//   PAYPAL_ENV             optional: "live" or "sandbox" (found automatically)
//   TELEGRAM_BOT_TOKEN     optional, for order notices
//   TELEGRAM_CHAT_ID       optional, your chat ID with the bot
//   NOTIFY_WEBHOOK_URL     optional, Discord / Slack / ntfy / any JSON webhook

import { priceOrder, orderRef, toMinor, formatMoney, paypalValue, paypalDecimals, paypalSupports, quoteTotals, quoteDue, partAmount, unitText, toBase64Url, isDay, CUSTOM, INCOTERMS, QUOTE_PARTS, MAX_RFQ_ROWS, MAX_RFQ_QTY } from '../shared/order.js';

const MAX_BODY = 32 * 1024;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

class ApiError extends Error {
  constructor(code, status = 400) { super(code); this.code = code; this.status = status; }
}

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex' },
});

const clean = (v) => String(v || '').replace(/\s+/g, '');
const str = (v, max) => String(v ?? '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim().slice(0, max);
const pick = (v, lang, fallback) => {
  if (v == null) return '';
  if (typeof v === 'string') return v;
  return v[lang] || v[fallback] || Object.values(v).find(Boolean) || '';
};

// ---------------------------------------------------------------- shop data
let SHOP = null;
let SHOP_AT = 0;
async function loadShop(request, env) {
  if (SHOP && Date.now() - SHOP_AT < 60_000) return SHOP;
  const res = await env.ASSETS.fetch(new Request(new URL('/data/shop.json', request.url)));
  if (!res.ok) throw new ApiError('no_data', 500);
  SHOP = await res.json();
  SHOP_AT = Date.now();
  return SHOP;
}

const prefixFor = (shop, lang) => (lang === shop.lang ? '' : '/' + lang.toLowerCase());
const hasChannel = (env) => !!((clean(env.TELEGRAM_BOT_TOKEN) && String(env.TELEGRAM_CHAT_ID || '').trim()) || /^https:\/\//.test(String(env.NOTIFY_WEBHOOK_URL || '').trim()));
const utcToday = () => new Date().toISOString().slice(0, 10);
function displayNames(lang, type) {
  try {
    const d = new Intl.DisplayNames([lang], { type });
    return (c) => { try { return d.of(c) || c; } catch { return c; } };
  } catch { return (c) => c; }
}

// A quotation as built by src/build.mjs: only what a payment needs.
async function loadQuote(request, env, id) {
  if (!/^[a-z0-9]{12}$/.test(String(id || ''))) throw new ApiError('quote', 404);
  const res = await env.ASSETS.fetch(new Request(new URL(`/data/quotes/${id}.json`, request.url)));
  if (!res.ok) throw new ApiError('quote', 404);
  try { return await res.json(); } catch { throw new ApiError('quote', 404); }
}
const T = (shop, key, vars) => {
  let s = (shop.t && shop.t[key]) || key;
  if (vars) s = s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
  return s;
};

function lineLabel(shop, line, lang) {
  const p = shop.products[line.id];
  const name = pick(p.name, lang, shop.lang);
  const opt = p.options.map((o, i) => `${pick(o.name, lang, shop.lang)}: ${pick(o.values[line.opt[i]].name, lang, shop.lang)}`).join(', ');
  return opt ? `${name} (${opt})` : name;
}

// ---------------------------------------------------------------- router
export async function handleApi(request, env, ctx) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '');
  try {
    if (request.method === 'GET' && path === '/api/config') return await config(request, env, url);
    if (request.method === 'POST' && path === '/api/stripe/webhook') return await stripeWebhook(request, env, ctx);
    if (request.method !== 'POST') return json({ error: 'method' }, 405);
    const origin = request.headers.get('origin');
    if (origin && origin !== url.origin) return json({ error: 'origin' }, 403);
    const raw = await request.text();
    if (raw.length > MAX_BODY) return json({ error: 'too_large' }, 413);
    let body;
    try { body = JSON.parse(raw || '{}'); } catch { return json({ error: 'json' }, 400); }
    switch (path) {
      case '/api/checkout': return await checkout(request, env, ctx, body);
      case '/api/stripe/confirm': return await stripeConfirm(request, env, ctx, body);
      case '/api/paypal/capture': return await paypalCapture(request, env, ctx, body);
      case '/api/translate': return await translate(request, env, body);
      case '/api/notify/test': return await notifyTest(request, env);
      case '/api/rfq': return await rfq(request, env, body);
      case '/api/quote/pay': return await quotePay(request, env, body);
      case '/api/quote/notify': return await quoteNotify(request, env, body);
      default: return json({ error: 'not_found' }, 404);
    }
  } catch (e) {
    if (!(e instanceof ApiError)) console.error('api error', path, e && e.stack || e);
    return json({ error: e.code || 'server', detail: e.detail || undefined }, e.status || 500);
  }
}

// ---------------------------------------------------------------- config
let PAYPAL_SEEN = '';
async function config(request, env, url) {
  const shop = await loadShop(request, env);
  const sk = clean(env.STRIPE_SECRET_KEY);
  const stripeKey = /^(sk|rk)_(live|test)_[A-Za-z0-9]+$/.test(sk);
  const stripeReady = !!shop.payments.stripe && stripeKey;
  const ppKeys = !!(clean(env.PAYPAL_CLIENT_ID) && clean(env.PAYPAL_CLIENT_SECRET));
  // on: PayPal is set up; ready: and it takes the shop currency (the cart).
  // A quote page checks its own currency against "on".
  const ppOn = !!shop.payments.paypal && ppKeys;
  const ppReady = ppOn && paypalSupports(shop.currency);
  const out = {
    stripe: { ready: stripeReady, test: stripeReady && sk.includes('_test_'), key: stripeKey },
    paypal: { ready: ppReady, on: ppOn, sandbox: ppOn && (env.PAYPAL_ENV === 'sandbox' || PAYPAL_SEEN === 'sandbox'), keys: ppKeys, currency: paypalSupports(shop.currency) },
    notify: { telegram: !!(env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID), webhook: /^https:\/\//.test(String(env.NOTIFY_WEBHOOK_URL || '').trim()) },
    // Quote requests are sent to the seller's notification channel.
    rfq: !!shop.wholesale && hasChannel(env),
    translate: !!env.AI,
    country: (request.cf && request.cf.country) || '',
    build: shop.build,
  };
  // The admin can ask for a live check of the keys.
  if (url.searchParams.get('check') === '1') {
    await requireAdmin(request, shop);
    if (stripeKey) {
      try { await stripe(env, 'checkout/sessions?limit=1', null, { method: 'GET' }); out.stripe.check = 'ok'; } catch (e) { out.stripe.check = e.detail || e.message || 'error'; }
    }
    if (ppKeys) {
      try { const a = await paypalAuth(env); out.paypal.check = 'ok'; out.paypal.sandbox = a.env === 'sandbox'; } catch { out.paypal.check = 'auth'; }
    }
  }
  return json(out);
}

// ---------------------------------------------------------------- checkout
async function checkout(request, env, ctx, b) {
  // Bots that fill the hidden field get a normal-looking answer and nothing else.
  if (b.website) return json({ ref: orderRef() });
  const shop = await loadShop(request, env);
  const method = String(b.method || '');
  if (!['stripe', 'paypal', 'bank', 'cod', 'chat'].includes(method) || !shop.payments[method]) throw new ApiError('method');
  const lang = shop.langs.includes(b.lang) ? b.lang : shop.lang;
  const w = b.where || {};
  const where = { country: /^[A-Z]{2}$/.test(w.country || '') ? w.country : '', pickup: !!w.pickup };
  const priced = priceOrder(shop, b.items, where);
  if (priced.errors.length) throw new ApiError('items', 409);
  if (!priced.lines.length) throw new ApiError('empty');
  if (priced.needsShipping && !priced.deliverable) throw new ApiError('ship');
  const buyer = { name: str(b.buyer && b.buyer.name, 100), phone: str(b.buyer && b.buyer.phone, 40), email: str(b.buyer && b.buyer.email, 120) };
  if (!buyer.name || !buyer.phone) throw new ApiError('buyer');
  if (buyer.email && !EMAIL.test(buyer.email)) buyer.email = '';
  const needAddr = priced.needsShipping && !where.pickup;
  const a = b.address || {};
  const address = needAddr ? { line1: str(a.line1, 200), line2: str(a.line2, 200), city: str(a.city, 100), region: str(a.region, 100), postal: str(a.postal, 20), country: where.country } : null;
  if (needAddr && (!address.line1 || !address.city || !address.country)) throw new ApiError('address');
  const order = { ref: orderRef(), method, lang, priced, buyer, address, pickup: where.pickup && priced.needsShipping, note: str(b.note, 500) };
  const origin = new URL(request.url).origin;
  const base = origin + prefixFor(shop, lang);

  if (method === 'stripe') return json({ ref: order.ref, total: priced.total, redirect: await stripeSession(env, shop, order, origin, base) });
  if (method === 'paypal') return json({ ref: order.ref, total: priced.total, redirect: await paypalOrder(env, shop, order, base) });

  const status = { bank: 'notify.bank', cod: 'notify.cod', chat: 'notify.chat' }[method];
  ctx.waitUntil(notify(env, shop, orderNotice(shop, order, T(shop, status))));
  return json({ ref: order.ref, total: priced.total });
}

// Notice for the seller, in the shop's own language.
function orderNotice(shop, o, status) {
  const cur = shop.currency;
  const L = shop.lang;
  const fm = (m) => formatMoney(m, cur, L);
  const out = [`${T(shop, 'notify.newOrder', { ref: o.ref })}`, status, ''];
  for (const l of o.priced.lines) out.push(`• ${lineLabel(shop, l, L)} × ${l.qty} — ${fm(l.total)}`);
  if (o.priced.needsShipping) out.push(o.pickup ? T(shop, 'checkout.pickup') : `${T(shop, 'cart.shipping')}: ${o.priced.shipping ? fm(o.priced.shipping) : T(shop, 'cart.free')}`);
  out.push(`${T(shop, 'cart.total')}: ${fm(o.priced.total)}`, '');
  out.push(`${T(shop, 'checkout.name')}: ${o.buyer.name}`, `${T(shop, 'checkout.phone')}: ${o.buyer.phone}`);
  if (o.buyer.email) out.push(`${T(shop, 'checkout.email')}: ${o.buyer.email}`);
  if (o.address) {
    const a = o.address;
    out.push(`${T(shop, 'checkout.address')}: ${[a.line1, a.line2, a.city, [a.region, a.postal].filter(Boolean).join(' '), a.country].filter(Boolean).join(', ')}`);
  }
  if (o.note) out.push(`${T(shop, 'checkout.note')}: ${o.note}`);
  return out.join('\n');
}

// ---------------------------------------------------------------- Stripe
function formBody(obj, prefix = '', out = new URLSearchParams()) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null || v === '') continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (typeof v === 'object') formBody(v, key, out);
    else out.append(key, String(v));
  }
  return out;
}

async function stripe(env, path, params, { method = 'POST', idem } = {}) {
  const res = await fetch(`https://api.stripe.com/v1/${path}`, {
    method,
    headers: {
      authorization: `Bearer ${clean(env.STRIPE_SECRET_KEY)}`,
      'content-type': 'application/x-www-form-urlencoded',
      ...(idem ? { 'idempotency-key': idem } : {}),
    },
    body: method === 'GET' ? undefined : formBody(params || {}),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) {
    console.error('stripe', res.status, j.error && j.error.message);
    const e = new ApiError('stripe', 502);
    e.detail = (j.error && (j.error.code || j.error.type)) || String(res.status);
    e.message = (j.error && j.error.message) || 'stripe';
    throw e;
  }
  return j;
}

async function stripeSession(env, shop, o, origin, base) {
  if (!/^(sk|rk)_(live|test)_/.test(clean(env.STRIPE_SECRET_KEY))) throw new ApiError('method');
  const cur = shop.currency.toLowerCase();
  const https = origin.startsWith('https://');
  const line_items = o.priced.lines.map((l) => {
    const p = shop.products[l.id];
    return {
      quantity: l.qty,
      price_data: {
        currency: cur,
        unit_amount: l.unit,
        product_data: { name: lineLabel(shop, l, o.lang).slice(0, 250), images: https && p.image ? [origin + p.image] : undefined },
      },
    };
  });
  if (o.priced.shipping > 0) {
    const label = (shop.locales[o.lang] && shop.locales[o.lang].shipping) || T(shop, 'cart.shipping');
    line_items.push({ quantity: 1, price_data: { currency: cur, unit_amount: o.priced.shipping, product_data: { name: label } } });
  }
  const items = o.priced.lines.map((l) => `${l.id}:${l.opt.join('-')}:${l.qty}`).join(',');
  const a = o.address;
  const session = await stripe(env, 'checkout/sessions', {
    mode: 'payment',
    client_reference_id: o.ref,
    success_url: `${base}/order/?m=stripe&session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${base}/cart/?canceled=1`,
    locale: (shop.locales[o.lang] && shop.locales[o.lang].stripe) || 'auto',
    customer_email: o.buyer.email || undefined,
    line_items,
    metadata: {
      nb_ref: o.ref,
      nb_lang: o.lang,
      nb_name: o.buyer.name,
      nb_phone: o.buyer.phone,
      nb_note: o.note.slice(0, 480),
      nb_pickup: o.pickup ? '1' : '',
      nb_items: items.length <= 480 ? items : '',
    },
    payment_intent_data: {
      description: `${shop.name} #${o.ref}`.slice(0, 300),
      metadata: { nb_ref: o.ref },
      shipping: a ? { name: o.buyer.name, phone: o.buyer.phone, address: { line1: a.line1, line2: a.line2, city: a.city, state: a.region, postal_code: a.postal, country: a.country } } : undefined,
    },
  }, { idem: `nb-${o.ref}` });
  return session.url;
}

async function stripeConfirm(request, env, ctx, b) {
  const id = String(b.sessionId || '');
  if (!/^cs_(test|live)_[A-Za-z0-9]+$/.test(id)) throw new ApiError('session');
  const shop = await loadShop(request, env);
  const s = await stripe(env, `checkout/sessions/${id}?expand[]=payment_intent&expand[]=line_items`, null, { method: 'GET' });
  if (!s.metadata || !s.metadata.nb_ref) throw new ApiError('session', 404);
  const paid = s.status === 'complete' && (s.payment_status === 'paid' || s.payment_status === 'no_payment_required');
  const pending = s.status === 'complete' && s.payment_status === 'unpaid';
  // With a webhook secret, Stripe tells the shop itself and only the webhook
  // sends the notice, so the buyer's return and the webhook cannot both send it.
  if (paid && !clean(env.STRIPE_WEBHOOK_SECRET)) ctx.waitUntil(stripeNoticeOnce(request, env, shop, s));
  return json({ paid, pending, ref: s.metadata.nb_ref, total: s.amount_total, currency: String(s.currency || '').toUpperCase(), quote: s.metadata.nb_quote || undefined, part: s.metadata.nb_part || undefined });
}

// Sends the "paid" notice once: the PaymentIntent remembers that it was sent.
// Called by the webhook, or by the buyer's return when there is no webhook.
async function stripeNoticeOnce(request, env, shop, s) {
  const pi = s.payment_intent && typeof s.payment_intent === 'object' ? s.payment_intent : null;
  if (pi && pi.metadata && pi.metadata.nb_notified) return;
  if (pi) {
    try { await stripe(env, `payment_intents/${pi.id}`, { metadata: { nb_notified: '1' } }); } catch (e) { console.error('could not mark payment as notified', e.message); }
  }
  const m = s.metadata || {};
  const text = m.nb_quote
    ? quoteNotice(shop, await quoteForNotice(request, env, m.nb_quote, m.nb_ref), m.nb_part, s.amount_total, String(s.currency || shop.currency).toUpperCase(), 'stripe', noticeOrigin(request, shop), s.livemode ? '' : ' (TEST)')
    : stripeNotice(shop, s, pi);
  await notify(env, shop, text);
}

function stripeNotice(shop, s, pi) {
  const m = s.metadata || {};
  const cur = String(s.currency || shop.currency).toUpperCase();
  const fm = (v) => formatMoney(v, cur, shop.lang);
  const out = [T(shop, 'notify.newOrder', { ref: m.nb_ref }), T(shop, 'notify.paidStripe') + (s.livemode ? '' : ' (TEST)'), ''];
  const parsed = (m.nb_items || '').split(',').filter(Boolean).map((x) => {
    const [id, opt, qty] = x.split(':');
    return { id, opt: opt ? opt.split('-').map(Number) : [], qty: Number(qty) };
  });
  if (parsed.length && parsed.every((l) => shop.products[l.id])) {
    for (const l of parsed) {
      try { out.push(`• ${lineLabel(shop, l, shop.lang)} × ${l.qty}`); } catch { out.push(`• ${l.id} × ${l.qty}`); }
    }
  } else if (s.line_items && s.line_items.data) {
    for (const li of s.line_items.data) out.push(`• ${li.description} × ${li.quantity} — ${fm(li.amount_total)}`);
  }
  out.push(`${T(shop, 'cart.total')}: ${fm(s.amount_total)}`, '');
  const cd = s.customer_details || {};
  out.push(`${T(shop, 'checkout.name')}: ${m.nb_name || cd.name || ''}`, `${T(shop, 'checkout.phone')}: ${m.nb_phone || cd.phone || ''}`);
  if (cd.email) out.push(`${T(shop, 'checkout.email')}: ${cd.email}`);
  const sh = pi && pi.shipping;
  if (m.nb_pickup) out.push(T(shop, 'checkout.pickup'));
  else if (sh && sh.address) {
    const a = sh.address;
    out.push(`${T(shop, 'checkout.address')}: ${[a.line1, a.line2, a.city, [a.state, a.postal_code].filter(Boolean).join(' '), a.country].filter(Boolean).join(', ')}`);
  }
  if (m.nb_note) out.push(`${T(shop, 'checkout.note')}: ${m.nb_note}`);
  return out.join('\n');
}

async function hmacHex(secret, data) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(data));
  return Array.from(new Uint8Array(sig), (x) => x.toString(16).padStart(2, '0')).join('');
}
function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

async function stripeWebhook(request, env, ctx) {
  const secret = clean(env.STRIPE_WEBHOOK_SECRET);
  if (!secret) return json({ error: 'not_configured' }, 404);
  const payload = await request.text();
  const header = request.headers.get('stripe-signature') || '';
  const parts = Object.fromEntries(header.split(',').map((x) => x.split('=')).filter((x) => x.length === 2).map(([k, v]) => [k.trim(), v.trim()]));
  const sigs = header.split(',').filter((x) => x.trim().startsWith('v1=')).map((x) => x.trim().slice(3));
  const t = Number(parts.t);
  if (!t || Math.abs(Date.now() / 1000 - t) > 300 || !sigs.length) return json({ error: 'signature' }, 400);
  const expected = await hmacHex(secret, `${t}.${payload}`);
  if (!sigs.some((s) => safeEqual(s, expected))) return json({ error: 'signature' }, 400);
  const event = JSON.parse(payload);
  if (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded') {
    const obj = event.data && event.data.object;
    if (obj && obj.metadata && obj.metadata.nb_ref && (obj.payment_status === 'paid' || obj.payment_status === 'no_payment_required')) {
      const shop = await loadShop(request, env);
      const full = await stripe(env, `checkout/sessions/${obj.id}?expand[]=payment_intent&expand[]=line_items`, null, { method: 'GET' });
      ctx.waitUntil(stripeNoticeOnce(request, env, shop, full));
    }
  }
  return json({ received: true });
}

// ---------------------------------------------------------------- PayPal
const PAYPAL_API = { live: 'https://api-m.paypal.com', sandbox: 'https://api-m.sandbox.paypal.com' };
let paypalToken = null;

// Live or sandbox is found by trying the keys, unless PAYPAL_ENV says which.
async function paypalAuth(env) {
  if (paypalToken && paypalToken.exp > Date.now()) return paypalToken;
  const id = clean(env.PAYPAL_CLIENT_ID);
  const secret = clean(env.PAYPAL_CLIENT_SECRET);
  if (!id || !secret) throw new ApiError('method');
  const order = env.PAYPAL_ENV === 'sandbox' ? ['sandbox'] : env.PAYPAL_ENV === 'live' ? ['live'] : PAYPAL_SEEN === 'sandbox' ? ['sandbox', 'live'] : ['live', 'sandbox'];
  for (const name of order) {
    const res = await fetch(`${PAYPAL_API[name]}/v1/oauth2/token`, {
      method: 'POST',
      headers: { authorization: `Basic ${btoa(`${id}:${secret}`)}`, 'content-type': 'application/x-www-form-urlencoded' },
      body: 'grant_type=client_credentials',
    });
    if (res.ok) {
      const j = await res.json();
      PAYPAL_SEEN = name;
      paypalToken = { env: name, token: j.access_token, exp: Date.now() + Math.max(60, (j.expires_in || 3600) - 300) * 1000 };
      return paypalToken;
    }
  }
  throw new ApiError('paypal_auth', 502);
}

async function paypal(env, path, body, { method = 'POST', idem } = {}) {
  const a = await paypalAuth(env);
  const res = await fetch(`${PAYPAL_API[a.env]}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${a.token}`,
      'content-type': 'application/json',
      prefer: 'return=representation',
      ...(idem ? { 'paypal-request-id': idem } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) {
    const issue = j.details && j.details[0] && j.details[0].issue;
    console.error('paypal', res.status, issue || j.name, j.message);
    const e = new ApiError('paypal', res.status === 422 ? 422 : 502);
    e.detail = issue || j.name || String(res.status);
    throw e;
  }
  return j;
}

async function paypalOrder(env, shop, o, base) {
  const cur = shop.currency;
  if (!paypalSupports(cur)) throw new ApiError('currency');
  const dec = paypalDecimals(cur);
  const items = o.priced.lines.map((l) => ({
    name: lineLabel(shop, l, o.lang).slice(0, 127),
    quantity: String(l.qty),
    unit_amount: { currency_code: cur, value: paypalValue(l.unit, cur) },
    category: shop.products[l.id].ship ? 'PHYSICAL_GOODS' : 'DIGITAL_GOODS',
  }));
  const itemTotal = items.reduce((s, it) => s + Number(it.unit_amount.value) * Number(it.quantity), 0);
  const ship = Number(paypalValue(o.priced.shipping, cur));
  const fx = (n) => n.toFixed(dec);
  const a = o.address;
  const unit = (withAddress) => ({
    reference_id: 'default',
    invoice_id: o.ref,
    custom_id: [o.ref, o.buyer.phone, o.buyer.name, o.note].map((x) => String(x).replace(/[|\n]/g, ' ')).join('|').slice(0, 127),
    description: `${shop.name} #${o.ref}`.slice(0, 127),
    amount: { currency_code: cur, value: fx(itemTotal + ship), breakdown: { item_total: { currency_code: cur, value: fx(itemTotal) }, shipping: { currency_code: cur, value: fx(ship) } } },
    items,
    shipping: withAddress && a ? {
      name: { full_name: o.buyer.name.slice(0, 300) },
      address: { address_line_1: a.line1, address_line_2: a.line2 || undefined, admin_area_2: a.city, admin_area_1: a.region || undefined, postal_code: a.postal || undefined, country_code: a.country },
    } : undefined,
  });
  const body = (withAddress) => ({
    intent: 'CAPTURE',
    purchase_units: [unit(withAddress)],
    payment_source: {
      paypal: {
        experience_context: {
          brand_name: shop.name.slice(0, 127),
          locale: (shop.locales[o.lang] && shop.locales[o.lang].paypal) || undefined,
          shipping_preference: withAddress && a ? 'SET_PROVIDED_ADDRESS' : 'NO_SHIPPING',
          user_action: 'PAY_NOW',
          return_url: `${base}/order/?m=paypal`,
          cancel_url: `${base}/cart/?canceled=1`,
        },
      },
    },
  });
  let res;
  try {
    res = await paypal(env, '/v2/checkout/orders', body(true), { idem: `nb-${o.ref}` });
  } catch (e) {
    // PayPal checks address formats per country. If it refuses ours, the
    // order still goes through and the address is in the seller's notice.
    if (e.status !== 422) throw e;
    const retry = body(false);
    delete retry.payment_source.paypal.experience_context.locale;
    res = await paypal(env, '/v2/checkout/orders', retry, { idem: `nb-${o.ref}-2` });
  }
  const link = (res.links || []).find((l) => l.rel === 'payer-action' || l.rel === 'approve');
  if (!link) throw new ApiError('paypal', 502);
  return link.href;
}

async function paypalCapture(request, env, ctx, b) {
  const id = String(b.orderId || '');
  if (!/^[A-Z0-9]{8,40}$/.test(id)) throw new ApiError('order');
  const shop = await loadShop(request, env);
  let o;
  let fresh = false;
  try {
    o = await paypal(env, `/v2/checkout/orders/${id}/capture`, {});
    fresh = true;
  } catch (e) {
    if (e.detail === 'ORDER_ALREADY_CAPTURED') o = await paypal(env, `/v2/checkout/orders/${id}`, null, { method: 'GET' });
    else if (e.detail === 'INSTRUMENT_DECLINED') {
      // PayPal's advice: send the buyer back to choose another card or account.
      const again = await paypal(env, `/v2/checkout/orders/${id}`, null, { method: 'GET' }).catch(() => null);
      const link = again && (again.links || []).find((l) => l.rel === 'payer-action' || l.rel === 'approve');
      return json({ paid: false, pending: false, error: e.detail, retry: link ? link.href : `https://www.${PAYPAL_SEEN === 'sandbox' ? 'sandbox.' : ''}paypal.com/checkoutnow?token=${id}` });
    } else if (e.status === 422) return json({ paid: false, pending: false, error: e.detail });
    else throw e;
  }
  const pu = (o.purchase_units || [])[0] || {};
  const cap = ((pu.payments && pu.payments.captures) || [])[0];
  const status = (cap && cap.status) || o.status;
  const paid = status === 'COMPLETED';
  const pending = status === 'PENDING';
  const value = Number((cap && cap.amount && cap.amount.value) || (pu.amount && pu.amount.value) || 0);
  // A quotation payment: custom_id is "nbq|<quote id>|<part>".
  const [kind, qid, part] = String(pu.custom_id || '').split('|');
  if (kind === 'nbq' && QUOTE_PARTS.includes(part)) {
    const cur = (cap && cap.amount && cap.amount.currency_code) || (pu.amount && pu.amount.currency_code) || shop.currency;
    const total = toMinor(value, cur);
    const qref = String(pu.invoice_id || '').replace(new RegExp(`-${part}$`), '');
    if (fresh && (paid || pending)) {
      ctx.waitUntil(quoteForNotice(request, env, qid, qref).then((q) => notify(env, shop, quoteNotice(shop, q, part, total, cur, paid ? 'paypal' : 'paypalPending', noticeOrigin(request, shop), PAYPAL_SEEN === 'sandbox' ? ' (SANDBOX)' : ''))));
    }
    return json({ paid, pending, ref: qref, total, currency: cur, quote: qid, part });
  }
  const [ref] = String(pu.custom_id || pu.invoice_id || '').split('|');
  if (fresh && (paid || pending) && ref) ctx.waitUntil(notify(env, shop, paypalNotice(shop, o, pu, paid)));
  return json({ paid, pending, ref, total: toMinor(value, shop.currency), currency: shop.currency });
}

function paypalNotice(shop, o, pu, paid) {
  const [ref, phone, name, note] = String(pu.custom_id || '').split('|');
  const cur = (pu.amount && pu.amount.currency_code) || shop.currency;
  const fm = (v) => formatMoney(toMinor(Number(v), cur), cur, shop.lang);
  const out = [T(shop, 'notify.newOrder', { ref }), T(shop, paid ? 'notify.paidPaypal' : 'notify.pendingPaypal') + (PAYPAL_SEEN === 'sandbox' ? ' (SANDBOX)' : ''), ''];
  for (const it of pu.items || []) out.push(`• ${it.name} × ${it.quantity} — ${fm(Number(it.unit_amount.value) * Number(it.quantity))}`);
  const br = pu.amount && pu.amount.breakdown;
  if (br && br.shipping && Number(br.shipping.value)) out.push(`${T(shop, 'cart.shipping')}: ${fm(br.shipping.value)}`);
  out.push(`${T(shop, 'cart.total')}: ${fm(pu.amount && pu.amount.value)}`, '');
  out.push(`${T(shop, 'checkout.name')}: ${name || [o.payer && o.payer.name && o.payer.name.given_name, o.payer && o.payer.name && o.payer.name.surname].filter(Boolean).join(' ')}`);
  if (phone) out.push(`${T(shop, 'checkout.phone')}: ${phone}`);
  if (o.payer && o.payer.email_address) out.push(`${T(shop, 'checkout.email')}: ${o.payer.email_address}`);
  const a = pu.shipping && pu.shipping.address;
  if (a) out.push(`${T(shop, 'checkout.address')}: ${[a.address_line_1, a.address_line_2, a.admin_area_2, [a.admin_area_1, a.postal_code].filter(Boolean).join(' '), a.country_code].filter(Boolean).join(', ')}`);
  if (note) out.push(`${T(shop, 'checkout.note')}: ${note}`);
  return out.join('\n');
}

// ---------------------------------------------------------------- wholesale: quote requests
// A buyer asks for a quotation. Nothing is stored: the request goes to the
// seller's notification channel, with a link that opens a prefilled quote in
// the admin. The link carries no email address or phone number.
async function rfq(request, env, b) {
  // Bots that fill the hidden field get a normal-looking answer and nothing else.
  if (b.website) return json({ ref: `R-${orderRef()}` });
  const shop = await loadShop(request, env);
  if (!shop.wholesale) throw new ApiError('off', 404);
  const lang = shop.langs.includes(b.lang) ? b.lang : shop.lang;
  const rows = Array.isArray(b.items) ? b.items : [];
  if (!rows.length || rows.length > MAX_RFQ_ROWS) throw new ApiError('items');
  const items = [];
  const perProduct = new Map();
  for (const it of rows) {
    const id = String((it && it.id) || '');
    const p = Object.prototype.hasOwnProperty.call(shop.products, id) ? shop.products[id] : null;
    if (!p) throw new ApiError('items', 409);
    const qty = Number(it.qty);
    if (!(Number.isInteger(qty) && qty >= 1 && qty <= MAX_RFQ_QTY)) throw new ApiError('items');
    const sel = Array.isArray(it.opt) ? it.opt : [];
    // -1: the buyer has not decided yet (for example the colour).
    const opt = (p.options || []).map((o, i) => { const v = Number(sel[i]); return Number.isInteger(v) && v >= 0 && v < o.values.length ? v : -1; });
    items.push({ id, qty, opt });
    perProduct.set(id, (perProduct.get(id) || 0) + qty);
  }
  // The minimum order counts a product across its rows (6 green + 4 blue
  // hammocks reach 10), like volume prices in the cart.
  for (const [id, qty] of perProduct) {
    const p = shop.products[id];
    if (p.wholesale && qty < (p.moq || 1)) { const e = new ApiError('moq'); e.detail = id; throw e; }
  }
  const bb = b.buyer || {};
  const buyer = { name: str(bb.name, 100), company: str(bb.company, 100), email: str(bb.email, 120), phone: str(bb.phone, 60) };
  if (!buyer.name) throw new ApiError('buyer');
  if (buyer.email && !EMAIL.test(buyer.email)) throw new ApiError('email');
  if (!buyer.email && !buyer.phone) throw new ApiError('contact');
  const country = /^[A-Z]{2}$/.test(b.country || '') ? b.country : '';
  if (!country) throw new ApiError('country');
  const req = {
    ref: `R-${orderRef()}`,
    lang,
    items,
    buyer,
    country,
    custom: [...new Set((Array.isArray(b.custom) ? b.custom : []).filter((c) => CUSTOM.includes(c)))],
    sample: b.sample === true,
    date: isDay(b.date) ? b.date : '',
    terms: INCOTERMS.includes(b.terms) ? b.terms : '',
    // Cut by characters, not UTF-16 units, so an emoji is never split.
    notes: [...str(b.notes, 4000)].slice(0, 1000).join(''),
  };
  // Without a channel the page shows the request as a chat message instead.
  if (!hasChannel(env)) return json({ error: 'no_channel', ref: req.ref }, 503);
  const r = await notify(env, shop, rfqNotice(shop, req, noticeOrigin(request, shop)));
  if (!r.sent) return json({ error: 'not_sent', ref: req.ref }, 502);
  return json({ ref: req.ref });
}

const noticeOrigin = (request, shop) => shop.url || new URL(request.url).origin;

// Seller notice in the shop's language. The admin link comes first, so a
// long note can only shorten the end of the message.
function rfqNotice(shop, q, origin) {
  const L = shop.lang;
  const tr = (k, v) => T(shop, k, v);
  const region = displayNames(L, 'region');
  const language = displayNames(L, 'language');
  const payload = { ref: q.ref, lang: q.lang, buyer: { name: q.buyer.name, company: q.buyer.company, country: q.country }, items: q.items, custom: q.custom, sample: q.sample, date: q.date, terms: q.terms, notes: [...q.notes].slice(0, 200).join('') };
  let link = `${origin}/admin/#rfq=${toBase64Url(JSON.stringify(payload))}`;
  if (link.length > 1800) link = `${origin}/admin/#rfq=${toBase64Url(JSON.stringify({ ...payload, notes: '' }))}`;
  const out = [tr('notify.rfq', { ref: q.ref }), tr('notify.rfqAdmin', { url: link }), ''];
  for (const it of q.items) {
    const p = shop.products[it.id];
    const opt = (p.options || []).map((o, i) => (it.opt[i] >= 0 ? `${pick(o.name, L, L)}: ${pick(o.values[it.opt[i]].name, L, L)}` : '')).filter(Boolean).join(', ');
    out.push(`• ${pick(p.name, L, L)}${opt ? ` (${opt})` : ''} × ${unitText(shop.units, L, (p.wholesale && p.unit) || 'piece', it.qty)}`);
  }
  if (q.custom.length) out.push(`${tr('rfq.msg.custom')}: ${q.custom.map((c) => tr(`ws.custom.${c}`)).join(', ')}`);
  if (q.sample) out.push(tr('rfq.msg.sample'));
  if (q.date) out.push(`${tr('rfq.msg.date')}: ${q.date}`);
  out.push(`${tr('rfq.msg.country')}: ${region(q.country)} (${q.country})`);
  if (q.terms) out.push(`${tr('rfq.msg.terms')}: ${q.terms}`);
  out.push('', `${tr('rfq.msg.name')}: ${q.buyer.name}`);
  if (q.buyer.company) out.push(`${tr('rfq.msg.company')}: ${q.buyer.company}`);
  if (q.buyer.email) out.push(`${tr('rfq.msg.email')}: ${q.buyer.email}`);
  if (q.buyer.phone) out.push(`${tr('rfq.msg.phone')}: ${q.buyer.phone}`);
  out.push(`${tr('rfq.msg.lang')}: ${language(q.lang)} (${q.lang})`);
  if (q.notes) out.push('', `${tr('rfq.msg.notes')}:`, q.notes);
  return out.join('\n');
}

// ---------------------------------------------------------------- wholesale: quote payments
// The buyer pays a part of a quotation (deposit, balance or the full amount).
// The amount is always calculated here from the built quote file.
async function quotePay(request, env, b) {
  const shop = await loadShop(request, env);
  const q = await loadQuote(request, env, b.id);
  const part = String(b.part || '');
  const method = String(b.method || '');
  if (!QUOTE_PARTS.includes(part)) throw new ApiError('part');
  if (!['stripe', 'paypal'].includes(method) || !shop.payments[method]) throw new ApiError('method');
  if (!quoteDue(q, utcToday()).includes(part)) throw new ApiError('not_due', 409);
  const amount = partAmount(quoteTotals(q, q.currency), part);
  if (!(Number.isInteger(amount) && amount > 0)) throw new ApiError('not_due', 409);
  const own = (o, k) => !!o && typeof o === 'object' && Object.prototype.hasOwnProperty.call(o, k);
  const lang = own(q.paths, b.lang) && typeof q.paths[b.lang] === 'string' ? b.lang : q.lang;
  const page = new URL(request.url).origin + ((own(q.paths, lang) && q.paths[lang]) || `/q/${q.id}/`);
  const label = (own(q.labels, lang) && q.labels[lang] && q.labels[lang][part]) || `${q.ref} (${part})`;
  const o = { part, amount, lang, page, label };
  if (method === 'stripe' && !/^(sk|rk)_(live|test)_/.test(clean(env.STRIPE_SECRET_KEY))) throw new ApiError('method');
  if (method === 'paypal' && !paypalSupports(q.currency)) throw new ApiError('currency');
  // Someone may have paid this part already, from the other language's page
  // or another device. The seller still records every payment in the admin.
  if (await cardPaid(env, q, part)) throw new ApiError('already_paid', 409);
  return json({ redirect: method === 'stripe' ? await stripeQuoteSession(env, shop, q, o) : await paypalQuoteOrder(env, shop, q, o) });
}

// Parts that cannot both be paid: the full amount includes the deposit and the balance.
const OVERLAP = { deposit: ['deposit', 'full'], balance: ['balance', 'full'], full: ['deposit', 'balance', 'full'] };

// True when a card payment for this quote part (or one that includes it) has
// gone through, found with Stripe's Search API. Search can lag behind by about
// a minute and is not offered everywhere; if it does not answer, the payment
// goes ahead. A refunded payment still counts until the seller records it.
async function cardPaid(env, q, part) {
  if (!/^(sk|rk)_(live|test)_/.test(clean(env.STRIPE_SECRET_KEY))) return false;
  const query = `status:'succeeded' AND metadata['nb_quote']:'${q.id}'`;
  try {
    const r = await stripe(env, `payment_intents/search?query=${encodeURIComponent(query)}&limit=100`, null, { method: 'GET' });
    return (r.data || []).some((pi) => pi && pi.metadata && pi.metadata.nb_quote === q.id && OVERLAP[part].includes(pi.metadata.nb_part));
  } catch {
    return false;
  }
}

async function stripeQuoteSession(env, shop, q, o) {
  const meta = { nb_quote: q.id, nb_part: o.part, nb_ref: q.ref };
  const params = {
    mode: 'payment',
    client_reference_id: `${q.ref}-${o.part}`.slice(0, 200),
    success_url: `${o.page}?paid=${o.part}&session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${o.page}?canceled=1`,
    locale: (shop.locales[o.lang] && shop.locales[o.lang].stripe) || 'auto',
    line_items: [{ quantity: 1, price_data: { currency: q.currency.toLowerCase(), unit_amount: o.amount, product_data: { name: o.label } } }],
    metadata: { ...meta, nb_lang: o.lang },
    payment_intent_data: { description: `${shop.name} ${q.ref}`.slice(0, 300), metadata: meta },
  };
  // The idempotency key is a hash of all parameters. A second click with the
  // same request within 24 hours gets the same checkout page back; a request
  // that differs in anything (the other language's page, another domain of the
  // shop) gets a page of its own instead of an error from Stripe.
  const hash = (await sha256(formBody(params).toString())).slice(0, 40);
  const session = await stripe(env, 'checkout/sessions', params, { idem: `nbq-${q.id}-${o.part}-${hash}` });
  return session.url;
}

async function paypalQuoteOrder(env, shop, q, o) {
  const cur = q.currency;
  if (!paypalSupports(cur)) throw new ApiError('currency');
  const value = paypalValue(o.amount, cur);
  const body = (locale) => ({
    intent: 'CAPTURE',
    purchase_units: [{
      reference_id: 'default',
      invoice_id: `${q.ref}-${o.part}`.slice(0, 127),
      custom_id: `nbq|${q.id}|${o.part}`,
      description: `${shop.name} ${q.ref}`.slice(0, 127),
      amount: { currency_code: cur, value, breakdown: { item_total: { currency_code: cur, value } } },
      items: [{ name: o.label.slice(0, 127), quantity: '1', unit_amount: { currency_code: cur, value }, category: 'PHYSICAL_GOODS' }],
    }],
    payment_source: {
      paypal: {
        experience_context: {
          brand_name: shop.name.slice(0, 127),
          locale,
          shipping_preference: 'NO_SHIPPING',
          user_action: 'PAY_NOW',
          return_url: `${o.page}?pp=${o.part}`,
          cancel_url: `${o.page}?canceled=1`,
        },
      },
    },
  });
  const locale = (shop.locales[o.lang] && shop.locales[o.lang].paypal) || undefined;
  const create = async (idem) => {
    try {
      return await paypal(env, '/v2/checkout/orders', body(locale), { idem });
    } catch (e) {
      if (e.status !== 422 || !locale) throw e;
      return paypal(env, '/v2/checkout/orders', body(undefined), { idem: `${idem}-2` });
    }
  };
  const approve = (res) => (res.links || []).find((l) => l.rel === 'payer-action' || l.rel === 'approve');
  // One request id per quote, part and amount: for 6 hours PayPal answers a
  // second click (from either language's page) with the same order and its
  // current status, so the part is not paid twice that way.
  const idem = `nbq-${q.id}-${o.part}-${o.amount}`;
  let res = await create(idem);
  if (res.status === 'COMPLETED') throw new ApiError('already_paid', 409);
  let link = approve(res);
  // That order cannot be approved any more (expired or approved without a
  // return to the shop): start a new one.
  if (!link) { res = await create(`${idem}-${orderRef()}`); link = approve(res); }
  if (!link) throw new ApiError('paypal', 502);
  return link.href;
}

// "I have sent the payment": the buyer says they paid by bank transfer.
async function quoteNotify(request, env, b) {
  const shop = await loadShop(request, env);
  const q = await loadQuote(request, env, b.id);
  const part = String(b.part || '');
  if (!QUOTE_PARTS.includes(part) || b.method !== 'bank') throw new ApiError('part');
  if (!shop.payments.bank) throw new ApiError('method');
  if (!quoteDue(q, utcToday()).includes(part)) throw new ApiError('not_due', 409);
  if (!hasChannel(env)) return json({ error: 'no_channel' }, 503);
  // One notice per quote part every 10 minutes, so the button cannot flood
  // the seller. Cloudflare's cache is kept per data center and works on a
  // custom domain; without it the notice is simply sent.
  const cache = typeof caches !== 'undefined' && caches && caches.default ? caches.default : null;
  const key = new Request(new URL(`/api/quote/notify/sent/${q.id}/${part}`, request.url).href);
  if (cache) {
    try { if (await cache.match(key)) return json({ sent: true, repeat: true }); } catch { /* no cache here */ }
  }
  const amount = partAmount(quoteTotals(q, q.currency), part);
  const r = await notify(env, shop, quoteNotice(shop, q, part, amount, q.currency, 'bank', noticeOrigin(request, shop)));
  if (r.sent > 0 && cache) {
    try { await cache.put(key, new Response('1', { headers: { 'cache-control': 'max-age=600' } })); } catch { /* no cache here */ }
  }
  return json({ sent: r.sent > 0 });
}

// The quote file for a notice; the notice still goes out if it cannot be read.
async function quoteForNotice(request, env, id, ref) {
  try { return await loadQuote(request, env, id); } catch { return { id, ref, deposit: 0 }; }
}

function quoteNotice(shop, q, part, amount, currency, method, origin, extra = '') {
  const key = { stripe: 'notify.quoteStripe', paypal: 'notify.quotePaypal', paypalPending: 'notify.quotePaypalPending', bank: 'notify.quoteBank' }[method];
  let pct = String(q.deposit || 0);
  try { pct = new Intl.NumberFormat(shop.lang).format(q.deposit || 0); } catch { /* keep */ }
  const name = T(shop, `quote.part.${part}`, { pct });
  const path = (q.paths && q.paths[shop.lang]) || `/q/${q.id}/`;
  return [
    `${T(shop, 'notify.quote', { ref: q.ref })}${q.title ? ` — ${q.title}` : ''}`,
    T(shop, key, { part: name }) + extra,
    '',
    T(shop, 'notify.amount', { amount: formatMoney(amount, currency, shop.lang) }),
    T(shop, 'notify.quoteLink', { url: origin + path }),
    T(shop, 'notify.quoteRecord'),
  ].join('\n');
}

// ---------------------------------------------------------------- notifications
export async function notify(env, shop, text) {
  const jobs = [];
  const bot = clean(env.TELEGRAM_BOT_TOKEN);
  const chat = String(env.TELEGRAM_CHAT_ID || '').trim();
  if (bot && chat) {
    jobs.push(fetch(`https://api.telegram.org/bot${bot}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: chat, text: `${shop.name}\n${text}`.slice(0, 4000), disable_web_page_preview: true }),
    }));
  }
  const hook = String(env.NOTIFY_WEBHOOK_URL || '').trim();
  if (/^https:\/\//.test(hook)) {
    const u = new URL(hook);
    let target = hook;
    let body;
    let type = 'application/json';
    // Notices carry what buyers typed (names, notes). Discord: no pings
    // (@everyone, roles, users) and no masked links like [text](url).
    // Slack: <…> would be a link or a mention such as <!channel>.
    if (/(^|\.)discord(app)?\.com$/.test(u.hostname)) {
      const plain = (x) => String(x).replace(/[[\]]/g, '\\$&');
      body = JSON.stringify({ content: `**${plain(shop.name)}**\n${plain(text)}`.slice(0, 1990), allowed_mentions: { parse: [] } });
    } else if (u.hostname === 'hooks.slack.com') {
      const plain = (x) => String(x).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      body = JSON.stringify({ text: `*${plain(shop.name)}*\n${plain(text)}` });
    } else if (u.hostname === 'ntfy.sh') {
      body = text;
      type = 'text/plain; charset=utf-8';
      // The title goes in the address: HTTP headers cannot carry non-Latin text.
      u.searchParams.set('title', shop.name);
      target = u.href;
    } else body = JSON.stringify({ shop: shop.name, text, content: text });
    jobs.push(fetch(target, { method: 'POST', headers: { 'content-type': type }, body }));
  }
  const results = await Promise.allSettled(jobs);
  let ok = 0;
  for (const r of results) {
    if (r.status === 'fulfilled' && r.value.ok) ok++;
    else console.error('notification failed', r.status === 'rejected' ? String(r.reason) : r.value.status);
  }
  return { sent: ok, tried: jobs.length };
}

// ---------------------------------------------------------------- admin-only
const adminCache = new Map();
async function sha256(s) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return Array.from(new Uint8Array(d), (x) => x.toString(16).padStart(2, '0')).join('');
}

// The admin signs in with a GitHub token. A token that can push to this
// shop's repository is allowed to use the admin-only endpoints.
async function requireAdmin(request, shop) {
  const token = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
  if (!shop.repo) throw new ApiError('no_repo', 401);
  if (!token) throw new ApiError('auth', 401);
  const key = await sha256(`${shop.repo}:${token}`);
  if ((adminCache.get(key) || 0) > Date.now()) return;
  const res = await fetch(`https://api.github.com/repos/${shop.repo}`, {
    headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'user-agent': 'noborder-shop' },
  });
  if (!res.ok) throw new ApiError('auth', 401);
  const j = await res.json();
  if (!(j.permissions && j.permissions.push)) throw new ApiError('auth', 403);
  adminCache.set(key, Date.now() + 10 * 60 * 1000);
}

async function notifyTest(request, env) {
  const shop = await loadShop(request, env);
  await requireAdmin(request, shop);
  return json(await notify(env, shop, T(shop, 'notify.test')));
}

// Translation with Workers AI. A multilingual chat model translates all texts
// of one item in one request, as a JSON array, so the pieces never get mixed
// up. m2m100 is the fallback if the chat model is not available.
const AI_MODEL = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';
const CJK = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff]/;

function parseArray(out, n) {
  const s = String(out || '');
  const a = s.indexOf('[');
  const b = s.lastIndexOf(']');
  if (a < 0 || b <= a) return null;
  try {
    const arr = JSON.parse(s.slice(a, b + 1));
    return Array.isArray(arr) && arr.length === n && arr.every((x) => typeof x === 'string') ? arr : null;
  } catch { return null; }
}

async function chatTranslate(env, texts, fromName, toName, temperature) {
  const r = await env.AI.run(AI_MODEL, {
    messages: [
      { role: 'system', content: `You are a professional translator for an online shop. Translate every string in the JSON array from ${fromName} into ${toName}, the way a native ${toName}-speaking shop would write it. Return ONLY a JSON array with exactly the same number of strings in the same order. Inside each string keep the line breaks, list markers ("- ", "1. "), markdown (**bold**, [text](url)), numbers, units, prices, codes and brand names. No explanations.` },
      { role: 'user', content: JSON.stringify(texts) },
    ],
    max_tokens: Math.min(6000, 300 + Math.ceil(texts.join('').length * 3)),
    temperature,
  });
  const raw = r && (r.response ?? (r.choices && r.choices[0] && r.choices[0].message && r.choices[0].message.content));
  const arr = parseArray(typeof raw === 'string' ? raw : JSON.stringify(raw), texts.length);
  if (!arr) console.error('translate: unexpected answer', typeof raw, String(typeof raw === 'string' ? raw : JSON.stringify(raw)).slice(0, 300));
  return arr;
}

async function m2mTranslate(env, text, from, to) {
  const lines = text.split('\n');
  const out = [];
  for (const line of lines) {
    const m = /^(\s*(?:[-*•]|\d+[.)]|#{1,3})\s+)?(.*)$/.exec(line);
    if (!m[2].trim()) { out.push(line); continue; }
    const r = await env.AI.run('@cf/meta/m2m100-1.2b', { text: m[2], source_lang: from, target_lang: to });
    out.push((m[1] || '') + String((r && r.translated_text) || m[2]).trim());
  }
  return out.join('\n');
}

async function translate(request, env, b) {
  const shop = await loadShop(request, env);
  await requireAdmin(request, shop);
  if (!env.AI) throw new ApiError('no_ai', 501);
  const from = shop.locales[b.from];
  const to = shop.locales[b.to];
  if (!from || !to) throw new ApiError('lang');
  const single = typeof b.text === 'string';
  const texts = (single ? [b.text] : Array.isArray(b.texts) ? b.texts : []).slice(0, 60).map((x) => String(x ?? '').slice(0, 5000));
  if (!texts.length || texts.join('').length > 20000) throw new ApiError('too_large', 413);
  if (b.from === b.to) return json(single ? { text: texts[0] } : { texts });
  const todo = texts.map((t, i) => ({ t, i })).filter((x) => x.t.trim());
  const result = [...texts];
  let done = null;
  try {
    done = await chatTranslate(env, todo.map((x) => x.t), from.name, to.name, 0.2);
    if (!done) done = await chatTranslate(env, todo.map((x) => x.t), from.name, to.name, 0);
  } catch (e) { console.error('translate', e && e.message); }
  if (done) {
    for (let k = 0; k < todo.length; k++) {
      let v = done[k].replace(/[ \t]+$/gm, '').trim();
      // Some models slip a CJK character into other scripts; retry that text alone.
      if (CJK.test(v) && !CJK.test(todo[k].t) && !/^(zh|ja|ko)/.test(b.to)) {
        try { const again = await chatTranslate(env, [todo[k].t], from.name, to.name, 0); if (again && !CJK.test(again[0])) v = again[0].trim(); } catch { /* keep */ }
      }
      result[todo[k].i] = v;
    }
  } else if (from.ai && to.ai) {
    for (const x of todo) result[x.i] = await m2mTranslate(env, x.t, from.ai, to.ai);
  } else {
    throw new ApiError('translate', 502);
  }
  return json(single ? { text: result[0] } : { texts: result });
}

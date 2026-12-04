// NoBorder Shop API. Runs as a Cloudflare Worker (src/worker/index.js) or as
// a Pages Function (functions/api/[[path]].js). There is no database: prices
// come from /data/shop.json (built from your shop files), payments are kept
// by Stripe or PayPal, and order notices go to Telegram or a webhook.
//
// Secrets (Cloudflare → your Worker → Settings → Variables and Secrets):
//   STRIPE_SECRET_KEY      sk_live_… / rk_live_… (or _test_ keys while testing)
//   STRIPE_WEBHOOK_SECRET  optional, whsec_… for /api/stripe/webhook
//   PAYPAL_CLIENT_ID       PayPal REST app client ID
//   PAYPAL_CLIENT_SECRET   PayPal REST app secret
//   PAYPAL_ENV             optional: "live" or "sandbox" (found automatically)
//   TELEGRAM_BOT_TOKEN     optional, for order notices
//   TELEGRAM_CHAT_ID       optional, your chat ID with the bot
//   NOTIFY_WEBHOOK_URL     optional, Discord / Slack / ntfy / any JSON webhook

import { priceOrder, orderRef, toMinor, formatMoney, paypalValue, paypalDecimals, paypalSupports } from '../shared/order.js';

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
  const ppReady = !!shop.payments.paypal && ppKeys && paypalSupports(shop.currency);
  const out = {
    stripe: { ready: stripeReady, test: stripeReady && sk.includes('_test_'), key: stripeKey },
    paypal: { ready: ppReady, sandbox: ppReady && (env.PAYPAL_ENV === 'sandbox' || PAYPAL_SEEN === 'sandbox'), keys: ppKeys, currency: paypalSupports(shop.currency) },
    notify: { telegram: !!(env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID), webhook: /^https:\/\//.test(String(env.NOTIFY_WEBHOOK_URL || '').trim()) },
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
  if (paid) ctx.waitUntil(stripeNoticeOnce(env, shop, s));
  return json({ paid, pending, ref: s.metadata.nb_ref, total: s.amount_total, currency: String(s.currency || '').toUpperCase() });
}

// Sends the "paid" notice once: the PaymentIntent remembers that it was sent.
async function stripeNoticeOnce(env, shop, s) {
  const pi = s.payment_intent && typeof s.payment_intent === 'object' ? s.payment_intent : null;
  if (pi && pi.metadata && pi.metadata.nb_notified) return;
  if (pi) {
    try { await stripe(env, `payment_intents/${pi.id}`, { metadata: { nb_notified: '1' } }); } catch (e) { console.error('could not mark payment as notified', e.message); }
  }
  await notify(env, shop, stripeNotice(shop, s, pi));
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
      ctx.waitUntil(stripeNoticeOnce(env, shop, full));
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
  const [ref] = String(pu.custom_id || pu.invoice_id || '').split('|');
  const paid = status === 'COMPLETED';
  const pending = status === 'PENDING';
  const value = Number((cap && cap.amount && cap.amount.value) || (pu.amount && pu.amount.value) || 0);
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
    let body;
    let type = 'application/json';
    if (/(^|\.)discord(app)?\.com$/.test(u.hostname)) body = JSON.stringify({ content: `**${shop.name}**\n${text}`.slice(0, 1990) });
    else if (u.hostname === 'hooks.slack.com') body = JSON.stringify({ text: `*${shop.name}*\n${text}` });
    else if (u.hostname === 'ntfy.sh') { body = text; type = 'text/plain; charset=utf-8'; }
    else body = JSON.stringify({ shop: shop.name, text, content: text });
    jobs.push(fetch(hook, { method: 'POST', headers: { 'content-type': type, ...(type.startsWith('text/') ? { title: shop.name } : {}) }, body }));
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

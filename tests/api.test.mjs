// The Worker API with Stripe, PayPal, Telegram and GitHub replaced by fakes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { handleApi } from '../src/worker/api.js';
import { fromBase64Url } from '../src/shared/order.js';

const SHOP = {
  build: 'abc123', repo: 'owner/shop', name: 'Test Shop', lang: 'en', langs: ['en', 'ko'], currency: 'USD', url: 'https://shop.test',
  payments: { stripe: true, paypal: true, bank: true, cod: false, chat: true },
  shipping: { enabled: true, zones: [{ name: 'World', countries: ['*'], price: 5, freeOver: 0 }], pickup: { enabled: false } },
  contacts: [{ type: 'whatsapp', value: '+44 7700 900123' }],
  products: {
    mug: { name: { en: 'Mug', ko: '머그' }, price: 18, soldOut: false, ship: true, image: '/images/mug.webp', options: [] },
    scarf: { name: { en: 'Scarf' }, price: 28, soldOut: false, ship: true, image: '', options: [{ name: { en: 'Colour', ko: '색상' }, values: [{ name: { en: 'Indigo', ko: '인디고' }, price: 0 }, { name: { en: 'Rust' }, price: 2 }] }] },
    hammock: { name: { en: 'Hammock', ko: '해먹' }, price: 45, soldOut: false, ship: true, image: '', options: [{ name: { en: 'Colour' }, values: [{ name: { en: 'Green' }, price: 0 }, { name: { en: 'Natural' }, price: 0 }] }], wholesale: true, cart: true, tiers: [{ min: 10, price: 32 }, { min: 50, price: 27 }], unit: 'piece', moq: 10, custom: ['color', 'logo'], sample: 45 },
  },
  wholesale: true,
  units: { en: { piece: { name: 'piece', one: '{n} piece', other: '{n} pieces' } } },
  locales: { en: { name: 'English', stripe: 'en', paypal: 'en-US', ai: 'en' }, ko: { name: 'Korean', stripe: 'ko', paypal: 'ko-KR', ai: 'ko', shipping: '배송비' } },
  t: { 'notify.newOrder': 'New order {ref}', 'notify.bank': 'Bank transfer: not paid yet.', 'notify.paidStripe': 'Paid by card (Stripe).', 'notify.paidPaypal': 'Paid with PayPal.', 'notify.test': 'Test', 'cart.shipping': 'Shipping', 'cart.total': 'Total', 'cart.free': 'Free', 'checkout.name': 'Name', 'checkout.phone': 'Phone', 'checkout.email': 'Email', 'checkout.address': 'Address', 'checkout.note': 'Note', 'checkout.pickup': 'Pickup',
    'notify.rfq': 'New quote request {ref}', 'notify.rfqAdmin': 'Make a quotation in the admin: {url}', 'rfq.msg.custom': 'Customization', 'rfq.msg.sample': 'I would like a sample first.', 'rfq.msg.date': 'Needed by', 'rfq.msg.country': 'Ship to', 'rfq.msg.terms': 'Delivery terms', 'rfq.msg.name': 'Name', 'rfq.msg.company': 'Company', 'rfq.msg.email': 'Email', 'rfq.msg.phone': 'Phone or messenger', 'rfq.msg.lang': 'Language', 'rfq.msg.notes': 'Notes', 'ws.custom.color': 'Colour', 'ws.custom.logo': 'Logo',
    'quote.part.deposit': 'Deposit {pct}%', 'quote.part.balance': 'Balance', 'quote.part.full': 'Full payment', 'notify.quote': 'Quotation {ref}', 'notify.quoteStripe': '{part}: paid by card (Stripe).', 'notify.quotePaypal': '{part}: paid with PayPal.', 'notify.quotePaypalPending': '{part}: pending.', 'notify.quoteBank': '{part}: the buyer says they paid by bank transfer.', 'notify.amount': 'Amount: {amount}', 'notify.quoteLink': 'Quote page: {url}', 'notify.quoteRecord': 'Record the payment in the admin.' },
};

// data/quotes/<id>.json as the build writes it.
const quoteFile = (id, extra = {}) => ({
  id, ref: `Q-261205-${id.slice(0, 4).toUpperCase()}`, lang: 'ko', currency: 'USD', status: 'sent', paid: { deposit: null, balance: null, full: null }, validUntil: '2999-12-31', deposit: 30, discount: 0,
  items: [{ qty: 20, price: 32 }, { qty: 20, price: 1.5 }], samples: [{ qty: 1, price: 45 }], shipping: { price: 85 },
  title: 'Camp Forest',
  labels: { ko: { deposit: '견적서 · 계약금 30%', balance: '견적서 · 잔금', full: '견적서 · 전액' }, en: { deposit: 'Quotation · Deposit 30%', balance: 'Quotation · Balance', full: 'Quotation · Full payment' } },
  paths: { ko: `/q/${id}/`, en: `/q/${id}/en/` },
  ...extra,
});
const QUOTES = {
  aaaabbbbcccc: quoteFile('aaaabbbbcccc'),
  ddddeeeeffff: quoteFile('ddddeeeeffff', { status: 'production', paid: { deposit: '2026-12-01', balance: null, full: null } }),
  oldoldoldold: quoteFile('oldoldoldold', { validUntil: '2020-01-31' }),
  draftdraft12: quoteFile('draftdraft12', { status: 'draft' }),
  yenyenyenyen: quoteFile('yenyenyenyen', { currency: 'JPY', deposit: 0, items: [{ qty: 3, price: 1250.5 }], samples: [], shipping: { price: 2000 } }),
};

const ENV = (extra = {}) => ({
  ASSETS: { fetch: async (req) => {
    const path = new URL(req.url).pathname;
    if (path === '/data/shop.json') return new Response(JSON.stringify(SHOP));
    const q = /^\/data\/quotes\/([a-z0-9]{12})\.json$/.exec(path);
    if (q && QUOTES[q[1]]) return new Response(JSON.stringify(QUOTES[q[1]]));
    return new Response('no', { status: 404 });
  } },
  TELEGRAM_BOT_TOKEN: '123:abc', TELEGRAM_CHAT_ID: '42',
  ...extra,
});

let calls = [];
let routes = [];
const realFetch = globalThis.fetch;
function fake(match, reply) { routes.push({ match, reply }); }
globalThis.fetch = async (input, init = {}) => {
  const url = typeof input === 'string' ? input : input.url;
  const body = init.body == null ? '' : String(init.body);
  calls.push({ url, method: init.method || 'GET', headers: init.headers || {}, body });
  const r = routes.find((x) => (typeof x.match === 'string' ? url.startsWith(x.match) : x.match.test(url)));
  if (!r) return new Response(JSON.stringify({ error: 'unexpected ' + url }), { status: 500 });
  const out = typeof r.reply === 'function' ? r.reply(url, init, body) : r.reply;
  const wrapped = out && typeof out === 'object' && 'body' in out;
  return new Response(JSON.stringify(wrapped ? out.body : out), { status: wrapped ? out.status || 200 : 200 });
};
test.after(() => { globalThis.fetch = realFetch; });
test.beforeEach(() => { calls = []; routes = []; fake('https://api.telegram.org/', { ok: true }); });

async function call(path, body, env = ENV(), headers = {}) {
  const waits = [];
  const req = new Request(`https://shop.test${path}`, body === undefined ? { headers } : { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://shop.test', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
  const res = await handleApi(req, env, { waitUntil: (p) => waits.push(p) });
  await Promise.all(waits);
  return { status: res.status, body: await res.json() };
}
const order = (method, extra = {}) => ({
  method, lang: 'en',
  items: [{ id: 'mug', qty: 2, opt: [] }, { id: 'scarf', qty: 1, opt: [1] }],
  where: { country: 'DE', pickup: false },
  buyer: { name: 'Anna Example', phone: '+49 30 000000', email: 'anna@example.com' },
  address: { line1: 'Example Str. 1', line2: '', city: 'Berlin', region: '', postal: '10115', country: 'DE' },
  note: 'Gift wrap please',
  ...extra,
});

test('config reports what is connected', async () => {
  const r = await call('/api/config', undefined, ENV({ STRIPE_SECRET_KEY: ' sk_test_123 ', PAYPAL_CLIENT_ID: 'id', PAYPAL_CLIENT_SECRET: 'secret' }));
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.stripe, { ready: true, test: true, key: true });
  assert.equal(r.body.paypal.ready, true);
  assert.equal(r.body.notify.telegram, true);
});

test('bank transfer order: server prices it and notifies the seller', async () => {
  const r = await call('/api/checkout', order('bank'));
  assert.equal(r.status, 200);
  assert.match(r.body.ref, /^\d{6}-[A-Z0-9]{4}$/);
  assert.equal(r.body.total, 1800 * 2 + 3000 + 500);
  const tg = calls.find((c) => c.url.startsWith('https://api.telegram.org/bot123:abc/sendMessage'));
  assert.ok(tg, 'telegram called');
  const text = JSON.parse(tg.body).text;
  assert.match(text, /New order \d{6}-/);
  assert.match(text, /Mug × 2 — \$36\.00/);
  assert.match(text, /Scarf \(Colour: Rust\) × 1 — \$30\.00/);
  assert.match(text, /Total: \$71\.00/);
  assert.match(text, /Address: Example Str\. 1, Berlin, 10115, DE/);
  assert.match(text, /Note: Gift wrap please/);
});

test('client cannot send prices; unknown fields are ignored', async () => {
  const r = await call('/api/checkout', order('bank', { items: [{ id: 'mug', qty: 1, opt: [], price: 0.01 }], total: 1 }));
  assert.equal(r.body.total, 1800 + 500);
});

test('requests from other sites are refused', async () => {
  const r = await call('/api/checkout', order('bank'), ENV(), { origin: 'https://evil.test' });
  assert.equal(r.status, 403);
});

test('honeypot answers like a success but does nothing', async () => {
  const r = await call('/api/checkout', order('bank', { website: 'http://spam' }));
  assert.equal(r.status, 200);
  assert.equal(calls.length, 0);
});

test('missing address or disabled method is an error', async () => {
  assert.equal((await call('/api/checkout', order('bank', { address: { line1: '', city: '' } }))).body.error, 'address');
  assert.equal((await call('/api/checkout', order('cod'))).body.error, 'method');
  assert.equal((await call('/api/checkout', order('bank', { items: [{ id: 'scarf', qty: 1, opt: [9] }] }))).status, 409);
});

test('Stripe checkout session carries server prices, shipping and metadata', async () => {
  fake('https://api.stripe.com/v1/checkout/sessions', { id: 'cs_test_1', url: 'https://checkout.stripe.com/c/pay/cs_test_1' });
  const r = await call('/api/checkout', order('stripe', { lang: 'ko' }), ENV({ STRIPE_SECRET_KEY: 'rk_test_abc' }));
  assert.equal(r.status, 200);
  assert.equal(r.body.redirect, 'https://checkout.stripe.com/c/pay/cs_test_1');
  const c = calls.find((x) => x.url === 'https://api.stripe.com/v1/checkout/sessions');
  const p = new URLSearchParams(c.body);
  assert.equal(c.headers.authorization, 'Bearer rk_test_abc');
  assert.match(c.headers['idempotency-key'], /^nb-/);
  assert.equal(p.get('mode'), 'payment');
  assert.equal(p.get('line_items[0][price_data][unit_amount]'), '1800');
  assert.equal(p.get('line_items[0][quantity]'), '2');
  assert.equal(p.get('line_items[0][price_data][product_data][name]'), '머그');
  assert.equal(p.get('line_items[0][price_data][product_data][images][0]'), 'https://shop.test/images/mug.webp');
  assert.equal(p.get('line_items[1][price_data][unit_amount]'), '3000');
  assert.equal(p.get('line_items[1][price_data][product_data][name]'), 'Scarf (색상: Rust)');
  assert.equal(p.get('line_items[2][price_data][unit_amount]'), '500');
  assert.equal(p.get('line_items[2][price_data][product_data][name]'), '배송비');
  assert.equal(p.get('success_url'), 'https://shop.test/ko/order/?m=stripe&session_id={CHECKOUT_SESSION_ID}');
  assert.equal(p.get('cancel_url'), 'https://shop.test/ko/cart/?canceled=1');
  assert.equal(p.get('locale'), 'ko');
  assert.equal(p.get('customer_email'), 'anna@example.com');
  assert.equal(p.get('payment_intent_data[shipping][address][city]'), 'Berlin');
  assert.equal(p.get('metadata[nb_items]'), 'mug::2,scarf:1:1');
  assert.equal(p.get('metadata[nb_note]'), 'Gift wrap please');
});

test('Stripe confirm: paid once, notice sent once', async () => {
  let notified = false;
  fake(/https:\/\/api\.stripe\.com\/v1\/checkout\/sessions\/cs_test_9/, () => ({
    id: 'cs_test_9', status: 'complete', payment_status: 'paid', amount_total: 7100, currency: 'usd', livemode: false,
    metadata: { nb_ref: '261204-ABCD', nb_name: 'Anna', nb_phone: '+49', nb_items: 'mug::2,scarf:1:1', nb_note: '' },
    customer_details: { email: 'anna@example.com' },
    payment_intent: { id: 'pi_1', metadata: notified ? { nb_notified: '1' } : {}, shipping: { address: { line1: 'Example Str. 1', city: 'Berlin', postal_code: '10115', country: 'DE' } } },
    line_items: { data: [] },
  }));
  fake('https://api.stripe.com/v1/payment_intents/pi_1', () => { notified = true; return { id: 'pi_1' }; });
  const env = ENV({ STRIPE_SECRET_KEY: 'sk_test_1' });
  const r1 = await call('/api/stripe/confirm', { sessionId: 'cs_test_9' }, env);
  assert.deepEqual([r1.body.paid, r1.body.ref, r1.body.total], [true, '261204-ABCD', 7100]);
  const tg1 = calls.filter((c) => c.url.includes('api.telegram.org'));
  assert.equal(tg1.length, 1);
  assert.match(JSON.parse(tg1[0].body).text, /Paid by card \(Stripe\)\. \(TEST\)/);
  assert.match(JSON.parse(tg1[0].body).text, /Scarf \(Colour: Rust\) × 1/);
  calls = [];
  const r2 = await call('/api/stripe/confirm', { sessionId: 'cs_test_9' }, env);
  assert.equal(r2.body.paid, true);
  assert.equal(calls.filter((c) => c.url.includes('api.telegram.org')).length, 0);
});

test('Stripe webhook needs a valid signature', async () => {
  const secret = 'whsec_test';
  const payload = JSON.stringify({ type: 'payment_intent.created', data: { object: {} } });
  const t = Math.floor(Date.now() / 1000);
  const sig = createHmac('sha256', secret).update(`${t}.${payload}`).digest('hex');
  const env = ENV({ STRIPE_SECRET_KEY: 'sk_test_1', STRIPE_WEBHOOK_SECRET: secret });
  const ok = await handleApi(new Request('https://shop.test/api/stripe/webhook', { method: 'POST', headers: { 'stripe-signature': `t=${t},v1=${sig}` }, body: payload }), env, { waitUntil() {} });
  assert.equal(ok.status, 200);
  const bad = await handleApi(new Request('https://shop.test/api/stripe/webhook', { method: 'POST', headers: { 'stripe-signature': `t=${t},v1=${'0'.repeat(64)}` }, body: payload }), env, { waitUntil() {} });
  assert.equal(bad.status, 400);
});

test('PayPal order: amounts add up exactly, falls back without address on 422', async () => {
  let creates = 0;
  fake('https://api-m.paypal.com/v1/oauth2/token', { status: 401, body: { error: 'invalid_client' } });
  fake('https://api-m.sandbox.paypal.com/v1/oauth2/token', { access_token: 'tok', expires_in: 3600 });
  fake('https://api-m.sandbox.paypal.com/v2/checkout/orders', (url, init, body) => {
    creates++;
    const b = JSON.parse(body);
    if (b.payment_source.paypal.experience_context.shipping_preference === 'SET_PROVIDED_ADDRESS') return { status: 422, body: { name: 'UNPROCESSABLE_ENTITY', details: [{ issue: 'POSTAL_CODE_REQUIRED' }] } };
    return { id: 'PP123', status: 'PAYER_ACTION_REQUIRED', links: [{ rel: 'payer-action', href: 'https://www.sandbox.paypal.com/checkoutnow?token=PP123' }] };
  });
  const r = await call('/api/checkout', order('paypal'), ENV({ PAYPAL_CLIENT_ID: 'id', PAYPAL_CLIENT_SECRET: 'sec' }));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.redirect, 'https://www.sandbox.paypal.com/checkoutnow?token=PP123');
  assert.equal(creates, 2);
  const last = JSON.parse(calls.filter((c) => c.url.endsWith('/v2/checkout/orders')).pop().body);
  const pu = last.purchase_units[0];
  assert.equal(pu.amount.value, '71.00');
  assert.equal(pu.amount.breakdown.item_total.value, '66.00');
  assert.equal(pu.amount.breakdown.shipping.value, '5.00');
  assert.deepEqual(pu.items.map((i) => [i.name, i.quantity, i.unit_amount.value]), [['Mug', '2', '18.00'], ['Scarf (Colour: Rust)', '1', '30.00']]);
  assert.equal(last.payment_source.paypal.experience_context.shipping_preference, 'NO_SHIPPING');
  assert.match(pu.custom_id, /^\d{6}-[A-Z0-9]{4}\|\+49 30 000000\|Anna Example\|Gift wrap please$/);
});

test('PayPal capture: notify on first capture only', async () => {
  fake('https://api-m.sandbox.paypal.com/v1/oauth2/token', { access_token: 'tok', expires_in: 3600 });
  let captured = false;
  const orderBody = { id: '5O190127TN364715T', status: 'COMPLETED', payer: { email_address: 'anna@example.com' }, purchase_units: [{ custom_id: '261204-ABCD|+49|Anna|', items: [{ name: 'Mug', quantity: '2', unit_amount: { value: '18.00' } }], amount: { currency_code: 'USD', value: '41.00', breakdown: { shipping: { value: '5.00' } } }, payments: { captures: [{ status: 'COMPLETED', amount: { value: '41.00' } }] } }] };
  fake('https://api-m.sandbox.paypal.com/v2/checkout/orders/5O190127TN364715T/capture', () => {
    if (captured) return { status: 422, body: { name: 'UNPROCESSABLE_ENTITY', details: [{ issue: 'ORDER_ALREADY_CAPTURED' }] } };
    captured = true;
    return orderBody;
  });
  fake('https://api-m.sandbox.paypal.com/v2/checkout/orders/5O190127TN364715T', orderBody);
  const env = ENV({ PAYPAL_CLIENT_ID: 'id', PAYPAL_CLIENT_SECRET: 'sec', PAYPAL_ENV: 'sandbox' });
  const r1 = await call('/api/paypal/capture', { orderId: '5O190127TN364715T' }, env);
  assert.deepEqual([r1.body.paid, r1.body.ref, r1.body.total], [true, '261204-ABCD', 4100]);
  assert.equal(calls.filter((c) => c.url.includes('api.telegram.org')).length, 1);
  calls = [];
  const r2 = await call('/api/paypal/capture', { orderId: '5O190127TN364715T' }, env);
  assert.equal(r2.body.paid, true);
  assert.equal(calls.filter((c) => c.url.includes('api.telegram.org')).length, 0);
});

test('translation needs a token that can push to the shop repository', async () => {
  fake('https://api.github.com/repos/owner/shop', (url, init) => (init.headers.authorization === 'Bearer good' ? { permissions: { push: true } } : { status: 401, body: {} }));
  const seen = [];
  const AI = { run: async (model, input) => {
    seen.push(model);
    const arr = JSON.parse(input.messages[1].content);
    return { response: 'Here you go: ' + JSON.stringify(arr.map((x) => `[ko] ${x}`)) };
  } };
  const env = ENV({ AI });
  const denied = await call('/api/translate', { text: 'Hello', from: 'en', to: 'ko' }, env, { authorization: 'Bearer bad' });
  assert.equal(denied.status, 401);
  const one = await call('/api/translate', { text: 'Soft cotton.\n\n- Hand wash', from: 'en', to: 'ko' }, env, { authorization: 'Bearer good' });
  assert.equal(one.body.text, '[ko] Soft cotton.\n\n- Hand wash');
  const many = await call('/api/translate', { texts: ['Mug', '', 'Colour'], from: 'en', to: 'ko' }, env, { authorization: 'Bearer good' });
  assert.deepEqual(many.body.texts, ['[ko] Mug', '', '[ko] Colour']);
  assert.ok(seen.every((m) => m.includes('llama')));
});

test('translation falls back to m2m100 when the chat model fails', async () => {
  fake('https://api.github.com/repos/owner/shop', { permissions: { push: true } });
  const AI = { run: async (model, input) => {
    if (model.includes('llama')) throw new Error('model unavailable');
    return { translated_text: `<${input.target_lang}>${input.text}` };
  } };
  const r = await call('/api/translate', { text: 'Soft cotton.\n- Hand wash', from: 'en', to: 'ko' }, ENV({ AI }), { authorization: 'Bearer ok2' });
  assert.equal(r.body.text, '<ko>Soft cotton.\n- <ko>Hand wash');
});

test('PayPal capture: a declined card sends the buyer back to PayPal', async () => {
  fake('https://api-m.sandbox.paypal.com/v1/oauth2/token', { access_token: 'tok', expires_in: 3600 });
  fake('https://api-m.sandbox.paypal.com/v2/checkout/orders/7ABC1234567890123/capture', { status: 422, body: { name: 'UNPROCESSABLE_ENTITY', details: [{ issue: 'INSTRUMENT_DECLINED' }] } });
  fake('https://api-m.sandbox.paypal.com/v2/checkout/orders/7ABC1234567890123', { id: '7ABC1234567890123', status: 'APPROVED', links: [{ rel: 'payer-action', href: 'https://www.sandbox.paypal.com/checkoutnow?token=7ABC1234567890123' }] });
  const r = await call('/api/paypal/capture', { orderId: '7ABC1234567890123' }, ENV({ PAYPAL_CLIENT_ID: 'id', PAYPAL_CLIENT_SECRET: 'sec', PAYPAL_ENV: 'sandbox' }));
  assert.equal(r.body.paid, false);
  assert.equal(r.body.retry, 'https://www.sandbox.paypal.com/checkoutnow?token=7ABC1234567890123');
  assert.equal(calls.filter((c) => c.url.includes('api.telegram.org')).length, 0);
});


// ---------------------------------------------------------------- wholesale
const rfqBody = (extra = {}) => ({
  lang: 'ko',
  items: [{ id: 'hammock', qty: 20, opt: [0] }, { id: 'mug', qty: 5, opt: [] }],
  custom: ['logo', 'bogus'],
  sample: true,
  date: '2027-02-01',
  country: 'KR',
  terms: 'DAP',
  buyer: { name: 'Ji-woo Park', company: 'Camp Forest', email: 'buyer@example.com', phone: '+82 10 0000 0000' },
  notes: 'Please weave our logo.\nThanks!',
  website: '',
  ...extra,
});

test('config says whether quote requests can be sent', async () => {
  assert.equal((await call('/api/config', undefined)).body.rfq, true);
  assert.equal((await call('/api/config', undefined, ENV({ TELEGRAM_BOT_TOKEN: '', TELEGRAM_CHAT_ID: '' }))).body.rfq, false);
});

test('quote request: the seller gets the details and an admin link without email or phone', async () => {
  const r = await call('/api/rfq', rfqBody());
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.match(r.body.ref, /^R-\d{6}-[A-Z0-9]{4}$/);
  const tg = calls.filter((c) => c.url.includes('api.telegram.org'));
  assert.equal(tg.length, 1);
  const text = JSON.parse(tg[0].body).text;
  assert.match(text, new RegExp(`New quote request ${r.body.ref}`));
  assert.match(text, /• Hammock \(Colour: Green\) × 20 pieces/);
  assert.match(text, /• Mug × 5 pieces/);
  assert.match(text, /Customization: Logo$/m);
  assert.match(text, /I would like a sample first\./);
  assert.match(text, /Needed by: 2027-02-01/);
  assert.match(text, /Ship to: South Korea \(KR\)/);
  assert.match(text, /Delivery terms: DAP/);
  assert.match(text, /Name: Ji-woo Park\nCompany: Camp Forest\nEmail: buyer@example\.com\nPhone or messenger: \+82 10 0000 0000/);
  assert.match(text, /Language: Korean \(ko\)/);
  assert.match(text, /Notes:\nPlease weave our logo\.\nThanks!$/);
  const link = /Make a quotation in the admin: (https:\/\/shop\.test\/admin\/#rfq=([\w-]+))/.exec(text);
  assert.ok(link, 'admin link');
  assert.ok(text.indexOf(link[1]) < text.indexOf('Notes:'), 'the link comes before the notes');
  const payload = JSON.parse(fromBase64Url(link[2]));
  assert.deepEqual(payload, {
    ref: r.body.ref, lang: 'ko', buyer: { name: 'Ji-woo Park', company: 'Camp Forest', country: 'KR' },
    items: [{ id: 'hammock', qty: 20, opt: [0] }, { id: 'mug', qty: 5, opt: [] }],
    custom: ['logo'], sample: true, date: '2027-02-01', terms: 'DAP', notes: 'Please weave our logo.\nThanks!',
  });
  assert.ok(!link[2].includes('buyer@example') && !JSON.stringify(payload).includes('buyer@example') && !JSON.stringify(payload).includes('+82'));
});

test('quote request: everything is checked on the server', async () => {
  const err = async (extra) => (await call('/api/rfq', rfqBody(extra))).body.error;
  assert.equal(await err({ items: [{ id: 'nope', qty: 20, opt: [] }] }), 'items');
  assert.equal(await err({ items: [{ id: '__proto__', qty: 20, opt: [] }] }), 'items');
  assert.equal(await err({ items: [{ id: 'hammock', qty: 9, opt: [0] }] }), 'moq');
  assert.equal(await err({ items: [{ id: 'hammock', qty: 2.5, opt: [0] }] }), 'items');
  assert.equal(await err({ items: [{ id: 'hammock', qty: 1000000, opt: [0] }] }), 'items');
  assert.equal(await err({ items: Array.from({ length: 21 }, () => ({ id: 'mug', qty: 1, opt: [] })) }), 'items');
  assert.equal(await err({ items: [] }), 'items');
  assert.equal(await err({ buyer: { name: '', email: 'a@b.co' } }), 'buyer');
  assert.equal(await err({ buyer: { name: 'A', email: '', phone: '' } }), 'contact');
  assert.equal(await err({ buyer: { name: 'A', email: 'not-an-email' } }), 'email');
  assert.equal(await err({ country: 'Korea' }), 'country');
  assert.equal(calls.filter((c) => c.url.includes('api.telegram.org')).length, 0);
  // Unknown option values become "not decided"; long notes are cut.
  const r = await call('/api/rfq', rfqBody({ items: [{ id: 'hammock', qty: 10, opt: [7] }], notes: 'x'.repeat(5000), terms: 'XYZ', date: '2027-13-45' }));
  assert.equal(r.status, 200);
  const text = JSON.parse(calls.find((c) => c.url.includes('api.telegram.org')).body).text;
  assert.match(text, /• Hammock × 10 pieces/);
  assert.doesNotMatch(text, /Delivery terms|Needed by/);
  assert.equal(/Notes:\n(x+)/.exec(text)[1].length, 1000);
});

test('quote request: honeypot, no channel, and a channel that fails', async () => {
  const bot = await call('/api/rfq', rfqBody({ website: 'http://spam' }));
  assert.equal(bot.status, 200);
  assert.equal(calls.length, 0);
  const none = await call('/api/rfq', rfqBody(), ENV({ TELEGRAM_BOT_TOKEN: '', TELEGRAM_CHAT_ID: '' }));
  assert.equal(none.body.error, 'no_channel');
  assert.match(none.body.ref, /^R-/);
  assert.equal(calls.length, 0);
  routes = [];
  fake('https://api.telegram.org/', { status: 500, body: { ok: false } });
  const failed = await call('/api/rfq', rfqBody());
  assert.equal(failed.body.error, 'not_sent');
  assert.match(failed.body.ref, /^R-/);
});

test('quote payment with Stripe: exact part amount, quote metadata, return to the quote page', async () => {
  fake('https://api.stripe.com/v1/checkout/sessions', { id: 'cs_test_q1', url: 'https://checkout.stripe.com/c/pay/cs_test_q1' });
  const env = ENV({ STRIPE_SECRET_KEY: 'sk_test_1' });
  const r = await call('/api/quote/pay', { id: 'aaaabbbbcccc', part: 'deposit', method: 'stripe', lang: 'ko', amount: 1 }, env);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.redirect, 'https://checkout.stripe.com/c/pay/cs_test_q1');
  const c = calls.find((x) => x.url === 'https://api.stripe.com/v1/checkout/sessions');
  const p = new URLSearchParams(c.body);
  // 20 × 32 + 20 × 1.50 + 45 + 85 shipping = 800.00; 30 % = 240.00
  assert.equal(p.get('line_items[0][price_data][unit_amount]'), '24000');
  assert.equal(p.get('line_items[0][price_data][currency]'), 'usd');
  assert.equal(p.get('line_items[0][quantity]'), '1');
  assert.equal(p.get('line_items[0][price_data][product_data][name]'), '견적서 · 계약금 30%');
  assert.equal(p.get('line_items[1][price_data][unit_amount]'), null);
  assert.equal(p.get('metadata[nb_quote]'), 'aaaabbbbcccc');
  assert.equal(p.get('metadata[nb_part]'), 'deposit');
  assert.equal(p.get('metadata[nb_ref]'), 'Q-261205-AAAA');
  assert.equal(p.get('payment_intent_data[metadata][nb_quote]'), 'aaaabbbbcccc');
  assert.equal(p.get('payment_intent_data[metadata][nb_part]'), 'deposit');
  assert.equal(p.get('success_url'), 'https://shop.test/q/aaaabbbbcccc/?paid=deposit&session_id={CHECKOUT_SESSION_ID}');
  assert.equal(p.get('cancel_url'), 'https://shop.test/q/aaaabbbbcccc/?canceled=1');
  assert.equal(p.get('locale'), 'ko');
  assert.equal(c.headers['idempotency-key'], 'nbq-aaaabbbbcccc-deposit-24000-ko');
  // The seller's language page returns to itself; the full amount is the whole total.
  calls = [];
  await call('/api/quote/pay', { id: 'aaaabbbbcccc', part: 'full', method: 'stripe', lang: 'en' }, env);
  const p2 = new URLSearchParams(calls.find((x) => x.url === 'https://api.stripe.com/v1/checkout/sessions').body);
  assert.equal(p2.get('line_items[0][price_data][unit_amount]'), '80000');
  assert.equal(p2.get('line_items[0][price_data][product_data][name]'), 'Quotation · Full payment');
  assert.equal(p2.get('success_url'), 'https://shop.test/q/aaaabbbbcccc/en/?paid=full&session_id={CHECKOUT_SESSION_ID}');
  // After the deposit, only the balance can be paid.
  calls = [];
  const bal = await call('/api/quote/pay', { id: 'ddddeeeeffff', part: 'balance', method: 'stripe', lang: 'ko' }, env);
  assert.equal(bal.status, 200);
  assert.equal(new URLSearchParams(calls[0].body).get('line_items[0][price_data][unit_amount]'), '56000');
});

test('quote payment is refused when the part is not due', async () => {
  const env = ENV({ STRIPE_SECRET_KEY: 'sk_test_1', PAYPAL_CLIENT_ID: 'id', PAYPAL_CLIENT_SECRET: 'sec' });
  const pay = (body) => call('/api/quote/pay', { method: 'stripe', lang: 'ko', ...body }, env);
  assert.deepEqual([(await pay({ id: 'aaaabbbbcccc', part: 'balance' })).status, (await pay({ id: 'aaaabbbbcccc', part: 'balance' })).body.error], [409, 'not_due']);
  assert.equal((await pay({ id: 'ddddeeeeffff', part: 'deposit' })).body.error, 'not_due');
  assert.equal((await pay({ id: 'ddddeeeeffff', part: 'full' })).body.error, 'not_due');
  assert.equal((await pay({ id: 'oldoldoldold', part: 'deposit' })).body.error, 'not_due');
  assert.equal((await pay({ id: 'draftdraft12', part: 'full' })).body.error, 'not_due');
  assert.equal((await pay({ id: 'nonexistent0', part: 'full' })).status, 404);
  assert.equal((await pay({ id: '../shop', part: 'full' })).status, 404);
  assert.equal((await pay({ id: 'aaaabbbbcccc', part: 'everything' })).body.error, 'part');
  assert.equal((await call('/api/quote/pay', { id: 'aaaabbbbcccc', part: 'deposit', method: 'cod' }, env)).body.error, 'method');
  assert.equal(calls.filter((c) => c.url.includes('stripe.com') || c.url.includes('paypal.com')).length, 0);
});

test('quote payment with PayPal: one item for the exact amount, zero-decimal currencies', async () => {
  fake('https://api-m.sandbox.paypal.com/v1/oauth2/token', { access_token: 'tok', expires_in: 3600 });
  fake('https://api-m.sandbox.paypal.com/v2/checkout/orders', { id: 'PPQ1', status: 'PAYER_ACTION_REQUIRED', links: [{ rel: 'payer-action', href: 'https://www.sandbox.paypal.com/checkoutnow?token=PPQ1' }] });
  const env = ENV({ PAYPAL_CLIENT_ID: 'id', PAYPAL_CLIENT_SECRET: 'sec', PAYPAL_ENV: 'sandbox' });
  const r = await call('/api/quote/pay', { id: 'aaaabbbbcccc', part: 'deposit', method: 'paypal', lang: 'ko' }, env);
  assert.equal(r.body.redirect, 'https://www.sandbox.paypal.com/checkoutnow?token=PPQ1');
  const b = JSON.parse(calls.filter((c) => c.url.endsWith('/v2/checkout/orders')).pop().body);
  const pu = b.purchase_units[0];
  assert.equal(pu.amount.value, '240.00');
  assert.equal(pu.amount.breakdown.item_total.value, '240.00');
  assert.deepEqual(pu.items.map((i) => [i.name, i.quantity, i.unit_amount.value]), [['견적서 · 계약금 30%', '1', '240.00']]);
  assert.equal(pu.custom_id, 'nbq|aaaabbbbcccc|deposit');
  assert.equal(pu.invoice_id, 'Q-261205-AAAA-deposit');
  assert.equal(b.payment_source.paypal.experience_context.return_url, 'https://shop.test/q/aaaabbbbcccc/?pp=deposit');
  assert.equal(b.payment_source.paypal.experience_context.locale, 'ko-KR');
  // JPY: 3 × 1250.50 = 3751.5 → 3752 yen, plus 2000 shipping, one payment.
  calls = [];
  await call('/api/quote/pay', { id: 'yenyenyenyen', part: 'full', method: 'paypal', lang: 'ko' }, env);
  const y = JSON.parse(calls.filter((c) => c.url.endsWith('/v2/checkout/orders')).pop().body).purchase_units[0];
  assert.equal(y.amount.value, '5752');
  assert.equal(y.amount.currency_code, 'JPY');
});

test('"I have sent the payment": the bank transfer notice', async () => {
  const r = await call('/api/quote/notify', { id: 'aaaabbbbcccc', part: 'deposit', method: 'bank' });
  assert.equal(r.status, 200);
  assert.equal(r.body.sent, true);
  const text = JSON.parse(calls.find((c) => c.url.includes('api.telegram.org')).body).text;
  assert.match(text, /Quotation Q-261205-AAAA — Camp Forest/);
  assert.match(text, /Deposit 30%: the buyer says they paid by bank transfer\./);
  assert.match(text, /Amount: \$240\.00/);
  assert.match(text, /Quote page: https:\/\/shop\.test\/q\/aaaabbbbcccc\/en\//);
  assert.equal((await call('/api/quote/notify', { id: 'ddddeeeeffff', part: 'deposit', method: 'bank' })).body.error, 'not_due');
  assert.equal((await call('/api/quote/notify', { id: 'aaaabbbbcccc', part: 'deposit', method: 'bank' }, ENV({ TELEGRAM_BOT_TOKEN: '' }))).body.error, 'no_channel');
});

test('Stripe confirm and webhook for a quote: the seller is told once', async () => {
  let notified = false;
  const session = () => ({
    id: 'cs_test_q9', status: 'complete', payment_status: 'paid', amount_total: 24000, currency: 'usd', livemode: false,
    metadata: { nb_quote: 'aaaabbbbcccc', nb_part: 'deposit', nb_ref: 'Q-261205-AAAA' },
    payment_intent: { id: 'pi_q9', metadata: notified ? { nb_notified: '1' } : {} },
  });
  fake(/https:\/\/api\.stripe\.com\/v1\/checkout\/sessions\/cs_test_q9/, session);
  fake('https://api.stripe.com/v1/payment_intents/pi_q9', () => { notified = true; return { id: 'pi_q9' }; });
  const secret = 'whsec_q';
  const env = ENV({ STRIPE_SECRET_KEY: 'sk_test_1', STRIPE_WEBHOOK_SECRET: secret });
  const r1 = await call('/api/stripe/confirm', { sessionId: 'cs_test_q9' }, env);
  assert.deepEqual([r1.body.paid, r1.body.quote, r1.body.part, r1.body.ref, r1.body.total], [true, 'aaaabbbbcccc', 'deposit', 'Q-261205-AAAA', 24000]);
  const tg = calls.filter((c) => c.url.includes('api.telegram.org'));
  assert.equal(tg.length, 1);
  const text = JSON.parse(tg[0].body).text;
  assert.match(text, /Quotation Q-261205-AAAA — Camp Forest/);
  assert.match(text, /Deposit 30%: paid by card \(Stripe\)\. \(TEST\)/);
  assert.match(text, /Amount: \$240\.00/);
  // The webhook for the same payment finds it already notified.
  calls = [];
  const payload = JSON.stringify({ type: 'checkout.session.completed', data: { object: { id: 'cs_test_q9', payment_status: 'paid', metadata: { nb_quote: 'aaaabbbbcccc', nb_part: 'deposit', nb_ref: 'Q-261205-AAAA' } } } });
  const ts = Math.floor(Date.now() / 1000);
  const sig = createHmac('sha256', secret).update(`${ts}.${payload}`).digest('hex');
  const waits = [];
  const res = await handleApi(new Request('https://shop.test/api/stripe/webhook', { method: 'POST', headers: { 'stripe-signature': `t=${ts},v1=${sig}` }, body: payload }), env, { waitUntil: (p) => waits.push(p) });
  await Promise.all(waits);
  assert.equal(res.status, 200);
  assert.equal(calls.filter((c) => c.url.includes('api.telegram.org')).length, 0);
});

test('Stripe webhook alone notifies a quote payment', async () => {
  fake(/https:\/\/api\.stripe\.com\/v1\/checkout\/sessions\/cs_test_q10/, { id: 'cs_test_q10', status: 'complete', payment_status: 'paid', amount_total: 56000, currency: 'usd', livemode: true, metadata: { nb_quote: 'ddddeeeeffff', nb_part: 'balance', nb_ref: 'Q-261205-DDDD' }, payment_intent: { id: 'pi_q10', metadata: {} } });
  fake('https://api.stripe.com/v1/payment_intents/pi_q10', { id: 'pi_q10' });
  const secret = 'whsec_q';
  const payload = JSON.stringify({ type: 'checkout.session.completed', data: { object: { id: 'cs_test_q10', payment_status: 'paid', metadata: { nb_quote: 'ddddeeeeffff', nb_part: 'balance', nb_ref: 'Q-261205-DDDD' } } } });
  const ts = Math.floor(Date.now() / 1000);
  const sig = createHmac('sha256', secret).update(`${ts}.${payload}`).digest('hex');
  const waits = [];
  await handleApi(new Request('https://shop.test/api/stripe/webhook', { method: 'POST', headers: { 'stripe-signature': `t=${ts},v1=${sig}` }, body: payload }), ENV({ STRIPE_SECRET_KEY: 'sk_live_1', STRIPE_WEBHOOK_SECRET: secret }), { waitUntil: (p) => waits.push(p) });
  await Promise.all(waits);
  const tg = calls.filter((c) => c.url.includes('api.telegram.org'));
  assert.equal(tg.length, 1);
  assert.match(JSON.parse(tg[0].body).text, /Balance: paid by card \(Stripe\)\.\n/);
  assert.match(JSON.parse(tg[0].body).text, /Amount: \$560\.00/);
});

test('PayPal capture for a quote: quote and part come back, notice once', async () => {
  fake('https://api-m.sandbox.paypal.com/v1/oauth2/token', { access_token: 'tok', expires_in: 3600 });
  let captured = false;
  const body = { id: '8QUOTE1234567890A', status: 'COMPLETED', purchase_units: [{ custom_id: 'nbq|aaaabbbbcccc|deposit', invoice_id: 'Q-261205-AAAA-deposit', amount: { currency_code: 'USD', value: '240.00' }, payments: { captures: [{ status: 'COMPLETED', amount: { currency_code: 'USD', value: '240.00' } }] } }] };
  fake('https://api-m.sandbox.paypal.com/v2/checkout/orders/8QUOTE1234567890A/capture', () => {
    if (captured) return { status: 422, body: { name: 'UNPROCESSABLE_ENTITY', details: [{ issue: 'ORDER_ALREADY_CAPTURED' }] } };
    captured = true;
    return body;
  });
  fake('https://api-m.sandbox.paypal.com/v2/checkout/orders/8QUOTE1234567890A', body);
  const env = ENV({ PAYPAL_CLIENT_ID: 'id', PAYPAL_CLIENT_SECRET: 'sec', PAYPAL_ENV: 'sandbox' });
  const r1 = await call('/api/paypal/capture', { orderId: '8QUOTE1234567890A' }, env);
  assert.deepEqual([r1.body.paid, r1.body.quote, r1.body.part, r1.body.ref, r1.body.total], [true, 'aaaabbbbcccc', 'deposit', 'Q-261205-AAAA', 24000]);
  const tg = calls.filter((c) => c.url.includes('api.telegram.org'));
  assert.equal(tg.length, 1);
  assert.match(JSON.parse(tg[0].body).text, /Deposit 30%: paid with PayPal\. \(SANDBOX\)/);
  calls = [];
  const r2 = await call('/api/paypal/capture', { orderId: '8QUOTE1234567890A' }, env);
  assert.equal(r2.body.paid, true);
  assert.equal(calls.filter((c) => c.url.includes('api.telegram.org')).length, 0);
});

test('quote payment: a strange language falls back to the buyer\'s page', async () => {
  fake('https://api.stripe.com/v1/checkout/sessions', { id: 'cs_test_q2', url: 'https://checkout.stripe.com/c/pay/cs_test_q2' });
  const r = await call('/api/quote/pay', { id: 'aaaabbbbcccc', part: 'deposit', method: 'stripe', lang: '__proto__' }, ENV({ STRIPE_SECRET_KEY: 'sk_test_1' }));
  assert.equal(r.status, 200);
  const p = new URLSearchParams(calls.find((x) => x.url === 'https://api.stripe.com/v1/checkout/sessions').body);
  assert.equal(p.get('success_url'), 'https://shop.test/q/aaaabbbbcccc/?paid=deposit&session_id={CHECKOUT_SESSION_ID}');
  assert.equal(p.get('line_items[0][price_data][product_data][name]'), '견적서 · 계약금 30%');
});

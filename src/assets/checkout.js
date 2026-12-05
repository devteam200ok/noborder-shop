// Cart, checkout and order result pages. The build puts src/shared/order.js
// (priceOrder, formatMoney, COUNTRIES, ...) in front of this file, so the
// browser and the Worker calculate totals with the same code.

const NBX = window.NB;
const { D, T, $, $$, store, cart, toast, copy } = NBX;

const money = (minor, locale = D.locale) => formatMoney(minor, D.currency, locale);
// Country names come from the page (written at build time) when it has them.
const regionNames = (lang) => {
  const shipped = D.regions && D.regions[lang];
  if (shipped) return { of: (c) => shipped[c] || c };
  try { return new Intl.DisplayNames([lang], { type: 'region' }); } catch { return { of: (c) => c }; }
};

async function getJSON(url, opts) {
  const res = await fetch(url, opts);
  let body = {};
  try { body = await res.json(); } catch { /* not JSON */ }
  return { ok: res.ok, status: res.status, body };
}

function errorText(code) {
  const key = `checkout.err.${code}`;
  const s = T(key);
  return s === key ? T('checkout.error') : s;
}

// The message a buyer sends by chat. Written in the buyer's language and,
// when the seller uses another language, repeated in the seller's language.
function messageBlock(o, tr, names, lang) {
  const R = regionNames(lang);
  const fm = (m) => formatMoney(m, o.currency, lang);
  const out = [tr('msg.hello')];
  for (const l of o.lines) {
    const n = names ? names(l) : { name: l.name, opt: l.optText };
    out.push(`• ${n.name}${n.opt ? ` (${n.opt})` : ''} × ${l.qty} — ${fm(l.total)}`);
  }
  if (o.needsShipping) out.push(o.pickup ? `${tr('checkout.pickup')}` : `${tr('cart.shipping')}: ${o.shipping ? fm(o.shipping) : tr('cart.free')} (${R.of(o.address.country) || o.address.country})`);
  out.push(`${tr('cart.total')}: ${fm(o.total)}`);
  out.push(`${tr('msg.pay')}: ${tr(`checkout.pay.${o.method}`)}`);
  out.push(`${tr('order.ref')}: ${o.ref}`);
  out.push(`${tr('checkout.name')}: ${o.buyer.name}`);
  out.push(`${tr('checkout.phone')}: ${o.buyer.phone}`);
  if (o.buyer.email) out.push(`${tr('checkout.email')}: ${o.buyer.email}`);
  if (o.needsShipping && !o.pickup) {
    const a = o.address;
    out.push(`${tr('checkout.address')}: ${[a.line1, a.line2, a.city, [a.region, a.postal].filter(Boolean).join(' '), R.of(a.country) || a.country].filter(Boolean).join(', ')}`);
  }
  if (o.note) out.push(`${tr('checkout.note')}: ${o.note}`);
  return out.join('\n');
}

function orderMessage(o, data) {
  const mine = messageBlock(o, T, null, D.lang);
  const s = data && data.seller;
  if (!s) return mine;
  const st = (k) => (s.t && s.t[k]) || T(k);
  const names = (l) => {
    const p = s.products[l.id];
    if (!p) return { name: l.name, opt: l.optText };
    return { name: p.name, opt: p.options.map((op, i) => `${op.name}: ${op.values[l.opt[i]] ?? ''}`).join(' · ') };
  };
  return `${mine}\n\n———\n${messageBlock(o, st, names, s.lang)}`;
}

// ---------------------------------------------------------------- cart page
async function cartPage(app) {
  const q = new URLSearchParams(location.search);
  if (q.has('canceled')) $('[data-canceled]').hidden = false;

  const cfgPromise = getJSON('/api/config').then((r) => (r.ok ? r.body : {})).catch(() => ({}));
  const { body: data } = await getJSON(`/data/${D.lang}.json`, { cache: 'no-cache' });
  const shop = { currency: D.currency, products: data.products || {}, shipping: data.shipping || {} };
  const form = $('[data-checkout]');
  const tpl = $('[data-tpl-line]');
  const list = $('[data-lines]');
  const saved = store.get('nb-buyer', {});
  let cfg = {};

  // Drop items that are gone or no longer match the product options.
  let items = cart.items();
  const before = items.length;
  items = items.filter((it) => {
    const p = shop.products[it.id];
    if (!p || p.soldOut) return false;
    if (!Array.isArray(it.opt) || it.opt.length !== p.options.length) return false;
    return it.opt.every((v, i) => p.options[i].values[v] && !p.options[i].values[v].soldOut);
  });
  let clamped = false;
  for (const it of items) { const max = maxQty(shop.products[it.id]); if (it.qty > max) { it.qty = max; clamped = true; } }
  if (items.length !== before || clamped) cart.save(items);
  if (items.length !== before) $('[data-removed]').hidden = false;
  const unitWords = data.units || {};

  // Country list: every country if a zone covers "*", otherwise the listed ones.
  const zones = shop.shipping.zones || [];
  const anyWhere = zones.some((z) => z.countries.includes('*'));
  const codes = anyWhere ? COUNTRIES : [...new Set(zones.flatMap((z) => z.countries))];
  const R = regionNames(D.locale);
  const sel = form.elements.country;
  codes.map((c) => [c, R.of(c) || c]).sort((a, b) => a[1].localeCompare(b[1], D.locale)).forEach(([c, n]) => sel.add(new Option(n, c)));
  const guess = saved.country || '';
  if (guess && codes.includes(guess)) sel.value = guess;
  else if (D.country && codes.includes(D.country)) sel.value = D.country;

  for (const k of ['name', 'phone', 'email', 'line1', 'line2', 'city', 'region', 'postal']) if (saved[k] && form.elements[k]) form.elements[k].value = saved[k];

  function where() {
    const pickup = !!(form.elements.dmode && form.elements.dmode.value === 'pickup');
    return { country: sel.value, pickup };
  }

  function lineName(l) {
    const p = shop.products[l.id];
    return { name: p.name, optText: p.options.map((o, i) => `${o.name}: ${o.values[l.opt[i]].name}`).join(' · ') };
  }

  function render() {
    items = cart.items();
    const priced = priceOrder(shop, items, where());
    $('[data-loading]').hidden = true;
    const empty = priced.lines.length === 0;
    $('[data-empty]').hidden = !empty;
    $('[data-full]').hidden = empty;
    if (empty) return priced;

    list.textContent = '';
    priced.lines.forEach((l, idx) => {
      const p = shop.products[l.id];
      const li = tpl.content.firstElementChild.cloneNode(true);
      for (const a of $$('[data-l-link]', li)) a.href = p.url;
      const img = $('[data-l-img]', li);
      if (p.image) img.src = p.image; else img.remove();
      $('[data-l-name]', li).textContent = p.name;
      $('[data-l-opt]', li).textContent = lineName(l).optText;
      // Volume price reached: "Volume price from 10 pieces: $32.00 each"
      const tier = $('[data-l-tier]', li);
      if (l.tier) {
        tier.textContent = T('cart.volume', { qty: unitText(unitWords, D.lang, p.unit || 'piece', l.tier), price: money(l.unit) });
        tier.hidden = false;
      }
      const qty = $('[data-l-qty]', li);
      const max = maxQty(p);
      qty.max = String(max);
      qty.value = String(l.qty);
      $('[data-l-total]', li).textContent = money(l.total);
      const setQty = (n) => {
        const all = cart.items();
        const it = all.find((x) => x.id === l.id && JSON.stringify(x.opt) === JSON.stringify(l.opt));
        if (!it) return;
        it.qty = Math.max(1, Math.min(max, n));
        cart.save(all);
        render();
      };
      $('[data-l-dec]', li).addEventListener('click', () => setQty(l.qty - 1));
      $('[data-l-inc]', li).addEventListener('click', () => setQty(l.qty + 1));
      qty.addEventListener('change', () => setQty(parseInt(qty.value, 10) || 1));
      $('[data-l-remove]', li).addEventListener('click', () => {
        cart.save(cart.items().filter((x) => !(x.id === l.id && JSON.stringify(x.opt) === JSON.stringify(l.opt))));
        render();
      });
      li.dataset.idx = String(idx);
      list.append(li);
    });

    // Delivery
    const delivery = $('[data-delivery]');
    delivery.hidden = !priced.needsShipping;
    const pickup = where().pickup;
    $('[data-ship-fields]').hidden = pickup;
    const pn = $('[data-pickup-note]');
    if (pn) pn.hidden = !pickup;
    $('[data-address]').hidden = !priced.needsShipping || pickup;
    $$('[data-step-n]').forEach((el, i) => { el.textContent = String(i + (priced.needsShipping ? 2 : 1)); });
    const note = $('[data-zone-note]');
    if (!priced.deliverable) {
      note.textContent = T('cart.cannotShip');
      note.classList.add('form-err');
    } else {
      note.classList.remove('form-err');
      const z = typeof priced.zone === 'number' ? zones[priced.zone] : null;
      const bits = [];
      if (z) {
        if (z.name) bits.push(z.name);
        if (z.days) bits.push(T('cart.days', { days: z.days }));
        if (z.freeOver && priced.shipping > 0) bits.push(T('cart.freeOver', { amount: money(toMinor(z.freeOver, D.currency)) }));
      }
      note.textContent = bits.join(' · ');
    }

    // Totals
    $('[data-subtotal]').textContent = money(priced.subtotal);
    $('[data-ship-row]').hidden = !priced.needsShipping;
    $('[data-shipping]').textContent = !priced.deliverable ? '—' : priced.shipping ? money(priced.shipping) : T('cart.free');
    $('[data-total]').textContent = money(priced.total);
    updateMethods(priced);
    return priced;
  }

  function updateMethods(priced) {
    const show = { stripe: !!(cfg.stripe && cfg.stripe.ready), paypal: !!(cfg.paypal && cfg.paypal.ready), bank: true, cod: true, chat: true };
    let visible = 0;
    for (const el of $$('[data-method]')) {
      const m = el.dataset.method;
      el.hidden = !show[m];
      if (!el.hidden) visible++;
    }
    const checked = form.querySelector('input[name="method"]:checked');
    if ((!checked || checked.closest('[data-method]').hidden) && visible) {
      const first = $$('[data-method]').find((el) => !el.hidden);
      first.querySelector('input').checked = true;
    }
    $('[data-no-methods]').hidden = visible > 0;
    $('[data-secure]').hidden = !(show.stripe || show.paypal);
    const m = (form.querySelector('input[name="method"]:checked') || {}).value;
    $('[data-test]').hidden = !((m === 'stripe' && cfg.stripe && cfg.stripe.test) || (m === 'paypal' && cfg.paypal && cfg.paypal.sandbox));
    // Only touch the button when its text really changes: replacing it while
    // the buyer is clicking makes Safari drop the click.
    const btn = $('[data-submit]');
    const disabled = !visible || !priced.deliverable;
    if (btn.disabled !== disabled) btn.disabled = disabled;
    const label = m === 'stripe' || m === 'paypal' ? T('checkout.continuePay', { amount: money(priced.total) }) : m === 'chat' ? T('checkout.continueChat') : T('checkout.place');
    if (btn.textContent !== label) btn.textContent = label;
  }

  let priced = render();
  // Re-calculate only when something that changes the price or the form does.
  form.addEventListener('change', (e) => { if (['country', 'dmode', 'method'].includes(e.target.name)) priced = render(); });
  cfg = await cfgPromise;
  if (cfg.country && !saved.country && codes.includes(cfg.country)) sel.value = cfg.country;
  priced = render();

  function invalid(el, on) { el.setAttribute('aria-invalid', on ? 'true' : 'false'); }
  function validate() {
    const f = form.elements;
    const needs = priced.needsShipping && !where().pickup;
    const req = ['name', 'phone', ...(needs ? ['line1', 'city'] : [])];
    let first = null;
    for (const k of ['name', 'phone', 'email', 'line1', 'city']) invalid(f[k], false);
    for (const k of req) {
      if (!f[k].value.trim()) { invalid(f[k], true); first = first || f[k]; }
    }
    const email = f.email.value.trim();
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { invalid(f.email, true); first = first || f.email; }
    return first;
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = $('[data-error]');
    err.hidden = true;
    const bad = validate();
    if (bad) {
      err.textContent = bad.name === 'email' ? T('checkout.invalidEmail') : T('checkout.required');
      err.hidden = false;
      bad.focus();
      return;
    }
    const f = form.elements;
    const method = (form.querySelector('input[name="method"]:checked') || {}).value;
    if (!method) return;
    const w = where();
    const buyer = { name: f.name.value.trim(), phone: f.phone.value.trim(), email: f.email.value.trim() };
    const address = { line1: f.line1.value.trim(), line2: f.line2.value.trim(), city: f.city.value.trim(), region: f.region.value.trim(), postal: f.postal.value.trim(), country: w.country };
    store.set('nb-buyer', { ...buyer, ...address });
    const btn = $('[data-submit]');
    const label = btn.textContent;
    btn.disabled = true;
    btn.textContent = T('checkout.processing');
    try {
      const r = await getJSON('/api/checkout', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ method, lang: D.lang, items: priced.lines.map((l) => ({ id: l.id, opt: l.opt, qty: l.qty })), where: w, buyer, address, note: f.note.value.trim(), website: f.website.value }),
      });
      if (!r.ok || !r.body.ref) throw new Error(r.body.error || 'error');
      const total = r.body.total ?? priced.total;
      const order = {
        ref: r.body.ref, method, currency: D.currency, lang: D.lang, time: Date.now(),
        lines: priced.lines.map((l) => ({ id: l.id, opt: l.opt, qty: l.qty, total: l.total, name: shop.products[l.id].name, optText: lineName(l).optText })),
        subtotal: priced.subtotal, shipping: priced.shipping, total, needsShipping: priced.needsShipping, pickup: w.pickup,
        buyer, address, note: f.note.value.trim(),
      };
      order.text = orderMessage(order, data);
      if (r.body.redirect) {
        store.set('nb-pending', order);
        location.href = r.body.redirect;
        return;
      }
      store.set('nb-last-order', order);
      cart.clear();
      location.href = `${D.prefix}/order/?ref=${encodeURIComponent(order.ref)}&m=${method}`;
    } catch (ex) {
      err.textContent = errorText(ex.message);
      err.hidden = false;
      btn.disabled = false;
      btn.textContent = label;
    }
  });
}

// ---------------------------------------------------------------- order page
function show(app, state) {
  for (const el of $$('[data-state]', app)) el.hidden = el.dataset.state !== state;
}

function fillSummary(app, o) {
  if (!o || !o.lines) return;
  const box = $('[data-summary-box]', app);
  const ul = $('[data-sum-lines]', app);
  ul.textContent = '';
  for (const l of o.lines) {
    const li = document.createElement('li');
    const a = document.createElement('span');
    a.textContent = `${l.name}${l.optText ? ` (${l.optText})` : ''} × ${l.qty}`;
    const b = document.createElement('strong');
    b.textContent = money(l.total);
    li.append(a, b);
    ul.append(li);
  }
  $('[data-subtotal]', box).textContent = money(o.subtotal);
  $('[data-ship-row]', box).hidden = !o.needsShipping;
  $('[data-shipping]', box).textContent = o.pickup ? T('checkout.pickup') : o.shipping ? money(o.shipping) : T('cart.free');
  $('[data-total]', box).textContent = money(o.total);
  box.hidden = false;
}

async function orderPage(app) {
  const q = new URLSearchParams(location.search);
  const m = q.get('m');
  let order = null;
  let result = null;

  if (m === 'stripe' && q.get('session_id')) {
    const r = await getJSON('/api/stripe/confirm', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId: q.get('session_id') }) }).catch(() => ({ ok: false, body: {} }));
    result = r.ok ? r.body : null;
  } else if (m === 'paypal' && q.get('token')) {
    const r = await getJSON('/api/paypal/capture', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ orderId: q.get('token') }) }).catch(() => ({ ok: false, body: {} }));
    result = r.ok ? r.body : null;
    // The card was declined: back to the cart (it is still full) to try again
    // or choose another way to pay.
    if (result && result.error === 'INSTRUMENT_DECLINED') {
      location.href = `${D.prefix}/cart/?canceled=1`;
      return;
    }
  }

  if (m === 'stripe' || m === 'paypal') {
    if (!result || !(result.paid || result.pending)) { show(app, 'failed'); return; }
    const pending = store.get('nb-pending', null);
    order = pending && pending.ref === result.ref ? pending : { ref: result.ref, method: m, currency: D.currency, total: result.total };
    cart.clear();
    store.del('nb-pending');
    $('[data-paid]', app).hidden = !result.paid;
    $('[data-pending]', app).hidden = !result.pending;
  } else {
    const ref = q.get('ref');
    const last = store.get('nb-last-order', null);
    if (!ref || !last || last.ref !== ref) { show(app, 'missing'); return; }
    order = last;
    const box = { bank: '[data-bank-box]', cod: '[data-cod-box]', chat: '[data-chat-box]' }[order.method];
    if (box) $(box, app).hidden = false;
    for (const el of $$('[data-amount]', app)) el.textContent = money(order.total);
  }

  $('[data-ref]', app).textContent = order.ref;
  fillSummary(app, order);
  show(app, 'done');

  NBX.chatText = (el) => {
    if (el.dataset.purpose === 'proof') return `${T('msg.proof', { ref: order.ref })}\n${T('cart.total')}: ${money(order.total)}`;
    return order.text || `${T('order.ref')}: ${order.ref}`;
  };
  const copyBtn = $('[data-copy-order]', app);
  if (copyBtn) copyBtn.addEventListener('click', async () => { if (await copy(order.text || order.ref)) toast(T('order.copied')); });
}

const cartApp = $('[data-cart-app]');
if (cartApp) cartPage(cartApp).catch((e) => { console.error(e); $('[data-loading]').textContent = T('checkout.error'); });
const orderApp = $('[data-order-app]');
if (orderApp) orderPage(orderApp).catch((e) => { console.error(e); show(orderApp, 'failed'); });

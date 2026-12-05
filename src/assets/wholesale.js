// Wholesale pages in the browser: the quote request form (/quote/) and the
// quotation page (/q/<id>/). The build puts src/shared/order.js in front of
// this file (quoteTotals, quoteDue, unitText, formatMoney, COUNTRIES, ...),
// and shop.js (window.NB) runs first.

const NBW = window.NB;
const { D, T, $, $$, store, toast, copy } = NBW;

// Country names come from the page (written at build time) when it has them.
const regionNamesW = (lang) => {
  const shipped = D.regions && D.regions[lang];
  if (shipped) return { of: (c) => shipped[c] || c };
  try { return new Intl.DisplayNames([lang], { type: 'region' }); } catch { return { of: (c) => c }; }
};
const dateTextW = (d, lang) => { try { return new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(`${d}T00:00:00Z`)); } catch { return d; } };
const fill = (s, vars) => (vars ? String(s).replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m)) : String(s));
const pad2 = (n) => String(n).padStart(2, '0');
const localToday = () => { const d = new Date(); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; };
// What is due is decided on the UTC date, like the build and the Worker do.
const utcToday = () => new Date().toISOString().slice(0, 10);

async function getJSONW(url, opts) {
  const res = await fetch(url, opts);
  let body = {};
  try { body = await res.json(); } catch { /* not JSON */ }
  return { ok: res.ok, status: res.status, body };
}
const postJSON = (url, body) => getJSONW(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => ({ ok: false, status: 0, body: {} }));

// Text of a key in the seller's language (from the build), else the page's.
function sellerT(seller) {
  return (k, vars) => fill((seller && seller.t && seller.t[k]) || T(k), vars);
}

// ---------------------------------------------------------------- quote request (/quote/)
async function rfqPage(app) {
  const form = $('[data-rfq]', app);
  const rowsEl = $('[data-rows]', form);
  const tpl = $('[data-tpl-row]');
  const err = $('[data-error]', form);
  const params = new URLSearchParams(location.search);
  const cfgPromise = getJSONW('/api/config').then((r) => (r.ok ? r.body : {})).catch(() => ({}));
  const { body: data } = await getJSONW(`/data/${D.lang}.json`, { cache: 'no-cache' });
  const products = data.products || {};
  const ids = Object.keys(products);
  const known = (id) => !!id && Object.prototype.hasOwnProperty.call(products, id);
  const words = data.units || {};
  const units = (lang, unit, n) => unitText(words, lang, unit, n);
  const money = (minor) => formatMoney(minor, D.currency, D.locale);
  const isWs = (id) => known(id) && !!products[id].wholesale;
  const unitOf = (id) => (isWs(id) && products[id].unit) || 'piece';
  $('[data-loading]', app).hidden = true;
  if (!ids.length) { $('[data-loading]', app).textContent = T('rfq.none'); $('[data-loading]', app).hidden = false; return; }
  form.hidden = false;

  // Ship-to country: the visitor's country (from Cloudflare) once known.
  const R = regionNamesW(D.locale);
  const country = form.elements.country;
  country.add(new Option('—', ''));
  COUNTRIES.map((c) => [c, R.of(c) || c]).sort((a, b) => a[1].localeCompare(b[1], D.locale)).forEach(([c, n]) => country.add(new Option(n, c)));
  const saved = store.get('nb-buyer', {});
  if (saved.country) country.value = saved.country;
  for (const [k, from] of [['name', 'name'], ['email', 'email'], ['phone', 'phone']]) if (saved[from] && form.elements[k]) form.elements[k].value = saved[from];
  const today = localToday();
  form.elements.date.min = today;

  const invalid = (el, on) => el.setAttribute('aria-invalid', on ? 'true' : 'false');
  const rows = () => $$('.rfq-row', rowsEl);

  function hint(row) {
    const id = $('[data-r-product]', row).value;
    const p = products[id];
    const el = $('[data-r-hint]', row);
    const bits = [];
    if (p && isWs(id)) {
      if (p.moq > 1) bits.push(T('rfq.moq', { qty: units(D.lang, unitOf(id), p.moq) }));
      if (p.tiers && p.tiers.length) {
        const low = Math.min(...p.tiers.map((x) => x.price));
        // Quote-only volume prices can have more decimals (0.035 a piece); the cart rounds.
        bits.push(T('rfq.from', { price: p.cart === false ? unitPrice(low, D.currency, D.locale) : money(toMinor(low, D.currency)) }));
      }
    }
    el.textContent = bits.join(' · ');
    el.hidden = !bits.length;
  }

  function options(row) {
    const id = $('[data-r-product]', row).value;
    const p = products[id];
    const box = $('[data-r-opts]', row);
    box.textContent = '';
    if (!p) return;
    p.options.forEach((o, i) => {
      const label = document.createElement('label');
      label.className = 'fld';
      const span = document.createElement('span');
      span.textContent = o.name;
      const sel = document.createElement('select');
      sel.dataset.rOpt = String(i);
      sel.add(new Option(T('rfq.anyOption'), '-1'));
      o.values.forEach((v, vi) => sel.add(new Option(v.name, String(vi))));
      label.append(span, sel);
      box.append(label);
    });
  }

  function custom() {
    const box = $('[data-custom-box]', form);
    const list = $('[data-custom]', form);
    const on = new Set($$('input[name="custom"]:checked', list).map((x) => x.value));
    const want = new Set(rows().flatMap((r) => { const id = $('[data-r-product]', r).value; return isWs(id) ? products[id].custom || [] : []; }));
    list.textContent = '';
    for (const c of CUSTOM.filter((x) => want.has(x))) {
      const label = document.createElement('label');
      label.className = 'check';
      const box2 = document.createElement('input');
      box2.type = 'checkbox';
      box2.name = 'custom';
      box2.value = c;
      box2.checked = on.has(c);
      const span = document.createElement('span');
      span.textContent = T(`ws.custom.${c}`);
      label.append(box2, span);
      list.append(label);
    }
    box.hidden = !want.size;
  }

  function number() {
    const all = rows();
    all.forEach((r, i) => {
      $('[data-r-n]', r).textContent = T('rfq.rowN', { n: (() => { try { return new Intl.NumberFormat(D.locale).format(i + 1); } catch { return String(i + 1); } })() });
      $('[data-r-remove]', r).hidden = all.length < 2;
    });
    $('[data-add-row]', form).hidden = all.length >= D.maxRows;
    $('[data-row-limit]', form).hidden = all.length < D.maxRows;
  }

  function addRow(pre = {}) {
    if (rows().length >= D.maxRows) return null;
    const row = tpl.content.firstElementChild.cloneNode(true);
    const sel = $('[data-r-product]', row);
    sel.add(new Option(T('rfq.choose'), ''));
    const wsIds = ids.filter(isWs);
    const other = ids.filter((id) => !isWs(id));
    if (wsIds.length && other.length) {
      for (const [label, list] of [[T('rfq.groupWholesale'), wsIds], [T('rfq.groupOther'), other]]) {
        const g = document.createElement('optgroup');
        g.label = label;
        list.forEach((id) => g.append(new Option(products[id].name, id)));
        sel.append(g);
      }
    } else ids.forEach((id) => sel.add(new Option(products[id].name, id)));
    if (known(pre.id)) sel.value = pre.id;
    const qty = $('[data-r-qty]', row);
    qty.max = String(D.maxQty);
    const moqOf = (id) => (isWs(id) && products[id].moq) || 1;
    qty.value = pre.qty ? String(pre.qty) : sel.value ? String(moqOf(sel.value)) : '';
    sel.addEventListener('change', () => {
      options(row);
      // A new product starts at its minimum order; a larger quantity is kept.
      if (sel.value && !(Number(qty.value) >= moqOf(sel.value))) qty.value = String(moqOf(sel.value));
      invalid(sel, false);
      hint(row);
      custom();
    });
    qty.addEventListener('input', () => invalid(qty, false));
    $('[data-r-remove]', row).addEventListener('click', () => { row.remove(); number(); custom(); });
    rowsEl.append(row);
    options(row);
    if (Array.isArray(pre.opt)) $$('[data-r-opt]', row).forEach((s, i) => { if (pre.opt[i] != null) s.value = String(pre.opt[i]); });
    hint(row);
    number();
    custom();
    return row;
  }

  // A field marked as wrong is fine again as soon as it is changed.
  form.addEventListener('input', (e) => { if (e.target.getAttribute('aria-invalid') === 'true') invalid(e.target, false); });
  // The chosen delivery term, explained in full (the select cuts it on phones).
  const termsHint = $('[data-terms-hint]', form);
  const termsHelp = termsHint.textContent;
  form.elements.terms.addEventListener('change', () => {
    const c = form.elements.terms.value;
    termsHint.textContent = c ? `${c}: ${T(`ws.terms.${c}`)}` : termsHelp;
  });

  $('[data-add-row]', form).addEventListener('click', () => {
    const row = addRow();
    if (row) $('[data-r-product]', row).focus();
  });

  // ?p=<product>&q=<quantity>&sample=1 from the product page
  const pre = params.get('p');
  const preQty = Math.trunc(Number(params.get('q')));
  addRow({ id: known(pre) ? pre : '', qty: preQty >= 1 && preQty <= D.maxQty ? preQty : 0 });
  if (params.get('sample') === '1') form.elements.sample.checked = true;

  function collect() {
    const f = form.elements;
    let bad = null;
    const flag = (el, msg) => { invalid(el, true); bad = bad || { el, msg }; };
    for (const el of [f.name, f.email, f.phone, f.country]) invalid(el, false);
    const items = [];
    // The minimum order counts a product across its rows (6 green + 4 blue),
    // like volume prices do.
    const perProduct = new Map();
    for (const row of rows()) {
      const sel = $('[data-r-product]', row);
      const qty = $('[data-r-qty]', row);
      invalid(sel, false);
      invalid(qty, false);
      const id = sel.value;
      const p = known(id) ? products[id] : null;
      const n = Number(qty.value);
      if (!p) { flag(sel, T('rfq.err.products')); continue; }
      if (!(Number.isInteger(n) && n >= 1 && n <= D.maxQty)) { flag(qty, T('rfq.err.products')); continue; }
      items.push({ id, qty: n, opt: $$('[data-r-opt]', row).map((s) => Number(s.value)) });
      const sum = perProduct.get(id) || { n: 0, els: [] };
      sum.n += n;
      sum.els.push(qty);
      perProduct.set(id, sum);
    }
    for (const [id, sum] of perProduct) {
      const moq = (isWs(id) && products[id].moq) || 1;
      if (sum.n < moq) for (const el of sum.els) flag(el, T('rfq.err.moq', { product: products[id].name, qty: units(D.lang, unitOf(id), moq) }));
    }
    const buyer = { name: f.name.value.trim(), company: f.company.value.trim(), email: f.email.value.trim(), phone: f.phone.value.trim() };
    if (!buyer.name) flag(f.name, T('rfq.err.required'));
    if (!f.country.value) flag(f.country, T('rfq.err.required'));
    if (buyer.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(buyer.email)) flag(f.email, T('rfq.err.email'));
    else if (!buyer.email && !buyer.phone) { invalid(f.phone, true); flag(f.email, T('rfq.err.contact')); }
    const date = f.date.value && /^\d{4}-\d{2}-\d{2}$/.test(f.date.value) ? f.date.value : '';
    return {
      bad,
      req: {
        lang: D.lang, items, buyer, country: f.country.value, terms: f.terms.value, date, sample: f.sample.checked,
        custom: $$('input[name="custom"]:checked', form).map((x) => x.value), notes: f.notes.value.trim().slice(0, 1000), website: f.website.value,
      },
    };
  }

  // The request as a chat message: in the buyer's language and, when the shop
  // uses another language, again in the shop's language.
  function block(req, ref, tr, lang, names) {
    const Rn = regionNamesW(lang);
    const out = [tr('rfq.msg.hello')];
    for (const it of req.items) {
      const n = names(it);
      out.push(`• ${n.name}${n.opt ? ` (${n.opt})` : ''} × ${units(lang, unitOf(it.id), it.qty)}`);
    }
    if (req.custom.length) out.push(`${tr('rfq.msg.custom')}: ${req.custom.map((c) => tr(`ws.custom.${c}`)).join(', ')}`);
    if (req.sample) out.push(tr('rfq.msg.sample'));
    if (req.date) out.push(`${tr('rfq.msg.date')}: ${dateTextW(req.date, lang)}`);
    if (req.country) out.push(`${tr('rfq.msg.country')}: ${Rn.of(req.country) || req.country}`);
    if (req.terms) out.push(`${tr('rfq.msg.terms')}: ${req.terms}`);
    out.push(`${tr('rfq.msg.ref')}: ${ref}`);
    out.push(`${tr('rfq.msg.name')}: ${req.buyer.name}`);
    if (req.buyer.company) out.push(`${tr('rfq.msg.company')}: ${req.buyer.company}`);
    if (req.buyer.email) out.push(`${tr('rfq.msg.email')}: ${req.buyer.email}`);
    if (req.buyer.phone) out.push(`${tr('rfq.msg.phone')}: ${req.buyer.phone}`);
    if (req.notes) out.push(`${tr('rfq.msg.notes')}: ${req.notes}`);
    return out.join('\n');
  }
  function requestText(req, ref) {
    const optText = (opts, opt, valueName) => opts.map((o, i) => (opt[i] >= 0 ? `${o.name}: ${valueName(o, opt[i])}` : '')).filter(Boolean).join(' · ');
    const mine = block(req, ref, T, D.lang, (it) => {
      const p = products[it.id];
      return { name: p.name, opt: optText(p.options, it.opt, (o, v) => o.values[v].name) };
    });
    const s = data.seller;
    if (!s) return mine;
    return `${mine}\n\n———\n${block(req, ref, sellerT(s), s.lang, (it) => {
      const p = s.products[it.id];
      if (!p) return { name: products[it.id].name, opt: '' };
      return { name: p.name, opt: optText(p.options, it.opt, (o, v) => o.values[v] ?? '') };
    })}`;
  }

  function showState(state) {
    for (const el of $$('[data-state]', app)) el.hidden = el.dataset.state !== state;
    window.scrollTo({ top: 0 });
  }
  function sent(req, ref) {
    $('[data-ref]', app).textContent = ref;
    NBW.chatText = () => requestText(req, ref);
    showState('sent');
  }
  function manual(req, ref) {
    const text = requestText(req, ref || `R-${orderRef()}`);
    $('[data-text]', app).textContent = text;
    NBW.chatText = () => text;
    showState('manual');
  }
  $('[data-copy]', app).addEventListener('click', async () => { if (await copy($('[data-text]', app).textContent)) toast(T('order.copied')); });

  const btn = $('[data-submit]', form);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    err.hidden = true;
    const { bad, req } = collect();
    if (bad) {
      err.textContent = bad.msg;
      err.hidden = false;
      bad.el.focus();
      return;
    }
    store.set('nb-buyer', { ...store.get('nb-buyer', {}), name: req.buyer.name, email: req.buyer.email, phone: req.buyer.phone, country: req.country });
    const cfg = await cfgPromise;
    // No notification channel: the buyer sends the request by message.
    if (!cfg.rfq) { manual(req, ''); return; }
    const label = btn.textContent;
    btn.disabled = true;
    btn.textContent = T('checkout.processing');
    const r = await postJSON('/api/rfq', req);
    btn.disabled = false;
    btn.textContent = label;
    if (r.ok && r.body.ref) { sent(req, r.body.ref); return; }
    const code = r.body.error;
    if (['items', 'moq', 'buyer', 'contact', 'country', 'json'].includes(code)) {
      const key = `rfq.err.${code}`;
      err.textContent = T(key) === key ? T('rfq.err.required') : T(key);
      err.hidden = false;
      return;
    }
    // Not sent (no channel, server or network problem): never lose the request.
    manual(req, r.body.ref || '');
  });

  // Ship-to country from Cloudflare when the buyer has not chosen one.
  cfgPromise.then((cfg) => {
    if (cfg.country && !country.value && COUNTRIES.includes(cfg.country)) country.value = cfg.country;
    if (!cfg.rfq) btn.textContent = T('rfq.continue');
  });
}

// ---------------------------------------------------------------- quotation (/q/<id>/)
async function quotePage(app) {
  const Q = D.quote;
  const cur = Q.currency;
  const money = (minor) => formatMoney(minor, cur, D.locale);
  const tot = quoteTotals(Q, cur);
  const today = utcToday();
  const pct = (() => { try { return new Intl.NumberFormat(D.lang).format(Q.deposit); } catch { return String(Q.deposit); } })();
  const partName = (part, tr = T) => tr(`quote.part.${part}`, { pct });
  const link = location.origin + D.self;
  const paidNote = $('[data-paid-note]', app);
  const payNote = $('[data-pay-note]', app);
  const params = new URLSearchParams(location.search);

  // Payments made from this browser that the seller has not recorded yet.
  const local = store.get('nb-quote-paid', {});
  const mine = (local && local[Q.id]) || {};
  // The buyer's own calendar day, only shown back to them ("You paid … on").
  const remember = (part) => { mine[part] = localToday(); store.set('nb-quote-paid', { ...store.get('nb-quote-paid', {}), [Q.id]: mine }); };

  // Back from Stripe or PayPal: confirm the payment with the shop's API.
  const back = params.get('session_id') ? 'stripe' : params.get('pp') && params.get('token') ? 'paypal' : params.has('canceled') ? 'canceled' : '';
  if (back) history.replaceState(null, '', location.pathname);
  if (back === 'canceled') { payNote.textContent = T('quote.canceledPay'); payNote.hidden = false; }
  if (back === 'stripe' || back === 'paypal') {
    paidNote.textContent = T('quote.payChecking');
    paidNote.hidden = false;
    const r = back === 'stripe'
      ? await postJSON('/api/stripe/confirm', { sessionId: params.get('session_id') })
      : await postJSON('/api/paypal/capture', { orderId: params.get('token') });
    const ok = r.ok && r.body.quote === Q.id && (r.body.paid || r.body.pending) && QUOTE_PARTS.includes(r.body.part);
    if (ok) {
      // Remembered either way, so the same part is not offered again.
      remember(r.body.part);
      paidNote.textContent = T(r.body.paid ? 'quote.paid' : 'quote.payPending');
    } else {
      paidNote.hidden = true;
      payNote.textContent = r.body.error === 'INSTRUMENT_DECLINED' ? T('quote.err.declined') : T('quote.payFailed');
      payNote.hidden = false;
    }
  }

  // What can be paid now: from the quote file, minus what this browser paid.
  let due = quoteDue(Q, today);
  const unrecorded = QUOTE_PARTS.filter((x) => mine[x] && !(Q.paid && Q.paid[x]));
  if (unrecorded.includes('full')) due = [];
  if (unrecorded.includes('deposit')) due = due.filter((x) => x !== 'deposit' && x !== 'full');
  if (unrecorded.includes('balance')) due = due.filter((x) => x !== 'balance');
  if (unrecorded.length && paidNote.hidden) {
    paidNote.textContent = unrecorded.map((x) => T('quote.paidLocal', { part: partName(x), date: dateTextW(mine[x], D.lang) })).join(' ');
    paidNote.hidden = false;
  }
  const expired = $('[data-expired]', app);
  const paid = Q.paid || {};
  const anyPaid = paid.deposit || paid.balance || paid.full;
  if (expired) expired.hidden = !(!anyPaid && Q.validUntil && today > Q.validUntil && ['sent', 'accepted', 'deposit', 'production', 'ready', 'shipped'].includes(Q.status));
  // The same rules as the build (src/pages/wholesale.js): nothing is due once
  // the quote is paid in full, delivered or canceled, or when a part is 0.
  const closed = !!(paid.full || paid.balance || (isSplit(Q) && paid.deposit && tot.balance === 0)) || ['delivered', 'canceled'].includes(Q.status);
  for (const li of $$('[data-part]', app)) {
    const part = li.dataset.part;
    if (paid[part]) continue;
    const text = closed || !(partAmount(tot, part) > 0) ? '' : due.includes(part) ? T('quote.dueNow') : part === 'balance' ? T('quote.dueLater') : '';
    const el = $('[data-part-state]', li);
    if (el.textContent !== text) el.textContent = text;
  }

  // Messages to the seller, written for the chat buttons.
  const st = sellerT(D.seller);
  const both = (key, vars, sellerVars) => {
    const mineText = T(key, vars);
    return D.seller ? `${mineText}\n\n———\n${st(key, sellerVars || vars)}` : mineText;
  };
  const pay = $('[data-pay]', app);
  const partsBox = pay && $('[data-parts]', pay);
  const part = () => (due.length === 1 ? due[0] : ((partsBox && partsBox.querySelector('input:checked')) || {}).value || due[0]);
  NBW.chatText = (el) => {
    const p = due.length ? part() : '';
    const amount = p ? money(partAmount(tot, p)) : money(tot.total);
    if (el.dataset.purpose === 'proof' && p) return `${both('quote.msgPaid', { part: partName(p), amount, ref: Q.ref }, { part: partName(p, st), amount, ref: Q.ref })}\n${link}`;
    if (el.dataset.purpose === 'pay') return `${both('quote.msgPay', { ref: Q.ref, amount })}\n${link}`;
    return `${both('quote.msgAsk', { ref: Q.ref })}\n${link}`;
  };

  if (!pay || !due.length) return;
  const now = $('[data-pay-now]', pay);
  now.hidden = false;
  if (partsBox) partsBox.hidden = !(due.includes('deposit') && due.includes('full'));
  const err = $('[data-pay-err]', pay);
  const btnStripe = $('[data-pay-m="stripe"]', pay);
  const btnPaypal = $('[data-pay-m="paypal"]', pay);
  const btnBank = $('[data-pay-m="bank"]', pay);
  const bankBox = $('[data-bank]', pay);
  const setText = (el, text) => { if (el && el.textContent !== text) el.textContent = text; };
  // Only touch a button's text when it really changes: Safari drops a click
  // on a button whose text is replaced while it is being pressed.
  function labels() {
    const amount = money(partAmount(tot, part()));
    setText($('[data-label]', btnStripe), T('quote.payCard', { amount }));
    setText($('[data-label]', btnPaypal), T('quote.payPaypal', { amount }));
    setText(bankBox && $('[data-bank-amount]', bankBox), amount);
  }
  labels();
  if (partsBox) partsBox.addEventListener('change', labels);

  const cfg = await getJSONW('/api/config').then((r) => (r.ok ? r.body : {})).catch(() => ({}));
  btnStripe.hidden = !(cfg.stripe && cfg.stripe.ready);
  // PayPal depends on the quote's currency, which can differ from the shop's.
  const paypalOn = !!(cfg.paypal && cfg.paypal.on && paypalSupports(cur));
  btnPaypal.hidden = !paypalOn;
  $('[data-test]', pay).hidden = !((cfg.stripe && cfg.stripe.ready && cfg.stripe.test) || (paypalOn && cfg.paypal.sandbox));
  $('[data-secure]', pay).hidden = btnStripe.hidden && btnPaypal.hidden;

  const errorText = (code) => {
    for (const key of [`quote.err.${code}`, `checkout.err.${code}`]) if (T(key) !== key) return T(key);
    return T('checkout.error');
  };
  async function go(method, btn) {
    err.hidden = true;
    for (const b of [btnStripe, btnPaypal]) b.disabled = true;
    const r = await postJSON('/api/quote/pay', { id: Q.id, part: part(), method, lang: D.lang });
    if (r.ok && r.body.redirect) { location.href = r.body.redirect; return; }
    for (const b of [btnStripe, btnPaypal]) b.disabled = false;
    err.textContent = errorText(r.body.error || 'error');
    err.hidden = false;
    btn.focus();
  }
  btnStripe.addEventListener('click', () => go('stripe', btnStripe));
  btnPaypal.addEventListener('click', () => go('paypal', btnPaypal));

  if (btnBank && bankBox) {
    btnBank.addEventListener('click', () => {
      bankBox.hidden = false;
      btnBank.setAttribute('aria-expanded', 'true');
      bankBox.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    const sentBtn = $('[data-bank-sent]', bankBox);
    const thanks = $('[data-bank-thanks]', bankBox);
    const proof = $('[data-bank-proof]', bankBox);
    const told = `nb-quote-told-${Q.id}`;
    const proofText = proof && $('[data-bank-proof-text]', proof);
    sentBtn.addEventListener('click', async () => {
      sentBtn.disabled = true;
      const r = await postJSON('/api/quote/notify', { id: Q.id, part: part(), method: 'bank' });
      const told2 = r.ok && r.body.sent;
      if (told2) {
        thanks.hidden = false;
        try { sessionStorage.setItem(told, part()); } catch { /* private mode */ }
      } else sentBtn.disabled = false;
      // Without a notification channel the receipt by message is the way to tell the shop.
      if (proofText) setText(proofText, T(told2 ? 'quote.bankProof' : 'quote.bankProofOnly'));
      if (proof) proof.hidden = false;
      if (!told2 && !proof) { err.textContent = errorText(r.body.error || 'error'); err.hidden = false; }
    });
    try { if (sessionStorage.getItem(told)) { sentBtn.disabled = true; thanks.hidden = false; if (proof) proof.hidden = false; } } catch { /* private mode */ }
  }
}

const rfqApp = $('[data-rfq-app]');
if (rfqApp) rfqPage(rfqApp).catch((e) => { console.error(e); });
const quoteApp = $('[data-quote-app]');
if (quoteApp) quotePage(quoteApp).catch((e) => { console.error(e); });

// Wholesale pages: the box on product pages, the quote request form (/quote/),
// quotation pages (/q/<id>/) and the printable documents. Quote pages are
// linked from nowhere and never indexed; their random id keeps them private
// only while the shop's repository (shop/quotes/) is private.

import { html, raw, attrs, md } from '../lib/html.js';
import { pick } from '../lib/i18n.js';
import { page, icon } from './layout.js';
import { contactLinks } from './parts.js';
import { formatMoney, unitPrice, toMinor, quoteTotals, quoteDue, isSplit, lineMinor, INCOTERMS, MAX_RFQ_ROWS, MAX_RFQ_QTY, REGION_FIX, DURATION_FIX } from '../shared/order.js';

const L = (ctx, v) => pick(v, ctx.lang, ctx.s.language);
const safe = (fn, fallback) => { try { return fn() || fallback; } catch { return fallback; } };

// ---------------------------------------------------------------- formatting
// Unit prices can have more decimals than the currency (0.035 USD a piece):
// unitPrice() in src/shared/order.js, also used by the browser.
export { unitPrice };
export const duration = (n, unit, lang) => {
  const fix = DURATION_FIX[lang] && DURATION_FIX[lang][unit];
  if (fix) return fix.replace('{n}', safe(() => new Intl.NumberFormat(lang).format(n), String(n)));
  return safe(() => new Intl.NumberFormat(lang, { style: 'unit', unit, unitDisplay: 'long' }).format(n), `${n} ${unit}`);
};
const measure = (n, unit, lang) => safe(() => new Intl.NumberFormat(lang, { style: 'unit', unit, unitDisplay: 'short' }).format(n), `${n} ${unit}`);
const number = (n, lang) => safe(() => new Intl.NumberFormat(lang).format(n), String(n));
// "Label: value" in each language's typography (French puts a space before the colon).
const colon = (lang) => (/^fr/.test(lang) ? '\u202f: ' : /^(zh|ja)/.test(lang) ? '：' : ': ');
export const dateText = (d, lang) => (d ? safe(() => new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(`${d}T00:00:00Z`)), d) : '');
export const region = (code, lang) => (code ? (REGION_FIX[lang] && REGION_FIX[lang][code]) || safe(() => new Intl.DisplayNames([lang], { type: 'region' }).of(code), code) : '');
const boxSize = (b, lang) => (b ? `${number(b[0], lang)} × ${number(b[1], lang)} × ${measure(b[2], b[3], lang)}` : '');

// "Ask in your language": NoBorder Talk opens in my language with the
// partner's language already chosen (#to=). English has no path segment.
export function talkHref(ctx, me = ctx.lang, partner = ctx.s.language) {
  return `${ctx.s.wholesale.talkUrl}/${me === 'en' ? '' : `${me}/`}#to=${partner}`;
}

export function rfqHref(ctx, q = {}) {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) if (v != null && v !== '' && v !== false) sp.set(k, String(v));
  const qs = sp.toString();
  return ctx.href('/quote/') + (qs ? `?${qs}` : '');
}

// ---------------------------------------------------------------- product page box
export function box(ctx, p) {
  const { s, t } = ctx;
  const w = p.wholesale;
  const cur = s.currency;
  const fm = (n) => formatMoney(toMinor(n, cur), cur, ctx.locale);
  // In the cart a volume price is rounded like any price; for quotes only it
  // can have more decimals (0.035 a piece), as on the quotation.
  const tierPrice = (n) => (w.cart ? fm(n) : unitPrice(n, cur, ctx.locale));
  const u = (n) => ctx.units(w.unit, n);
  const facts = [];
  if (w.moq > 1) facts.push([t('ws.moq'), u(w.moq)]);
  if (w.sample != null) facts.push([t('ws.sample'), html`<span class="nw">${fm(w.sample)}</span> · <a href="${rfqHref(ctx, { p: p.id, sample: 1 })}">${t('ws.sampleLink')}</a>`]);
  if (w.leadTime) facts.push([t('ws.leadTime'), duration(w.leadTime[0], w.leadTime[1], ctx.lang)]);
  if (w.capacity) facts.push([t('ws.capacity'), t(`ws.capacity.${w.capacity[1]}`, { qty: u(w.capacity[0]) })]);
  if (w.custom.length) facts.push([t('ws.custom'), w.custom.map((c) => t(`ws.custom.${c}`)).join(', ')]);
  const note = L(ctx, w.note);
  return html`<section class="ws" aria-labelledby="h-ws">
    <h2 class="ws-t" id="h-ws">${icon('package')}<span>${t('ws.title')}</span></h2>
    ${w.tiers.length ? html`<table class="ws-tiers"><tbody>${w.tiers.map((x) => html`<tr><th scope="row">${t('ws.from', { qty: u(x.min) })}</th><td>${t('ws.each', { price: tierPrice(x.price) })}</td></tr>`)}</tbody></table>
    <p class="hint">${t(w.cart ? 'ws.inCart' : 'ws.quoteOnly')}</p>` : ''}
    ${facts.length ? html`<dl class="ws-facts">${facts.map(([k, v]) => html`<div><dt>${k}</dt><dd>${v}</dd></div>`)}</dl>` : ''}
    ${note ? html`<div class="prose ws-note">${md(note)}</div>` : ''}
    <div class="ws-btns">
      <a class="btn btn-primary" href="${rfqHref(ctx, { p: p.id, q: w.moq > 1 ? w.moq : null })}">${icon('send')}<span>${t('ws.requestQuote')}</span></a>
      ${s.wholesale.talk ? html`<a class="btn btn-soft" href="${talkHref(ctx)}" rel="noopener" target="_blank">${icon('language')}<span>${t('ws.askTalk')}</span></a>` : ''}
    </div>
  </section>`;
}

// ---------------------------------------------------------------- quote request
export function rfq(ctx) {
  const { s, t } = ctx;
  const body = html`<div class="wrap sec narrow rfq" data-rfq-app>
  <h1 class="page-t">${t('rfq.title')}</h1>
  <noscript><p class="note">${t('common.noscript')}</p></noscript>
  <div data-state="form">
    <p class="muted">${t('rfq.intro')}</p>
    <p class="muted" data-loading>${t('common.loading')}</p>
    <form class="rfq-form" data-rfq novalidate hidden>
      <fieldset class="box">
        <legend class="box-t"><span class="step">1</span>${t('rfq.products')}</legend>
        <div class="rfq-rows" data-rows></div>
        <button type="button" class="btn btn-soft" data-add-row>${icon('plus')}<span>${t('rfq.addRow')}</span></button>
        <p class="hint" data-row-limit hidden>${t('rfq.limit', { n: number(MAX_RFQ_ROWS, ctx.locale) })}</p>
      </fieldset>
      <fieldset class="box">
        <legend class="box-t"><span class="step">2</span>${t('rfq.details')}</legend>
        <fieldset class="rfq-custom" data-custom-box hidden><legend>${t('rfq.custom')}</legend><div class="checks" data-custom></div></fieldset>
        <label class="fld"><span>${t('rfq.notes')}</span><textarea name="notes" rows="4" maxlength="1000"></textarea><small class="hint">${t('rfq.notesHint')}</small></label>
        <label class="check"><input type="checkbox" name="sample"><span>${t('rfq.sample')}</span></label>
        <div class="fld-row">
          <label class="fld"><span>${t('rfq.date')}</span><input type="date" name="date"></label>
          <label class="fld"><span>${t('rfq.country')}</span><select name="country" autocomplete="country" required></select></label>
        </div>
        <label class="fld"><span>${t('rfq.terms')}</span><select name="terms"><option value="">${t('rfq.termsAny')}</option>${INCOTERMS.map((c) => html`<option value="${c}">${c} — ${t(`ws.terms.${c}`)}</option>`)}</select><small class="hint" data-terms-hint>${t('rfq.termsHelp')}</small></label>
      </fieldset>
      <fieldset class="box">
        <legend class="box-t"><span class="step">3</span>${t('rfq.contact')}</legend>
        <div class="fld-row">
          <label class="fld"><span>${t('rfq.name')}</span><input name="name" autocomplete="name" maxlength="100" required></label>
          <label class="fld"><span>${t('rfq.company')}</span><input name="company" autocomplete="organization" maxlength="100"></label>
        </div>
        <div class="fld-row">
          <label class="fld"><span>${t('rfq.email')}</span><input name="email" type="email" autocomplete="email" maxlength="120"></label>
          <label class="fld"><span>${t('rfq.phone')}</span><input name="phone" type="tel" autocomplete="tel" maxlength="60"></label>
        </div>
        <p class="hint">${t('rfq.contactHint')}</p>
      </fieldset>
      <input class="hp" type="text" name="website" tabindex="-1" autocomplete="off" aria-hidden="true">
      <p class="form-err" data-error role="alert" hidden></p>
      <button class="btn btn-primary btn-lg btn-block" type="submit" data-submit>${t('rfq.send')}</button>
      <p class="fine">${t('rfq.privacy')}</p>
    </form>
  </div>
  <div data-state="sent" hidden>
    <div class="ok-head">
      <span class="ok-ico">${icon('circleCheck')}</span>
      <h2>${t('rfq.sentTitle')}</h2>
      <p>${t('rfq.ref')}${colon(ctx.lang)}<strong class="ref" data-ref></strong></p>
    </div>
    <p>${t('rfq.next')}</p>
    ${s.contacts.some((c) => c.type !== 'phone') ? html`<div class="box"><p>${t('rfq.more')}</p>${contactLinks(ctx, { purpose: 'rfq' })}</div>` : ''}
    <p class="center"><a class="btn btn-primary" href="${ctx.href('/')}">${t('order.back')}</a></p>
  </div>
  <div data-state="manual" hidden>
    <h2>${t('rfq.manualTitle')}</h2>
    <p>${t(s.contacts.some((c) => c.type !== 'phone') ? 'rfq.manualText' : 'rfq.manualCopy')}</p>
    ${contactLinks(ctx, { purpose: 'rfq' })}
    <pre class="rfq-text" data-text></pre>
    <p><button type="button" class="btn btn-soft" data-copy>${icon('copy')}<span>${t('rfq.copy')}</span></button></p>
  </div>
</div>
<template data-tpl-row>
  <div class="rfq-row">
    <div class="rfq-row-h"><strong data-r-n></strong><button type="button" class="link-btn" data-r-remove>${icon('trash', 'i sm')}<span>${t('rfq.removeRow')}</span></button></div>
    <label class="fld"><span>${t('rfq.product')}</span><select data-r-product required></select></label>
    <div class="rfq-opts" data-r-opts></div>
    <label class="fld rfq-qty"><span>${t('rfq.quantity')}</span><input type="number" inputmode="numeric" min="1" max="${MAX_RFQ_QTY}" step="1" data-r-qty required></label>
    <p class="hint" data-r-hint hidden></p>
  </div>
</template>`;
  return page(ctx, {
    kind: 'rfq',
    path: '/quote/',
    title: `${t('rfq.title')} — ${s.name}`,
    description: t('rfq.intro'),
    body,
    script: 'wholesale.js',
    data: { country: s.country, contacts: s.contacts, maxRows: MAX_RFQ_ROWS, maxQty: MAX_RFQ_QTY },
  });
}

// ---------------------------------------------------------------- quotation page
const ON_TIME = ['sent', 'accepted', 'deposit', 'production', 'ready', 'shipped'];

// The data the browser needs to show payment buttons (and the Worker gets the
// same numbers from data/quotes/<id>.json).
export function quoteNumbers(q) {
  return {
    id: q.id, ref: q.ref, lang: q.lang, currency: q.currency, status: q.status, paid: q.paid, validUntil: q.validUntil, deposit: q.deposit, depositAmount: q.depositAmount, discount: q.discount,
    items: q.items.map((x) => ({ qty: x.qty, price: x.price })),
    samples: q.samples.map((x) => ({ qty: x.qty, price: x.price })),
    shipping: { price: q.shipping.price },
  };
}

// o: { today, other: { native, href } | null, docs: { proforma, invoice, packing }, seller: {…} | null }
export function quote(ctx, q, o) {
  const { s, t } = ctx;
  const cur = q.currency;
  const lang = ctx.lang;
  const m = (minor) => formatMoney(minor, cur, ctx.locale);
  const tot = quoteTotals(q, cur);
  const split = isSplit(q);
  const due = quoteDue(q, o.today);
  const anyPaid = !!(q.paid.deposit || q.paid.balance || q.paid.full);
  const expired = !anyPaid && q.validUntil && o.today > q.validUntil && ON_TIME.includes(q.status);
  const prod = (id) => ctx.products.find((p) => p.id === id);
  const unitOf = (it) => it.unit || (prod(it.product) && prod(it.product).wholesale && prod(it.product).wholesale.unit) || 'piece';

  const line = (it) => {
    const p = prod(it.product);
    const pic = p && p.images[0] ? ctx.img(p.images[0], { alt: '', cls: 'qt-pic', sizes: '64px', small: true }) : html`<span class="qt-pic qt-none">${icon('package')}</span>`;
    const opt = L(ctx, it.options);
    return html`<li class="qt-line">${pic}<div class="qt-main"><strong>${L(ctx, it.name)}</strong>${opt ? html`<span class="muted">${opt}</span>` : ''}<span class="muted">${t('quote.qtyPrice', { qty: ctx.units(unitOf(it), it.qty), price: unitPrice(it.price, cur, ctx.locale) })}</span></div><strong class="qt-amt">${m(lineMinor(it.price, it.qty, cur))}</strong></li>`;
  };

  const shipBits = [q.shipping.method ? t(`ws.ship.${q.shipping.method}`) : '', q.shipping.incoterm].filter(Boolean).join(', ');
  // A recorded full payment is one row, also when a deposit was planned.
  const parts = q.paid.full || !split ? ['full'] : ['deposit', 'balance'];
  const partName = (part) => t(`quote.part.${part}`, { pct: number(q.deposit, lang) });
  const partAmt = (part) => (part === 'deposit' ? tot.deposit : part === 'balance' ? tot.balance : tot.total);
  // Paid in full (or a deposit that covers everything): nothing is due any more,
  // and nothing is due on a delivered or canceled quote either.
  const settled = !!(q.paid.full || q.paid.balance || (split && q.paid.deposit && tot.balance === 0));
  const closed = settled || ['delivered', 'canceled'].includes(q.status);
  const state = (part) => {
    if (q.paid[part]) return html`<span class="qt-ok">${icon('check', 'i sm')}${t('quote.paidOn', { date: dateText(q.paid[part], lang) })}</span>`;
    if (closed || !(partAmt(part) > 0)) return '';
    if (due.includes(part)) return t('quote.dueNow');
    if (part === 'balance') return t('quote.dueLater');
    return '';
  };
  const bank = s.payments.bank.enabled ? L(ctx, s.payments.bank.details) : '';
  const tracking = q.timeline.filter((e) => e.tracking).map((e) => e.tracking);

  const facts = [];
  if (q.leadTime) facts.push([t('quote.leadTime'), t(split ? 'quote.leadDeposit' : 'quote.leadOrder', { time: duration(q.leadTime[0], q.leadTime[1], lang) })]);
  if (q.shipping.method) facts.push([t('quote.method'), t(`ws.ship.${q.shipping.method}`)]);
  if (q.shipping.incoterm) facts.push([t('quote.incoterm'), html`<strong>${q.shipping.incoterm}</strong> — ${t(`ws.terms.${q.shipping.incoterm}`)}`]);
  if (q.shipping.boxes || q.shipping.boxSize) facts.push([t('quote.packages'), [q.shipping.boxes ? ctx.units('carton', q.shipping.boxes) : '', boxSize(q.shipping.boxSize, lang)].filter(Boolean).join(' · ')]);
  if (q.shipping.weight) facts.push([t('quote.weight'), measure(q.shipping.weight[0], q.shipping.weight[1], lang)]);
  if (q.origin) facts.push([t('quote.origin'), region(q.origin, lang)]);
  if (tracking.length) facts.push([t('quote.tracking'), tracking.join(', ')]);

  const buyerName = q.buyer.company || q.buyer.name;
  // "Quotation Q-261120-H4MC": the reference never breaks across lines.
  const [titleBefore, titleAfter = ''] = t('quote.title', { ref: '\u0000' }).split('\u0000');
  const timeline = [...q.timeline].sort((a, b) => (b.date || '').localeCompare(a.date || ''));

  const body = html`<div class="wrap sec narrow qt" data-quote-app>
  ${o.other ? html`<p class="qt-langs"><span aria-current="true">${ctx.pack.native}</span> · <a href="${o.other.href}" lang="${o.other.lang}" hreflang="${o.other.lang}">${o.other.native}</a></p>` : ''}
  <header class="qt-head">
    <p class="qt-shop">${s.name}</p>
    <h1 class="page-t">${titleBefore}<span class="nw">${q.ref}</span>${titleAfter}</h1>
    <p class="qt-meta">${q.created ? html`<span>${t('quote.date')}${colon(lang)}${dateText(q.created, lang)}</span>` : ''}${q.validUntil ? html`<span>${t('quote.validUntil')}${colon(lang)}${dateText(q.validUntil, lang)}</span>` : ''}</p>
    <p><span class="qt-st qt-st-${q.status}">${t(`quote.status.${q.status}`)}</span></p>
    <p class="note note-warn" data-expired${expired ? '' : raw(' hidden')}>${t('quote.expired', { date: dateText(q.validUntil, lang) })}</p>
  </header>

  <div class="qt-parties box">
    <div><h2 class="qt-h">${t('quote.from')}</h2><p><strong>${s.name}</strong>${L(ctx, s.address) ? html`<br>${L(ctx, s.address)}` : ''}</p></div>
    <div><h2 class="qt-h">${t('quote.to')}</h2><p><strong>${buyerName}</strong>${q.buyer.company && q.buyer.name ? html`<br>${q.buyer.name}` : ''}${q.buyer.country ? html`<br>${region(q.buyer.country, lang)}` : ''}</p></div>
  </div>

  <section class="box" aria-labelledby="h-qt-items">
    <h2 class="box-t" id="h-qt-items">${t('quote.items')}</h2>
    ${q.items.length ? html`<ul class="qt-lines">${q.items.map(line)}</ul>` : ''}
    ${q.samples.length ? html`<h3 class="qt-sub">${t('quote.samples')}</h3><ul class="qt-lines">${q.samples.map(line)}</ul>` : ''}
    <dl class="sum">
      ${q.samples.length && q.items.length ? html`<div><dt>${t('quote.items')}</dt><dd>${m(tot.items)}</dd></div><div><dt>${t('quote.samples')}</dt><dd>${m(tot.samples)}</dd></div>` : ''}
      <div><dt>${t('cart.subtotal')}</dt><dd>${m(tot.subtotal)}</dd></div>
      ${tot.discount ? html`<div><dt>${t('quote.discount')}</dt><dd>−${m(tot.discount)}</dd></div>` : ''}
      ${tot.shipping || q.shipping.method ? html`<div><dt>${t('cart.shipping')}${shipBits ? html` <small>(${shipBits})</small>` : ''}</dt><dd>${tot.shipping ? m(tot.shipping) : t('cart.free')}</dd></div>` : ''}
      <div class="sum-total"><dt>${t('cart.total')}</dt><dd>${m(tot.total)}</dd></div>
    </dl>
  </section>

  ${q.status === 'draft' || q.status === 'canceled' ? '' : html`<section class="box qt-pay" aria-labelledby="h-qt-pay" data-pay>
    <h2 class="box-t" id="h-qt-pay">${icon('card')}${t('quote.payment')}</h2>
    <ul class="qt-plan">${parts.map((part) => html`<li data-part="${part}"><span class="qt-plan-n">${partName(part)}</span><strong class="nw">${m(partAmt(part))}</strong><span class="qt-plan-s" data-part-state>${state(part)}</span></li>`)}</ul>
    ${settled ? html`<p class="note note-ok">${t('quote.allPaid')}</p>` : ''}
    <p class="note note-ok" data-paid-note role="status" hidden></p>
    <p class="note note-warn" data-pay-note hidden></p>
    <div class="qt-paynow" data-pay-now hidden>
      <fieldset class="qt-parts" data-parts hidden>
        <legend>${t('quote.payWhat')}</legend>
        ${['deposit', 'full'].map((part, i) => html`<label class="method"><input type="radio" name="part" value="${part}"${i === 0 ? raw(' checked') : ''}><span class="m-txt"><strong>${partName(part)}</strong><small>${m(partAmt(part))}</small></span></label>`)}
      </fieldset>
      <div class="qt-methods">
        <button type="button" class="btn btn-primary btn-lg btn-block" data-pay-m="stripe" hidden>${icon('card')}<span data-label></span></button>
        <button type="button" class="btn btn-lg btn-block" data-pay-m="paypal" hidden>${icon('paypal')}<span data-label></span></button>
        ${bank ? html`<button type="button" class="btn btn-lg btn-block" data-pay-m="bank">${icon('bank')}<span>${t('quote.payBank')}</span></button>` : ''}
      </div>
      <p class="note note-test" data-test hidden>${t('checkout.testMode')}</p>
      <p class="form-err" data-pay-err role="alert" hidden></p>
      ${bank ? html`<div class="qt-bank" data-bank hidden>
        <h3>${t('quote.bankTitle')}</h3>
        <p>${t('order.bankAmount')}${colon(lang)}<strong data-bank-amount></strong></p>
        <div class="prose bank">${md(bank)}</div>
        ${s.payments.bank.qr ? html`<p class="qr">${ctx.img(s.payments.bank.qr, { alt: t('order.qrAlt'), cls: 'qr-pic', sizes: '240px' })}</p>` : ''}
        <p class="hint">${t('quote.bankRef', { ref: q.ref })}</p>
        <p><button type="button" class="btn btn-primary" data-bank-sent>${icon('check')}<span>${t('quote.bankSent')}</span></button></p>
        <p class="note note-ok" data-bank-thanks hidden>${t('quote.bankThanks')}</p>
        ${s.contacts.some((c) => c.type !== 'phone') ? html`<div data-bank-proof hidden><p class="hint" data-bank-proof-text>${t('quote.bankProof')}</p>${contactLinks(ctx, { purpose: 'proof' })}</div>` : ''}
      </div>` : ''}
      <p class="fine fine-ico" data-secure hidden>${icon('shield', 'i sm')}<span>${t('checkout.secure')}</span></p>
      ${s.payments.chat.enabled && s.contacts.some((c) => c.type !== 'phone') ? html`<div class="qt-chatpay"><p class="hint">${t('quote.payChat')}</p>${contactLinks(ctx, { compact: true, purpose: 'pay' })}</div>` : ''}
    </div>
  </section>`}

  ${facts.length ? html`<section class="box" aria-labelledby="h-qt-del">
    <h2 class="box-t" id="h-qt-del">${icon('truck')}${t('quote.delivery')}</h2>
    <dl class="qt-facts">${facts.map(([k, v]) => html`<div><dt>${k}</dt><dd>${v}</dd></div>`)}</dl>
  </section>` : ''}

  ${timeline.length ? html`<section class="box" aria-labelledby="h-qt-prog">
    <h2 class="box-t" id="h-qt-prog">${icon('clock')}${t('quote.progress')}</h2>
    <ol class="qt-time">${timeline.map((e) => html`<li>
      <p class="qt-time-h"><strong>${t(`quote.status.${e.step}`)}</strong>${e.date ? html`<span class="muted">${dateText(e.date, lang)}</span>` : ''}</p>
      ${L(ctx, e.note) ? html`<div class="prose">${md(L(ctx, e.note))}</div>` : ''}
      ${e.photos.length ? html`<div class="qt-photos">${e.photos.map((ph, i) => html`<a href="${'/' + ph.split('/').map(encodeURIComponent).join('/')}" target="_blank" rel="noopener">${ctx.img(ph, { alt: t('quote.photo', { n: number(i + 1, lang) }), cls: 'qt-photo', sizes: '(min-width: 700px) 220px, 45vw', small: true })}</a>`)}</div>` : ''}
      ${e.tracking ? html`<p class="hint">${t('quote.tracking')}${colon(lang)}<strong>${e.tracking}</strong></p>` : ''}
    </li>`)}</ol>
  </section>` : ''}

  ${L(ctx, q.terms) ? html`<section class="box" aria-labelledby="h-qt-terms"><h2 class="box-t" id="h-qt-terms">${t('quote.terms')}</h2><div class="prose">${md(L(ctx, q.terms))}</div></section>` : ''}

  <section class="box" aria-labelledby="h-qt-docs">
    <h2 class="box-t" id="h-qt-docs">${icon('file')}${t('quote.documents')}</h2>
    <ul class="qt-docs">
      <li><a href="${o.docs.proforma}">${icon('file', 'i sm')}<span>${t('doc.proforma')}</span></a></li>
      <li><a href="${o.docs.invoice}">${icon('file', 'i sm')}<span>${t('doc.invoice')}</span></a></li>
      <li><a href="${o.docs.packing}">${icon('file', 'i sm')}<span>${t('doc.packing')}</span></a></li>
    </ul>
  </section>

  <section class="ask" aria-labelledby="h-qt-ask">
    <p><strong id="h-qt-ask">${t('quote.questions')}</strong><br><span class="muted">${t('quote.questionsText')}</span></p>
    ${contactLinks(ctx, { purpose: 'quote' })}
    ${s.wholesale.talk ? html`<p class="qt-talk"><a class="btn btn-soft" href="${talkHref(ctx, lang, o.partner)}" rel="noopener" target="_blank">${icon('language')}<span>${t('ws.askTalk')}</span></a></p>` : ''}
  </section>
</div>`;

  return page(ctx, {
    kind: 'quote',
    path: `/q/${q.id}/`,
    url: ctx.abs(o.self),
    title: `${t('quote.title', { ref: q.ref })} — ${s.name}`,
    noindex: true,
    langMenu: false,
    body,
    script: 'wholesale.js',
    data: {
      quote: quoteNumbers(q),
      self: o.self,
      bank: !!bank,
      contacts: s.contacts,
      seller: o.seller,
    },
  });
}

// ---------------------------------------------------------------- printable documents
// Proforma invoice, commercial invoice and packing list. Labels are in the
// seller's and the buyer's language. The buyer's street address is never
// stored: the seller types it into the consignee box before printing.
const DOC_TITLE = { proforma: 'doc.proforma', invoice: 'doc.invoice', packing: 'doc.packing' };

export function docNumber(ref, kind) {
  if (kind === 'proforma') return ref;
  const p = kind === 'invoice' ? 'INV-' : 'PL-';
  return /^Q-/.test(ref) ? ref.replace(/^Q-/, p) : p + ref;
}

// o: { tB (buyer translator), bPack, back, units(lang, unit, n) }
export function doc(ctx, q, kind, o) {
  const { s } = ctx;
  const tS = ctx.t;
  const tB = o.tB;
  const sl = ctx.lang;
  const bl = q.lang;
  const same = sl === bl;
  const cur = q.currency;
  const m = (minor, lang = sl) => formatMoney(minor, cur, lang);
  const tot = quoteTotals(q, cur);
  const split = isSplit(q);
  const bAttrs = attrs({ lang: bl, dir: o.bPack.dir });
  // A text in the seller's language with the buyer's below it; shown once
  // when both are the same (one language, or a pack not translated yet).
  const two = (a, b) => (same || !b || String(a) === String(b) ? html`${a}` : html`${a}<span class="lb2"${bAttrs}>${b}</span>`);
  const lb = (key, vars, bvars = vars) => two(tS(key, vars), tB(key, bvars));
  const both = (v) => two(pick(v, sl, s.language), pick(v, bl, s.language));
  const place = (code) => { const a = region(code, sl); const b = region(code, bl); return same || a === b ? a : html`${a} <span${bAttrs}>(${b})</span>`; };
  const prod = (id) => ctx.products.find((p) => p.id === id);
  const unitOf = (it) => it.unit || (prod(it.product) && prod(it.product).wholesale && prod(it.product).wholesale.unit) || 'piece';
  const qtyText = (it) => two(o.units(sl, unitOf(it), it.qty), o.units(bl, unitOf(it), it.qty));
  const shipped = q.timeline.filter((e) => e.date && ['shipped', 'ready'].includes(e.step)).map((e) => e.date).sort().pop();
  const docDate = kind === 'proforma' ? q.created : shipped || q.timeline.map((e) => e.date).filter(Boolean).sort().pop() || q.created;
  const tracking = q.timeline.filter((e) => e.tracking).map((e) => e.tracking);
  const contacts = s.contacts.filter((c) => ['email', 'phone', 'whatsapp'].includes(c.type));
  const rows = [...q.items.map((it) => ({ it, sample: false })), ...q.samples.map((it) => ({ it, sample: true }))];
  const prices = kind !== 'packing';
  const bankText = s.payments.bank.enabled ? pick(s.payments.bank.details, sl, s.language) : '';
  const hsOf = (it, sample) => it.hs || (sample && it.product ? (q.items.find((x) => x.product === it.product) || {}).hs : '') || '';
  const pct = (lang) => number(q.deposit, lang);
  const row = (label, value) => html`<div><dt>${label}</dt><dd>${value}</dd></div>`;
  // The named place of the delivery term: the seller's side for EXW and FOB
  // (the country of origin, else the shop address), the buyer's country for
  // CIF, DAP and DDP.
  const incoPlace = ['EXW', 'FOB'].includes(q.shipping.incoterm)
    ? (q.origin ? region(q.origin, sl) : pick(s.address, sl, s.language))
    : region(q.buyer.country, sl);
  const facts = [
    q.shipping.incoterm ? row(lb('quote.incoterm'), `${q.shipping.incoterm} (Incoterms 2020)${incoPlace ? `, ${incoPlace}` : ''}`) : '',
    q.shipping.method ? row(lb('quote.method'), lb(`ws.ship.${q.shipping.method}`)) : '',
    kind === 'proforma' && q.leadTime ? row(lb('quote.leadTime'), two(duration(q.leadTime[0], q.leadTime[1], sl), duration(q.leadTime[0], q.leadTime[1], bl))) : '',
    kind !== 'proforma' && tracking.length ? row(lb('quote.tracking'), tracking.join(', ')) : '',
    q.origin ? row(lb('doc.originCountry'), place(q.origin)) : '',
    kind !== 'proforma' && q.shipping.boxes ? row(lb('doc.packages'), two(o.units(sl, 'carton', q.shipping.boxes), o.units(bl, 'carton', q.shipping.boxes))) : '',
    kind !== 'proforma' && q.shipping.boxSize ? row(lb('quote.boxSize'), boxSize(q.shipping.boxSize, sl)) : '',
    kind !== 'proforma' && q.shipping.weight ? row(lb('doc.grossWeight'), measure(q.shipping.weight[0], q.shipping.weight[1], sl)) : '',
  ];

  const sheet = html`<article class="sheet">
  <header class="sheet-head">
    <div class="seller">
      ${s.logo ? ctx.img(s.logo, { alt: '', cls: 'doc-logo', sizes: '64px', eager: true }) : ''}
      <div>
        <strong class="seller-n">${s.name}</strong>
        ${pick(s.address, sl, s.language) ? html`<div>${pick(s.address, sl, s.language)}</div>` : ''}
        ${contacts.length ? html`<div>${contacts.map((c) => c.value).join(' · ')}</div>` : ''}
        ${s.url ? html`<div>${s.url.replace(/^https?:\/\//, '')}</div>` : ''}
        ${s.wholesale.taxId ? html`<div>${tS('doc.taxId')}: ${s.wholesale.taxId}</div>` : ''}
      </div>
    </div>
    <div class="doc-title">
      <h1>${lb(DOC_TITLE[kind])}</h1>
      <table class="meta"><tbody>
        <tr><th scope="row">${lb('doc.number')}</th><td>${docNumber(q.ref, kind)}</td></tr>
        <tr><th scope="row">${lb('doc.date')}</th><td>${docDate || ''}</td></tr>
        ${kind === 'proforma' && q.validUntil ? html`<tr><th scope="row">${lb('quote.validUntil')}</th><td>${q.validUntil}</td></tr>` : ''}
        ${kind !== 'proforma' ? html`<tr><th scope="row">${lb('doc.quote')}</th><td>${q.ref}</td></tr>` : ''}
        ${prices ? html`<tr><th scope="row">${lb('doc.currency')}</th><td>${cur}</td></tr>` : ''}
      </tbody></table>
    </div>
  </header>

  <section class="parties">
    <div class="party"><h2>${lb('doc.buyer')}</h2><p><strong>${q.buyer.company || q.buyer.name}</strong>${q.buyer.company && q.buyer.name ? html`<br>${q.buyer.name}` : ''}${q.buyer.country ? html`<br>${place(q.buyer.country)}` : ''}</p></div>
    <div class="party"><h2>${lb('doc.consignee')}</h2><div class="cons" contenteditable="true" spellcheck="false" role="textbox" aria-multiline="true" aria-label="${tS('doc.consignee')}"><div><br></div><div><br></div><div><br></div></div><p class="cons-hint">${tS('doc.consigneeHint')}</p></div>
  </section>

  <table class="items">
    <thead><tr>
      <th scope="col" class="n">${lb('doc.no')}</th>
      <th scope="col">${lb('doc.description')}</th>
      <th scope="col">${lb('doc.hs')}</th>
      <th scope="col">${lb('doc.origin')}</th>
      <th scope="col" class="r">${lb('doc.qty')}</th>
      ${prices ? html`<th scope="col" class="r">${lb('doc.unitPrice')}</th><th scope="col" class="r">${lb('doc.amount')}</th>` : ''}
    </tr></thead>
    <tbody>${rows.map(({ it, sample }, i) => html`<tr>
      <td class="n">${i + 1}</td>
      <td>${both(it.name)}${pick(it.options, sl, s.language) ? html`<div class="opt">${both(it.options)}</div>` : ''}${sample ? html`<div class="opt">${lb('quote.sample')}</div>` : ''}</td>
      <td class="nw">${hsOf(it, sample)}</td>
      <td>${q.origin || ''}</td>
      <td class="r">${qtyText(it)}</td>
      ${prices ? html`<td class="r">${unitPrice(it.price, cur, sl)}</td><td class="r">${m(lineMinor(it.price, it.qty, cur))}</td>` : ''}
    </tr>`)}</tbody>
  </table>

  ${prices ? html`<table class="totals"><tbody>
    <tr><th scope="row">${lb('cart.subtotal')}</th><td>${m(tot.subtotal)}</td></tr>
    ${tot.discount ? html`<tr><th scope="row">${lb('quote.discount')}</th><td>−${m(tot.discount)}</td></tr>` : ''}
    ${tot.shipping || q.shipping.method ? html`<tr><th scope="row">${lb('cart.shipping')}</th><td>${m(tot.shipping)}</td></tr>` : ''}
    <tr class="grand"><th scope="row">${lb('cart.total')}</th><td>${m(tot.total)}</td></tr>
  </tbody></table>` : ''}

  <div class="blocks">
    ${kind === 'proforma' ? html`<section class="block">
      <h2>${lb('doc.paymentTerms')}</h2>
      ${split ? html`<p>${lb('doc.deposit', { pct: pct(sl), amount: m(tot.deposit) }, { pct: pct(bl), amount: m(tot.deposit, bl) })}</p>
        <p>${lb('doc.balance', { amount: m(tot.balance) }, { amount: m(tot.balance, bl) })}</p>`
      : html`<p>${lb('doc.full', { amount: m(tot.total) }, { amount: m(tot.total, bl) })}</p>`}
      <dl>${row(lb('doc.reference'), html`<strong>${q.ref}</strong>`)}</dl>
      ${bankText ? html`<h3>${lb('doc.bank')}</h3><div class="pre">${bankText}</div>` : ''}
    </section>` : ''}
    <section class="block">
      <h2>${lb(kind === 'proforma' ? 'doc.deliveryTerms' : 'doc.shipment')}</h2>
      <dl>${facts}</dl>
    </section>
  </div>

  ${kind === 'invoice' ? html`<p class="decl">${lb('doc.declaration')}</p>` : ''}

  <div class="sign"><span class="sign-line"></span><span>${lb('doc.signature')}</span><span class="seller-n">${s.name}</span></div>
</article>`;

  return html`<!doctype html>
<html ${attrs({ lang: sl, dir: ctx.pack.dir })}>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="referrer" content="no-referrer">
<title>${tS(DOC_TITLE[kind])} ${docNumber(q.ref, kind)} — ${s.name}</title>
<link rel="icon" href="${ctx.favicon}">
<link rel="stylesheet" href="${ctx.asset('doc.css')}">
</head>
<body class="doc-body">
<div class="doc-bar">
  <a class="doc-btn" href="${o.back}">${icon('arrowLeft', 'i flip')}<span>${tS('doc.back')}</span></a>
  <button type="button" class="doc-btn doc-print" data-print>${icon('printer')}<span>${tS('doc.print')}</span></button>
  <p class="doc-tip">${tS('doc.consigneeHint')}</p>
</div>
${sheet}
<script src="${ctx.asset('doc.js')}" defer></script>
</body>
</html>`;
}

// Cart + checkout page and the order result page. The markup is rendered here
// in every language; checkout.js fills in the items, totals and states.

import { html, raw, md, esc } from '../lib/html.js';
import { pick } from '../lib/i18n.js';
import { page, icon } from './layout.js';
import { contactLinks } from './parts.js';

const L = (ctx, v) => pick(v, ctx.lang, ctx.s.language);

const METHOD_ICON = { stripe: 'card', paypal: 'paypal', bank: 'bank', cod: 'cash', chat: 'chat' };

export function cart(ctx) {
  const { s, t } = ctx;
  const methods = ['stripe', 'paypal', 'bank', 'cod', 'chat'].filter((m) => s.payments[m].enabled && (m !== 'chat' || s.contacts.some((c) => c.type !== 'phone')));
  const pickup = s.shipping.enabled && s.shipping.pickup.enabled;
  const body = html`<div class="wrap sec cartpage" data-cart-app>
  <h1 class="page-t">${t('cart.title')}</h1>
  <p class="note note-warn" data-canceled hidden>${t('checkout.canceled')}</p>
  <noscript><p class="note">${t('common.noscript')}</p></noscript>
  <div class="cart-empty" data-empty hidden>
    <p>${t('cart.empty')}</p>
    <a class="btn btn-primary" href="${ctx.href('/')}">${t('cart.continue')}</a>
  </div>
  <p class="muted" data-loading>${t('common.loading')}</p>
  <div class="cart-grid" data-full hidden>
    <section class="cart-items" aria-labelledby="h-items">
      <h2 class="vh" id="h-items">${t('cart.items')}</h2>
      <ul class="lines" data-lines></ul>
      <p class="note" data-removed hidden>${t('cart.unavailable')}</p>
      <a class="link-more" href="${ctx.href('/')}">${icon('arrowLeft', 'i sm flip')}${t('cart.continue')}</a>
    </section>
    <form class="checkout" data-checkout novalidate>
      <fieldset class="box" data-delivery hidden>
        <legend class="box-t"><span class="step">1</span>${t('checkout.delivery')}</legend>
        ${pickup ? html`<div class="seg" role="radiogroup">
          <label><input type="radio" name="dmode" value="ship" checked><span>${icon('truck')}${t('checkout.ship')}</span></label>
          <label><input type="radio" name="dmode" value="pickup"><span>${icon('store')}${t('checkout.pickup')}</span></label>
        </div>` : ''}
        <div data-ship-fields>
          <label class="fld"><span>${t('checkout.country')}</span><select name="country" autocomplete="country" required></select></label>
          <p class="hint" data-zone-note></p>
        </div>
        ${pickup ? html`<p class="hint" data-pickup-note hidden>${icon('pin', 'i sm')}${L(ctx, s.shipping.pickup.note) || L(ctx, s.address)}</p>` : ''}
      </fieldset>
      <fieldset class="box">
        <legend class="box-t"><span class="step" data-step-n>2</span>${t('checkout.contact')}</legend>
        <div class="fld-row">
          <label class="fld"><span>${t('checkout.name')}</span><input name="name" autocomplete="name" maxlength="100" required></label>
          <label class="fld"><span>${t('checkout.phone')}</span><input name="phone" type="tel" autocomplete="tel" maxlength="40" required></label>
        </div>
        <label class="fld"><span>${t('checkout.email')}</span><input name="email" type="email" autocomplete="email" maxlength="120"></label>
        <div data-address hidden>
          <label class="fld"><span>${t('checkout.line1')}</span><input name="line1" autocomplete="address-line1" maxlength="200"></label>
          <label class="fld"><span>${t('checkout.line2')}</span><input name="line2" autocomplete="address-line2" maxlength="200"></label>
          <div class="fld-row fld-row3">
            <label class="fld"><span>${t('checkout.city')}</span><input name="city" autocomplete="address-level2" maxlength="100"></label>
            <label class="fld"><span>${t('checkout.region')}</span><input name="region" autocomplete="address-level1" maxlength="100"></label>
            <label class="fld"><span>${t('checkout.postal')}</span><input name="postal" autocomplete="postal-code" maxlength="20"></label>
          </div>
        </div>
        <label class="fld"><span>${t('checkout.note')}</span><textarea name="note" rows="2" maxlength="500"></textarea></label>
      </fieldset>
      <fieldset class="box">
        <legend class="box-t"><span class="step" data-step-n>3</span>${t('checkout.payment')}</legend>
        <div class="methods">
          ${methods.map((m) => html`<label class="method" data-method="${m}"${m === 'stripe' || m === 'paypal' ? raw(' hidden') : ''}>
            <input type="radio" name="method" value="${m}">
            <span class="m-ico">${icon(METHOD_ICON[m])}</span>
            <span class="m-txt"><strong>${t(`checkout.pay.${m}`)}</strong><small>${t(`checkout.pay.${m}Hint`)}</small></span>
          </label>`)}
        </div>
        <p class="note" data-no-methods hidden>${t('checkout.noMethods')}</p>
        <p class="note note-test" data-test hidden>${t('checkout.testMode')}</p>
      </fieldset>
      <input class="hp" type="text" name="website" tabindex="-1" autocomplete="off" aria-hidden="true">
      <div class="box summary">
        <dl class="sum">
          <div><dt>${t('cart.subtotal')}</dt><dd data-subtotal></dd></div>
          <div data-ship-row hidden><dt>${t('cart.shipping')}</dt><dd data-shipping></dd></div>
          <div class="sum-total"><dt>${t('cart.total')}</dt><dd data-total></dd></div>
        </dl>
        <p class="form-err" data-error role="alert" hidden></p>
        <button class="btn btn-primary btn-lg btn-block" type="submit" data-submit>${t('checkout.place')}</button>
        <p class="fine">${raw(esc(t('checkout.agree', { policies: '\u0000' })).replace('\u0000', `<a href="${esc(ctx.href('/policies/'))}">${esc(t('policies.title'))}</a>`))}</p>
        <p class="fine fine-ico" data-secure hidden>${icon('shield', 'i sm')}<span>${t('checkout.secure')}</span></p>
      </div>
    </form>
  </div>
</div>
<template data-tpl-line>
  <li class="line">
    <a class="line-img" data-l-link tabindex="-1" aria-hidden="true"><img alt="" data-l-img width="80" height="80" loading="lazy"></a>
    <div class="line-main">
      <a class="line-t" data-l-link data-l-name></a>
      <p class="line-opt muted" data-l-opt></p>
      <p class="line-tier" data-l-tier hidden></p>
      <div class="line-row">
        <div class="qty qty-sm">
          <button type="button" class="qty-b" data-l-dec aria-label="${t('cart.decrease')}">${icon('minus')}</button>
          <input type="number" data-l-qty min="1" max="99" inputmode="numeric" aria-label="${t('product.quantity')}">
          <button type="button" class="qty-b" data-l-inc aria-label="${t('cart.increase')}">${icon('plus')}</button>
        </div>
        <button type="button" class="link-btn" data-l-remove>${icon('trash', 'i sm')}<span>${t('cart.remove')}</span></button>
      </div>
    </div>
    <div class="line-price" data-l-total></div>
  </li>
</template>`;
  return page(ctx, {
    kind: 'cart',
    path: '/cart/',
    title: `${t('cart.title')} — ${s.name}`,
    noindex: true,
    body,
    script: 'checkout.js',
    data: { pay: methods, pickup, country: s.country, contacts: s.contacts },
  });
}

export function order(ctx) {
  const { s, t } = ctx;
  const bank = L(ctx, s.payments.bank.details);
  const cod = L(ctx, s.payments.cod.note);
  const body = html`<div class="wrap sec narrow order" data-order-app>
  <div data-state="checking"><p class="muted center">${icon('refresh', 'i spin')} ${t('order.checking')}</p></div>
  <div data-state="done" hidden>
    <div class="ok-head">
      <span class="ok-ico">${icon('circleCheck')}</span>
      <h1 class="page-t">${t('order.thanks')}</h1>
      <p>${t('order.ref')}: <strong class="ref" data-ref></strong></p>
    </div>
    <p class="note note-ok" data-paid hidden>${t('order.paid')}</p>
    <p class="note" data-pending hidden>${t('order.pending')}</p>
    <section class="box" data-bank-box hidden>
      <h2 class="box-t">${icon('bank')}${t('order.bankTitle')}</h2>
      <p>${t('order.bankAmount')}: <strong data-amount></strong></p>
      ${bank ? html`<div class="prose bank">${md(bank)}</div>` : ''}
      ${s.payments.bank.qr ? html`<p class="qr">${ctx.img(s.payments.bank.qr, { alt: t('order.qrAlt'), cls: 'qr-pic', sizes: '240px' })}</p>` : ''}
      <p class="hint">${t('order.bankRef')}</p>
      ${s.contacts.length ? html`<p class="hint">${t('order.bankProof')}</p>${contactLinks(ctx, { purpose: 'proof' })}` : ''}
    </section>
    <section class="box" data-cod-box hidden>
      <h2 class="box-t">${icon('cash')}${t('order.codTitle')}</h2>
      <p>${t('order.bankAmount')}: <strong data-amount></strong></p>
      ${cod ? html`<div class="prose">${md(cod)}</div>` : ''}
    </section>
    <section class="box" data-chat-box hidden>
      <h2 class="box-t">${icon('chat')}${t('order.chatTitle')}</h2>
      <p>${t('order.chatText')}</p>
      ${contactLinks(ctx, { purpose: 'order' })}
      <p><button type="button" class="btn btn-soft" data-copy-order>${icon('copy')}<span>${t('order.copy')}</span></button></p>
    </section>
    <section class="box" data-summary-box hidden>
      <h2 class="box-t">${t('order.summary')}</h2>
      <ul class="sum-lines" data-sum-lines></ul>
      <dl class="sum">
        <div><dt>${t('cart.subtotal')}</dt><dd data-subtotal></dd></div>
        <div data-ship-row hidden><dt>${t('cart.shipping')}</dt><dd data-shipping></dd></div>
        <div class="sum-total"><dt>${t('cart.total')}</dt><dd data-total></dd></div>
      </dl>
    </section>
    <p class="hint">${t('order.nextText')}</p>
    ${s.reviews.google.write ? html`<div class="box review-ask"><p>${t('order.review')}</p><a class="btn btn-soft" href="${s.reviews.google.write}" rel="noopener" target="_blank">${icon('google')}<span>${t('order.reviewBtn')}</span></a></div>` : ''}
    <p class="center"><a class="btn btn-primary" href="${ctx.href('/')}">${t('order.back')}</a></p>
  </div>
  <div data-state="failed" hidden>
    <h1 class="page-t">${t('order.failedTitle')}</h1>
    <p>${t('order.failed')}</p>
    ${contactLinks(ctx)}
    <p><a class="btn" href="${ctx.href('/cart/')}">${t('nav.cart')}</a></p>
  </div>
  <div data-state="missing" hidden>
    <h1 class="page-t">${t('order.missingTitle')}</h1>
    <p>${t('order.notFound')}</p>
    <p><a class="btn btn-primary" href="${ctx.href('/')}">${t('order.back')}</a></p>
  </div>
</div>`;
  return page(ctx, { kind: 'order', path: '/order/', title: `${t('order.thanks')} — ${s.name}`, noindex: true, body, script: 'checkout.js', data: { contacts: s.contacts } });
}

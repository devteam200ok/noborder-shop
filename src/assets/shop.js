// NoBorder Shop: browser code for every page (cart badge, language menu and
// tip, product gallery, add to cart, chat buttons). No dependencies.

const D = JSON.parse(document.getElementById('nb-data').textContent);
const T = (k, vars) => {
  let s = (D.t && D.t[k]) || k;
  if (vars) s = s.replace(/\{(\w+)\}/g, (m, x) => (x in vars ? vars[x] : m));
  return s;
};
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } },
  del(k) { try { localStorage.removeItem(k); } catch { /* ignore */ } },
};

const cart = {
  key: 'nb-cart',
  items() { const v = store.get(this.key, []); return Array.isArray(v) ? v : []; },
  save(items) { store.set(this.key, items); badge(); },
  add(id, opt, qty, max = 99) {
    const items = this.items();
    const same = items.find((x) => x.id === id && JSON.stringify(x.opt || []) === JSON.stringify(opt));
    if (same) same.qty = Math.min(max, same.qty + qty);
    else items.push({ id, opt, qty: Math.min(max, qty) });
    this.save(items);
  },
  count() { return this.items().reduce((n, x) => n + (Number(x.qty) || 0), 0); },
  clear() { this.save([]); },
};

function badge() {
  const n = cart.count();
  for (const el of $$('[data-cart-count]')) { el.textContent = n > 99 ? '99+' : String(n); el.hidden = n === 0; }
}

let toastTimer;
function toast(text, link) {
  const el = $('[data-toast]');
  if (!el) return;
  el.textContent = '';
  const span = document.createElement('span');
  span.textContent = text;
  el.append(span);
  if (link) {
    const a = document.createElement('a');
    a.href = link.href;
    a.textContent = link.text;
    el.append(a);
  }
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 4500);
}

async function copy(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch {
    const ta = document.createElement('textarea');
    ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.append(ta); ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { /* ignore */ }
    ta.remove();
    return ok;
  }
}

// ---------------------------------------------------------------- language menu + tip
document.addEventListener('click', (e) => {
  for (const d of $$('details.lang-menu[open]')) if (!d.contains(e.target)) d.open = false;
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') for (const d of $$('details.lang-menu[open]')) { d.open = false; d.querySelector('summary').focus(); }
});

(function langTip() {
  if (!D.tips || store.get('nb-lang-tip', 0) || D.page === 'cart' || D.page === 'order') return;
  const prefs = (navigator.languages || [navigator.language || '']).map((x) => String(x));
  if (!prefs.length) return;
  const codes = Object.keys(D.tips);
  const base = (x) => x.toLowerCase().split('-')[0];
  const mine = base(D.lang);
  for (const p of prefs) {
    const pl = p.toLowerCase();
    if (base(pl) === mine && !(mine === 'zh')) return; // already reading a language they know
    let hit = codes.find((c) => c.toLowerCase() === pl);
    if (!hit && base(pl) === 'zh') hit = codes.find((c) => c.toLowerCase() === (/tw|hk|mo|hant/.test(pl) ? 'zh-hant' : 'zh-hans'));
    if (!hit) hit = codes.find((c) => base(c) === base(pl));
    if (hit === D.lang) return;
    if (hit) {
      const tip = D.tips[hit];
      const box = document.createElement('div');
      box.className = 'lang-tip';
      box.lang = hit;
      box.dir = tip.dir;
      const p2 = document.createElement('p');
      p2.textContent = tip.text;
      const go = document.createElement('a');
      go.className = 'btn btn-primary';
      go.href = tip.href + location.search + location.hash;
      go.textContent = tip.btn;
      const x = document.createElement('button');
      x.type = 'button';
      x.className = 'btn btn-x';
      x.textContent = tip.close;
      x.addEventListener('click', () => { store.set('nb-lang-tip', 1); box.remove(); });
      go.addEventListener('click', () => store.set('nb-lang-tip', 1));
      box.append(p2, go, x);
      document.body.append(box);
      return;
    }
  }
})();

// Remember the chosen language so the tip does not come back.
for (const a of $$('.lang-list a')) a.addEventListener('click', () => store.set('nb-lang-tip', 1));

// ---------------------------------------------------------------- chat buttons
// Each button knows how to open its app (data-fill). The text comes from the
// page: a question about the product, or the order details (checkout.js).
function chatText(el) {
  if (typeof window.NB.chatText === 'function') return window.NB.chatText(el);
  if (D.product) return T('msg.ask', { product: D.product.name }) + '\n' + location.href.split('#')[0];
  return '';
}

document.addEventListener('click', async (e) => {
  const el = e.target.closest('[data-chat]');
  if (!el) return;
  const fill = el.dataset.fill;
  const text = chatText(el);
  if (fill === 'id') {
    e.preventDefault();
    await copy(el.dataset.id || '');
    toast(`WeChat ID: ${el.dataset.id || ''}`);
    return;
  }
  if (!text || !fill) return; // plain link (phone call, or nothing to add)
  const base = el.getAttribute('href') || '';
  let url = base;
  if (fill === 'wa') url = `${base}?text=${encodeURIComponent(text)}`;
  else if (fill === 'mail') url = `${base}?subject=${encodeURIComponent(text.split('\n')[0].slice(0, 80))}&body=${encodeURIComponent(text)}`;
  else if (fill === 'sms') url = `${base}?&body=${encodeURIComponent(text)}`;
  else if (fill === 'line' && el.dataset.id) url = `https://line.me/R/oaMessage/${encodeURIComponent(el.dataset.id)}/?${encodeURIComponent(text)}`;
  else if (fill === 'copy') {
    e.preventDefault();
    await copy(text);
    toast(T('order.copied'));
    setTimeout(() => window.open(base, '_blank', 'noopener'), 600);
    return;
  }
  e.preventDefault();
  if (/^https?:/.test(url)) window.open(url, '_blank', 'noopener');
  else location.href = url;
});
document.addEventListener('keydown', (e) => {
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('[data-chat][role="button"]')) { e.preventDefault(); e.target.click(); }
});

// ---------------------------------------------------------------- product page
(function productPage() {
  const form = $('form[data-add]');
  if (!form || !D.product) return;
  const P = D.product;
  const MAX = P.max || 99;
  const qty = $('input[name="qty"]', form);
  const err = $('[data-form-err]', form);
  const tierNote = $('[data-tier-note]', form);

  for (const b of $$('[data-step]', form)) {
    b.addEventListener('click', () => {
      const n = Math.max(1, Math.min(MAX, (parseInt(qty.value, 10) || 1) + Number(b.dataset.step)));
      qty.value = String(n);
      updateTier();
    });
  }

  const priceEl = $('[data-price] .price-now');
  // After a choice is made the exact price replaces "From …".

  const fmt = (minor) => {
    const exp = ['BIF', 'CLP', 'DJF', 'GNF', 'JPY', 'KMF', 'KRW', 'MGA', 'PYG', 'RWF', 'UGX', 'VND', 'VUV', 'XAF', 'XOF', 'XPF'].includes(D.currency) ? 0 : ['BHD', 'JOD', 'KWD', 'OMR', 'TND'].includes(D.currency) ? 3 : 2;
    const major = minor / 10 ** exp;
    const digits = ['HUF', 'ISK', 'TWD'].includes(D.currency) && Number.isInteger(major) ? 0 : exp;
    try { return new Intl.NumberFormat(D.locale, { style: 'currency', currency: D.currency, minimumFractionDigits: digits, maximumFractionDigits: digits }).format(major); } catch { return `${major} ${D.currency}`; }
  };
  function selected() {
    return P.options.map((_, i) => {
      const r = $(`input[name="o${i}"]:checked`, form);
      return r ? Number(r.value) : -1;
    });
  }
  const optionsAdd = (sel) => sel.reduce((s, v, i) => s + (v >= 0 ? P.options[i][v] || 0 : 0), 0);
  function updatePrice() {
    const sel = selected();
    updateTier();
    if (!priceEl || sel.some((x) => x < 0)) return;
    priceEl.textContent = fmt(P.price + optionsAdd(sel));
  }
  // Volume price for this quantity plus what is already in the cart (the cart
  // counts all options of a product together).
  function updateTier() {
    if (!tierNote || !P.tiers || !P.tiers.length) return;
    const inCart = cart.items().filter((x) => x.id === P.id).reduce((n, x) => n + (Number(x.qty) || 0), 0);
    const n = Math.max(1, Math.min(MAX, parseInt(qty.value, 10) || 1)) + inCart;
    const tier = P.tiers.filter((x) => x.min <= n).pop();
    const text = tier ? tier.note.replace('{price}', fmt(tier.price + optionsAdd(selected()))) : '';
    if (tierNote.textContent !== text) tierNote.textContent = text;
    tierNote.hidden = !tier;
  }
  form.addEventListener('change', () => { err.hidden = true; updatePrice(); });
  qty.addEventListener('input', updateTier);
  updatePrice();

  let buy = false;
  const buyBtn = $('[data-buy]', form);
  if (buyBtn) buyBtn.addEventListener('click', () => { buy = true; });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const sel = selected();
    if (sel.some((x) => x < 0)) {
      err.textContent = T('product.chooseOptions');
      err.hidden = false;
      buy = false;
      const first = $(`input[name="o${sel.findIndex((x) => x < 0)}"]`, form);
      if (first) first.focus();
      return;
    }
    const n = Math.max(1, Math.min(MAX, parseInt(qty.value, 10) || 1));
    cart.add(P.id, sel, n, MAX);
    if (buy) { location.href = `${D.prefix}/cart/`; return; }
    toast(T('product.added'), { href: `${D.prefix}/cart/`, text: T('product.viewCart') });
    updateTier();
  });

  // Gallery: thumbnails follow the swipe position.
  const main = $('[data-gallery]');
  const thumbs = $$('[data-thumb]');
  if (main && thumbs.length) {
    for (const th of thumbs) {
      th.addEventListener('click', (e) => {
        e.preventDefault();
        const i = Number(th.dataset.thumb);
        main.scrollTo({ left: (document.dir === 'rtl' ? -1 : 1) * i * main.clientWidth, behavior: 'smooth' });
      });
    }
    let raf;
    main.addEventListener('scroll', () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const i = Math.round(Math.abs(main.scrollLeft) / main.clientWidth);
        thumbs.forEach((t, k) => t.classList.toggle('on', k === i));
      });
    }, { passive: true });
  }
})();

window.NB = { D, T, $, $$, store, cart, toast, copy, badge, chatText: null };
badge();

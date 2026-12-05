// NoBorder Shop admin. Runs entirely in the shop owner's browser.
//
// How saving works: the shop is a folder of files in the owner's GitHub
// repository. The admin reads those files with the owner's GitHub token,
// lets them edit everything, and saves the changes as one commit. Cloudflare
// sees the commit, rebuilds the shop and publishes it in about a minute.
// The token is kept only in this browser and is sent only to GitHub (and to
// this shop's own /api for owner-only features like translation).
//
// The build puts src/shared/icons.js and src/shared/order.js in front of
// this file (svg(), formatMoney(), paypalSupports(), ...).

const META = JSON.parse(document.getElementById('nb-admin').textContent);
const app = document.getElementById('app');
const GH = 'https://api.github.com';

// ---------------------------------------------------------------- DOM helpers
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else if (k === 'checked' || k === 'selected' || k === 'disabled' || k === 'hidden' || k === 'multiple') el[k] = !!v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}
function icon(name, cls = 'i') {
  const tpl = document.createElement('template');
  tpl.innerHTML = svg(name, cls); // our own icon set, not user input
  return tpl.content.firstChild || document.createTextNode('');
}
const $ = (s, r = document) => r.querySelector(s);

let toastTimer;
function toast(msg, err = false) {
  let el = $('.toast');
  if (!el) { el = h('div', { class: 'toast', role: 'status', 'aria-live': 'polite' }); document.body.append(el); }
  el.className = err ? 'toast err' : 'toast';
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, err ? 7000 : 3500);
}

// ---------------------------------------------------------------- language of the admin itself
let STR = {};
let EN = {};
function t(key, vars) {
  let s = STR[key] || EN[key] || key;
  if (vars) s = s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
  return s;
}
const langInfo = (code) => META.langs.find((l) => l.code === code) || { code, native: code, name: code, dir: 'ltr' };
async function loadAdminLang(code) {
  const get = async (c) => { try { const r = await fetch(`/locales/${c}.json`); return r.ok ? r.json() : {}; } catch { return {}; } };
  if (!EN._loaded) { EN = await get('en'); EN._loaded = true; }
  STR = code === 'en' ? EN : await get(code);
  const info = langInfo(code);
  document.documentElement.lang = code;
  document.documentElement.dir = info.dir;
  S.uiLang = code;
  keep.set('nb-admin-lang', code, true);
}
function guessLang() {
  const saved = keep.get('nb-admin-lang');
  if (saved && langInfo(saved).name !== saved) return saved;
  for (const p of navigator.languages || [navigator.language || 'en']) {
    const pl = p.toLowerCase();
    const exact = META.langs.find((l) => l.code.toLowerCase() === pl);
    if (exact) return exact.code;
    if (pl.startsWith('zh')) return /tw|hk|mo|hant/.test(pl) ? 'zh-Hant' : 'zh-Hans';
    const base = META.langs.find((l) => l.code.toLowerCase().split('-')[0] === pl.split('-')[0]);
    if (base) return base.code;
  }
  return 'en';
}

// ---------------------------------------------------------------- storage
const keep = {
  get(k) { try { return localStorage.getItem(k) ?? sessionStorage.getItem(k); } catch { return null; } },
  set(k, v, persist) {
    try {
      (persist ? localStorage : sessionStorage).setItem(k, v);
      (persist ? sessionStorage : localStorage).removeItem(k);
    } catch { /* private mode */ }
  },
  del(k) { try { localStorage.removeItem(k); sessionStorage.removeItem(k); } catch { /* ignore */ } },
};

// ---------------------------------------------------------------- state
const S = {
  uiLang: 'en',
  token: '',
  repo: '',
  branch: 'main',
  user: null,
  demo: false,
  ready: false,
  tree: new Set(),
  shas: {},
  settings: null,
  products: [],
  quotes: [],
  editingQuote: null,
  rfqNotes: {},
  uploads: {},
  previews: {},
  removed: new Set(),
  dirty: new Set(),
  view: 'home',
  editing: null,
  editLang: '',
  config: null,
  pending: '',
  publishing: false,
  latest: null,
};
const isDirty = () => S.dirty.size > 0 || S.products.some((p) => p.deleted && !p.isNew) || S.quotes.some((q) => q.deleted && !q.isNew);
function touch(path) { S.dirty.add(path); renderTop(); }
window.addEventListener('beforeunload', (e) => { if (isDirty() && !S.demo) { e.preventDefault(); e.returnValue = ''; } });

// ---------------------------------------------------------------- GitHub
async function gh(path, { method = 'GET', body, raw = false } = {}) {
  const res = await fetch(GH + path, {
    method,
    headers: {
      authorization: `Bearer ${S.token}`,
      accept: raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    let msg = '';
    try { msg = (await res.json()).message || ''; } catch { /* ignore */ }
    const e = new Error(msg || `GitHub ${res.status}`);
    e.status = res.status;
    throw e;
  }
  if (raw) return res.blob();
  return res.status === 204 ? null : res.json();
}

function b64ToText(b64) {
  const bin = atob(b64.replace(/\n/g, ''));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}
function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1]);
    r.onerror = reject;
    r.readAsDataURL(blob);
  });
}

async function loadFromGitHub() {
  const info = await gh(`/repos/${S.repo}`);
  if (!(info.permissions && info.permissions.push)) { const e = new Error('readonly'); e.code = 'readonly'; throw e; }
  S.branch = info.default_branch || 'main';
  try { S.user = await gh('/user'); } catch { S.user = null; }
  const tree = await gh(`/repos/${S.repo}/git/trees/${encodeURIComponent(S.branch)}?recursive=1`);
  S.tree = new Set(tree.tree.filter((x) => x.type === 'blob').map((x) => x.path));
  S.shas = Object.fromEntries(tree.tree.map((x) => [x.path, x.sha]));
  if (!S.tree.has('shop/settings.json')) { const e = new Error('noshop'); e.code = 'noshop'; throw e; }
  const files = tree.tree.filter((x) => x.type === 'blob' && (x.path === 'shop/settings.json' || /^shop\/(products|quotes)\/[^/]+\.json$/.test(x.path)));
  const texts = {};
  let i = 0;
  async function worker() {
    while (i < files.length) {
      const f = files[i++];
      const blob = await gh(`/repos/${S.repo}/git/blobs/${f.sha}`);
      texts[f.path] = b64ToText(blob.content);
    }
  }
  await Promise.all([worker(), worker(), worker(), worker()]);
  useFiles(texts);
}

async function loadDemo() {
  const res = await fetch('/admin/demo.json', { cache: 'no-store' });
  if (!res.ok) throw new Error('demo');
  const texts = await res.json();
  S.tree = new Set(Object.keys(texts));
  useFiles(texts);
}

function useFiles(texts) {
  const parse = (path) => {
    try { return JSON.parse(texts[path]); } catch { toast(t('admin.badJson', { file: path }), true); return null; }
  };
  S.settings = parse('shop/settings.json') || {};
  S.products = Object.keys(texts)
    .filter((p) => p.startsWith('shop/products/'))
    .map((path) => ({ id: path.slice(14, -5), path, data: parse(path) || {}, isNew: false, deleted: false }))
    .filter((p) => p.data)
    .sort((a, b) => (a.data.order ?? 1000) - (b.data.order ?? 1000));
  S.quotes = Object.keys(texts)
    .filter((p) => /^shop\/quotes\/[a-z0-9]{12}\.json$/.test(p))
    .map((path) => ({ id: path.slice(12, -5), path, data: parse(path), isNew: false, deleted: false }))
    .filter((q) => q.data && typeof q.data === 'object')
    .sort((a, b) => String(b.data.created || '').localeCompare(String(a.data.created || '')));
  S.dirty.clear();
  S.uploads = {};
  S.removed.clear();
  S.editLang = S.settings.language || 'en';
}

async function commitFiles(changes, message) {
  const ref = await gh(`/repos/${S.repo}/git/ref/heads/${encodeURIComponent(S.branch)}`);
  const baseSha = ref.object.sha;
  const base = await gh(`/repos/${S.repo}/git/commits/${baseSha}`);
  const tree = [];
  for (const c of changes) {
    if (c.delete) tree.push({ path: c.path, mode: '100644', type: 'blob', sha: null });
    else if (c.blob) {
      const blob = await gh(`/repos/${S.repo}/git/blobs`, { method: 'POST', body: { content: await blobToBase64(c.blob), encoding: 'base64' } });
      tree.push({ path: c.path, mode: '100644', type: 'blob', sha: blob.sha });
    } else tree.push({ path: c.path, mode: '100644', type: 'blob', content: c.content });
  }
  const newTree = await gh(`/repos/${S.repo}/git/trees`, { method: 'POST', body: { base_tree: base.tree.sha, tree } });
  const commit = await gh(`/repos/${S.repo}/git/commits`, { method: 'POST', body: { message, tree: newTree.sha, parents: [baseSha] } });
  await gh(`/repos/${S.repo}/git/refs/heads/${encodeURIComponent(S.branch)}`, { method: 'PATCH', body: { sha: commit.sha } });
  return commit.sha;
}

// ---------------------------------------------------------------- shop API (owner-only calls use the GitHub token)
async function api(path, body) {
  const res = await fetch(path, {
    method: body ? 'POST' : 'GET',
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(S.token ? { authorization: `Bearer ${S.token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) { const e = new Error(j.error || String(res.status)); e.code = j.error; throw e; }
  return j;
}
async function loadConfig(check = false) {
  try { S.config = await api(`/api/config${check ? '?check=1' : ''}`); } catch (e) { if (check) toast(t('admin.checkFailed'), true); }
  return S.config;
}

// ---------------------------------------------------------------- content helpers
const defLang = () => S.settings.language || 'en';
const enabledLangs = () => [defLang(), ...(Array.isArray(S.settings.languages) ? S.settings.languages : []).filter((l) => l !== defLang())];
function getL(v, lang, fallback = false) {
  if (v == null) return '';
  if (typeof v === 'string') return lang === defLang() || fallback ? v : '';
  if (typeof v !== 'object') return '';
  return v[lang] || (fallback ? v[defLang()] || Object.values(v).find(Boolean) || '' : '');
}
function setL(obj, key, lang, value) {
  const cur = obj[key];
  const o = typeof cur === 'string' ? { [defLang()]: cur } : cur && typeof cur === 'object' ? { ...cur } : {};
  if (value) o[lang] = value; else delete o[lang];
  obj[key] = o;
}
const fmtJson = (o) => JSON.stringify(o, null, 2) + '\n';
const slugify = (s) => String(s).normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
const rand = () => Math.random().toString(36).slice(2, 6);
const imgSrc = (p) => S.previews[p] || `/${p}`;

// Images are resized in the browser before upload: a big one and a small one for grids.
async function resizeImage(file, max, type = 'image/webp') {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * scale);
  c.height = Math.round(bmp.height * scale);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  let blob = await new Promise((r) => c.toBlob(r, type, 0.82));
  if (!blob || blob.type !== type) blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.85));
  return blob;
}
async function addImage(file, base, { small = true, keepPng = false } = {}) {
  const type = keepPng ? 'image/png' : 'image/webp';
  const big = await resizeImage(file, keepPng ? 900 : 1600, type);
  const ext = big.type === 'image/png' ? 'png' : big.type === 'image/webp' ? 'webp' : 'jpg';
  const name = `images/${base}-${rand()}.${ext}`;
  S.uploads[`shop/${name}`] = big;
  S.previews[name] = URL.createObjectURL(big);
  if (small) {
    const sm = await resizeImage(file, 600, big.type);
    S.uploads[`shop/${name.replace(/\.(\w+)$/, '.sm.$1')}`] = sm;
  }
  return name;
}

// Missing images are shown from GitHub if the shop has not been rebuilt yet.
function imgEl(path, alt = '') {
  const img = h('img', { src: imgSrc(path), alt, loading: 'lazy' });
  img.addEventListener('error', async () => {
    if (img.dataset.tried || S.demo || !S.token) return;
    img.dataset.tried = '1';
    try { img.src = URL.createObjectURL(await gh(`/repos/${S.repo}/contents/shop/${path.split('/').map(encodeURIComponent).join('/')}?ref=${encodeURIComponent(S.branch)}`, { raw: true })); } catch { /* keep broken */ }
  }, { once: false });
  return img;
}

// ---------------------------------------------------------------- generic fields
function field(label, input, help) {
  return h('label', { class: 'fld' }, h('span', {}, label), input, help ? h('small', {}, help) : null);
}
function textIn(value, onInput, attrs = {}) {
  const el = h(attrs.multiline ? 'textarea' : 'input', { type: attrs.multiline ? null : attrs.type || 'text', rows: attrs.rows || null, placeholder: attrs.placeholder || null, maxlength: attrs.max || null, inputmode: attrs.inputmode || null, step: attrs.step || null, min: attrs.min ?? null, dir: attrs.dir || null });
  el.value = value ?? '';
  el.addEventListener('input', () => onInput(el.value, el));
  return el;
}
function check(label, value, onChange, help) {
  const box = h('input', { type: 'checkbox', checked: !!value });
  box.addEventListener('change', () => onChange(box.checked));
  return h('label', { class: 'check' }, box, h('span', {}, h('span', {}, label), help ? h('div', { class: 'help' }, help) : null));
}
// A text in the language picked in the language bar. Empty fields show the
// default language as a hint.
function langText(label, obj, key, path, opt = {}) {
  const lang = S.editLang;
  const info = langInfo(lang);
  const el = textIn(getL(obj[key], lang), (v) => { setL(obj, key, lang, v); touch(path); }, { ...opt, dir: info.dir, placeholder: lang !== defLang() ? getL(obj[key], defLang()) : opt.placeholder });
  el.lang = lang;
  return field(label, el, opt.help);
}
function langBar(onTranslate) {
  const sel = h('select', { 'aria-label': t('admin.editingLanguage') }, enabledLangs().map((c) => h('option', { value: c, selected: c === S.editLang }, `${langInfo(c).native}${c === defLang() ? ` (${t('admin.default')})` : ''}`)));
  sel.addEventListener('change', () => { S.editLang = sel.value; renderMain(); });
  return h('div', { class: 'langbar' },
    icon('language'), h('strong', {}, t('admin.editingLanguage')), sel,
    enabledLangs().length > 1 && onTranslate ? h('button', { type: 'button', class: 'btn btn-sm', onclick: onTranslate }, icon('refresh', 'i sm'), t('admin.translateMissing')) : null,
    enabledLangs().length > 1 ? h('span', { class: 'help' }, t('admin.langHint')) : null);
}

// ---------------------------------------------------------------- translation (Workers AI through the shop API)
async function translateTexts(texts, from, to) {
  const r = await api('/api/translate', { texts, from, to });
  return Array.isArray(r.texts) && r.texts.length === texts.length ? r.texts : null;
}
// Fills every empty text in the other shop languages from the default language.
async function translateObjects(items, path, btn) {
  if (!S.config || !S.config.translate) { toast(t('admin.noTranslate'), true); return; }
  if (S.demo) { toast(t('admin.demoNoTranslate'), true); return; }
  const def = defLang();
  const langs = enabledLangs().filter((l) => l !== def);
  if (btn) { btn.disabled = true; btn.textContent = t('admin.translating'); }
  let done = 0;
  try {
    for (const lang of langs) {
      const todo = [];
      for (const [obj, key] of items) {
        const src = getL(obj[key], def);
        if (src && !getL(obj[key], lang)) todo.push({ obj, key, src });
      }
      if (!todo.length) continue;
      const out = await translateTexts(todo.map((x) => x.src), def, lang);
      if (!out) continue;
      todo.forEach((x, k) => { if (out[k]) setL(x.obj, x.key, lang, out[k]); });
      done++;
      touch(path);
    }
    toast(done ? t('admin.translated', { n: done }) : t('admin.nothingToTranslate'));
  } catch (e) {
    toast(e.code === 'auth' || e.code === 'no_repo' ? t('admin.translateAuth') : t('admin.translateFailed'), true);
  }
  renderMain();
}

// ---------------------------------------------------------------- login
function renderLogin(error = '') {
  const repoIn = textIn(S.repo || META.build.repo || '', () => {}, { placeholder: 'owner/my-shop' });
  const tokenIn = textIn('', () => {}, { type: 'password', placeholder: 'github_pat_…' });
  tokenIn.autocomplete = 'off';
  const remember = h('input', { type: 'checkbox', checked: true });
  const owner = (repoIn.value.split('/')[0] || '').trim();
  const tokenUrl = () => {
    const o = (repoIn.value.split('/')[0] || '').trim();
    const q = new URLSearchParams({ name: 'NoBorder Shop admin', description: `Lets ${location.host} save changes to ${repoIn.value.trim() || 'your shop repository'}`, expires_in: '366', contents: 'write' });
    if (o) q.set('target_name', o);
    return `https://github.com/settings/personal-access-tokens/new?${q}`;
  };
  const link = h('a', { href: tokenUrl(), target: '_blank', rel: 'noopener' }, t('admin.createToken'), ' ', icon('external', 'i sm'));
  repoIn.addEventListener('input', () => { link.href = tokenUrl(); });
  const btn = h('button', { type: 'submit', class: 'btn btn-primary' }, t('admin.signIn'));
  const form = h('form', { class: 'card stack' },
    h('h1', {}, t('admin.title')),
    h('p', { class: 'muted' }, t('admin.loginIntro')),
    error ? h('p', { class: 'note err', role: 'alert' }, error) : null,
    field(t('admin.repo'), repoIn, t('admin.repoHelp')),
    field(t('admin.token'), tokenIn),
    h('label', { class: 'check' }, remember, h('span', {}, t('admin.remember'))),
    btn,
    h('details', { class: 'howto', open: !keep.get('nb-admin-seen') },
      h('summary', {}, t('admin.howToken')),
      h('ol', {},
        h('li', {}, link),
        h('li', {}, t('admin.tokenStep2')),
        h('li', {}, t('admin.tokenStep3')),
        h('li', {}, t('admin.tokenStep4')))),
    h('p', { class: 'help' }, t('admin.tokenSafe')));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const repo = repoIn.value.trim().replace(/^https:\/\/github\.com\//, '').replace(/\.git$/, '').replace(/\/+$/, '');
    const token = tokenIn.value.trim();
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || !token) { renderLogin(t('admin.loginMissing')); return; }
    btn.disabled = true;
    btn.textContent = t('admin.signingIn');
    S.repo = repo;
    S.token = token;
    try {
      await loadFromGitHub();
      keep.set('nb-admin-token', token, remember.checked);
      keep.set('nb-admin-repo', repo, true);
      keep.set('nb-admin-seen', '1', true);
      S.ready = true;
      S.demo = false;
      startMain();
    } catch (err) {
      S.token = '';
      renderLogin(loginError(err));
    }
  });
  const langSel = h('select', { 'aria-label': 'Language' }, META.langs.map((l) => h('option', { value: l.code, selected: l.code === S.uiLang }, l.native)));
  langSel.addEventListener('change', async () => { await loadAdminLang(langSel.value); renderLogin(); });
  app.className = '';
  app.removeAttribute('aria-busy');
  app.replaceChildren(h('main', { class: 'login' },
    h('div', { class: 'lang-top' }, langSel),
    form,
    META.shop.demo ? h('div', { class: 'card stack' },
      h('h2', {}, t('admin.tryTitle')),
      h('p', { class: 'muted' }, t('admin.tryText')),
      h('button', { type: 'button', class: 'btn', onclick: async () => {
        try { S.demo = true; await loadDemo(); S.ready = true; startMain(); } catch { toast(t('admin.demoFailed'), true); }
      } }, icon('eye'), t('admin.tryButton'))) : null,
    h('p', { class: 'help', style: null }, h('a', { href: '/' }, '← ', META.shop.name), ' · ', h('a', { href: META.docs, target: '_blank', rel: 'noopener' }, t('admin.help')))));
  void owner;
}
function loginError(err) {
  if (err.code === 'readonly') return t('admin.errReadonly');
  if (err.code === 'noshop') return t('admin.errNoShop');
  if (err.status === 401) return t('admin.errToken');
  if (err.status === 404) return t('admin.errNotFound');
  if (err.status === 403) return t('admin.errForbidden');
  return `${t('admin.errOther')} (${err.message})`;
}

// ---------------------------------------------------------------- main layout
const VIEWS = [
  ['home', 'circleCheck', 'admin.nav.home'],
  ['products', 'package', 'admin.nav.products'],
  ['quotes', 'file', 'admin.nav.quotes'],
  ['shop', 'store', 'admin.nav.shop'],
  ['payments', 'card', 'admin.nav.payments'],
  ['shipping', 'truck', 'admin.nav.shipping'],
  ['reviews', 'star', 'admin.nav.reviews'],
  ['pages', 'pencil', 'admin.nav.pages'],
  ['languages', 'language', 'admin.nav.languages'],
  ['translate', 'chat', 'admin.nav.translate'],
];
let topEl;
let mainEl;
let sideEl;
let hashBound = false;
function startMain() {
  app.className = '';
  app.removeAttribute('aria-busy');
  topEl = h('header', { class: 'top' });
  mainEl = h('main', { class: 'main', id: 'main' });
  const side = h('nav', { class: 'side', 'aria-label': t('admin.title') });
  sideEl = side;
  app.replaceChildren(topEl, h('div', { class: 'layout' }, side, mainEl));
  const hash = location.hash.slice(1);
  if (VIEWS.some((v) => v[0] === hash)) S.view = hash;
  // A link from a quote request notification: /admin/#rfq=…
  if (hash.startsWith('rfq=')) openRfq(hash.slice(4));
  renderSide(side);
  renderTop();
  renderMain();
  loadConfig();
  checkLatest();
  // startMain() runs again after a language change: listen only once.
  if (!hashBound) { hashBound = true; window.addEventListener('hashchange', onHash); }
}
function onHash() {
  if (!S.ready || !mainEl) return;
  const v = location.hash.slice(1);
  if (v.startsWith('rfq=')) { openRfq(v.slice(4)); renderSide(sideEl); renderMain(); return; }
  if (VIEWS.some((x) => x[0] === v)) { S.view = v; S.editing = null; S.editingQuote = null; renderSide(sideEl); renderMain(); }
}
// Quotes appear in the menu when wholesale is on or a quote exists.
const showQuotes = () => !!(S.settings.wholesale && S.settings.wholesale.enabled) || S.quotes.some((q) => !q.deleted) || S.view === 'quotes';
function renderSide(side) {
  side.replaceChildren(...VIEWS.filter(([id]) => id !== 'quotes' || showQuotes()).map(([id, ic, key]) => h('a', { href: `#${id}`, 'aria-current': S.view === id ? 'page' : null }, icon(ic), t(key))));
}
function renderTop() {
  if (!topEl) return;
  const n = S.dirty.size + S.products.filter((p) => p.deleted && !p.isNew).length + S.quotes.filter((q) => q.deleted && !q.isNew).length;
  const langSel = h('select', { 'aria-label': 'Language', class: 'btn btn-sm' }, META.langs.map((l) => h('option', { value: l.code, selected: l.code === S.uiLang }, l.native)));
  langSel.addEventListener('change', async () => { await loadAdminLang(langSel.value); startMain(); });
  // replaceChildren() would print a null as the text "null", so leave those out.
  topEl.replaceChildren(...[
    h('a', { class: 'shop grow', href: '/', target: '_blank', rel: 'noopener', title: t('admin.viewShop') }, S.settings.name || META.shop.name, ' ', icon('external', 'i sm')),
    S.demo ? h('span', { class: 'badge amber' }, t('admin.demoMode')) : null,
    h('span', { class: `state hide-sm${n ? ' dirty' : ''}` }, S.publishing ? t('admin.publishing') : n ? t('admin.unsaved', { n }) : S.pending ? t('admin.waitingBuild') : t('admin.allSaved')),
    h('button', { type: 'button', class: 'btn btn-primary', disabled: !n || S.publishing, onclick: publish }, icon('cloudUpload'), h('span', {}, t('admin.publish'))),
    langSel,
    h('button', { type: 'button', class: 'btn btn-icon', title: t('admin.signOut'), 'aria-label': t('admin.signOut'), onclick: signOut }, icon('logout')),
  ].filter(Boolean));
}
function signOut() {
  if (isDirty() && !S.demo && !confirm(t('admin.confirmDiscard'))) return;
  keep.del('nb-admin-token');
  S.token = ''; S.ready = false; S.demo = false; S.dirty.clear(); S.editing = null; S.editingQuote = null;
  renderLogin();
}
function renderMain() {
  if (!mainEl) return;
  const view = S.editing ? productEditor(S.editing) : S.editingQuote ? quoteEditor(S.editingQuote) : (V[S.view] || V.home)();
  mainEl.replaceChildren(view);
  renderTop();
}

// ---------------------------------------------------------------- views
const V = {};

V.home = () => {
  const c = S.config;
  const s = S.settings;
  const origin = location.origin;
  const items = [];
  const line = (state, title, text, action) => h('div', { class: 'status-line' }, h('span', { class: `dot ${state}` }), h('div', { class: 'grow' }, h('strong', {}, title), text ? h('div', { class: 'help' }, text) : null, action || null));

  if (s.demo) items.push(line('warn', t('admin.st.demo'), t('admin.st.demoText'), h('div', { class: 'row' }, h('a', { class: 'btn btn-sm', href: '#products' }, t('admin.nav.products')), h('a', { class: 'btn btn-sm', href: '#shop' }, t('admin.nav.shop')))));
  const urlOk = s.url && s.url.replace(/\/+$/, '') === origin;
  items.push(line(urlOk ? 'ok' : 'warn', t('admin.st.url'), urlOk ? s.url : t('admin.st.urlText', { url: origin }),
    urlOk || S.demo ? null : h('button', { type: 'button', class: 'btn btn-sm', onclick: () => { s.url = origin; touch('shop/settings.json'); renderMain(); } }, t('admin.st.urlFix'))));
  const productsOk = S.products.filter((p) => !p.deleted).length > 0;
  items.push(line(productsOk ? 'ok' : 'warn', t('admin.st.products', { n: S.products.filter((p) => !p.deleted).length }), null));
  const pays = [];
  if (c) {
    if (c.stripe.ready) pays.push(c.stripe.test ? 'Stripe (test)' : 'Stripe');
    if (c.paypal.ready) pays.push(c.paypal.sandbox ? 'PayPal (sandbox)' : 'PayPal');
  }
  const p = s.payments || {};
  if (p.bank && p.bank.enabled) pays.push(t('admin.pay.bank'));
  if (p.cod && p.cod.enabled) pays.push(t('admin.pay.cod'));
  if (!p.chat || p.chat.enabled !== false) pays.push(t('admin.pay.chat'));
  items.push(line(pays.length ? 'ok' : 'err', t('admin.st.payments'), pays.join(' · ') || t('admin.st.noPayments'), h('a', { class: 'btn btn-sm', href: '#payments' }, t('admin.nav.payments'))));
  if (c) {
    const notif = c.notify.telegram || c.notify.webhook;
    items.push(line(notif ? 'ok' : 'warn', t('admin.st.notify'), notif ? [c.notify.telegram ? 'Telegram' : '', c.notify.webhook ? 'Webhook' : ''].filter(Boolean).join(' · ') : t('admin.st.notifyText'),
      h('div', { class: 'row' }, notif && !S.demo ? h('button', { type: 'button', class: 'btn btn-sm', onclick: testNotify }, icon('send', 'i sm'), t('admin.st.testNotify')) : null, h('a', { class: 'btn btn-sm', href: '#payments' }, t('admin.howTo')))));
    items.push(line(c.translate ? 'ok' : 'warn', t('admin.st.translate'), c.translate ? t('admin.st.translateOn') : t('admin.st.translateOff')));
  }
  const live = c && c.build;
  items.push(line(S.pending ? 'warn' : 'ok', t('admin.st.live'), S.pending ? t('admin.st.building') : t('admin.st.liveText', { build: live || META.build.id })));
  const latest = S.latest && S.latest !== META.build.version ? h('div', { class: 'note warn' }, t('admin.update', { v: S.latest }), ' ', h('a', { href: `${META.docs}update/`, target: '_blank', rel: 'noopener' }, t('admin.howTo'))) : null;

  return h('div', {},
    h('div', { class: 'head' }, h('h1', {}, t('admin.nav.home')), h('a', { class: 'btn', href: '/', target: '_blank', rel: 'noopener' }, icon('eye'), t('admin.viewShop'))),
    S.demo ? h('p', { class: 'note warn' }, t('admin.demoBanner')) : null,
    s.demo && !S.demo ? h('div', { class: 'card stack' }, h('h2', {}, t('admin.welcome')), h('ol', { class: 'steps' }, h('li', {}, t('admin.welcome1')), h('li', {}, t('admin.welcome2')), h('li', {}, t('admin.welcome3')), h('li', {}, t('admin.welcome4')))) : null,
    h('div', { class: 'card' }, items),
    latest,
    h('p', { class: 'help' }, `NoBorder Shop ${META.build.version} · `, h('a', { href: META.docs, target: '_blank', rel: 'noopener' }, t('admin.help')), ' · ', h('a', { href: `https://github.com/${META.upstream}`, target: '_blank', rel: 'noopener' }, 'GitHub')));
};

async function testNotify() {
  try { const r = await api('/api/notify/test', {}); toast(r.sent ? t('admin.notifySent') : t('admin.notifyFailed'), !r.sent); } catch { toast(t('admin.notifyFailed'), true); }
}

V.products = () => {
  const list = S.products.filter((p) => !p.deleted);
  const cur = S.settings.currency || 'USD';
  const move = (p, d) => {
    const arr = S.products.filter((x) => !x.deleted);
    const i = arr.indexOf(p);
    const j = i + d;
    if (j < 0 || j >= arr.length) return;
    [arr[i], arr[j]] = [arr[j], arr[i]];
    arr.forEach((x, k) => { if (x.data.order !== k + 1) { x.data.order = k + 1; touch(x.path); } });
    S.products = [...arr, ...S.products.filter((x) => x.deleted)];
    renderMain();
  };
  return h('div', {},
    h('div', { class: 'head' }, h('h1', {}, t('admin.nav.products')), h('button', { type: 'button', class: 'btn btn-primary', onclick: newProduct }, icon('plus'), t('admin.addProduct'))),
    h('div', { class: 'card' }, list.length ? h('ul', { class: 'list' }, list.map((p, i) => {
      const name = getL(p.data.name, S.uiLang, false) || getL(p.data.name, defLang(), true) || p.id;
      const img = (p.data.images || [])[0];
      return h('li', { class: 'item' },
        img ? h('div', {}, Object.assign(imgEl(img), { className: 'thumb' })) : h('div', { class: 'thumb' }, icon('photo')),
        h('div', { class: 'grow' },
          h('div', { class: 't' }, name, p.data.soldOut ? h('span', { class: 'badge red' }, t('admin.soldOut')) : null, p.data.hidden ? h('span', { class: 'badge' }, t('admin.hidden')) : null, p.data.wholesale ? h('span', { class: 'badge' }, t('admin.ws.title')) : null, p.isNew ? h('span', { class: 'badge green' }, t('admin.new')) : null),
          h('div', { class: 'help' }, `${formatMoney(toMinor(Number(p.data.price) || 0, cur), cur, S.uiLang)} · /product/${p.id}/`)),
        h('div', { class: 'row' },
          h('button', { type: 'button', class: 'btn btn-sm btn-icon', 'aria-label': t('admin.moveUp'), disabled: i === 0, onclick: () => move(p, -1) }, icon('up', 'i sm')),
          h('button', { type: 'button', class: 'btn btn-sm btn-icon', 'aria-label': t('admin.moveDown'), disabled: i === list.length - 1, onclick: () => move(p, 1) }, icon('down', 'i sm')),
          h('button', { type: 'button', class: 'btn btn-sm', onclick: () => { S.editing = p; renderMain(); window.scrollTo(0, 0); } }, icon('pencil', 'i sm'), t('admin.edit'))));
    })) : h('p', { class: 'empty' }, t('admin.noProducts'))));
};

function newProduct() {
  const p = { id: '', path: '', data: { name: {}, price: 0, images: [], description: {}, category: '', order: S.products.length + 1 }, isNew: true, deleted: false };
  S.editing = p;
  renderMain();
}

function productEditor(p) {
  const d = p.data;
  const path = () => p.path || 'shop/products/__new__.json';
  const mark = () => { if (p.path) touch(p.path); };
  const cur = S.settings.currency || 'USD';
  const cats = Array.isArray(S.settings.categories) ? S.settings.categories : [];

  // ID / web address: chosen once, from the name.
  const idIn = textIn(p.id, (v) => { p.idDraft = slugify(v); }, { placeholder: 'my-product', max: 60 });
  const idField = p.isNew && !p.path ? field(t('admin.p.id'), idIn, t('admin.p.idHelp')) : h('p', { class: 'help' }, `${t('admin.p.id')}: /product/${p.id}/`);

  const price = textIn(d.price ?? '', (v) => { d.price = v === '' ? 0 : Number(v); mark(); }, { type: 'number', step: 'any', min: 0, inputmode: 'decimal' });
  const was = textIn(d.compareAt || '', (v) => { if (v === '' || Number(v) <= 0) delete d.compareAt; else d.compareAt = Number(v); mark(); }, { type: 'number', step: 'any', min: 0, inputmode: 'decimal' });
  const catSel = h('select', {}, h('option', { value: '' }, '—'), cats.map((c) => h('option', { value: c.id, selected: c.id === d.category }, getL(c.name, S.uiLang, true) || c.id)));
  catSel.addEventListener('change', () => { d.category = catSel.value; mark(); });

  // Images
  const imgs = d.images || (d.images = []);
  const imgBox = h('div', { class: 'imgs' },
    imgs.map((src, i) => h('div', { class: 'img' }, imgEl(src),
      h('div', { class: 'row' },
        h('button', { type: 'button', class: 'btn btn-sm btn-icon btn-ghost', 'aria-label': t('admin.moveUp'), disabled: i === 0, onclick: () => { [imgs[i - 1], imgs[i]] = [imgs[i], imgs[i - 1]]; mark(); renderMain(); } }, icon('arrowLeft', 'i sm')),
        h('button', { type: 'button', class: 'btn btn-sm btn-icon btn-ghost btn-danger', 'aria-label': t('admin.remove'), onclick: () => { imgs.splice(i, 1); S.removed.add(src); mark(); renderMain(); } }, icon('trash', 'i sm')),
        h('button', { type: 'button', class: 'btn btn-sm btn-icon btn-ghost', 'aria-label': t('admin.moveDown'), disabled: i === imgs.length - 1, onclick: () => { [imgs[i + 1], imgs[i]] = [imgs[i], imgs[i + 1]]; mark(); renderMain(); } }, icon('arrowRight', 'i sm'))))),
    (() => {
      const input = h('input', { type: 'file', accept: 'image/*', multiple: true });
      input.addEventListener('change', async () => {
        const base = `products/${p.id || p.idDraft || slugify(getL(d.name, defLang(), true)) || 'product'}`;
        for (const f of input.files) {
          try { imgs.push(await addImage(f, base)); } catch { toast(t('admin.imageFailed', { name: f.name }), true); }
        }
        mark();
        renderMain();
      });
      return h('label', { class: 'upload' }, icon('upload'), t('admin.addPhotos'), input);
    })());

  // Options (size, colour…)
  const opts = d.options || [];
  const optBox = h('div', {}, opts.map((o, oi) => h('div', { class: 'subcard' },
    h('div', { class: 'row' },
      h('div', { class: 'grow' }, langText(t('admin.p.optName'), o, 'name', path(), { placeholder: t('admin.p.optNameHint') })),
      h('button', { type: 'button', class: 'btn btn-sm btn-danger', onclick: () => { opts.splice(oi, 1); if (!opts.length) delete d.options; mark(); renderMain(); } }, icon('trash', 'i sm'), t('admin.remove'))),
    h('table', { class: 'table' },
      h('thead', {}, h('tr', {}, h('th', {}, t('admin.p.value')), h('th', {}, t('admin.p.extra', { cur })), h('th', {}, t('admin.soldOut')), h('th', {}))),
      h('tbody', {}, o.values.map((v, vi) => h('tr', {},
        h('td', {}, (() => { const el = textIn(getL(v.name, S.editLang), (x) => { setL(v, 'name', S.editLang, x); mark(); }, { placeholder: S.editLang !== defLang() ? getL(v.name, defLang()) : t('admin.p.valueHint') }); return el; })()),
        h('td', {}, textIn(v.price || '', (x) => { v.price = Number(x) || 0; mark(); }, { type: 'number', step: 'any', inputmode: 'decimal' })),
        h('td', {}, (() => { const b = h('input', { type: 'checkbox', checked: !!v.soldOut, 'aria-label': t('admin.soldOut') }); b.addEventListener('change', () => { if (b.checked) v.soldOut = true; else delete v.soldOut; mark(); }); return b; })()),
        h('td', {}, h('button', { type: 'button', class: 'btn btn-sm btn-icon btn-ghost', 'aria-label': t('admin.remove'), onclick: () => { o.values.splice(vi, 1); mark(); renderMain(); } }, icon('close', 'i sm'))))))),
    h('button', { type: 'button', class: 'btn btn-sm', onclick: () => { o.values.push({ name: {}, price: 0 }); mark(); renderMain(); } }, icon('plus', 'i sm'), t('admin.p.addValue')))),
  h('button', { type: 'button', class: 'btn btn-sm', onclick: () => { (d.options || (d.options = [])).push({ name: {}, values: [{ name: {}, price: 0 }] }); mark(); renderMain(); } }, icon('plus', 'i sm'), t('admin.p.addOption')));

  const textItems = () => [[d, 'name'], [d, 'description'], ...opts.flatMap((o) => [[o, 'name'], ...o.values.map((v) => [v, 'name'])]), ...(d.wholesale ? [[d.wholesale, 'note']] : [])];

  // Wholesale: volume prices, minimum order, samples, production time.
  const wsOn = !!(S.settings.wholesale && S.settings.wholesale.enabled);
  const wsCard = h('div', { class: 'card' },
    h('h2', {}, icon('package'), t('admin.ws.title')),
    !wsOn ? h('p', { class: 'note warn' }, t('admin.ws.off'), ' ', h('a', { href: '#shop' }, t('admin.nav.shop'))) : null,
    d.wholesale && typeof d.wholesale === 'object'
      ? wholesaleFields(d, mark, path, cur)
      : [h('p', { class: 'help' }, t('admin.ws.intro')), h('button', { type: 'button', class: 'btn btn-sm', onclick: () => { d.wholesale = { unit: 'piece', moq: 10, tiers: [], cart: true }; mark(); renderMain(); } }, icon('plus', 'i sm'), t('admin.ws.add'))]);

  const save = () => {
    if (!getL(d.name, defLang(), true)) { toast(t('admin.p.needName'), true); return; }
    if (productProblem(p)) { toast(productProblem(p), true); return; }
    if (d.wholesale) d.wholesale.tiers = (d.wholesale.tiers || []).map((x) => ({ min: Number(x.min), price: Number(x.price) })).sort((a, b) => a.min - b.min);
    if (p.isNew && !p.path) {
      const id = p.idDraft || slugify(getL(d.name, 'en') || getL(d.name, defLang(), true)) || `product-${rand()}`;
      if (S.products.some((x) => x.id === id && !x.deleted)) { toast(t('admin.p.idTaken', { id }), true); return; }
      p.id = id;
      p.path = `shop/products/${id}.json`;
      S.products.push(p);
    }
    touch(p.path);
    S.editing = null;
    renderMain();
  };
  const remove = () => {
    if (!confirm(t('admin.p.confirmDelete'))) return;
    if (p.isNew && !p.path) { S.editing = null; renderMain(); return; }
    p.deleted = true;
    (d.images || []).forEach((x) => S.removed.add(x));
    S.dirty.delete(p.path);
    S.editing = null;
    renderMain();
  };

  return h('div', {},
    h('div', { class: 'head' },
      h('button', { type: 'button', class: 'btn btn-ghost', onclick: () => { if (p.path) touch(p.path); S.editing = null; renderMain(); } }, icon('arrowLeft'), t('admin.back')),
      h('h1', {}, getL(d.name, S.editLang, true) || t('admin.addProduct'))),
    langBar(function () { translateObjects(textItems(), path(), this); }),
    h('div', { class: 'card' },
      langText(t('admin.p.name'), d, 'name', path(), { max: 150 }),
      idField,
      h('div', { class: 'cols cols3' },
        field(t('admin.p.price', { cur }), price),
        field(t('admin.p.was'), was, t('admin.p.wasHelp')),
        field(t('admin.p.category'), catSel)),
      langText(t('admin.p.description'), d, 'description', path(), { multiline: true, rows: 7, help: t('admin.mdHelp') })),
    h('div', { class: 'card' }, h('h2', {}, icon('photo'), t('admin.p.photos')), h('p', { class: 'help' }, t('admin.p.photosHelp')), imgBox),
    h('div', { class: 'card' }, h('h2', {}, icon('settings'), t('admin.p.options')), h('p', { class: 'help' }, t('admin.p.optionsHelp')), optBox),
    wsCard,
    h('div', { class: 'card' },
      check(t('admin.soldOut'), d.soldOut, (v) => { if (v) d.soldOut = true; else delete d.soldOut; mark(); }),
      check(t('admin.p.needsShipping'), d.shipping !== false, (v) => { if (v) delete d.shipping; else d.shipping = false; mark(); }, t('admin.p.needsShippingHelp')),
      check(t('admin.p.hide'), d.hidden, (v) => { if (v) d.hidden = true; else delete d.hidden; mark(); }, t('admin.p.hideHelp'))),
    h('div', { class: 'row', style: null },
      h('button', { type: 'button', class: 'btn btn-primary', onclick: save }, icon('check'), t('admin.p.done')),
      h('button', { type: 'button', class: 'btn btn-danger', onclick: remove }, icon('trash'), t('admin.p.delete')),
      h('span', { class: 'help' }, t('admin.p.doneHelp'))));
}

// [3, "week"] as a number and a unit. per: "per week" labels (capacity).
function periodInput(pair, set, per) {
  const [num, unit] = Array.isArray(pair) ? pair : ['', 'week'];
  const labels = per
    ? [['day', t('admin.ws.perDay')], ['week', t('admin.ws.perWeek')], ['month', t('admin.ws.perMonth')]]
    : [['day', t('admin.ws.days')], ['week', t('admin.ws.weeks')], ['month', t('admin.ws.months')]];
  const numIn = textIn(num ?? '', (v) => set(Number(v) > 0 ? [Number(v), unitIn.value] : null), { type: 'number', min: 0, step: 'any', inputmode: 'decimal' });
  const unitIn = selectIn(labels, PERIODS.includes(unit) ? unit : 'week', (v) => { if (Number(numIn.value) > 0) set([Number(numIn.value), v]); });
  return h('div', { class: 'row nowrap' }, h('div', { class: 'grow' }, numIn), unitIn);
}

const maxText = () => { try { return new Intl.NumberFormat(S.uiLang).format(MAX_RFQ_QTY); } catch { return String(MAX_RFQ_QTY); } };

// What the build would refuse in a product (the same checks as src/lib/data.js,
// from src/shared/order.js): checked on Done and before publishing.
function productProblem(p) {
  const name = getL(p.data.name, defLang(), true) || p.id;
  if (!priceOk(p.data.price)) return `${name}: ${t('admin.p.priceBad')}`;
  const w = p.data.wholesale;
  if (!w) return '';
  const tiers = Array.isArray(w.tiers) ? w.tiers : [];
  const ok = tiers.every((x) => tierMinOk(x.min) && amountOk(x.price)) && new Set(tiers.map((x) => Number(x.min))).size === tiers.length;
  if (ok) return '';
  // A quantity over the limit gets its own message; everything else the general one.
  const tooBig = tiers.some((x) => Number.isInteger(Number(x.min)) && Number(x.min) > MAX_RFQ_QTY);
  return `${name}: ${tooBig ? t('admin.ws.tierMax', { max: maxText() }) : t('admin.ws.tierBad')}`;
}

function wholesaleFields(d, mark, path, cur) {
  const w = d.wholesale;
  w.tiers = Array.isArray(w.tiers) ? w.tiers : [];
  const custom = Array.isArray(w.custom) ? w.custom : [];
  return h('div', {},
    h('div', { class: 'cols cols3' },
      field(t('admin.ws.unit'), selectIn(UNITS.map((u) => [u, unitWord(u)]), UNITS.includes(w.unit) ? w.unit : 'piece', (v) => { w.unit = v; mark(); })),
      field(t('admin.ws.moq'), textIn(w.moq ?? '', (v) => { if (v === '') delete w.moq; else w.moq = Math.min(MAX_RFQ_QTY, Math.max(1, Math.trunc(Number(v)) || 1)); mark(); }, { type: 'number', min: 1, step: 1, inputmode: 'numeric' }), t('admin.ws.moqHelp')),
      field(t('admin.ws.sample', { cur }), textIn(w.sample ?? '', (v) => { if (v === '') delete w.sample; else w.sample = Math.max(0, Number(v) || 0); mark(); }, { type: 'number', min: 0, step: 'any', inputmode: 'decimal' }), t('admin.ws.sampleHelp'))),
    h('h3', { class: 'sub-h' }, t('admin.ws.tiers')),
    h('p', { class: 'help' }, t('admin.ws.tiersHelp')),
    w.tiers.length ? h('table', { class: 'table' },
      h('thead', {}, h('tr', {}, h('th', {}, t('admin.ws.from')), h('th', {}, t('admin.ws.price', { cur })), h('th', {}))),
      h('tbody', {}, w.tiers.map((x, i) => h('tr', {},
        h('td', {}, textIn(x.min ?? '', (v) => { x.min = v === '' ? '' : Math.trunc(Number(v)); mark(); }, { type: 'number', min: 2, step: 1, inputmode: 'numeric' })),
        h('td', {}, textIn(x.price ?? '', (v) => { x.price = v === '' ? '' : Number(v); mark(); }, { type: 'number', min: 0, step: 'any', inputmode: 'decimal' })),
        h('td', {}, h('button', { type: 'button', class: 'btn btn-sm btn-icon btn-ghost', 'aria-label': t('admin.remove'), onclick: () => { w.tiers.splice(i, 1); mark(); renderMain(); } }, icon('close', 'i sm'))))))) : null,
    h('p', {}, h('button', { type: 'button', class: 'btn btn-sm', onclick: () => { const last = w.tiers[w.tiers.length - 1]; w.tiers.push({ min: last ? Math.max(2, Number(last.min) * 5 || 2) : Math.max(2, Number(w.moq) || 10), price: '' }); mark(); renderMain(); } }, icon('plus', 'i sm'), t('admin.ws.addTier'))),
    check(t('admin.ws.cart'), w.cart !== false, (v) => { w.cart = v; mark(); }, t('admin.ws.cartHelp')),
    h('div', { class: 'cols' },
      field(t('admin.ws.leadTime'), periodInput(w.leadTime, (v) => { if (v) w.leadTime = v; else delete w.leadTime; mark(); }, false)),
      field(t('admin.ws.capacity'), periodInput(w.capacity, (v) => { if (v) w.capacity = v; else delete w.capacity; mark(); }, true))),
    h('div', { class: 'fld' }, h('span', {}, t('admin.ws.custom')), h('div', { class: 'row' }, CUSTOM.map((c) => {
      const box = h('input', { type: 'checkbox', checked: custom.includes(c) });
      box.addEventListener('change', () => { const list = CUSTOM.filter((x) => (x === c ? box.checked : custom.includes(x))); custom.splice(0, custom.length, ...list); if (list.length) w.custom = custom; else delete w.custom; mark(); });
      return h('label', { class: 'check' }, box, h('span', {}, t(`ws.custom.${c}`)));
    }))),
    langText(t('admin.ws.note'), w, 'note', path(), { multiline: true, rows: 2, help: t('admin.ws.noteHelp') }),
    h('button', { type: 'button', class: 'btn btn-sm btn-danger', onclick: () => { delete d.wholesale; mark(); renderMain(); } }, icon('trash', 'i sm'), t('admin.ws.remove')));
}

const CONTACTS = ['whatsapp', 'telegram', 'line', 'messenger', 'instagram', 'email', 'phone', 'sms', 'kakao', 'viber', 'zalo', 'wechat', 'signal'];
const SOCIALS = ['facebook', 'instagram', 'tiktok', 'youtube', 'x', 'line', 'website'];

V.shop = () => {
  const s = S.settings;
  const P = 'shop/settings.json';
  const mark = () => touch(P);
  const imgPick = (key, base, label, help) => {
    const input = h('input', { type: 'file', accept: 'image/*' });
    input.addEventListener('change', async () => {
      if (!input.files[0]) return;
      try { if (s[key]) S.removed.add(s[key]); s[key] = await addImage(input.files[0], base, { small: key === 'cover' }); mark(); renderMain(); } catch { toast(t('admin.imageFailed', { name: input.files[0].name }), true); }
    });
    return h('div', { class: 'fld' }, h('span', {}, label), h('div', { class: 'imgs' },
      s[key] ? h('div', { class: 'img' }, imgEl(s[key]), h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn btn-sm btn-ghost btn-danger', onclick: () => { S.removed.add(s[key]); s[key] = ''; mark(); renderMain(); } }, icon('trash', 'i sm'), t('admin.remove')))) : null,
      h('label', { class: 'upload' }, icon('upload'), s[key] ? t('admin.replace') : t('admin.choose'), input)), help ? h('small', {}, help) : null);
  };
  const contacts = Array.isArray(s.contacts) ? s.contacts : (s.contacts = []);
  const social = Array.isArray(s.social) ? s.social : (s.social = []);
  const cats = Array.isArray(s.categories) ? s.categories : (s.categories = []);
  const color = h('input', { type: 'color', value: /^#[0-9a-f]{6}$/i.test(s.color || '') ? s.color : '#0f766e' });
  color.addEventListener('input', () => { s.color = color.value; mark(); });

  return h('div', {},
    h('div', { class: 'head' }, h('h1', {}, t('admin.nav.shop'))),
    langBar(function () { translateObjects([[s, 'tagline'], [s, 'description'], [s, 'about'], [s, 'address'], ...cats.map((c) => [c, 'name'])], P, this); }),
    h('div', { class: 'card' },
      field(t('admin.s.name'), textIn(s.name, (v) => { s.name = v; mark(); }, { max: 80 })),
      langText(t('admin.s.tagline'), s, 'tagline', P, { max: 120, help: t('admin.s.taglineHelp') }),
      langText(t('admin.s.description'), s, 'description', P, { multiline: true, rows: 3, max: 300, help: t('admin.s.descriptionHelp') }),
      langText(t('admin.s.about'), s, 'about', P, { multiline: true, rows: 8, help: t('admin.mdHelp') }),
      langText(t('admin.s.address'), s, 'address', P, { max: 200 }),
      check(t('admin.s.demo'), s.demo, (v) => { s.demo = v; mark(); }, t('admin.s.demoHelp'))),
    h('div', { class: 'card' },
      h('h2', {}, icon('photo'), t('admin.s.look')),
      h('div', { class: 'cols' }, imgPick('logo', 'logo', t('admin.s.logo'), t('admin.s.logoHelp')), imgPick('cover', 'cover', t('admin.s.cover'), t('admin.s.coverHelp'))),
      field(t('admin.s.color'), h('div', { class: 'row' }, color, h('span', { class: 'help' }, t('admin.s.colorHelp'))))),
    h('div', { class: 'card' },
      h('h2', {}, icon('chat'), t('admin.s.contacts')),
      h('p', { class: 'help' }, t('admin.s.contactsHelp')),
      contacts.map((c, i) => {
        const sel = h('select', { 'aria-label': t('admin.s.contactType') }, CONTACTS.map((x) => h('option', { value: x, selected: x === c.type }, t(`admin.c.${x}`))));
        sel.addEventListener('change', () => { c.type = sel.value; mark(); renderMain(); });
        return h('div', { class: 'row', style: null },
          h('div', { style: null }, sel),
          h('div', { class: 'grow' }, textIn(c.value, (v) => { c.value = v; mark(); }, { placeholder: t(`admin.c.${c.type}Hint`) })),
          h('button', { type: 'button', class: 'btn btn-sm btn-icon btn-ghost', 'aria-label': t('admin.moveUp'), disabled: i === 0, onclick: () => { [contacts[i - 1], contacts[i]] = [contacts[i], contacts[i - 1]]; mark(); renderMain(); } }, icon('up', 'i sm')),
          h('button', { type: 'button', class: 'btn btn-sm btn-icon btn-ghost btn-danger', 'aria-label': t('admin.remove'), onclick: () => { contacts.splice(i, 1); mark(); renderMain(); } }, icon('trash', 'i sm')));
      }),
      h('p', {}, h('button', { type: 'button', class: 'btn btn-sm', onclick: () => { contacts.push({ type: 'whatsapp', value: '' }); mark(); renderMain(); } }, icon('plus', 'i sm'), t('admin.s.addContact')))),
    h('div', { class: 'card' },
      h('h2', {}, icon('globe'), t('admin.s.social')),
      social.map((c, i) => {
        const sel = h('select', {}, SOCIALS.map((x) => h('option', { value: x, selected: x === c.type }, x === 'website' ? t('admin.s.website') : x[0].toUpperCase() + x.slice(1))));
        sel.addEventListener('change', () => { c.type = sel.value; mark(); });
        return h('div', { class: 'row' }, sel, h('div', { class: 'grow' }, textIn(c.url, (v) => { c.url = v.trim(); mark(); }, { type: 'url', placeholder: 'https://' })),
          h('button', { type: 'button', class: 'btn btn-sm btn-icon btn-ghost btn-danger', 'aria-label': t('admin.remove'), onclick: () => { social.splice(i, 1); mark(); renderMain(); } }, icon('trash', 'i sm')));
      }),
      h('p', {}, h('button', { type: 'button', class: 'btn btn-sm', onclick: () => { social.push({ type: 'facebook', url: '' }); mark(); renderMain(); } }, icon('plus', 'i sm'), t('admin.s.addSocial')))),
    h('div', { class: 'card' },
      h('h2', {}, icon('package'), t('admin.s.categories')),
      h('p', { class: 'help' }, t('admin.s.categoriesHelp')),
      cats.map((c, i) => h('div', { class: 'row' },
        h('div', { class: 'grow' }, langText(`${t('admin.s.category')} · /category/${c.id}/`, c, 'name', P)),
        h('button', { type: 'button', class: 'btn btn-sm btn-ghost btn-danger', onclick: () => { cats.splice(i, 1); mark(); renderMain(); } }, icon('trash', 'i sm'), t('admin.remove')))),
      h('p', {}, h('button', { type: 'button', class: 'btn btn-sm', onclick: () => {
        const name = prompt(t('admin.s.newCategory'));
        if (!name) return;
        let id = slugify(name) || `c-${rand()}`;
        while (cats.some((c) => c.id === id)) id += '-2';
        cats.push({ id, name: { [S.editLang]: name } });
        mark();
        renderMain();
      } }, icon('plus', 'i sm'), t('admin.s.addCategory')))),
    wholesaleSettings(s, mark));
};

// settings.wholesale = { enabled, origin, taxId, talk }
function wholesaleSettings(s, mark) {
  const ws = s.wholesale && typeof s.wholesale === 'object' ? s.wholesale : {};
  const set = (k, v) => { s.wholesale = { ...(s.wholesale && typeof s.wholesale === 'object' ? s.wholesale : {}), [k]: v }; mark(); };
  return h('div', { class: 'card' },
    h('h2', {}, icon('package'), t('admin.ws.settings')),
    check(t('admin.ws.enabled'), ws.enabled === true, (v) => { set('enabled', v); if (v && !ws.origin && s.country) set('origin', s.country); renderMain(); if (sideEl) renderSide(sideEl); }, t('admin.ws.enabledHelp')),
    ws.enabled === true ? [
      h('div', { class: 'cols' },
        field(t('admin.ws.origin'), selectIn([['', '—'], ...regionList()], ws.origin || s.country || '', (v) => set('origin', v)), t('admin.ws.originHelp')),
        field(t('admin.ws.taxId'), textIn(ws.taxId || '', (v) => set('taxId', v.slice(0, 60)), { max: 60 }), t('admin.ws.taxIdHelp'))),
      check(t('admin.ws.talk'), ws.talk !== false, (v) => set('talk', v), t('admin.ws.talkHelp')),
      h('p', { class: 'help' }, t('admin.ws.how'), ' ', h('a', { href: `${META.docs}wholesale/`, target: '_blank', rel: 'noopener' }, t('admin.howTo'))),
    ] : null);
}

function howto(title, steps) {
  return h('details', { class: 'howto' }, h('summary', {}, title), h('ol', {}, steps.map((s) => h('li', {}, s))));
}
function secretName(name) { return h('code', {}, name); }
function dashLink() {
  const host = location.hostname;
  let url = 'https://dash.cloudflare.com/?to=/:account/workers-and-pages';
  if (META.build.host === 'workers' && META.build.worker) url = `https://dash.cloudflare.com/?to=/:account/workers/services/view/${encodeURIComponent(META.build.worker)}/production/settings`;
  else if (host.endsWith('.pages.dev')) url = `https://dash.cloudflare.com/?to=/:account/pages/view/${encodeURIComponent(host.split('.').slice(-3)[0])}/settings/environment-variables`;
  return h('a', { href: url, target: '_blank', rel: 'noopener' }, t('admin.openCloudflare'), ' ', icon('external', 'i sm'));
}

V.payments = () => {
  const s = S.settings;
  const P = 'shop/settings.json';
  const mark = () => touch(P);
  const p = s.payments || (s.payments = {});
  for (const k of ['stripe', 'paypal', 'bank', 'cod', 'chat']) if (!p[k] || typeof p[k] !== 'object') p[k] = { enabled: k === 'stripe' || k === 'paypal' || k === 'chat' };
  const c = S.config || { stripe: {}, paypal: {}, notify: {} };
  const cur = s.currency || 'USD';
  const curSel = h('select', {}, META.currencies.map((x) => h('option', { value: x, selected: x === cur }, x)));
  curSel.addEventListener('change', () => { s.currency = curSel.value; mark(); renderMain(); });
  const state = (ok, text) => h('span', { class: `badge ${ok ? 'green' : 'amber'}` }, text);

  const qrInput = h('input', { type: 'file', accept: 'image/*' });
  qrInput.addEventListener('change', async () => {
    if (!qrInput.files[0]) return;
    try { if (p.bank.qr) S.removed.add(p.bank.qr); p.bank.qr = await addImage(qrInput.files[0], 'qr', { small: false, keepPng: true }); mark(); renderMain(); } catch { toast(t('admin.imageFailed', { name: qrInput.files[0].name }), true); }
  });

  return h('div', {},
    h('div', { class: 'head' }, h('h1', {}, t('admin.nav.payments')), !S.demo ? h('button', { type: 'button', class: 'btn', onclick: async () => { await loadConfig(true); renderMain(); toast(t('admin.checked')); } }, icon('refresh'), t('admin.checkKeys')) : null),
    langBar(function () { translateObjects([[p.bank, 'details'], [p.cod, 'note']], P, this); }),
    h('div', { class: 'card' },
      field(t('admin.pay.currency'), curSel, t('admin.pay.currencyHelp'))),
    h('div', { class: 'card' },
      h('h2', {}, icon('card'), 'Stripe', c.stripe.ready ? state(true, c.stripe.test ? t('admin.testMode') : t('admin.connected')) : state(false, t('admin.notConnected'))),
      h('p', { class: 'help' }, t('admin.pay.stripeText')),
      check(t('admin.pay.show'), p.stripe.enabled !== false, (v) => { p.stripe.enabled = v; mark(); }),
      c.stripe.check && c.stripe.check !== 'ok' ? h('p', { class: 'note err' }, t('admin.pay.keyProblem', { detail: c.stripe.check })) : null,
      howto(t('admin.pay.stripeHow'), [
        h('span', {}, t('admin.pay.stripe1'), ' ', h('a', { href: 'https://dashboard.stripe.com/register', target: '_blank', rel: 'noopener' }, 'dashboard.stripe.com')),
        t('admin.pay.stripe2'),
        h('span', {}, t('admin.pay.stripe3'), ' ', h('a', { href: 'https://dashboard.stripe.com/apikeys', target: '_blank', rel: 'noopener' }, 'API keys')),
        h('span', {}, t('admin.pay.secretStep'), ' ', secretName('STRIPE_SECRET_KEY'), ' — ', dashLink()),
        t('admin.pay.stripe5')])),
    h('div', { class: 'card' },
      h('h2', {}, icon('paypal'), 'PayPal', c.paypal.ready ? state(true, c.paypal.sandbox ? t('admin.testMode') : t('admin.connected')) : state(false, t('admin.notConnected'))),
      h('p', { class: 'help' }, t('admin.pay.paypalText')),
      !paypalSupports(cur) ? h('p', { class: 'note warn' }, t('admin.pay.paypalCurrency', { cur, list: META.paypalCurrencies.join(', ') })) : null,
      check(t('admin.pay.show'), p.paypal.enabled !== false, (v) => { p.paypal.enabled = v; mark(); }),
      c.paypal.check && c.paypal.check !== 'ok' ? h('p', { class: 'note err' }, t('admin.pay.paypalProblem')) : null,
      howto(t('admin.pay.paypalHow'), [
        h('span', {}, t('admin.pay.paypal1'), ' ', h('a', { href: 'https://www.paypal.com/business', target: '_blank', rel: 'noopener' }, 'paypal.com/business')),
        h('span', {}, t('admin.pay.paypal2'), ' ', h('a', { href: 'https://developer.paypal.com/dashboard/applications/live', target: '_blank', rel: 'noopener' }, 'developer.paypal.com')),
        h('span', {}, t('admin.pay.secretStep'), ' ', secretName('PAYPAL_CLIENT_ID'), ', ', secretName('PAYPAL_CLIENT_SECRET'), ' — ', dashLink()),
        t('admin.pay.paypal4')])),
    h('div', { class: 'card' },
      h('h2', {}, icon('bank'), t('admin.pay.bank')),
      check(t('admin.pay.offer'), p.bank.enabled, (v) => { p.bank.enabled = v; mark(); renderMain(); }),
      p.bank.enabled ? [
        langText(t('admin.pay.bankDetails'), p.bank, 'details', P, { multiline: true, rows: 5, help: t('admin.pay.bankHelp') }),
        h('div', { class: 'fld' }, h('span', {}, t('admin.pay.qr')), h('div', { class: 'imgs' },
          p.bank.qr ? h('div', { class: 'img' }, imgEl(p.bank.qr), h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn btn-sm btn-ghost btn-danger', onclick: () => { S.removed.add(p.bank.qr); p.bank.qr = ''; mark(); renderMain(); } }, icon('trash', 'i sm'), t('admin.remove')))) : null,
          h('label', { class: 'upload' }, icon('upload'), p.bank.qr ? t('admin.replace') : t('admin.choose'), qrInput)), h('small', {}, t('admin.pay.qrHelp')))] : null),
    h('div', { class: 'card' },
      h('h2', {}, icon('cash'), t('admin.pay.cod')),
      check(t('admin.pay.offer'), p.cod.enabled, (v) => { p.cod.enabled = v; mark(); renderMain(); }),
      p.cod.enabled ? langText(t('admin.pay.codNote'), p.cod, 'note', P, { multiline: true, rows: 3 }) : null),
    h('div', { class: 'card' },
      h('h2', {}, icon('chat'), t('admin.pay.chat')),
      check(t('admin.pay.offer'), p.chat.enabled !== false, (v) => { p.chat.enabled = v; mark(); }, t('admin.pay.chatHelp'))),
    h('div', { class: 'card' },
      h('h2', {}, icon('send'), t('admin.notify.title')),
      h('p', { class: 'help' }, t('admin.notify.text')),
      h('p', {}, c.notify.telegram ? state(true, 'Telegram') : null, ' ', c.notify.webhook ? state(true, 'Webhook') : null, !c.notify.telegram && !c.notify.webhook ? state(false, t('admin.notConnected')) : null),
      howto(t('admin.notify.telegramHow'), [
        h('span', {}, t('admin.notify.tg1'), ' ', h('a', { href: 'https://t.me/BotFather', target: '_blank', rel: 'noopener' }, '@BotFather')),
        t('admin.notify.tg2'),
        t('admin.notify.tg3'),
        telegramHelper(),
        h('span', {}, t('admin.pay.secretStep'), ' ', secretName('TELEGRAM_BOT_TOKEN'), ', ', secretName('TELEGRAM_CHAT_ID'), ' — ', dashLink())]),
      howto(t('admin.notify.webhookHow'), [t('admin.notify.wh1'), h('span', {}, t('admin.pay.secretStep'), ' ', secretName('NOTIFY_WEBHOOK_URL'), ' — ', dashLink())]),
      (c.notify.telegram || c.notify.webhook) && !S.demo ? h('p', {}, h('button', { type: 'button', class: 'btn btn-sm', onclick: testNotify }, icon('send', 'i sm'), t('admin.st.testNotify'))) : null));
};

// Finds the chat ID for a Telegram bot, in the browser. The bot token is not stored.
function telegramHelper() {
  const tok = textIn('', () => {}, { type: 'password', placeholder: '123456:ABC…' });
  const out = h('div', { class: 'help' });
  const btn = h('button', { type: 'button', class: 'btn btn-sm', onclick: async () => {
    out.textContent = t('common.loading');
    try {
      const r = await fetch(`https://api.telegram.org/bot${tok.value.trim()}/getUpdates`);
      const j = await r.json();
      const chats = [...new Map((j.result || []).map((u) => (u.message || u.channel_post || {}).chat).filter(Boolean).map((c) => [c.id, c])).values()];
      out.textContent = chats.length ? chats.map((c) => `${c.title || [c.first_name, c.last_name].filter(Boolean).join(' ') || c.username}: ${c.id}`).join('\n') : t('admin.notify.noChat');
    } catch { out.textContent = t('admin.notify.tgFailed'); }
  } }, t('admin.notify.findChat'));
  return h('div', { class: 'stack' }, h('span', {}, t('admin.notify.tg4')), h('div', { class: 'row' }, h('div', { class: 'grow' }, tok), btn), out);
}

V.shipping = () => {
  const s = S.settings;
  const P = 'shop/settings.json';
  const mark = () => touch(P);
  const sh = s.shipping || (s.shipping = { enabled: true, zones: [], pickup: { enabled: false } });
  const zones = Array.isArray(sh.zones) ? sh.zones : (sh.zones = []);
  if (!sh.pickup || typeof sh.pickup !== 'object') sh.pickup = { enabled: false };
  const cur = s.currency || 'USD';
  let regions;
  try { regions = new Intl.DisplayNames([S.uiLang], { type: 'region' }); } catch { regions = { of: (x) => x }; }
  const countryNames = (z) => (z.countries || []).map((c) => (c === '*' ? t('admin.ship.everywhere') : regions.of(c) || c)).join(', ');
  return h('div', {},
    h('div', { class: 'head' }, h('h1', {}, t('admin.nav.shipping'))),
    langBar(function () { translateObjects([...zones.map((z) => [z, 'name']), [sh.pickup, 'note']], P, this); }),
    h('div', { class: 'card' },
      check(t('admin.ship.enabled'), sh.enabled !== false, (v) => { sh.enabled = v; mark(); renderMain(); }, t('admin.ship.enabledHelp'))),
    sh.enabled !== false ? h('div', { class: 'card' },
      h('h2', {}, icon('truck'), t('admin.ship.zones')),
      h('p', { class: 'help' }, t('admin.ship.zonesHelp')),
      zones.map((z, i) => h('div', { class: 'subcard' },
        langText(t('admin.ship.zoneName'), z, 'name', P, { placeholder: t('admin.ship.zoneNameHint') }),
        field(t('admin.ship.countries'), textIn((z.countries || []).join(', '), (v) => { z.countries = v.toUpperCase().split(/[\s,;]+/).filter((x) => x === '*' || /^[A-Z]{2}$/.test(x)); mark(); }, { placeholder: 'TH, MY, SG  /  *' }), `${t('admin.ship.countriesHelp')} ${countryNames(z)}`),
        h('div', { class: 'cols cols3' },
          field(t('admin.ship.price', { cur }), textIn(z.price ?? 0, (v) => { z.price = Number(v) || 0; mark(); }, { type: 'number', step: 'any', min: 0, inputmode: 'decimal' })),
          field(t('admin.ship.freeOver', { cur }), textIn(z.freeOver || '', (v) => { z.freeOver = Number(v) || 0; mark(); }, { type: 'number', step: 'any', min: 0, inputmode: 'decimal' }), t('admin.ship.freeOverHelp')),
          field(t('admin.ship.days'), textIn(z.days || '', (v) => { z.days = v; mark(); }, { placeholder: '3-7' }))),
        h('button', { type: 'button', class: 'btn btn-sm btn-danger', onclick: () => { zones.splice(i, 1); mark(); renderMain(); } }, icon('trash', 'i sm'), t('admin.remove')))),
      h('button', { type: 'button', class: 'btn btn-sm', onclick: () => { zones.push({ name: {}, countries: zones.some((z) => (z.countries || []).includes('*')) ? [] : ['*'], price: 0 }); mark(); renderMain(); } }, icon('plus', 'i sm'), t('admin.ship.addZone'))) : null,
    sh.enabled !== false ? h('div', { class: 'card' },
      h('h2', {}, icon('store'), t('admin.ship.pickup')),
      check(t('admin.ship.pickupOn'), sh.pickup.enabled, (v) => { sh.pickup.enabled = v; mark(); renderMain(); }),
      sh.pickup.enabled ? langText(t('admin.ship.pickupNote'), sh.pickup, 'note', P, { multiline: true, rows: 2 }) : null) : null);
};

V.reviews = () => {
  const s = S.settings;
  const P = 'shop/settings.json';
  const mark = () => touch(P);
  const rv = s.reviews || (s.reviews = {});
  const g = rv.google || (rv.google = { url: '', embed: '', write: '' });
  const featured = Array.isArray(rv.featured) ? rv.featured : (rv.featured = []);
  const embedIn = textIn(g.embed || '', (v) => {
    const m = v.match(/https:\/\/www\.google\.com\/maps\/embed\?[^"'\s<>]+/);
    g.embed = m ? m[0].replace(/&amp;/g, '&') : '';
    embedNote.textContent = v && !m ? t('admin.rv.embedBad') : '';
    mark();
  }, { multiline: true, rows: 3, placeholder: '<iframe src="https://www.google.com/maps/embed?pb=…"></iframe>' });
  const embedNote = h('small', { class: 'help' });
  return h('div', {},
    h('div', { class: 'head' }, h('h1', {}, t('admin.nav.reviews'))),
    h('p', { class: 'muted' }, t('admin.rv.intro')),
    h('div', { class: 'card' },
      h('h2', {}, icon('google'), t('admin.rv.google')),
      field(t('admin.rv.mapsUrl'), textIn(g.url, (v) => { g.url = v.trim(); mark(); }, { type: 'url', placeholder: 'https://maps.app.goo.gl/…' }), t('admin.rv.mapsUrlHelp')),
      h('label', { class: 'fld' }, h('span', {}, t('admin.rv.embed')), embedIn, h('small', {}, t('admin.rv.embedHelp')), embedNote),
      field(t('admin.rv.write'), textIn(g.write, (v) => { g.write = v.trim(); mark(); }, { type: 'url', placeholder: 'https://g.page/r/…/review' }), t('admin.rv.writeHelp'))),
    h('div', { class: 'card' },
      h('h2', {}, icon('facebook'), 'Facebook'),
      field(t('admin.rv.facebook'), textIn(rv.facebook, (v) => { rv.facebook = v.trim(); mark(); }, { type: 'url', placeholder: 'https://www.facebook.com/yourshop' }), t('admin.rv.facebookHelp'))),
    h('div', { class: 'card' },
      h('h2', {}, icon('star'), t('admin.rv.featured')),
      h('p', { class: 'help' }, t('admin.rv.featuredHelp')),
      langBar(function () { translateObjects(featured.map((r) => [r, 'text']), P, this); }),
      featured.map((r, i) => {
        const rating = h('select', {}, [5, 4, 3, 2, 1].map((n) => h('option', { value: n, selected: Number(r.rating) === n }, '★'.repeat(n))));
        rating.addEventListener('change', () => { r.rating = Number(rating.value); mark(); });
        return h('div', { class: 'subcard' },
          h('div', { class: 'cols' }, field(t('admin.rv.name'), textIn(r.name, (v) => { r.name = v; mark(); })), field(t('admin.rv.rating'), rating)),
          langText(t('admin.rv.text'), r, 'text', P, { multiline: true, rows: 3 }),
          h('div', { class: 'cols' },
            field(t('admin.rv.source'), textIn(r.source, (v) => { r.source = v; mark(); }, { placeholder: 'Google' })),
            field(t('admin.rv.link'), textIn(r.url, (v) => { r.url = v.trim(); mark(); }, { type: 'url', placeholder: 'https://' }), t('admin.rv.linkHelp'))),
          r.sample ? check(t('admin.rv.sample'), r.sample, (v) => { if (v) r.sample = true; else delete r.sample; mark(); }) : null,
          h('button', { type: 'button', class: 'btn btn-sm btn-danger', onclick: () => { featured.splice(i, 1); mark(); renderMain(); } }, icon('trash', 'i sm'), t('admin.remove')));
      }),
      h('button', { type: 'button', class: 'btn btn-sm', onclick: () => { featured.push({ name: '', rating: 5, text: {}, source: 'Google', url: '' }); mark(); renderMain(); } }, icon('plus', 'i sm'), t('admin.rv.add'))));
};

V.pages = () => {
  const s = S.settings;
  const P = 'shop/settings.json';
  const po = s.policies || (s.policies = {});
  return h('div', {},
    h('div', { class: 'head' }, h('h1', {}, t('admin.nav.pages'))),
    h('p', { class: 'muted' }, t('admin.pg.intro')),
    langBar(function () { translateObjects([[po, 'shipping'], [po, 'returns'], [po, 'privacy'], [po, 'terms']], P, this); }),
    h('div', { class: 'card' },
      langText(t('admin.pg.shipping'), po, 'shipping', P, { multiline: true, rows: 4, help: t('admin.pg.shippingHelp') }),
      langText(t('admin.pg.returns'), po, 'returns', P, { multiline: true, rows: 4, help: t('admin.pg.defaultHelp') }),
      langText(t('admin.pg.privacy'), po, 'privacy', P, { multiline: true, rows: 5, help: t('admin.pg.defaultHelp') }),
      langText(t('admin.pg.terms'), po, 'terms', P, { multiline: true, rows: 5, help: t('admin.pg.termsHelp') })));
};

V.languages = () => {
  const s = S.settings;
  const P = 'shop/settings.json';
  const mark = () => touch(P);
  const def = defLang();
  const on = new Set(enabledLangs());
  const defSel = h('select', {}, META.langs.map((l) => h('option', { value: l.code, selected: l.code === def }, `${l.native} — ${l.name}`)));
  defSel.addEventListener('change', () => {
    s.language = defSel.value;
    s.languages = [defSel.value, ...enabledLangs().filter((x) => x !== defSel.value)];
    S.editLang = defSel.value;
    mark();
    renderMain();
  });
  return h('div', {},
    h('div', { class: 'head' }, h('h1', {}, t('admin.nav.languages'))),
    h('div', { class: 'card' },
      field(t('admin.lg.default'), defSel, t('admin.lg.defaultHelp'))),
    h('div', { class: 'card' },
      h('h2', {}, icon('language'), t('admin.lg.enabled', { n: on.size })),
      h('p', { class: 'help' }, t('admin.lg.enabledHelp')),
      h('div', { class: 'cols cols3' }, META.langs.map((l) => {
        const box = h('input', { type: 'checkbox', checked: on.has(l.code), disabled: l.code === def });
        box.addEventListener('change', () => {
          const list = enabledLangs().filter((x) => x !== l.code);
          if (box.checked) list.push(l.code);
          s.languages = list;
          mark();
          renderTop();
        });
        return h('label', { class: 'check' }, box, h('span', { lang: l.code, dir: l.dir }, l.native, h('span', { class: 'help' }, ` ${l.name}`)));
      }))));
};

V.translate = () => {
  const langs = META.langs;
  const mine = S.uiLang;
  const sel = (value) => h('select', {}, langs.map((l) => h('option', { value: l.code, selected: l.code === value }, `${l.native} — ${l.name}`)));
  const inA = textIn('', () => {}, { multiline: true, rows: 5, placeholder: t('admin.tr.inHint') });
  const fromA = sel('en');
  const outA = h('div', { class: 'note', hidden: true });
  const inB = textIn('', () => {}, { multiline: true, rows: 5, placeholder: t('admin.tr.replyHint') });
  const toB = sel('en');
  const outB = h('div', { class: 'note', hidden: true });
  const run = async (text, from, to, out, btn) => {
    if (!text.trim()) return;
    if (S.demo) { toast(t('admin.demoNoTranslate'), true); return; }
    btn.disabled = true;
    try {
      const r = await api('/api/translate', { text, from, to });
      out.replaceChildren(h('div', { style: null }, r.text), h('p', {}, h('button', { type: 'button', class: 'btn btn-sm', onclick: async () => { try { await navigator.clipboard.writeText(r.text); toast(t('admin.copied')); } catch { /* ignore */ } } }, icon('copy', 'i sm'), t('admin.copy'))));
      out.hidden = false;
    } catch (e) { toast(e.code === 'no_ai' ? t('admin.noTranslate') : t('admin.translateFailed'), true); }
    btn.disabled = false;
  };
  const btnA = h('button', { type: 'button', class: 'btn btn-primary', onclick: () => run(inA.value, fromA.value, mine, outA, btnA) }, icon('language'), t('admin.tr.toMine', { lang: langInfo(mine).native }));
  const btnB = h('button', { type: 'button', class: 'btn btn-primary', onclick: () => run(inB.value, mine, toB.value, outB, btnB) }, icon('language'), t('admin.tr.translate'));
  return h('div', {},
    h('div', { class: 'head' }, h('h1', {}, t('admin.nav.translate'))),
    h('p', { class: 'muted' }, t('admin.tr.intro')),
    S.config && !S.config.translate ? h('p', { class: 'note warn' }, t('admin.noTranslate')) : null,
    h('div', { class: 'card' }, h('h2', {}, t('admin.tr.customer')), field(t('admin.tr.theirLang'), fromA), field(t('admin.tr.message'), inA), btnA, outA),
    h('div', { class: 'card' }, h('h2', {}, t('admin.tr.reply')), field(t('admin.tr.message'), inB), field(t('admin.tr.toLang'), toB), btnB, outB));
};

// ---------------------------------------------------------------- wholesale quotes
// A quote is a file, shop/quotes/<id>.json; its random id is part of the
// quote link. In a public repository anyone can list the quote files, so they
// hold only the buyer's name, company and country, never an email, phone or
// address, and the admin advises a private repository.
const isoToday = () => new Date().toISOString().slice(0, 10);
const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const copyText = (v) => (v && typeof v === 'object' ? { ...v } : v || '');
const quoteLink = (q) => `${(S.demo ? location.origin : S.settings.url || location.origin).replace(/\/+$/, '')}/q/${q.id}/`;
const unitWord = (unit) => unitName({ [S.uiLang]: STR._units, en: EN._units }, S.uiLang, unit);
const regionList = () => {
  let names;
  try { names = new Intl.DisplayNames([S.uiLang], { type: 'region' }); } catch { names = { of: (c) => c }; }
  return COUNTRIES.map((c) => [c, names.of(c) || c]).sort((a, b) => a[1].localeCompare(b[1], S.uiLang));
};
function selectIn(options, value, onChange, attrs = {}) {
  const el = h('select', attrs, options.map(([v, label]) => h('option', { value: v, selected: String(v) === String(value ?? '') }, label)));
  el.addEventListener('change', () => onChange(el.value, el));
  return el;
}
const numVal = (v) => (v === '' || v == null ? 0 : Number(v));

// The unit price of a product line: the volume price for tierQty (the
// product's quantity over all its lines, as in the cart) or the normal price,
// plus the chosen options.
function productPrice(d, tierQty, opt = []) {
  const w = d.wholesale;
  const tier = w ? tierFor((w.tiers || []).map((x) => ({ min: Number(x.min), price: Number(x.price) })), tierQty) : null;
  let price = Number(tier ? tier.price : d.price) || 0;
  (d.options || []).forEach((o, i) => { const v = (o.values || [])[opt[i]]; if (v) price += Number(v.price) || 0; });
  return Math.round(price * 1e4) / 1e4;
}
// "Colour: Green" in every shop language, from the product's option names.
function optionsText(d, opt = []) {
  const chosen = (d.options || []).map((o, i) => [o, (o.values || [])[opt[i]]]).filter(([, v]) => v);
  if (!chosen.length) return '';
  return Object.fromEntries(enabledLangs().map((l) => [l, chosen.map(([o, v]) => `${getL(o.name, l, true)}: ${getL(v.name, l, true)}`).join(', ')]));
}
// The options chosen for a quote line (not saved; the line keeps their names).
const ITEM_OPT = new WeakMap();
function itemFromProduct(p, qty, opt = [], tierQty = qty) {
  const w = p.data.wholesale;
  const it = { product: p.id, name: copyText(p.data.name), options: optionsText(p.data, opt), qty, unit: w && UNITS.includes(w.unit) ? w.unit : 'piece', price: productPrice(p.data, tierQty, opt), hs: '' };
  ITEM_OPT.set(it, opt);
  return it;
}

function newQuote(pre = {}) {
  const s = S.settings;
  const id = quoteId();
  const today = isoToday();
  const data = {
    id,
    ref: `Q-${orderRef()}`,
    created: today,
    currency: s.currency || 'USD',
    lang: pre.lang || defLang(),
    buyer: { name: '', company: '', country: '', ...(pre.buyer || {}) },
    items: pre.items || [],
    samples: pre.samples || [],
    shipping: { price: 0, method: '', incoterm: pre.incoterm || '', weight: null, boxes: 0, boxSize: null },
    discount: 0,
    deposit: 30,
    leadTime: pre.leadTime || null,
    validUntil: addDays(today, 30),
    origin: (s.wholesale && s.wholesale.origin) || s.country || '',
    terms: {},
    status: 'draft',
    paid: { deposit: null, balance: null, full: null },
    timeline: [],
  };
  const q = { id, path: `shop/quotes/${id}.json`, data, isNew: true, deleted: false };
  S.quotes.unshift(q);
  touch(q.path);
  return q;
}

// /admin/#rfq=… from a quote request notification: a new quote with the
// products, quantities and options the buyer asked for.
function openRfq(code) {
  let r;
  try { r = JSON.parse(fromBase64Url(code)); } catch { toast(t('admin.quote.rfqBad'), true); history.replaceState(null, '', '#quotes'); return; }
  if (!r || typeof r !== 'object') return;
  const find = (id) => S.products.find((p) => !p.deleted && p.id === String(id));
  const items = [];
  const samples = [];
  let leadTime = null;
  const rows = (Array.isArray(r.items) ? r.items.slice(0, MAX_RFQ_ROWS) : [])
    .map((it) => ({ p: find(it && it.id), qty: Math.min(MAX_RFQ_QTY, Math.max(1, Math.trunc(Number(it && it.qty)) || 1)), opt: Array.isArray(it && it.opt) ? it.opt.map(Number) : [] }))
    .filter((x) => x.p);
  // Volume prices count a product over all its lines (6 green + 6 blue reach "from 10").
  const perProduct = new Map();
  for (const x of rows) perProduct.set(x.p.id, (perProduct.get(x.p.id) || 0) + x.qty);
  for (const { p, qty, opt } of rows) {
    items.push(itemFromProduct(p, qty, opt, perProduct.get(p.id)));
    const w = p.data.wholesale;
    if (w && Array.isArray(w.leadTime) && !leadTime) leadTime = [Number(w.leadTime[0]), w.leadTime[1]];
    if (r.sample && w && w.sample != null && w.sample !== '' && !samples.some((x) => x.product === p.id)) samples.push({ product: p.id, name: copyText(p.data.name), qty: 1, price: Number(w.sample) || 0 });
  }
  const b = r.buyer && typeof r.buyer === 'object' ? r.buyer : {};
  const q = newQuote({
    lang: META.langs.some((l) => l.code === r.lang) ? r.lang : defLang(),
    buyer: { name: String(b.name || '').slice(0, 100), company: String(b.company || '').slice(0, 100), country: /^[A-Z]{2}$/.test(b.country || '') ? b.country : '' },
    items,
    samples,
    incoterm: INCOTERMS.includes(r.terms) ? r.terms : '',
    leadTime,
  });
  S.rfqNotes[q.id] = {
    ref: String(r.ref || '').slice(0, 20),
    notes: String(r.notes || '').slice(0, 1000),
    date: isDay(r.date) ? r.date : '',
    custom: (Array.isArray(r.custom) ? r.custom : []).filter((c) => CUSTOM.includes(c)),
    sample: !!r.sample,
  };
  S.view = 'quotes';
  S.editing = null;
  S.editingQuote = q;
  history.replaceState(null, '', '#quotes');
  toast(t('admin.quote.fromRequest', { ref: S.rfqNotes[q.id].ref || q.data.ref }));
}

// Problems that would stop the build (the same checks as src/lib/data.js,
// from src/shared/order.js); checked on Done and before publishing.
function quoteProblem(q) {
  const d = q.data;
  const lines = [...(d.items || []), ...(d.samples || [])];
  if (lines.some((it) => Number.isInteger(Number(it.qty)) && Number(it.qty) > MAX_RFQ_QTY)) return t('admin.quote.qtyMax', { ref: d.ref, max: maxText() });
  if (lines.some((it) => !(getL(it.name, defLang(), true) || it.product) || !quoteQtyOk(it.qty) || !amountOk(it.price))) return t('admin.quote.problem', { ref: d.ref });
  if (!optionalAmountOk(d.discount) || !optionalAmountOk(d.shipping && d.shipping.price)) return t('admin.quote.amountBad', { ref: d.ref });
  return '';
}
// Empty optional values are left out of the file.
function cleanQuote(d) {
  const o = JSON.parse(JSON.stringify(d));
  const empty = (v) => v === '' || (v && typeof v === 'object' && !Array.isArray(v) && !Object.values(v).some(Boolean));
  for (const it of [...(o.items || []), ...(o.samples || [])]) for (const k of Object.keys(it)) if (k !== 'product' && empty(it[k])) delete it[k];
  for (const e of o.timeline || []) { if (!e.tracking) delete e.tracking; if (!e.photos || !e.photos.length) delete e.photos; if (empty(e.note)) e.note = {}; }
  if (empty(o.terms)) o.terms = {};
  if (o.depositAmount == null || o.depositAmount === '') delete o.depositAmount;
  return o;
}

const STATUS_CLASS = { draft: '', sent: 'amber', accepted: 'amber', deposit: 'green', production: 'green', ready: 'green', shipped: 'green', delivered: 'green', canceled: 'red' };

V.quotes = () => {
  const list = S.quotes.filter((q) => !q.deleted);
  return h('div', {},
    h('div', { class: 'head' }, h('h1', {}, t('admin.nav.quotes')), h('button', { type: 'button', class: 'btn btn-primary', onclick: () => { S.editingQuote = newQuote(); renderMain(); window.scrollTo(0, 0); } }, icon('plus'), t('admin.quote.new'))),
    !(S.settings.wholesale && S.settings.wholesale.enabled) ? h('p', { class: 'note warn' }, t('admin.ws.off'), ' ', h('a', { href: '#shop' }, t('admin.nav.shop'))) : null,
    h('div', { class: 'card' }, list.length ? h('ul', { class: 'list' }, list.map((q) => {
      const d = q.data;
      const cur = d.currency || S.settings.currency || 'USD';
      const total = quoteTotals(d, cur).total;
      return h('li', { class: 'item' },
        h('div', { class: 'grow' },
          h('div', { class: 't' }, d.ref || q.id, h('span', { class: `badge ${STATUS_CLASS[d.status] || ''}` }, t(`quote.status.${d.status || 'draft'}`)), q.isNew ? h('span', { class: 'badge green' }, t('admin.new')) : null),
          h('div', { class: 'help' }, [d.buyer && (d.buyer.company || d.buyer.name), Number.isFinite(total) ? formatMoney(total, cur, S.uiLang) : '—', d.created].filter(Boolean).join(' · '))),
        h('button', { type: 'button', class: 'btn btn-sm', onclick: () => { S.editingQuote = q; renderMain(); window.scrollTo(0, 0); } }, icon('pencil', 'i sm'), t('admin.edit')));
    })) : h('p', { class: 'empty' }, t('admin.quote.none'))));
};

// Texts in the buyer's language for the "send by chat" buttons.
const LANG_CACHE = new Map();
async function langStrings(code) {
  if (code === S.uiLang) return STR;
  if (!LANG_CACHE.has(code)) LANG_CACHE.set(code, fetch(`/locales/${code}.json`).then((r) => (r.ok ? r.json() : {})).catch(() => ({})));
  return LANG_CACHE.get(code);
}

function quoteEditor(q) {
  const d = q.data;
  const P = q.path;
  const mark = () => touch(P);
  const cur = d.currency || S.settings.currency || 'USD';
  const def = defLang();
  d.buyer = d.buyer && typeof d.buyer === 'object' ? d.buyer : {};
  d.items = Array.isArray(d.items) ? d.items : [];
  d.samples = Array.isArray(d.samples) ? d.samples : [];
  d.shipping = d.shipping && typeof d.shipping === 'object' ? d.shipping : {};
  d.paid = d.paid && typeof d.paid === 'object' ? d.paid : {};
  d.timeline = Array.isArray(d.timeline) ? d.timeline : [];
  if (!d.terms || typeof d.terms !== 'object') d.terms = d.terms ? { [def]: d.terms } : {};
  const buyerLang = () => d.lang || def;
  const langs = () => [...new Set([def, buyerLang()])];
  const products = S.products.filter((p) => !p.deleted);
  const prodOpts = [['', t('admin.quote.other')], ...products.map((p) => [p.id, getL(p.data.name, S.uiLang, false) || getL(p.data.name, def, true) || p.id])];
  const money = (minor) => (Number.isFinite(minor) ? formatMoney(minor, cur, S.uiLang) : '—');

  // Totals update while typing, without redrawing the form.
  const totalsBox = h('dl', { class: 'sum' });
  const lineEls = new Map();
  function updateTotals() {
    const tt = quoteTotals(d, cur);
    const row = (label, value, cls) => h('div', { class: cls || null }, h('dt', {}, label), h('dd', {}, value));
    totalsBox.replaceChildren(...[
      row(t('quote.items'), money(tt.items)),
      d.samples.length ? row(t('quote.samples'), money(tt.samples)) : null,
      tt.discount ? row(t('quote.discount'), `−${money(tt.discount)}`) : null,
      row(t('cart.shipping'), money(tt.shipping)),
      row(t('cart.total'), money(tt.total), 'sum-total'),
      isSplit(d) ? row(t('quote.part.deposit', { pct: (() => { try { return new Intl.NumberFormat(S.uiLang).format(d.deposit); } catch { return String(d.deposit); } })() }), money(tt.deposit)) : null,
      isSplit(d) ? row(t('quote.part.balance'), money(tt.balance)) : null,
    ].filter(Boolean));
    for (const [it, el] of lineEls) el.textContent = t('admin.quote.line', { amount: money(lineMinor(it.price, it.qty, cur)) });
  }

  // A text in the seller's and the buyer's language, with the translator.
  function bilingual(label, obj, key, opt = {}) {
    if (!obj[key] || typeof obj[key] !== 'object') obj[key] = obj[key] ? { [def]: obj[key] } : {};
    const fields = langs().map((code) => {
      const info = langInfo(code);
      const el = textIn(obj[key][code] || '', (v) => { if (v) obj[key][code] = v; else delete obj[key][code]; mark(); }, { ...opt, dir: info.dir });
      el.lang = code;
      return field(`${label} · ${info.native}`, el, code === def ? opt.help : null);
    });
    const other = buyerLang();
    const tr = other !== def && S.config && S.config.translate && !S.demo
      ? h('button', { type: 'button', class: 'btn btn-sm', onclick: async function () {
        const src = obj[key][def];
        if (!src) return;
        this.disabled = true;
        try { const out = await translateTexts([src], def, other); if (out) { obj[key][other] = out[0]; mark(); renderMain(); } } catch (e) { toast(e.code === 'auth' || e.code === 'no_repo' ? t('admin.translateAuth') : t('admin.translateFailed'), true); }
        this.disabled = false;
      } }, icon('language', 'i sm'), t('admin.quote.translate', { lang: langInfo(other).native }))
      : null;
    return h('div', { class: 'stack-sm' }, fields, tr);
  }

  // Product lines follow the volume price while their price was not typed by
  // hand. Like the cart, the volume price counts a product over all its lines.
  const priceEls = new Map();
  const productQty = (id) => d.items.reduce((sum, x) => sum + (x.product === id ? Math.max(0, Math.trunc(Number(x.qty)) || 0) : 0), 0);
  function retier(p, change) {
    const follow = d.items.filter((x) => x.product === p.id && Number(x.price) === productPrice(p.data, productQty(p.id), ITEM_OPT.get(x) || []));
    change();
    const total = productQty(p.id);
    for (const x of follow) {
      if (!d.items.includes(x) || x.product !== p.id) continue;
      x.price = productPrice(p.data, total, ITEM_OPT.get(x) || []);
      const el = priceEls.get(x);
      if (el) el.value = String(x.price);
    }
  }
  const qty = (it, kind) => textIn(it.qty ?? 1, (v) => {
    const set = () => { it.qty = Math.max(0, Math.trunc(Number(v)) || 0); };
    const p = kind === 'items' && products.find((x) => x.id === it.product);
    if (p) retier(p, set); else set();
    mark(); updateTotals();
  }, { type: 'number', min: 1, step: 1, inputmode: 'numeric' });
  const price = (it) => { const el = textIn(it.price ?? 0, (v) => { it.price = v === '' ? '' : Number(v); mark(); updateTotals(); }, { type: 'number', min: 0, step: 'any', inputmode: 'decimal' }); el.dataset.price = '1'; priceEls.set(it, el); return el; };

  const itemCard = (it, i, list, kind) => {
    const p = products.find((x) => x.id === it.product);
    const line = h('p', { class: 'help line-total' });
    lineEls.set(it, line);
    const pick = selectIn(prodOpts, it.product || '', (v) => {
      const np = products.find((x) => x.id === v);
      const was = kind === 'items' && products.find((x) => x.id === it.product);
      const change = () => {
        if (np && kind === 'items') {
          const n2 = Number(it.qty) || (np.data.wholesale && Number(np.data.wholesale.moq)) || 1;
          Object.assign(it, itemFromProduct(np, n2, [], productQty(np.id) + n2), { hs: it.hs || '' });
        } else if (np) Object.assign(it, { product: np.id, name: copyText(np.data.name), qty: Number(it.qty) || 1, price: Number(np.data.wholesale && np.data.wholesale.sample) || Number(np.data.price) || 0 });
        else it.product = '';
      };
      // The lines of the product it was and of the product it becomes change their total.
      if (was) retier(was, () => (np && kind === 'items' ? retier(np, change) : change()));
      else if (np && kind === 'items') retier(np, change);
      else change();
      mark(); renderMain();
    }, { 'aria-label': t('admin.quote.product') });
    return h('div', { class: 'subcard' },
      h('div', { class: 'row' }, h('div', { class: 'grow' }, field(t('admin.quote.product'), pick)),
        h('button', { type: 'button', class: 'btn btn-sm btn-icon btn-ghost btn-danger', 'aria-label': t('admin.remove'), onclick: () => { const drop = () => list.splice(i, 1); if (p && kind === 'items') retier(p, drop); else drop(); mark(); renderMain(); } }, icon('trash', 'i sm'))),
      p ? h('p', { class: 'help' }, getL(it.name, def, true)) : bilingual(t('admin.quote.name'), it, 'name', { max: 200 }),
      kind === 'items' ? bilingual(t('admin.quote.options'), it, 'options', { max: 200, placeholder: t('admin.quote.optionsHint') }) : null,
      h('div', { class: 'mini' },
        field(t('admin.quote.qty'), qty(it, kind)),
        kind === 'items' ? field(t('admin.quote.unit'), selectIn(UNITS.map((u) => [u, unitWord(u)]), it.unit || 'piece', (v) => { it.unit = v; mark(); })) : null,
        field(t('admin.quote.price', { cur }), price(it)),
        kind === 'items' ? field(t('admin.quote.hs'), textIn(it.hs || '', (v) => { it.hs = v.replace(/[^\d.\s]/g, '').slice(0, 20); mark(); }, { placeholder: '0000.00', inputmode: 'decimal', max: 20 })) : null),
      line);
  };

  const n = (v) => (v === null || v === undefined ? '' : v);
  const sh = d.shipping;
  // A recorded deposit keeps its amount: if the quote changes later, the
  // balance is the new total minus what the buyer really paid.
  const keepDeposit = () => {
    if (!d.paid.deposit) delete d.depositAmount;
    else if (d.depositAmount == null || d.depositAmount === '') d.depositAmount = fromMinor(quoteTotals({ ...d, depositAmount: null }, cur).deposit, cur);
  };
  const statusSel = selectIn(QUOTE_STATUS.map((x) => [x, t(`quote.status.${x}`)]), d.status || 'draft', (v) => {
    d.status = v;
    const today = isoToday();
    // "Deposit received" fills in the date, and each new step goes on the progress list.
    if (v === 'deposit' && !d.paid.deposit && isSplit(d)) { d.paid.deposit = today; keepDeposit(); }
    const last = d.timeline[d.timeline.length - 1];
    if (v !== 'draft' && (!last || last.step !== v)) d.timeline.push({ date: today, step: v, note: {}, photos: [], tracking: '' });
    mark(); renderMain();
  });
  const dateIn = (value, set) => textIn(value || '', (v) => { set(v || null); mark(); updateTotals(); }, { type: 'date' });
  const req = S.rfqNotes[q.id];
  const link = quoteLink(q);

  // Send the link in the buyer's language.
  const shareBox = h('div', { class: 'row' });
  langStrings(buyerLang()).then((strs) => {
    const text = `${(strs && strs['quote.share']) || EN['quote.share'] || ''}`.replace('{ref}', d.ref);
    const msg = `${text}\n${link}`;
    const enc = encodeURIComponent;
    shareBox.replaceChildren(...[
      navigator.share ? h('button', { type: 'button', class: 'btn btn-sm', onclick: () => navigator.share({ text: msg }).catch(() => {}) }, icon('send', 'i sm'), t('admin.quote.shareMore')) : null,
      h('a', { class: 'btn btn-sm', href: `https://wa.me/?text=${enc(msg)}`, target: '_blank', rel: 'noopener' }, icon('whatsapp', 'i sm'), 'WhatsApp'),
      h('a', { class: 'btn btn-sm', href: `https://t.me/share/url?url=${enc(link)}&text=${enc(text)}`, target: '_blank', rel: 'noopener' }, icon('telegram', 'i sm'), 'Telegram'),
      h('a', { class: 'btn btn-sm', href: `https://line.me/R/share?text=${enc(msg)}`, target: '_blank', rel: 'noopener' }, icon('line', 'i sm'), 'LINE'),
      h('a', { class: 'btn btn-sm', href: `mailto:?subject=${enc(text.replace(/[:：]\s*$/, ''))}&body=${enc(msg)}` }, icon('mail', 'i sm'), t('contact.email')),
      h('button', { type: 'button', class: 'btn btn-sm', onclick: async () => { try { await navigator.clipboard.writeText(msg); toast(t('admin.copied')); } catch { /* ignore */ } } }, icon('copy', 'i sm'), t('admin.quote.copyMessage')),
    ].filter(Boolean));
  });

  const remove = () => {
    if (!confirm(t('admin.quote.confirmDelete'))) return;
    q.deleted = true;
    S.dirty.delete(q.path);
    for (const e of d.timeline) for (const ph of e.photos || []) S.removed.add(ph);
    if (q.isNew) S.quotes = S.quotes.filter((x) => x !== q);
    S.editingQuote = null;
    renderMain();
  };

  const view = h('div', {},
    h('div', { class: 'head' },
      h('button', { type: 'button', class: 'btn btn-ghost', onclick: () => { S.editingQuote = null; renderMain(); } }, icon('arrowLeft'), t('admin.back')),
      h('h1', {}, [d.ref, d.buyer.company || d.buyer.name].filter(Boolean).join(' · '))),
    h('p', { class: 'note warn' }, icon('shield', 'i sm'), ' ', t('admin.quote.privacy')),
    req ? h('div', { class: 'card stack' },
      h('h2', {}, icon('chat'), t('admin.quote.request', { ref: req.ref })),
      req.date ? h('p', {}, t('admin.quote.neededBy', { date: req.date })) : null,
      req.custom.length ? h('p', {}, `${t('rfq.msg.custom')}: ${req.custom.map((c) => t(`ws.custom.${c}`)).join(', ')}`) : null,
      req.sample ? h('p', {}, t('rfq.msg.sample')) : null,
      req.notes ? [h('p', { class: 'help' }, t('admin.quote.requestNotes')), h('div', { class: 'note pre' }, req.notes)] : null) : null,
    h('div', { class: 'card stack' },
      h('h2', {}, icon('send'), t('admin.quote.link')),
      h('div', { class: 'row' }, h('div', { class: 'grow' }, (() => { const el = textIn(link, () => {}, {}); el.readOnly = true; el.addEventListener('focus', () => el.select()); return el; })()),
        h('button', { type: 'button', class: 'btn btn-sm', onclick: async () => { try { await navigator.clipboard.writeText(link); toast(t('admin.copied')); } catch { /* ignore */ } } }, icon('copy', 'i sm'), t('admin.quote.copyLink')),
        h('a', { class: 'btn btn-sm', href: `/q/${q.id}/`, target: '_blank', rel: 'noopener' }, icon('external', 'i sm'), t('admin.quote.open'))),
      h('p', { class: 'help' }, t('admin.quote.openHelp')),
      h('p', {}, h('strong', {}, t('admin.quote.share'))),
      shareBox),
    h('div', { class: 'card' },
      h('h2', {}, icon('store'), t('admin.quote.buyer')),
      h('div', { class: 'cols' },
        field(t('admin.quote.buyerName'), textIn(d.buyer.name || '', (v) => { d.buyer.name = v; mark(); }, { max: 100 })),
        field(t('admin.quote.company'), textIn(d.buyer.company || '', (v) => { d.buyer.company = v; mark(); }, { max: 100 }))),
      h('div', { class: 'cols' },
        field(t('admin.quote.country'), selectIn([['', '—'], ...regionList()], d.buyer.country || '', (v) => { d.buyer.country = v; mark(); })),
        field(t('admin.quote.lang'), selectIn(META.langs.map((l) => [l.code, `${l.native} — ${l.name}`]), buyerLang(), (v) => { d.lang = v; mark(); renderMain(); }), t('admin.quote.langHelp'))),
      h('div', { class: 'cols' },
        field(t('admin.quote.ref'), textIn(d.ref || '', (v) => { d.ref = v.slice(0, 40); mark(); }, { max: 40 })),
        field(t('admin.quote.created'), dateIn(d.created, (v) => { d.created = v || ''; })))),
    h('div', { class: 'card' },
      h('h2', {}, icon('package'), t('admin.quote.items')),
      d.items.map((it, i) => itemCard(it, i, d.items, 'items')),
      h('button', { type: 'button', class: 'btn btn-sm', onclick: () => { d.items.push({ product: '', name: {}, options: '', qty: 1, unit: 'piece', price: 0, hs: '' }); mark(); renderMain(); } }, icon('plus', 'i sm'), t('admin.quote.addItem')),
      h('h3', { class: 'sub-h' }, t('admin.quote.samples')),
      d.samples.map((it, i) => itemCard(it, i, d.samples, 'samples')),
      h('button', { type: 'button', class: 'btn btn-sm', onclick: () => { d.samples.push({ product: '', name: {}, qty: 1, price: 0 }); mark(); renderMain(); } }, icon('plus', 'i sm'), t('admin.quote.addSample'))),
    h('div', { class: 'card' },
      h('h2', {}, icon('truck'), t('admin.quote.shipping')),
      h('div', { class: 'cols cols3' },
        field(t('admin.quote.shipPrice', { cur }), textIn(n(sh.price), (v) => { sh.price = numVal(v); mark(); updateTotals(); }, { type: 'number', min: 0, step: 'any', inputmode: 'decimal' })),
        field(t('admin.quote.method'), selectIn([['', '—'], ...SHIP_METHODS.map((x) => [x, t(`ws.ship.${x}`)])], sh.method || '', (v) => { sh.method = v; mark(); })),
        field(t('admin.quote.incoterm'), selectIn([['', '—'], ...INCOTERMS.map((x) => [x, `${x} — ${t(`ws.terms.${x}`)}`])], sh.incoterm || '', (v) => { sh.incoterm = v; mark(); }))),
      h('div', { class: 'cols cols3' },
        field(t('admin.quote.weight'), (() => {
          const [w, wu] = Array.isArray(sh.weight) ? sh.weight : ['', 'kilogram'];
          const wIn = textIn(n(w), (v) => { sh.weight = v === '' ? null : [Number(v), wuIn.value]; mark(); }, { type: 'number', min: 0, step: 'any', inputmode: 'decimal' });
          const wuIn = selectIn([['kilogram', 'kg'], ['pound', 'lb']], wu, (v) => { if (wIn.value !== '') { sh.weight = [Number(wIn.value), v]; mark(); } });
          return h('div', { class: 'row nowrap' }, h('div', { class: 'grow' }, wIn), wuIn);
        })()),
        field(t('admin.quote.boxes'), textIn(sh.boxes || '', (v) => { sh.boxes = Math.max(0, Math.trunc(Number(v)) || 0); mark(); }, { type: 'number', min: 0, step: 1, inputmode: 'numeric' })),
        field(t('admin.quote.boxSize'), (() => {
          const b = Array.isArray(sh.boxSize) ? sh.boxSize : ['', '', '', 'centimeter'];
          const ins = [0, 1, 2].map((k) => textIn(n(b[k]), () => save(), { type: 'number', min: 0, step: 'any', inputmode: 'decimal' }));
          const unitIn = selectIn([['centimeter', 'cm'], ['inch', 'in']], b[3] || 'centimeter', () => save());
          function save() { const v = ins.map((x) => Number(x.value)); sh.boxSize = v.every((x) => x > 0) ? [...v, unitIn.value] : null; mark(); }
          return h('div', { class: 'row nowrap box3' }, ins, unitIn);
        })()))),
    h('div', { class: 'card' },
      h('h2', {}, icon('card'), t('admin.quote.money')),
      h('div', { class: 'cols cols3' },
        field(t('admin.quote.discount', { cur }), textIn(d.discount || '', (v) => { d.discount = numVal(v); mark(); updateTotals(); }, { type: 'number', min: 0, step: 'any', inputmode: 'decimal' })),
        // Once a deposit is received its percentage stays; clear the date to change it.
        field(t('admin.quote.deposit'), (() => { const el = textIn(n(d.deposit), (v) => { d.deposit = Math.min(100, Math.max(0, numVal(v))); mark(); updateTotals(); }, { type: 'number', min: 0, max: 100, step: 1, inputmode: 'numeric' }); el.disabled = !!(d.paid.deposit && isSplit(d)); return el; })(), d.paid.deposit && isSplit(d) ? t('admin.quote.depositLocked') : t('admin.quote.depositHelp')),
        field(t('admin.quote.validUntil'), dateIn(d.validUntil, (v) => { d.validUntil = v || ''; }))),
      h('div', { class: 'cols' },
        field(t('admin.quote.leadTime'), periodInput(d.leadTime, (v) => { d.leadTime = v; mark(); }, false)),
        field(t('admin.quote.origin'), selectIn([['', '—'], ...regionList()], d.origin || '', (v) => { d.origin = v; mark(); }))),
      h('h3', { class: 'sub-h' }, t('admin.quote.totals')),
      totalsBox),
    h('div', { class: 'card' },
      h('h2', {}, icon('pencil'), t('admin.quote.terms')),
      h('p', { class: 'help' }, t('admin.quote.termsHelp')),
      bilingual(t('admin.quote.terms'), d, 'terms', { multiline: true, rows: 5, help: t('admin.mdHelp') })),
    h('div', { class: 'card' },
      h('h2', {}, icon('clock'), t('admin.quote.status')),
      field(t('admin.quote.status'), statusSel, t('admin.quote.statusHelp')),
      h('h3', { class: 'sub-h' }, t('admin.quote.paid')),
      h('p', { class: 'help' }, t('admin.quote.paidHelp')),
      h('div', { class: 'cols cols3' },
        isSplit(d) ? field(t('admin.quote.paidDeposit'), (() => { const el = dateIn(d.paid.deposit, (v) => { d.paid.deposit = v; keepDeposit(); }); el.addEventListener('change', () => renderMain()); return el; })()) : null,
        isSplit(d) && d.paid.deposit ? field(t('admin.quote.depositAmount', { cur }), textIn(d.depositAmount ?? '', (v) => { d.depositAmount = v === '' ? null : Math.max(0, Number(v) || 0); mark(); updateTotals(); }, { type: 'number', min: 0, step: 'any', inputmode: 'decimal' }), t('admin.quote.depositAmountHelp')) : null,
        isSplit(d) ? field(t('admin.quote.paidBalance'), dateIn(d.paid.balance, (v) => { d.paid.balance = v; })) : null,
        field(t('admin.quote.paidFull'), dateIn(d.paid.full, (v) => { d.paid.full = v; })))),
    h('div', { class: 'card' },
      h('h2', {}, icon('photo'), t('admin.quote.timeline')),
      h('p', { class: 'help' }, t('admin.quote.timelineHelp')),
      d.timeline.map((e, i) => {
        e.photos = Array.isArray(e.photos) ? e.photos : [];
        const input = h('input', { type: 'file', accept: 'image/*', multiple: true });
        input.addEventListener('change', async () => {
          for (const f of input.files) {
            try { e.photos.push(await addImage(f, `quotes/${q.id}/photo`)); } catch { toast(t('admin.imageFailed', { name: f.name }), true); }
          }
          mark(); renderMain();
        });
        return h('div', { class: 'subcard' },
          h('div', { class: 'cols cols3' },
            field(t('admin.quote.date'), textIn(e.date || '', (v) => { e.date = v; mark(); }, { type: 'date' })),
            field(t('admin.quote.step'), selectIn([...QUOTE_STATUS, 'update'].map((x) => [x, t(`quote.status.${x}`)]), e.step || 'update', (v) => { e.step = v; mark(); })),
            field(t('admin.quote.tracking'), textIn(e.tracking || '', (v) => { e.tracking = v.slice(0, 80); mark(); }, { max: 80 }))),
          bilingual(t('admin.quote.note'), e, 'note', { multiline: true, rows: 2 }),
          h('div', { class: 'fld' }, h('span', {}, t('admin.quote.photos')), h('div', { class: 'imgs' },
            e.photos.map((src, k) => h('div', { class: 'img' }, imgEl(src), h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn btn-sm btn-icon btn-ghost btn-danger', 'aria-label': t('admin.remove'), onclick: () => { e.photos.splice(k, 1); S.removed.add(src); mark(); renderMain(); } }, icon('trash', 'i sm'))))),
            h('label', { class: 'upload' }, icon('upload'), t('admin.addPhotos'), input))),
          h('button', { type: 'button', class: 'btn btn-sm btn-danger', onclick: () => { for (const ph of e.photos) S.removed.add(ph); d.timeline.splice(i, 1); mark(); renderMain(); } }, icon('trash', 'i sm'), t('admin.remove')));
      }),
      h('button', { type: 'button', class: 'btn btn-sm', onclick: () => { d.timeline.push({ date: isoToday(), step: 'update', note: {}, photos: [], tracking: '' }); mark(); renderMain(); } }, icon('plus', 'i sm'), t('admin.quote.addEntry'))),
    h('div', { class: 'row' },
      h('button', { type: 'button', class: 'btn btn-primary', onclick: () => { const pr = quoteProblem(q); if (pr) { toast(pr, true); return; } S.editingQuote = null; renderMain(); } }, icon('check'), t('admin.p.done')),
      h('button', { type: 'button', class: 'btn btn-danger', onclick: remove }, icon('trash'), t('admin.quote.delete')),
      h('span', { class: 'help' }, t('admin.p.doneHelp'))));
  updateTotals();
  return view;
}

// ---------------------------------------------------------------- publishing
function referenced(path) {
  const rel = path.replace(/^shop\//, '').replace(/\.sm(\.\w+)$/, '$1');
  const s = S.settings;
  if ([s.logo, s.cover, s.payments && s.payments.bank && s.payments.bank.qr].includes(rel)) return true;
  if (S.quotes.some((q) => !q.deleted && (q.data.timeline || []).some((e) => (e.photos || []).includes(rel)))) return true;
  return S.products.some((p) => !p.deleted && (p.data.images || []).includes(rel));
}

async function publish() {
  if (S.demo) { toast(t('admin.demoNoSave')); return; }
  if (S.publishing) return;
  const s = S.settings;
  if (!s.url && location.protocol === 'https:') { s.url = location.origin; S.dirty.add('shop/settings.json'); }
  if (META.build.repo !== S.repo && s.repo !== S.repo) { s.repo = S.repo; S.dirty.add('shop/settings.json'); }
  // Volume prices or a quote the build cannot read would stop the shop from updating.
  for (const p of S.products) {
    const problem = !p.deleted && S.dirty.has(p.path) ? productProblem(p) : '';
    if (problem) { toast(problem, true); S.view = 'products'; S.editingQuote = null; S.editing = p; renderMain(); return; }
  }
  for (const q of S.quotes) {
    const problem = !q.deleted && S.dirty.has(q.path) ? quoteProblem(q) : '';
    if (problem) { toast(problem, true); S.view = 'quotes'; S.editing = null; S.editingQuote = q; renderMain(); return; }
  }
  const changes = [];
  if (S.dirty.has('shop/settings.json')) changes.push({ path: 'shop/settings.json', content: fmtJson(s) });
  for (const p of S.products) {
    if (p.deleted) { if (!p.isNew && S.tree.has(p.path)) changes.push({ path: p.path, delete: true }); continue; }
    if (S.dirty.has(p.path)) { delete p.data.__new; changes.push({ path: p.path, content: fmtJson(p.data) }); }
  }
  for (const q of S.quotes) {
    if (q.deleted) { if (!q.isNew && S.tree.has(q.path)) changes.push({ path: q.path, delete: true }); continue; }
    if (S.dirty.has(q.path)) changes.push({ path: q.path, content: fmtJson(cleanQuote(q.data)) });
  }
  for (const [path, blob] of Object.entries(S.uploads)) if (referenced(path)) changes.push({ path, blob });
  for (const rel of S.removed) {
    for (const path of [`shop/${rel}`, `shop/${rel.replace(/(\.\w+)$/, '.sm$1')}`]) {
      if (S.tree.has(path) && !referenced(path) && !changes.some((c) => c.path === path)) changes.push({ path, delete: true });
    }
  }
  if (!changes.length) { S.dirty.clear(); renderTop(); return; }
  S.publishing = true;
  renderTop();
  try {
    const sha = await commitFiles(changes, `Update shop from the admin (${changes.length} file${changes.length > 1 ? 's' : ''})`);
    for (const c of changes) { if (c.delete) S.tree.delete(c.path); else S.tree.add(c.path); }
    for (const p of S.products) p.isNew = false;
    S.products = S.products.filter((p) => !p.deleted);
    for (const q of S.quotes) q.isNew = false;
    S.quotes = S.quotes.filter((q) => !q.deleted);
    S.dirty.clear();
    S.uploads = {};
    S.removed.clear();
    S.pending = sha.slice(0, 12);
    toast(t('admin.published'));
    waitForBuild(S.pending);
  } catch (e) {
    toast(e.status === 409 || e.status === 422 ? t('admin.publishConflict') : `${t('admin.publishFailed')} (${e.message})`, true);
  }
  S.publishing = false;
  renderTop();
  renderMain();
}

async function waitForBuild(id) {
  const started = Date.now();
  while (S.pending === id && Date.now() - started < 8 * 60 * 1000) {
    await new Promise((r) => setTimeout(r, 10000));
    try {
      const r = await fetch(`/data/shop.json?v=${Date.now()}`, { cache: 'no-store' });
      const j = await r.json();
      if (j.build === id) {
        S.pending = '';
        toast(t('admin.live'));
        await loadConfig();
        renderTop();
        if (S.view === 'home' && !S.editing) renderMain();
        return;
      }
    } catch { /* keep waiting */ }
  }
  if (S.pending === id) { S.pending = ''; toast(t('admin.buildSlow'), true); renderTop(); }
}

async function checkLatest() {
  try {
    const r = await fetch(`${GH}/repos/${META.upstream}/releases/latest`);
    if (r.ok) S.latest = String((await r.json()).tag_name || '').replace(/^v/, '') || null;
  } catch { /* offline */ }
}

// ---------------------------------------------------------------- boot
(async function boot() {
  await loadAdminLang(guessLang());
  S.repo = keep.get('nb-admin-repo') || META.build.repo || '';
  const token = keep.get('nb-admin-token');
  if (token && S.repo) {
    S.token = token;
    try { await loadFromGitHub(); S.ready = true; startMain(); return; } catch (e) { S.token = ''; renderLogin(loginError(e)); return; }
  }
  renderLogin();
})();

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
const isDirty = () => S.dirty.size > 0 || S.products.some((p) => p.deleted && !p.isNew);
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
  const files = tree.tree.filter((x) => x.type === 'blob' && (x.path === 'shop/settings.json' || /^shop\/products\/[^/]+\.json$/.test(x.path)));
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
function startMain() {
  app.className = '';
  app.removeAttribute('aria-busy');
  topEl = h('header', { class: 'top' });
  mainEl = h('main', { class: 'main', id: 'main' });
  const side = h('nav', { class: 'side', 'aria-label': t('admin.title') });
  app.replaceChildren(topEl, h('div', { class: 'layout' }, side, mainEl));
  const hash = location.hash.slice(1);
  if (VIEWS.some((v) => v[0] === hash)) S.view = hash;
  renderSide(side);
  renderTop();
  renderMain();
  loadConfig();
  checkLatest();
  window.addEventListener('hashchange', () => {
    const v = location.hash.slice(1);
    if (VIEWS.some((x) => x[0] === v)) { S.view = v; S.editing = null; renderSide(side); renderMain(); }
  });
}
function renderSide(side) {
  side.replaceChildren(...VIEWS.map(([id, ic, key]) => h('a', { href: `#${id}`, 'aria-current': S.view === id ? 'page' : null }, icon(ic), t(key))));
}
function renderTop() {
  if (!topEl) return;
  const n = S.dirty.size + S.products.filter((p) => p.deleted && !p.isNew).length;
  const langSel = h('select', { 'aria-label': 'Language', class: 'btn btn-sm' }, META.langs.map((l) => h('option', { value: l.code, selected: l.code === S.uiLang }, l.native)));
  langSel.addEventListener('change', async () => { await loadAdminLang(langSel.value); startMain(); });
  topEl.replaceChildren(
    h('a', { class: 'shop grow', href: '/', target: '_blank', rel: 'noopener', title: t('admin.viewShop') }, S.settings.name || META.shop.name, ' ', icon('external', 'i sm')),
    S.demo ? h('span', { class: 'badge amber' }, t('admin.demoMode')) : null,
    h('span', { class: `state hide-sm${n ? ' dirty' : ''}` }, S.publishing ? t('admin.publishing') : n ? t('admin.unsaved', { n }) : S.pending ? t('admin.waitingBuild') : t('admin.allSaved')),
    h('button', { type: 'button', class: 'btn btn-primary', disabled: !n || S.publishing, onclick: publish }, icon('cloudUpload'), h('span', {}, t('admin.publish'))),
    langSel,
    h('button', { type: 'button', class: 'btn btn-icon', title: t('admin.signOut'), 'aria-label': t('admin.signOut'), onclick: signOut }, icon('logout')));
}
function signOut() {
  if (isDirty() && !S.demo && !confirm(t('admin.confirmDiscard'))) return;
  keep.del('nb-admin-token');
  S.token = ''; S.ready = false; S.demo = false; S.dirty.clear();
  renderLogin();
}
function renderMain() {
  if (!mainEl) return;
  const view = S.editing ? productEditor(S.editing) : (V[S.view] || V.home)();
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
          h('div', { class: 't' }, name, p.data.soldOut ? h('span', { class: 'badge red' }, t('admin.soldOut')) : null, p.data.hidden ? h('span', { class: 'badge' }, t('admin.hidden')) : null, p.isNew ? h('span', { class: 'badge green' }, t('admin.new')) : null),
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

  const textItems = () => [[d, 'name'], [d, 'description'], ...opts.flatMap((o) => [[o, 'name'], ...o.values.map((v) => [v, 'name'])])];

  const save = () => {
    if (!getL(d.name, defLang(), true)) { toast(t('admin.p.needName'), true); return; }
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
    h('div', { class: 'card' },
      check(t('admin.soldOut'), d.soldOut, (v) => { if (v) d.soldOut = true; else delete d.soldOut; mark(); }),
      check(t('admin.p.needsShipping'), d.shipping !== false, (v) => { if (v) delete d.shipping; else d.shipping = false; mark(); }, t('admin.p.needsShippingHelp')),
      check(t('admin.p.hide'), d.hidden, (v) => { if (v) d.hidden = true; else delete d.hidden; mark(); }, t('admin.p.hideHelp'))),
    h('div', { class: 'row', style: null },
      h('button', { type: 'button', class: 'btn btn-primary', onclick: save }, icon('check'), t('admin.p.done')),
      h('button', { type: 'button', class: 'btn btn-danger', onclick: remove }, icon('trash'), t('admin.p.delete')),
      h('span', { class: 'help' }, t('admin.p.doneHelp'))));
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
      } }, icon('plus', 'i sm'), t('admin.s.addCategory')))));
};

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

// ---------------------------------------------------------------- publishing
function referenced(path) {
  const rel = path.replace(/^shop\//, '').replace(/\.sm(\.\w+)$/, '$1');
  const s = S.settings;
  if ([s.logo, s.cover, s.payments && s.payments.bank && s.payments.bank.qr].includes(rel)) return true;
  return S.products.some((p) => !p.deleted && (p.data.images || []).includes(rel));
}

async function publish() {
  if (S.demo) { toast(t('admin.demoNoSave')); return; }
  if (S.publishing) return;
  const s = S.settings;
  if (!s.url && location.protocol === 'https:') { s.url = location.origin; S.dirty.add('shop/settings.json'); }
  if (META.build.repo !== S.repo && s.repo !== S.repo) { s.repo = S.repo; S.dirty.add('shop/settings.json'); }
  const changes = [];
  if (S.dirty.has('shop/settings.json')) changes.push({ path: 'shop/settings.json', content: fmtJson(s) });
  for (const p of S.products) {
    if (p.deleted) { if (!p.isNew && S.tree.has(p.path)) changes.push({ path: p.path, delete: true }); continue; }
    if (S.dirty.has(p.path)) { delete p.data.__new; changes.push({ path: p.path, content: fmtJson(p.data) }); }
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

// Language packs live in /locales/<code>.json: a flat object of "key": "text"
// plus "_meta" (names, text direction and the locale codes used by Stripe,
// PayPal and the translator). English is the fallback for missing keys.

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export function loadLocales(dir) {
  const packs = {};
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.json')).sort()) {
    const code = f.slice(0, -5);
    let data;
    try {
      data = JSON.parse(readFileSync(join(dir, f), 'utf8'));
    } catch (e) {
      throw new Error(`locales/${f} is not valid JSON: ${e.message}`);
    }
    const meta = data._meta || {};
    packs[code] = {
      code,
      path: code.toLowerCase(),
      name: meta.name || code,
      native: meta.native || meta.name || code,
      dir: meta.dir === 'rtl' ? 'rtl' : 'ltr',
      stripe: meta.stripe || 'auto',
      paypal: meta.paypal || '',
      ai: meta.ai || '',
      og: meta.og || '',
      strings: data,
    };
  }
  if (!packs.en) throw new Error('locales/en.json is missing. English is the fallback language.');
  return packs;
}

// t(packs, 'ko', 'cart.total', { amount: '$5' })
export function translator(packs, code) {
  const pack = packs[code] || packs.en;
  const en = packs.en.strings;
  return (key, vars) => {
    let s = pack.strings[key];
    if (typeof s !== 'string' || !s) s = en[key];
    if (typeof s !== 'string') s = key;
    if (vars) s = s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
    return s;
  };
}

// Content written by the shop owner can be a plain string or
// { "en": "...", "th": "..." }. Missing languages fall back to the
// shop's default language, then to any filled language.
export function pick(value, lang, fallback) {
  if (value == null) return '';
  if (typeof value === 'string' || typeof value === 'number') return String(value);
  if (typeof value !== 'object') return '';
  if (value[lang]) return String(value[lang]);
  if (fallback && value[fallback]) return String(value[fallback]);
  for (const v of Object.values(value)) if (v) return String(v);
  return '';
}

// True when the owner wrote this text in the language (not a fallback).
export function has(value, lang) {
  if (typeof value === 'string') return true;
  return !!(value && typeof value === 'object' && value[lang]);
}

#!/usr/bin/env node
// Checks every language pack against locales/en.json: same keys, the same
// {placeholders}, no empty texts, a complete "_meta" block, and "_units"
// (wholesale units) with a "{n}" form for every plural category of the language.
//   node scripts/check-locales.mjs          all packs
//   node scripts/check-locales.mjs ko th    only these

import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'locales');
const en = JSON.parse(readFileSync(join(dir, 'en.json'), 'utf8'));
const special = (k) => k === '_meta' || k === '_units';
const keys = Object.keys(en).filter((k) => !special(k));
const unitNames = Object.keys(en._units || {});
const ph = (s) => [...String(s).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(',');
const only = process.argv.slice(2);
let bad = 0;

// Problems in "_units": every unit needs a name and, for each plural category
// of the language (one, few, many, other, …), a form that contains {n}.
function unitProblems(code, units) {
  const out = [];
  let cats = ['other'];
  try { cats = new Intl.PluralRules(code).resolvedOptions().pluralCategories; } catch { /* unknown locale */ }
  for (const u of unitNames) {
    const f = units[u];
    if (!f || typeof f !== 'object') { out.push(`_units.${u} is missing`); continue; }
    if (typeof f.name !== 'string' || !f.name.trim()) out.push(`_units.${u}.name is missing`);
    const noN = cats.filter((c) => typeof f[c] !== 'string' || !f[c].includes('{n}'));
    if (noN.length) out.push(`_units.${u} needs a form with {n} for: ${noN.join(', ')}`);
  }
  return out;
}

const enUnits = en._units ? unitProblems('en', en._units) : ['_units is missing'];
if (enUnits.length) console.log(`✗ en.json\n  - ${enUnits.join('\n  - ')}`);

const files = readdirSync(dir).filter((f) => f.endsWith('.json') && f !== 'en.json' && (!only.length || only.includes(f.slice(0, -5))));
for (const f of files) {
  const code = f.slice(0, -5);
  const problems = [];
  let d;
  try { d = JSON.parse(readFileSync(join(dir, f), 'utf8')); } catch (e) { console.log(`✗ ${f}: invalid JSON (${e.message})`); bad++; continue; }
  const m = d._meta || {};
  for (const k of ['name', 'native', 'dir']) if (!m[k]) problems.push(`_meta.${k} is missing`);
  if (m.dir && !['ltr', 'rtl'].includes(m.dir)) problems.push('_meta.dir must be ltr or rtl');
  const missing = keys.filter((k) => typeof d[k] !== 'string' || !d[k].trim());
  if (d._units === undefined) missing.push('_units');
  if (missing.length) problems.push(`${missing.length} missing or empty: ${missing.slice(0, 8).join(', ')}${missing.length > 8 ? ' …' : ''}`);
  if (d._units !== undefined) {
    if (!d._units || typeof d._units !== 'object' || Array.isArray(d._units)) problems.push('_units must be an object like in en.json');
    else problems.push(...unitProblems(code, d._units));
  }
  const extra = Object.keys(d).filter((k) => !special(k) && !(k in en));
  if (extra.length) problems.push(`${extra.length} unknown keys: ${extra.slice(0, 5).join(', ')}`);
  for (const k of keys) if (typeof d[k] === 'string' && ph(d[k]) !== ph(en[k])) problems.push(`placeholders differ in "${k}": expected {${ph(en[k])}}, got {${ph(d[k])}}`);
  if (problems.length) { bad++; console.log(`✗ ${f}\n  - ${problems.slice(0, 12).join('\n  - ')}`); }
  else console.log(`✓ ${f} (${m.native})`);
}
console.log(`\n${files.length - bad}/${files.length} language packs OK, ${keys.length} texts and ${unitNames.length} units each.`);
process.exit(bad || enUnits.length ? 1 : 0);

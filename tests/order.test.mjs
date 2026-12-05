// Prices, shipping and money formatting (src/shared/order.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { priceOrder, toMinor, fromMinor, paypalValue, formatMoney, unitPrice, decimals, roundMinor, findZone, maxQty, MAX_QTY, MAX_QTY_WHOLESALE, tierFor, lineMinor, quoteTotals, quoteDue, partAmount, unitText, unitName, quoteId, toBase64Url, fromBase64Url, isDay, amountOk, optionalAmountOk, priceOk, quoteQtyOk, tierMinOk } from '../src/shared/order.js';

const shop = {
  currency: 'USD',
  products: {
    mug: { price: 18, options: [], soldOut: false, ship: true },
    board: { price: 36, options: [{ values: [{ price: 0 }, { price: 8 }, { price: 15, soldOut: true }] }], ship: true },
    card: { price: 25, options: [{ values: [{ price: 0 }, { price: 25 }] }], ship: false },
    gone: { price: 5, options: [], soldOut: true },
  },
  shipping: {
    enabled: true,
    zones: [
      { countries: ['TH'], price: 3, freeOver: 50 },
      { countries: ['JP', 'KR'], price: 12 },
      { countries: ['*'], price: 20 },
    ],
    pickup: { enabled: true },
  },
};

test('money in minor units follows currency exponents', () => {
  assert.equal(toMinor(18, 'USD'), 1800);
  assert.equal(toMinor(19.99, 'EUR'), 1999);
  assert.equal(toMinor(1500, 'JPY'), 1500);
  assert.equal(toMinor(25000, 'KRW'), 25000);
  assert.equal(toMinor(1.25, 'KWD'), 1250);
  assert.equal(fromMinor(1999, 'USD'), 19.99);
  assert.equal(paypalValue(150000, 'HUF'), '1500');
  assert.equal(paypalValue(1500, 'JPY'), '1500');
  assert.equal(paypalValue(1999, 'USD'), '19.99');
  assert.ok(Number.isNaN(toMinor(-1, 'USD')));
  assert.match(formatMoney(1800, 'USD', 'en'), /\$18\.00/);
  assert.match(formatMoney(25000, 'KRW', 'ko'), /25,000/);
});

test('HUF, ISK and TWD are counted in hundredths but always whole units', () => {
  assert.deepEqual(['USD', 'JPY', 'KWD', 'HUF', 'ISK', 'TWD'].map(decimals), [2, 0, 3, 0, 0, 0]);
  assert.equal(toMinor(1234.5, 'HUF'), 123500); // 1234.50 Ft → 1235 Ft
  assert.equal(toMinor(10.4, 'ISK'), 1000); // Stripe cannot charge fractions of ISK
  assert.equal(toMinor(99.5, 'TWD'), 10000);
  assert.equal(roundMinor(1050, 'TWD'), 1100);
  assert.equal(roundMinor(1050, 'USD'), 1050);
  // UGX stays zero-decimal: Stripe's currency page lists it as zero-decimal and
  // also as a two-decimal special case, so nothing is changed until that is clear.
  assert.equal(toMinor(5000, 'UGX'), 5000);
  // The cart charges what it shows: whole forints, the same value for PayPal.
  const huf = priceOrder({ currency: 'HUF', products: { mug: { price: 1999.5, options: [{ values: [{ price: 0.4 }] }], ship: true } }, shipping: { enabled: false } }, [{ id: 'mug', qty: 3, opt: [0] }]);
  assert.equal(huf.lines[0].unit, 200000);
  assert.equal(huf.total, 600000);
  assert.equal(paypalValue(huf.lines[0].unit, 'HUF'), '2000');
  assert.doesNotMatch(formatMoney(huf.total, 'HUF', 'hu'), /,\d/);
});

test('totals include option prices and quantities', () => {
  const r = priceOrder(shop, [{ id: 'mug', qty: 2, opt: [] }, { id: 'board', qty: 1, opt: [1] }], { country: 'US' });
  assert.equal(r.subtotal, 1800 * 2 + 4400);
  assert.equal(r.shipping, 2000);
  assert.equal(r.total, 3600 + 4400 + 2000);
  assert.equal(r.errors.length, 0);
});

test('free shipping over the zone threshold, exact country before "*"', () => {
  assert.equal(findZone(shop.shipping.zones, 'kr'), 1);
  assert.equal(findZone(shop.shipping.zones, 'BR'), 2);
  const small = priceOrder(shop, [{ id: 'mug', qty: 1, opt: [] }], { country: 'TH' });
  assert.equal(small.shipping, 300);
  const big = priceOrder(shop, [{ id: 'mug', qty: 3, opt: [] }], { country: 'TH' });
  assert.equal(big.shipping, 0);
});

test('pickup and digital-only orders have no shipping cost', () => {
  assert.equal(priceOrder(shop, [{ id: 'mug', qty: 1, opt: [] }], { country: 'US', pickup: true }).shipping, 0);
  const digital = priceOrder(shop, [{ id: 'card', qty: 1, opt: [1] }], {});
  assert.equal(digital.needsShipping, false);
  assert.equal(digital.total, 5000);
});

test('bad items are rejected, never priced', () => {
  const r = priceOrder(shop, [
    { id: 'gone', qty: 1, opt: [] },
    { id: 'board', qty: 1, opt: [2] },
    { id: 'board', qty: 1, opt: [] },
    { id: 'mug', qty: 0, opt: [] },
    { id: 'mug', qty: 100, opt: [] },
    { id: '__proto__', qty: 1, opt: [] },
    { id: 'nope', qty: 1, opt: [] },
  ], { country: 'US' });
  assert.equal(r.lines.length, 0);
  assert.deepEqual(r.errors.map((e) => e.code), ['soldout', 'options', 'options', 'qty', 'qty', 'gone', 'gone']);
});

test('no zone for the country means not deliverable', () => {
  const s = { ...shop, shipping: { enabled: true, zones: [{ countries: ['TH'], price: 3 }] } };
  const r = priceOrder(s, [{ id: 'mug', qty: 1, opt: [] }], { country: 'US' });
  assert.equal(r.deliverable, false);
});

// ---------------------------------------------------------------- wholesale
const ws = {
  currency: 'USD',
  products: {
    hammock: {
      price: 45, ship: true, wholesale: true, cart: true,
      tiers: [{ min: 50, price: 27 }, { min: 10, price: 32 }],
      options: [{ values: [{ price: 0 }, { price: 3 }] }],
    },
    quoteOnly: { price: 20, ship: true, wholesale: true, cart: false, tiers: [{ min: 10, price: 15 }], options: [] },
    mug: { price: 18, options: [], ship: true },
  },
  shipping: { enabled: false },
};

test('volume prices count one product across its lines, then add option prices', () => {
  const small = priceOrder(ws, [{ id: 'hammock', qty: 6, opt: [0] }, { id: 'hammock', qty: 3, opt: [1] }]);
  assert.deepEqual(small.lines.map((l) => [l.unit, l.tier]), [[4500, undefined], [4800, undefined]]);
  const ten = priceOrder(ws, [{ id: 'hammock', qty: 6, opt: [0] }, { id: 'hammock', qty: 4, opt: [1] }]);
  assert.deepEqual(ten.lines.map((l) => [l.unit, l.total, l.tier]), [[3200, 19200, 10], [3500, 14000, 10]]);
  assert.equal(ten.subtotal, 33200);
  const fifty = priceOrder(ws, [{ id: 'hammock', qty: 50, opt: [1] }, { id: 'mug', qty: 2, opt: [] }]);
  assert.deepEqual(fifty.lines.map((l) => [l.id, l.unit, l.tier]), [['hammock', 3000, 50], ['mug', 1800, undefined]]);
});

test('volume prices work for any product id', () => {
  const s = { ...ws, products: { constructor: { price: 45, ship: true, wholesale: true, tiers: [{ min: 10, price: 32 }], options: [] } } };
  assert.equal(priceOrder(s, [{ id: 'constructor', qty: 10, opt: [] }]).lines[0].unit, 3200);
});

test('"cart": false keeps the normal price in the cart', () => {
  const r = priceOrder(ws, [{ id: 'quoteOnly', qty: 20, opt: [] }]);
  assert.equal(r.lines[0].unit, 2000);
  assert.equal(r.lines[0].tier, undefined);
});

test('wholesale products allow up to 9999 per line, others 99', () => {
  assert.equal(maxQty(ws.products.hammock), MAX_QTY_WHOLESALE);
  assert.equal(maxQty(ws.products.mug), MAX_QTY);
  const r = priceOrder(ws, [{ id: 'hammock', qty: 9999, opt: [0] }, { id: 'hammock', qty: 10000, opt: [0] }, { id: 'mug', qty: 100, opt: [] }]);
  assert.equal(r.lines.length, 1);
  assert.equal(r.lines[0].total, 9999 * 2700);
  assert.deepEqual(r.errors.map((e) => [e.id, e.code]), [['hammock', 'qty'], ['mug', 'qty']]);
  assert.equal(tierFor([{ min: 10, price: 1 }], 9), null);
});

const quote = (extra = {}) => ({
  status: 'sent', deposit: 30, validUntil: '2027-01-31', paid: { deposit: null, balance: null, full: null },
  items: [{ qty: 20, price: 32 }, { qty: 20, price: 1.5 }],
  samples: [{ qty: 1, price: 45 }],
  shipping: { price: 85 }, discount: 10,
  ...extra,
});

test('quote totals in minor units: lines, discount, shipping, deposit and balance', () => {
  const t = quoteTotals(quote(), 'USD');
  assert.deepEqual(t, { items: 67000, samples: 4500, subtotal: 71500, discount: 1000, shipping: 8500, total: 79000, deposit: 23700, balance: 55300 });
  // Deposits are rounded to the smallest unit and the balance is the rest.
  const odd = quoteTotals(quote({ items: [{ qty: 3, price: 33.33 }], samples: [], discount: 0, shipping: { price: 0 }, deposit: 33 }), 'USD');
  assert.equal(odd.total, 9999);
  assert.equal(odd.deposit, 3300); // 3299.67 → 3300
  assert.equal(odd.deposit + odd.balance, odd.total);
});

test('quote totals: sub-cent unit prices and zero-decimal currencies', () => {
  assert.equal(lineMinor(0.035, 10000, 'USD'), 35000);
  assert.equal(lineMinor(0.0349, 3, 'USD'), 10); // 10.47 cents → 10
  assert.equal(lineMinor(12.5, 3, 'JPY'), 38); // 37.5 yen → 38
  const krw = quoteTotals({ items: [{ qty: 7, price: 1999.5 }], samples: [], shipping: { price: 3000 }, discount: 0, deposit: 30 }, 'KRW');
  assert.equal(krw.items, 13997); // 13996.5 → 13997
  assert.equal(krw.total, 16997);
  assert.equal(krw.deposit, 5099); // 5099.1 → 5099
  assert.equal(krw.balance, 11898);
  const jpy = quoteTotals({ items: [{ qty: 1, price: 1001 }], samples: [], deposit: 50 }, 'JPY');
  assert.deepEqual([jpy.deposit, jpy.balance], [501, 500]); // 500.5 → 501
});

test('quote totals in HUF, TWD and ISK: deposits and lines in whole units, as charged', () => {
  const plain = { samples: [], shipping: { price: 0 }, discount: 0, status: 'sent', paid: {} };
  // 30 % of 10 001 Ft is 3000.30 Ft: the deposit is 3000 Ft and the balance 7001 Ft.
  const huf = quoteTotals({ ...plain, items: [{ qty: 1, price: 10001 }], deposit: 30 }, 'HUF');
  assert.deepEqual([huf.total, huf.deposit, huf.balance], [1000100, 300000, 700100]);
  assert.deepEqual([paypalValue(huf.deposit, 'HUF'), paypalValue(huf.balance, 'HUF')], ['3000', '7001']);
  assert.match(formatMoney(huf.deposit, 'HUF', 'hu'), /^3\D?000\s?Ft$/);
  // 50 % of 999 TWD
  const twd = quoteTotals({ ...plain, items: [{ qty: 3, price: 333 }], deposit: 50 }, 'TWD');
  assert.deepEqual([twd.deposit, twd.balance], [50000, 49900]);
  // ISK: a sub-unit line total is rounded once, to whole krónur.
  const isk = quoteTotals({ ...plain, items: [{ qty: 1, price: 1001 }, { qty: 3, price: 0.5 }], deposit: 30 }, 'ISK');
  assert.deepEqual([isk.items, isk.total, isk.deposit, isk.balance], [100300, 100300, 30100, 70200]);
  assert.equal(lineMinor(0.5, 3, 'HUF'), 200);
  assert.equal(lineMinor(0.035, 1000, 'USD'), 3500); // other currencies are unchanged
  // A recorded deposit amount is whole too.
  assert.equal(quoteTotals({ ...plain, items: [{ qty: 1, price: 10001 }], deposit: 30, depositAmount: 3000.3 }, 'HUF').deposit, 300000);
});

test('unit prices keep their extra decimals', () => {
  assert.equal(unitPrice(0.035, 'USD', 'en'), '$0.035');
  assert.equal(unitPrice(12, 'USD', 'en'), '$12.00');
  assert.equal(unitPrice(1250.5, 'JPY', 'en'), '¥1,250.5');
  assert.match(unitPrice(0.5, 'HUF', 'en'), /0\.50/);
});

test('quote totals: a discount never makes the total negative, bad numbers cannot be paid', () => {
  const t = quoteTotals(quote({ discount: 5000 }), 'USD');
  assert.equal(t.discount, t.subtotal);
  assert.equal(t.total, 8500);
  assert.ok(Number.isNaN(quoteTotals(quote({ items: [{ qty: 2, price: 'abc' }] }), 'USD').total));
  assert.ok(Number.isNaN(quoteTotals(quote({ items: [{ qty: 1.5, price: 10 }] }), 'USD').total));
  assert.ok(Number.isNaN(quoteTotals(quote({ shipping: { price: -1 } }), 'USD').total));
  // 0 % and 100 % mean one payment
  assert.equal(quoteTotals(quote({ deposit: 0 }), 'USD').deposit, 0);
  assert.equal(quoteTotals(quote({ deposit: 100 }), 'USD').deposit, 0);
});

test('a received deposit keeps its amount when the quote changes later', () => {
  // 30 % of 790.00 = 237.00 was paid; then 10 more pieces at 32.00 were added.
  const changed = quote({ paid: { deposit: '2026-12-01' }, depositAmount: 237, items: [{ qty: 30, price: 32 }, { qty: 20, price: 1.5 }] });
  const t = quoteTotals(changed, 'USD');
  assert.equal(t.total, 79000 + 32000);
  assert.equal(t.deposit, 23700);
  assert.equal(t.balance, 111000 - 23700);
  // Never a negative balance, and a bad amount cannot be paid.
  assert.equal(quoteTotals(quote({ depositAmount: 5000 }), 'USD').balance, 0);
  assert.ok(Number.isNaN(quoteTotals(quote({ depositAmount: 'x' }), 'USD').balance));
  // One payment (0 %): the recorded deposit amount does not apply.
  assert.equal(quoteTotals(quote({ deposit: 0, depositAmount: 100 }), 'USD').deposit, 0);
});

test('quoteDue: what the buyer can pay now', () => {
  const day = '2026-12-05';
  assert.deepEqual(quoteDue(quote(), day), ['deposit', 'full']);
  assert.deepEqual(quoteDue(quote({ status: 'draft' }), day), []);
  assert.deepEqual(quoteDue(quote({ status: 'canceled' }), day), []);
  assert.deepEqual(quoteDue(quote({ status: 'delivered' }), day), []);
  assert.deepEqual(quoteDue(quote({ deposit: 0 }), day), ['full']);
  assert.deepEqual(quoteDue(quote({ deposit: 100 }), day), ['full']);
  assert.deepEqual(quoteDue(quote({ status: 'production', paid: { deposit: '2026-12-01' } }), day), ['balance']);
  assert.deepEqual(quoteDue(quote({ paid: { deposit: '2026-12-01', balance: '2026-12-04' } }), day), []);
  assert.deepEqual(quoteDue(quote({ paid: { full: '2026-12-01' } }), day), []);
  // Expired: nothing until the seller extends it, unless something was paid already.
  assert.deepEqual(quoteDue(quote({ validUntil: '2026-12-04' }), day), []);
  assert.deepEqual(quoteDue(quote({ validUntil: '2026-12-05' }), day), ['deposit', 'full']);
  assert.deepEqual(quoteDue(quote({ validUntil: '2026-11-01', paid: { deposit: '2026-10-20' } }), day), ['balance']);
  // A deposit was paid but the seller changed to one payment: never ask for the full amount again.
  assert.deepEqual(quoteDue(quote({ deposit: 0, paid: { deposit: '2026-12-01' } }), day), []);
  // A split quote paid in full: nothing more.
  assert.deepEqual(quoteDue(quote({ status: 'production', paid: { deposit: null, balance: null, full: '2026-12-01' } }), day), []);
});

test('quoteDue: a part with nothing to pay is never due', () => {
  const day = '2026-12-05';
  // The quote was reduced after a deposit of 300.00: the balance is 0.
  const over = quote({ status: 'production', paid: { deposit: '2026-12-01' }, depositAmount: 300, items: [{ qty: 1, price: 50 }], samples: [], shipping: { price: 0 }, discount: 0 });
  assert.equal(partAmount(quoteTotals(over, 'USD'), 'balance'), 0);
  assert.deepEqual(quoteDue(over, day), []);
  // 30 % of 0.01 rounds to 0: only the full amount can be paid.
  const tiny = quote({ items: [{ qty: 1, price: 0.01 }], samples: [], shipping: { price: 0 }, discount: 0 });
  assert.deepEqual(quoteDue(tiny, day), ['full']);
  // Nothing to pay at all.
  assert.deepEqual(quoteDue(quote({ items: [{ qty: 1, price: 0 }], samples: [], shipping: { price: 0 }, discount: 0 }), day), []);
  assert.deepEqual(quoteDue(quote({ discount: 100000, shipping: { price: 0 } }), day), []);
  // The quote's own currency decides the rounding.
  assert.deepEqual(quoteDue({ ...quote({ items: [{ qty: 1, price: 1 }], samples: [], shipping: { price: 0 }, discount: 0 }), currency: 'HUF' }, day), ['full']);
});

test('number checks shared by the build and the admin', () => {
  assert.deepEqual([amountOk(0), amountOk('12.5'), amountOk(''), amountOk(null), amountOk(-1), amountOk('abc'), amountOk(true)], [true, true, false, false, false, false, false]);
  assert.deepEqual([optionalAmountOk(''), optionalAmountOk(null), optionalAmountOk(undefined), optionalAmountOk(0), optionalAmountOk(-5)], [true, true, true, true, false]);
  assert.deepEqual([priceOk(0), priceOk(-0.01), priceOk('x')], [true, false, false]);
  assert.deepEqual([quoteQtyOk(1), quoteQtyOk(999999), quoteQtyOk(1000000), quoteQtyOk(0), quoteQtyOk(2.5), quoteQtyOk('')], [true, true, false, false, false, false]);
  assert.deepEqual([tierMinOk(2), tierMinOk(999999), tierMinOk(1000000), tierMinOk(1), tierMinOk('')], [true, true, false, false, false]);
});

test('units: plural forms per language, English fallback', () => {
  const table = { en: { piece: { name: 'piece', one: '{n} piece', other: '{n} pieces' } }, ko: { piece: { name: '개', other: '{n}개' } }, pl: { piece: { name: 'sztuka', one: '{n} sztuka', few: '{n} sztuki', many: '{n} sztuk', other: '{n} sztuki' } } };
  assert.equal(unitText(table, 'en', 'piece', 1), '1 piece');
  assert.equal(unitText(table, 'en', 'piece', 1500), '1,500 pieces');
  assert.equal(unitText(table, 'ko', 'piece', 20), '20개');
  assert.equal(unitText(table, 'pl', 'piece', 3), '3 sztuki');
  assert.equal(unitText(table, 'pl', 'piece', 5), '5 sztuk');
  assert.equal(unitText(table, 'th', 'piece', 1), '1 piece');
  assert.equal(unitText(table, 'th', 'box', 2), '2 box');
  assert.equal(unitName(table, 'ko', 'piece'), '개');
});

test('dates must be real calendar days', () => {
  assert.equal(isDay('2028-02-29'), true);
  assert.equal(isDay('2026-02-29'), false);
  assert.equal(isDay('2026-02-31'), false);
  assert.equal(isDay('2026-13-01'), false);
  assert.equal(isDay('26-01-01'), false);
  assert.equal(isDay(null), false);
});

test('quote ids are 12 random a-z0-9 characters; base64url round trip', () => {
  const ids = new Set(Array.from({ length: 200 }, () => quoteId()));
  assert.equal(ids.size, 200);
  for (const id of ids) assert.match(id, /^[a-z0-9]{12}$/);
  const text = JSON.stringify({ name: 'Camp Forest 캠프', notes: 'Logo? ✓' });
  const enc = toBase64Url(text);
  assert.match(enc, /^[A-Za-z0-9_-]+$/);
  assert.equal(fromBase64Url(enc), text);
});

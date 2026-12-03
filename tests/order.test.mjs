// Prices, shipping and money formatting (src/shared/order.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { priceOrder, toMinor, fromMinor, paypalValue, formatMoney, findZone } from '../src/shared/order.js';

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

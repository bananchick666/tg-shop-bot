'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');

const now = Date.parse('2026-03-01T20:59:59Z'); // 23:59:59 в Минске
const user = { id: 4011234567, first_name: 'Вероника 🦋', username: 'test_user' };
const token = 'unit-test-only';

function signedData(fields = {}) {
  const values = {
    user: JSON.stringify(user),
    signature: 'sig_test-123',
    query_id: 'a+b/c=d',
    auth_date: String(now / 1000),
    ...fields,
  };
  const secret = createHmac('sha256', 'WebAppData').update(token).digest();
  const data = Object.keys(values).sort().map(key => key + '=' + values[key]).join('\n');
  const hash = createHmac('sha256', secret).update(data).digest('hex');
  return new URLSearchParams({ hash, ...values }).toString();
}

const { verifyInitData } = require('../lib/auth');

test('initData: verifies Telegram signature, handles Unicode and escaped values', () => {
  const valid = signedData();
  const verified = verifyInitData(valid, token, now);
  assert.equal(verified.id, user.id);
  assert.equal(verified.first_name, user.first_name);
  assert.equal(verified.username, user.username);
});

test('initData: denies unsigned, modified, duplicated, stale and invalid sessions', () => {
  const valid = signedData();
  for (const raw of [
    '', null, {}, 'user=1', valid + '&user=x', valid + '&hash=x',
    valid.replace(String(user.id), '500'), valid.replace('sig_test', 'sig_changed'),
    valid.replace('hash=', 'hash=ff'), signedData({ auth_date: '0' }),
    signedData({ auth_date: 'abc' }), signedData({ auth_date: String(now / 1000 + 300) }),
    signedData({ auth_date: String(now / 1000 - 86401) }),
    signedData({ user: '{' }), signedData({ user: '{"id":0}' }),
    signedData({ user: '{"id":1.2}' }), signedData({ user: '{"id":"1"}' }),
  ]) assert.equal(verifyInitData(raw, token, now), null);
  assert.equal(verifyInitData(valid, '', now), null);
  assert.equal(verifyInitData(valid, 'different-bot', now), null);
});

const {
  initialState, upsertProduct, deleteProduct, upsertPromo, deletePromo, updateSettings,
  currentSpin, spin, validatePromo, checkout, updateOrder,
} = require('../lib/shop');

const rejected = (fn, status = 400) => assert.throws(fn, { status });
const shoe = { name: 'Пара', category: 'shoes', price: 99.95, stock: 3, sizes: ['41', '42'], colors: ['Синий'] };

function shop() {
  const state = initialState();
  const product = upsertProduct(state, shoe);
  const item = { id: product.id, size: '41', color: 'Синий', qty: 2 };
  const body = { items: [item], delivery: 'pickup', requestId: 'purchase-001' };
  return { state, product, body, item };
}

test('empty independent catalogs and validated product lifecycle', () => {
  const s = initialState();
  assert.equal(s.products.length, 0);
  assert.equal(s.promos.length, 0);
  const product = upsertProduct(s, { ...shoe, price: '12,30', sizes: ['41', ' 41 ', '42'], images: [
    '/media/9fa574e0-db98-4a14-9e45-e86d27770080', 'https://example.com/image.jpg',
  ] });
  assert.equal(initialState().products.length, 0);
  assert.equal(product.price, 12.30);
  assert.deepEqual(product.sizes, ['41', '42']);
  assert.equal(product.active, true);
  const updated = upsertProduct(s, { id: product.id, stock: 0, active: false });
  assert.equal(updated.name, shoe.name);
  assert.equal(s.products.length, 1);
  assert.equal(s.products[0].stock, 0);
  assert.equal(s.products[0].active, false);
  assert.equal(upsertProduct(s, { ...shoe, category: 'clothes', subcategory: 'accessories' }).subcategory, 'accessories');
  for (const bad of [
    null, { id: 'not-found' }, { ...shoe, category: 'promos' }, { ...shoe, subcategory: 'shirts' },
    { ...shoe, active: 'false' }, { ...shoe, price: -1 }, { ...shoe, price: 0.001 },
    { ...shoe, price: true }, { ...shoe, price: Infinity }, { ...shoe, stock: -1 }, { ...shoe, name: '   ' },
    { ...shoe, images: ['javascript:alert(1)'] }, { ...shoe, images: ['/media/../.env'] },
    { ...shoe, images: ['https://user:pass@example.com'] }, { ...shoe, colors: {} },
  ]) assert.throws(() => upsertProduct(s, bad));
  assert.equal(s.products.length, 2);
  deleteProduct(s, product.id);
  assert.equal(s.products.length, 1);
  rejected(() => deleteProduct(s, product.id), 404);
});

test('settings update validated atomically, unrelated state cannot be replaced', () => {
  const s = initialState();
  updateSettings(s, { brand: 'Оттенок', wheel: { enabled: false }, rates: { USD: 2.98 }, products: ['x'] });
  assert.equal(s.brand, 'Оттенок');
  assert.equal(s.wheel.enabled, false);
  assert.equal(s.wheel.segments.length, 8);
  assert.deepEqual(s.rates, { USD: 2.98, RUB: 28.5, CNY: 0.5 });
  assert.deepEqual(s.products, []);
  const before = structuredClone(s);
  for (const bad of [
    { brand: ' ' }, { brand: 'Перезапись', rates: { RUB: 0 } }, { wheel: { segments: [] } },
    { wheel: { segments: [101, 2] } }, { wheel: { segments: [1, 2.5] } }, { rates: { USD: 'NaN' } },
  ]) {
    rejected(() => updateSettings(s, bad));
    assert.deepEqual(s, before);
  }
  assert.throws(() => spin(s, user.id, now));
});

test('promos are normalized, time-limited by Minsk calendar day and usage capped', () => {
  const { state: s, body } = shop();
  const rewards=require('../lib/rewards');rewards.configure(s,{...rewards.config(s),discountCartLimit:200});
  for (const bad of [
    { code: 'x', discount: 5 }, { code: 'WHEEL-FAKE', discount: 10 },
    { code: 'GOOD', discount: 250 }, { code: 'GOOD', discount: 25, limit: 1.35 },
    { code: 'GOOD', discount: 10, expires: '2026-02-29' },
  ]) rejected(() => upsertPromo(s, bad));
  const promo = upsertPromo(s, { code: ' Весна-10 ', discount: 10, limit: 1, expires: '2026-03-01', used: -1 });
  assert.equal(promo.code, 'ВЕСНА-10');
  assert.equal(promo.used, 0);
  assert.deepEqual(validatePromo(s, 'весна-10', user.id, now), { valid: true, discount: 10 });
  assert.equal(validatePromo(s, promo.code, user.id, now + 1000).valid, false);
  assert.equal(validatePromo(s, 'toString', user.id, now).valid, false);
  upsertPromo(s, { code: promo.code, active: false });
  assert.equal(validatePromo(s, promo.code, user.id, now).valid, false);
  upsertPromo(s, { code: promo.code, active: true });
  assert.equal(checkout(s, { ...body, code: 'весна-10' }, user, now).order.total, 179.91);
  assert.equal(validatePromo(s, promo.code, user.id, now).valid, false);
  assert.equal(upsertPromo(s, { code: promo.code, used: 0, discount: 20 }).used, 1);
  deletePromo(s, 'весна-10');
  assert.deepEqual(s.promos, []);
});

test('wheel awards are personal, single-use, persisted and renewed at midnight Minsk', () => {
  const { state: s, body } = shop();
  const rewards=require('../lib/rewards');rewards.configure(s,{...rewards.config(s),discountCartLimit:200});
  updateSettings(s, { wheel: { segments: [15, 15, 15, 15] } });
  assert.equal(currentSpin(s, user.id, now), null);
  const result = spin(s, user.id, now);
  assert.ok(result.index >= 0 && result.index < 4);
  assert.equal(result.discount, 15);
  assert.equal(result.nextAt, now + 1000);
  assert.equal(currentSpin(JSON.parse(JSON.stringify(s)), String(user.id), now).code, result.code);
  rejected(() => spin(s, user.id, now), 409);
  assert.equal(validatePromo(s, result.code, user.id + 1, now).valid, false);
  assert.equal(validatePromo(s, result.code, user.id, now).valid, true);
  assert.equal(validatePromo(s, result.code, user.id, now + 1000).valid, false);
  const { order } = checkout(s, { ...body, code: result.code }, user, now);
  assert.equal(order.total, 169.92);
  assert.equal(currentSpin(s, user.id, now).used, true);
  assert.equal(validatePromo(s, result.code, user.id, now).valid, false);
  assert.equal(currentSpin(s, user.id, now + 1000), null);
  updateSettings(s, { wheel: { segments: [0, 0] } });
  const loss = spin(s, user.id, now + 1000);
  assert.equal(loss.discount, 0);
  assert.ok(!loss.code);
  assert.equal(validatePromo(s, loss.code, user.id, now + 1000).valid, false);
});

test('checkout computes prices, totals and owner on server, retry never consumes stock or coupon twice', () => {
  const { state: s, body, product, item } = shop();
  const rewards=require('../lib/rewards');rewards.configure(s,{...rewards.config(s),discountCartLimit:200});
  upsertPromo(s, { code: 'ONE', discount: 10, limit: 1 });
  const request = {
    ...body, code: 'one', total: 0.01, discount: 99, status: 'completed', userId: 7,
    items: [{ ...item, price: 0.01, name: 'Fake' }],
  };
  const first = checkout(s, request, user, now);
  const { order } = first;
  assert.equal(first.duplicate, false);
  assert.equal(order.status, 'new');
  assert.equal(order.username, user.username);
  assert.equal(order.userId, String(user.id));
  assert.equal(order.discount, 10);
  assert.equal(order.total, 179.91);
  assert.equal(order.items[0].price, shoe.price);
  assert.equal(order.items[0].name, shoe.name);
  assert.equal(s.products[0].stock, 1);
  assert.equal(s.promos[0].used, 1);
  const retry = checkout(s, request, user, now + 5000);
  assert.equal(retry.duplicate, true);
  assert.equal(retry.order.id, order.id);
  assert.equal(s.orders.length, 1);
  assert.equal(s.products[0].stock, 1);
  assert.equal(s.promos[0].used, 1);
  assert.equal(updateOrder(s, order.id, 'confirmed').status, 'confirmed');
  rejected(() => updateOrder(s, order.id, 'unknown'));
  updateOrder(s, order.id, 'cancelled');
  assert.equal(s.products[0].stock, 3);
  updateOrder(s, order.id, 'cancelled');
  assert.equal(s.products[0].stock, 3);
  rejected(() => updateOrder(s, order.id, 'new'), 409);
  assert.equal(s.products[0].id, product.id);
  const other = checkout(s, body, { id: user.id + 1 }, now + 2000);
  assert.notEqual(other.order.id, order.id);
});

test('invalid checkout never partially reserves goods or spends a coupon', () => {
  const { state: s, body, item } = shop();
  upsertPromo(s, { code: 'VIP', discount: 10 });
  const before = structuredClone(s);
  for (const items of [
    [], [null], [item, item], [{ ...item, qty: -1 }], [{ ...item, qty: 1.2 }],
    [{ ...item, qty: 0 }], [{ ...item, color: '' }], [{ ...item, size: '4' }],
    [{ ...item, sample: true }], [{ ...item, id: 'missing' }], [item, { ...item, size: '42' }],
  ]) assert.throws(() => checkout(s, { ...body, items, code: 'VIP' }, user, now));
  for (const patch of [
    { code: 'fake' }, { requestId: '' }, { delivery: 'delivery' }, { delivery: 'x' },
    { delivery: 'delivery', firstName: 'Иван', lastName: 'Белов', europostAddress: 'Гомель', phone: 'телефон' },
  ]) assert.throws(() => checkout(s, { ...body, ...patch }, user, now));
  assert.deepEqual(s, before);
  upsertProduct(s, { id: item.id, active: false });
  assert.throws(() => checkout(s, body, user, now));
});

test('sample prices, delivery, unlimited stock and rounding of half-cents', () => {
  const s = initialState();
  const p = upsertProduct(s, { name: 'Аромат', category: 'perfume', price: 60, samplePrice: 10.01 });
  assert.equal(p.stock, null);
  upsertPromo(s, { code: 'HALF', discount: 50 });
  const { order } = checkout(s, {
    requestId: 'purchase-123', items: [{ id: p.id, qty: 1, sample: true }], code: 'HALF', delivery: 'delivery',
    firstName: ' Иван ', lastName: 'Белов', phone: '+375 29 123-45-67', europostAddress: 'Гомель, отделение 1',
  }, user, now);
  assert.equal(order.items[0].price, 10.01);
  assert.equal(order.firstName, 'Иван');
  assert.equal(order.total, 5.01);
  assert.equal(s.products[0].stock, null);
});

test('preorders, payment choices and private settings', () => {
 const {state,product,body}=shop();
 assert.equal(state.brand,'Shop');
 updateSettings(state,{payments:{card:'ЕРИП 123'},rates:{CNY:0.5},contact:'@bananchick666'});
 assert.equal(state.payments.card,'ЕРИП 123');
 assert.equal(state.contact,'bananchick666');
 upsertProduct(state,{id:product.id,preorder:true,stock:0});
 rejected(()=>checkout(state,{...body,payment:'bad'},user,now));
 const {order}=checkout(state,{...body,payment:'card'},user,now);
 assert.equal(order.preorder,true);assert.equal(order.payment,'card');assert.equal(state.products[0].stock,0);
});

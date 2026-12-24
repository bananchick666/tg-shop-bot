'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const sharp = require('sharp');
const { makeStore } = require('../lib/storage');
const { initialState, upsertProduct, deleteProduct } = require('../lib/shop');
const { importCatalog } = require('../lib/import');

test('шесть лотов Kufar, один экземпляр каждого, все исходные снимки и размеры', async () => {
  const db = makeStore({ init: initialState });
  assert.equal(await importCatalog(db), 6);
  const { products } = await db.read();
  assert.equal(products.length, 6);
  assert.equal(new Set(products.map(p => p.id)).size, 6);
  const expected = [
    ['1088827408', 60, 'pants', 1, ['S–M']],
    ['1088825959', 40, 'pants', 1, ['M–L']],
    ['1084087444', 40, 'accessories', 3, []],
    ['1088827874', 60, 'pants', 1, ['XS–S']],
    ['1084574394', 40, 'hoodies', 3, ['M–L (бирка XL)']],
    ['1098172854', 40, 't-shirts', 5, ['L–XL (бирка M)']],
  ];
  for (const [index, [id, price, subcategory, photos, sizes]] of expected.entries()) {
    const product = products[index];
    assert.deepEqual([product.category, product.subcategory, product.price, product.stock,
      product.active, product.preorder, product.sizes], ['clothes', subcategory, price, 1, true, false, sizes]);
    assert.match(product.description, /Б\/у/);
    assert.doesNotMatch(JSON.stringify(product), /https?:|@|\+375|<script/i);
    assert.equal(product.images.length, photos);
    for (const [i, url] of product.images.entries()) {
      assert.equal(url, '/assets/catalog/' + id + '-' + i + '.webp');
      const metadata = await sharp(path.join(__dirname, '../public', url)).metadata();
      assert.deepEqual([metadata.format, metadata.width, metadata.height],
        ['webp', subcategory === 'pants' ? 690 : 518, 690]);
      assert.equal(metadata.exif, undefined);
    }
  }
  assert.match(products[2].name, /реплика/i);
  assert.match(products[4].description, /XL/);
  assert.match(products[5].description, /Loose Fit/);
});

test('повторный запуск и одновременные старты не восстанавливают удалённый товар и не меняют правки', async () => {
  const db = makeStore({ init: initialState });
  const result = await Promise.all([importCatalog(db), importCatalog(db)]);
  assert.deepEqual(result, [6, 0]);
  await db.transact(s => {
    deleteProduct(s, s.products[0].id);
    upsertProduct(s, { id: s.products[0].id, price: 83, stock: 0 });
  });
  const saved = await db.read();
  const restart = makeStore({ init: () => structuredClone(saved) });
  assert.equal(await importCatalog(restart), 0);
  assert.deepEqual(await restart.read(), saved);
});

test('исправляется только вариант аромата AREON и связанная корзина, история заказов сохраняется', async () => {
  const db = makeStore({ init: initialState });
  await db.transact(s => {
    const data = { name: 'Ароматизатор в машину', brand: 'AREON', category: 'perfume', price: 3,
      stock: 18, preorder: true, colors: ['Party', 'Cocounat', 'Vanilla'] };
    const a = upsertProduct(s, data);
    const b = upsertProduct(s, { ...data, brand: 'Другой' });
    const cart = [a, b].map(p => ({ id: p.id, qty: 1, color: 'Cocounat' }));
    s.clients.push({ id: '1', cart }, { id: '2' });
    s.orders.push({ items: structuredClone(cart) });
    s.migrations = { previous: true };
  });
  const before = await db.read();
  await importCatalog(db);
  const after = await db.read();
  before.products[1].colors[1] = 'Coconut';
  before.clients[0].cart[0].color = 'Coconut';
  assert.equal(after.migrations.previous, true);
  assert.deepEqual(after.products.slice(6), before.products);
  assert.deepEqual(after.clients, before.clients);
  assert.deepEqual(after.orders, before.orders);
  assert.deepEqual(after.rates, before.rates);
});

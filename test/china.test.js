'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const sharp = require('sharp');
const { estimate, quote } = require('../lib/china');

const item = {
  url: 'https://item.taobao.com/item.htm?id=1234',
  photo: '/media/9fa574e0-db98-4a14-9e45-e86d27770080',
};

function shot(lines) {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="780" height="480">' +
    '<rect width="780" height="480" fill="#ffffff"/>' +
    '<rect x="30" y="24" width="720" height="128" rx="14" fill="#eeeeee"/>' +
    lines.map((line, i) => '<text x="34" y="' + (240 + 88 * i) +
      '" font-family="DejaVu Sans" font-weight="bold" font-size="54" fill="#f34115">' +
      line + '</text>').join('') + '</svg>';
  return sharp(Buffer.from(svg)).webp({quality: 90}).toBuffer();
}

test('quote handles decimal strings, cents and weights in grams, order price rounds once', () => {
  const result = quote([
    { ...item, cny: '100,01', kg: '0,335' },
    { ...item, cny: 19.99, kg: 1.5 },
  ], 0.5);
  assert.deepEqual(result, {
    items: [{ ...item, cny: 100.01, kg: 0.335 }, { ...item, cny: 19.99, kg: 1.5 }],
    cny: 120, kg: 1.835, rate: 0.5, shipping: 36.7, goods: 60, total: 96.7,
  });
  assert.equal(quote([{ ...item, cny: 2.01, kg: 1 }], 0.5).goods, 1.01);
  assert.equal(quote([{ ...item, cny: 100, kg: 0.2 }], 2).total, 204);
});

test('refuses incomplete, oversized, malformed or unsafe submissions before reading any photo', async () => {
  let reads = 0;
  const read = async () => { reads++; };
  for (const invalid of [null, [], [null], Array(6).fill(item), [{}], [{ photo: item.photo }], [{ url: item.url }],
    ...['file:///etc/hosts', 'http://example.cn', 'https://login:pass@taobao.com',
      'https://shop.cn/a b', 'https://shop.cn/\nabc', 'javascript:1', 'https://localhost/', 'https://127.0.0.1/']
      .map(url => [{ ...item, url }]),
    ...['/media/not-a-uuid', 'https://site.cn/foo.png', '/media/../etc/hosts', item.photo + '?debug=1']
      .map(photo => [{ ...item, photo }]),
  ]) {
    await assert.rejects(estimate(invalid, read, 0.5), {status: 400});
  }
  await assert.rejects(estimate([item], read, 0), {status: 400});
  assert.equal(reads, 0);
  await assert.rejects(estimate([item], async () => null, 0.5), {status: 400});
});

test('manual quote requires a reasonable price and weight for EVERY line', () => {
  const row = { ...item, cny: 90, kg: 1 };
  for (const change of [{cny: null}, {kg: 0}, {kg: -1}, {kg: Infinity}, {kg: ''}, {kg: '0.00005'},
    {cny: NaN}, {cny: 0}, {cny: '200 BYN'}, {cny: '12.001'}, {cny: true}]) {
    assert.throws(() => quote([row, { ...row, ...change }], 0.5), {status: 400});
  }
  assert.throws(() => quote([row], NaN), {status: 400});
});

test('offline OCR reads real screenshots, ignores client-provided price and weight', {timeout: 30000}, async () => {
  const photos = [await shot(['CNY 99.00']), await shot(['¥ 129.90'])];
  const result = await estimate([
    { ...item, cny: 1, kg: 0.01 },
    { ...item, url: 'https://detail.1688.com/running-sneakers.html' },
  ], async photo => {
    assert.equal(photo, item.photo);
    return photos.shift();
  }, 0.5);
  assert.deepEqual(result.items.map(x => x.cny), [99, 129.9]);
  assert.equal(result.cny, 228.9);
  assert.equal(result.goods, 114.45);
  assert.equal(result.items[0].kg, 0.5);
  assert.ok(result.items[1].kg >= 0.9);
  assert.equal(result.total, Math.round((result.goods + result.shipping) * 100) / 100);
});

test('real OCR sends bare numbers, ambiguous prices and intervals to the owner', {timeout: 30000}, async () => {
  const photos = [
    await shot(['# 543210', '199.00']),
    await shot(['CNY 149.99', 'CNY 299.00']),
    await shot(['CNY 99 - 199']),
  ];
  const result = await estimate(Array(3).fill(item), async () => photos.shift(), 0.5);
  assert.deepEqual(result.items.map(x => x.cny), [null, null, null]);
  assert.equal(result.total, null);
  assert.equal(result.goods, null);
  assert.equal(result.cny, null);
  assert.equal(result.shipping, 30);
});

test('full-width currency on a mobile screenshot, with explicit shipping weight', {timeout: 30000}, async () => {
  const img = await sharp(Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1600">' +
    '<rect width="100%" height="100%" fill="white"/>' +
    '<rect x="64" y="350" width="940" height="580" fill="#ddd"/>' +
    '<text x="50" y="160" font-family="DejaVu Sans" font-size="38">10:36   90%</text>' +
    '<text x="33" y="1100" font-family="Noto Sans" font-weight="bold" font-size="64" fill="#ff5511">￥399.00</text>' +
    '<text x="33" y="1200" font-family="DejaVu Sans" font-weight="bold" font-size="42">Running sneakers 550 g</text></svg>'
  )).webp({quality: 82}).toBuffer();
  const result = await estimate([item], async () => img, 0.5);
  assert.equal(result.cny, 399);
  assert.equal(result.kg, 0.55);
  assert.equal(result.shipping, 11);
  assert.equal(result.total, 210.5);
});

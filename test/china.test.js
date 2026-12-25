'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const sharp = require('sharp');
const { estimate, quote, totals } = require('../lib/china');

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

test('123 positions with different prices and weights are combined without per-batch rounding or a total weight cap', () => {
  const rows = Array.from({ length: 123 }, (_, i) => ({
    ...item, url: item.url + i, cny: i + 1.01, kg: (i + 1) / 5,
  }));
  const result = quote(rows, 0.5);
  assert.equal(result.items.length, 123);
  assert.equal(result.cny, 7627.23);
  assert.equal(result.goods, 3813.62);
  assert.equal(result.kg, 1525.2);
  assert.equal(result.shipping, 30504);
  assert.equal(result.total, 34317.62);
  assert.deepEqual(totals(rows, 0.5), result);
  const incomplete = rows.map((row, i) => i % 7 ? row : { ...row, cny: null });
  assert.deepEqual(totals(incomplete, 0.5), {
    items: incomplete, rate: 0.5, kg: 1525.2, shipping: 30504, cny: null, goods: null, total: null,
  });
});

test('estimate reads more than five positions in one request', {timeout: 30000}, async () => {
  const photo = await shot(['CNY 99.00']);
  const result = await estimate(Array(6).fill(item), async () => photo, 0.5);
  assert.equal(result.items.length, 6);
  assert.equal(result.cny, 594);
  assert.equal(result.total, 357);
});

test('refuses incomplete, malformed or unsafe submissions before reading any photo', async () => {
  let reads = 0;
  const read = async () => { reads++; };
  for (const invalid of [null, [], [null], [{}], [{ photo: item.photo }], [{ url: item.url }],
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

test('link price fallback follows only canonical Chinese marketplace product paths and strips tracking', async()=>{
  const {productPage,productUrl}=require('../lib/price-links');
  const target='https://item.taobao.com/item.htm?spm=123&id=644400001233&extra_secret=abc#tracking';
  assert.equal(productUrl(target),'https://item.taobao.com/item.htm?id=644400001233');
  assert.equal(productUrl('https://detail.1688.com/offer/738422113322.html?abc=1'),'https://detail.1688.com/offer/738422113322.html');
  for(const bad of ['https://item.taobao.com.invalid/item.htm?id=34567899','https://user@item.taobao.com/item.htm?id=12345678',
      'https://item.taobao.com:8080/item.htm?id=44445678','https://item.taobao.com/missing','https://127.0.0.1/','http://item.taobao.com/item.htm?id=12345678']){
    assert.equal(productUrl(bad),null);
  }
  const fixture='<meta content="CNY" property="product:price:currency"><meta property="product:price:amount" content="92.50"><title>牛仔裤</title>';
  let requests=[];
  const page=await productPage(target,{fetchImpl:async(url,params)=>{
    requests.push(url);
    assert.equal(params.redirect,'manual');
    return new Response(fixture,{headers:{'content-type':'text/html'}});
  }});
  assert.equal(page.cny,92.5);assert.match(page.text,/牛仔裤/);
  assert.deepEqual(requests,['https://item.taobao.com/item.htm?id=644400001233']);
  requests=[];
  const redirected=await productPage(target,{fetchImpl:async url=>{
    requests.push(url);
    return Response.redirect('https://other.invalid/nothing');
  }});
  assert.equal(redirected,null);assert.equal(requests.length,1);
});
test('link metadata requires unambiguous yuan currency and price, enforces size cap',async()=>{
  const {parseProduct,productPage}=require('../lib/price-links');
  const json=offers=>'<script type="application/ld+json">'+JSON.stringify({'@type':'Product',name:'跑鞋',offers})+'</script>';
  const good={priceCurrency:'CNY',price:'12.50'};
  assert.equal(parseProduct(json(good)).cny,12.5);
  for(const values of [[good,{...good,price:14}],{price:35},{priceCurrency:'JPY',price:'9500'},{...good,price:'1-999'}]){
    assert.equal(parseProduct(json(values)).cny,null);
  }
  assert.equal(await productPage('https://item.jd.com/123456789.html',{fetchImpl:async()=>new Response(json(good),{headers:{'content-type':'text/html','content-length':'1000000000'}})}),null);
});
test('category clues in image or URL, customer-selected type and label weight produce different shipping estimates',()=>{
  const {weightFor}=require('../lib/china');
  assert.equal(weightFor('https://item.taobao.com/item.htm','男士板鞋').kg,1.1);
  assert.equal(weightFor('https://example.org/пуховик','').kg,1.4);
  assert.equal(weightFor('https://example.org/products','蓝牙耳机').kg,0.15);
  assert.equal(weightFor('https://example.org/products','', 'perfume').kg,0.45);
  assert.equal(weightFor('https://example.org/products','净重 450 克','shoes').kg,0.45);
});
test('mobile screenshot with compact decimal yuan price and a coloured bar', {timeout:30000},async()=>{
  const img=await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="2300">'+
    '<rect width="100%" height="100%" fill="white"/><rect x="0" y="0" width="1080" height="1240" fill="#ddd"/>'+
    '<rect x="0" y="1240" width="1080" height="190" fill="#e3331a"/>'+
    '<text x="54" y="1360" font-family="DejaVu Sans" font-size="71" font-weight="bold" fill="#fff">¥9.9</text>'+
    '<text x="20" y="1570" font-family="DejaVu Sans" font-size="43">Sports T-shirt</text></svg>')).webp({quality:79}).toBuffer();
  const r=await estimate([item],async()=>img,0.5);
  assert.equal(r.items[0].cny,9.9);
  assert.equal(r.items[0].priceSource,'photo');
  assert.equal(r.items[0].kg,0.3);
});

test('unreadable image uses a single trusted metadata amount and title, unsupported links prompt for user input', {timeout:30000}, async()=>{
  const screenshot=await sharp({create:{width:720,height:540,channels:3,background:'white'}}).png().toBuffer();
  const urls=[];
  const fetchImpl=async url=>{
    urls.push(url);
    return new Response('<title>羽绒服 · 2026</title><meta itemprop="priceCurrency" content="CNY"><meta itemprop="price" content="299.90">',
      {headers:{'content-type':'text/html; charset=utf-8'}});
  };
  const estimateResult=await estimate([
    {...item,url:'https://detail.tmall.com/item.htm?spm=ignored&id=12345678'},
    {...item,url:'https://example.org/item-A',kind:'shoes'},
  ],async()=>screenshot,0.5,{fetchImpl});
  assert.deepEqual(urls,['https://detail.tmall.com/item.htm?id=12345678']);
  assert.equal(estimateResult.items[0].cny,299.9);
  assert.equal(estimateResult.items[0].priceSource,'link');
  assert.equal(estimateResult.items[0].kg,1.4);
  assert.equal(estimateResult.items[1].cny,null);
  assert.equal(estimateResult.items[1].weightSource,'type');
  assert.equal(estimateResult.items[1].kg,1.1);
  assert.equal(estimateResult.total,null);
  assert.equal(estimateResult.shipping,50);
});
test('a prominent discount beside a second price still asks the shopper to verify', {timeout:30000}, async()=>{
  const img = await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1800">'+
    '<rect width="100%" height="100%" fill="white"/><rect x="0" y="0" width="1080" height="930" fill="#ddd"/>'+
    '<rect x="0" y="950" width="1080" height="170" fill="#e3331a"/>'+
    '<text x="54" y="1065" font-family="DejaVu Sans" font-size="80" font-weight="bold" fill="#fff">¥129.9</text>'+
    '<text x="54" y="1220" font-family="DejaVu Sans" font-size="43" fill="#666">¥179.90</text></svg>')).webp({quality:79}).toBuffer();
  const r=await estimate([item],async()=>img,0.5);
  assert.equal(r.items[0].cny,null);
  assert.equal(r.total,null);
});

test('Pinduoduo variant sheet ignores discount amount, repeated prices agree and underwear category is inferred', {timeout:30000}, async()=>{
 const {priceCandidates,weightFor}=require('../lib/china');
 const {productUrl}=require('../lib/price-links');
 const link='https://mobile.yangkeduo.com/goods1.html?ps=5wbsX4vlXZ';
 const text='大促限时 直 降 8.7 元，即将结束\n¥20.2\nColor Classification\nPSD\nRed P98 ¥20.2\nWhite P100 ¥20.2\nBlack P99 ¥20.2\nSize (5)\nS M L XL 2XL';
 assert.equal(priceCandidates(text).cny,20.2);
 assert.deepEqual(priceCandidates(text).discounts,[8.7]);
 assert.equal(weightFor(link,text).kg,.15);
 assert.equal(productUrl(link+'&tracking=secret'),link);
 assert.equal(productUrl('https://mobile.yangkeduo.com/goods1.html?ps=abc%2Fdef'),null);
 // Use a generated, non-customer example of a compact screen with repeated
 // price and discount labels. The actual user-provided screenshot was tested
 // separately and was not committed to this repository.
 const img=await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="510" height="940"><rect width="100%" height="100%" fill="white"/>'+
  '<text x="20" y="115" font-family="Noto Sans CJK SC" font-size="35">限时直降 8.7 元</text>'+
  '<text x="20" y="192" font-family="DejaVu Sans" font-size="66" fill="#c22">¥20.2</text>'+
  '<text x="20" y="280" font-family="DejaVu Sans" font-size="40">PSD</text>'+
  '<text x="20" y="390" font-family="DejaVu Sans" font-size="32">Red P98 ¥20.2</text>'+
  '<text x="20" y="495" font-family="DejaVu Sans" font-size="32">Black P99 ¥20.2</text>'+
  '<text x="20" y="690" font-family="DejaVu Sans" font-size="35">Size: S M L XL 2XL</text></svg>')).webp({quality:90}).toBuffer();
 const r=await estimate([{...item,url:link}],async()=>img,.5,{fetchImpl:async()=>new Response('',{headers:{'content-type':'text/html'}})});
 assert.equal(r.cny,20.2);assert.equal(r.kg,.15);assert.equal(r.goods,10.1);assert.equal(r.shipping,3);assert.equal(r.total,13.1);
});

test('sample prices prioritize explicit checkout price, but ambiguous choices stay manual',()=>{
 const {priceCandidates}=require('../lib/china');
 assert.equal(priceCandidates('原价 ¥139\n券后价 ¥89.9').cny,89.9);
 assert.equal(priceCandidates('¥139\n¥89.9').cny,null);
 assert.equal(priceCandidates('¥89.9\n¥89.9').cny,89.9);
 assert.equal(priceCandidates('¥89-139').cny,null);
 assert.equal(priceCandidates('Sold 3000').cny,null);
});


test('China quote calculates quantity, shipping and commission in cents with frozen terms',()=>{
  const config={shippingPerKg:25.5,commissionPercent:10,quoteValidityDays:2};
  const rows=[{...item,cny:'20.20',kg:'0,15',qty:'3',size:'XL',color:'чёрный',comment:'P99'},
    {...item,cny:12.01,kg:.335,qty:2}];
  const r=quote(rows,.5,config);
  assert.equal(r.cny,84.62);assert.equal(r.kg,1.12);assert.equal(r.goods,42.31);
  assert.equal(r.shipping,28.56);assert.equal(r.commission,4.23);assert.equal(r.total,75.1);
  assert.equal(r.items[0].qty,3);assert.equal(r.items[0].size,'XL');assert.equal(r.items[0].comment,'P99');
  for(const qty of [0,100,2.1,true,null,'abc'])assert.throws(()=>quote([{...rows[0],qty}],.5,config),{status:400});
  for(const settings of [{shippingPerKg:-1},{commissionPercent:101},{quoteValidityDays:0},{quoteValidityDays:31},{shippingPerKg:'abc'}])
    assert.throws(()=>quote(rows,.5,settings),{status:400});
  const old=quote([{...item,cny:20.2,kg:.15}],.5);
  assert.equal(old.total,13.1);assert.equal(old.shipping,3);
});

test('variant-sheet item clues allow a logo-shaped prefix but still require size context',()=>{
 const {weightFor}=require('../lib/china');
 assert.equal(weightFor('https://example.org/item','Select specs Color Classification Size (5) OPSD').kg,.15);
 assert.equal(weightFor('https://example.org/item','PSD').weightSource,'default');
 assert.equal(weightFor('https://example.org/item','Select specs Color Classification Size (5)').weightSource,'default');
});
test('variant-sheet multiple different prices or a price range remain manual',()=>{
 const {priceCandidates}=require('../lib/china');
 assert.equal(priceCandidates('Select specs\nColor Classification\n¥20.2\n¥30.2\nSize (5)').cny,null);
 assert.equal(priceCandidates('Select specs\n¥20-30\nSize (5)').cny,null);
 assert.equal(priceCandidates('Select specs\n直降 8.7 元\nSize (5)').cny,null);
});

test('compact low-CPU OCR accepts corroborated explicit price only, never lone digits, ambiguous options or blurry decimal',()=>{
 const {compactSpecResult}=require('../lib/china');
 const link='https://mobile.yangkeduo.com/goods1.html?ps=example';
 const result=(lines,token='¥20.2',confidence=85)=>compactSpecResult({
  text:'Select specs\nColor Classification\nPSD\nSize (5)\n'+lines,
  tsv:'5\t1\t1\t1\t1\t1\t0\t0\t20\t20\t'+confidence+'\t'+token
 },link);
 assert.equal(result('¥20.2\nRed ¥20.2').cny,20.2);
 assert.equal(result('¥20.2\nRed Y20.2').cny,20.2);
 assert.equal(result('¥20.2'),null);
 assert.equal(result('Y20.2\nRed Y20.2','Y20.2'),null);
 assert.equal(result('¥20.2\nRed Y202'),null);
 assert.equal(result('¥20.2\nRed ¥20.2\nBlack ¥30.2'),null);
 assert.equal(result('¥20.2\nRed ¥20.2', '¥20.2',30),null);
 assert.equal(result('¥20-30\nRed ¥20.2'),null);
});

test('price-only accepts link or photo, keeps unknown price manual, never stores weight/tariffs',async()=>{
 const {priceEstimate,priceCorrect}=require('../lib/china');
 const r=await priceEstimate([{url:'https://item.taobao.com/item.htm?id=12345678',qty:2}],()=>{throw Error('photo not required')},.5,{
  fetchImpl:async()=>new Response('<meta itemprop="priceCurrency" content="CNY"><meta itemprop="price" content="20.21">',{headers:{'content-type':'text/html'}})
 });
 assert.equal(r.priceOnly,true);assert.equal(r.pricingMode,'price-only');assert.equal(r.total,20.21);assert.equal(r.goods,r.total);
 for(const key of ['kg','shipping','commission','shippingPerKg','commissionPercent'])assert.equal(r[key],undefined);
 const unknown=await priceEstimate([{url:'https://example.org/item'}],()=>{throw Error('no photo')},.5);
 assert.equal(unknown.total,null);assert.equal(unknown.items[0].cny,null);assert.equal(unknown.items[0].priceSource,'unknown');
 const corrected=priceCorrect(unknown,[{index:0,cny:'20,20',kg:123}]);
 assert.equal(corrected.total,10.1);assert.equal(corrected.items[0].priceSource,'customer');assert.equal(corrected.items[0].kg,undefined);
 await assert.rejects(priceEstimate([{}],()=>null,.5),{status:400});
});
test('migration strips fees only from open quotes and drafts, preserves historical agreements exactly',()=>{
 const {migratePriceOnly}=require('../lib/china');
 const rows=[{...item,cny:20.2,kg:.15,priceSource:'customer',kind:'underwear'}];
 const old={status:'confirmed',...quote(rows,.5,{shippingPerKg:20,commissionPercent:10,quoteValidityDays:3})};
 const ordered={...old,orderId:'ORDER',paid:true};
 const before=structuredClone([old,ordered]);
 const open={...structuredClone(old),status:'estimated'};
 open.items[0].priceSource='customer';
 const s={china:[old,ordered,open],chinaBatches:{d:{items:structuredClone(rows),rate:.5,shippingPerKg:20}},chinaPricing:{shippingPerKg:20,commissionPercent:10}};
 migratePriceOnly(s);
 assert.deepEqual(s.china.slice(0,2),before);
 assert.equal(open.priceOnly,true);assert.equal(open.total,10.1);assert.equal(open.items[0].priceSource,'customer');assert.equal(open.items[0].kg,undefined);
 assert.equal(s.chinaBatches.d.items[0].kg,undefined);assert.deepEqual(s.chinaPricing,{quoteValidityDays:3});
});

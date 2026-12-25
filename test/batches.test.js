'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {makeBatches}=require('../lib/batches');
const {makeStore}=require('../lib/storage');
const user={id:12345};
const requestId='CN-1234ABCD';
const photo='/media/63535942-5c45-4ec1-bc70-8b64c994908f';
const item={url:'https://example.com/item',photo,cny:null,kg:0.5};
function setup(){
  const db=makeStore({init:()=>({china:[{id:requestId,userId:'12345',status:'pending',rate:0.5,
    items:[item,{...item,cny:25,priceSource:'photo'},{...item}]}],rates:{CNY:0.5}})});
  const notices=[];
  const batches=makeBatches({db,register:()=>({id:'12345'}),notify:r=>notices.push(r),
    paymentFor:(s,payment,paymentOption)=>({payment,paymentOption,details:'from server'})});
  return {db,notices,...batches};
}
test('only the owner of the China request may submit missing prices; calculations and photo links stay on server',async()=>{
  const {db,notices,correctChina}=setup();
  const values=[{index:0,cny:'100,00',kind:'shoes',kg:0.01,url:'https://fake',priceSource:'link'}];
  await assert.rejects(correctChina({id:9},requestId,values),{status:404});
  const first=await correctChina(user,requestId,values);
  assert.equal(first.status,'pending');
  assert.equal(first.priceOnly,true);assert.equal(first.items[0].kg,undefined);
  assert.equal(first.items[0].priceSource,'customer');
  assert.equal(first.items[0].url,item.url);
  assert.equal(first.total,null);
  await correctChina(user,requestId,values);
  assert.equal(notices.length,1);
  const done=await correctChina(user,requestId,[{index:2,cny:75,kind:'light'}]);
  assert.equal(done.status,'estimated');
  assert.equal(done.cny,200);
  assert.equal(done.shipping,undefined);
  assert.equal(done.goods,100);
  assert.equal(done.total,100);
  assert.equal(notices.length,2);
  assert.equal((await db.read()).china[0].total,100);
  await db.transact(s=>{s.china[0].status='confirmed'});
  await assert.rejects(correctChina(user,requestId,[{index:2,cny:56}]),{status:409});
});
test('China customer pricing is atomic; automatically priced rows can be corrected',async()=>{
  const {db,notices,correctChina}=setup();
  for(const rows of [[],[null],[{index:2,cny:'5.001'}],[{index:'2',cny:5}],[{index:0,cny:95},{index:0,cny:45}],[{index:0,kind:'__proto__'}],[{index:3,cny:5}],
      [{index:0,kg:0.001}],[{index:2,cny:'12BYN'}],[{index:0,cny:95},{index:2,cny:-1}]]){
    await assert.rejects(correctChina(user,requestId,rows),err=>[400,409].includes(err.status));
  }
  assert.equal((await db.read()).china[0].items[0].cny,null);
  assert.equal(notices.length,0);
  const updated=await correctChina(user,requestId,[{index:1,cny:20,qty:3,size:'XL',color:'Чёрный',comment:'P99'}]);
  assert.equal(updated.items[1].cny,20);
  assert.equal(updated.items[1].priceSource,'customer');
  assert.equal(updated.items[1].qty,3);
  assert.equal(updated.items[1].size,'XL');
  assert.equal(updated.items[1].color,'Чёрный');
  assert.equal(updated.items[1].comment,'P99');
  assert.equal(notices.length,1);
});
test('checkout preserves a validated payment choice and a duplicate finish is harmless',async()=>{
  const {db,finishChina,notices}=setup();
  const draftId='test-draft-id';
  await db.transact(s=>{s.chinaBatches={['12345:'+draftId]:{items:[item],rate:0.5}}});
  const r=await finishChina(user,draftId,1,{payment:'card',paymentOption:'bankA',details:'ignored'});
  assert.equal(r.payment,'card');
  assert.equal(r.paymentOption,'bankA');
  assert.equal(r.details,'from server');
  assert.equal((await finishChina(user,draftId,1)).id,r.id);
  assert.equal(notices.length,1);
});
test('retry saved failed recognition improves only missing price, preserves manual input and notifies once',async()=>{
 const {makeStore}=require('../lib/storage');
 const sharp=require('sharp');
 const db=makeStore({init:()=>({china:[],rates:{CNY:.5}})});
 const image=await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="600" height="420"><rect width="100%" height="100%" fill="white"/><text x="20" y="130" font-family="DejaVu Sans" font-size="54">CNY 20.20</text><text x="20" y="250" font-family="DejaVu Sans" font-size="46">Boxer briefs</text></svg>')).png().toBuffer();
 const photo='/media/'+await db.put(image,'12345');
 const base={url:'https://example.com/item',photo,cny:null,kg:.5,weightSource:'default',priceSource:'unknown'};
 await db.transact(s=>s.china.push({id:requestId,userId:'12345',status:'pending',rate:.5,items:[base,{...base,cny:25,priceSource:'customer',kg:.3,weightSource:'type',kind:'light'}]}));
 const notices=[],{retryChina}=makeBatches({db,register:()=>({id:'12345'}),notify:r=>notices.push(r)});
 await assert.rejects(retryChina({id:9},requestId),{status:404});
 const result=await retryChina(user,requestId);
 assert.equal(result.improved,1);
 assert.equal(result.request.items[0].cny,20.2);assert.equal(result.request.items[0].kg,undefined);
 assert.equal(result.request.items[1].cny,25);assert.equal(result.request.items[1].kg,undefined);
 assert.equal(result.request.total,22.6);assert.equal(notices.length,1);
 assert.equal((await retryChina(user,requestId)).improved,0);assert.equal(notices.length,1);
 await db.transact(s=>{s.china[0].status='confirmed'});
 await assert.rejects(retryChina(user,requestId),{status:409});
});

test('China parts freeze rates and validity; old fees are not applied to new quotes', async()=>{
 const db=makeStore({init:()=>({china:[],rates:{CNY:.5},chinaPricing:{shippingPerKg:25,commissionPercent:10,quoteValidityDays:2}})});
 const image=await require('sharp')({create:{width:100,height:100,channels:3,background:'white'}}).png().toBuffer();
 const photo='/media/'+await db.put(image,'12345');
 const rows=[{url:'https://example.com/item',photo,qty:2,size:'M',color:'Красный',comment:'P98',kind:'underwear'}];
 const {appendChina,finishChina}=makeBatches({db,register:()=>({id:'12345'}),notify:()=>{}});
 await appendChina(user,'china-new-draft',0,rows);
 await db.transact(s=>{s.rates.CNY=1;s.chinaPricing={shippingPerKg:100,commissionPercent:50,quoteValidityDays:5}});
 assert.equal((await appendChina(user,'china-new-draft',0,rows)).count,1);
 await assert.rejects(appendChina(user,'china-new-draft',0,[{...rows[0],qty:3}]),{status:409});
 const second=await appendChina(user,'china-new-draft',1,rows);
 assert.equal(second.count,2);
 const r=await finishChina(user,'china-new-draft',2);
 assert.equal(r.rate,.5);assert.equal(r.shippingPerKg,undefined);assert.equal(r.commissionPercent,undefined);assert.equal(r.quoteValidityDays,2);
 assert.equal(r.shipping,undefined);assert.equal(r.kg,undefined);assert.equal(r.priceOnly,true);
 assert.equal(r.items[0].qty,2);assert.equal(r.items[0].color,'Красный');
});

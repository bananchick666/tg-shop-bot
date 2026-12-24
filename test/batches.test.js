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
  assert.equal(first.items[0].kg,1.1);
  assert.equal(first.items[0].priceSource,'customer');
  assert.equal(first.items[0].url,item.url);
  assert.equal(first.total,null);
  await correctChina(user,requestId,values);
  assert.equal(notices.length,1);
  const done=await correctChina(user,requestId,[{index:2,cny:75,kind:'light'}]);
  assert.equal(done.status,'estimated');
  assert.equal(done.cny,200);
  assert.equal(done.shipping,38);
  assert.equal(done.goods,100);
  assert.equal(done.total,138);
  assert.equal(notices.length,2);
  assert.equal((await db.read()).china[0].total,138);
  await db.transact(s=>{s.china[0].status='confirmed'});
  await assert.rejects(correctChina(user,requestId,[{index:2,cny:56}]),{status:409});
});
test('China customer pricing is atomic and refuses invalid and automatically priced rows',async()=>{
  const {db,notices,correctChina}=setup();
  for(const rows of [[],[null],[{index:2,cny:'5.001'}],[{index:'2',cny:5}],[{index:1,cny:0.01}],
      [{index:0,cny:95},{index:0,cny:45}],[{index:0,kind:'__proto__'}],[{index:3,cny:5}],
      [{index:0,kg:0.001}],[{index:2,cny:'12BYN'}],[{index:0,cny:95},{index:2,cny:-1}]]){
    await assert.rejects(correctChina(user,requestId,rows),err=>[400,409].includes(err.status));
  }
  assert.equal((await db.read()).china[0].items[0].cny,null);
  assert.equal(notices.length,0);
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

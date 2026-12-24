'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const express=require('express');
const {makeStore}=require('../lib/storage');
const {initialState,upsertProduct,checkout}=require('../lib/shop');
const {customerCancel}=require('../lib/options');
const r=require('../lib/rewards');
const start=Date.parse('2026-03-01T10:00:00Z');
const week=7*86400000;
function init(){
  const s=initialState();
  s.clients=[{id:'51',no:'10001'},{id:'52',no:'10002'},{id:'53',no:'10003'}];
  return s;
}
const sample=(o={})=>({id:'O1',userId:'52',status:'completed',paid:true,total:150.10,rewardsVersion:1,...o});

test('referral attribution and settlement are one-off, reversal is atomic and never backfills old orders',()=>{
  const s=init();
  assert.equal(r.refer(s,s.clients[0],'ref_10001'),false);
  assert.equal(r.refer(s,s.clients[1],'ref_10001'),true);
  assert.equal(r.refer(s,s.clients[1],'ref_10003'),false);
  assert.equal(r.refer(s,s.clients[0],'ref_10002'),false);
  assert.equal(r.summary(s,'51').referrals,1);
  r.settle(s,sample({rewardsVersion:undefined}));r.settle(s,sample({paid:false}));
  assert.equal(r.summary(s,'51').balance,0);
  const o=sample();s.orders.push(o);r.settle(s,o);r.settle(s,o);
  assert.equal(r.summary(s,'51').balance,7.51);
  assert.equal(r.summary(s,'52').credits,3);
  assert.equal(r.summary(s,'53').balance,0);
  o.status='cancelled';r.settle(s,o);r.settle(s,o);
  assert.equal(r.summary(s,'51').balance,0);
  assert.equal(r.summary(s,'52').credits,0);
});
test('weekly coupons are bound to account, idempotent and only available once per week',()=>{
  const s=init();
  const prize=r.spin(s,'51','weekly','request-01',start,()=>49);
  assert.equal(prize.kind,'discount');assert.equal(prize.amount,5);
  assert.equal(r.spin(s,'51','weekly','request-01',start+1).code,prize.code);
  assert.equal(r.summary(s,'51',start+1).nextAt,start+week);
  assert.throws(()=>r.spin(s,'51','weekly','request-02',start+week-1),{status:409});
  assert.equal(r.coupon(s,'52',prize.code),null);
  const award=r.coupon(s,'51',prize.code);assert.equal(award.discount,5);
  award.used=true;assert.equal(r.coupon(s,'51',prize.code),null);
  assert.equal(r.spin(s,'51','weekly','request-02',start+week,()=>50).amount,10);
});
test('super spins use 10/10/10/70 odds, grant gift, credit and private codes and cannot overspend',()=>{
  const s=init();const o=sample({total:200});
  assert.throws(()=>r.spin(s,'52','super','request-01'),{status:409});r.settle(s,o);
  const results=[0,10,20,30].map((n,i)=>r.spin(s,'52','super','request-0'+i,start,()=>n));
  assert.deepEqual(results.map(x=>[x.kind,x.amount]),[['discount',20],['bonus',10],['gift',10],['discount',5]]);
  assert.equal(r.summary(s,'52').balance,10);assert.equal(r.summary(s,'52').credits,0);
  assert.throws(()=>r.spin(s,'52','super','request-05'),{status:409});
  const gift=r.coupon(s,'52',results[2].code);
  assert.throws(()=>r.redeem(s,'52',[{price:11}],1100,0,gift,0),{status:409});
  assert.throws(()=>r.redeem(s,'52',[{price:11}],1100,0,null,11),{status:409});
  assert.equal(r.summary(s,'52').balance,10);
  const result=r.redeem(s,'52',[{price:8},{price:10,qty:2},{price:15}],4300,0,gift,7.25);
  assert.deepEqual(result,{total:25.75,giftDiscount:10,bonusSpent:7.25});
  assert.equal(r.summary(s,'52').balance,2.75);
  gift.used=true;
  const cancelled=sample({...result,id:'O2',status:'cancelled',code:gift.code});
  r.settle(s,cancelled);r.settle(s,cancelled);
  assert.equal(r.summary(s,'52').balance,10);
  assert.ok(r.coupon(s,'52',gift.code));
  assert.throws(()=>r.settle(s,{...o,status:'cancelled'}),{status:409});
});
test('owner can replace prizes and rules but not create hidden odds or empty winning segments',()=>{
  const s=init();const data=r.config(s);
  assert.equal(data.threshold,50);assert.equal(data.referralPercent,5);
  assert.throws(()=>r.configure(s,{...data,threshold:0}),{status:400});
  assert.throws(()=>r.configure(s,{...data,super:{enabled:true,prizes:[{kind:'discount',amount:3,weight:75}]}}),{status:400});
  assert.throws(()=>r.configure(s,{...data,weekly:{enabled:true,prizes:[{kind:'bonus',amount:0,weight:100}]}}),{status:400});
  r.configure(s,{...data,referralPercent:8,threshold:100,weekly:{enabled:false,prizes:data.weekly.prizes}});
  assert.equal(r.summary(s,'51').threshold,100);
  assert.throws(()=>r.spin(s,'52','weekly','request-06'),{status:409});
});
test('checkout retries, stale totals and cancellation preserve wallet, stock and gift redemption',async()=>{
  const db=makeStore({init}),buyer={id:52};
  const body=await db.transact(s=>{
    const item=upsertProduct(s,{name:'Тест',category:'tech',price:9.75,stock:4});
    r.settle(s,sample({total:120}));
    r.spin(s,'52','super','bonus-001',start,()=>10);
    const gift=r.spin(s,'52','super','gift-002',start,()=>20);
    return {requestId:'checkout-00001',code:gift.code,items:[{id:item.id,qty:3}],delivery:'pickup',bonusSpent:5.25,expectedTotal:14.25};
  });
  const charge=payload=>db.transact(s=>checkout(s,payload,buyer));
  await assert.rejects(charge({...body,expectedTotal:0}),{status:409});
  assert.equal(r.summary(await db.read(),'52').balance,10);
  const [first,retry]=await Promise.all([charge(body),charge(body)]);
  assert.equal(first.order.total,14.25);assert.equal(first.order.giftDiscount,9.75);
  assert.equal(retry.duplicate,true);assert.equal(retry.order.id,first.order.id);
  const charged=await db.read();
  assert.equal(r.summary(charged,'52').balance,4.75);
  assert.equal(charged.products[0].stock,1);
  assert.equal(r.coupon(charged,'52',body.code),null);
  await db.transact(s=>customerCancel(s,buyer,first.order.id,{confirmed:true}));
  const after=await db.read();
  assert.equal(r.summary(after,'52').balance,10);assert.ok(r.coupon(after,'52',body.code));
  assert.equal(after.products[0].stock,4);
});
async function startApi(t,options={}){
  const db=makeStore({init});
  const app=express();app.use(express.json());
  app.use((req,res,next)=>{const id=req.get('test-session');if(id)req.user={id:Number(id)};req.admin=id==='51';next()});
  const jobs=r.mount(app,{db,adminId:'51',schedule:false,now:()=>start,...options});
  app.use((e,req,res,next)=>res.status(e.status||500).json({error:e.message}));
  const server=app.listen(0,'127.0.0.1');await new Promise(res=>server.once('listening',res));t.after(()=>server.close());
  async function call(id,path,body,status=200,verb){
    const res=await fetch('http://127.0.0.1:'+server.address().port+'/api/rewards'+path,{method:verb||(body?'POST':'GET'),headers:{'test-session':id,'content-type':'application/json'},body:body?JSON.stringify(body):undefined});
    const raw=await res.text();assert.equal(res.status,status,raw);return JSON.parse(raw);
  }
  return {jobs,db,call};
}
test('only owner can set balances, all edits are recorded privately and conflict on concurrent use',async t=>{
  const {db,call}=await startApi(t);
  const path='/admin/accounts/10002';
  await call('52',path,null,403);
  await call('51','/admin/accounts/10004',null,404);
  const before=await call('51',path);
  assert.equal(before.balance,0);assert.equal(before.credits,0);
  const change={balance:20.55,credits:3,note:'Служебное начисление',version:before.version};
  await call('52',path,change,403);
  for(const invalid of [{balance:-2},{balance:0.005},{credits:2.1},{credits:-1},{note:' '},{note:123}])
    await call('51',path,{...change,...invalid},400);
  const first=await call('51',path,change);
  assert.equal(first.balance,20.55);assert.equal(first.credits,3);
  assert.equal(first.audit[0].note,change.note);assert.equal(first.audit[0].actor,'51');
  await call('51',path,change,409);
  const user=await call('52','');
  assert.equal(user.history[0].amount,20.55);assert.equal(user.history[0].credits,3);
  assert.ok(!JSON.stringify(user).includes(change.note));
  await db.transact(s=>r.redeem(s,'52',[{price:10}],1000,0,null,5));
  await call('51',path,{...change,version:first.version,balance:0},409);
  const after=await call('51',path);assert.equal(after.balance,15.55);
  const last=await call('51',path,{...change,version:after.version,balance:0,credits:0});
  assert.equal(last.credits,0);assert.equal(last.balance,0);
  assert.equal(last.audit.length,2);
});
test('draws verify purchase and membership, recheck at draw time and notify exactly once',async t=>{
  const events=[];
  let unavailable=false;let subscribed=new Set(['52','53']);
  const {db,call,jobs}=await startApi(t,{bot:{reply:async(id,text)=>events.push([id,text])},
    member:async(channel,id)=>{assert.equal(channel,'@myshop');if(unavailable)throw Error('offline');return subscribed.has(String(id))}});
  await call('','',null,401);await call('53','/admin',null,403);
  const body={title:'Весна',prizes:['Кеды'],endAt:start+120000,minSpend:50,minRefs:0,channel:'@myshop'};
  await call('52','/admin/draws',body,403);
  const draw=await call('51','/admin/draws',body);
  const path='/draws/'+draw.id+'/enter';
  await call('51',path,{},403);await call('52',path,{},409);
  await db.transact(s=>{s.orders.push(sample(),sample({id:'O3',userId:'53'}))});
  await call('52',path,{});await call('52',path,{});await call('53',path,{});
  const view=await call('52','');assert.equal(view.draws[0].count,2);assert.equal(view.draws[0].participants,undefined);
  await call('51','/admin/draws',{...body,id:draw.id,minRefs:3},409);
  await jobs.tick(start+119999);assert.equal(events.length,0);
  unavailable=true;await jobs.tick(start+120000);assert.equal(events.length,0);
  unavailable=false;subscribed.delete('52');await jobs.tick(start+120001);await jobs.tick(start+120002);
  assert.deepEqual(events.map(x=>String(x[0])).sort(),['51','53']);
  const admin=await call('51','/admin');assert.equal(admin.draws[0].winners[0].userId,'53');
  const publicView=await call('52','');assert.equal(publicView.draws[0].winners[0].userId,undefined);
  await call('51','/admin/draws/'+draw.id,null,200,'DELETE');
  assert.equal((await call('52','')).draws.length,0);
});

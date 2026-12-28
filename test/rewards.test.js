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
function useLegacyWheels(s){
  const data=r.config(s);
  data.weekly.prizes=[{kind:'discount',amount:5,weight:50},{kind:'discount',amount:10,weight:50}];
  data.super.prizes=[{kind:'discount',amount:20,weight:10},{kind:'bonus',amount:10,weight:10},{kind:'gift',amount:10,weight:10},{kind:'discount',amount:5,weight:70}];
  r.configure(s,data);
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
  const s=init();useLegacyWheels(s);
  const prize=r.spin(s,'51','weekly','request-01',start,()=>49);
  assert.equal(prize.kind,'discount');assert.equal(prize.amount,5);
  assert.equal(r.spin(s,'51','weekly','request-01',start+1).code,prize.code);
  assert.equal(r.summary(s,'51',start+1).nextAt,start+week);
  assert.throws(()=>r.spin(s,'51','weekly','request-02',start+week-1),{status:409});
  assert.equal(r.coupon(s,'52',prize.code,start),null);
  const award=r.coupon(s,'51',prize.code,start);assert.equal(award.discount,5);
  award.used=true;assert.equal(r.coupon(s,'51',prize.code,start),null);
  assert.equal(r.spin(s,'51','weekly','request-02',start+week,()=>50).amount,10);
});
test('super spins use 10/10/10/70 odds, grant gift, credit and private codes and cannot overspend',()=>{
  const s=init();useLegacyWheels(s);const o=sample({total:200});
  assert.throws(()=>r.spin(s,'52','super','request-01'),{status:409});r.settle(s,o);
  const results=[0,10,20,30].map((n,i)=>r.spin(s,'52','super','request-0'+i,start,()=>n));
  assert.deepEqual(results.map(x=>[x.kind,x.amount]),[['discount',20],['bonus',10],['gift',10],['discount',5]]);
  assert.equal(r.summary(s,'52').balance,10);assert.equal(r.summary(s,'52').credits,0);
  assert.throws(()=>r.spin(s,'52','super','request-05'),{status:409});
  const gift=r.coupon(s,'52',results[2].code,start);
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
  assert.ok(r.coupon(s,'52',gift.code,start));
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
    const item=upsertProduct(s,{name:'Тест',category:'tech',price:9.75,stock:4});useLegacyWheels(s);
    r.settle(s,sample({total:120}));
    r.spin(s,'52','super','bonus-001',start,()=>10);
    const gift=r.spin(s,'52','super','gift-002',start,()=>20);
    return {requestId:'checkout-00001',code:gift.code,items:[{id:item.id,qty:3}],delivery:'pickup',bonusSpent:5.25,expectedTotal:14.25};
  });
  const charge=payload=>db.transact(s=>checkout(s,payload,buyer,start));
  await assert.rejects(charge({...body,expectedTotal:0}),{status:409});
  assert.equal(r.summary(await db.read(),'52').balance,10);
  const [first,retry]=await Promise.all([charge(body),charge(body)]);
  assert.equal(first.order.total,14.25);assert.equal(first.order.giftDiscount,9.75);
  assert.equal(retry.duplicate,true);assert.equal(retry.order.id,first.order.id);
  const charged=await db.read();
  assert.equal(r.summary(charged,'52').balance,4.75);
  assert.equal(charged.products[0].stock,1);
  assert.equal(r.coupon(charged,'52',body.code,start),null);
  await db.transact(s=>customerCancel(s,buyer,first.order.id,{confirmed:true}));
  const after=await db.read();
  assert.equal(r.summary(after,'52').balance,10);assert.ok(r.coupon(after,'52',body.code,start));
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
  await call('51','/admin/draws/'+draw.id,null,409,'DELETE');
  assert.equal((await call('52','')).draws.length,1);
});

test('super purchase amounts accumulate across orders, carry an exact remainder and reverse without double credit',()=>{
  const s=init();
  const o1=sample({id:'O1',total:30}),o2=sample({id:'O2',total:20}),o3=sample({id:'O3',total:130});
  s.orders.push(o1,o2,o3);
  assert.equal(r.summary(s,'52').credits,0);
  r.settle(s,o1);r.settle(s,o1);
  assert.deepEqual([r.summary(s,'52').credits,r.summary(s,'52').progress],[0,30]);
  r.settle(s,o2);r.settle(s,o2);
  assert.deepEqual([r.summary(s,'52').credits,r.summary(s,'52').progress],[1,0]);
  r.settle(s,o3);
  assert.deepEqual([r.summary(s,'52').credits,r.summary(s,'52').progress],[3,30]);
  o2.status='cancelled';r.settle(s,o2);r.settle(s,o2);
  assert.deepEqual([r.summary(s,'52').credits,r.summary(s,'52').progress],[3,10]);
  o1.status='cancelled';r.settle(s,o1);
  assert.deepEqual([r.summary(s,'52').credits,r.summary(s,'52').progress],[2,30]);
  const attempt=r.spin(s,'52','super','spent-001',start,()=>70);assert.ok(attempt.code);
  o3.status='cancelled';
  assert.throws(()=>r.settle(s,o3),{status:409});
  assert.deepEqual([r.summary(s,'52').credits,r.summary(s,'52').progress],[1,30]);
  assert.ok(o3.rewardSettlement);
});

test('legacy zero-credit purchases carry forward once; legacy credited orders retain their recorded grants',()=>{
  const s=init();
  const zero=sample({id:'L0',total:30,rewardSettlement:{credits:0,referrer:null,referral:0}});
  const credited=sample({id:'L1',total:99,rewardSettlement:{credits:1,referrer:null,referral:0}});
  s.benefits={accounts:{52:{funds:0,credits:1,coupons:[],spins:[],history:[]}},refs:{},draws:[],notices:[]};
  const next=sample({id:'N1',total:20});
  s.orders.push(zero,credited,next);
  assert.deepEqual([r.summary(s,'52').credits,r.summary(s,'52').progress],[1,30]);
  r.settle(s,next);r.settle(s,next);
  assert.deepEqual([r.summary(s,'52').credits,r.summary(s,'52').progress],[2,0]);
  assert.equal(zero.rewardSettlement.superPaid,3000);
  assert.equal(credited.rewardSettlement.superPaid,undefined);
  credited.status='cancelled';r.settle(s,credited);
  assert.deepEqual([r.summary(s,'52').credits,r.summary(s,'52').progress],[1,0]);
  zero.status='cancelled';r.settle(s,zero);
  assert.deepEqual([r.summary(s,'52').credits,r.summary(s,'52').progress],[0,20]);
});

test('threshold edits apply only to the unallocated amount; reversal honors stored historical costs',()=>{
  const s=init(),o=sample({total:130});
  s.orders.push(o);r.settle(s,o);
  const data=r.config(s);r.configure(s,{...data,threshold:20});
  assert.deepEqual([r.summary(s,'52').credits,r.summary(s,'52').progress],[3,10]);
  r.configure(s,{...r.config(s),threshold:100});
  assert.deepEqual([r.summary(s,'52').credits,r.summary(s,'52').progress],[3,10]);
  o.status='cancelled';r.settle(s,o);
  assert.deepEqual([r.summary(s,'52').credits,r.summary(s,'52').progress],[0,0]);
});

test('owner can configure Nothing (0) as a real zero reward without granting coupons or balance',()=>{
  const s=init();let data=r.config(s);
  for(const key of ['weekly','super'])data[key]={enabled:true,prizes:[{kind:'none',amount:0,weight:90},{kind:'discount',amount:5,weight:10}]};
  assert.throws(()=>r.configure(s,{...data,weekly:{...data.weekly,prizes:[{kind:'none',amount:1,weight:90},data.weekly.prizes[1]]}}),{status:400});
  r.configure(s,data);
  r.settle(s,sample({total:50}));
  const weekly=r.spin(s,'52','weekly','nothing-1',start,()=>0);
  const superPrize=r.spin(s,'52','super','nothing-2',start,()=>0);
  for(const result of [weekly,superPrize])assert.deepEqual([result.kind,result.amount,result.code,result.label],['none',0,'','Ничего (0)']);
  assert.equal(r.spin(s,'52','super','nothing-2',start+1).kind,'none');
  const profile=r.summary(s,'52',start);
  assert.equal(profile.credits,0);assert.equal(profile.balance,0);assert.equal(profile.freeReady,false);
  assert.deepEqual(profile.coupons,[]);
});

test('conservative default odds migrate only unchanged legacy prize lists and leave explicit settings alone',()=>{
  const s=init(),fresh=r.config(s);
  assert.deepEqual(fresh.weekly.prizes.map(p=>[p.kind,p.amount,p.weight]),[['none',0,60],['discount',5,30],['discount',10,10]]);
  assert.deepEqual(fresh.super.prizes.map(p=>[p.kind,p.amount,p.weight]),[['none',0,55],['discount',5,30],['discount',20,8],['bonus',10,4],['gift',10,3]]);
  useLegacyWheels(s);const legacy=r.config(s);
  delete s.benefits.rulesRevision;
  s.benefits.rules.referralPercent=6;s.benefits.rules.threshold=60;s.benefits.rules.weekly.enabled=false;
  s.benefits.rules.super.prizes[0].weight=11;s.benefits.rules.super.prizes[3].weight=69;
  const migrated=r.config(s);
  assert.deepEqual(migrated.weekly.prizes,fresh.weekly.prizes);
  assert.equal(migrated.weekly.enabled,false);
  assert.equal(migrated.referralPercent,6);assert.equal(migrated.threshold,60);
  assert.equal(migrated.super.prizes[0].weight,11);
  r.configure(s,legacy);
  assert.deepEqual(r.config(s),legacy);
});

test('2.2.1 migration improves only standard prize sets and removes monetary cap, preserving other terms',()=>{
 const old={referralPercent:7,threshold:60,couponDays:7,maxDiscount:10,
   weekly:{enabled:true,prizes:[{kind:'none',amount:0,weight:75},{kind:'discount',amount:5,weight:20},{kind:'discount',amount:10,weight:5}]},
   super:{enabled:true,prizes:[{kind:'none',amount:0,weight:70},{kind:'discount',amount:5,weight:22},{kind:'discount',amount:20,weight:3},{kind:'bonus',amount:10,weight:3},{kind:'gift',amount:10,weight:2}]}};
 const s=init();s.migrations={rewardOdds212:true};
 r.configure(s,old);
 s.benefits.rules.maxDiscount=10; // prior release record
 const issued=r.spin(s,'52','weekly','old-cap-221',start,()=>95);
 const a=s.benefits.accounts['52'];
 a.coupons[0].maxDiscount=10; a.spins[0].maxDiscount=10;
 s.benefits.rules.weekly.enabled=false;
 assert.equal(r.applyRecommendedOdds(s),true);
 const current=r.config(s);
 assert.equal(current.referralPercent,7);assert.equal(current.threshold,60);assert.equal(current.weekly.enabled,false);
 assert.equal(current.couponDays,7);assert.equal(current.maxDiscount,undefined);
 assert.deepEqual(current.weekly.prizes.map(p=>p.weight),[60,30,10]);
 assert.deepEqual(current.super.prizes.map(p=>p.weight),[55,30,8,4,3]);
 assert.equal(r.coupon(s,'52',issued.code,start).expiresAt,issued.expiresAt);
 assert.equal(r.summary(s,'52',start).coupons[0].maxDiscount,undefined);
 assert.equal(r.spin(s,'52','weekly','old-cap-221',start).maxDiscount,undefined);
 r.configure(s,{...current,weekly:{...current.weekly,enabled:true}});
 const next=r.spin(s,'52','weekly','new-cap-221',start+week,()=>95);
 assert.equal(next.maxDiscount,undefined);
 r.configure(s,{...current,maxDiscount:12,weekly:{enabled:true,prizes:[{kind:'none',amount:0,weight:80},{kind:'discount',amount:5,weight:20}]}});
 assert.equal(r.applyRecommendedOdds(s),false);
 assert.equal(r.config(s).weekly.prizes[0].weight,80);
 assert.equal(r.config(s).maxDiscount,undefined);
 const custom=init();
 const customWeekly={enabled:false,prizes:[{kind:'none',amount:0,weight:90},{kind:'discount',amount:10,weight:10}]};
 r.configure(custom,{...old,weekly:customWeekly,maxDiscount:12});
 assert.equal(r.applyRecommendedOdds(custom),true);
 assert.deepEqual(r.config(custom).weekly,customWeekly);
 assert.deepEqual(r.config(custom).super.prizes.map(p=>p.weight),[55,30,8,4,3]);
 assert.equal(r.config(custom).maxDiscount,undefined);
});

test('multiple public channels normalize safely, unique random permutation has no duplicates',()=>{
 assert.deepEqual(r.normalizeChannels({channels:['@ShopNews','https://t.me/ShopNews/','shop_second','@Third_Channel']}),['@shopnews','@shop_second','@third_channel']);
 assert.deepEqual(r.normalizeChannels({channel:'@oldchannel'}),['@oldchannel']);
 for(const channels of [['https://evil.example/username'],['https://t.me/+PrivateInvite'],['https://t.me/channel?tracking=1'],['@a b'],Array(11).fill('@shopnews'),'@shopnews'])assert.throws(()=>r.normalizeChannels({channels}),{status:400});
 const calls=[];
 const ids=r.shuffleEntries(['52','53','54','55','52'],n=>{calls.push(n);return 0});
 assert.deepEqual(ids,['53','54','55','52']);assert.deepEqual(calls,[4,3,2]);
 assert.throws(()=>r.shuffleEntries(['52','53'],n=>n),{status:500});
});

test('multi-channel giveaway verifies every channel, freezes draw order after deadline, never rerolls on temporary failures',async t=>{
 const events=[],checks=[],drawCalls=[];
 let botHasSecond=false,temporarilyUnavailable=false;
 const subscribed={first:new Set(['52','53','54','55']),second:new Set(['53','54','55'])};
 const {db,call,jobs}=await startApi(t,{
  token:'999:test',
  bot:{reply:async(id,text)=>events.push([id,text])},
  drawRandom:n=>{drawCalls.push(n);return 0},
  member:async(channel,id)=>{
   const key=channel.replace('@shop_','');
   checks.push([channel,String(id)]);
   if(String(id)==='999')return key==='first'||botHasSecond;
   if(temporarilyUnavailable&&String(id)==='53'&&key==='second')throw Error('Telegram temporary failure');
   return subscribed[key]?.has(String(id))||false;
  }
 });
 await db.transact(s=>{s.clients.push({id:'54',no:'10004'},{id:'55',no:'10005'})});
 const body={title:'Несколько каналов',prizes:['Первый приз','Второй приз'],endAt:start+120000,minSpend:0,minRefs:0,channels:['@shop_first','https://t.me/shop_second']};
 await call('51','/admin/draws',body,409);
 assert.deepEqual(checks.slice(0,2),[['@shop_first','999'],['@shop_second','999']]);
 botHasSecond=true;
 const draw=await call('51','/admin/draws',body);
 assert.deepEqual(draw.channels,['@shop_first','@shop_second']);
 const path='/draws/'+draw.id+'/enter';
 await call('51',path,{},403);
 const denied=await call('52',path,{},409);assert.match(denied.error,/@shop_second/);
 subscribed.second.add('52');
 for(const id of ['52','53','54','55'])await call(id,path,{});
 await call('53',path,{});
 const joined=await call('53','');assert.equal(joined.draws[0].count,4);
 assert.deepEqual(joined.draws[0].channels,['@shop_first','@shop_second']);
 assert.equal(joined.draws[0].entries,undefined);
 await jobs.tick(start+119999);assert.equal(drawCalls.length,0);
 temporarilyUnavailable=true;await jobs.tick(start+120000);assert.equal(events.length,0);
 const snapshot=(await db.read()).benefits.draws[0];
 assert.deepEqual(snapshot.drawOrder,['53','54','55','52']);
 assert.deepEqual(drawCalls,[4,3,2]);assert.equal(snapshot.closedAt,undefined);
 assert.equal((await call('52','')).draws[0].drawOrder,undefined);
 // Candidate 53 has left one channel. No redraw of a new random order.
 temporarilyUnavailable=false;subscribed.second.delete('53');
 await jobs.tick(start+120001);await jobs.tick(start+120002);
 assert.deepEqual(drawCalls,[4,3,2]);
 const final=(await db.read()).benefits.draws[0];assert.ok(final.closedAt);
 assert.deepEqual(final.winners,[{userId:'54',prize:'Первый приз'},{userId:'55',prize:'Второй приз'}]);
 assert.deepEqual(events.map(x=>String(x[0])).sort(),['51','54','55']);
 const view=await call('52','');assert.equal(view.draws[0].drawOrder,undefined);
 assert.ok(view.draws[0].winners.every(w=>!w.userId));
 await call('53',path,{},409);
});


test('full percentage applies to new and previously capped coupons, lifetime and existing orders unchanged',()=>{
 const s=init(),rules=r.config(s),buyer={id:52};
 r.configure(s,{...rules,couponDays:7,maxDiscount:5,weekly:{enabled:true,prizes:[{kind:'discount',amount:20,weight:90},{kind:'none',amount:0,weight:10}]}});
 const prize=r.spin(s,'52','weekly','cap-0001',start,()=>0);
 const legacy={code:'WHEEL-RLEGACY',discount:20,kind:'discount',amount:20,label:'Скидка 20%',used:false,maxDiscount:5};
 s.benefits.accounts['52'].coupons.push(legacy);
 const product=upsertProduct(s,{name:'Тест',category:'tech',price:100,stock:10});
 const checkoutBody={requestId:'cap-order-001',items:[{id:product.id}],delivery:'pickup',code:prize.code};
 const {validatePromo}=require('../lib/shop');
 assert.equal(prize.expiresAt,start+7*86400000);
 assert.equal(prize.maxDiscount,undefined);
 const checked=validatePromo(s,prize.code,52,start);
 assert.equal(checked.maxDiscount,undefined);assert.equal(checked.expiresAt,prize.expiresAt);
 assert.throws(()=>checkout(s,{...checkoutBody,expectedTotal:95},buyer,start),{status:409});
 r.configure(s,{...r.config(s),couponDays:1,maxDiscount:1});
 assert.equal(r.coupon(s,'52',prize.code,start).expiresAt,start+7*86400000);
 const first=checkout(s,{...checkoutBody,expectedTotal:80},buyer,start).order;
 assert.equal(first.total,80);assert.equal(first.discountAmount,20);
 assert.throws(()=>checkout(s,{...checkoutBody,requestId:'cap-order-002'},buyer,start),{status:409});
 assert.equal(validatePromo(s,legacy.code,52,start).maxDiscount,undefined);
 const legacyOrder=checkout(s,{...checkoutBody,requestId:'cap-order-003',code:legacy.code},buyer,start+365*86400000).order;
 assert.equal(legacyOrder.total,80);
 assert.equal(checkout(s,checkoutBody,buyer,start+365*86400000).order.id,first.id);
 const next=r.spin(s,'52','weekly','cap-0002',start+week,()=>0);
 assert.equal(next.maxDiscount,undefined);assert.equal(r.coupon(s,'52',next.code,next.expiresAt),null);
 assert.ok(!r.summary(s,'52',next.expiresAt).coupons.some(c=>c.code===next.code));
 assert.throws(()=>checkout(s,{...checkoutBody,requestId:'cap-order-004',code:next.code},buyer,next.expiresAt),{status:409});
});

test('per-channel checklist never treats unknown membership as positive, and is only a snapshot, not an entry',async t=>{
 let unknown=true,second=false;
 const {db,call}=await startApi(t,{member:async(ch)=>{if(ch==='@shop_two'&&unknown)throw Error('offline');return ch==='@shop_one'||second}});
 const draw=await call('51','/admin/draws',{title:'Список',prizes:['Подарок'],endAt:start+120000,minSpend:0,minRefs:0,channels:['@shop_one','@shop_two']});
 const path='/draws/'+draw.id;
 const first=await call('52',path+'/check',{});
 assert.deepEqual(first.channels,[{channel:'@shop_one',status:'subscribed'},{channel:'@shop_two',status:'unknown'}]);
 assert.equal(first.checkedAt,start);assert.equal(first.joined,false);
 await call('52',path+'/enter',{},409);
 unknown=false;
 const secondCheck=await call('52',path+'/check',{});
 assert.equal(secondCheck.channels[1].status,'not_subscribed');
 second=true;assert.equal((await call('52',path+'/check',{})).channels[1].status,'subscribed');
 second=false;await call('52',path+'/enter',{},409);
 assert.equal((await db.read()).benefits.draws[0].entries.length,0);
 second=true;await call('52',path+'/enter',{});
 assert.equal((await call('52',path+'/check',{})).joined,true);
});

test('draw receipt is fixed and private audit is visible only to owner; fulfillment is idempotent and results are protected',async t=>{
 const notices=[];
 const {db,call,jobs}=await startApi(t,{bot:{reply:async(id,text)=>notices.push([id,text])},drawRandom:n=>0,member:async()=>true});
 const draw=await call('51','/admin/draws',{title:'Приз',prizes:['Подарок'],endAt:start+120000,minSpend:0,minRefs:0,channels:['@shop_one']});
 await call('52','/draws/'+draw.id+'/enter',{});
 await call('51','/admin/draws/'+draw.id,null,409,'DELETE');
 await jobs.tick(start+120000);
 const owner=(await call('51','/admin')).draws[0];
 const publicView=(await call('52','')).draws[0];
 assert.equal(owner.receipt.verified,true);
 assert.equal(owner.receipt.audit[0].no,'10002');
 assert.equal(owner.receipt.hash,publicView.receipt.hash);
 assert.equal(publicView.receipt.audit,undefined);assert.equal(publicView.drawSalt,undefined);assert.equal(publicView.drawAudit,undefined);
 assert.equal(publicView.winners[0].fulfilledAt,null);
 const path='/admin/draws/'+draw.id+'/winners/0/fulfill';
 await call('52',path,{},403);
 const result=await call('51',path,{});assert.equal(result.fulfilledAt,start);
 assert.deepEqual(await call('51',path,{}),result);
 await jobs.tick(start+120001);await jobs.tick(start+120002);
 assert.equal(notices.filter(x=>x[1].includes('Выдача приза')).length,1);
 assert.equal((await call('52','')).draws[0].winners[0].fulfilledAt,start);
 assert.equal((await call('53','')).draws[0].winners[0].fulfilledAt,undefined);
 await call('51','/admin/draws/'+draw.id,null,409,'DELETE');
});

test('cart limit applies inclusively to all goods before discounts or bonuses; rejected checkout changes nothing',async()=>{
 const db=makeStore({init}),buyer={id:52};
 const {upsertPromo}=require('../lib/shop');
 const fixture=await db.transact(s=>{
   const rules=r.config(s);r.configure(s,{...rules,weekly:{enabled:true,prizes:[{kind:'discount',amount:20,weight:90},{kind:'none',amount:0,weight:10}]}});
   const prize=r.spin(s,'52','weekly','limit-100-test',start,()=>0);
   s.benefits.accounts['52'].funds=2500;
   const a=upsertProduct(s,{name:'40 BYN',category:'tech',price:40,stock:10});
   const b=upsertProduct(s,{name:'60 BYN',category:'tech',price:60,stock:10});
   const c=upsertProduct(s,{name:'60.01 BYN',category:'tech',price:60.01,stock:10});
   const d=upsertProduct(s,{name:'100.01 BYN',category:'tech',price:100.01,stock:10});
   const e=upsertProduct(s,{name:'Sample',category:'perfume',price:200,samplePrice:20,stock:10});
   upsertPromo(s,{code:'LIMIT20',discount:20});
   return {a:a.id,b:b.id,c:c.id,d:d.id,e:e.id,code:prize.code};
 });
 const {a,b,c,d,e,code}=fixture,base={delivery:'pickup',payment:'cash'};
 const order=(requestId,items,extra={})=>db.transact(s=>checkout(s,{...base,requestId,items,...extra},buyer,start));
 const snapshot=await db.read();
 assert.equal(r.config(snapshot).discountCartLimit,100);
 for(const items of [[{id:a},{id:c}],[{id:d}],[{id:a,qty:3}]]){
   await assert.rejects(order('reject-wheel',items,{code}),{status:409});
   await assert.rejects(order('reject-manual',items,{code:'LIMIT20'}),{status:409});
   await assert.rejects(order('reject-bonus',items,{bonusSpent:1}),{status:409});
 }
 const after=await db.read();
 assert.deepEqual(after,snapshot);
 const exact=await order('limit-exact-01',[{id:a},{id:b}],{code,bonusSpent:10,expectedTotal:70});
 assert.equal(exact.order.total,70);assert.equal(exact.order.discountAmount,20);assert.equal(exact.order.bonusSpent,10);
 assert.equal((await order('limit-exact-01',[{id:a},{id:b}],{code,bonusSpent:10})).duplicate,true);
 const sampleOrder=await order('limit-sample-01',[{id:a,qty:2},{id:e,sample:true}],{code:'LIMIT20',bonusSpent:5,expectedTotal:75});
 assert.equal(sampleOrder.order.total,75);
 const fullPrice=await order('limit-full-01',[{id:a},{id:c}]);
 assert.equal(fullPrice.order.total,100.01);
 assert.equal(r.summary(await db.read(),'52').balance,10);
});

test('owner can change cart limit; legacy rules default to 100 and existing orders and balances are preserved',async t=>{
 const {db,call}=await startApi(t);
 const old=await db.transact(s=>{
   const rules=r.config(s);delete rules.discountCartLimit;rules.discountItemLimit=100;s.benefits={accounts:{},refs:{},draws:[],notices:[],rules};
   return r.config(s);
 });
 assert.equal(old.discountCartLimit,100);assert.equal(old.discountItemLimit,undefined);
 await call('52','/admin/settings',{...old,discountCartLimit:150},403);
 for(const limit of [-1,1.001,'150',null])await call('51','/admin/settings',{...old,discountCartLimit:limit},400);
 const saved=await call('51','/admin/settings',{...old,discountCartLimit:150.01});
 assert.equal(saved.discountCartLimit,150.01);
 assert.equal((await call('52','')).rules.discountCartLimit,150.01);
 await db.transact(s=>{
   const p=upsertProduct(s,{name:'150.01',category:'tech',price:150.01,stock:2});
   const {upsertPromo}=require('../lib/shop');upsertPromo(s,{code:'LIMIT10',discount:10});
   r.refer(s,s.clients[1],'ref_10001');
   r.settle(s,sample({total:150.01}));
   const order=checkout(s,{requestId:'higher-limit-01',items:[{id:p.id}],delivery:'pickup',code:'LIMIT10',bonusSpent:0}, {id:52},start).order;
   assert.equal(order.total,135.01);
   const now=r.config(s);r.configure(s,{...now,discountCartLimit:0});
   assert.equal(r.config(s).discountCartLimit,0);
   assert.equal(r.summary(s,'51').balance,7.5); // referral accrual remains unchanged
   const oldBody={requestId:'higher-limit-01',items:[{id:p.id}],delivery:'pickup',code:'LIMIT10'};
   assert.equal(checkout(s,oldBody,{id:52},start).order.total,135.01);
   assert.throws(()=>checkout(s,{...oldBody,requestId:'new-limit-00'},{id:52},start),{status:409});
   r.configure(s,{...now,discountCartLimit:75});
   const {discountCartLimit,...partial}=r.config(s);r.configure(s,partial);
   assert.equal(r.config(s).discountCartLimit,75);
 });
});


test('private administrator cannot enter a giveaway and does not receive automatic draw-result notices',async t=>{
 const events=[];
 const {db,call,jobs}=await startApi(t,{privateAdminIds:['52'],bot:{reply:async(id,text)=>events.push([id,text])},member:async()=>true});
 const draw=await call('51','/admin/draws',{title:'Служебный тест',prizes:['Подарок'],endAt:start+120000,minSpend:0,minRefs:0,channel:'@myshop'});
 const path='/draws/'+draw.id+'/enter';
 await call('52',path,{},403);
 await call('53',path,{});
 await jobs.tick(start+120001);
 assert.deepEqual(events.map(x=>String(x[0])).sort(),['51','53']);
 assert.equal(events.some(([id])=>String(id)==='52'),false);
});

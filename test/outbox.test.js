'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {makeStore}=require('../lib/storage');
const {enqueue,list,retry,track,setConsent,scanMarketing,makeOutbox}=require('../lib/outbox');
const {makeApp}=require('../lib/http');
const {initialState}=require('../lib/shop');
const {createHmac}=require('node:crypto');
const DAY=86400000;
test('outbox atomically commits, honors leases, retries after restart and permits final retry',async()=>{
 const db=makeStore({init:()=>({orders:[]})});let now=Date.now(),attempts=0,fail=true;
 const send=async()=>{attempts++;await new Promise(r=>setImmediate(r));if(fail)throw Error('offline')};
 await assert.rejects(db.transact(s=>{enqueue(s,'notifyOrder',{id:'rolled-back'});throw Error('abort')}));
 assert.equal((await db.read()).outbox,undefined);
 const id=await db.transact(s=>{s.orders.push({id:'1'});return enqueue(s,'notifyOrder',s.orders[0],{now});});
 let worker=makeOutbox({db,send,clock:()=>now});
 let second=makeOutbox({db,send,clock:()=>now});
 assert.deepEqual(await Promise.all([worker.attempt(id),second.attempt(id)]),[false,false]);assert.equal(attempts,1);
 for(let i=1;i<5;i++){now=(await db.read()).outbox[0].due;worker=makeOutbox({db,send,clock:()=>now});await worker.tick();}
 assert.equal(attempts,5);const failed=list(await db.read())[0];assert.equal(failed.status,'failed');assert.equal(failed.reference,'1');
 assert.equal(failed.data,undefined);
 fail=false;await db.transact(s=>retry(s,id,now));assert.equal(await worker.attempt(id),true);
 assert.equal(attempts,6);assert.deepEqual(list(await db.read()),[]);assert.equal((await db.read()).outbox[0].data,undefined);
 assert.equal(await second.attempt(id),true);assert.equal(attempts,6);
});
test('lease surviving worker death allows retry only after deadline',async()=>{
 const db=makeStore({init:()=>({})});let now=Date.now(),attempts=0;
 const id=await db.transact(s=>enqueue(s,'notifyOrder',{id:'old'},{now}));
 await db.transact(s=>Object.assign(s.outbox[0],{lease:'dead-worker',leaseUntil:now+1000,tries:1}));
 const restarted=makeOutbox({db,clock:()=>now,send:async()=>attempts++});
 await restarted.tick();assert.equal(attempts,0);now+=1000;await restarted.tick();assert.equal(attempts,1);
});
test('marketing is opt-in, one combined message per day and cart reminder only once',async()=>{
 const db=makeStore({init:()=>({products:[{id:'p',name:'A',active:true,stock:0,price:100}],clients:[{id:'101',favorites:['p'],cart:[{id:'p',qty:1}]}]})});
 let now=Date.now(),sent=[];
 const scan=()=>db.transact(s=>scanMarketing(s,now));
 const worker=makeOutbox({db,send:async(method,data)=>sent.push({method,data}),clock:()=>now});
 await scan();assert.equal((await db.read()).outbox,undefined);
 await db.transact(s=>setConsent(s,s.clients[0],{favorites:true,cart:true},now));await scan();await worker.tick();assert.equal(sent.length,0);
 await db.transact(s=>{s.products[0].stock=2;s.products[0].price=90;});await scan();await worker.tick();
 assert.equal(sent.length,1);assert.match(sent[0].data.text,/снова в наличии/);
 await db.transact(s=>s.products[0].price=80);await scan();await worker.tick();assert.equal(sent.length,1);
 now+=DAY;await scan();await worker.tick();assert.equal(sent.length,2);assert.match(sent[1].data.text,/80 BYN/);
 now+=DAY;await scan();await worker.tick();assert.equal(sent.length,3);assert.match(sent[2].data.text,/корзине/);
 now+=DAY;await scan();await worker.tick();assert.equal(sent.length,3);
 // Turning off before a queued send cancels it, check again at delivery.
 await db.transact(s=>s.products[0].price=70);await scan();
 await db.transact(s=>setConsent(s,s.clients[0],{favorites:false,cart:false},now));
 await worker.tick();assert.equal(sent.length,3);
 // Re-enable opt-in: existing price/stock are new baseline, not a notification.
 now+=DAY;await db.transact(s=>setConsent(s,s.clients[0],{favorites:true,cart:false},now));await scan();
 await worker.tick();assert.equal(sent.length,3);
});
test('cart reminder is cancelled if basket changed before sending',async()=>{
 const db=makeStore({init:()=>({products:[{id:'p',name:'A',active:true,stock:2,price:10}],clients:[{id:'101',cart:[{id:'p',qty:1}]}]})});let now=Date.now(),sent=0;
 await db.transact(s=>setConsent(s,s.clients[0],{favorites:false,cart:true},now));now+=DAY;
 await db.transact(s=>scanMarketing(s,now));
 const queued=(await db.read()).outbox[0];assert.equal(queued.status,'pending');
 await db.transact(s=>{s.clients[0].cart=[];track(s.clients[0],s,now);});
 await makeOutbox({db,send:async()=>sent++,clock:()=>now}).tick();assert.equal(sent,0);
});
test('HTTP checkout survives Telegram failure, admin-only queue, consent and stored sold-out favorite',async t=>{
 const db=makeStore({init:initialState}),token='test-token';let calls=0;
 const bot={notifyOrder:async()=>{calls++;throw Error('offline')}};
 const app=makeApp({db,token,adminId:'100',bot,secret:'test',url:'https://example.org'});
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));t.after(()=>server.close());
 const root='http://127.0.0.1:'+server.address().port;
 function signed(id){const p=new URLSearchParams({auth_date:String(Math.floor(Date.now()/1000)),user:JSON.stringify({id})});const key=createHmac('sha256','WebAppData').update(token).digest();p.append('hash',createHmac('sha256',key).update([...p].map(pair=>pair.join('=')).join('\n')).digest('hex'));return p.toString()}
 const call=async(id,path,body,status=200)=>{
  const response=await fetch(root+'/api/'+path,{method:body?'POST':'GET',headers:{'content-type':'application/json','x-telegram-init-data':signed(id)},body:body?JSON.stringify(body):undefined});
  const result=await response.json();assert.equal(response.status,status,JSON.stringify(result));return result;
 };
 const p=await call(100,'admin/products',{category:'tech',name:'A',price:100,stock:1});
 await call(101,'account',{favorites:[p.id]});
 await call(101,'account/notifications',{favorites:true,cart:false});
 const req={requestId:'test-request',items:[{id:p.id,qty:1}],payment:'cash',delivery:'pickup'};
 const order=await call(101,'checkout',req);assert.equal(order.notified,false);assert.equal(calls,1);
 await call(101,'checkout',req);assert.equal(calls,1);
 await call(101,'admin/notifications',null,403);const jobs=await call(100,'admin/notifications');assert.equal(jobs.length,1);assert.equal(jobs[0].reference,order.order.id);
 await call(100,'admin/notifications/'+jobs[0].id+'/retry',{},409);
 // Sold-out product can remain in existing favorites even after save.
 await call(101,'account',{favorites:[p.id]});const snap=await call(101,'shop');assert.deepEqual(snap.client.favorites,[p.id]);assert.equal(snap.client.notificationWatch,undefined);
 await call(101,'admin/backup',null,403);await call(100,'admin/backup',null,409);
});
test('queued favorite notice does not send stale price or removed favorite',async()=>{
 const db=makeStore({init:()=>({products:[{id:'p',name:'A',active:true,stock:2,price:20}],clients:[{id:'101',favorites:['p']}]})});let now=Date.now(),sent=0;
 await db.transact(s=>setConsent(s,s.clients[0],{favorites:true,cart:false},now));
 await db.transact(s=>{s.products[0].price=10;scanMarketing(s,now);});
 await db.transact(s=>{s.products[0].price=25;});
 await makeOutbox({db,send:async()=>sent++,clock:()=>now}).tick();assert.equal(sent,0);
});

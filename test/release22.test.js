'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createHmac}=require('node:crypto'),{makeStore}=require('../lib/storage'),{makeApp}=require('../lib/http'),shop=require('../lib/shop');
const token='release-fixture-only';
function signed(id){const p=new URLSearchParams({auth_date:String(Math.floor(Date.now()/1000)),user:JSON.stringify({id,first_name:'Тест'})});p.append('hash',createHmac('sha256',createHmac('sha256','WebAppData').update(token).digest()).update([...p].map(pair=>pair.join('=')).join('\n')).digest('hex'));return p.toString();}
test('2.2 integrated variants, cost snapshot, payment outbox, review and customer privacy',async t=>{
 const db=makeStore({init:shop.initialState});let failClaim=true,claims=0;
 const bot=new Proxy({},{get:(_,key)=>async()=>{if(key==='notifyPaymentClaim'){claims++;if(failClaim)throw Error('fixture outage');}}});
 const app=makeApp({db,token,adminId:'100',bot,secret:'test',url:'https://example.test'});
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));t.after(()=>{app.locals.stopReservations();server.close()});
 const root='http://127.0.0.1:'+server.address().port;
 async function call(id,path,body,status=200,method=body?'POST':'GET'){
  const res=await fetch(root+'/api/'+path,{method,headers:{'content-type':'application/json','x-telegram-init-data':id?signed(id):''},body:body?JSON.stringify(body):undefined});
  const result=await res.json();assert.equal(res.status,status,path+': '+JSON.stringify(result));return result;
 }
 const p=await call(100,'admin/products',{category:'clothes',name:'Тестовый товар',price:120,unitCost:50,sizes:['S','M'],colors:['Синий'],variantStock:[{size:'S',color:'Синий',stock:1},{size:'M',color:'Синий',stock:1}]});
 const req={requestId:'release22-001',items:[{id:p.id,qty:1,size:'S',color:'Синий'}],payment:'card',delivery:'delivery',firstName:'A',lastName:'B',phone:'+375291234567',europostAddress:'Тестовое отделение',saveAddress:true};
 const o=(await call(101,'checkout',req)).order;assert.ok(o.reserveUntil);assert.equal(o.financeCost,undefined);assert.equal(o.paymentStatus,'unpaid');
 await call(100,'admin/products/'+p.id,{},409,'DELETE');
 await call(100,'admin/products',{id:p.id,unitCost:99});
 assert.equal((await call(100,'admin')).orders[0].financeCost,50);
 const claim=await call(101,'orders/'+o.id+'/payment-claim',{});assert.equal(claim.notified,false);assert.equal(claim.order.paymentStatus,'review');assert.equal(claim.order.financeCost,undefined);assert.equal(claims,1);
 const queue=await call(100,'admin/notifications');assert.equal(queue.length,1);assert.equal(queue[0].method,'notifyPaymentClaim');assert.equal(queue[0].data,undefined);
 await db.transact(s=>{s.outbox.find(j=>j.id===queue[0].id).due=0});failClaim=false;await app.locals.outbox.tick();assert.equal(claims,2);assert.equal((await call(100,'admin/notifications')).length,0);
 await call(100,'admin/orders/'+o.id,{status:'completed',paid:true,tracking:'EP0001'});
 const mine=await call(101,'shop');assert.equal(mine.orders[0].paymentStatus,'paid');assert.equal(mine.orders[0].financeCost,undefined);assert.equal(mine.orders[0].reviewItems[0].name,p.name);assert.equal(mine.client.deliveryAddress.europostAddress,'Тестовое отделение');
 const body={orderId:o.id,productId:p.id,rating:5,text:'Подтверждённая покупка'};
 await call(102,'reviews',body,409);await call(101,'reviews',body);await call(101,'reviews',body,409);
 const review=(await call(100,'admin')).reviews[0];await call(100,'admin/reviews/'+review.id,{approved:true});
 const guest=await call(null,'shop');assert.equal(guest.products[0].rating,5);assert.equal(guest.products[0].unitCost,undefined);assert.equal(guest.reviews[0].productName,p.name);assert.equal(guest.reviews[0].orderId,undefined);assert.equal(guest.reviews[0].userId,undefined);assert.equal(guest.client,null);assert.deepEqual(guest.orders,[]);
 const summary=await call(100,'admin/finance');assert.equal(summary.revenue,120);assert.equal(summary.knownCogs,50);assert.equal(summary.netProfit,70);await call(101,'admin/finance',null,403);
 await call(101,'orders/'+o.id+'/repeat',{}); // selected size sold out: don't silently add another size
 assert.equal((await call(101,'shop')).client.cart.length,0);
 assert.equal((await call(102,'shop')).client.deliveryAddress,undefined);
});

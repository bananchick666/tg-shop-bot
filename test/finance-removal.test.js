'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createHmac}=require('node:crypto'),{makeStore}=require('../lib/storage'),{makeApp}=require('../lib/http'),shop=require('../lib/shop');
const token='only-tests';
function signed(id){
 const p=new URLSearchParams({auth_date:String(Math.floor(Date.now()/1000)),user:JSON.stringify({id,first_name:'Тест'})});
 const key=createHmac('sha256','WebAppData').update(token).digest();
 p.append('hash',createHmac('sha256',key).update([...p].map(pair=>pair.join('=')).join('\n')).digest('hex'));
 return p.toString();
}
test('accounting screens and APIs are removed; legacy metadata remains private and unmodified',async t=>{
 const db=makeStore({init:shop.initialState});
 const archived=[{id:'ARCHIVED',cost:5}],expenses=[{id:'EXPENSE',amount:3}];
 const product=await db.transact(s=>{
   const p=shop.upsertProduct(s,{category:'perfume',name:'A',price:25,samplePrice:5});
   Object.assign(p,{unitCost:7,sampleUnitCost:2});
   s.orders.push({id:'OLD-ORDER',userId:'101',status:'completed',paid:true,total:25,financeCost:7,actualCost:8,items:[],createdAt:new Date().toISOString()});
   s.financeArchived=archived;s.shopExpenses=expenses;
   return p;
 });
 const app=makeApp({db,token,adminId:'100',bot:new Proxy({},{get:()=>async()=>{}}),secret:'test',url:'https://example.test'});
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));t.after(()=>{app.locals.stopReservations();server.close()});
 const root='http://127.0.0.1:'+server.address().port;
 async function call(id,path,body,status=200,method=body?'POST':'GET'){
   const res=await fetch(root+'/api/'+path,{method,headers:{'content-type':'application/json','x-telegram-init-data':id?signed(id):''},body:body?JSON.stringify(body):undefined});
   const result=await res.json();assert.equal(res.status,status,path+' '+JSON.stringify(result));return result;
 }
 for(const path of ['admin/finance','admin/finance/export'])await call(100,path,null,404);
 await call(100,'admin/finance/orders/OLD-ORDER',{actualCost:99},404);
 await call(100,'admin/finance/expenses',{amount:9},404);
 await call(100,'admin/finance/expenses/EXPENSE',{confirmed:true},404,'DELETE');
 const admin=await call(100,'admin');assert.equal(admin.products[0].unitCost,undefined);assert.equal(admin.products[0].sampleUnitCost,undefined);assert.equal(admin.orders[0].financeCost,undefined);assert.equal(admin.orders[0].actualCost,undefined);assert.equal(admin.financeArchived,undefined);assert.equal(admin.shopExpenses,undefined);
 for(const p of [(await call(null,'shop')).products[0],await call(null,'product/'+product.id),(await call(null,'products/perfume'))[0]])assert.equal(p.unitCost,undefined);
 const user=await call(101,'shop');assert.equal(user.orders[0].financeCost,undefined);assert.equal(user.orders[0].actualCost,undefined);
 const edited=await call(100,'admin/products',{id:product.id,name:'Edited',unitCost:99,sampleUnitCost:99});assert.equal(edited.unitCost,undefined);assert.equal(edited.sampleUnitCost,undefined);
 const created=await call(100,'admin/products',{name:'B',category:'tech',price:10,unitCost:99});assert.equal(created.unitCost,undefined);
 const order=(await call(101,'checkout',{delivery:'pickup',payment:'cash',items:[{id:product.id,qty:1}],requestId:'no-cost-order'})).order;
 const paid=await call(100,'admin/orders/'+order.id,{status:'completed',paid:true,actualCost:123});assert.equal(paid.order.financeCost,undefined);assert.equal(paid.order.actualCost,undefined);assert.equal(paid.order.paymentStatus,'paid');
 const rewards=await call(100,'rewards/admin');assert.ok(rewards.rules);assert.equal(rewards.exposure,undefined);
 const snapshot=await db.read();
 assert.equal(snapshot.products.find(p=>p.id===product.id).unitCost,7);assert.equal(snapshot.products.find(p=>p.id===product.id).sampleUnitCost,2);
 assert.equal(snapshot.products.find(p=>p.id===created.id).unitCost,undefined);assert.equal(snapshot.orders.find(o=>o.id===order.id).financeCost,undefined);assert.equal(snapshot.orders.find(o=>o.id===order.id).actualCost,undefined);
 assert.equal(snapshot.orders.find(o=>o.id==='OLD-ORDER').financeCost,7);assert.equal(snapshot.orders.find(o=>o.id==='OLD-ORDER').actualCost,8);assert.deepEqual(snapshot.financeArchived,archived);assert.deepEqual(snapshot.shopExpenses,expenses);
 assert.ok(snapshot.adminAudit.find(a=>a.action==='order.status'));assert.ok(snapshot.adminAudit.find(a=>a.action==='products.save'));
 assert.equal((await fetch(root+'/finance-admin.js')).status,404);
});

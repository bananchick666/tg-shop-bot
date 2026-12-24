'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const {createHmac}=require('node:crypto');
const {makeApp}=require('../lib/http');
const {makeStore}=require('../lib/storage');
const {initialState}=require('../lib/shop');
const token='only-tests';
function signed(id){
 const p=new URLSearchParams({auth_date:String(Math.floor(Date.now()/1000)),user:JSON.stringify({id,first_name:'Юля',username:'person'+id})});
 const key=createHmac('sha256','WebAppData').update(token).digest();
 p.append('hash',createHmac('sha256',key).update([...p].map(pair=>pair.join('=')).join('\n')).digest('hex'));
 return p.toString();
}
test('HTTP ownership, webhook, concurrent orders, saved cart, reviews, restricted images and privacy',async t=>{
 const db=makeStore({init:initialState}), events=[];
 const bot=new Proxy({},{get:(_,key)=>async data=>events.push([key,data])});
 const app=makeApp({db,token,adminId:'100',bot,secret:'test',url:'https://example.org'});
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));t.after(()=>server.close());
 const root='http://127.0.0.1:'+server.address().port;
 const call=async (id,path,data,code=200)=>{
  const response=await fetch(root+'/api/'+path,{method:data?'POST':'GET',headers:{'content-type':'application/json','x-telegram-init-data':id?signed(id):''},body:data?JSON.stringify(data):undefined});
  const result=await response.json();assert.equal(response.status,code,path+': '+JSON.stringify(result));return result;
 };
 assert.equal((await fetch(root+'/webhook',{method:'POST'})).status,403);
 await call(null,'admin',null,401);await call(101,'admin',null,403);
 assert.equal((await call(null,'shop')).isAdmin,false);
 await call(101,'admin/products',{category:'tech',name:'A',price:100},403);
 const p=await call(100,'admin/products',{category:'tech',name:'A',price:100,stock:2});
 await call(100,'admin/products',{category:'tech',name:'Hidden',price:1,active:false});
 await call(100,'admin/settings',{payments:{card:'private'}});
 const snap=await call(101,'shop');
 assert.equal(snap.products.length,1);assert.ok(snap.client.no);assert.equal(snap.payments,undefined);
 const cart=[{id:p.id,qty:1}];
 await call(101,'account',{cart,favorites:[p.id]});
 assert.equal((await call(101,'shop')).client.cart.length,1);
 const body={requestId:'test-request',items:cart,payment:'card',delivery:'pickup',total:1};
 const [one,two]=await Promise.all([call(101,'checkout',body),call(101,'checkout',body)]);
 assert.equal(one.order.id,two.order.id);assert.equal(one.order.total,100);assert.equal(one.details,'private');
 assert.equal(events.filter(x=>x[0]==='notifyOrder').length,1);
 assert.equal((await call(102,'shop')).orders.length,0);
 const review={orderId:one.order.id,text:'Супер!',rating:5};
 await call(101,'reviews',review,409);
 await call(100,'admin/orders/'+one.order.id,{status:'completed',paid:true});
 assert.equal((await call(101,'shop')).orders[0].paid,true);
 await call(102,'reviews',review,409);
 await call(101,'reviews',review);
 assert.equal((await call(null,'shop')).reviews.length,0);
 const admin=await call(100,'admin');assert.equal(admin.orders.length,1);
 await call(100,'admin/reviews/'+admin.reviews[0].id,{approved:true});
 assert.equal((await call(null,'shop')).reviews.length,1);
 const privateId=await db.put(Buffer.from('not public'),'101');
 assert.equal((await fetch(root+'/media/'+privateId)).status,404);
 assert.equal((await fetch(root+'/data/products.json')).status,404);
});
test('China batches retain all rows, separate owners, retry once and notify once',async t=>{
 const db=makeStore({init:initialState}), events=[];
 const app=makeApp({db,token,adminId:'100',bot:{notifyChina:r=>events.push(r)},secret:'test',url:'https://example.org'});
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));t.after(()=>server.close());
 const root='http://127.0.0.1:'+server.address().port;
 const call=async (id,path,data,status=200)=>{
  const response=await fetch(root+'/api/china/'+path,{method:'POST',headers:{'content-type':'application/json','x-telegram-init-data':signed(id)},body:JSON.stringify(data)});
  const result=await response.json();assert.equal(response.status,status,JSON.stringify(result));return result;
 };
 const requestId=crypto.randomUUID();
 const screenshot=await require('sharp')(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="600" height="180"><rect width="100%" height="100%" fill="white"/><text x="84" y="115" font-family="DejaVu Sans" font-size="66" fill="black">CNY 100.00</text></svg>')).png().toBuffer();
 const photo='/media/'+await db.put(screenshot,'101');
 const item={url:'https://item.taobao.com/item.html?id=001',photo};
 await call(102,'part',{requestId,offset:0,items:[item]},400);
 for(const offset of [0,0,2,4,6]){
  const r=await call(101,'part',{requestId,offset,items:[item,item]});
  assert.equal(r.count,offset+2);
 }
 await call(102,'finish',{requestId,count:8},409);
 await call(101,'finish',{requestId,count:7},409);
 const a=await call(101,'finish',{requestId,count:8});
 const b=await call(101,'finish',{requestId,count:8});
 assert.equal(a.id,b.id);assert.equal(events.length,1);assert.equal(a.items.length,8);
 assert.equal(a.kg,4);assert.equal(a.shipping,80);assert.equal(a.goods,400);assert.equal(a.total,480);
 const edited=await fetch(root+'/api/admin/china/'+a.id,{method:'POST',headers:{'content-type':'application/json','x-telegram-init-data':signed(100)},body:JSON.stringify({items:a.items.map(()=>({cny:120,kg:1}))})});
 assert.equal(edited.status,200);assert.equal((await edited.json()).request.total,640);
});

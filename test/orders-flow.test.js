'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const shop=require('../lib/shop'), flow=require('../lib/orders');
const options=require('../lib/options');
const {makeStore}=require('../lib/storage'),{makeApp}=require('../lib/http');
const {createHmac}=require('node:crypto'),sharp=require('sharp');
const moment=1700000000000;
function product(s){
 return shop.upsertProduct(s,{category:'clothes',name:'Тест',price:20,sizes:['S','M'],colors:['Синий','Чёрный'],variantStock:[
  {size:'S',color:'Синий',stock:1},{size:'S',color:'Чёрный',stock:2},
  {size:'M',color:'Синий',stock:0},{size:'M',color:'Чёрный',stock:1}
 ]});
}
function body(p,id,size='S',color='Синий',payment='card'){
 return{requestId:id,items:[{id:p.id,size,color}],payment,delivery:'pickup'};
}
test('exact variant stock, partial oversell rejected, old stock remains valid, expiry restores once',()=>{
 const s=shop.initialState(),p=product(s);
 shop.updateSettings(s,{reservationMinutes:5});
 assert.equal(p.stock,4);assert.equal(shop.stockFor(p,'M','Синий'),0);
 assert.throws(()=>shop.checkout(s,body(p,'request-1','M','Синий'),{id:1},moment),/Недостаточно/);
 const first=shop.checkout(s,body(p,'request-1'),{id:1},moment).order;
 assert.equal(p.stock,3); assert.equal(shop.stockFor(p,'S','Синий'),0);
 assert.equal(shop.stockFor(p,'S','Чёрный'),2);
 assert.throws(()=>shop.checkout(s,body(p,'request-2'),{id:2},moment),/Недостаточно/);
 assert.equal(shop.checkout(s,body(p,'request-1'),{id:1},moment).duplicate,true);
 assert.throws(()=>shop.upsertProduct(s,{id:p.id,variantStock:null,stock:3}),/зарезервированный/);
 assert.equal(flow.expire(s,moment+299999).length,0);
 assert.deepEqual(flow.expire(s,moment+300000).map(o=>o.id),[first.id]);
 assert.equal(first.status,'cancelled');assert.equal(p.stock,4);assert.equal(shop.stockFor(p,'S','Синий'),1);
 assert.equal(flow.expire(s,moment+300001).length,0);assert.equal(p.stock,4);
 const legacy=shop.upsertProduct(s,{category:'tech',name:'Legacy',price:1,stock:1});
 assert.equal(shop.stockFor(legacy),1);
 const o=shop.checkout(s,body(legacy,'request-3','','','cash'),{id:1},moment).order;
 assert.equal(o.reserveUntil,undefined);
 assert.equal(flow.expire(s,moment+86400000-1).length,0);
 assert.equal(flow.expire(s,moment+86400000).length,1);
 assert.equal(legacy.stock,1);
});
test('claimed, paid and sent orders are protected against expiry; customer cancellation is manual',()=>{
 const s=shop.initialState(),p=product(s);
 const q=shop.checkout(s,body(p,'request-1'),{id:1},moment).order;
 assert.throws(()=>flow.claim(s,q.id,{id:2},null,moment),/не найден/);
 assert.equal(flow.claim(s,q.id,{id:1},'fake-test-receipt',moment+1).duplicate,false);
 assert.equal(flow.claim(s,q.id,{id:1},null,moment+2).duplicate,true);
 const paid=shop.checkout(s,body(p,'request-2','S','Чёрный'),{id:1},moment).order;paid.paid=true;
 const sent=shop.checkout(s,body(p,'request-3','M','Чёрный'),{id:1},moment).order;sent.status='sent';
 assert.equal(flow.expire(s,moment+60000000).length,0);
 options.customerCancel(s,{id:1},q.id,{confirmed:true});
 assert.equal(q.cancelRequested,true);assert.equal(q.status,'new');
 assert.equal(flow.update(s,q.id,{status:'confirmed',paid:true,resolve:true}).paid,true);
 assert.equal(flow.paymentStatus(q),'paid');
});
test('checkout rejects incomplete variant combinations and supports per-variant preorders',()=>{
 const s=shop.initialState();
 assert.throws(()=>shop.upsertProduct(s,{category:'tech',name:'X',price:2,colors:['A','B'],variantStock:[{size:'',color:'A',stock:1}]}));
 const p=product(s);shop.upsertProduct(s,{id:p.id,preorder:true});
 const o=shop.checkout(s,body(p,'request-1','M','Синий'),{id:1},moment).order;
 assert.equal(o.items[0].preorder,true);assert.equal(o.items[0].reserved,false);
 assert.equal(s.products[0].stock,4);assert.equal(o.reserveUntil,undefined);
});
test('payment receipt endpoint rejects other users and public media, confirms status and tracking',async t=>{
 const token='only-tests',db=makeStore({init:shop.initialState}),events=[];
 const bot=new Proxy({},{get:(_,key)=>async data=>events.push([key,data])});
 const app=makeApp({db,token,adminId:'100',bot,secret:'test',url:'https://example.test'});
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
 t.after(()=>{app.locals.stopReservations();server.close();});
 const base='http://127.0.0.1:'+server.address().port;
 function signed(id){
  const p=new URLSearchParams({auth_date:String(Math.floor(Date.now()/1000)),user:JSON.stringify({id})});
  p.append('hash',createHmac('sha256',createHmac('sha256','WebAppData').update(token).digest()).update([...p].map(pair=>pair.join('=')).join('\n')).digest('hex'));
  return p.toString();
 }
 async function request(id,path,data,code=200,raw=false){
  const r=await fetch(base+path,{method:data?'POST':'GET',headers:{'x-telegram-init-data':id?signed(id):'',...(data?{'content-type':raw?'image/png':'application/json'}:{})},body:data?(raw?data:JSON.stringify(data)):undefined});
  assert.equal(r.status,code,path);return r;
 }
 const p=await db.transact(product);
 const o=(await (await request(101,'/api/checkout',{...body(p,'request-1'),delivery:'delivery',firstName:'A',lastName:'B',phone:'+375291234567',europostAddress:'Гомель'})).json()).order;
 const image=await sharp({create:{width:10,height:10,channels:3,background:'white'}}).png().toBuffer();
 const claim='/api/orders/'+o.id+'/payment-claim',receipt='/api/orders/'+o.id+'/receipt';
 await request(102,claim,image,404,true);
 const response=await (await request(101,claim,image,200,true)).json();
 assert.equal(response.order.paymentStatus,'review');assert.equal(response.order.receiptId,undefined);assert.equal(response.order.receiptAttached,true);
 await request(101,claim,{});
 assert.equal(events.filter(x=>x[0]==='notifyPaymentClaim').length,1);
 await request(102,receipt,null,404);await request(null,receipt,null,401);
 const r=await request(101,receipt);assert.equal(r.headers.get('content-type'),'image/webp');assert.match(r.headers.get('cache-control'),/no-store/);
 await request(100,receipt);
 const stored=(await db.read()).orders[0].receiptId;
 assert.equal((await fetch(base+'/media/'+stored)).status,404);
 await request(100,'/api/admin/orders/'+o.id,{status:'sent',paid:true,tracking:'EP123456'});
 const {orders}=await (await request(101,'/api/shop')).json();
 assert.equal(orders[0].paymentStatus,'paid');assert.equal(orders[0].tracking,'EP123456');assert.equal(orders[0].receiptId,undefined);
 assert.equal((await (await request(100,'/api/admin')).json()).orders[0].receiptAttached,true);
});

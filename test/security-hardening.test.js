'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHmac}=require('node:crypto');
const {makeApp}=require('../lib/http');
const {makeStore}=require('../lib/storage');
const shop=require('../lib/shop');
const {makeBatches}=require('../lib/batches');
const token='only-tests';
function signed(id,age=0){
 const p=new URLSearchParams({auth_date:String(Math.floor(Date.now()/1000)-age),user:JSON.stringify({id})});
 p.append('hash',createHmac('sha256',createHmac('sha256','WebAppData').update(token).digest()).update([...p].map(pair=>pair.join('=')).join('\n')).digest('hex'));
 return p.toString();
}
test('production catalog, admin code, body parsing and webhook require authorization',async t=>{
 const db=makeStore({init:shop.initialState});
 await db.transact(s=>shop.upsertProduct(s,{name:'Private catalog',category:'tech',price:1,stock:10}));
 const app=makeApp({db,token,adminId:'100',secret:'test-secret',url:'https://example.test',bot:{handle:async()=>{}},requireTelegram:true});
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
 t.after(()=>{app.locals.stopReservations();server.close()});
 const root='http://127.0.0.1:'+server.address().port;
 const call=(path,id,opts={})=>fetch(root+path,{...opts,headers:{...(id?{'x-telegram-init-data':signed(id,opts.age||0)}:{}),...opts.headers}});
 const guest=await call('/api/shop');
 assert.equal(guest.status,200);assert.equal((await guest.json()).telegramRequired,true);
 assert.equal(guest.headers.get('cache-control'),'private, no-store');
 assert.match(guest.headers.get('x-robots-tag'),/noindex/);
 for(const p of ['/api/products/tech','/api/product/abc','/api/currency-rates','/api/admin','/api/rewards/admin'])assert.equal((await call(p)).status,401,p);
 assert.equal((await (await call('/api/shop',101)).json()).products.length,1);
 assert.equal((await call('/api/admin',101)).status,403);
 assert.equal((await call('/api/rewards/admin',101)).status,403);
 assert.equal((await call('/api/admin',100,{age:3601})).status,401);
 assert.equal((await call('/api/admin',100)).status,200);
 for(const p of ['/admin.js','/%61dmin.js','/assets/../admin.js','//admin.js','/admin.js?until=123&proof=x'])assert.equal((await call(p)).status,404,p);
 assert.equal((await call('/api/admin/script',101)).status,403);
 const {url}=await (await call('/api/admin/script',100)).json();
 const asset=await call(url);assert.equal(asset.status,200);assert.match(await asset.text(),/mountAdmin/);assert.equal(asset.headers.get('cache-control'),'private, no-store');
 const invalid=url.replace(/proof=./,'proof=z');assert.equal((await call(invalid)).status,404);
 const malformed={method:'POST',headers:{'content-type':'application/json'},body:'{not-json'};
 assert.equal((await call('/webhook',null,malformed)).status,403);
 assert.equal((await call('/api/admin/products',101,malformed)).status,403);
 assert.equal((await call('/api/china',null,malformed)).status,401);
 assert.equal((await call('/api/china',101,malformed)).status,400);
 assert.equal((await call('/api/china/media',101,{method:'POST',headers:{'content-type':'image/svg+xml'},body:'<svg xmlns="http://www.w3.org/2000/svg"/>'})).status,400);
 const health=await (await call('/health')).json();assert.deepEqual(Object.keys(health).sort(),['database','ok','version','webhook']);
});
test('unpaid order spam is capped, retry remains idempotent and cash reservation expires only before confirmation',()=>{
 const s=shop.initialState(),p=shop.upsertProduct(s,{name:'Inventory',category:'tech',price:1,stock:30});
 const now=Date.now(),user={id:101},base={items:[{id:p.id}],payment:'cash',delivery:'pickup'};
 for(let i=0;i<5;i++)shop.checkout(s,{...base,requestId:'request-'+i},user,now);
 assert.equal(shop.checkout(s,{...base,requestId:'request-0'},user,now).duplicate,true);
 assert.throws(()=>shop.checkout(s,{...base,requestId:'request-new'},user,now),{status:429});
 assert.equal(p.stock,25);
 const confirmed=s.orders[0];shop.updateOrder(s,confirmed.id,'confirmed');
 const expired=require('../lib/orders').expire(s,now+86400001);
 assert.equal(expired.length,4);assert.equal(confirmed.status,'confirmed');assert.equal(p.stock,29);
});
test('China draft and row quotas reject oversized work before OCR, including concurrent draft creation',async()=>{
 const db=makeStore({init:shop.initialState}), user={id:101}, row={url:'https://example.com/product'};
 const batches=makeBatches({db,register:()=>({id:'101'}),notify:()=>{}});
 await assert.rejects(batches.appendChina(user,'oversize-draft',100,[row]),{status:400});
 for(let i=0;i<4;i++)await batches.appendChina(user,'draft-id-'+i,0,[row]);
 const results=await Promise.allSettled([4,5].map(i=>batches.appendChina(user,'draft-id-'+i,0,[row])));
 assert.equal(results.filter(x=>x.status==='fulfilled').length,1);
 assert.equal(results.filter(x=>x.status==='rejected'&&x.reason.status===429).length,1);
});

test('cancelling an unpaid reservation releases a normal promo once, without affecting a new promotion generation',()=>{
 const s=shop.initialState(),p=shop.upsertProduct(s,{name:'Catalog',category:'tech',price:20,stock:10});
 shop.upsertPromo(s,{code:'SAVE',discount:5,limit:2});
 const body={items:[{id:p.id}],payment:'card',delivery:'pickup',code:'SAVE'};
 const first=shop.checkout(s,{...body,requestId:'request-first'},{id:101}).order;
 assert.equal(s.promos[0].used,1);
 shop.updateOrder(s,first.id,'cancelled');shop.updateOrder(s,first.id,'cancelled');
 assert.equal(s.promos[0].used,0);
 const old=shop.checkout(s,{...body,requestId:'request-second'},{id:101}).order;
 shop.deletePromo(s,'SAVE');shop.upsertPromo(s,{code:'SAVE',discount:5,limit:2});
 shop.checkout(s,{...body,requestId:'request-third'},{id:102});
 shop.updateOrder(s,old.id,'cancelled');assert.equal(s.promos[0].used,1);
});

test('all configured admins have full API access, with private administrators omitted from public contacts',async t=>{
 const db=makeStore({init:shop.initialState});
 const app=makeApp({db,token,adminId:'100',additionalAdminIds:['200'],privateAdminIds:['300987654'],additionalContacts:['second_admin'],secret:'test-secret',url:'https://example.test',bot:{handle:async()=>{}},requireTelegram:true});
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
 t.after(()=>{app.locals.stopReservations();server.close()});
 const root='http://127.0.0.1:'+server.address().port;
 const call=(path,id,opts={})=>fetch(root+path,{...opts,headers:{...(id?{'x-telegram-init-data':signed(id,opts.age||0)}:{}),...opts.headers}});
 for(const id of [100,200,300987654]){
  for(const path of ['/api/admin','/api/admin/script','/api/rewards/admin'])assert.equal((await call(path,id)).status,200,path);
  assert.equal((await call('/api/admin',id,{age:3601})).status,401);
  assert.equal((await (await call('/api/shop',id)).json()).isAdmin,true);
  assert.equal((await call('/api/rewards/admin/settings',id,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(require('../lib/rewards').config(await db.read()))})).status,200);
  assert.equal((await call('/api/rewards/draws/test/enter',id,{method:'POST'})).status,403);
 }
 const guest=await (await call('/api/shop')).json();
 assert.deepEqual(guest.contacts,['bananchick666','second_admin']);
 assert.equal(JSON.stringify(guest).includes('additionalAdminIds'),false);
 assert.equal(JSON.stringify(guest).includes('privateAdminIds'),false);
 assert.equal(JSON.stringify(guest).includes('300987654'),false);
 for(const path of ['/api/admin','/api/admin/script','/api/rewards/admin'])assert.equal((await call(path,201)).status,403);
 const customer=await (await call('/api/shop',201)).json();assert.equal(customer.isAdmin,false);assert.deepEqual(customer.contacts,guest.contacts);assert.equal(JSON.stringify(customer).includes('300987654'),false);
});

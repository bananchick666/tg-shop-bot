const test = require('node:test');
const assert = require('node:assert/strict');
const { makeStore } = require('../lib/storage');
test('simultaneous writes, read isolation, failed changes and binary storage', async () => {
 const db=makeStore({init:()=>({n:0})});
 await Promise.all(Array.from({length:15},()=>db.transact(async s=>{await new Promise(r=>setImmediate(r));s.n++})));
 await assert.rejects(db.transact(s=>{s.n++;throw Error('abort')}));
 const a=await db.read();a.n=0;
 assert.equal((await db.read()).n,15);
 const id=await db.put(Buffer.from('test'),'123');
 assert.equal((await db.get(id)).owner,'123');
 assert.equal((await db.get(id)).bytes.toString(),'test');
});
test('a configured production store cannot fall back to memory',()=>{
 assert.throws(()=>makeStore({production:true,init:()=>({})}));
});
test('two instances commit against one encrypted Supabase version without lost writes',async()=>{
 let row,media;
 const config={init:()=>({messages:[]}),url:'https://test.invalid',production:true,publishable:'test',key:'0'.repeat(64),
  fetchImpl:async(url,{method,headers,body})=>{
   assert.equal(headers['x-shop-key'].length,64);
   const v=JSON.parse(body||'null');
   if(url.includes('media')){
     if(method==='POST')media=v;
     return Response.json([media]);
   }
   if(method==='POST')row=v;
   if(method==='PATCH'){
     if(!url.includes('version=eq.'+row.version))return Response.json([]);
     row=v;
   }
   return Response.json(row?[row]:[]);
  }};
 const a=makeStore(config),b=makeStore(config);
 await a.read();await b.read();
 await a.transact(s=>s.messages.push('test-personal-data'));
 await b.transact(s=>s.messages.push('two'));
 assert.equal(row.version,2);assert.ok(!row.payload.includes('test-personal-data'));
 const restored=makeStore(config);
 assert.deepEqual((await restored.read()).messages,['test-personal-data','two']);
 const id=await restored.put(Buffer.from('test-private-image'),'101');
 assert.equal((await a.get(id)).bytes.toString(),'test-private-image');
 await assert.rejects(makeStore({...config,key:'a'.repeat(64)}).read());
});
test('encrypted backup contains state and paged media; offline isolated restore validates authentication and bytes',async()=>{
 const {verifyBackup,restoreIsolated}=require('../lib/storage');
 let row,media=[];const key='1'.repeat(64);
 const config={init:()=>({products:[],orders:[]}),url:'https://test.invalid',production:true,publishable:'test',key,
 fetchImpl:async(raw,{method,body})=>{
  const url=new URL(raw),v=JSON.parse(body||'null');
  if(url.pathname.includes('shop_media')){
   if(method==='POST'){media.push(v);return Response.json([{id:v.id}]);}
   const filter=url.searchParams.get('id');const sorted=media.slice().sort((a,b)=>a.id.localeCompare(b.id));
   return Response.json(sorted.filter(m=>!filter||(filter.startsWith('gt.')?m.id>filter.slice(3):m.id===filter.slice(3))).slice(0,100));
  }
  if(method==='POST')row=v;
  if(method==='PATCH'){if(url.searchParams.get('version')!=='eq.'+row.version)return Response.json([]);row=v;}
  return Response.json(row?[row]:[]);
 }};
 const live=makeStore(config);await live.read();
 const ids=await Promise.all(Array.from({length:103},(_,i)=>live.put(Buffer.from('private-photo-'+i),'101')));
 await live.transact(s=>s.products.push({name:'private-name',images:['/media/'+ids[102]]}));
 const receiptOwner='receipt:ABCDEF012345:1234567890123456';
 const receiptId=await live.put(Buffer.from('receipt'),receiptOwner);
 const archive=await live.exportBackup();
 assert.ok(!archive.includes(Buffer.from('private-name')));assert.ok(!archive.includes(Buffer.from('private-photo')));
 const summary=await verifyBackup(archive,key);assert.equal(summary.mediaCount,104);assert.equal(summary.products,1);
 const restored=await restoreIsolated(archive,key);assert.equal((await restored.read()).products[0].name,'private-name');
 assert.equal((await restored.get(ids[102])).bytes.toString(),'private-photo-102');assert.equal((await restored.get(ids[102])).owner,'101');
 assert.equal((await restored.get(receiptId)).owner,receiptOwner);
 // This reader is offline and isolated from subsequent writes.
 await live.transact(s=>s.products=[]);assert.equal((await restored.read()).products.length,1);
 await assert.rejects(verifyBackup(archive,'2'.repeat(64)));
 const damaged=Buffer.from(archive);damaged[25]=damaged[25]===65?66:65;
 await assert.rejects(verifyBackup(damaged,key));
 await assert.rejects(live.exportBackup({maxBytes:1}),/слишком большая/);
 await live.transact(s=>s.products.push({images:['/media/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa']}));
 await assert.rejects(live.exportBackup(),/missing media/);
});

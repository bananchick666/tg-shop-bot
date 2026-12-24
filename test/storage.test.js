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

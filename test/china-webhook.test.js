'use strict';
// Run the real Telegram webhook -> getFile -> JPEG download -> WebP storage ->
// OCR -> batch totals -> owner/customer Telegram quote, never against live data.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const sharp=require('sharp');
const {makeApp}=require('../lib/http');
const {makeStore}=require('../lib/storage');
const {initialState}=require('../lib/shop');

test('China Telegram compressed variant screenshot reaches the real webhook and produces accurate quote', {timeout:30000}, async t=>{
 const fixture=await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="510" height="940"><rect width="100%" height="100%" fill="white"/>'+
  '<rect x="10" y="130" width="490" height="34" fill="#c22"/>'+
  '<text x="20" y="155" font-family="Noto Sans CJK SC" font-size="24" fill="white">限时直降 8.7 元</text>'+
  '<text x="20" y="110" font-family="DejaVu Sans" font-size="30">Select specs</text>'+
  '<text x="20" y="220" font-family="DejaVu Sans" font-size="66" fill="#c22">¥20.2</text>'+
  '<text x="20" y="280" font-family="DejaVu Sans" font-weight="bold" font-size="40">PSD</text>'+
  '<text x="20" y="390" font-family="DejaVu Sans" font-size="32">Red P98 ¥20.2</text>'+
  '<text x="20" y="495" font-family="DejaVu Sans" font-size="32">Black P99 ¥20.2</text>'+
  '<text x="20" y="690" font-family="DejaVu Sans" font-size="35">Size: S M L XL 2XL</text></svg>')).jpeg({quality:62}).toBuffer();
 const nativeFetch=globalThis.fetch;
 const sent=[],downloads=[];
 globalThis.fetch=async (url,options)=>{
  if(String(url).includes('/getFile?')){
   assert.ok(String(url).includes('file_id=large'));
   return Response.json({ok:true,result:{file_size:fixture.length,file_path:'photos/large.jpg'}});
  }
  if(String(url).includes('/file/bot')){
   downloads.push(url);return new Response(fixture,{headers:{'content-type':'image/jpeg'}});
  }
  if(String(url).startsWith('https://api.telegram.org/')){
   if(String(url).endsWith('/sendMessage'))sent.push(JSON.parse(options.body));
   return Response.json({ok:true,result:{message_id:sent.length+1}});
  }
  // Marketplace metadata unavailable, as for many real Pinduoduo shares.
  if(String(url).startsWith('https://mobile.yangkeduo.com/'))return new Response('<title>拼多多</title>',{headers:{'content-type':'text/html'}});
  throw Error('Unexpected network request');
 };
 t.after(()=>{globalThis.fetch=nativeFetch});
 const db=makeStore({init:initialState});
 const app=makeApp({db,token:'99:test-token',adminId:'100',url:'https://example.org',secret:'test'});
 const server=app.listen(0,'127.0.0.1');
 t.after(()=>{app.locals.stopReservations?.();server.close()});
 await new Promise(resolve=>server.once('listening',resolve));
 const response=await nativeFetch('http://127.0.0.1:'+server.address().port+'/webhook',{method:'POST',
  headers:{'content-type':'application/json','x-telegram-bot-api-secret-token':'test'},
  body:JSON.stringify({update_id:1,message:{message_id:1,chat:{id:101,type:'private'},from:{id:101,first_name:'Test'},
    caption:'https://mobile.yangkeduo.com/goods1.html?ps=example',
    photo:[{file_id:'small',width:100,height:170},{file_id:'large',width:510,height:940}]}})});
 assert.equal(response.status,200);
 const snapshot=await db.read();
 assert.equal(snapshot.china.length,1);assert.equal(downloads.length,1);
 const r=snapshot.china[0];
 assert.equal(r.items[0].cny,20.2);assert.equal(r.items[0].kg,undefined);assert.equal(r.priceOnly,true);
 assert.equal(r.items[0].priceSource,'photo');assert.equal(r.goods,10.1);assert.equal(r.shipping,undefined);assert.equal(r.total,10.1);
 const saved=await db.get(r.items[0].photo.split('/').pop());assert.equal((await sharp(saved.bytes).metadata()).format,'webp');
 assert.match(sent.find(message=>String(message.chat_id)==='101').text,/10,10 BYN/);
 assert.match(sent.find(message=>String(message.chat_id)==='100').text,/20.2 CNY/);
});

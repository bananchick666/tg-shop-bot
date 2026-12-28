'use strict';
require('dotenv').config({quiet:true});
const {createHmac}=require('node:crypto');
const fs=require('node:fs/promises');
const {makeApp}=require('./lib/http');
const {makeStore}=require('./lib/storage');
const {initialState}=require('./lib/shop');
const sharp=require('sharp');
sharp.cache({memory:16});sharp.concurrency(1);
const env=process.env;
const production=!!env.RENDER || env.NODE_ENV==='production';
const token=env.TELEGRAM_BOT_TOKEN;
const adminId=String(env.ADMIN_CHAT_ID||'').trim();
const additionalAdminIds=String(env.ADDITIONAL_ADMIN_IDS||'').split(',').map(s=>s.trim()).filter(Boolean);
const privateAdminIds=String(env.PRIVATE_ADMIN_IDS||'').split(',').map(s=>s.trim()).filter(Boolean);
const additionalContacts=String(env.ADDITIONAL_ADMIN_CONTACTS||'').split(',').map(s=>s.trim()).filter(Boolean);
if([...additionalAdminIds,...privateAdminIds].some(id=>!(/^[1-9]\d{0,15}$/).test(id)))throw Error('Invalid additional administrator settings');
const url=(env.RENDER_EXTERNAL_URL||env.WEBAPP_URL||'http://localhost:3000').replace(/\/+$/,'');
const secret=token?createHmac('sha256',token).update('telegram-webhook-v2').digest('hex'):'';
const db=makeStore({init:initialState,production,url:env.SUPABASE_URL,publishable:env.SUPABASE_PUBLISHABLE_KEY,key:env.SHOP_KEY});
const health={webhook:false,ownerConfigured:/^[1-9]\d{0,15}$/.test(adminId),avatar:false};
async function telegram(method,form){
  const res=await fetch('https://api.telegram.org/bot'+token+'/'+method,{method:'POST',body:form,signal:AbortSignal.timeout(12000)});
  const json=await res.json();
  if(!json.ok)throw Error(method+' failed');
  return json.result;
}
async function initialize(bot){
  try{
    health.webhook=await bot.setup(secret);
    const info=await telegram('getMe');
    health.botName=info.username;
    console.log('Telegram webhook ready');
  }catch{
    console.warn('Telegram setup failed. Retrying in 60s.');
    setTimeout(()=>initialize(bot),60000).unref();return;
  }
  try{
    const revision='shop-bag-1';
    if((await db.read()).avatarRevision!==revision){
      const form=new FormData();
      form.set('photo',JSON.stringify({type:'static',photo:'attach://avatar'}));
      form.set('avatar',new Blob([await fs.readFile(__dirname+'/public/assets/avatar.jpg')],{type:'image/jpeg'}),'avatar.jpg');
      await telegram('setMyProfilePhoto',form);
      await db.transact(s=>{s.avatarRevision=revision});
    }
    health.avatar=true;
    console.log('Telegram profile ready');
  }catch{console.warn('Telegram could not apply the profile photo')}
}
async function verifyOcrRelease(){
  const revision=env.RENDER_GIT_COMMIT||require('./package.json').version;
  const shouldCheck=await db.transact(s=>{
    if(s.ocrSelfTest?.revision===revision)return false;
    s.ocrSelfTest={revision,startedAt:new Date().toISOString()};
    return true;
  });
  if(!shouldCheck)return;
  const result=await require('./lib/china').selfTest().catch(()=>({ok:false,engine:'unavailable',duration:0}));
  console.info('China OCR release self-test',result.ok?'PASS':'FAIL',result.engine,'ms='+result.duration);
  await db.transact(s=>{if(s.ocrSelfTest?.revision===revision)Object.assign(s.ocrSelfTest,result,{finishedAt:new Date().toISOString()})});
}
async function main(){
  if(production && (!token||!health.ownerConfigured||!url.startsWith('https://')))throw Error('Missing production settings');
  await db.read();
  if(db.remote){
    await require('./lib/import').importCatalog(db);
    await db.transact(s=>{require('./lib/rewards').applyRecommendedOdds(s);require('./lib/china').migratePriceOnly(s)});
  }
  const {brand,contact}=await db.read();
  const app=makeApp({db,token,adminId,additionalAdminIds,privateAdminIds,additionalContacts,url,secret,health,requireTelegram:production,landingInfo:{brand,contact}});
  const server=app.listen(Number(env.PORT)||3000,'0.0.0.0',()=>{
    console.log('Shop 2 ready. Storage:',db.remote?'Supabase':'local memory');
    if(token&&url.startsWith('https://'))initialize(app.locals.bot);
    if(env.RENDER&&db.remote)setTimeout(()=>verifyOcrRelease().catch(()=>console.warn('China OCR release self-test failed')),12000).unref();
  });
  server.headersTimeout=15000;server.requestTimeout=90000;server.keepAliveTimeout=5000;
}
main().catch(e=>{console.error('Shop initialization failed',/^Storage HTTP \d+$/.test(e.message)?e.message:e.name);process.exitCode=1});

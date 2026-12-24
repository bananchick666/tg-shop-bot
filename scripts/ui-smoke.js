// Optional local browser smoke test. Requires Playwright and a Chromium binary.
// Uses only a temporary in-memory test store and a Telegram WebApp stub.
'use strict';
const assert=require('node:assert/strict');
const {createHmac}=require('node:crypto');
const {chromium}=require('playwright');
const {makeApp}=require('../lib/http');
const {makeStore}=require('../lib/storage');
const {initialState}=require('../lib/shop');
const {importCatalog}=require('../lib/import');
const china=require('../lib/china');
const token='only-tests';
function signed(id){
 const p=new URLSearchParams({auth_date:String(Math.floor(Date.now()/1000)),user:JSON.stringify({id,first_name:'Тест',username:'person'+id})});
 const key=createHmac('sha256','WebAppData').update(token).digest();
 p.append('hash',createHmac('sha256',key).update([...p].map(pair=>pair.join('=')).join('\n')).digest('hex'));
 return p.toString();
}
(async()=>{
 const db=makeStore({init:initialState});
 await importCatalog(db);
 const q=china.quote([{url:'https://item.taobao.com/item.htm?id=123456',photo:'/media/9fa574e0-db98-4a14-9e45-e86d27770080',cny:100,kg:1.5}],.5);
 await db.transact(s=>{
  s.paymentOptions.card=[{id:'bank',label:'Тестовый банк',details:'Тестовые реквизиты'}];
  s.china.push({id:'CN-SMOKE',userId:'101',customerNo:'10001',createdAt:new Date().toISOString(),status:'confirmed',...q});
 });
 const bot=new Proxy({},{get:(_,key)=>async()=>{}});
 const app=makeApp({db,token,adminId:'100',bot,secret:'test',url:'https://example.org',health:{botName:'test_bot'}});
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
 let browser;
 try{
 console.log('Launching local Chromium');
 browser=await chromium.launch({executablePath:process.env.CHROMIUM||'/usr/bin/chromium',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
 console.log('Chromium launched');
 const root='http://127.0.0.1:'+server.address().port;
 const errors=[];
 let checks=0;
 const newPage=async id=>{
  console.log('Opening fixture account',id);
  const p=await browser.newPage({viewport:{width:390,height:844},reducedMotion:'reduce'});
  p.on('pageerror',e=>errors.push(String(e)));
  const stub={initData:signed(id),colorScheme:'light'};
  await p.route('https://telegram.org/js/**',route=>route.fulfill({contentType:'application/javascript',body:'window.Telegram={WebApp:{...'+JSON.stringify(stub)+',initDataUnsafe:{},ready(){},expand(){},isVersionAtLeast(){return true},setHeaderColor(){},setBackgroundColor(){},BackButton:{onClick(){},show(){},hide(){}},HapticFeedback:{impactOccurred(){}}}};'}));
  return p;
 };
 const wait=async(p,sel)=>{await p.locator(sel).first().waitFor({state:'visible',timeout:8000});};
 const load=async(p,path,sel)=>{console.log('Loading',path);await p.goto(root+path,{timeout:15000});await wait(p,sel);await p.evaluate(()=>document.fonts.ready);};
 const fits=async(p,tag)=>{
  const {w,sw}=await p.evaluate(()=>({w:innerWidth,sw:document.documentElement.scrollWidth}));
  assert.ok(sw<=w+1,tag+' overflow '+w+' → '+sw);
  checks++;
 };
 const customer=await newPage(101);
 await load(customer,'/','[data-act="cat:clothes"]');
 for(const width of [320,360,375,390,430,768,1024,1440,1920]){
  await customer.setViewportSize({width,height:820});
  await fits(customer,'home');
 }
 await customer.setViewportSize({width:320,height:820});
 await customer.locator('[data-act="cat:clothes"]').click();
 await wait(customer,'[data-act="filter-sub:pants"]');
 for(const width of [320,360,390,430,768,1024,1440]){
  await customer.setViewportSize({width,height:820});await fits(customer,'catalog');
 }
 // All theme selections render in compact layouts.
 await load(customer,'/?profile=1','[data-act="appearance"]');
 await customer.setViewportSize({width:320,height:820});
 for(const theme of ['auto','day','night','ink','iris','oat','ice','berry','forest','ocean','plum','copper']){
  await customer.locator('[data-act="appearance"]').click();
  await customer.locator('[data-act="theme:'+theme+'"]').click();
  await fits(customer,'theme '+theme);
 }
 await load(customer,'/?orders=1&chinaId=CN-SMOKE','[data-act="china-checkout:CN-SMOKE"]');
 await customer.locator('[data-act="china-checkout:CN-SMOKE"]').click();
 await wait(customer,'#china-checkout');
 for(const width of [320,360,390,430,768,1024,1440]){
  await customer.setViewportSize({width,height:820});await fits(customer,'china checkout');
 }
 await customer.setViewportSize({width:390,height:844});
 await customer.locator('input[name=delivery][value=delivery]').check();
 await customer.locator('[name=lastName]').fill('Тестов');
 await customer.locator('[name=firstName]').fill('Тест');
 await customer.locator('[name=phone]').fill('+375291234567');
 await customer.locator('[name=europostAddress]').fill('Гомель, тестовое отделение');
 await customer.locator('input[name=payment][value=card]').check();
 await customer.locator('[name=paymentOption]').selectOption('bank');
 await customer.locator('input[type=checkbox]').check();
 await customer.locator('#china-checkout button.primary').click();
 await wait(customer,'#root .success');
 assert.match(await customer.locator('#root').innerText(),/80 BYN/);
 const order=(await db.read()).orders.find(o=>o.chinaId==='CN-SMOKE');
 assert.ok(order);
 await customer.locator('[data-act=orders]').last().click();
 await wait(customer,'[data-act="cancel:'+order.id+'"]');
 await customer.locator('[data-act="cancel:'+order.id+'"]').click();
 await customer.locator('[name=reason]').fill('Тестовая отмена');
 const cancelReq=customer.waitForResponse(r=>r.url().endsWith('/cancel')&&r.request().method()==='POST',{timeout:8000});
 await customer.locator('#cancel button.primary').click();
 console.log('Clicked cancel confirmation');
 let cancelled;try{cancelled=await cancelReq}catch(err){console.error('UI state:',(await customer.locator('body').innerText()).slice(0,3500),'page errors:',errors, 'orders:',(await db.read()).orders.map(o=>({id:o.id,status:o.status})));throw err}
 assert.equal(cancelled.status(),200,await cancelled.text());
 try{await customer.waitForFunction(()=>document.querySelector('#root').textContent.includes('Отменён'),null,{timeout:8000})}
 catch(err){console.error('UI state:',(await customer.locator('body').innerText()).slice(0,3500),'page errors:',errors);throw err}

 assert.equal((await db.read()).orders[0].status,'cancelled');
 for(const [path,sel] of [['/?rewards=weekly','.rw-wheel'],['/?rewards=super','.rw-wheel'],['/?bonus=1','.rw'],['/?giveaways=1','.rw']]){
  await load(customer,path,sel);
  for(const width of [320,390,768,1440]){await customer.setViewportSize({width,height:820});await fits(customer,path);}
 }
 // Normal catalog order, without touching live data.
 const product=(await db.read()).products.find(p=>p.stock===1);
 await load(customer,'/?product='+product.id,'#product button.primary');
 await customer.setViewportSize({width:390,height:844});
 await customer.locator('#product button.primary').click();
 await customer.locator('#sheet [data-act="cart"]').click();
 await wait(customer,'[data-act="checkout"]');
 await customer.locator('[data-act="checkout"]').click();
 await wait(customer,'#checkout');
 await customer.locator('#checkout input[type=checkbox]').check();
 await customer.locator('#checkout button.primary').click();
 await wait(customer,'#root .success');
 const ordinary=(await db.read()).orders.find(o=>o.items.some(i=>i.id===product.id));
 assert.ok(ordinary);assert.equal((await db.read()).products.find(p=>p.id===product.id).stock,0);
 await load(customer,'/?rewards=weekly','.rw-spin');
 await customer.locator('.rw-spin').click();
 await wait(customer,'.rw-win');
 assert.equal((await db.read()).benefits.accounts['101'].coupons.length,1);
 if(process.env.QA_SCREENSHOTS){
   await load(customer,'/','[data-act="cat:clothes"]');
   await customer.setViewportSize({width:390,height:844});
   await customer.screenshot({path:process.env.QA_SCREENSHOTS+'/shop-mobile.png',fullPage:true});
   await customer.setViewportSize({width:1440,height:900});
   await customer.screenshot({path:process.env.QA_SCREENSHOTS+'/shop-desktop.png',fullPage:true});
 }
 const admin=await newPage(100);
 await load(admin,'/?admin=1','.adm-panel .adm-card');
 for(const width of [320,390,768,1440]){await admin.setViewportSize({width,height:820});await fits(admin,'admin');}
 await load(admin,'/?rewardsAdmin=1','.rw');
 for(const width of [320,390,768,1440]){await admin.setViewportSize({width,height:820});await fits(admin,'rewards admin');}
 assert.deepEqual(errors,[]);
 console.log('UI smoke passed:',checks,'viewport/page/theme checks; China checkout/cancellation, catalog checkout and weekly prize via UI; zero JS exceptions');
 }finally{await browser?.close();server.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});

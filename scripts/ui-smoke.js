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
  s.paymentOptions.crypto=[{id:'chain',label:'USDT TON',details:'Тестовый адрес'}];
  s.china.push({id:'CN-SMOKE',userId:'101',customerNo:'10001',createdAt:new Date().toISOString(),status:'confirmed',...q});
 });
 const bot=new Proxy({},{get:(_,key)=>async()=>{}});
 const app=makeApp({db,token,adminId:'100',bot,secret:'test',requireTelegram:true,url:'https://example.org',health:{botName:'test_bot'},rewardMember:async()=>true});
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
  const stub={initData:id?signed(id):'',colorScheme:'light'};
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
 const guest=await newPage(null);
 await load(guest,'/','a[href*="start=shop"]');
 assert.equal(await guest.locator('[data-act="cat:clothes"]').count(),0);
 await guest.close();checks++;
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
 await customer.locator('[name=saveAddress]').check();
 await customer.locator('label.pay-method').filter({has:customer.locator('input[value=crypto]')}).click();
 await wait(customer,'label.pay-option');
 assert.match(await customer.locator('.pay-list').innerText(),/USDT TON/);
 await customer.locator('label.pay-method').filter({has:customer.locator('input[value=card]')}).click();
 await customer.locator('label.pay-option').filter({has:customer.locator('input[value=bank]')}).click();
 if(process.env.QA_SCREENSHOTS){await customer.locator('.pay').screenshot({path:process.env.QA_SCREENSHOTS+'/payments-mobile.png'});}
 await customer.locator('input[type=checkbox][required]').check();
 await customer.locator('#china-checkout button.primary').click();
 await wait(customer,'#root .success');
 assert.match(await customer.locator('#root').innerText(),/80 BYN/);
 assert.equal(await customer.locator('.payment-text').innerText(),'Тестовые реквизиты');
 await customer.context().grantPermissions(['clipboard-read','clipboard-write']);
 await customer.locator('[data-act=copy-payment]').click();
 assert.equal(await customer.evaluate(()=>navigator.clipboard.readText()),'Тестовые реквизиты');
 if(process.env.QA_SCREENSHOTS){await customer.locator('.payment-card').screenshot({path:process.env.QA_SCREENSHOTS+'/payment-details.png'});}
 const order=(await db.read()).orders.find(o=>o.chinaId==='CN-SMOKE');
 assert.ok(order);
 assert.equal((await db.read()).clients.find(c=>c.id==='101').deliveryAddress.europostAddress,'Гомель, тестовое отделение');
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
 await customer.locator('#checkout input[type=checkbox][required]').check();
 await customer.locator('#checkout button.primary').click();
 await wait(customer,'#root .success');
 const ordinary=(await db.read()).orders.find(o=>o.items.some(i=>i.id===product.id));
 assert.ok(ordinary);assert.equal((await db.read()).products.find(p=>p.id===product.id).stock,0);
 // Mark the isolated fixture as completed, then verify per-product reviews and repeat-to-cart.
 await db.transact(s=>{
   const order=s.orders.find(o=>o.id===ordinary.id);order.status='completed';order.paid=true;
   const p=s.products.find(p=>p.id===product.id);p.stock=4;p.sizeChart=[['Размер','Длина, см'],['M','70']];
 });
 await load(customer,'/?orders=1','[data-act="review:'+ordinary.id+'"]');
 await customer.locator('[data-act="review:'+ordinary.id+'"]').click();
 await wait(customer,'#review [name=productId]');
 assert.equal(await customer.locator('#review [name=productId]').inputValue(),product.id);
 await customer.locator('#review [name=text]').fill('Проверенный товар');
 await customer.locator('#review button.primary').click();
 await customer.waitForFunction(()=>!document.querySelector('#sheet').open);
 const addedReview=(await db.read()).reviews.find(r=>r.orderId===ordinary.id);
 assert.equal(addedReview.productId,product.id);assert.equal(addedReview.productName,product.name);assert.equal(addedReview.approved,false);
 await db.transact(s=>{s.reviews.find(r=>r.id===addedReview.id).approved=true});
 await load(customer,'/?product='+product.id,'#product button.primary');
 assert.match(await customer.locator('.product-reviews').innerText(),/Проверенный товар/);
 await customer.locator('[data-act=size-chart]').click();await wait(customer,'.size-table td');
 assert.equal(await customer.locator('.size-table td').innerText(),'70');
 await customer.locator('#sheet [data-act=close]').click();
 await load(customer,'/?orders=1','[data-act="repeat:'+ordinary.id+'"]');
 await customer.locator('[data-act="repeat:'+ordinary.id+'"]').click();await wait(customer,'[data-act=checkout]');
 assert.equal((await db.read()).clients.find(c=>c.id==='101').cart[0].id,product.id);

 await load(customer,'/?rewards=weekly','.rw-spin');
 await customer.locator('.rw-spin').click();
 await wait(customer,'.rw-win');
 const wallet=(await db.read()).benefits.accounts['101'];
 assert.equal(wallet.coupons.length,wallet.spins[0].kind==='none'?0:1);
 if(wallet.spins[0].kind==='none')assert.match(await customer.locator('.rw-win').innerText(),/Ничего/);
 if(process.env.QA_SCREENSHOTS){
   await load(customer,'/','[data-act="cat:clothes"]');
   await customer.setViewportSize({width:390,height:844});
   await customer.screenshot({path:process.env.QA_SCREENSHOTS+'/shop-mobile.png',fullPage:true});
   await customer.setViewportSize({width:1440,height:900});
   await customer.screenshot({path:process.env.QA_SCREENSHOTS+'/shop-desktop.png',fullPage:true});
 }
 const admin=await newPage(100);
 await load(admin,'/?admin=1','.adm-panel .adm-card');
 assert.equal(await admin.locator('[data-adm=tab][data-value=finance]').count(),0);
 await admin.locator('[data-adm=edit]').first().click();
 await wait(admin,'form[data-form=product]');
 assert.equal(await admin.locator('[name=unitCost],[name=sampleUnitCost]').count(),0);
 await admin.locator('[data-adm=cancel]').click();
 for(const width of [320,390,768,1440]){await admin.setViewportSize({width,height:820});await fits(admin,'admin');}
 await admin.locator('[data-adm=tab][data-value=notifications]').click();
 await wait(admin,'.adm-body .adm-editor');
 assert.match(await admin.locator('.adm-body').innerText(),/Очередь Telegram/);
 await admin.locator('[data-adm=tab][data-value=settings]').click();
 await wait(admin,'[data-adm=download-backup]');
 await load(customer,'/?profile=1','[data-act=notifications]');
 await customer.locator('[data-act=notifications]').click();
 await customer.locator('#notifications [name=favorites]').check();
 await customer.locator('#notifications [name=cart]').check();
 await customer.locator('#notifications button.primary').click();
 await customer.waitForFunction(()=>!document.querySelector('#sheet').open);
 assert.deepEqual((await db.read()).clients.find(c=>c.id==='101').notifications,{favorites:true,cart:true});
 await customer.locator('[data-act=notifications]').click();
 await customer.locator('#notifications [name=favorites]').uncheck();
 await customer.locator('#notifications [name=cart]').uncheck();
 await customer.locator('#notifications button.primary').click();
 await customer.waitForFunction(()=>!document.querySelector('#sheet').open);
 assert.deepEqual((await db.read()).clients.find(c=>c.id==='101').notifications,{favorites:false,cart:false});
 await load(admin,'/?rewardsAdmin=1','[name=couponDays]');
 assert.equal(await admin.locator('.rw-risk').count(),0);
 assert.equal(await admin.locator('[name=couponDays]').inputValue(),'30');
 assert.equal(await admin.locator('[name=maxDiscount]').count(),0);
 for(const width of [320,390,768,1440]){await admin.setViewportSize({width,height:820});await fits(admin,'rewards admin');}
 // Create and join a multiple-channel giveaway in the isolated test UI.
 await admin.setViewportSize({width:390,height:844});
 await admin.locator('[data-rw="tab:manage"]').click();
 await admin.locator('[data-rw="create"]').click();
 await admin.locator('[name=title]').fill('Проверка двух каналов');
 await admin.locator('[name=prizes]').fill('Приз один\nПриз два');
 await admin.locator('[name=channels]').fill('@shop_news\nhttps://t.me/shop_second');
 if(process.env.QA_SCREENSHOTS)await admin.locator('[data-kind=draw]').screenshot({path:process.env.QA_SCREENSHOTS+'/giveaway-editor.png'});
 await admin.locator('[data-kind=draw] button.rw-btn').click();
 await wait(admin,'.rw-draw');
 const draw=(await db.read()).benefits.draws[0];
 assert.deepEqual(draw.channels,['@shop_news','@shop_second']);
 await load(customer,'/?giveaways=1','.rw-draw');
 assert.equal(await customer.locator('.rw-channel-list a').count(),2);
 assert.deepEqual(await customer.locator('.rw-channel-list a').evaluateAll(a=>a.map(x=>x.href)),['https://t.me/shop_news','https://t.me/shop_second']);
 assert.equal(await customer.locator('.rw-channel-ok').count(),0);
 await customer.locator('[data-rw="check:'+draw.id+'"]').click();
 await customer.waitForFunction(()=>document.querySelectorAll('.rw-channel-ok').length===2);
 assert.equal(await customer.locator('.rw-channel-ok').count(),2);
 assert.equal((await db.read()).benefits.draws[0].entries.length,0);
 await customer.locator('[data-rw="enter:'+draw.id+'"]').click();
 await wait(customer,'.rw-joined');assert.deepEqual((await db.read()).benefits.draws[0].entries,['101']);
 for(const width of [320,390,768,1440]){await customer.setViewportSize({width,height:820});await fits(customer,'multiple-channel giveaway');}
 if(process.env.QA_SCREENSHOTS){await customer.setViewportSize({width:390,height:844});await customer.locator('.rw-draw').screenshot({path:process.env.QA_SCREENSHOTS+'/giveaway-card.png'});}
 // Expedite just the isolated fixture's deadline and let the actual scheduler close it.
 await db.transact(s=>{s.benefits.draws[0].endAt=Date.now()-1});
 await load(customer,'/?giveaways=1','.rw-draw');
 for(let i=0;i<20&&!(await db.read()).benefits.draws[0].closedAt;i++)await new Promise(r=>setTimeout(r,100));
 assert.ok((await db.read()).benefits.draws[0].closedAt);
 await load(admin,'/?rewardsAdmin=1','[name=couponDays]');
 await admin.locator('[data-rw="tab:manage"]').click();
 await wait(admin,'.rw-prize-winner');
 assert.match(await admin.locator('.rw-prize-winner').innerText(),/Ожидает выдачи/);
 admin.once('dialog',dialog=>dialog.accept());
 await admin.locator('[data-rw="fulfill:'+draw.id+':0"]').click();
 await admin.waitForFunction(()=>document.querySelector('.rw-prize-winner')?.textContent.includes('Выдан ·'));
 await load(customer,'/?giveaways=1','.rw-prize-winner');
 assert.match(await customer.locator('.rw-prize-winner').innerText(),/Выдан ·/);
 assert.equal(await customer.locator('.rw-prize-winner [data-rw]').count(),0);
 // The original gross cart (all quantities) must meet the configured limit.
 const priceLimit=await db.transact(s=>{
   const {upsertProduct,upsertPromo}=require('../lib/shop');
   const a=upsertProduct(s,{name:'Тест 40',category:'tech',price:40,stock:10});
   const b=upsertProduct(s,{name:'Тест 60',category:'tech',price:60,stock:10});
   const over=upsertProduct(s,{name:'Тест 100.01',category:'tech',price:100.01,stock:10});
   upsertPromo(s,{code:'LIMIT20',discount:20});
   return {a:a.id,b:b.id,over:over.id};
 });
 const buyer112=await newPage(112);
 await load(buyer112,'/?product='+priceLimit.over,'#product button.primary');
 await db.transact(s=>{
   s.benefits.accounts['112']={funds:2500,credits:0,coupons:[],spins:[],history:[]};
 });
 const addLimitProduct=async(id)=>{
   await load(buyer112,'/?product='+id,'#product button.primary');
   await buyer112.locator('#product button.primary').click();
   await buyer112.locator('#sheet [data-act="cart"]').click();
   await wait(buyer112,'[data-act="checkout"]');
 };
 await addLimitProduct(priceLimit.over);
 await buyer112.locator('#promo [name=code]').fill('LIMIT20');
 await buyer112.locator('#promo button').click();
 await wait(buyer112,'[data-act="no-promo"]');
 assert.match(await buyer112.locator('#root').innerText(),/Уменьшите сумму корзины/);
 assert.equal(await buyer112.locator('#bonus').count(),0);
 await buyer112.locator('[data-act="checkout"]').click();
 assert.equal(await buyer112.locator('#checkout').count(),0);
 assert.equal((await db.read()).promos.find(p=>p.code==='LIMIT20').used,0);
 await buyer112.locator('[data-act="remove:0"]').click();
 await addLimitProduct(priceLimit.a);
 await addLimitProduct(priceLimit.b);
 await wait(buyer112,'#bonus');
 assert.match(await buyer112.locator('.summary strong').innerText(),/80 BYN/);
 await buyer112.locator('#bonus [name=amount]').fill('10');
 await buyer112.locator('#bonus button.primary').click();
 assert.match(await buyer112.locator('.summary strong').innerText(),/70 BYN/);
 await buyer112.locator('[data-act="plus:0"]').click();
 assert.equal(await buyer112.locator('#bonus').count(),0);
 assert.match(await buyer112.locator('.summary strong').innerText(),/140 BYN/);
 await buyer112.locator('[data-act="minus:0"]').click();
 assert.match(await buyer112.locator('.summary strong').innerText(),/70 BYN/);
 // Save a different limit via the actual owner form, then verify the buyer
 // can use the same promo and balance on a larger multi-item cart.
 await load(admin,'/?rewardsAdmin=1','[name=discountCartLimit]');
 assert.equal(await admin.locator('[name=discountCartLimit]').inputValue(),'100');
 await admin.locator('[name=discountCartLimit]').fill('140');
 await admin.locator('form[data-kind=settings] button.rw-btn').click();
 await admin.waitForFunction(()=>document.querySelector('#toast')?.textContent.includes('Правила сохранены'));
 assert.equal((await db.read()).benefits.rules.discountCartLimit,140);
 await load(admin,'/?rewardsAdmin=1','[name=discountCartLimit]');
 assert.equal(await admin.locator('[name=discountCartLimit]').inputValue(),'140');
 await addLimitProduct(priceLimit.a);
 assert.match(await buyer112.locator('.summary strong').innerText(),/112 BYN/);
 await buyer112.locator('#bonus [name=amount]').fill('10');
 await buyer112.locator('#bonus button.primary').click();
 assert.match(await buyer112.locator('.summary strong').innerText(),/102 BYN/);
 await buyer112.locator('[data-act="checkout"]').click();
 await wait(buyer112,'#checkout');
 await buyer112.locator('#checkout input[type=checkbox][required]').check();
 await buyer112.locator('#checkout button.primary').click();
 await wait(buyer112,'#root .success');
 const mixed=(await db.read()).orders.find(o=>o.userId==='112');
 assert.equal(mixed.total,102);assert.equal(mixed.discountAmount,28);assert.equal(mixed.bonusSpent,10);
 assert.equal((await db.read()).benefits.accounts['112'].funds,1500);
 assert.deepEqual(errors,[]);
 console.log('UI smoke passed:',checks,'viewport/page/theme checks; China checkout/cancellation, catalog checkout, verified review, size chart, saved address, repeat-to-cart, weekly prize and multi-channel checklist, giveaway closure and prize fulfillment via UI; zero JS exceptions');
 }finally{await browser?.close();server.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});

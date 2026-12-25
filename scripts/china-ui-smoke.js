// Local UI test: generated screenshot and in-memory state, never live data.
'use strict';
const assert=require('node:assert/strict');
const {createHmac}=require('node:crypto');
const {chromium}=require('playwright');
const sharp=require('sharp');
const {makeApp}=require('../lib/http');
const {makeStore}=require('../lib/storage');
const {initialState}=require('../lib/shop');
const token='only-tests';
function signed(id){
 const p=new URLSearchParams({auth_date:String(Math.floor(Date.now()/1000)),user:JSON.stringify({id,first_name:'Тест'})});
 const key=createHmac('sha256','WebAppData').update(token).digest();
 p.append('hash',createHmac('sha256',key).update([...p].map(pair=>pair.join('=')).join('\n')).digest('hex'));
 return p.toString();
}
(async()=>{
 const db=makeStore({init:initialState});
 const bot=new Proxy({},{get:()=>async()=>{}});
 const app=makeApp({db,token,adminId:'100',bot,secret:'test',requireTelegram:true,url:'https://example.org'});
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
 let browser;
 try{
  browser=await chromium.launch({executablePath:process.env.CHROMIUM||'/usr/bin/chromium',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
  const base='http://127.0.0.1:'+server.address().port;
  const errors=[];
  const page=async id=>{
   const p=await browser.newPage({viewport:{width:390,height:844},reducedMotion:'reduce'});
   p.on('pageerror',err=>errors.push(String(err)));
   const stub={initData:signed(id),colorScheme:'light'};
   await p.route('https://telegram.org/js/**',route=>route.fulfill({contentType:'application/javascript',body:'window.Telegram={WebApp:{...'+JSON.stringify(stub)+',initDataUnsafe:{},ready(){},expand(){},isVersionAtLeast(){return true},setHeaderColor(){},setBackgroundColor(){},BackButton:{onClick(){},show(){},hide(){}},HapticFeedback:{impactOccurred(){}}}};'}));
   return p;
  };
  const wait=async(p,selector)=>p.locator(selector).first().waitFor({state:'visible',timeout:15000});
  const fits=async(p)=>{
    for(const width of [320,390,768,1440]){
      await p.setViewportSize({width,height:844});
      assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'China overflow '+width);
    }
    await p.setViewportSize({width:390,height:844});
  };
  const admin=await page(100);await admin.goto(base+'/?admin=1');await wait(admin,'[data-adm=tab][data-value=settings]');
  await admin.locator('[data-adm=tab][data-value=settings]').click();await wait(admin,'[name=quoteValidityDays]');
  assert.equal(await admin.locator('[name=shippingPerKg],[name=commissionPercent]').count(),0);
  await admin.locator('[name=quoteValidityDays]').fill('2');
  await fits(admin);
  const settings=admin.waitForResponse(r=>r.url().endsWith('/api/admin/settings')&&r.request().method()==='POST');
  await admin.locator('[data-form=settings] button[type=submit]').click();
  assert.equal((await settings).status(),200);
  const customer=await page(101);await customer.goto(base+'/?china=1');await wait(customer,'#china [name=url]');
  const screenshot=await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="600" height="420"><rect width="100%" height="100%" fill="white"/><text x="20" y="130" font-family="DejaVu Sans" font-size="54">CNY 20.20</text><text x="20" y="250" font-family="DejaVu Sans" font-size="46">Boxer briefs</text></svg>')).png().toBuffer();
  const form=customer.locator('#china');
  assert.deepEqual(await form.locator('input,select,textarea').evaluateAll(nodes=>nodes.map(n=>n.name)),['url','photo']);
  await form.locator('button.primary').click();
  await wait(customer,'#china .error');
  assert.match(await form.locator('.error').innerText(),/ссылку или фото/);
  const blank=await sharp({create:{width:160,height:120,channels:3,background:'white'}}).png().toBuffer();
  const first=form.locator('.china-item').nth(0);
  await first.locator('[name=url]').fill('https://example.com/item');
  await first.locator('[name=photo]').setInputFiles({name:'fixture.png',mimeType:'image/png',buffer:screenshot});
  await form.locator('[data-act=more-china]').click();
  await form.locator('.china-item').nth(1).locator('[name=photo]').setInputFiles({name:'blank.png',mimeType:'image/png',buffer:blank});
  await form.locator('[data-act=more-china]').click();
  await form.locator('.china-item').nth(2).locator('[name=url]').fill('https://example.com/unknown-item');
  await fits(customer);await form.locator('button.primary').click();await wait(customer,'.correction');
  let q=(await db.read()).china[0];
  assert.equal(q.items[0].cny,20.2);assert.equal(q.items[0].qty??1,1);
  assert.equal(q.items[1].cny,null);assert.ok(q.items[1].photo);assert.ok(!q.items[1].url);
  assert.equal(q.items[2].cny,null);assert.ok(q.items[2].url);assert.ok(!q.items[2].photo);
  assert.equal(q.total,null);assert.equal(q.shipping,undefined);assert.equal(q.kg,undefined);assert.equal(q.commission,undefined);
  assert.match(await customer.locator('.correction').innerText(),/Введите точную цену товара в юанях/);
  const correction=customer.locator('.correction');
  assert.equal(await correction.locator('input,select,textarea').count(),3);
  assert.equal(await correction.locator('a[href=""]').count(),0);
  await correction.locator('[name=cny]').nth(1).fill('21');
  await correction.locator('[name=cny]').nth(2).fill('40');
  const corrected=customer.waitForResponse(r=>r.url().endsWith('/correct'));
  await correction.locator('button').click();assert.equal((await corrected).status(),200);
  await customer.waitForFunction(()=>document.querySelectorAll('.correction [name=cny]')[1]?.dataset.start==='21');
  q=(await db.read()).china[0];assert.equal(q.items[1].priceSource,'customer');assert.equal(q.items[2].priceSource,'customer');assert.equal(q.total,40.6);
  await fits(customer);
  await admin.reload();await wait(admin,'[data-adm=tab][data-value=china]');
  await admin.locator('[data-adm=tab][data-value=china]').click();
  await admin.locator('.adm-card summary').first().click();
  await wait(admin,'[data-form=china] [name=cny]');
  assert.equal(await admin.locator('[data-form=china] [name=kg]').count(),0);
  assert.doesNotMatch(await admin.locator('[data-form=china]').innerText(),/NaN|undefined/);
  const confirmed=admin.waitForResponse(r=>r.url().includes('/api/admin/china/')&&r.request().method()==='POST');
  await admin.locator('[data-form=china] button[type=submit]').click();await wait(admin,'dialog[open]');
  await admin.locator('dialog[open] [value=yes]').click();assert.equal((await confirmed).status(),200);
  q=(await db.read()).china[0];assert.ok(q.expiresAt);assert.equal(q.status,'confirmed');
  await customer.goto(base+'/?orders=1&chinaId='+q.id);await wait(customer,'[data-act="china-checkout:'+q.id+'"]');
  await customer.locator('[data-act="china-checkout:'+q.id+'"]').click();await wait(customer,'#china-checkout');
  assert.doesNotMatch(await customer.locator('#china-checkout').innerText(),/Комиссия магазина|Доставка из Китая|NaN|undefined/);
  await customer.locator('#china-checkout input[type=checkbox][required]').check();
  await customer.locator('#china-checkout button.primary').click();await wait(customer,'.success');
  const order=(await db.read()).orders[0];
  assert.equal(order.total,40.6);assert.equal(order.items[0].qty,1);assert.equal(order.shipping,undefined);assert.equal(order.kg,undefined);
  assert.deepEqual(errors,[]);
  console.log('China price-only UI smoke passed: optional sources, OCR, manual fallback, admin confirmation, checkout, 4 viewport sizes');
 }finally{await browser?.close();server.close()}
})().catch(err=>{console.error(err);process.exitCode=1});

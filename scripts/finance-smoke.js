// Optional Playwright smoke with an isolated in-memory test store; no external APIs.
'use strict';
const assert=require('node:assert/strict');
const {createHmac}=require('node:crypto');
const {chromium}=require('playwright');
const {makeApp}=require('../lib/http'),{makeStore}=require('../lib/storage'),shop=require('../lib/shop');
const token='only-tests';
function signed(id){
 const p=new URLSearchParams({auth_date:String(Math.floor(Date.now()/1000)),user:JSON.stringify({id,first_name:'Тест'})});
 const key=createHmac('sha256','WebAppData').update(token).digest();
 p.append('hash',createHmac('sha256',key).update([...p].map(pair=>pair.join('=')).join('\n')).digest('hex'));
 return p.toString();
}
(async()=>{
 const db=makeStore({init:shop.initialState});
 await db.transact(s=>{
   shop.upsertProduct(s,{category:'tech',name:'Тестовый товар',price:40,unitCost:15});
   s.orders.push({id:'ORD-UNKNOWN',status:'completed',paid:true,total:35,items:[],username:'testclient',userId:'101',createdAt:'2026-12-01T10:00:00Z'},
     {id:'ORD-KNOWN',status:'completed',paid:true,total:40,financeCost:20,items:[],userId:'101',createdAt:'2026-12-01T10:00:00Z'},
     {id:'ORD-UNPAID',status:'new',paid:false,total:15,items:[],userId:'101',createdAt:'2026-12-01T10:00:00Z'});
 });
 const app=makeApp({db,token,adminId:'100',bot:new Proxy({},{get:()=>async()=>{}}),secret:'test',url:'https://example.org'});
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
 let browser;
 try{
  browser=await chromium.launch({executablePath:process.env.CHROMIUM||'/usr/bin/chromium',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
  const page=await browser.newPage({viewport:{width:390,height:844},acceptDownloads:true});
  const errors=[];page.on('pageerror',e=>errors.push(String(e)));
  const stub={initData:signed(100),colorScheme:'light'};
  await page.route('https://telegram.org/js/**',route=>route.fulfill({contentType:'application/javascript',body:'window.Telegram={WebApp:{...'+JSON.stringify(stub)+',initDataUnsafe:{},ready(){},expand(){},isVersionAtLeast(){return true},setHeaderColor(){},setBackgroundColor(){},BackButton:{onClick(){},show(){},hide(){}},HapticFeedback:{impactOccurred(){}}}};'}));
  await page.goto('http://127.0.0.1:'+server.address().port+'/?admin=1');
  await page.locator('.adm-finance').waitFor({state:'visible'});
  assert.match(await page.locator('.adm-finance').innerText(),/Не рассчитано/);
  for(const width of [320,360,390,430,768,1440]){
   await page.setViewportSize({width,height:844});
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true,'overflow '+width);
  }
  await page.setViewportSize({width:390,height:844});
  const expense=page.locator('form[data-form="finance-expense"]').first();
  await expense.locator('[name=amount]').fill('5,50');
  await expense.locator('[name=label]').fill('Тестовый расход');
  await expense.locator('button[type=submit]').click();
  await page.locator('.adm-fin-expense').waitFor({state:'visible'});
  assert.equal((await db.read()).shopExpenses[0].amount,5.5);
  await page.locator('summary').filter({hasText:'Заказы без стоимости'}).click();
  await page.locator('[data-adm=finance-order][data-value=ORD-UNKNOWN]').click();
  await page.locator('.adm-card summary').first().click();
  const cost=page.locator('form[data-form="finance-cost"]');
  await cost.locator('[name=actualCost]').fill('10');
  await cost.locator('button[type=submit]').click();
  await page.waitForFunction(()=>document.querySelector('.adm-info')?.textContent?.includes('Себестоимость'));
  await page.waitForFunction(()=>document.querySelector('form[data-form="finance-cost"] [name=actualCost]')?.value==='10');
  await page.locator('[data-adm=tab][data-value=finance]').click();
  await page.locator('.adm-finance').waitFor();
  assert.match(await page.locator('.adm-stat-grid').innerText(),/39,50|39,5/);
  const dl=page.waitForEvent('download');await page.locator('[data-adm=finance-export]').click();const downloaded=await dl;assert.equal(downloaded.suggestedFilename(),'shop-finance.csv');
  const contents=await require('node:fs/promises').readFile(await downloaded.path(),'utf8');assert.ok(contents.includes('ORD-UNKNOWN'));
  if(process.env.QA_SCREENSHOTS)await page.screenshot({path:process.env.QA_SCREENSHOTS+'/finance-mobile.png',fullPage:true});
  assert.deepEqual(errors,[]);
  console.log('Finance UI smoke passed: 6 widths, expense creation, order cost override, Excel download, no JS exceptions.');
 }finally{await browser?.close();server.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});

// Optional local browser smoke test; synthetic receipt and in-memory storage only.
const assert=require('node:assert/strict'),{createHmac}=require('node:crypto'),{chromium}=require('playwright'),sharp=require('sharp');
const {makeApp}=require('../lib/http'),{makeStore}=require('../lib/storage'),shop=require('../lib/shop');
const token='only-tests';
function signed(id){const p=new URLSearchParams({auth_date:String(Math.floor(Date.now()/1000)),user:JSON.stringify({id,first_name:'Тест'})});p.append('hash',createHmac('sha256',createHmac('sha256','WebAppData').update(token).digest()).update([...p].map(pair=>pair.join('=')).join('\n')).digest('hex'));return p.toString()}
(async()=>{
 const db=makeStore({init:shop.initialState}),app=makeApp({db,token,adminId:'100',bot:new Proxy({},{get:()=>async()=>{}}),secret:'test',requireTelegram:true,url:'https://example.test'});
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
 const root='http://127.0.0.1:'+server.address().port;
 const term=await db.transact(s=>{
  s.paymentOptions.card=[{id:'bank',label:'Тест банк',details:'Тест реквизиты'}];
  return shop.upsertProduct(s,{category:'clothes',name:'Тестовый вариант',price:12,stock:1,sizes:['S','M'],colors:['Red','Blue'],variantStock:[{size:'S',color:'Red',stock:0},{size:'S',color:'Blue',stock:2},{size:'M',color:'Red',stock:1},{size:'M',color:'Blue',stock:0}]})
 });
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM||'/usr/bin/chromium',args:['--no-sandbox','--disable-dev-shm-usage']});
 let errors=[];
 async function page(id){
  const p=await browser.newPage({viewport:{width:390,height:844},reducedMotion:'reduce'});p.on('pageerror',e=>errors.push(String(e)));
  const stub={initData:signed(id),colorScheme:'light'};
  await p.route('https://telegram.org/js/**',route=>route.fulfill({contentType:'application/javascript',body:'window.Telegram={WebApp:{...'+JSON.stringify(stub)+',initDataUnsafe:{},ready(){},expand(){},isVersionAtLeast(){return true},setHeaderColor(){},setBackgroundColor(){},BackButton:{onClick(){},show(){},hide(){}},HapticFeedback:{impactOccurred(){}}}};'}));
  return p;
 }
 try{
  const c=await page(101);await c.goto(root+'/?product='+term.id);await c.locator('#product').waitFor();
  assert.ok(await c.locator('#product button.primary').isDisabled());
  await c.locator('label.choice').filter({has:c.locator('input[name=color][value=Blue]')}).click();
  assert.ok(await c.locator('#product button.primary').isEnabled());assert.match(await c.locator('#variant-availability').innerText(),/2/);
  await c.locator('#product button.primary').click();await c.locator('#sheet [data-act=cart]').click();
  await c.locator('[data-act=checkout]').click();await c.locator('#checkout').waitFor();
  await c.locator('label.pay-method').filter({has:c.locator('input[value=card]')}).click();
  await c.locator('label.pay-option').filter({has:c.locator('input[value=bank]')}).click();
  await c.locator('input[type=checkbox][required]').check();await c.locator('#checkout button.primary').click();
  await c.locator('#root .success').waitFor();
  const o=(await db.read()).orders[0];assert.ok(o.reserveUntil);assert.equal(o.items[0].color,'Blue');
  await c.locator('[data-act="claim-payment:'+o.id+'"]').click();
  const buffer=await sharp({create:{width:30,height:30,channels:3,background:'white'}}).png().toBuffer();
  await c.locator('input[name=receipt]').setInputFiles({name:'fixture.png',mimeType:'image/png',buffer});
  await c.locator('#claim-payment button.primary').click();
  await c.locator('.order-progress').waitFor();await c.getByText('Оплата ожидает проверки менеджером.').waitFor();
  assert.equal((await db.read()).orders[0].paymentClaimAt!=null,true);
  const a=await page(100);await a.goto(root+'/?admin=1');await a.locator('[data-adm=tab][data-value=orders]').click();
  await a.locator('details.adm-card summary').first().click();
  await a.locator('[data-adm=view-receipt]').click();
  await a.locator('dialog[open] img[alt="Чек оплаты"]').waitFor();await a.getByRole('button',{name:'Закрыть',exact:true}).click();
  await a.locator('form[data-form=status] label.adm-switch').filter({has:a.locator('input[name=paid]')}).click();
  await a.locator('form[data-form=status] button[type=submit]').click();
  await a.waitForFunction(()=>document.querySelector('.adm-panel').textContent.includes('Оплата получена'));
  assert.equal((await db.read()).orders[0].paid,true);
  await a.locator('[data-adm=tab][data-value=products]').click();
  await a.locator('[data-adm=edit][data-value="'+term.id+'"]').click();
  await a.locator('.adm-variant-grid').waitFor();
  assert.equal(await a.locator('.adm-variant-grid input').count(),4);
  assert.equal(await a.locator('[name=stock]').isDisabled(),true);
  assert.equal(await a.locator('.adm-variant-grid input').nth(1).inputValue(),'1');
  assert.equal(errors.length,0,errors.join('\n'));console.log('Targeted UI passed: variant selection, checkout, receipt claim, owner receipt and approval, variant editor');
 }finally{await browser.close();app.locals.stopReservations();server.close()}
})().catch(e=>{console.error(e);process.exitCode=1});

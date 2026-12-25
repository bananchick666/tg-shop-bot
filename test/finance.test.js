'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createHmac}=require('node:crypto');
const finance=require('../lib/finance'),shop=require('../lib/shop'),options=require('../lib/options');
const {makeApp}=require('../lib/http'),{makeStore}=require('../lib/storage');
const token='only-tests';
function signed(id){
 const p=new URLSearchParams({auth_date:String(Math.floor(Date.now()/1000)),user:JSON.stringify({id,first_name:'Тест'})});
 const key=createHmac('sha256','WebAppData').update(token).digest();
 p.append('hash',createHmac('sha256',key).update([...p].map(pair=>pair.join('=')).join('\n')).digest('hex'));
 return p.toString();
}
const orderBody=(id,requestId='finance-order-001')=>({requestId,delivery:'pickup',payment:'cash',items:[{id,qty:2}]});
test('catalog costs are owner validated and snapshotted for the exact order; zero and unknown are distinct',()=>{
 const s=shop.initialState(),user={id:101};
 const p=shop.upsertProduct(s,{category:'tech',name:'A',price:30,unitCost:'12,34'});
 assert.equal(p.unitCost,12.34);
 assert.throws(()=>shop.upsertProduct(s,{id:p.id,unitCost:-1}));
 assert.throws(()=>shop.upsertProduct(s,{id:p.id,unitCost:'1.234'}));
 const o=shop.checkout(s,orderBody(p.id),user).order;
 assert.equal(o.financeCost,24.68);
 shop.upsertProduct(s,{id:p.id,unitCost:0});
 assert.equal(o.financeCost,24.68);
 const free=shop.checkout(s,orderBody(p.id,'finance-order-free'),user).order;
 assert.equal(free.financeCost,0);
 const unknown=shop.upsertProduct(s,{category:'tech',name:'B',price:10});
 assert.equal(finance.snapshotCost(s,[{id:p.id,qty:1},{id:unknown.id,qty:1}]),null);
 const perfume=shop.upsertProduct(s,{category:'perfume',name:'C',price:40,unitCost:10,samplePrice:5,sampleUnitCost:0.99});
 assert.equal(finance.snapshotCost(s,[{id:perfume.id,qty:2,sample:true}]),1.98);
 finance.updateCost(s,o.id,'28,20','100');assert.equal(finance.effectiveCost(o),28.2);
 finance.updateCost(s,o.id,null,'100');assert.equal(finance.effectiveCost(o),24.68);
 assert.equal(finance.publicProduct(p).unitCost,undefined);
 assert.equal(finance.publicOrder(o).financeCost,undefined);
 assert.equal(finance.publicOrder(o).actualCost,undefined);
});
test('financial statement distinguishes unpaid and pending orders, partial unknowns, realized rewards and expenses',()=>{
 const s=shop.initialState();
 s.orders=[
  {id:'known',status:'completed',paid:true,total:85,financeCost:25,discount:10,bonusSpent:5,giftDiscount:0,code:'WHEEL-RABC',items:[{price:100,qty:1}],rewardSettlement:{referral:425}},
  {id:'unknown',status:'completed',paid:true,total:60,items:[{price:60,qty:1}]},
  {id:'free',status:'completed',paid:false,total:0,financeCost:0,items:[]},
  {id:'open',status:'new',paid:false,total:7,financeCost:6},
  {id:'pending',status:'sent',paid:true,total:8,financeCost:4},
  {id:'cancelled',status:'cancelled',paid:true,total:9,financeCost:4},
 ];
 s.benefits={accounts:{'101':{funds:2000}}};
 const exp=finance.expense(s,{day:'2026-12-01',category:'marketing',label:'=HYPERLINK("bad")',amount:'7,20'},'100');
 assert.throws(()=>finance.expense(s,{day:'2026-02-31',category:'marketing',amount:3},'100'));
 let f=finance.summarize(s);
 assert.equal(f.revenue,145);assert.equal(f.knownCogs,25);assert.equal(f.completedCount,3);
 assert.equal(f.knownGross,60);assert.equal(f.unknownCount,1);assert.equal(f.unknownRevenue,60);
 assert.equal(f.netProfit,null);assert.equal(f.grossProfit,null);assert.equal(f.unpaidCount,1);assert.equal(f.unpaidTotal,7);
 assert.equal(f.paidPendingTotal,8);assert.equal(f.paidCancelledTotal,9);assert.equal(f.rewards.bonus,5);
 assert.equal(f.rewards.redeemedTotal,15);assert.equal(f.rewards.referralAccrued,4.25);assert.equal(f.rewards.walletBalance,20);
 finance.updateCost(s,'unknown',30,'100');f=finance.summarize(s);
 assert.equal(f.grossProfit,90);assert.equal(f.netProfit,82.8);assert.equal(f.margin,62.07);
 const csv=finance.csv(s);assert.ok(csv.startsWith('\uFEFF'));assert.ok(csv.includes("\"'=HYPERLINK(\"\"bad\"\")\""));
 assert.equal(finance.csvCell('  +cmd'),'\"\'  +cmd\"');assert.equal(finance.csvCell(-3.2),'-3,2');
 finance.expense(s,{...exp,amount:10},'100');assert.equal(finance.summarize(s).operatingExpenses,10);
 finance.deleteExpense(s,exp.id,'100',true);assert.equal(finance.summarize(s).netProfit,90);
});
test('deleting paid orders retains accounting without personal data, and archived unknown costs remain correctable',()=>{
 const s=shop.initialState();s.orders=[{id:'abc',status:'completed',paid:true,total:20,userId:'101',phone:'secret',paymentDetails:'secret',requestId:'xyz'}];
 options.erase(s,'orders','abc',true);
 assert.equal(s.orders.length,0);assert.equal(s.financeArchived.length,1);
 assert.equal(finance.summarize(s).revenue,20);assert.equal(finance.summarize(s).netProfit,null);
 assert.ok(!JSON.stringify(s.financeArchived).includes('secret'));assert.equal(s.financeArchived[0].userId,undefined);
 finance.updateCost(s,'abc',3,'100');assert.equal(finance.summarize(s).netProfit,17);
});
test('owner-only finance API, privacy across public endpoints, redacted audit and CSV export',async t=>{
 const db=makeStore({init:shop.initialState}),bot=new Proxy({},{get:()=>async()=>{}});
 const app=makeApp({db,token,adminId:'100',bot,secret:'test',url:'https://example.org'});
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));t.after(()=>server.close());
 const root='http://127.0.0.1:'+server.address().port;
 const call=async(id,path,data,code=200,method=data?'POST':'GET')=>{
   const r=await fetch(root+'/api/'+path,{method,headers:{'content-type':'application/json','x-telegram-init-data':id?signed(id):''},body:data?JSON.stringify(data):undefined});
   const res=await r.json();assert.equal(r.status,code,path+' '+JSON.stringify(res));return res;
 };
 await call(null,'admin/finance',null,401);await call(101,'admin/finance',null,403);await call(101,'admin/finance/export',null,403);
 await call(101,'admin/finance/expenses',{day:'2026-12-01',category:'marketing',amount:3},403);
 const p=await call(100,'admin/products',{category:'tech',name:'A',price:20,unitCost:5});
 assert.equal(p.unitCost,5);
 const views=[(await call(null,'shop')).products[0],(await call(101,'products/tech'))[0],await call(101,'product/'+p.id)];
 for(const row of views){assert.equal(row.unitCost,undefined);assert.equal(row.sampleUnitCost,undefined);}
 await call(100,'admin/settings',{payments:{card:'hidden payment detail'}});
 const o=(await call(101,'checkout',orderBody(p.id))).order;
 assert.equal(o.financeCost,undefined);
 await call(100,'admin/orders/'+o.id,{status:'completed',paid:true});
 assert.equal((await call(100,'admin')).orders[0].financeCost,10);
 await call(101,'admin/finance/orders/'+o.id,{actualCost:0},403);
 const changed=await call(100,'admin/finance/orders/'+o.id,{actualCost:12});assert.equal(changed.effectiveCost,12);
 const exp=await call(100,'admin/finance/expenses',{day:'2026-12-01',category:'other',amount:5,label:'private note'});
 const f=await call(100,'admin/finance');assert.equal(f.netProfit,23);assert.ok(f.audit.find(a=>a.action==='order.status'));
 assert.ok(f.audit.find(a=>a.action==='order.cost'));assert.ok(!JSON.stringify(f.audit).includes('hidden payment detail'));assert.ok(!JSON.stringify(f.audit).includes('private note'));
 const report=await call(100,'admin/finance/export');assert.equal(report.filename,'shop-finance.csv');assert.ok(report.csv.includes(o.id));
 assert.ok(!report.csv.includes('hidden payment detail'));
 const customer=await call(101,'shop');assert.equal(customer.orders[0].actualCost,undefined);assert.equal(customer.orders[0].financeCost,undefined);
 await call(100,'admin/finance/expenses/'+exp.id,{confirmed:true},200,'DELETE');
 await call(100,'admin/orders/'+o.id,{confirmed:true},200,'DELETE');
 assert.equal((await call(100,'admin/finance')).netProfit,28);
});

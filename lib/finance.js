'use strict';

// Internal accounting only. Amounts are BYN, arithmetic uses whole kopeks.
const {randomUUID}=require('node:crypto');
const check=(ok,message,status=400)=>{if(!ok)throw Object.assign(Error(message),{status})};
const cents=n=>Math.round(n*100), money=n=>n/100;
const categories={marketing:'Реклама',delivery:'Доставка / логистика (вне заказов)',prizes:'Отдельные расходы на призы',fees:'Комиссии / налоги',other:'Прочее'};
const finiteCost=n=>typeof n==='number'&&Number.isFinite(n)&&n>=0;
function optionalCost(value){
  if(value==null||value==='')return null;
  if(typeof value==='string'){
    const clean=value.trim().replace(',','.');
    check(/^\d+(?:\.\d{1,2})?$/.test(clean),'Проверьте себестоимость в BYN');
    value=Number(clean);
  }
  check(finiteCost(value)&&value<=1000000000&&money(cents(value))===value,'Проверьте себестоимость в BYN');
  return value;
}
function snapshotCost(s,items){
  let total=0;
  for(const item of items){
    const p=s.products.find(v=>v.id===item.id), cost=item.sample?p?.sampleUnitCost:p?.unitCost;
    if(!finiteCost(cost))return null;
    total+=cents(cost)*item.qty;
  }
  return money(total);
}
function effectiveCost(order){
  return finiteCost(order.actualCost)?order.actualCost:finiteCost(order.financeCost)?order.financeCost:null;
}
const publicProduct=({unitCost,sampleUnitCost,...rest})=>rest;
function publicOrder({financeCost,actualCost,rewardSettlement,rewardRefunded,receiptId,...rest}){
  return rest;
}
function audit(s,actor,action,entity=''){ // Never record request bodies, financial credentials, or personal notes.
  const entry={id:randomUUID(),at:new Date().toISOString(),actor:String(actor),action,entity:String(entity).slice(0,128)};
  const log=s.adminAudit??=[];
  log.unshift(entry);
  // Retain a bounded journal, not an unbounded copy of each object's history.
  if(log.length>1000)log.length=1000;
  return entry;
}
function accountingRow(o){
  const total=finiteCost(o.total)?o.total:0;
  const recognized=finiteCost(o.total)&&o.status==='completed'&&(o.paid===true||total===0);
  const subtotal=(o.items||[]).reduce((sum,i)=>sum+(finiteCost(i.price)&&Number.isSafeInteger(i.qty)&&i.qty>0?cents(i.price)*i.qty:0),0);
  const bonus=finiteCost(o.bonusSpent)?cents(o.bonusSpent):0;
  const gift=finiteCost(o.giftDiscount)?cents(o.giftDiscount):0;
  // A discount is a reduction of revenue, not an extra expense to subtract again.
  const promo=finiteCost(o.discountAmount)?cents(o.discountAmount):o.discount>0?Math.max(0,subtotal-cents(total)-bonus-gift):0;
  return {id:o.id,createdAt:o.createdAt||'',completedAt:o.completedAt||'',source:o.source==='china'?'china':'catalog',status:o.status,
    paid:o.paid===true,recognized,total,cost:effectiveCost(o),bonus:money(bonus),gift:money(gift),
    wheelDiscount:String(o.code||'').startsWith('WHEEL-')?money(promo):0,
    otherDiscount:!String(o.code||'').startsWith('WHEEL-')?money(promo):0,
    referral:Number.isSafeInteger(o.rewardSettlement?.referral)&&o.rewardSettlement.referral>0?money(o.rewardSettlement.referral):0,
    archived:!!o.archived};
}
function archiveOrder(s,o){
  // Persist only non-personal accounting values. Retain all deleted financial records
  // so removing a client-facing order cannot silently reduce historical turnover.
  if(!o.paid&&!(o.status==='completed'&&o.total===0))return;
  const rows=s.financeArchived??=[];
  if(rows.some(r=>r.id===o.id))return;
  rows.push({...accountingRow(o),archived:true});
}
function rows(s){
  const active=(s.orders||[]).map(accountingRow), ids=new Set(active.map(o=>o.id));
  return [...active,...(s.financeArchived||[]).filter(o=>!ids.has(o.id))];
}
function summarize(s){
  const all=rows(s), completed=all.filter(o=>o.recognized), known=completed.filter(o=>finiteCost(o.cost)),
    unknown=completed.filter(o=>!finiteCost(o.cost)), unpaid=all.filter(o=>!o.paid&&o.total>0&&o.status!=='cancelled'&&!o.archived),
    paidPending=all.filter(o=>o.paid&&o.status!=='completed'&&o.status!=='cancelled'),
    paidCancelled=all.filter(o=>o.paid&&o.status==='cancelled'), expenses=s.shopExpenses||[];
  const sum=(arr,key)=>money(arr.reduce((a,b)=>a+cents(b[key]||0),0));
  const revenue=sum(completed,'total'), knownRevenue=sum(known,'total'), cogs=sum(known,'cost'), operatingExpenses=sum(expenses,'amount');
  const knownGross=money(cents(knownRevenue)-cents(cogs)), grossProfit=unknown.length?null:knownGross;
  const netProfit=grossProfit===null?null:money(cents(grossProfit)-cents(operatingExpenses));
  const rewardBonus=sum(completed,'bonus'), rewardGift=sum(completed,'gift'), rewardDiscount=sum(completed,'wheelDiscount');
  // Referral accrual and outstanding balance are informational liabilities. A redeemed
  // bonus is already reflected in recognized cash revenue and must not be double counted.
  const walletBalance=money(Object.values(s.benefits?.accounts||{}).reduce((n,a)=>n+(Number.isSafeInteger(a.funds)&&a.funds>0?a.funds:0),0));
  return {revenue,completedCount:completed.length,knownCount:known.length,unknownCount:unknown.length,unknownRevenue:sum(unknown,'total'),knownRevenue,
    knownCogs:cogs,knownGross,grossProfit,netProfit,margin:grossProfit!==null&&revenue>0?Math.round(grossProfit/revenue*10000)/100:null,
    operatingExpenses,unpaidCount:unpaid.length,unpaidTotal:sum(unpaid,'total'),paidPendingCount:paidPending.length,paidPendingTotal:sum(paidPending,'total'),
    paidCancelledCount:paidCancelled.length,paidCancelledTotal:sum(paidCancelled,'total'),archivedCount:all.filter(o=>o.archived).length,
    rewards:{bonus:rewardBonus,gift:rewardGift,wheelDiscount:rewardDiscount,redeemedTotal:money(cents(rewardBonus)+cents(rewardGift)+cents(rewardDiscount)),
      referralAccrued:sum(completed,'referral'),walletBalance,otherDiscount:sum(completed,'otherDiscount')},
    unknownIds:unknown.filter(o=>!o.archived).map(o=>o.id),archivedUnknownIds:unknown.filter(o=>o.archived).map(o=>o.id),
    expenses:[...expenses].sort((a,b)=>b.day.localeCompare(a.day)||b.createdAt.localeCompare(a.createdAt)),audit:(s.adminAudit||[]).slice(0,100),expenseCategories:categories};
}
function expense(s,input,actor){
  check(input&&typeof input==='object'&&!Array.isArray(input),'Проверьте расход');
  const amount=optionalCost(input.amount);
  check(amount!==null&&amount>0,'Сумма расхода должна быть больше нуля');
  check(typeof input.day==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(input.day),'Укажите дату расхода');
  const day=new Date(input.day+'T00:00:00Z');
  check(Number.isFinite(+day)&&day.toISOString().slice(0,10)===input.day,'Укажите действительную дату расхода');
  check(Object.hasOwn(categories,input.category),'Выберите категорию расхода');
  const label=typeof input.label==='string'?input.label.trim():'';
  check(label.length<=120&&!/[\x00-\x1f\x7f]/.test(label),'Описание до 120 символов, без переносов');
  const list=s.shopExpenses??=[];
  const existing=input.id&&list.find(v=>v.id===input.id);
  check(!input.id||existing,'Расход не найден',404);
  const entry={id:existing?.id||randomUUID(),day:input.day,amount,category:input.category,label,createdAt:existing?.createdAt||new Date().toISOString()};
  if(existing)Object.assign(existing,entry);else list.push(entry);
  audit(s,actor,existing?'expense.update':'expense.create',entry.id);
  return entry;
}
function deleteExpense(s,id,actor,confirmed){
  check(confirmed===true,'Подтвердите удаление');
  const index=(s.shopExpenses||[]).findIndex(v=>v.id===id);
  check(index>=0,'Расход не найден',404);
  s.shopExpenses.splice(index,1);audit(s,actor,'expense.delete',id);return {ok:true};
}
function updateCost(s,id,value,actor){
  check(value!==undefined,'Укажите себестоимость заказа');
  const o=(s.orders||[]).find(o=>o.id===id);
  if(o){o.actualCost=optionalCost(value);audit(s,actor,'order.cost',id);return {actualCost:o.actualCost,effectiveCost:effectiveCost(o)};}
  const a=(s.financeArchived||[]).find(o=>o.id===id);
  check(a,'Заказ не найден',404);
  a.cost=optionalCost(value);audit(s,actor,'archive.cost',id);return {actualCost:a.cost,effectiveCost:a.cost};
}
function csvCell(value){
  if(value===null||value===undefined)return '';
  if(typeof value==='number')return String(value).replace('.',',');
  const text=String(value);
  // Quoting alone does not stop Excel formula execution. Neutralize dangerous
  // first non-space characters and control characters from user-entered labels.
  const safe=/^[\s\uFEFF]*[=+@-]|^[\t\r\n]/u.test(text)?"'"+text:text;
  return '"'+safe.replaceAll('"','""')+'"';
}
function csv(s){
  const summary=summarize(s);
  const out=[['Финансы магазина (BYN), все даты'],['Выручка оплаченных завершённых',summary.revenue],['Известная себестоимость',summary.knownCogs],
    ['Заказы без себестоимости',summary.unknownCount],['Выручка заказов без себестоимости',summary.unknownRevenue],['Валовая прибыль',summary.grossProfit],
    ['Дополнительные расходы',summary.operatingExpenses],['Расчётная чистая прибыль',summary.netProfit],['Использованные призы и бонусы (уже учтены в выручке)',summary.rewards.redeemedTotal],
    [],['Номер заказа','Создан','Завершён (если известен)','Источник','Статус','Оплачен','В выручке','Сумма заказа','Себестоимость','Бонусы','Подарок','Скидка колеса','Другая скидка','Бонус за рекомендацию','Архив']];
  for(const o of rows(s))out.push([o.id,o.createdAt,o.completedAt,o.source,o.status,o.paid?'Да':'Нет',o.recognized?'Да':'Нет',o.total,o.cost,o.bonus,o.gift,o.wheelDiscount,o.otherDiscount,o.referral,o.archived?'Да':'Нет']);
  out.push([],['Дата расхода','Категория','Описание','Сумма']);
  for(const v of summary.expenses)out.push([v.day,categories[v.category]||'Прочее',v.label,v.amount]);
  return '\uFEFF'+out.map(row=>row.map(csvCell).join(';')).join('\r\n')+'\r\n';
}
function mount(app,{db}){
  // Parent applies the owner-only /api/admin middleware.
  app.get('/api/admin/finance',async(req,res)=>res.json(summarize(await db.read())));
  app.get('/api/admin/finance/export',async(req,res)=>res.json({filename:'shop-finance.csv',csv:csv(await db.read())}));
  app.post('/api/admin/finance/expenses',async(req,res)=>res.json(await db.transact(s=>expense(s,req.body,req.user.id))));
  app.delete('/api/admin/finance/expenses/:id',async(req,res)=>res.json(await db.transact(s=>deleteExpense(s,req.params.id,req.user.id,req.body?.confirmed))));
  app.post('/api/admin/finance/orders/:id',async(req,res)=>res.json(await db.transact(s=>updateCost(s,req.params.id,req.body?.actualCost,req.user.id))));
}
module.exports={optionalCost,snapshotCost,effectiveCost,publicProduct,publicOrder,audit,archiveOrder,accountingRow,summarize,expense,deleteExpense,updateCost,csv,csvCell,mount};

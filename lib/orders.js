'use strict';
const shop=require('./shop'), rewards=require('./rewards');
const check=(ok,message,status=400)=>{if(!ok)throw Object.assign(Error(message),{status})};
const chinaStages=['pending','purchased','warehouse','transit','arrived'];
const paymentStatus=o=>o.total===0||o.paid?'paid':o.paymentClaimAt?'review':'unpaid';
function expirable(o,now){
  return o.reserveUntil&&Date.parse(o.reserveUntil)<=now&&['new','confirmed'].includes(o.status)&&!o.paid&&!o.paymentClaimAt&&!o.cancelRequested;
}
function expire(s,now=Date.now()){
  const expired=[];
  for(const o of s.orders){
    if(!expirable(o,now))continue;
    shop.updateOrder(s,o.id,'cancelled');
    o.cancelReason='Срок резерва истёк. Оплата не заявлена.';
    o.expiredAt=new Date(now).toISOString();
    rewards.settle(s,o,now);
    if(o.code&&!o.code.startsWith('WHEEL-R')){
      if(o.code.startsWith('WHEEL-')){
        const award=shop.currentSpin(s,o.userId,now);
        if(award?.code===o.code)award.used=false;
      }else{
        const promo=s.promos.find(p=>p.code===o.code);
        if(promo?.used>0)promo.used--;
      }
    }
    expired.push(o);
  }
  return expired;
}
function claim(s,id,user,receipt,now=Date.now()){
  const o=s.orders.find(o=>o.id===id&&o.userId===String(user.id));
  check(o,'Заказ не найден',404);
  check(!['cancelled','completed'].includes(o.status)&&!o.cancelRequested&&o.total>0&&o.payment!=='cash'&&!o.paid,'Оплата недоступна',409);
  check(!expirable(o,now),'Срок резерва истёк',409);
  const duplicate=!!o.paymentClaimAt&&!receipt;
  o.paymentClaimAt??=new Date(now).toISOString();
  if(receipt)o.receiptId=receipt;
  return {order:o,duplicate};
}
function update(s,id,body){
  const o=shop.updateOrder(s,id,body.status);
  if(typeof body.paid==='boolean'){
    o.paid=body.paid;
    if(o.paid)o.paymentConfirmedAt??=new Date().toISOString();
    else delete o.paymentConfirmedAt;
  }
  if(body.rejectPayment===true){
    check(!o.paid&&o.paymentClaimAt,'Нет заявленной оплаты',409);
    delete o.paymentClaimAt; delete o.receiptId;
    if(o.reserveUntil)o.reserveUntil=new Date(Date.now()+(s.reservationMinutes??60)*60000).toISOString();
  }
  if(body.tracking!==undefined){
    check(typeof body.tracking==='string'&&/^[A-Za-z0-9 -]{0,80}$/.test(body.tracking.trim()),'Проверьте трек-номер');
    check(!body.tracking.trim()||o.delivery==='delivery','Трек-номер доступен для Европочты');
    o.tracking=body.tracking.trim();
  }
  if(body.chinaStage!==undefined){
    check(o.source==='china'&&chinaStages.includes(body.chinaStage),'Проверьте этап доставки из Китая');
    o.chinaStage=body.chinaStage;
  }
  if(body.resolve===true||o.status==='completed')o.cancelRequested=false;
  if(o.status==='completed')o.completedAt??=new Date().toISOString();
  else delete o.completedAt;
  rewards.settle(s,o);shop.syncChinaOrder(s,o);
  return o;
}
module.exports={paymentStatus,expire,claim,update,chinaStages};

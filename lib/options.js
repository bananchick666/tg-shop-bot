'use strict';
const {randomUUID}=require('node:crypto');
const check=(ok,message,status=400)=>{if(!ok)throw Object.assign(Error(message),{status})};
const visible=p=>p.active&&(p.stock!==0||p.preorder);
function cleanOptions(data){
 const output={};
 for(const key of ['card','crypto']){
  const rows=data?.[key]||[];
  check(Array.isArray(rows),'Укажите доступные способы оплаты');
  const used=new Set();
  output[key]=rows.map(o=>{
   const label=typeof o?.label==='string'?o.label.trim():'', details=typeof o?.details==='string'?o.details.trim():'';
   check(label.length>0&&label.length<=75&&details.length>0&&details.length<=1200,'Укажите название и реквизиты каждого варианта');
   const id=typeof o.id==='string'&&/^[a-zA-Z0-9_-]{1,60}$/.test(o.id)?o.id:randomUUID();
   check(!used.has(id),'Вариант оплаты уже добавлен');
   used.add(id);
   return {id,label,details};
  });
 }
 return output;
}
function publicOptions(s){
 return Object.fromEntries(['card','crypto'].map(key=>[key,(s.paymentOptions?.[key]||[]).map(({id,label})=>({id,label}))]));
}
function paymentFor(s,payment,option){
 check(['card','cash','crypto'].includes(payment),'Выберите способ оплаты');
 const options=s.paymentOptions?.[payment]||[];
 const chosen=options.find(o=>o.id===option);
 check(!options.length||chosen,'Выберите банк или сеть из списка');
 return {payment,paymentOption:chosen?.id||'',paymentLabel:chosen?.label||'',paymentDetails:chosen?.details||s.payments[payment]||''};
}
function customerCancel(s,user,id,body){
 const order=s.orders.find(o=>o.id===id&&o.userId===String(user.id));
 check(order,'Заказ не найден',404);
 check(body?.confirmed===true,'Подтвердите отмену');
 check(!['completed','cancelled'].includes(order.status)&&!order.cancelRequested,'Обратитесь в поддержку по этому заказу',409);
 check(!body.reason||typeof body.reason==='string'&&body.reason.length<=500,'Причина до 500 символов');
 order.cancelReason=(body.reason||'').trim();
 if(order.paid||order.paymentClaimAt||order.status==='sent')order.cancelRequested=true;
 else{
  require('./shop').updateOrder(s,id,'cancelled');
  require('./rewards').settle(s,order);
 }
 require('./shop').syncChinaOrder(s,order);
 return order;
}
function erase(s,collection,id,confirmed){
 check(confirmed===true,'Подтвердите удаление');
 const i=s[collection].findIndex(x=>x.id===id);
 check(i>=0,'Запись не найдена',404);
 const record=s[collection][i];
 if(collection==='china'&&record.orderId)check(!s.orders.some(o=>o.id===record.orderId),'Сначала обработайте связанный заказ',409);
 if(collection==='orders'){
   check(!record.paymentClaimAt||record.paid||record.status==='cancelled'||record.status==='completed','Сначала проверьте заявленную оплату',409);
   require('./finance').archiveOrder(s,record);
   if(!record.paid&&['new','confirmed'].includes(record.status)){
    require('./shop').updateOrder(s,id,'cancelled');
    require('./rewards').settle(s,record);
   }
   if(record.chinaId){
    const quote=s.china.find(r=>r.id===record.chinaId && r.orderId===record.id);
    if(quote)Object.assign(quote,{orderDeleted:true,orderStatus:record.status,paid:!!record.paid});
   }
   (s.deletedRequests??=[]).push(record.userId+':'+record.requestId);
 }
 s[collection].splice(i,1);
 return {ok:true};
}
module.exports={visible,cleanOptions,publicOptions,paymentFor,customerCancel,erase};

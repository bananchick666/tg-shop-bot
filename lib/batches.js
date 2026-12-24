'use strict';
const {randomUUID}=require('node:crypto');
const china=require('./china');

function check(ok,message,status=400){
  if(!ok)throw Object.assign(new Error(message),{status});
}
const verify=(user,requestId)=>{
  check(/^[1-9]\d{0,15}$/.test(String(user?.id))&&typeof requestId==='string'&&/^[a-zA-Z0-9_-]{8,80}$/.test(requestId),'Проверьте номер заявки');
  return user.id+':'+requestId;
};
const conflict='Список изменился. Обновите заявку и повторите отправку.';
const sameRows=(existing,offset,items)=>items.every(({url,photo},i)=>existing[offset+i]?.photo===photo&&existing[offset+i].url===new URL(url).href);
const submitted=(s,user,key)=>s.china.find(r=>r.userId===String(user.id)&&r.requestKey===key);
function makeBatches({db,register,notify,paymentFor}){
  async function appendChina(user,requestId,offset,items){
    const key=verify(user,requestId);
    check(Number.isSafeInteger(offset)&&offset>=0&&Array.isArray(items)&&items.length>0&&items.every(i=>i&&typeof i.photo==='string'&&URL.canParse(i.url)),'Проверьте ссылку и фото каждой позиции');
    const before=await db.read();
    const previous=submitted(before,user,key)||before.chinaBatches?.[key];
    if(previous?.items.length>offset&&sameRows(previous.items,offset,items))return {count:previous.items.length};
    check((previous?.items.length||0)===offset&&!submitted(before,user,key),conflict,409);
    const rate=previous?.rate??before.rates.CNY;
    const result=await china.estimate(items,async photo=>{
      const file=await db.get(photo.slice('/media/'.length));
      check(file?.owner===String(user.id),'Загрузите своё фото');
      return file.bytes;
    },rate);
    return db.transact(s=>{
      check(!submitted(s,user,key),conflict,409);
      const drafts=s.chinaBatches??={};
      const time=Date.now();
      for(const [id,entry] of Object.entries(drafts))if(time-entry.changed>7*86400000)delete drafts[id];
      const draft=drafts[key]??={items:[],rate};
      if(draft.items.length>offset&&sameRows(draft.items,offset,items))return {count:draft.items.length};
      check(draft.items.length===offset,conflict,409);
      draft.items.push(...result.items);
      draft.changed=time;
      return {count:draft.items.length};
    });
  }
  async function finishChina(user,requestId,count,paymentInfo={}){
    const key=verify(user,requestId);
    const result=await db.transact(s=>{
      const existing=submitted(s,user,key);
      if(existing)return {request:existing,duplicate:true};
      const draft=s.chinaBatches?.[key];
      check(draft&&draft.items.length===count&&count>0,conflict,409);
      const c=register(s,user);
      const estimate=china.totals(draft.items,draft.rate);
      const payment=paymentInfo?.payment && paymentFor ? paymentFor(s,paymentInfo.payment,paymentInfo.paymentOption):{};
      const request={...estimate,...payment,id:'CN-'+randomUUID().slice(0,8).toUpperCase(),requestKey:key,
        userId:c.id,username:c.username,customerNo:c.no,createdAt:new Date().toISOString(),
        status:estimate.total==null?'pending':'estimated'};
      s.china.unshift(request);delete s.chinaBatches[key];
      return {request,duplicate:false};
    });
    if(!result.duplicate)await notify(result.request);
    return result.request;
  }
  async function correctChina(user,requestId,corrections){
    verify(user,requestId);
    const result=await db.transact(s=>{
      const request=s.china.find(r=>r.id===requestId && String(r.userId)===String(user.id));
      check(request,'Заявка не найдена',404);
      check(['pending','estimated'].includes(request.status) && !request.paid && !request.deletedAt,
        'Заявку уже обработали. Изменения согласуйте с менеджером.',409);
      const next=china.updateCustomerEstimate(request,corrections);
      if(next.items.every((item,i)=>item===request.items[i]))return {request,duplicate:true};
      Object.assign(request,next,{customerEditedAt:new Date().toISOString()});
      return {request,duplicate:false};
    });
    if(!result.duplicate)await notify(result.request);
    return result.request;
  }
  async function cancelChina(user,requestId){
    const key=verify(user,requestId);
    await db.transact(s=>{if(s.chinaBatches)delete s.chinaBatches[key]});
    return {ok:true};
  }
  async function submitChina(user,items,paymentInfo){
    const id=randomUUID();
    await appendChina(user,id,0,items);
    return finishChina(user,id,items.length,paymentInfo);
  }
  return {appendChina,finishChina,cancelChina,submitChina,correctChina};
}
module.exports={makeBatches};

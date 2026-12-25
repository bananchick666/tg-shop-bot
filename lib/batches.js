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
const MAX_ITEMS=100, MAX_PART=10, MAX_DRAFTS=5, MAX_OPEN_QUOTES=10;
const liveDrafts=(s,id,key,time)=>Object.entries(s.chinaBatches||{}).filter(([k,v])=>k!==key&&k.startsWith(id+':')&&time-v.changed<7*86400000).length;
const conflict='Список изменился. Обновите заявку и повторите отправку.';
const sameRows=(existing,offset,items)=>items.every((item,i)=>{
  const prior=existing[offset+i];
  return prior&&(prior.photo||'')===(item.photo||'')&&(prior.url||'')===(item.url||'')&&
    (prior.qty??1)===(item.qty??1)&&['size','color','comment'].every(k=>(prior[k]??'')===(item[k]??''));
});
const submitted=(s,user,key)=>s.china.find(r=>r.userId===String(user.id)&&r.requestKey===key);
function makeBatches({db,register,notify,paymentFor,enqueueNotification}){
  let active=0;
  const byUser=new Map();
  async function boundedEstimate(user,job){
    const id=String(user.id),count=byUser.get(id)||0;
    check(active<8&&count<2,'Расчёт уже выполняется. Повторите через минуту.',429);
    active++;byUser.set(id,count+1);
    try{return await job()}finally{
      active--;
      const left=(byUser.get(id)||1)-1;
      if(left)byUser.set(id,left);else byUser.delete(id);
    }
  }
  async function appendChina(user,requestId,offset,items){
    const key=verify(user,requestId);
    check(Number.isSafeInteger(offset)&&offset>=0&&Array.isArray(items)&&items.length>0&&items.length<=MAX_PART&&offset+items.length<=MAX_ITEMS,'Проверьте фото или ссылку каждой позиции');
    const before=await db.read();
    const previous=submitted(before,user,key)||before.chinaBatches?.[key];
    check(previous||liveDrafts(before,String(user.id),key,Date.now())<MAX_DRAFTS,'Завершите или отмените старые черновики.',429);
    const rate=previous?.rate??before.rates.CNY;
    items=china.priceInputs(items,rate).rows;
    if(previous?.items.length>offset&&sameRows(previous.items,offset,items))return {count:previous.items.length};
    check((previous?.items.length||0)===offset&&!submitted(before,user,key),conflict,409);
    const terms=china.priceTerms(previous||before.chinaPricing);
    const result=await boundedEstimate(user,()=>china.priceEstimate(items,async photo=>{
      const file=await db.get(photo.slice('/media/'.length));
      check(file?.owner===String(user.id),'Загрузите своё фото');
      return file.bytes;
    },rate,{pricing:terms}));
    return db.transact(s=>{
      check(!submitted(s,user,key),conflict,409);
      china.migratePriceOnly(s);
      const drafts=s.chinaBatches??={};
      const time=Date.now();
      for(const [id,entry] of Object.entries(drafts))if(time-entry.changed>7*86400000)delete drafts[id];
      check(drafts[key]||liveDrafts(s,String(user.id),key,time)<MAX_DRAFTS,'Завершите или отмените старые черновики.',429);
      const draft=drafts[key]??={items:[],rate,priceOnly:true,pricingMode:'price-only',...terms};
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
      china.migratePriceOnly(s);
      const draft=s.chinaBatches?.[key];
      check(draft&&draft.items.length===count&&count>0,conflict,409);
      check(s.china.filter(r=>r.userId===String(user.id)&&!r.orderId&&!r.paid&&['pending','estimated','confirmed'].includes(r.status)&&!china.isExpired(r)).length<MAX_OPEN_QUOTES,'Завершите действующие заявки перед созданием новой.',429);
      const c=register(s,user);
      const estimate=china.priceTotals(draft.items,draft.rate,draft);
      const payment=paymentInfo?.payment && paymentFor ? paymentFor(s,paymentInfo.payment,paymentInfo.paymentOption):{};
      const request={...estimate,...payment,id:'CN-'+randomUUID().slice(0,8).toUpperCase(),requestKey:key,
        userId:c.id,username:c.username,customerNo:c.no,createdAt:new Date().toISOString(),
        status:estimate.total==null?'pending':'estimated'};
      s.china.unshift(request);delete s.chinaBatches[key];
      return {request,duplicate:false,notificationId:enqueueNotification?.(s,request)};
    });
    if(!result.duplicate)await notify(result.request,result.notificationId);
    return result.request;
  }
  async function correctChina(user,requestId,corrections){
    verify(user,requestId);
    const result=await db.transact(s=>{
      const request=s.china.find(r=>r.id===requestId && String(r.userId)===String(user.id));
      check(request,'Заявка не найдена',404);
      check(['pending','estimated'].includes(request.status) && !request.orderId && !request.paid && !request.deletedAt,
        'Заявку уже обработали. Изменения согласуйте с менеджером.',409);
      const migrated=china.migrateOpen(request);
      const next=china.priceCorrect(request,corrections);
      if(!migrated&&next.items.every((item,i)=>item===request.items[i]))return {request,duplicate:true};
      Object.assign(request,next,{customerEditedAt:new Date().toISOString()});
      return {request,duplicate:false,notificationId:enqueueNotification?.(s,request)};
    });
    if(!result.duplicate)await notify(result.request,result.notificationId);
    return result.request;
  }
  async function retryChina(user,requestId){
    verify(user,requestId);
    const eligible=r=>r&&!r.orderId&&!r.paid&&!r.deletedAt&&['pending','estimated'].includes(r.status);
    const before=await db.transact(s=>{
      const r=s.china.find(r=>r.id===requestId&&r.userId===String(user.id));
      check(r,'Заявка не найдена',404);
      check(eligible(r),'Заявку уже обработали. Изменения согласуйте с менеджером.',409);
      china.migrateOpen(r);return r;
    });
    const unresolved=before.items.map((row,i)=>({row,i})).filter(({row})=>row.cny==null);
    const cursor=Number.isSafeInteger(before.retryCursor)?before.retryCursor:0;
    const indexes=[...unresolved.filter(({i})=>i>=cursor),...unresolved.filter(({i})=>i<cursor)].slice(0,3);
    if(!indexes.length)return {request:before,improved:0};
    const newer=await boundedEstimate(user,()=>china.priceEstimate(indexes.map(({row})=>row),async photo=>{
      const file=await db.get(photo.slice('/media/'.length));
      check(file?.owner===String(user.id),'Фото не найдено. Загрузите изображение заново.');
      return file.bytes;
    },before.rate));
    const result=await db.transact(s=>{
      const r=s.china.find(v=>v.id===requestId&&v.userId===String(user.id));
      check(eligible(r),'Заявку уже обработали. Изменения согласуйте с менеджером.',409);
      let improved=0;
      const rows=r.items.slice();
      for(const [{row,i},next] of indexes.map((value,j)=>[value,newer.items[j]])){
        const old=rows[i];
        if(!old||old.photo!==row.photo||old.url!==row.url)continue;
        const update={...old};
        if(old.cny==null&&next.cny!=null){
          update.cny=next.cny;update.priceSource=next.priceSource;
        }
        if(JSON.stringify(update)!==JSON.stringify(old)){rows[i]=update;improved++}
      }
      r.retryCursor=(indexes.at(-1).i+1)%r.items.length;
      if(improved){
        const estimate=china.priceTotals(rows,r.rate,r);
        Object.assign(r,estimate,{status:estimate.total==null?'pending':'estimated'});
      }
      return {request:r,improved,notificationId:improved?enqueueNotification?.(s,r):undefined};
    });
    if(result.improved)await notify(result.request,result.notificationId);
    delete result.notificationId;
    return result;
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
  return {appendChina,finishChina,cancelChina,submitChina,correctChina,retryChina};
}
module.exports={makeBatches};

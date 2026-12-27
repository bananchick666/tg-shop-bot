'use strict';
const {randomUUID}=require('node:crypto');
const MAX_ATTEMPTS=5, LEASE_MS=5*60e3, DAY=86400e3;
const methods=new Set(['notifyOrder','notifyStatus','notifyCancellation','notifyChina','notifyQuote','notifyPaymentClaim','reply']);
const jobs=s=>s.outbox??=[];
const get=(s,id)=>jobs(s).find(j=>j.id===id);
const consent=c=>({favorites:c?.notifications?.favorites===true,cart:c?.notifications?.cart===true});
function enqueue(s,method,data,{marketing='',now=Date.now()}={}){
 if(!methods.has(method))throw Error('Unsupported notification');
 const job={id:randomUUID(),method,data:structuredClone(data),marketing,createdAt:now,due:now,tries:0,status:'pending'};
 jobs(s).push(job);return job.id;
}
function list(s){
 const rows=s.outbox||[];
 return rows.filter(j=>j.status!=='sent'&&j.status!=='cancelled').slice().reverse().slice(0,200).map(({id,method,status,tries,due,createdAt,data,marketing})=>({id,method,status,tries,due,createdAt,
 reference:marketing?'Добровольное уведомление':data?.id||'',marketing:!!marketing}));
}
function retry(s,id,now=Date.now()){
 const j=get(s,id);if(!j||j.status!=='failed')throw Object.assign(Error('Повтор доступен для окончательно неотправленных уведомлений'),{status:409});
 if(j.marketing)throw Object.assign(Error('Рассылки не повторяются вручную'),{status:409});
 Object.assign(j,{status:'pending',tries:0,due:now});delete j.lease;delete j.leaseUntil;return j.id;
}
function available(p){return !!(p?.active&&p.stock!==0);}
function favoriteText(changes){
 return 'Новости вашего избранного:\n'+changes.slice(0,5).map(c=>c.text).join('\n')+(changes.length>5?'\nИ ещё '+(changes.length-5)+' товаров':'')+'\nОткройте магазин → Избранное. Уведомления отключаются в профиле.';
}
function track(c,s,now=Date.now(),reset=false){
 const prefs=consent(c);
 const watch=c.notificationWatch??={favorites:{},cartAt:now,cartSent:false};
 if(prefs.favorites){
  const wanted=new Set(c.favorites||[]);
  for(const id of Object.keys(watch.favorites||{}))if(!wanted.has(id))delete watch.favorites[id];
  watch.favorites??={};
  for(const id of wanted){
   const p=s.products.find(v=>v.id===id);
   if(p&&(reset||!Object.hasOwn(watch.favorites,id)))watch.favorites[id]={available:available(p),price:p.price};
  }
 }
 if(!prefs.favorites)watch.favorites={};
 if(!prefs.cart){delete watch.cartAt;delete watch.cartSent;delete watch.cartKey;}
 else{
  const key=JSON.stringify(c.cart||[]);
  if(reset||key!==watch.cartKey){watch.cartKey=key;watch.cartAt=now;watch.cartSent=false;}
 }
}
function setConsent(s,c,prefs,now=Date.now()){
 if(typeof prefs?.favorites!=='boolean'||typeof prefs?.cart!=='boolean')throw Object.assign(Error('Выберите настройки уведомлений'),{status:400});
 const previous=consent(c);c.notifications={favorites:prefs.favorites,cart:prefs.cart};
 // Baseline only when enabling; never resend solely because settings are saved.
 if(!previous.favorites&&prefs.favorites){(c.notificationWatch??={}).favorites={};}
 if(!previous.cart&&prefs.cart){delete (c.notificationWatch??={}).cartKey;}
 track(c,s,now);
 for(const j of s.outbox||[])if(j.marketing&&j.data?.userId===c.id&&!prefs[j.marketing]&&j.status==='pending'){j.status='cancelled';delete j.data;}
 return consent(c);
}
function scanMarketing(s,now=Date.now(),exclude=''){
 for(const c of s.clients||[]){
  if((Array.isArray(exclude)?exclude:[exclude]).includes(c.id))continue;
  const prefs=consent(c);
  if(!prefs.favorites&&!prefs.cart)continue;
  track(c,s,now);
  const w=c.notificationWatch;
  if(now-(w.lastSent||0)<DAY)continue;
  if((s.outbox||[]).some(j=>j.marketing&&j.data?.userId===c.id&&j.status==='pending'))continue;
  let changes=[];
  if(prefs.favorites){
   for(const [id,old] of Object.entries(w.favorites)){
    const p=s.products.find(p=>p.id===id);
    if(!p)continue;
    const inStock=available(p);
    if(inStock&&!old.available)changes.push({id,price:p.price,restock:true,text:p.name+' — снова в наличии'});
    else if(inStock&&p.price<old.price)changes.push({id,price:p.price,restock:false,text:p.name+' — новая цена '+p.price+' BYN'});
    // Keep earlier change until sent; baseline upward price and unavailability immediately.
    if(!inStock||p.price>old.price||(inStock===old.available&&p.price===old.price))w.favorites[id]={available:inStock,price:p.price};
   }
  }
  if(changes.length){
   enqueue(s,'reply',{userId:c.id,changes,text:favoriteText(changes)},{marketing:'favorites',now});
   for(const id of Object.keys(w.favorites)){
    const p=s.products.find(v=>v.id===id);if(p)w.favorites[id]={available:available(p),price:p.price};
   }
   w.lastSent=now;
  }else if(prefs.cart&&!w.cartSent&&c.cart?.length&&now-w.cartAt>=DAY&&now-w.cartAt<=7*DAY&&c.cart.some(v=>available(s.products.find(p=>p.id===v.id)))){
   enqueue(s,'reply',{userId:c.id,cartKey:w.cartKey,text:'В вашей корзине остались товары. Если покупка ещё актуальна, откройте магазин → Корзина. Напоминания можно отключить в профиле.'},{marketing:'cart',now});
   w.cartSent=true;w.lastSent=now;
  }
 }
}
function makeOutbox({db,send,clock=Date.now,schedule=false,adminId=''}){
 let running=false;
 async function attempt(id){
  const now=clock(),lease=randomUUID();
  const claimed=await db.transact(s=>{
   const j=get(s,id);
   if(!j)return {done:false};if(j.status==='sent')return {done:true};
   if(j.status!=='pending'||j.due>now||j.leaseUntil>now)return {done:false};
   if(j.marketing){
    const c=s.clients.find(c=>c.id===j.data.userId);
    if(!consent(c)[j.marketing]||(j.marketing==='cart'&&(!c?.cart?.length||j.data.cartKey!==undefined&&j.data.cartKey!==JSON.stringify(c.cart)))){
     j.status='cancelled';delete j.data;return {done:false};
    }
    if(j.marketing==='favorites'&&Array.isArray(j.data.changes)){
      const current=j.data.changes.flatMap(change=>{
        if(!c.favorites?.includes(change.id))return [];
        const p=s.products.find(v=>v.id===change.id);
        if(!available(p)||(!change.restock&&p.price>change.price))return [];
        return [{...change,text:p.name+(change.restock?' — снова в наличии':' — новая цена '+p.price+' BYN')}];
      });
      if(!current.length){j.status='cancelled';delete j.data;return {done:false};}
      j.data.text=favoriteText(current);
    }
   }
   if(j.tries>=MAX_ATTEMPTS){j.status='failed';delete j.lease;delete j.leaseUntil;return {done:false};}
   Object.assign(j,{lease,leaseUntil:now+LEASE_MS,tries:j.tries+1});return {job:structuredClone(j)};
  });
  if(!claimed.job)return claimed.done;
  let sent=false;
  try{await send(claimed.job.method,claimed.job.data);sent=true;}catch{console.warn('Telegram notification queued for retry',claimed.job.method);}
  await db.transact(s=>{
   const j=get(s,id);if(j?.lease!==lease)return;
   delete j.lease;delete j.leaseUntil;
   if(sent){j.status='sent';j.sentAt=clock();delete j.data;}
   else if(j.tries>=MAX_ATTEMPTS||j.marketing){j.status='failed';if(j.marketing)delete j.data;}
   else j.due=clock()+Math.min(60e3*2**(j.tries-1),60*60e3);
  });
  return sent;
 }
 async function tick(){
  if(running)return;running=true;
  try{
   const now=clock();
   const ids=await db.transact(s=>{
    if(schedule)scanMarketing(s,now,adminId);
    // Keep recent delivery receipts but remove payload-free old history.
    if(s.outbox)s.outbox=s.outbox.filter(j=>!(j.status==='sent'&&now-j.sentAt>7*DAY)&&!(j.marketing&&j.status!=='pending'&&now-j.createdAt>7*DAY));
    return (s.outbox||[]).filter(j=>j.status==='pending'&&j.due<=now&&!(j.leaseUntil>now)).slice(0,20).map(j=>j.id);
   });
   for(const id of ids)await attempt(id);
  }finally{running=false;}
 }
 if(schedule){const run=()=>tick().catch(()=>console.warn('Notification worker deferred'));
  setTimeout(run,5000).unref();setInterval(run,60000).unref();}
 return {attempt,tick,enqueue:(method,data)=>db.transact(s=>enqueue(s,method,data))};
}
module.exports={enqueue,list,retry,track,setConsent,consent,scanMarketing,makeOutbox};

'use strict';

const express=require('express');
const {randomInt,randomUUID,randomBytes,createHash}=require('node:crypto');
const {rateLimit}=require('express-rate-limit');
const DAY=86400000,WEEK=7*DAY;
const couponDefaults={couponDays:30,maxDiscount:10};
const legacyDefaults={
  referralPercent:5,threshold:50,
  weekly:{enabled:true,prizes:[{kind:'discount',amount:5,weight:50},{kind:'discount',amount:10,weight:50}]},
  super:{enabled:true,prizes:[{kind:'discount',amount:20,weight:10},{kind:'bonus',amount:10,weight:10},{kind:'gift',amount:10,weight:10},{kind:'discount',amount:5,weight:70}]}
};
const defaults={
  ...couponDefaults,
  referralPercent:5,threshold:50,
  weekly:{enabled:true,prizes:[{kind:'none',amount:0,weight:75},{kind:'discount',amount:5,weight:20},{kind:'discount',amount:10,weight:5}]},
  super:{enabled:true,prizes:[{kind:'none',amount:0,weight:70},{kind:'discount',amount:5,weight:22},{kind:'discount',amount:20,weight:3},{kind:'bonus',amount:10,weight:3},{kind:'gift',amount:10,weight:2}]}
};
function config(s){
  const stored=s.benefits?.rules;
  if(!stored)return structuredClone(defaults);
  const rules={...couponDefaults,...structuredClone(stored)};
  // Only unchanged legacy prize lists migrate; preserve a configured wheel,
  // enabled flags, referral percent and threshold. Explicit edits write the
  // revision marker so choosing the old prize list again remains deliberate.
  if(!s.benefits.rulesRevision)for(const kind of ['weekly','super']){
    const prizes=rules[kind]?.prizes,old=legacyDefaults[kind].prizes;
    if(prizes?.length===old.length&&prizes.every((p,i)=>p.kind===old[i].kind&&p.amount===old[i].amount&&p.weight===old[i].weight))
      rules[kind].prizes=structuredClone(defaults[kind].prizes);
  }
  return rules;
}
const cents=n=>Math.round(Number(n)*100);
const money=n=>(n/100);
const person=(s,id)=>s.benefits?.accounts[id];
function check(ok,msg,status=400){if(!ok)throw Object.assign(Error(msg),{status})}
function value(n,min,max,integer=false){
  check(Number.isFinite(n)&&n>=min&&n<=max&&(integer?Number.isInteger(n):money(cents(n))===n),'Проверьте сумму или процент');
  return n;
}
function state(s){
  return s.benefits??={accounts:{},refs:{},draws:[],notices:[]};
}
function account(s,id){
  check(/^[1-9]\d{0,15}$/.test(String(id)),'Нужен профиль Telegram',401);
  return state(s).accounts[id]??={funds:0,credits:0,coupons:[],spins:[],history:[]};
}
function log(a,reason,funds=0,credits=0,at=Date.now()){
  a.funds+=funds;a.credits+=credits;
  a.version=(a.version||0)+1;
  a.history.unshift({reason,amount:money(funds),credits,at});
  a.history.length=Math.min(100,a.history.length);
}
function ownerAccount(s,no){
  const c=s.clients.find(item=>item.no===no);
  check(c,'Клиент с таким номером не найден',404);
  const a=person(s,c.id);
  return {no:c.no,name:[c.firstName,c.lastName].filter(Boolean).join(' '),username:c.username,
    balance:money(a?.funds||0),credits:a?.credits||0,version:a?.version||0,audit:(a?.audit||[]).slice(0,100)};
}
function adjust(s,no,data,actor,at){
  const before=ownerAccount(s,no);
  check(data?.version===before.version,'Счёт уже изменился. Найдите клиента ещё раз и проверьте остаток.',409);
  const balance=value(data.balance,0,10000000),credits=value(data.credits,0,100000000,true);
  const note=typeof data.note==='string'?data.note.trim():'';
  check(note&&note.length<=240,'Укажите причину изменения до 240 символов');
  check(balance!==before.balance||credits!==before.credits,'Укажите новый баланс или количество попыток');
  const a=account(s,s.clients.find(c=>c.no===no).id);
  log(a,'Изменение владельцем',cents(balance)-a.funds,credits-a.credits,at);
  (a.audit??=[]).unshift({actor,at,note,balance,credits,oldBalance:before.balance,oldCredits:before.credits});
  return ownerAccount(s,no);
}
function configure(s,data){
  function wheel(w){
    check(typeof w?.enabled==='boolean'&&Array.isArray(w.prizes)&&w.prizes.length>=2&&w.prizes.length<=16,'Добавьте от 2 до 16 призов');
    const prizes=w.prizes.map(p=>{
      check(['bonus','discount','gift','none'].includes(p?.kind),'Выберите вид приза');
      const amount=p.kind==='none'?value(p.amount,0,0,true):p.kind==='discount'?value(p.amount,1,100,true):value(p.amount,0.01,1000000);
      return {kind:p.kind,amount,weight:value(p.weight,1,99,true)};
    });
    check(prizes.reduce((a,p)=>a+p.weight,0)===100,'Сумма шансов на каждом колесе должна составлять 100%');
    return {enabled:w.enabled,prizes};
  }
  const current=config(s);
  const rules={couponDays:value(data?.couponDays??current.couponDays,1,365,true),maxDiscount:value(data?.maxDiscount??current.maxDiscount,0.01,1000000),
    referralPercent:value(data?.referralPercent,0,100),threshold:value(data.threshold,0.01,1000000),
    weekly:wheel(data.weekly),super:wheel(data.super)};
  state(s).rules=rules;
  state(s).rulesRevision=2;
  // Changing the threshold only applies to the unallocated remainder.
  for(const id of new Set((s.orders||[]).map(o=>String(o.userId))))migrateZero(s,id);
  for(const a of Object.values(s.benefits.accounts)){
    if(a.superSpend)grantAttempts(a,a.superSpend,cents(rules.threshold),'Накопленные покупки');
  }
  return rules;
}
// The owner requested these specific conservative odds after launch. Apply
// them once on this release, without resetting purchases, existing rewards,
 // enabled flags, referral rate or threshold. Future edits stay untouched.
function applyRecommendedOdds(s){
  const migrations=s.migrations??={};
  if(migrations.rewardOdds212)return false;
  const rules=config(s);
  for(const kind of ['weekly','super'])rules[kind]={...rules[kind],prizes:structuredClone(defaults[kind].prizes)};
  state(s).rules=rules;
  state(s).rulesRevision=2;
  migrations.rewardOdds212=true;
  return true;
}
function referralCount(s,id){
  return Object.values(s.benefits?.refs||{}).filter(v=>v===String(id)).length;
}
// Called exactly once when Telegram creates a new store customer.
function refer(s,c,raw){
  const no=String(raw||'').replace(/^ref_/,'');
  if(!/^\d+$/.test(no)||!c?.id)return false;
  const refs=state(s).refs;
  const sender=s.clients.find(v=>v.no===no);
  if(!sender||refs[c.id]||sender.id===c.id||s.orders.some(o=>o.userId===c.id))return false;
  for(let id=sender.id;id;id=refs[id])if(id===c.id)return false;
  refs[c.id]=sender.id;
  return true;
}
const couponActive=(c,now)=>!c.used&&(c.expiresAt==null||c.expiresAt>now);
function summary(s,id,now=Date.now()){
  const a=person(s,id),rules=config(s),nextAt=a?.nextAt||0;
  const old=uncredited(s,id).reduce((sum,o)=>sum+cents(o.total),0);
  const pending=(a?.superSpend?.remainder||0)+old,unit=cents(rules.threshold);
  return {balance:money(a?.funds||0),credits:(a?.credits||0)+(old?Math.floor(pending/unit):0),referrals:referralCount(s,id),
    referralPercent:rules.referralPercent,freeReady:rules.weekly.enabled&&now>=nextAt,nextAt,
    weeklyEnabled:rules.weekly.enabled,superEnabled:rules.super.enabled,threshold:rules.threshold,
    progress:money(old?pending%unit:pending),
    coupons:(a?.coupons||[]).filter(c=>couponActive(c,now)).map(({code,discount,amount,kind,label,expiresAt,maxDiscount})=>({code,discount,amount,kind,label,expiresAt,maxDiscount}))};
}
// Liability is the maximum face value of unused rewards, not realised expense.
function exposure(s,now=Date.now()){
  let balance=0,knownCoupons=0,uncapped=0,expired=0,pendingCoupon=0,applied=0,bonusSpent=0;
  for(const a of Object.values(s.benefits?.accounts||{})){
    balance+=a.funds||0;
    for(const c of a.coupons||[]){
      if(c.used)continue;
      if(!couponActive(c,now)){expired++;continue}
      if(c.kind==='gift')knownCoupons+=cents(c.amount);
      else if(c.kind==='discount'&&c.maxDiscount!=null)knownCoupons+=cents(c.maxDiscount);
      else if(c.kind==='discount')uncapped++;
    }
  }
  for(const o of s.orders||[]){
    if(o.status==='cancelled')continue;
    const subtotal=(o.items||[]).reduce((sum,i)=>sum+cents(i.price)*i.qty,0);
    // Use fixed checkout amounts; older orders may omit reward fields.
    const discount=Number.isFinite(o.discountAmount)?cents(o.discountAmount)+cents(o.giftDiscount||0):Math.max(0,subtotal-cents(o.total)-cents(o.bonusSpent||0));
    const reward=String(o.code||'').startsWith('WHEEL')&&o.source!=='china'&&Number.isFinite(discount)?discount:0;
    if(o.status==='completed'&&(o.paid||o.total===0)){applied+=reward;bonusSpent+=cents(o.bonusSpent||0)}
    else pendingCoupon+=reward+cents(o.bonusSpent||0);
  }
  const rules=config(s),maximum=p=>p.kind==='discount'?rules.maxDiscount:p.kind==='none'?0:p.amount;
  const potential={};
  for(const type of ['weekly','super']){
    const prices=rules[type].prizes;
    potential[type]={maximum:Math.max(...prices.map(maximum)),averageMaximum:prices.reduce((sum,p)=>sum+maximum(p)*p.weight/100,0)};
  }
  return {balance:money(balance),knownCoupons:money(knownCoupons),uncapped,expired,applied:money(applied),bonusSpent:money(bonusSpent),pendingCoupon:money(pendingCoupon),potential};
}
function label(p){
  if(p.kind==='none')return 'Ничего (0)';
  if(p.kind==='discount')return 'Скидка '+p.amount+'%';
  if(p.kind==='bonus')return p.amount+' BYN на счёт';
  return 'Товар до '+p.amount+' BYN в подарок';
}
function coupon(s,id,code,now=Date.now()){
  return person(s,id)?.coupons.find(c=>c.code===code&&couponActive(c,now))||null;
}
function spin(s,id,type,requestId,now=Date.now(),random=randomInt){
  check(['weekly','super'].includes(type),'Выберите колесо');
  check(typeof requestId==='string'&&/^[a-zA-Z0-9_-]{8,80}$/.test(requestId),'Откройте колесо повторно');
  const a=account(s,id);
  const old=a.spins.find(v=>v.requestId===requestId);
  if(old)return old;
  migrateZero(s,id,now);
  const rules=config(s),wheel=rules[type];
  check(wheel.enabled,'Колесо отключено владельцем',409);
  if(type==='weekly')check(!a.nextAt||a.nextAt<=now,'Бесплатная попытка уже использована',409);
  else check(a.credits>0,'Нужна попытка для суперколеса',409);
  let tick=random(100);
  const index=wheel.prizes.findIndex(p=>(tick-=p.weight)<0);
  const prize=wheel.prizes[index];
  const result={type,index,requestId,kind:prize.kind,amount:prize.amount,weight:prize.weight,
    label:label(prize),discount:prize.kind==='discount'?prize.amount:0,at:now,code:''};
  if(['discount','gift'].includes(prize.kind)){
    result.code='WHEEL-R'+randomBytes(8).toString('hex').toUpperCase();
    result.expiresAt=now+rules.couponDays*DAY;
    if(prize.kind==='discount')result.maxDiscount=rules.maxDiscount;
    a.coupons.unshift({...result,used:false});
  }
  if(type==='weekly')a.nextAt=now+WEEK;
  log(a,result.label,prize.kind==='bonus'?cents(prize.amount):0,type==='super'?-1:0,now);
  a.spins.unshift(result);a.spins.length=Math.min(100,a.spins.length);
  return result;
}
// All money is held in kopeks internally, including discounts and referral awards.
function redeem(s,userId,items,subtotalCents,discount,promo,spend){
  const requested=cents(value(spend,0,Number.MAX_SAFE_INTEGER/100));
  let gift=0;
  if(promo?.kind==='gift'){
    const eligible=items.map(i=>cents(i.price)).filter(n=>n>0&&n<=cents(promo.amount));
    check(eligible.length,'Добавьте в корзину товар не дороже '+promo.amount+' BYN',409);
    gift=Math.max(...eligible);
  }
  const nominal= subtotalCents-Math.round(subtotalCents*(100-discount)/100);
  const reduction=promo?.maxDiscount!=null?Math.min(nominal,cents(promo.maxDiscount)):nominal;
  const payable=subtotalCents-reduction-gift;
  check(requested<=payable,'Сумма бонусов превышает стоимость заказа',409);
  if(requested){
    const a=account(s,userId);
    check(a.funds>=requested,'Недостаточно бонусов. Обновите корзину',409);
    log(a,'Оплата заказа',-requested);
  }
  return {total:money(payable-requested),giftDiscount:money(gift),bonusSpent:money(requested)};
}
// Accumulate new completed purchases in integer kopeks. A grant records
// the threshold at which it was earned, so changing rules cannot revalue
// an already-earned attempt or its reversal. Older settlements are retained
// verbatim: their historical threshold was not recorded. They neither
// earn again nor contribute an unverifiable historical remainder, unless
// the settlement explicitly awarded zero attempts. In that case the full
// amount is known to be uncredited, and is migrated exactly once.
function uncredited(s,id){
  return (s.orders||[]).filter(o=>String(o.userId)===String(id)&&o.rewardsVersion===1&&o.status==='completed'&&o.paid&&
    o.rewardSettlement?.credits===0&&o.rewardSettlement.superPaid===undefined&&Number.isFinite(o.total)&&o.total>=0);
}
function migrateZero(s,id,now=Date.now()){
  const rows=uncredited(s,id);
  if(!rows.length)return;
  const a=account(s,id),ledger=a.superSpend??={remainder:0,grants:[]};
  for(const o of rows){
    o.rewardSettlement.superPaid=cents(o.total);
    ledger.remainder+=o.rewardSettlement.superPaid;
  }
  grantAttempts(a,ledger,cents(config(s).threshold),'Накопленные покупки',now);
}
function grantAttempts(a,ledger,unit,reason,now=Date.now()){
  const credits=Math.floor(ledger.remainder/unit);
  if(!credits)return 0;
  ledger.remainder-=credits*unit;
  const last=ledger.grants.at(-1);
  if(last?.unit===unit)last.count+=credits;
  else ledger.grants.push({unit,count:credits});
  log(a,reason,0,credits,now);
  return credits;
}
function revokeSpend(ledger,paid){
  const next=structuredClone(ledger);
  next.remainder-=paid;
  let credits=0;
  while(next.remainder<0&&next.grants.length){
    const grant=next.grants.at(-1),count=Math.min(grant.count,Math.ceil(-next.remainder/grant.unit));
    grant.count-=count;credits+=count;next.remainder+=count*grant.unit;
    if(!grant.count)next.grants.pop();
  }
  check(next.remainder>=0,'Не удалось пересчитать накопленные покупки',409);
  return {next,credits};
}
function settle(s,o,now=Date.now()){
  if(!o||o.rewardsVersion!==1)return;
  const completed=o.status==='completed'&&(o.paid||o.total===0);
  migrateZero(s,o.userId,now);
  if(completed&&!o.rewardSettlement){
    const rules=config(s),paid=cents(o.total);
    const referrer=state(s).refs[o.userId]||null;
    const referral=referrer?Math.round(paid*cents(rules.referralPercent)/10000):0;
    const a=account(s,o.userId),ledger=a.superSpend??={remainder:0,grants:[]};
    ledger.remainder+=paid;
    const credits=grantAttempts(a,ledger,cents(rules.threshold),'Покупка №'+o.id,now);
    if(referral)log(account(s,referrer),'Покупка друга',referral,0,now);
    o.rewardSettlement={credits,referrer,referral,superPaid:paid};o.rewardPaidAt=now;
  }
  if(!completed&&o.rewardSettlement){
    const {credits,referrer,referral,superPaid}=o.rewardSettlement;
    const a=person(s,o.userId);
    const reversal=superPaid===undefined?{credits}:revokeSpend(a.superSpend,superPaid);
    check(!reversal.credits||a?.credits>=reversal.credits,'Попытки за заказ уже потрачены. Обратитесь к владельцу.',409);
    check(!referral||person(s,referrer)?.funds>=referral,'Бонусы за рекомендацию уже потрачены. Обратитесь к владельцу.',409);
    if(reversal.next)a.superSpend=reversal.next;
    if(reversal.credits)log(a,'Отмена начисления №'+o.id,0,-reversal.credits,now);
    if(referral)log(account(s,referrer),'Возврат покупки друга',-referral,0,now);
    delete o.rewardSettlement;
    delete o.rewardPaidAt;
  }
  if(o.status==='cancelled'&&!o.rewardRefunded){
    const a=account(s,o.userId);
    if(o.bonusSpent)log(a,'Возврат по заказу №'+o.id,cents(o.bonusSpent));
    const awarded=a.coupons.find(c=>c.code===o.code);
    if(awarded)awarded.used=false;
    o.rewardRefunded=true;
  }
}
// Public Telegram usernames, or ordinary t.me/name links. An invite URL
// is not a chat identifier; reject it instead of falsely marking it verified.
function normalizeChannels(data){
  const raw=data?.channels??(data?.channel?[data.channel]:[]);
  check(Array.isArray(raw)&&raw.length<=10,'Укажите до 10 каналов');
  const unique=new Set();
  for(const entry of raw){
    check(typeof entry==='string','Каждый канал должен быть указан отдельно');
    let name=entry.trim();
    if(!name)continue;
    const link=/^https:\/\/t\.me\/([A-Za-z][A-Za-z0-9_]{3,31})\/?$/i.exec(name);
    if(link)name='@'+link[1];
    if(!name.startsWith('@')&&/^[A-Za-z][A-Za-z0-9_]{3,31}$/.test(name))name='@'+name;
    check(/^@[A-Za-z][A-Za-z0-9_]{3,31}$/.test(name),'Укажите публичный канал @username или https://t.me/username');
    unique.add(name.toLowerCase());
  }
  return [...unique];
}
const channelsFor=g=>Array.isArray(g.channels)?g.channels:g.channel?[g.channel]:[];
// A random permutation fixes the order once. Filtering in that order is an
// unbiased draw without replacement; temporary Telegram failures can't
// cause a different random result on the next scheduler tick.
function shuffleEntries(entries,random=randomInt){
  const ids=[...new Set(entries.map(String))];
  for(let i=ids.length-1;i>0;i--){
    const j=random(i+1);
    check(Number.isInteger(j)&&j>=0&&j<=i,'Ошибка генератора случайных чисел',500);
    [ids[i],ids[j]]=[ids[j],ids[i]];
  }
  return ids;
}
function giveaway(s,data,time){
  const current=data?.id&&s.benefits?.draws.find(g=>g.id===data.id);
  check(!data?.id||current,'Розыгрыш не найден',404);
  check(!current||(!current.closedAt&&!current.entries.length&&current.endAt>time),'Условия уже зафиксированы для участников',409);
  const title=typeof data?.title==='string'?data.title.trim():'';
  check(title&&title.length<=100,'Укажите название до 100 символов');
  check(Number.isSafeInteger(data.endAt)&&data.endAt>time&&data.endAt<=time+366*86400000,'Выберите дату в течение ближайшего года');
  const channels=normalizeChannels(data);
  check(Array.isArray(data.prizes)&&data.prizes.length>=1&&data.prizes.length<=20,'Укажите от 1 до 20 призов');
  const prizes=data.prizes.map(v=>{check(typeof v==='string'&&v.trim()&&v.length<=120,'Приз должен содержать от 1 до 120 символов');return v.trim()});
  const draw={id:current?.id||randomUUID(),title,prizes,channels,channel:channels[0]||'',minRefs:value(data.minRefs,0,100000,true),minSpend:value(data.minSpend,0,10000000),
    endAt:data.endAt,entries:[],winners:[],revision:randomUUID(),createdAt:time};
  if(current)Object.assign(current,draw);else state(s).draws.unshift(draw);
  return draw;
}
function eligible(s,id,g,asOf){
  if(g.minRefs){
    const refs=Object.entries(s.benefits?.refs||{}).filter(([child,parent])=>{
      if(parent!==String(id))return false;
      const c=s.clients.find(v=>v.id===child);
      return !c?.createdAt||Date.parse(c.createdAt)<=asOf;
    }).length;
    if(refs<g.minRefs)return false;
  }
  if(!g.minSpend)return true;
  const paid=(s.orders||[]).filter(o=>String(o.userId)===id&&o.paid&&o.status==='completed'&&(!o.rewardPaidAt||o.rewardPaidAt<=asOf)&&(!o.createdAt||Date.parse(o.createdAt)<=asOf))
    .reduce((a,o)=>a+cents(o.total),0);
  return paid>=cents(g.minSpend);
}
const orderHash=(order,salt)=>createHash('sha256').update(JSON.stringify([salt,order])).digest('hex');
function draws(s,id,admin=false){
  return (s.benefits?.draws||[]).map(g=>{
    const {entries,revision,winners,drawOrder,drawSalt,drawAudit,...view}=g;
    const receipt=g.drawHash?{hash:g.drawHash,plannedAt:g.planAt,candidates:drawOrder?.length??0,checked:drawAudit?.length??null,...(admin?{verified:!!drawOrder&&!!drawSalt&&g.drawHash===orderHash(drawOrder,drawSalt),audit:(drawAudit||[]).map(({userId,...item})=>({...item,no:s.clients.find(c=>c.id===userId)?.no||'—'}))}:{})}:null;
    delete view.drawHash;
    return {...view,receipt,channels:channelsFor(g),count:entries.length,joined:entries.includes(id),winners:winners.map(w=>{
      const c=s.clients.find(c=>c.id===w.userId);
      return {no:c?.no,prize:w.prize,mine:w.userId===id,...(admin||w.userId===id?{fulfilledAt:w.fulfilledAt||null}:{}),...(admin?{userId:w.userId,username:c?.username||''}:{})};
    })};
  });
}
function memberLookup(token){
  return async(channel,id)=>{
    if(!channel)return true;
    try{
      const data=await fetch('https://api.telegram.org/bot'+token+'/getChatMember',{method:'POST',
        signal:AbortSignal.timeout(6000),headers:{'Content-Type':'application/json'},body:JSON.stringify({chat_id:channel,user_id:Number(id)})}).then(r=>r.json());
      if(data.ok){
        if(String(id)===String(token).split(':')[0])return ['administrator','creator'].includes(data.result.status);
        return ['member','administrator','creator'].includes(data.result.status)||data.result.is_member===true;
      }
    }catch{}
    check(false,'Не удалось проверить подписку на '+channel+'. Убедитесь, что бот назначен администратором канала.',409);
  };
}
function mount(app,{db,token,adminId,bot,member=memberLookup(token),now=Date.now,schedule=!!process.env.RENDER,drawRandom=randomInt}){
  const read=db.read,transact=db.transact;
  const get=(s,id)=>s.benefits?.draws.find(g=>g.id===id);
  const view=(s,userId,admin=false)=>({
    ...summary(s,userId,now()),rules:config(s),draws:draws(s,userId,admin),
    history:person(s,userId)?.history||[],no:s.clients.find(c=>c.id===userId)?.no,...(admin?{exposure:exposure(s,now())}:{})
  });
  const reply=async(userId,text)=>{
    if(!bot?.reply)return false;
    try{await bot.reply(userId,text);return true}catch{return false}
  };
  async function channelChecks(g,id){
    return Promise.all(channelsFor(g).map(async channel=>{
      try{return {channel,status:await member(channel,id)===true?'subscribed':'not_subscribed'}}
      catch{return {channel,status:'unknown'}}
    }));
  }
  async function missingChannels(g,id){
    const results=await channelChecks(g,id);
    check(!results.some(c=>c.status==='unknown'),'Не удалось проверить все подписки. Повторите проверку позже.',409);
    return results.filter(c=>c.status==='not_subscribed').map(c=>c.channel);
  }
  async function finalize(g,time){
    const plan=await transact(s=>{
      const current=get(s,g.id);
      if(!current||current.closedAt||current.revision!==g.revision||current.endAt>time)return null;
      if(!Array.isArray(current.drawOrder)){
        const candidates=current.entries.filter(id=>String(id)!==String(adminId)&&eligible(s,String(id),current,current.endAt));
        current.drawOrder=shuffleEntries(candidates,drawRandom);
        current.planAt=time;
      }
      // The persisted salted digest is a check against accidental reordering.
      // It is not a publicly verifiable proof of randomness.
      if(!current.drawHash){current.drawSalt=randomBytes(32).toString('hex');current.drawHash=orderHash(current.drawOrder,current.drawSalt)}
      check(current.drawHash===orderHash(current.drawOrder,current.drawSalt),'Порядок розыгрыша не совпадает с зафиксированным',409);
      return {order:current.drawOrder,hash:current.drawHash,prizes:current.prizes,channels:channelsFor(current),endAt:current.endAt};
    });
    if(!plan)return;
    const snapshot=await read(),winners=[],audit=[];
    for(const id of plan.order){
      if(winners.length>=plan.prizes.length)break;
      if(!eligible(snapshot,id,g,plan.endAt)){audit.push({userId:id,status:'conditions'});continue}
      const missing=await missingChannels(plan,id);
      if(missing.length){audit.push({userId:id,status:'subscriptions',missing});continue}
      audit.push({userId:id,status:'winner'});
      winners.push({userId:id,prize:plan.prizes[winners.length]});
    }
    await transact(s=>{
      const current=get(s,g.id);
      if(!current||current.closedAt||current.revision!==g.revision||current.endAt>time)return;
      if(current.drawHash!==plan.hash||current.drawHash!==orderHash(current.drawOrder,current.drawSalt)||winners.some(w=>!eligible(s,w.userId,current,current.endAt)))return;
      current.closedAt=time;current.winners=winners;current.drawAudit=audit;
      const notices=state(s).notices;
      const enqueue=(userId,text)=>notices.push({id:randomUUID(),userId,text,tries:0,due:time});
      for(const win of winners)enqueue(win.userId,'Вы выиграли в розыгрыше «'+current.title+'»! Ваш приз — '+win.prize+'. Свяжитесь с @'+s.contact+' для получения.');
      const list=winners.map(w=>{
        const c=s.clients.find(c=>c.id===w.userId);
        return (c?.username?'@'+c.username:'Клиент №'+c?.no)+' · '+w.prize;
      });
      enqueue(String(adminId),'Результаты розыгрыша «'+current.title+'»\n'+(list.join('\n')||'Подходящих участников нет.'));
    });
  }
  async function flush(time){
    const batch=await transact(s=>{
      const due=(s.benefits?.notices||[]).filter(n=>n.due<=time&&n.tries<5);
      for(const note of due){note.due=time+5*60000;note.tries++}
      return due;
    });
    if(!batch.length)return;
    const sent=[];
    for(const n of batch)if(await reply(n.userId,n.text))sent.push(n.id);
    await transact(s=>{s.benefits.notices=s.benefits.notices.filter(n=>!sent.includes(n.id)&&n.tries<5)});
  }
  let running;
  async function tick(time=now()){
    if(running)return running;
    running=(async()=>{
      const snapshot=await read();
      for(const g of snapshot.benefits?.draws||[]){
        if(g.closedAt||g.endAt>time)continue;
        try{await finalize(g,time)}catch{console.warn('Draw verification postponed')}
      }
      if((await read()).benefits?.notices?.length)await flush(time);
    })().finally(()=>{running=null});
    return running;
  }
  const wake=()=>tick().catch(()=>console.warn('Draw scheduler postponed'));
  if(schedule){setTimeout(wake,5000).unref();setInterval(wake,60000).unref()}
  const route=express.Router();
  route.use((req,res,next)=>{check(req.user?.id&&!req.user.is_bot,'Откройте магазин в Telegram',401);next()});
  route.get('/',async(req,res)=>{
    const s=await read();
    if(s.benefits?.draws.some(g=>!g.closedAt&&g.endAt<=now()))void wake();
    res.json(view(s,String(req.user.id)));
  });
  const limited=rateLimit({limit:20,windowMs:60000,keyGenerator:req=>String(req.user.id),legacyHeaders:false,
    message:{error:'Сделайте паузу и повторите через минуту'}});
  route.post('/spin',limited,async(req,res)=>{
    const id=String(req.user.id);
    const prize=await transact(s=>spin(s,id,req.body?.type,req.body?.requestId,now()));
    res.json({prize,...view(await read(),id)});
  });
  route.post('/draws/:id/check',limited,async(req,res)=>{
    const id=String(req.user.id),s=await read(),g=get(s,req.params.id);
    check(g&&!g.closedAt&&g.endAt>now(),'Приём заявок завершён',409);
    check(id!==String(adminId),'Владелец не участвует в розыгрыше',403);
    const channels=await channelChecks(g,id),checkedAt=now();
    const latest=await read(),current=get(latest,g.id);
    check(current&&current.endAt>checkedAt&&!current.closedAt&&current.revision===g.revision,'Розыгрыш изменился. Обновите страницу',409);
    res.json({channels,checkedAt,eligible:eligible(latest,id,current,checkedAt),joined:current.entries.includes(id)});
  });
  route.post('/draws/:id/enter',limited,async(req,res)=>{
    const id=String(req.user.id);
    check(id!==String(adminId),'Владелец не участвует в розыгрыше',403);
    const s=await read(),g=get(s,req.params.id);
    check(g&&!g.closedAt&&g.endAt>now(),'Приём заявок завершён',409);
    check(eligible(s,id,g,now()),'Выполните условия участия и повторите',409);
    const missing=await missingChannels(g,id);
    check(!missing.length,'Подпишитесь на все каналы: '+missing.join(', ')+'. Затем нажмите «Участвовать».',409);
    await transact(s=>{
      const current=get(s,g.id);
      check(current&&current.endAt>now()&&!current.closedAt&&current.revision===g.revision,'Розыгрыш изменился. Обновите страницу',409);
      check(s.clients.some(c=>c.id===id)&&eligible(s,id,current,now()),'Обновите профиль и проверьте условия',409);
      if(!current.entries.includes(id))current.entries.push(id);
    });
    res.json(view(await read(),id));
  });
  route.use('/admin',(req,res,next)=>{check(req.admin&&String(req.user.id)===String(adminId),'Только владелец',403);next()});
  route.get('/admin',async(req,res)=>res.json(view(await read(),String(req.user.id),true)));
  route.get('/admin/accounts/:no',async(req,res)=>res.json(ownerAccount(await read(),req.params.no)));
  route.post('/admin/accounts/:no',limited,async(req,res)=>{
    res.json(await transact(s=>{const out=adjust(s,req.params.no,req.body,String(req.user.id),now());require('./finance').audit(s,req.user.id,'rewards.account',req.params.no);return out;}));
  });
  route.post('/admin/settings',async(req,res)=>res.json(await transact(s=>{const out=configure(s,req.body);require('./finance').audit(s,req.user.id,'rewards.settings');return out;})));
  route.post('/admin/draws',async(req,res)=>{
    const channels=normalizeChannels(req.body);
    if(token)for(const channel of channels){
      check(await member(channel,String(token).split(':')[0]),'Сначала добавьте бота администратором в '+channel,409);
    }
    res.json(await transact(s=>{const out=giveaway(s,{...req.body,channels},now());require('./finance').audit(s,req.user.id,'giveaway.save',out.id);return out;}));
  });
  route.post('/admin/draws/:id/winners/:index/fulfill',limited,async(req,res)=>{
    const index=Number(req.params.index);
    check(Number.isSafeInteger(index)&&index>=0,'Победитель не найден',404);
    const result=await transact(s=>{
      const g=get(s,req.params.id),w=g?.winners?.[index];
      check(g?.closedAt&&w,'Победитель не найден',404);
      if(!w.fulfilledAt){
        w.fulfilledAt=now();w.fulfilledBy=String(req.user.id);
        require('./finance').audit(s,req.user.id,'giveaway.fulfill',g.id+':'+index);
        state(s).notices.push({id:randomUUID(),userId:w.userId,text:'Выдача приза «'+w.prize+'» в розыгрыше «'+g.title+'» отмечена магазином.',tries:0,due:now()});
      }
      return {ok:true,fulfilledAt:w.fulfilledAt};
    });
    res.json(result);if(schedule)void wake();
  });
  route.delete('/admin/draws/:id',async(req,res)=>{
    await transact(s=>{
      const draw=get(s,req.params.id);check(draw,'Розыгрыш не найден',404);
      check(!draw.entries.length&&!draw.closedAt&&!draw.drawOrder,'Результаты и заявки участников сохраняются; удаление недоступно',409);
      s.benefits.draws=s.benefits.draws.filter(g=>g.id!==draw.id);
      require('./finance').audit(s,req.user.id,'giveaway.delete',draw.id);
    });res.json({ok:true});
  });
  app.use('/api/rewards',route);
  return {tick};
}
module.exports={mount,refer,summary,coupon,redeem,settle,spin,configure,config,applyRecommendedOdds,normalizeChannels,shuffleEntries,exposure};

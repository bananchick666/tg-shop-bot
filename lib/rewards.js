'use strict';

const express=require('express');
const {randomInt,randomUUID,randomBytes}=require('node:crypto');
const {rateLimit}=require('express-rate-limit');
const WEEK=7*24*60*60*1000;
const defaults={
  referralPercent:5,threshold:50,
  weekly:{enabled:true,prizes:[{kind:'discount',amount:5,weight:50},{kind:'discount',amount:10,weight:50}]},
  super:{enabled:true,prizes:[{kind:'discount',amount:20,weight:10},{kind:'bonus',amount:10,weight:10},{kind:'gift',amount:10,weight:10},{kind:'discount',amount:5,weight:70}]}
};
const config=s=>structuredClone(s.benefits?.rules||defaults);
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
      check(['bonus','discount','gift'].includes(p?.kind),'Выберите вид приза');
      const amount=p.kind==='discount'?value(p.amount,1,100,true):value(p.amount,0.01,1000000);
      return {kind:p.kind,amount,weight:value(p.weight,1,99,true)};
    });
    check(prizes.reduce((a,p)=>a+p.weight,0)===100,'Сумма шансов на каждом колесе должна составлять 100%');
    return {enabled:w.enabled,prizes};
  }
  const rules={referralPercent:value(data?.referralPercent,0,100),threshold:value(data.threshold,0.01,1000000),
    weekly:wheel(data.weekly),super:wheel(data.super)};
  state(s).rules=rules;
  return rules;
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
function summary(s,id,now=Date.now()){
  const a=person(s,id),rules=s.benefits?.rules||defaults,nextAt=a?.nextAt||0;
  return {balance:money(a?.funds||0),credits:a?.credits||0,referrals:referralCount(s,id),
    referralPercent:rules.referralPercent,freeReady:rules.weekly.enabled&&now>=nextAt,nextAt,
    weeklyEnabled:rules.weekly.enabled,superEnabled:rules.super.enabled,threshold:rules.threshold,
    coupons:(a?.coupons||[]).filter(c=>!c.used).map(({code,discount,amount,kind,label})=>({code,discount,amount,kind,label}))};
}
function label(p){
  if(p.kind==='discount')return 'Скидка '+p.amount+'%';
  if(p.kind==='bonus')return p.amount+' BYN на счёт';
  return 'Товар до '+p.amount+' BYN в подарок';
}
function coupon(s,id,code){
  return person(s,id)?.coupons.find(c=>c.code===code&&!c.used)||null;
}
function spin(s,id,type,requestId,now=Date.now(),random=randomInt){
  check(['weekly','super'].includes(type),'Выберите колесо');
  check(typeof requestId==='string'&&/^[a-zA-Z0-9_-]{8,80}$/.test(requestId),'Откройте колесо повторно');
  const a=account(s,id);
  const old=a.spins.find(v=>v.requestId===requestId);
  if(old)return old;
  const wheel=config(s)[type];
  check(wheel.enabled,'Колесо отключено владельцем',409);
  if(type==='weekly')check(!a.nextAt||a.nextAt<=now,'Бесплатная попытка уже использована',409);
  else check(a.credits>0,'Нужна попытка для суперколеса',409);
  let tick=random(100);
  const index=wheel.prizes.findIndex(p=>(tick-=p.weight)<0);
  const prize=wheel.prizes[index];
  const result={type,index,requestId,kind:prize.kind,amount:prize.amount,weight:prize.weight,
    label:label(prize),discount:prize.kind==='discount'?prize.amount:0,at:now,code:''};
  if(prize.kind!=='bonus'){
    result.code='WHEEL-R'+randomBytes(8).toString('hex').toUpperCase();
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
  const payable=Math.round(subtotalCents*(100-discount)/100)-gift;
  check(requested<=payable,'Сумма бонусов превышает стоимость заказа',409);
  if(requested){
    const a=account(s,userId);
    check(a.funds>=requested,'Недостаточно бонусов. Обновите корзину',409);
    log(a,'Оплата заказа',-requested);
  }
  return {total:money(payable-requested),giftDiscount:money(gift),bonusSpent:money(requested)};
}
function settle(s,o,now=Date.now()){
  if(!o||o.rewardsVersion!==1)return;
  const completed=o.status==='completed'&&(o.paid||o.total===0);
  if(completed&&!o.rewardSettlement){
    const rules=config(s),paid=cents(o.total),credits=Math.floor(paid/cents(rules.threshold));
    const referrer=state(s).refs[o.userId]||null;
    const referral=referrer?Math.round(paid*cents(rules.referralPercent)/10000):0;
    if(credits)log(account(s,o.userId),'Покупка №'+o.id,0,credits);
    if(referral)log(account(s,referrer),'Покупка друга',referral);
    o.rewardSettlement={credits,referrer,referral};o.rewardPaidAt=now;
  }
  if(!completed&&o.rewardSettlement){
    const {credits,referrer,referral}=o.rewardSettlement;
    check(!credits||person(s,o.userId)?.credits>=credits,'Попытки за заказ уже потрачены. Обратитесь к владельцу.',409);
    check(!referral||person(s,referrer)?.funds>=referral,'Бонусы за рекомендацию уже потрачены. Обратитесь к владельцу.',409);
    if(credits)log(account(s,o.userId),'Отмена начисления №'+o.id,0,-credits);
    if(referral)log(account(s,referrer),'Возврат покупки друга',-referral);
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
function giveaway(s,data,time){
  const current=data?.id&&s.benefits?.draws.find(g=>g.id===data.id);
  check(!data?.id||current,'Розыгрыш не найден',404);
  check(!current||(!current.closedAt&&!current.entries.length&&current.endAt>time),'Условия уже зафиксированы для участников',409);
  const title=typeof data?.title==='string'?data.title.trim():'';
  check(title&&title.length<=100,'Укажите название до 100 символов');
  check(Number.isSafeInteger(data.endAt)&&data.endAt>time&&data.endAt<=time+366*86400000,'Выберите дату в течение ближайшего года');
  const channel=String(data.channel||'').trim();
  check(!channel||/^@[A-Za-z][A-Za-z0-9_]{3,31}$/.test(channel),'Для канала введите @username без ссылки');
  check(Array.isArray(data.prizes)&&data.prizes.length>=1&&data.prizes.length<=20,'Укажите от 1 до 20 призов');
  const prizes=data.prizes.map(v=>{check(typeof v==='string'&&v.trim()&&v.length<=120,'Приз должен содержать от 1 до 120 символов');return v.trim()});
  const draw={id:current?.id||randomUUID(),title,prizes,channel,minRefs:value(data.minRefs,0,100000,true),minSpend:value(data.minSpend,0,10000000),
    endAt:data.endAt,entries:[],winners:[],revision:randomUUID(),createdAt:time};
  if(current)Object.assign(current,draw);else state(s).draws.unshift(draw);
  return draw;
}
function eligible(s,id,g,asOf){
  if(g.minRefs&&referralCount(s,id)<g.minRefs)return false;
  if(!g.minSpend)return true;
  const paid=s.orders.filter(o=>String(o.userId)===id&&o.paid&&o.status==='completed'&&(!o.rewardPaidAt||o.rewardPaidAt<=asOf))
    .reduce((a,o)=>a+cents(o.total),0);
  return paid>=cents(g.minSpend);
}
function draws(s,id,admin=false){
  return (s.benefits?.draws||[]).map(g=>{
    const {entries,revision,winners,...view}=g;
    return {...view,count:entries.length,joined:entries.includes(id),winners:winners.map(w=>{
      const c=s.clients.find(c=>c.id===w.userId);
      return {no:c?.no,prize:w.prize,mine:w.userId===id,...(admin?{userId:w.userId,username:c?.username||''}:{})};
    })};
  });
}
function memberLookup(token){
  return async(channel,id)=>{
    if(!channel)return true;
    try{
      const data=await fetch('https://api.telegram.org/bot'+token+'/getChatMember',{method:'POST',
        signal:AbortSignal.timeout(6000),headers:{'Content-Type':'application/json'},body:JSON.stringify({chat_id:channel,user_id:id})}).then(r=>r.json());
      if(data.ok){
        if(String(id)===String(token).split(':')[0])return ['administrator','creator'].includes(data.result.status);
        return ['member','administrator','creator'].includes(data.result.status)||data.result.is_member===true;
      }
    }catch{}
    check(false,'Не удалось проверить подписку. Убедитесь, что бот назначен администратором канала.',409);
  };
}
function mount(app,{db,token,adminId,bot,member=memberLookup(token),now=Date.now,schedule=!!process.env.RENDER}){
  const read=db.read,transact=db.transact;
  const get=(s,id)=>s.benefits?.draws.find(g=>g.id===id);
  const view=(s,userId,admin=false)=>({
    ...summary(s,userId,now()),rules:config(s),draws:draws(s,userId,admin),
    history:person(s,userId)?.history||[],no:s.clients.find(c=>c.id===userId)?.no
  });
  const reply=async(userId,text)=>{
    if(!bot?.reply)return false;
    try{await bot.reply(userId,text);return true}catch{return false}
  };
  async function finalize(g,time){
    let ids=[...g.entries];const winners=[];
    while(ids.length&&winners.length<g.prizes.length){
      const index=randomInt(ids.length),id=ids[index];ids[index]=ids.at(-1);ids.pop();
      if(g.channel&&!await member(g.channel,id))continue;
      winners.push({userId:id,prize:g.prizes[winners.length]});
    }
    await transact(s=>{
      const current=get(s,g.id);
      if(!current||current.closedAt||current.revision!==g.revision||current.endAt>time)return;
      if(winners.some(w=>!eligible(s,w.userId,current,current.endAt)))return;
      current.closedAt=time;current.winners=winners;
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
        const entries=g.entries.filter(id=>eligible(snapshot,id,g,g.endAt));
        try{await finalize({...g,entries},time)}catch{console.warn('Draw verification postponed')}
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
  route.post('/draws/:id/enter',limited,async(req,res)=>{
    const id=String(req.user.id);
    check(id!==String(adminId),'Владелец не участвует в розыгрыше',403);
    const s=await read(),g=get(s,req.params.id);
    check(g&&!g.closedAt&&g.endAt>now(),'Приём заявок завершён',409);
    check(eligible(s,id,g,now()),'Выполните условия участия и повторите',409);
    check(!g.channel||await member(g.channel,id),'Подпишитесь на канал и снова нажмите «Участвовать»',409);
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
    res.json(await transact(s=>adjust(s,req.params.no,req.body,String(req.user.id),now())));
  });
  route.post('/admin/settings',async(req,res)=>res.json(await transact(s=>configure(s,req.body))));
  route.post('/admin/draws',async(req,res)=>{
    const channel=String(req.body?.channel||'').trim();
    if(channel&&token&&/^@[A-Za-z][A-Za-z0-9_]{3,31}$/.test(channel)){
      check(await member(channel,String(token).split(':')[0]),'Сначала добавьте бота в канал администратором',409);
    }
    res.json(await transact(s=>giveaway(s,req.body,now())));
  });
  route.delete('/admin/draws/:id',async(req,res)=>{
    await transact(s=>{
      const draw=get(s,req.params.id);check(draw,'Розыгрыш не найден',404);
      s.benefits.draws=s.benefits.draws.filter(g=>g.id!==draw.id);
    });res.json({ok:true});
  });
  app.use('/api/rewards',route);
  return {tick};
}
module.exports={mount,refer,summary,coupon,redeem,settle,spin,configure,config};

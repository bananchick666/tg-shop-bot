'use strict';

const {createHmac,randomUUID,timingSafeEqual}=require('node:crypto');
const path=require('node:path');
const express=require('express');
const {rateLimit}=require('express-rate-limit');
const sharp=require('sharp');
const {verifyInitData}=require('./auth');
const shop=require('./shop');
const opts=require('./options');
const rewards=require('./rewards');
const publicOrder=({rewardSettlement,rewardRefunded,...rest})=>rest;
const china=require('./china');
const {createBot}=require('./bot');

const check=(condition,message,status=400)=>{if(!condition)throw Object.assign(Error(message),{status,public:true})};
const equal=(a,b)=>a&&b&&Buffer.byteLength(a)===Buffer.byteLength(b)&&timingSafeEqual(Buffer.from(a),Buffer.from(b));
const now=()=>new Date().toISOString();
const mediaId=photo=>String(photo).split('/').pop();
const cleanClient=({id,no,username,firstName,lastName,createdAt,lastSeen})=>({id,no,username,firstName,lastName,createdAt,lastSeen});
function register(s,user){
  const id=String(user.id);
  let c=s.clients.find(c=>c.id===id);
  if(!c){
    c={id,no:String(10001+s.clients.length),createdAt:now(),cart:[],favorites:[]};
    s.clients.push(c);
    rewards.refer(s,c,user.referral);
  }
  if(!c.lastSeen || Date.now()-Date.parse(c.lastSeen)>3600000)c.lastSeen=now();
  return Object.assign(c,{username:user.username||'',firstName:user.first_name||'',lastName:user.last_name||''});
}
const message=text=>{
  check(typeof text==='string' && text.trim().length && text.length<=1800,'Сообщение должно содержать от 1 до 1800 символов');
  return text.trim();
};
const limited=(limit,windowMs=60000,personal=false)=>rateLimit({limit,windowMs,standardHeaders:'draft-7',legacyHeaders:false,
  ...(personal?{keyGenerator:req=>String(req.user.id)}:{}),message:{error:'Слишком много запросов. Попробуйте через минуту.'}});

function makeApp({db,token,adminId,url,secret,bot,health={}}){
  const {read,transact}=db;
  const app=express();
  app.disable('x-powered-by');
  if(process.env.RENDER)app.set('trust proxy',1);
  app.use(require('helmet')({
    referrerPolicy:{policy:'no-referrer'},crossOriginEmbedderPolicy:false,frameguard:false,
    contentSecurityPolicy:{directives:{'frame-ancestors':["'self'",'https://web.telegram.org','https://*.telegram.org'],
      'script-src':["'self'",'https://telegram.org'],'img-src':["'self'",'data:','blob:','https:'],
      'connect-src':["'self'"],'upgrade-insecure-requests':null}}
  }));
  app.use(require('compression')());
  app.use(['/api/admin/china','/api/admin/products','/api/china/:id/correct'],express.json({limit:'4mb'}));
  app.use(express.json({limit:'96kb'}));
  async function saveImage(data,owner){
    check(Buffer.isBuffer(data)&&data.length>0&&data.length<=32*1024*1024,'Файл не открылся. Отправьте фото через мини-приложение');
    let bytes;
    try{
      const image=sharp(data,{limitInputPixels:130000000,sequentialRead:true,failOn:'error'});
      const meta=await image.metadata();
      if(!['jpeg','webp','png','gif','heif','tiff'].includes(meta.format))throw Error();
      const bounds=owner?1750:1200;
      bytes=await image.rotate().resize(bounds,bounds,{fit:'inside',withoutEnlargement:true})
        .webp({quality:owner?90:82}).toBuffer();
    }catch{check(false,'Не удалось открыть фото. Попробуйте сохранить его в JPG или отправить скриншот.')}
    return '/media/'+await db.put(bytes,owner);
  }
  async function savePhoto(fileId,userId){
    const base='https://api.telegram.org/';
    const data=await fetch(base+'bot'+token+'/getFile?file_id='+encodeURIComponent(fileId),{signal:AbortSignal.timeout(8000)}).then(r=>r.json());
    const f=data.result;
    check(data.ok && (f.file_size||0)<=20*1024*1024 && /^[\w./-]+$/.test(f.file_path),'Не удалось загрузить фото');
    const res=await fetch(base+'file/bot'+token+'/'+f.file_path,{signal:AbortSignal.timeout(9000)});
    check(res.ok,'Не удалось получить фото');
    return saveImage(Buffer.from(await res.arrayBuffer()),userId);
  }
  const signature=(id,expires)=>createHmac('sha256',secret).update(id+':'+expires).digest('hex');
  function signedChina(request){
    const expires=Date.now()+86400000;
    return {...request,items:request.items.map(i=>({...i,photo:url+i.photo+'?until='+expires+'&auth='+signature(mediaId(i.photo),expires)}))};
  }
  app.get('/media/:id',limited(450),async(req,res)=>{
    const {id}=req.params;
    const file=await db.get(id);
    const {until,auth}=req.query;
    if(!file || (file.owner && !(typeof auth==='string'&&typeof until==='string'&&Number(until)>Date.now()&&equal(signature(id,until),auth))))return res.sendStatus(404);
    res.set('Cache-Control',file.owner?'private, no-store':'public, max-age=604800, immutable').type('image/webp').send(file.bytes);
  });
  const registerUser=(user,referral)=>transact(s=>register(s,{...user,referral:referral||user.referral}));
  // Persist the order before delivery to Telegram. A failed notification remains in the admin inbox.
  async function notify(method,data){
    try{await bot[method](data);return true}
    catch{console.warn('Telegram notification incomplete:',method);return false}
  }
  const batches=require('./batches').makeBatches({db,register,paymentFor:opts.paymentFor,notify:r=>notify('notifyChina',signedChina(r))});
  bot??=createBot({token,adminId,url,read,transact,savePhoto,registerUser,getBotName:()=>health.botName,...batches,upsertProduct:shop.upsertProduct});
  app.locals.bot=bot;
  const handled=new Map();
  app.post('/webhook',async(req,res)=>{
    if(!equal(secret,req.get('x-telegram-bot-api-secret-token')))return res.sendStatus(403);
    const update=req.body;
    if(!Number.isSafeInteger(update?.update_id))return res.sendStatus(400);
    if(!handled.has(update.update_id)){
      if(handled.size>=500)handled.delete(handled.keys().next().value);
      handled.set(update.update_id,bot.handle(update).catch(()=>{console.warn('Telegram update failed');handled.delete(update.update_id);throw Error('Webhook')}));
    }
    await handled.get(update.update_id);
    res.sendStatus(200);
  });
  app.get('/health',async(req,res)=>{
    await read();
    res.set('Cache-Control','no-store').json({ok:true,version:require('../package.json').version,revision:process.env.RENDER_GIT_COMMIT?.slice(0,9),database:db.remote?'supabase':'memory',...health});
  });
  app.use('/api',limited(300),(req,res,next)=>{
    res.set('Cache-Control','private, no-store');
    const data=req.get('x-telegram-init-data');
    req.user=verifyInitData(data,token);
    req.admin=!!req.user&&String(req.user.id)===String(adminId);
    if(data&&!req.user)return res.status(401).json({error:'Сессия истекла. Откройте магазин заново через Telegram.'});
    next();
  });
  const auth=(req,res,next)=>req.user?next():res.status(401).json({error:'Откройте магазин через бота в Telegram'});
  app.get('/api/shop',async(req,res)=>{
    const id=String(req.user?.id);
    const client=req.user?await registerUser(req.user):null;
    const s=await read();
    const {brand,contact,wheel,rates}=s;
    const orders=s.orders.filter(o=>o.userId===id).map(o=>({...publicOrder(o),reviewed:s.reviews.some(r=>r.orderId===o.id)}));
    res.json({brand,contact,wheel,rates,client,isAdmin:req.admin,botName:health.botName||'',
      products:s.products.filter(opts.visible),orders,paymentOptions:opts.publicOptions(s),
      rewards:rewards.summary(s,id),rewardRules:rewards.config(s),kinds:china.kindLabels,
      china:s.china.filter(r=>r.userId===id).map(signedChina),
      reviews:s.reviews.filter(r=>r.approved).map(({name,rating,text,createdAt})=>({name,rating,text,createdAt}))});
  });
  app.get('/api/currency-rates',async(req,res)=>res.json((await read()).rates));
  app.get('/api/products/:category',async(req,res)=>res.json((await read()).products.filter(p=>opts.visible(p)&&p.category===req.params.category&&(!req.query.subcategory||req.query.subcategory===p.subcategory))));
  app.get('/api/product/:id',async(req,res)=>{
    const p=(await read()).products.find(p=>opts.visible(p)&&p.id===req.params.id);
    check(p,'Товар не найден',404);res.json(p);
  });
  app.use('/api',auth,limited(120,60000,true));
  rewards.mount(app,{db,token,adminId,bot,health});
  app.post('/api/account',async(req,res)=>{
    const {favorites,cart}=req.body||{};
    await transact(s=>{
      const c=register(s,req.user);
      const valid=id=>s.products.some(p=>opts.visible(p)&&p.id===id);
      if(favorites){check(Array.isArray(favorites)&&favorites.length<=500,'Проверьте избранное');c.favorites=[...new Set(favorites.filter(valid))]}
      if(cart){
        check(Array.isArray(cart)&&cart.length<=30,'В корзине допускается до 30 позиций');
        c.cart=cart.filter(v=>valid(v?.id)).map(({id,qty,size='',color='',sample=false})=>{
          check(Number.isInteger(qty)&&qty>0&&qty<=99&&typeof size==='string'&&size.length<=60&&typeof color==='string'&&color.length<=60,'Проверьте позиции');
          return {id,qty,size,color,sample:sample===true};
        });
      }
    });
    res.json({ok:true});
  });
  app.post('/api/validate-promocode',limited(12,60000,true),async(req,res)=>res.json(shop.validatePromo(await read(),req.body?.code,req.user.id)));
  app.post('/api/checkout',limited(8,60000,true),async(req,res)=>{
    const result=await transact(s=>{
      const c=register(s,req.user);
      const r=shop.checkout(s,req.body,req.user);
      if(!r.duplicate)c.cart=[];
      return {...r,order:publicOrder(r.order),details:r.order.paymentDetails||''};
    });
    if(!result.duplicate)result.notified=await notify('notifyOrder',result.order);
    res.json(result);
  });
  app.post('/api/orders/:id/cancel',async(req,res)=>{
    const order=await transact(s=>opts.customerCancel(s,req.user,req.params.id,req.body));
    res.json({order:publicOrder(order),notified:await notify('notifyCancellation',order)});
  });
  app.post('/api/support',limited(4,60000,true),async(req,res)=>{
    const text=message(req.body?.text);
    await bot.notifySupport(req.user,text);res.json({ok:true});
  });
  app.post('/api/reviews',async(req,res)=>{
    const {orderId,rating,text}=req.body||{};
    await transact(s=>{
      const c=register(s,req.user);
      check(s.orders.some(o=>o.id===orderId&&o.userId===c.id&&o.status==='completed')&&!s.reviews.some(r=>r.orderId===orderId),'Отзыв доступен один раз после получения заказа',409);
      check(Number.isInteger(rating)&&rating>=1&&rating<=5,'Выберите оценку');
      s.reviews.unshift({id:randomUUID(),orderId,userId:c.id,customerNo:c.no,name:c.firstName||'Покупатель',rating,text:message(text),createdAt:now(),approved:false});
    });res.json({ok:true});
  });
  const raw=express.raw({type:['image/*','application/octet-stream'],limit:'32mb'});
  app.post('/api/china/media',limited(50,60000,true),raw,async(req,res)=>res.json({url:await saveImage(req.body,req.user.id)}));
  app.post('/api/china/part',async(req,res)=>{
    const {requestId,offset,items}=req.body||{};
    res.json(await batches.appendChina(req.user,requestId,offset,items));
  });
  app.post('/api/china/finish',async(req,res)=>{
    const {requestId,count}=req.body||{};
    res.json(await batches.finishChina(req.user,requestId,count,req.body));
  });
  app.post('/api/china/cancel',async(req,res)=>res.json(await batches.cancelChina(req.user,req.body?.requestId)));
  app.post('/api/china',limited(4,60000,true),async(req,res)=>res.json(await batches.submitChina(req.user,req.body?.items,req.body)));
  app.post('/api/china/:id/correct',limited(12,60000,true),async(req,res)=>{
    res.json(signedChina(await batches.correctChina(req.user,req.params.id,req.body?.items)));
  });
  app.post('/api/china/:id/payment',limited(8,60000,true),async(req,res)=>{
    const request=await transact(s=>{
      const r=s.china.find(v=>v.id===req.params.id&&v.userId===String(req.user.id));
      check(r,'Заявка не найдена',404);
      check(!r.orderId&&!r.paid&&!['completed','cancelled'].includes(r.status),'Заявка закрыта',409);
      return Object.assign(r,opts.paymentFor(s,req.body?.payment,req.body?.paymentOption));
    });
    res.json({request:signedChina(request),notified:await notify('notifyChina',signedChina(request))});
  });
  app.post('/api/china/:id/checkout',limited(8,60000,true),async(req,res)=>{
    const result=await transact(s=>{
      register(s,req.user);
      const r=shop.checkoutChina(s,req.body,req.user,req.params.id);
      return {...r,order:publicOrder(r.order),details:r.order.paymentDetails||''};
    });
    if(!result.duplicate)result.notified=await notify('notifyOrder',result.order);
    res.json(result);
  });
  app.post('/api/china/:id/withdraw',limited(8,60000,true),async(req,res)=>{
    const result=await transact(s=>{
      const r=s.china.find(v=>v.id===req.params.id&&v.userId===String(req.user.id));
      check(r,'Заявка не найдена',404);
      check(req.body?.confirmed===true,'Подтвердите отмену');
      check(!r.orderId&&!r.paid,'Отмените оформленный заказ в разделе «Мои заказы»',409);
      if(r.status==='cancelled')return {request:r,duplicate:true};
      check(['pending','estimated','confirmed'].includes(r.status),'Заявка закрыта',409);
      return {request:Object.assign(r,{status:'cancelled',cancelledAt:now()}),duplicate:false};
    });
    if(!result.duplicate)result.notified=await notify('notifyChina',signedChina(result.request));
    res.json({...result,request:signedChina(result.request)});
  });
  app.use('/api/admin',(req,res,next)=>req.admin?next():res.status(403).json({error:'Только для владельца'}));
  app.get('/api/admin',async(req,res)=>{
    const {brand,contact,wheel,rates,payments,paymentOptions={card:[],crypto:[]},products,promos,orders,clients,china,reviews}=await read();
    res.json({brand,contact,wheel,rates,payments,paymentOptions,products,promos,orders,clients:clients.map(cleanClient),china:china.map(signedChina),reviews});
  });
  app.post('/api/admin/media',raw,async(req,res)=>res.json({url:await saveImage(req.body)}));
  for(const [name,fn] of Object.entries({products:shop.upsertProduct,promos:shop.upsertPromo,settings:shop.updateSettings}))
    app.post('/api/admin/'+name,async(req,res)=>res.json(await transact(s=>fn(s,req.body))));
  for(const [name,fn] of Object.entries({products:shop.deleteProduct,promos:shop.deletePromo}))
    app.delete('/api/admin/'+name+'/:id',async(req,res)=>res.json(await transact(s=>fn(s,req.params.id))));
  for(const name of ['orders','china'])app.delete('/api/admin/'+name+'/:id',async(req,res)=>{
    res.json(await transact(s=>opts.erase(s,name,req.params.id,req.body?.confirmed)));
  });
  app.post('/api/admin/orders/:id',async(req,res)=>{
    const order=await transact(s=>{
      const order=shop.updateOrder(s,req.params.id,req.body?.status);
      if(typeof req.body.paid==='boolean')order.paid=req.body.paid;
      if(req.body.resolve===true||order.status==='completed')order.cancelRequested=false;
      rewards.settle(s,order);
      shop.syncChinaOrder(s,order);
      return order;
    });
    res.json({order,notified:await notify('notifyStatus',order)});
  });
  app.post('/api/admin/message',async(req,res)=>{
    const {userId,text}=req.body||{};
    check((await read()).clients.some(c=>c.id===String(userId)),'Клиент не найден',404);
    await bot.reply(userId,message(text));res.json({ok:true});
  });
  app.post('/api/admin/china/:id',async(req,res)=>{
    const r=await transact(s=>{
      const r=s.china.find(r=>r.id===req.params.id);
      check(r&&req.body?.items?.length===r.items.length,'Проверьте заявку');
      check(!r.orderId&&!r.paid&&!['completed','cancelled'].includes(r.status),'Заявка закрыта',409);
      const items=r.items.map((v,i)=>({...v,cny:req.body.items[i]?.cny,kg:req.body.items[i]?.kg}));
      return Object.assign(r,china.quote(items,r.rate),{status:'confirmed'});
    });
    res.json({request:r,notified:await notify('notifyQuote',r)});
  });
  app.all('/api/admin/reviews/:id',async(req,res)=>{
    await transact(s=>{
      const i=s.reviews.findIndex(r=>r.id===req.params.id);
      check(i!==-1,'Отзыв не найден',404);
      if(req.method==='DELETE')s.reviews.splice(i,1);
      else{check(req.method==='POST'&&typeof req.body?.approved==='boolean','Проверьте статус');s.reviews[i].approved=req.body.approved}
    });res.json({ok:true});
  });
  app.use('/api',(req,res)=>res.status(404).json({error:'Метод не найден'}));
  app.use('/assets',express.static(path.join(__dirname,'../public/assets'),{maxAge:'1d'}));
  app.use(express.static(path.join(__dirname,'../public'),{setHeaders:res=>res.set('Cache-Control','no-cache')}));
  app.use((err,req,res,next)=>{
    const status=Number(err.status)||500;
    if(status>=500)console.warn('API unavailable',req.method,err.name);
    const error=status===413?'Файл слишком большой':err.type?'Проверьте формат данных':status<500?err.message:'Ошибка сервиса. Попробуйте ещё раз или напишите в поддержку.';
    res.status(status).json({error});
  });
  return app;
}
module.exports={makeApp};

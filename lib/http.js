'use strict';

const {createHmac,randomUUID,timingSafeEqual}=require('node:crypto');
const path=require('node:path');
const express=require('express');
const {rateLimit}=require('express-rate-limit');
const sharp=require('sharp');
const {verifyInitData}=require('./auth');
const shop=require('./shop');
const customer=require('./customer');
const opts=require('./options');
const rewards=require('./rewards');
const orderFlow=require('./orders');
const {audit}=require('./audit');
const adminProduct=({unitCost,sampleUnitCost,...rest})=>rest;
const adminOrder=({receiptId,financeCost,actualCost,promoGeneration,...rest})=>({...rest,paymentStatus:orderFlow.paymentStatus(rest),receiptAttached:!!receiptId});
const publicOrder=({receiptId,financeCost,actualCost,rewardSettlement,rewardRefunded,promoGeneration,...rest})=>{
  if(rest.status==='cancelled')delete rest.paymentDetails;
  return {...rest,receiptAttached:!!receiptId,paymentStatus:orderFlow.paymentStatus(rest)};
};
const china=require('./china');
const {createBot}=require('./bot');
const notices=require('./outbox');

const check=(condition,message,status=400)=>{if(!condition)throw Object.assign(Error(message),{status,public:true})};
const equal=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.length>0&&Buffer.byteLength(a)===Buffer.byteLength(b)&&timingSafeEqual(Buffer.from(a),Buffer.from(b));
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

function makeApp({db,token,adminId,additionalAdminIds=[],privateAdminIds=[],additionalContacts=[],url,secret,bot,health={},rewardMember,requireTelegram=false,landingInfo}){
  const {adminIds,contacts}=require('./admin-access');
  const administrators=adminIds(adminId,additionalAdminIds,privateAdminIds);
  const {read,transact}=db;
  let landing=landingInfo;
  const app=express();
  app.disable('x-powered-by');
  if(process.env.RENDER)app.set('trust proxy',1);
  app.use(require('helmet')({
    referrerPolicy:{policy:'no-referrer'},crossOriginEmbedderPolicy:false,frameguard:false,
    contentSecurityPolicy:{directives:{'frame-ancestors':["'self'",'https://web.telegram.org','https://*.telegram.org'],
      'script-src':["'self'",'https://telegram.org'],'img-src':["'self'",'data:','blob:','https:'],
      'connect-src':["'self'"],'upgrade-insecure-requests':null}}
  }));
  const securityCounts=new Map();
  function recordSecurity(event){securityCounts.set(event,(securityCounts.get(event)||0)+1)}
  if(requireTelegram){
    const timer=setInterval(()=>{
      if(securityCounts.size)console.info('Security request summary',Object.fromEntries(securityCounts));
      securityCounts.clear();
    },60000);timer.unref();
  }
  app.use((req,res,next)=>{
    res.set('Permissions-Policy','geolocation=(), microphone=(), payment=(), usb=()');
    res.set('X-Robots-Tag','noindex, nofollow, noarchive, nosnippet');
    next();
  });
  app.use(require('compression')({filter:(req,res)=>!req.get('x-telegram-init-data')&&require('compression').filter(req,res)}));
  // Authenticate and rate-limit before buffering untrusted request bodies.
  app.use('/api',limited(180),(req,res,next)=>{
    res.set('Cache-Control','private, no-store');
    const data=req.get('x-telegram-init-data');
    req.user=verifyInitData(data,token);
    req.admin=!!req.user&&administrators.includes(String(req.user.id));
    if(data&&!req.user){recordSecurity('invalidSession');return res.status(401).json({error:'Сессия истекла. Откройте магазин заново через Telegram.'});}
    // Owner credentials have a shorter replay window than customer browsing.
    if(req.admin&&Math.floor(Date.now()/1000)-Number(new URLSearchParams(data).get('auth_date'))>3600){
      return res.status(401).json({error:'Сессия администратора истекла. Откройте магазин заново через Telegram.'});
    }
    const publicRead=['/shop','/currency-rates'].includes(req.path.toLowerCase())||/^\/products?\/[^/]+$/i.test(req.path);
    if(!req.user&&(!(req.method==='GET'||req.method==='HEAD')||!publicRead||requireTelegram&&req.path.toLowerCase()!=='/shop')){
      return res.status(401).json({error:'Откройте магазин через бота в Telegram'});
    }
    if(/^\/(?:admin|rewards\/admin)(?:\/|$)/i.test(req.path)&&!req.admin){recordSecurity('deniedAdmin');return res.status(403).json({error:'Только для администраторов'});}
    next();
  });
  const limitedUser=limited(120,60000,true);
  app.use('/api',(req,res,next)=>req.user?limitedUser(req,res,next):next());
  app.use(['/api/admin/china','/api/admin/products','/api/china/:id/correct'],express.json({limit:'4mb',inflate:false}));
  app.use('/api',express.json({limit:'96kb',inflate:false}));
  let activeImages=0;
  async function boundedImage(job){
    check(activeImages<2,'Сервис обработки фото занят. Повторите через минуту.',429);
    activeImages++;
    try{return await job()}finally{activeImages--}
  }
  async function saveImage(data,owner){
    check(Buffer.isBuffer(data)&&data.length>0&&data.length<=32*1024*1024,'Файл не открылся. Отправьте фото через мини-приложение');
    return boundedImage(async()=>{
    // Reject non-image payloads before native libraries inspect them.
    const isImage=data[0]===0xff&&data[1]===0xd8 ||
      data.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')) ||
      data.subarray(0,4).toString()==='RIFF'&&data.subarray(8,12).toString()==='WEBP' ||
      ['GIF87a','GIF89a'].includes(data.subarray(0,6).toString()) ||
      data.subarray(4,8).toString()==='ftyp' ||
      ['49492a00','4d4d002a'].includes(data.subarray(0,4).toString('hex'));
    check(isImage,'Поддерживаются только файлы изображений');
    let bytes;
    try{
      const image=sharp(data,{limitInputPixels:25000000,sequentialRead:true,failOn:'error'});
      const meta=await image.metadata();
      if(!['jpeg','webp','png','gif','heif','tiff'].includes(meta.format))throw Error();
      const bounds=owner?2200:1750;
      bytes=await image.rotate().resize(bounds,bounds,{fit:'inside',withoutEnlargement:true})
        .webp({quality:90}).toBuffer();
    }catch{check(false,'Не удалось открыть фото. Попробуйте сохранить его в JPG или отправить скриншот.')}
    if(owner){
      // Persist quotas across process restarts; shoppers cannot fill the
      // media database with unlimited unreferenced uploads.
      const userId=String(owner).split(':').at(-1),day=new Date().toISOString().slice(0,10);
      await transact(s=>{
        if(s.mediaQuota?.day!==day)s.mediaQuota={day,users:{}};
        const quota=s.mediaQuota.users[userId]??={count:0,bytes:0};
        check(quota.count<120&&quota.bytes+bytes.length<=50*1024*1024,'Дневной лимит фото исчерпан. Попробуйте завтра.',429);
        quota.count++;quota.bytes+=bytes.length;
      });
    }
    return '/media/'+await db.put(bytes,owner);
    });
  }
  async function savePhoto(fileId,userId){
    const base='https://api.telegram.org/';
    const data=await fetch(base+'bot'+token+'/getFile?file_id='+encodeURIComponent(fileId),{signal:AbortSignal.timeout(8000)}).then(r=>r.json());
    const f=data.result;
    check(data.ok && (f.file_size||0)<=20*1024*1024 && /^[\w./-]+$/.test(f.file_path),'Не удалось загрузить фото');
    const res=await fetch(base+'file/bot'+token+'/'+f.file_path,{signal:AbortSignal.timeout(9000)});
    check(res.ok,'Не удалось получить фото');
    const max=20*1024*1024;
    check(Number(res.headers.get('content-length'))<=max||!res.headers.get('content-length'),'Фото слишком большое');
    const parts=[];let size=0;
    for await(const part of res.body){size+=part.byteLength;check(size<=max,'Фото слишком большое');parts.push(part)}
    return saveImage(Buffer.concat(parts),userId);
  }
  const signature=(id,expires)=>createHmac('sha256',secret).update(id+':'+expires).digest('hex');
  function signedChina(request){
    const expires=Date.now()+86400000;
    const view=structuredClone(request);china.migrateOpen(view);
    if(view.status==='cancelled'||view.orderStatus==='cancelled')delete view.paymentDetails;
    return {...view,items:view.items.map(i=>i.photo?({...i,photo:url+i.photo+'?until='+expires+'&auth='+signature(mediaId(i.photo),expires)}):i)};
  }
  app.get('/media/:id',limited(180),async(req,res)=>{
    const id=req.params.id.toLowerCase();
    if(!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id))return res.sendStatus(404);
    const file=await db.get(id);
    const {until,auth}=req.query;
    if(!file || file.owner?.startsWith('receipt:') || (file.owner && !(typeof auth==='string'&&typeof until==='string'&&/^\d{13}$/.test(until)&&Number(until)>Date.now()&&Number(until)<=Date.now()+86400000&&equal(signature(id,until),auth))))return res.sendStatus(404);
    res.set('Cache-Control',file.owner?'private, no-store':'public, max-age=604800, immutable').type('image/webp').send(file.bytes);
  });
  const registerUser=(user,referral)=>transact(s=>register(s,{...user,referral:referral||user.referral}));
  // Enqueue in the same transaction that changes the order/quote. Delivery takes place only after commit.
  const outbox=notices.makeOutbox({db,schedule:!!process.env.RENDER&&!!token,adminId:administrators,send:async(method,data)=>{
    if(method==='reply')return bot.reply(data.userId,data.text);
    const snapshot=await read();
    if(method==='notifyChina'||method==='notifyQuote'){
      const current=snapshot.china.find(r=>r.id===data.id);
      if(!current)return;
      return bot[method](method==='notifyChina'?signedChina(current):current);
    }
    const current=snapshot.orders.find(o=>o.id===data.id);
    if(!current)return;
    if(method==='notifyPaymentClaim'&&current.paid)return;
    if(method==='notifyCancellation'&&!current.cancelRequested&&current.status!=='cancelled')return;
    return bot[method](current);
  }});
  app.locals.outbox=outbox;
  async function notify(method,data,notificationId){
    try{return await outbox.attempt(notificationId||await outbox.enqueue(method,data))}
    catch{console.warn('Telegram delivery deferred:',method);return false}
  }
  const batches=require('./batches').makeBatches({db,register,paymentFor:opts.paymentFor,
    enqueueNotification:(s,r)=>notices.enqueue(s,'notifyChina',r),notify:(r,id)=>notify('notifyChina',r,id)});
  bot??=createBot({token,adminId,additionalAdminIds,privateAdminIds,additionalContacts,url,read,transact,savePhoto,registerUser,getBotName:()=>health.botName,...batches,upsertProduct:shop.upsertProduct});
  app.locals.bot=bot;
  async function sweepReservations(){
    const snapshot=await read();
    if(!snapshot.orders.some(o=>orderFlow.expirable(o,Date.now())))return;
    const expired=await transact(s=>orderFlow.expire(s).map(order=>({order,notificationId:notices.enqueue(s,'notifyStatus',order)})));
    for(const {order,notificationId} of expired)await notify('notifyStatus',order,notificationId);
  }
  // Recover expired holds even when no customer is browsing; wake on read as well.
  const reservationTimer=setInterval(()=>sweepReservations().catch(()=>console.warn('Reservation sweep failed')),60000);
  reservationTimer.unref();
  app.locals.stopReservations=()=>clearInterval(reservationTimer);
  const handled=new Map();
  app.post('/webhook',limited(300),(req,res,next)=>{
    if(!equal(secret,req.get('x-telegram-bot-api-secret-token'))){recordSecurity('deniedWebhook');return res.sendStatus(403);}
    next();
  },express.json({limit:'96kb',inflate:false}),async(req,res)=>{
    const update=req.body;
    if(!Number.isSafeInteger(update?.update_id))return res.sendStatus(400);
    if(!handled.has(update.update_id)){
      if(handled.size>=500)handled.delete(handled.keys().next().value);
      handled.set(update.update_id,bot.handle(update).catch(()=>{console.warn('Telegram update failed');handled.delete(update.update_id);throw Error('Webhook')}));
    }
    await handled.get(update.update_id);
    res.sendStatus(200);
  });
  app.get('/health',limited(60),async(req,res)=>{
    await read();
    res.set('Cache-Control','no-store').json({ok:true,version:require('../package.json').version,revision:process.env.RENDER_GIT_COMMIT?.slice(0,9),database:db.remote?'supabase':'memory',webhook:!!health.webhook});
  });
  const auth=(req,res,next)=>req.user?next():res.status(401).json({error:'Откройте магазин через бота в Telegram'});
  app.get('/api/shop',async(req,res)=>{
    if(requireTelegram&&!req.user){
      const {brand,contact}=landing??=await read().then(({brand,contact})=>({brand,contact}));
      return res.json({telegramRequired:true,brand,contact,contacts:contacts({contact},additionalContacts),botName:health.botName||'shopp66_bot'});
    }
    await sweepReservations();
    const id=String(req.user?.id);
    const record=req.user?await registerUser(req.user):null;
    const client=record?Object.fromEntries(Object.entries(record).filter(([k])=>k!=='notificationWatch')):null;
    const s=await read();
    const {brand,contact,wheel,rates}=s;
    const orders=s.orders.filter(o=>o.userId===id).map(o=>({...publicOrder(o),reviewed:s.reviews.some(r=>r.orderId===o.id),reviewItems:customer.reviewChoices(s,o)}));
    res.json({brand,contact,contacts:contacts({contact},additionalContacts),wheel,rates,chinaPricing:china.priceTerms(s.chinaPricing),client,isAdmin:req.admin,botName:health.botName||'',
      products:customer.catalog(s),orders,paymentOptions:opts.publicOptions(s),
      rewards:rewards.summary(s,id),rewardRules:rewards.config(s),kinds:china.kindLabels,
      china:s.china.filter(r=>r.userId===id).map(signedChina),
      reviews:customer.publicReviews(s)});
  });
  app.get('/api/currency-rates',async(req,res)=>res.json((await read()).rates));
  app.get('/api/products/:category',async(req,res)=>res.json(customer.catalog(await read()).filter(p=>p.category===req.params.category&&(!req.query.subcategory||req.query.subcategory===p.subcategory))));
  app.get('/api/product/:id',async(req,res)=>{
    const p=customer.catalog(await read()).find(p=>p.id===req.params.id);
    check(p,'Товар не найден',404);res.json(p);
  });
  app.use('/api',auth);
  rewards.mount(app,{db,token,adminId,additionalAdminIds,privateAdminIds,additionalContacts,bot,health,...(rewardMember?{member:rewardMember}:{})});
  app.post('/api/account',async(req,res)=>{
    const {favorites,cart}=req.body||{};
    await transact(s=>{
      const c=register(s,req.user);
      const valid=id=>s.products.some(p=>opts.visible(p)&&p.id===id);
      if(favorites){check(Array.isArray(favorites)&&favorites.length<=500,'Проверьте избранное');c.favorites=[...new Set(favorites.filter(id=>s.products.some(p=>p.id===id)))]}
      if(cart){
        check(Array.isArray(cart)&&cart.length<=30,'В корзине допускается до 30 позиций');
        c.cart=cart.filter(v=>valid(v?.id)).map(({id,qty,size='',color='',sample=false})=>{
          check(Number.isInteger(qty)&&qty>0&&qty<=99&&typeof size==='string'&&size.length<=60&&typeof color==='string'&&color.length<=60,'Проверьте позиции');
          return {id,qty,size,color,sample:sample===true};
        });
      }
      notices.track(c,s);
    });
    res.json({ok:true});
  });
  app.post('/api/account/address',limited(12,60000,true),async(req,res)=>{
    const address=await transact(s=>customer.saveAddress(register(s,req.user),req.body?.address,shop));
    res.json({address});
  });
  app.post('/api/orders/:id/repeat',limited(12,60000,true),async(req,res)=>{
    const result=await transact(s=>{const c=register(s,req.user),result=customer.repeatOrder(s,c,{orderId:req.params.id},shop);notices.track(c,s);return result;});
    res.json(result);
  });
  app.post('/api/account/notifications',async(req,res)=>res.json(await transact(s=>notices.setConsent(s,register(s,req.user),req.body))));
  app.post('/api/validate-promocode',limited(12,60000,true),async(req,res)=>res.json(shop.validatePromo(await read(),req.body?.code,req.user.id)));
  app.post('/api/checkout',limited(8,60000,true),async(req,res)=>{
    await sweepReservations();
    const result=await transact(s=>{
      const c=register(s,req.user);
      const r=shop.checkout(s,req.body,req.user);
      if(!r.duplicate){c.cart=[];customer.rememberAddress(c,req.body,r.order,shop);notices.track(c,s);}
      const notificationId=r.duplicate?null:notices.enqueue(s,'notifyOrder',r.order);
      return {...r,notificationId,order:publicOrder(r.order),details:publicOrder(r.order).paymentDetails||''};
    });
    if(!result.duplicate)result.notified=await notify('notifyOrder',result.order,result.notificationId);
    delete result.notificationId;
    res.json(result);
  });
  app.post('/api/orders/:id/cancel',async(req,res)=>{
    const {order,notificationId}=await transact(s=>{const order=opts.customerCancel(s,req.user,req.params.id,req.body);return {order,notificationId:notices.enqueue(s,'notifyCancellation',order)}});
    res.json({order:publicOrder(order),notified:await notify('notifyCancellation',order,notificationId)});
  });
  app.post('/api/support',limited(4,60000,true),async(req,res)=>{
    const text=message(req.body?.text);
    await bot.notifySupport(req.user,text);res.json({ok:true});
  });
  app.post('/api/reviews',async(req,res)=>{
    await transact(s=>customer.createReview(s,register(s,req.user),req.body,message));res.json({ok:true});
  });
  // Bound concurrent buffered uploads as well as native decoding. Release on
  // close, including aborted requests, so a client cannot monopolize slots.
  let activeUploads=0;
  const uploadingUsers=new Set();
  const raw=(req,res,next)=>{
    if(!req.is(['image/*','application/octet-stream']))return next();
    const userId=String(req.user.id);
    if(activeUploads>=3||uploadingUsers.has(userId))return res.status(429).json({error:'Загрузка фото занята. Повторите через минуту.'});
    activeUploads++;uploadingUsers.add(userId);
    res.once('close',()=>{activeUploads--;uploadingUsers.delete(userId)});
    express.raw({type:['image/*','application/octet-stream'],limit:'8mb',inflate:false})(req,res,next);
  };
  app.post('/api/orders/:id/payment-claim',limited(8,60000,true),raw,async(req,res)=>{
    await sweepReservations();
    let receipt;
    if(Buffer.isBuffer(req.body)){
      // Validate before allocating private media; revalidate transactionally below.
      orderFlow.claim(await read(),req.params.id,req.user);
      receipt=mediaId(await saveImage(req.body,'receipt:'+req.params.id+':'+req.user.id));
    }
    const {result,notificationId}=await transact(s=>{const result=orderFlow.claim(s,req.params.id,req.user,receipt);return {result,notificationId:result.duplicate?null:notices.enqueue(s,'notifyPaymentClaim',result.order)};});
    res.json({...result,order:publicOrder(result.order),notified:result.duplicate?true:await notify('notifyPaymentClaim',result.order,notificationId)});
  });
  app.get('/api/orders/:id/receipt',async(req,res)=>{
    const o=(await read()).orders.find(o=>o.id===req.params.id&&(req.admin||o.userId===String(req.user.id)));
    check(o?.receiptId,'Чек не найден',404);
    const file=await db.get(o.receiptId);
    check(file?.owner==='receipt:'+o.id+':'+o.userId,'Чек не найден',404);
    if(req.admin)await transact(s=>audit(s,req.user.id,'order.receipt.view',o.id));
    res.type('image/webp').set('Cache-Control','private, no-store').send(file.bytes);
  });

  app.post('/api/china/media',limited(15,60000,true),raw,async(req,res)=>res.json({url:await saveImage(req.body,req.user.id)}));
  app.post('/api/china/part',limited(20,60000,true),async(req,res)=>{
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
  app.post('/api/china/:id/retry',limited(4,60000,true),async(req,res)=>{
    const result=await batches.retryChina(req.user,req.params.id);
    res.json({...result,request:signedChina(result.request)});
  });
  app.post('/api/china/:id/payment',limited(8,60000,true),async(req,res)=>{
    const {request,notificationId}=await transact(s=>{
      const r=s.china.find(v=>v.id===req.params.id&&v.userId===String(req.user.id));
      check(r,'Заявка не найдена',404);
      check(!r.orderId&&!r.paid&&!['completed','cancelled'].includes(r.status),'Заявка закрыта',409);
      Object.assign(r,opts.paymentFor(s,req.body?.payment,req.body?.paymentOption));
      return {request:r,notificationId:notices.enqueue(s,'notifyChina',r)};
    });
    res.json({request:signedChina(request),notified:await notify('notifyChina',request,notificationId)});
  });
  app.post('/api/china/:id/checkout',limited(8,60000,true),async(req,res)=>{
    const result=await transact(s=>{
      const c=register(s,req.user);
      const r=shop.checkoutChina(s,req.body,req.user,req.params.id);
      if(!r.duplicate)customer.rememberAddress(c,req.body,r.order,shop);
      const notificationId=r.duplicate?null:notices.enqueue(s,'notifyOrder',r.order);
      return {...r,notificationId,order:publicOrder(r.order),details:publicOrder(r.order).paymentDetails||''};
    });
    if(!result.duplicate)result.notified=await notify('notifyOrder',result.order,result.notificationId);
    delete result.notificationId;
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
      Object.assign(r,{status:'cancelled',cancelledAt:now()});
      return {request:r,duplicate:false,notificationId:notices.enqueue(s,'notifyChina',r)};
    });
    if(!result.duplicate)result.notified=await notify('notifyChina',result.request,result.notificationId);
    delete result.notificationId;
    res.json({...result,request:signedChina(result.request)});
  });
  app.use('/api/admin',(req,res,next)=>req.admin?next():res.status(403).json({error:'Только для администраторов'}));
  const adminAssetSignature=until=>createHmac('sha256',secret).update('admin-module-v1:'+until).digest('hex');
  app.get('/api/admin/script',(req,res)=>{
    const until=Date.now()+5*60000;
    res.json({url:'/admin.js?until='+until+'&proof='+adminAssetSignature(until)});
  });
  app.get('/api/admin/backup',limited(2,60000,true),async(req,res)=>{
    check(db.remote,'Резервная копия доступна в постоянном хранилище',409);
    const archive=await db.exportBackup({maxBytes:48*1024*1024});
    await transact(s=>audit(s,req.user.id,'backup.export'));
    res.attachment('shop-backup-'+new Date().toISOString().slice(0,10)+'.shopbackup').type('application/octet-stream').send(archive);
  });
  app.get('/api/admin/notifications',async(req,res)=>res.json(notices.list(await read())));
  app.post('/api/admin/notifications/:id/retry',async(req,res)=>{
    const id=await transact(s=>{const id=notices.retry(s,req.params.id);audit(s,req.user.id,'notifications.retry',id);return id;});
    res.json({ok:true,notified:await outbox.attempt(id)});
  });
  app.get('/api/admin',async(req,res)=>{
    await sweepReservations();
    const snapshot=await read();
    const {brand,contact,wheel,rates,chinaPricing,payments,paymentOptions={card:[],crypto:[]},products,promos,orders,clients,china,reviews,reservationMinutes=60}=snapshot;
    res.json({brand,contact,contacts:contacts({contact},additionalContacts),wheel,rates,chinaPricing:require('./china').priceTerms(chinaPricing),payments,paymentOptions,products:products.map(adminProduct),promos,orders:orders.map(adminOrder),reservationMinutes,clients:clients.map(cleanClient),china:china.map(signedChina),reviews,notifications:notices.list(snapshot)});
  });
  app.post('/api/admin/media',raw,async(req,res)=>res.json({url:await saveImage(req.body)}));
  for(const [name,fn] of Object.entries({products:shop.upsertProduct,promos:shop.upsertPromo,settings:shop.updateSettings}))
    app.post('/api/admin/'+name,async(req,res)=>{const saved=await transact(s=>{
      const result=fn(s,req.body);
      audit(s,req.user.id,name+'.save',name==='products'?result.id:'');
      return name==='products'?adminProduct(result):result;
    });if(name==='settings')landing={brand:saved.brand,contact:saved.contact};res.json(saved);});
  for(const [name,fn] of Object.entries({products:shop.deleteProduct,promos:shop.deletePromo}))
    app.delete('/api/admin/'+name+'/:id',async(req,res)=>res.json(await transact(s=>{
      const result=fn(s,req.params.id);audit(s,req.user.id,name+'.delete',name==='products'?req.params.id:'');return name==='products'?adminProduct(result):result;
    })));
  for(const name of ['orders','china'])app.delete('/api/admin/'+name+'/:id',async(req,res)=>{
    res.json(await transact(s=>{
      const result=opts.erase(s,name,req.params.id,req.body?.confirmed);audit(s,req.user.id,name+'.delete',req.params.id);return result;
    }));
  });
  app.post('/api/admin/orders/:id',async(req,res)=>{
    const {order,notificationId}=await transact(s=>{
      const order=orderFlow.update(s,req.params.id,req.body||{});
      audit(s,req.user.id,'order.status',order.id);
      return {order,notificationId:notices.enqueue(s,'notifyStatus',order)};
    });
    res.json({order:adminOrder(order),notified:await notify('notifyStatus',order,notificationId)});
  });
  app.post('/api/admin/message',async(req,res)=>{
    const {userId,text}=req.body||{};
    check((await read()).clients.some(c=>c.id===String(userId)),'Клиент не найден',404);
    await bot.reply(userId,message(text));res.json({ok:true});
  });
  app.post('/api/admin/china/:id',async(req,res)=>{
    const {r,notificationId}=await transact(s=>{
      const r=s.china.find(r=>r.id===req.params.id);
      check(r&&req.body?.items?.length===r.items.length,'Проверьте заявку');
      check(!r.orderId&&!r.paid&&!['completed','cancelled'].includes(r.status),'Заявка закрыта',409);
      china.migrateOpen(r);
      const items=r.items.map((v,i)=>({...v,cny:req.body.items[i]?.cny,
        ...(r.priceOnly?{}:{kg:req.body.items[i]?.kg??v.kg})}));
      audit(s,req.user.id,'china.confirm',r.id);
      const terms=r.priceOnly?china.priceTerms(r):china.pricing(r);
      const confirmedAt=now();
      Object.assign(r,(r.priceOnly?china.priceQuote:china.quote)(items,r.rate,terms),{status:'confirmed',confirmedAt,
        expiresAt:new Date(Date.parse(confirmedAt)+terms.quoteValidityDays*86400000).toISOString()});
      return {r,notificationId:notices.enqueue(s,'notifyQuote',r)};
    });
    res.json({request:r,notified:await notify('notifyQuote',r,notificationId)});
  });
  app.all('/api/admin/reviews/:id',async(req,res)=>{
    await transact(s=>{
      const i=s.reviews.findIndex(r=>r.id===req.params.id);
      check(i!==-1,'Отзыв не найден',404);
      if(req.method==='DELETE')s.reviews.splice(i,1);
      else{check(req.method==='POST'&&typeof req.body?.approved==='boolean','Проверьте статус');s.reviews[i].approved=req.body.approved}
      audit(s,req.user.id,req.method==='DELETE'?'review.delete':'review.moderate',req.params.id);
    });res.json({ok:true});
  });
  app.use('/api',(req,res)=>res.status(404).json({error:'Метод не найден'}));
  app.get('/admin.js',limited(30),(req,res,next)=>{
    const {until,proof}=req.query;
    if(requireTelegram&&(typeof until!=='string'||!/^\d{13}$/.test(until)||Number(until)<=Date.now()||Number(until)>Date.now()+5*60000||
      !equal(adminAssetSignature(until),proof)))return res.sendStatus(404);
    res.set('Cache-Control','private, no-store').sendFile(path.join(__dirname,'../private/admin.js'));
  });
  app.get('/robots.txt',(req,res)=>res.type('text/plain').send('User-agent: *\nDisallow: /\n'));
  app.use('/assets',express.static(path.join(__dirname,'../public/assets'),{maxAge:'1d'}));
  app.use(express.static(path.join(__dirname,'../public'),{dotfiles:'deny',setHeaders:res=>res.set('Cache-Control','no-cache')}));
  app.use((err,req,res,next)=>{
    if(res.headersSent)return next(err);
    const status=Number(err.status)||500;
    if(status>=500)console.warn('API unavailable',req.method,err.name);
    const error=status===413?'Файл слишком большой':err.type?'Проверьте формат данных':status<500?err.message:'Ошибка сервиса. Попробуйте ещё раз или напишите в поддержку.';
    res.status(status).json({error});
  });
  return app;
}
module.exports={makeApp};

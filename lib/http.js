'use strict';

const {createHmac,randomUUID,timingSafeEqual}=require('node:crypto');
const path=require('node:path');
const express=require('express');
const {rateLimit}=require('express-rate-limit');
const sharp=require('sharp');
const {verifyInitData}=require('./auth');
const shop=require('./shop');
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
  app.use(express.json({limit:'96kb'}));
  async function saveImage(data,owner){
    check(Buffer.isBuffer(data)&&data.length>0&&data.length<=6*1024*1024,'Выберите фото до 6 МБ');
    let bytes;
    try{
      const image=sharp(data,{limitInputPixels:20000000,failOn:'error'});
      const meta=await image.metadata();
      if(!['jpeg','webp','png'].includes(meta.format)||meta.pages>1)throw Error();
      const bounds=owner?1750:1200;
      bytes=await image.rotate().resize(bounds,bounds,{fit:'inside',withoutEnlargement:true})
        .webp({quality:owner?90:82}).toBuffer();
    }catch{check(false,'Нужна фотография JPG, PNG или WebP до 20 мегапикселей')}
    return '/media/'+await db.put(bytes,owner);
  }
  async function savePhoto(fileId,userId){
    const base='https://api.telegram.org/';
    const data=await fetch(base+'bot'+token+'/getFile?file_id='+encodeURIComponent(fileId),{signal:AbortSignal.timeout(8000)}).then(r=>r.json());
    const f=data.result;
    check(data.ok && f.file_size<=6*1024*1024 && /^[\w./-]+$/.test(f.file_path),'Не удалось загрузить фото');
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
  const registerUser=user=>transact(s=>register(s,user));
  // Persist the order before delivery to Telegram. A failed notification remains in the admin inbox.
  async function notify(method,data){
    try{await bot[method](data);return true}
    catch{console.warn('Telegram notification incomplete:',method);return false}
  }
  async function submitChina(user,items){
    const s=await read(),userId=String(user.id);
    check(s.china.filter(r=>r.userId===userId&&Date.now()-Date.parse(r.createdAt)<3600000).length<12,'Лимит заявок за час исчерпан',429);
    const result=await china.estimate(items,async photo=>{
      const file=await db.get(mediaId(photo));
      check(file?.owner===userId,'Загрузите своё фото');
      return file.bytes;
    },s.rates.CNY);
    const request=await transact(s=>{
      const c=register(s,user);
      const entry={...result,id:'CN-'+randomUUID().slice(0,8).toUpperCase(),userId,username:c.username,
        customerNo:c.no,createdAt:now(),status:result.total==null?'pending':'estimated'};
      s.china.unshift(entry);return entry;
    });
    await notify('notifyChina',signedChina(request));
    return request;
  }
  bot??=createBot({token,adminId,url,read,transact,savePhoto,registerUser,submitChina,upsertProduct:shop.upsertProduct});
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
    res.set('Cache-Control','no-store').json({ok:true,version:'2.0.0',revision:process.env.RENDER_GIT_COMMIT?.slice(0,9),database:db.remote?'supabase':'memory',...health});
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
    const orders=s.orders.filter(o=>o.userId===id).map(o=>({...o,reviewed:s.reviews.some(r=>r.orderId===o.id)}));
    res.json({brand,contact,wheel,rates,client,isAdmin:req.admin,botName:health.botName||'',
      products:s.products.filter(p=>p.active),spin:client?shop.currentSpin(s,id):null,orders,
      china:s.china.filter(r=>r.userId===id).map(signedChina),
      reviews:s.reviews.filter(r=>r.approved).map(({name,rating,text,createdAt})=>({name,rating,text,createdAt}))});
  });
  app.get('/api/currency-rates',async(req,res)=>res.json((await read()).rates));
  app.get('/api/products/:category',async(req,res)=>res.json((await read()).products.filter(p=>p.active&&p.category===req.params.category&&(!req.query.subcategory||req.query.subcategory===p.subcategory))));
  app.get('/api/product/:id',async(req,res)=>{
    const p=(await read()).products.find(p=>p.active&&p.id===req.params.id);
    check(p,'Товар не найден',404);res.json(p);
  });
  app.use('/api',auth,limited(120,60000,true));
  app.post('/api/account',async(req,res)=>{
    const {favorites,cart}=req.body||{};
    await transact(s=>{
      const c=register(s,req.user);
      const valid=id=>s.products.some(p=>p.active&&p.id===id);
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
  app.post('/api/spin',limited(5,60000,true),async(req,res)=>res.json(await transact(s=>{
    const spin=shop.spin(s,req.user.id);return {...spin,segments:s.wheel.segments};
  })));
  app.post('/api/validate-promocode',limited(12,60000,true),async(req,res)=>res.json(shop.validatePromo(await read(),req.body?.code,req.user.id)));
  app.post('/api/checkout',limited(8,60000,true),async(req,res)=>{
    const result=await transact(s=>{
      const c=register(s,req.user);
      const r=shop.checkout(s,req.body,req.user);
      if(!r.duplicate)c.cart=[];
      return {...r,details:s.payments[r.order.payment]||''};
    });
    if(!result.duplicate)result.notified=await notify('notifyOrder',result.order);
    res.json(result);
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
  const raw=express.raw({type:['image/jpeg','image/webp','image/png'],limit:'6mb'});
  app.post('/api/china/media',limited(24,3600000,true),raw,async(req,res)=>res.json({url:await saveImage(req.body,req.user.id)}));
  app.post('/api/china',limited(4,60000,true),async(req,res)=>res.json(await submitChina(req.user,req.body?.items)));
  app.use('/api/admin',(req,res,next)=>req.admin?next():res.status(403).json({error:'Только для владельца'}));
  app.get('/api/admin',async(req,res)=>{
    const {brand,contact,wheel,rates,payments,products,promos,orders,clients,china,reviews}=await read();
    res.json({brand,contact,wheel,rates,payments,products,promos,orders,clients:clients.map(cleanClient),china:china.map(signedChina),reviews});
  });
  app.post('/api/admin/media',raw,async(req,res)=>res.json({url:await saveImage(req.body)}));
  for(const [name,fn] of Object.entries({products:shop.upsertProduct,promos:shop.upsertPromo,settings:shop.updateSettings}))
    app.post('/api/admin/'+name,async(req,res)=>res.json(await transact(s=>fn(s,req.body))));
  for(const [name,fn] of Object.entries({products:shop.deleteProduct,promos:shop.deletePromo}))
    app.delete('/api/admin/'+name+'/:id',async(req,res)=>res.json(await transact(s=>fn(s,req.params.id))));
  app.post('/api/admin/orders/:id',async(req,res)=>{
    const order=await transact(s=>{
      const order=shop.updateOrder(s,req.params.id,req.body?.status);
      if(typeof req.body.paid==='boolean')order.paid=req.body.paid;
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

'use strict';

const { randomBytes, randomInt, randomUUID } = require('node:crypto');

const options=require('./options');
const rewards=require('./rewards');
const china=require('./china');
const categories = ['shoes', 'clothes', 'tech', 'perfume'];
const clothing = ['t-shirts', 'longsleeves', 'hoodies', 'sweaters', 'jackets', 'vests', 'pants', 'shorts', 'shirts', 'socks', 'accessories'];
const MAX_OPEN_UNPAID=5;
function checkOpenOrders(state,userId){
  check(state.orders.filter(o=>String(o.userId)===userId&&['new','confirmed'].includes(o.status)&&!o.paid).length<MAX_OPEN_UNPAID,'У вас уже 5 неоплаченных заказов. Завершите или отмените один из них.',429);
}
const statuses = ['new', 'confirmed', 'sent', 'completed', 'cancelled'];

function initialState() {
  return {
    products: [], promos: [], orders: [], spins: {}, drafts: {}, brand: 'Shop', contact: 'bananchick666',
    reservationMinutes: 60, clients: [], china: [], reviews: [], payments: {card:'',crypto:''},paymentOptions:{card:[],crypto:[]},
    wheel: { enabled: true, segments: [5, 0, 10, 0, 5, 0, 10, 0] },
    rates: { USD: 3.25, RUB: 28.5, CNY: 0.5 },chinaPricing:china.priceTerms(),
  };
}

function check(ok, message, status = 400) {
  if (!ok) throw Object.assign(new Error(message), { status });
}

function object(value) {
  check(value && typeof value === 'object' && !Array.isArray(value), 'Проверьте данные формы');
  return value;
}

function text(value, max, label, required = false) {
  if (value == null) value = '';
  check(typeof value === 'string', 'Проверьте поле «' + label + '»');
  const result = value.trim();
  check(!required || result, 'Заполните поле «' + label + '»');
  check(result.length <= max, 'Поле «' + label + '» допускает до ' + max + ' символов');
  check(!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(result), 'Некорректные символы в поле «' + label + '»');
  return result;
}

function flag(value) {
  check(typeof value === 'boolean', 'Проверьте значение переключателя');
  return value;
}

function number(value, min, max, label, decimals = 0) {
  const raw = typeof value === 'string' ? value.trim().replace(',', '.') : value;
  const valid = typeof raw === 'number' || (typeof raw === 'string' && /^\d+(?:\.\d+)?$/.test(raw));
  const result = Number(raw);
  check(valid && Number.isFinite(result) && result >= min && result <= max &&
    Number(result.toFixed(decimals)) === result, 'Проверьте поле «' + label + '»');
  return result;
}

function list(values, max, label, normalize) {
  check(Array.isArray(values) && values.length <= max, 'Проверьте список «' + label + '» (до ' + max + ')');
  return [...new Set(values.map(value => normalize(value)))];
}

function image(value) {
  const src = text(value, 2048, 'Фото', true);
  if (/^\/assets\/catalog\/\d+-\d+\.webp$/.test(src)) return src;
  if (/^\/media\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(src)) return src;
  check(/^https:\/\//i.test(src) && !/[\s\\]/.test(src) && URL.canParse(src), 'Укажите ссылку HTTPS на фото');
  const url = new URL(src);
  check(!url.username && !url.password, 'Ссылка на фото не должна содержать пароль');
  return url.href;
}

function stockFor(product,size='',color=''){
  return Array.isArray(product.variantStock)?(product.variantStock.find(v=>v.size===size&&v.color===color)?.stock??0):product.stock;
}
function variantRows(data,product){
  if(data.variantStock==null)return null;
  const rows=list(data.variantStock,1600,'Остатки вариантов',v=>object(v));
  const keys=new Set();
  check(rows.length===Math.max(1,product.sizes.length)*Math.max(1,product.colors.length),'Укажите остаток каждой комбинации');
  return rows.map(v=>{
    const size=option(v.size,product.sizes,'Размер'),color=option(v.color,product.colors,'Цвет');
    const key=JSON.stringify([size,color]);check(!keys.has(key),'Вариант уже добавлен');keys.add(key);
    return {size,color,stock:number(v.stock,0,999999,'Остаток варианта')};
  });
}
function sizeChart(value) {
  check(Array.isArray(value)&&value.length<=41, 'Таблица размеров: максимум 40 размеров');
  if(!value.length)return [];
  check(value.length>=2&&Array.isArray(value[0])&&value[0].length>=2&&value[0].length<=6, 'Таблица размеров: от 2 до 6 столбцов, заголовок и строки');
  const columns=value[0].length;
  return value.map(row=>{
    check(Array.isArray(row)&&row.length===columns, 'В каждой строке таблицы размеров должно быть одинаковое число столбцов');
    return row.map(cell=>text(cell,80,'Таблица размеров',true));
  });
}

function upsertProduct(state, body) {
  object(body);
  const old = body.id ? state.products.find(p => p.id === body.id) : null;
  check(!body.id || old, 'Товар не найден', 404);
  const data = { active: true, sizes: [], colors: [], images: [], ...old, ...body };
  const category = data.category;
  check(categories.includes(category), 'Выберите категорию');
  const subcategory = text(data.subcategory, 32, 'Подкатегория');
  check(!subcategory || (category === 'clothes' && clothing.includes(subcategory)), 'Проверьте подкатегорию одежды');
  const product = {
    id: old?.id || randomUUID(), category, subcategory,
    name: text(data.name, 120, 'Название', true),
    brand: text(data.brand, 80, 'Бренд'),
    description: text(data.description, 2500, 'Описание'),
    price: number(data.price, 0.01, 1000000, 'Цена', 2),
    sizes: list(data.sizes, 40, 'Размеры', v => text(v, 60, 'Размер', true)),
    colors: list(data.colors, 40, 'Цвета', v => text(v, 60, 'Цвет', true)),
    images: list(data.images, Number.MAX_SAFE_INTEGER, 'Фотографии', image),
    active: flag(data.active), preorder: flag(data.preorder ?? false),
    stock: data.variantStock!=null||data.stock == null || data.stock === '' ? null : number(data.stock, 0, 999999, 'Остаток'),
  };
  const variants=variantRows(data,product);
  if(variants){product.variantStock=variants;product.stock=variants.reduce((sum,v)=>sum+v.stock,0);}
  if(old){
    const reserved=state.orders.filter(o=>['new','confirmed','sent'].includes(o.status)).flatMap(o=>o.items||[]).filter(i=>i.id===old.id&&i.reserved);
    check(!reserved.some(i=>!!i.variantReserved!==!!variants || (variants&&!variants.some(v=>v.size===i.size&&v.color===i.color))),
      'Нельзя менять тип остатков или удалить зарезервированный вариант до обработки заказа',409);
  }
  if(data.sizeChart!==undefined) {
    const chart=sizeChart(data.sizeChart);
    if(chart.length)product.sizeChart=chart;
  }
  if (data.samplePrice != null && data.samplePrice !== '') {
    check(category === 'perfume', 'Цена отливанта доступна только для духов');
    product.samplePrice = number(data.samplePrice, 0.01, 1000000, 'Цена отливанта', 2);
  }
  // Legacy accounting values are retained on ordinary edits but never accepted from new input or returned by the API.
  for(const key of ['unitCost','sampleUnitCost'])if(old&&Object.hasOwn(old,key))product[key]=old[key];
  if (old) state.products[state.products.indexOf(old)] = product;
  else state.products.unshift(product);
  return product;
}

function deleteProduct(state, id) {
  const index = state.products.findIndex(p => p.id === id);
  check(index !== -1, 'Товар не найден', 404);
  check(!state.orders.some(o=>['new','confirmed','sent'].includes(o.status)&&o.items?.some(i=>i.id===id&&i.reserved)),'Товар зарезервирован в активном заказе. Можно скрыть карточку, но не удалять.',409);
  return state.products.splice(index, 1)[0];
}

function normalizeCode(value) {
  return text(value, 32, 'Промокод').toUpperCase();
}

function upsertPromo(state, body) {
  object(body);
  const code = normalizeCode(body.code);
  check(/^[A-ZА-ЯЁ0-9_-]{3,32}$/.test(code), 'Введите от 3 до 32 букв, цифр, дефисов или подчёркиваний');
  check(!code.startsWith('WHEEL-'), 'Префикс WHEEL- зарезервирован для колеса');
  const old = state.promos.find(p => p.code === code);
  const data = { active: true, ...old, ...body };
  const expires = text(data.expires, 10, 'Срок действия');
  if (expires) {
    const date = Date.parse(expires);
    check(/^\d{4}-\d{2}-\d{2}$/.test(expires) && Number.isFinite(date) &&
      new Date(date).toISOString().slice(0, 10) === expires, 'Проверьте дату окончания действия');
  }
  const promo = {
    code, expires, active: flag(data.active), used: old?.used || 0, generation:old?.generation||randomUUID(),
    discount: number(data.discount, 1, 100, 'Скидка'),
    limit: data.limit == null || data.limit === '' ? null : number(data.limit, 1, 1000000, 'Лимит применений'),
  };
  if (old) state.promos[state.promos.indexOf(old)] = promo;
  else state.promos.unshift(promo);
  return promo;
}

function deletePromo(state, raw) {
  const code = normalizeCode(raw);
  const index = state.promos.findIndex(p => p.code === code);
  check(index !== -1, 'Промокод не найден', 404);
  return state.promos.splice(index, 1)[0];
}

function updateSettings(state, body) {
  object(body);
  const brand = text(body.brand === undefined ? state.brand : body.brand, 60, 'Название магазина', true);
  const rates = { ...state.rates, ...object(body.rates === undefined ? {} : body.rates) };
  const wheel = { ...state.wheel, ...object(body.wheel === undefined ? {} : body.wheel) };
  check(Array.isArray(wheel.segments) && wheel.segments.length >= 2 && wheel.segments.length <= 16,
    'Колесо должно содержать от 2 до 16 секторов');
  const contact = text(body.contact ?? state.contact, 33, 'Контакт', true).replace(/^@/,'');
  check(/^[A-Za-z][A-Za-z0-9_]{3,31}$/.test(contact),'Проверьте имя пользователя Telegram');
  const payments = {...state.payments,...object(body.payments ?? {})};
  const next = {
    brand, contact,
    reservationMinutes:number(body.reservationMinutes??state.reservationMinutes??60,5,10080,'Срок резерва (минуты)'),
    chinaPricing:china.priceTerms({...state.chinaPricing,...object(body.chinaPricing??{})}),
    paymentOptions: options.cleanOptions(body.paymentOptions??state.paymentOptions),
    payments: {card:text(payments.card,1200,'Карта или ЕРИП'),crypto:text(payments.crypto,1200,'Кошельки')},
    rates: {
      CNY: number(rates.CNY, 0.000001, 1000, 'Курс CNY', 6),
      USD: number(rates.USD, 0.000001, 1000000, 'Курс USD', 6),
      RUB: number(rates.RUB, 0.000001, 1000000, 'Курс RUB', 6),
    },
    wheel: {
      enabled: flag(wheel.enabled),
      segments: wheel.segments.map(value => number(value, 0, 100, 'Скидка сектора')),
    },
  };
  Object.assign(state, next);
  return next;
}

// Minsk has observed UTC+3 without seasonal changes since 2011.
const minskOffset = 3 * 60 * 60 * 1000;
const dayMs = 24 * 60 * 60 * 1000;
function nextMidnight(now) {
  return (Math.floor((now + minskOffset) / dayMs) + 1) * dayMs - minskOffset;
}

function currentSpin(state, userId, now = Date.now()) {
  const result = state.spins[String(userId)];
  return result?.nextAt === nextMidnight(now) ? result : null;
}

function spin(state, userId, now = Date.now()) {
  check(/^[1-9]\d{0,15}$/.test(String(userId)), 'Откройте магазин в Telegram', 401);
  check(state.wheel.enabled, 'Колесо временно отключено', 409);
  check(!currentSpin(state, userId, now), 'Сегодня вы уже крутили колесо', 409);
  const index = randomInt(state.wheel.segments.length);
  const discount = state.wheel.segments[index];
  const code = discount ? 'WHEEL-' + randomBytes(8).toString('hex').toUpperCase() : '';
  const nextAt = nextMidnight(now);
  // Expired results cannot be redeemed or used to limit today's attempts.
  for (const [id, result] of Object.entries(state.spins)) {
    if (result.nextAt < nextAt) delete state.spins[id];
  }
  const result = { index, discount, code, nextAt, used: false };
  state.spins[String(userId)] = result;
  return result;
}

function availablePromo(state, code, userId, now) {
  if(code.startsWith('WHEEL-R'))return rewards.coupon(state,userId,code,now);
  if (code.startsWith('WHEEL-')) {
    const award = currentSpin(state, userId, now);
    return award && !award.used && award.code === code ? award : null;
  }
  const promo = state.promos.find(item => item.code === code);
  if (!promo?.active || (promo.limit != null && promo.used >= promo.limit)) return null;
  const today = new Date(now + minskOffset).toISOString().slice(0, 10);
  return !promo.expires || promo.expires >= today ? promo : null;
}

function validatePromo(state, code, userId, now = Date.now()) {
  const promo = availablePromo(state, normalizeCode(code), userId, now);
  return { valid: !!promo, discount: promo?.discount || 0, ...(promo?.kind==='gift'?{kind:'gift',amount:promo.amount}:{}),...(promo?.expiresAt!=null?{expiresAt:promo.expiresAt}:{}) };
}

function option(value, options, label) {
  const selected = text(value, 60, label);
  check(options.length ? options.includes(selected) : !selected, 'Проверьте вариант «' + label + '»', 409);
  return selected;
}

function deliveryFields(body) {
  const delivery = body.delivery;
  check(['pickup', 'delivery'].includes(delivery), 'Выберите способ получения');
  const shipping = delivery === 'delivery';
  const phone = text(body.phone, 32, 'Телефон', shipping);
  if (phone) {
    check(/^\+?[\d\s()-]+$/.test(phone) && /^\d{7,15}$/.test(phone.replace(/\D/g, '')), 'Проверьте номер телефона');
  }
  return {
    delivery, phone,
    firstName: text(body.firstName, 80, 'Имя', shipping),
    lastName: text(body.lastName, 80, 'Фамилия', shipping),
    middleName: text(body.middleName, 80, 'Отчество'),
    europostAddress: text(body.europostAddress, 300, 'Отделение Европочты', shipping),
  };
}

// The caller commits stock, redemption and the order in one locked storage transaction.
function checkout(state, body, user, now = Date.now()) {
  object(body);
  const userId = String(user?.id);
  check(/^[1-9]\d{0,15}$/.test(userId), 'Откройте магазин в Telegram', 401);
  const requestId = text(body.requestId, 128, 'Номер запроса');
  check(/^[A-Za-z0-9_.:-]{8,128}$/.test(requestId), 'Не удалось определить номер запроса');
  check(!state.deletedRequests?.includes(userId+':'+requestId),'Этот заказ удалён. Начните новый заказ',409);
  const duplicate = state.orders.find(o => String(o.userId) === userId && o.requestId === requestId);
  if (duplicate) return { order: duplicate, duplicate: true };
  checkOpenOrders(state,userId);

  const delivery = deliveryFields(body);
  const pay=options.paymentFor(state,body.payment??'cash',body.paymentOption);
  const payment=pay.payment;
  check(['cash','card','crypto'].includes(payment),'Выберите способ оплаты');
  const code = normalizeCode(body.code);
  const promo = code ? availablePromo(state, code, userId, now) : null;
  check(!code || promo, 'Промокод недействителен или уже использован', 409);
  const discount = promo?.discount || 0;
  check(Array.isArray(body.items) && body.items.length >= 1 && body.items.length <= 30, 'Выберите от 1 до 30 позиций');
  const reserved = new Map();
  let subtotalCents = 0;
  const items = body.items.map(row => {
    object(row);
    const p = state.products.find(item => item.id === row.id);
    check(p?.active, 'Один из товаров больше недоступен', 409);
    const qty = number(row.qty === undefined ? 1 : row.qty, 1, 99, 'Количество');
    const sample = row.sample === undefined ? false : flag(row.sample);
    check(!sample || (p.category === 'perfume' && p.samplePrice), 'Отливант недоступен', 409);
    const size = option(row.size, p.sizes, 'Размер');
    const color = option(row.color, p.colors, 'Цвет');
    const variant=Array.isArray(p.variantStock)?p.variantStock.find(v=>v.size===size&&v.color===color):null;
    const stock=stockFor(p,size,color),slot=variant||p;
    const preorder=stock===0&&p.preorder;
    if(stock!=null&&!preorder){
      const totalQty=(reserved.get(slot)?.qty||0)+qty;
      check(totalQty<=stock,'Недостаточно товара «'+p.name+'» выбранного варианта',409);
      reserved.set(slot,{product:p,qty:totalQty});
    }
    const price = sample ? p.samplePrice : p.price;
    subtotalCents += Math.round(price * 100) * qty;
    return { id: p.id, name: p.name, productImage:p.images?.[0]||'',productCategory:p.category, price, size, color, sample, qty, preorder, reserved: stock != null && !preorder, ...(variant?{variantReserved:true}:{}) };
  });

  const {total,bonusSpent,giftDiscount}=rewards.redeem(state,userId,items,subtotalCents,discount,promo,body.bonusSpent??0);
  if (body.expectedTotal !== undefined) {
    check(body.expectedTotal === total, 'Сумма изменилась. Обновите корзину и проверьте заказ', 409);
  }
  const order = {
    id: randomBytes(6).toString('hex').toUpperCase(), userId, username: user.username || '',
    items, total, discount, discountAmount:Math.max(0,subtotalCents-Math.round(total*100)-Math.round(bonusSpent*100)-Math.round(giftDiscount*100))/100,code, ...pay, rewardsVersion:1,bonusSpent,giftDiscount,paid:false, preorder:items.some(i=>i.preorder),
    customerNo:state.clients.find(c=>c.id===userId)?.no, ...delivery, status: 'new', createdAt: new Date(now).toISOString(), requestId,
  };
  if(total>0&&reserved.size){
    if(payment!=='cash')order.reserveUntil=new Date(now+(state.reservationMinutes??60)*60000).toISOString();
    else order.cashHoldUntil=new Date(now+Math.max(1440,state.reservationMinutes??60)*60000).toISOString();
  }
  for(const [slot,{product,qty}] of reserved){
    slot.stock-=qty;if(slot!==product)product.stock-=qty;
  }
  if (promo) {
    if (code.startsWith('WHEEL-')) promo.used = true;
    else{promo.generation??=randomUUID();order.promoGeneration=promo.generation;promo.used++;}
  }
  state.orders.unshift(order);
  return { order, duplicate: false };
}

// Convert an owner-confirmed quote to a single order. No catalog stock is
// reserved: these are separately sourced goods. Prices and shipping come
// exclusively from the immutable, server-approved quote.
function checkoutChina(state, body, user, quoteId, now = Date.now()) {
  object(body);
  const userId = String(user?.id);
  const quote = state.china.find(r => r.id === quoteId && r.userId === userId);
  check(quote, 'Заявка не найдена', 404);
  if (quote.orderId) {
    const order = state.orders.find(o => o.id === quote.orderId && o.userId === userId);
    check(order, 'Заказ был удалён. Обратитесь в поддержку.', 409);
    return {order, duplicate:true};
  }
  checkOpenOrders(state,userId);
  check(quote.status === 'confirmed' && !quote.paid && Number.isFinite(quote.total) && quote.total > 0,
    'Дождитесь подтверждения суммы менеджером', 409);
  check(!china.isExpired(quote,now),'Срок расчёта истёк. Попросите менеджера обновить его.',409);
  check(body.expectedTotal === quote.total, 'Расчёт изменился. Обновите заявку и подтвердите сумму заново.', 409);
  const delivery = deliveryFields(body);
  const pay = options.paymentFor(state, body.payment ?? quote.payment ?? 'cash', body.paymentOption ?? quote.paymentOption);
  // Allocate the already-rounded goods total by cumulative price; the item
  // kopeks add up exactly to the amount shown in the approved quote.
  let running = 0, allocated = 0;
  const items = quote.items.map((row,i)=>{
    const qty=row.qty??1;
    running += Math.round(row.cny*100)*qty;
    const cumulative = Number((BigInt(running)*BigInt(Math.round(quote.rate*1e6))+500000n)/1000000n);
    const lineCents = i===quote.items.length-1 ? Math.round(quote.goods*100)-allocated : cumulative-allocated;
    allocated += lineCents;
    const price=Math.round(lineCents/qty)/100;
    return {id:'china:'+quote.id+':'+i,name:'Товар из Китая №'+(i+1),price,qty,lineTotal:lineCents/100,url:row.url,
      ...(quote.priceOnly?{}:{kg:row.kg}),cny:row.cny,preorder:true,reserved:false,size:row.size||'',color:row.color||'',comment:row.comment||'',sample:false};
  });
  const order = {id:randomBytes(6).toString('hex').toUpperCase(),userId,username:user.username||quote.username||'',
    customerNo:quote.customerNo,items,source:'china',chinaId:quote.id,goods:quote.goods,
    ...(quote.priceOnly?{priceOnly:true,pricingMode:'price-only'}:{shipping:quote.shipping,commission:quote.commission||0,shippingPerKg:quote.shippingPerKg??20,commissionPercent:quote.commissionPercent??0,kg:quote.kg}),rate:quote.rate,cny:quote.cny,total:quote.total,discount:0,code:'',bonusSpent:0,giftDiscount:0,
    ...pay,...delivery,rewardsVersion:1,paid:false,preorder:true,status:'new',createdAt:new Date(now).toISOString(),
    requestId:'china:'+quote.id};
  state.orders.unshift(order);
  Object.assign(quote,{orderId:order.id,orderStatus:order.status,paid:false,...pay});
  return {order,duplicate:false};
}

function syncChinaOrder(state, order) {
  if(!order.chinaId)return;
  const quote=state.china.find(r=>r.id===order.chinaId && r.orderId===order.id);
  if(quote)Object.assign(quote,{orderStatus:order.status,paid:!!order.paid,cancelRequested:!!order.cancelRequested});
}

function updateOrder(state, id, status, now=Date.now()) {
  check(statuses.includes(status), 'Неизвестный статус заказа');
  const order = state.orders.find(o => o.id === id);
  check(order, 'Заказ не найден', 404);
  if (order.status === status) return order;
  check(order.status !== 'cancelled', 'Отменённый заказ уже возвращён на склад', 409);
  if (status === 'cancelled') {
    // Release an unused promo reservation once, not a coupon belonging to
    // a paid order or to a later re-created promotion with the same code.
    if(!order.paid&&['new','confirmed'].includes(order.status)&&order.code&&!order.code.startsWith('WHEEL-R')){
      if(order.code.startsWith('WHEEL-')){
        const award=currentSpin(state,order.userId,now);
        if(award?.code===order.code)award.used=false;
      }else{
        const promo=state.promos.find(p=>p.code===order.code&&p.generation===order.promoGeneration);
        if(promo?.used>0)promo.used--;
      }
    }
    for (const item of order.items) {
      const product = state.products.find(p => p.id === item.id);
      if(item.reserved&&product?.stock!=null){
        if(product.variantStock){
          const variant=product.variantStock.find(v=>v.size===item.size&&v.color===item.color);
          check(variant,'Зарезервированный вариант больше не существует',409);variant.stock+=item.qty;
        }
        product.stock+=item.qty;
      }
    }
  }
  order.status = status;
  if(status==='completed')order.completedAt=new Date().toISOString();
  else delete order.completedAt;
  if(status==='cancelled')order.cancelRequested=false;
  syncChinaOrder(state,order);
  return order;
}

module.exports = {
  initialState, stockFor, upsertProduct, deleteProduct, upsertPromo, deletePromo, updateSettings,
  currentSpin, spin, validatePromo, checkout, checkoutChina, syncChinaOrder, updateOrder, deliveryFields,
};

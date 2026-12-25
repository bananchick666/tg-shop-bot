'use strict';

const { isIP } = require('node:net');
const sharp = require('sharp');
const {productPage,productUrl}=require('./price-links');

const DEFAULT_PRICING = Object.freeze({shippingPerKg:20,commissionPercent:0,quoteValidityDays:3});
const MAX_QTY = 99;
function nonNegative(value,max,places,label){
  if(typeof value==='string'&&/^\d+(?:[.,]\d+)?$/.test(value.trim()))value=Number(value.trim().replace(',','.'));
  check(typeof value==='number'&&Number.isFinite(value)&&value>=0&&value<=max&&Number(value.toFixed(places))===value,label);
  return value;
}
function pricing(value={}){
  return {
    shippingPerKg:nonNegative(value.shippingPerKg??DEFAULT_PRICING.shippingPerKg,100000,2,'Проверьте тариф доставки из Китая'),
    commissionPercent:nonNegative(value.commissionPercent??DEFAULT_PRICING.commissionPercent,100,2,'Проверьте комиссию магазина (0–100%)'),
    quoteValidityDays:number(value.quoteValidityDays??DEFAULT_PRICING.quoteValidityDays,30,0,'Срок подтверждённого расчёта — от 1 до 30 дней'),
  };
}
function itemOptions(item){
  const out={};
  if(item.qty!==undefined)out.qty=number(item.qty,MAX_QTY,0,'Количество — от 1 до 99');
  for(const [key,max,label] of [['size',60,'Размер'],['color',60,'Цвет'],['comment',250,'Комментарий']]){
    if(item[key]===undefined)continue;
    check(typeof item[key]==='string'&&item[key].length<=max&&!/[\u0000-\u001f\u007f]/.test(item[key]),label+' — не более '+max+' символов');
    out[key]=item[key].trim();
  }
  return out;
}
const isExpired=(request,now=Date.now())=>Number.isFinite(Date.parse(request.expiresAt))&&Date.parse(request.expiresAt)<=now;
const PHOTO = /^\/media\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

function check(ok, message) {
  if (!ok) throw Object.assign(new Error(message), { status: 400 });
}

function number(value, max, places, label) {
  if (typeof value === 'string') {
    value = value.trim().replace(',', '.');
    check(/^\d+(?:\.\d+)?$/.test(value), label);
    value = Number(value);
  }
  check(Number.isFinite(value) && value > 0 && value <= max &&
    Number(value.toFixed(places)) === value, label);
  return value;
}

function inputs(items, rate) {
  check(Array.isArray(items) && items.length >= 1,
    'Добавьте хотя бы один товар. Для каждого нужны ссылка и фото.');
  rate = number(rate, 1000, 6, 'Проверьте курс юаня');
  const rows = items.map(item => {
    const link = typeof item?.url === 'string' ? item.url.trim() : '';
    check(link.length <= 2048 && /^https:\/\//i.test(link) && !/[\s\\]/.test(link) &&
      URL.canParse(link), 'Укажите ссылку HTTPS на товар');
    const url = new URL(link);
    const host = url.hostname.replace(/\.$/, '');
    // Keep the owner’s original link. Only canonical product URLs can be fetched.
    check(!url.username && !url.password && host.includes('.') && !isIP(host) &&
      !/\.(?:local|localhost|internal)$/i.test(host), 'Нужна публичная ссылка на товар');
    check(typeof item.photo === 'string' && PHOTO.test(item.photo), 'Прикрепите фото каждого товара');
    return { url: url.href, photo: item.photo, ...itemOptions(item) };
  });
  return { rows, rate };
}

// Price-only mode introduced in 2.2.3. The legacy weight functions below
// are retained exclusively for already approved historical quotations.
function priceTerms(value={}){
  return {quoteValidityDays:number(value.quoteValidityDays??3,30,0,'Срок подтверждённого расчёта — от 1 до 30 дней')};
}
function priceInputs(items,rate){
  check(Array.isArray(items)&&items.length>0,'Добавьте товар: фото или ссылка');
  rate=number(rate,1000,6,'Проверьте курс юаня');
  const rows=items.map(item=>{
    check(item&&typeof item==='object','Добавьте товар: фото или ссылка');
    const link=typeof item.url==='string'?item.url.trim():'';
    const photo=typeof item.photo==='string'?item.photo.trim():'';
    check(link||photo,'Добавьте фото или ссылку на товар');
    let url='';
    if(link){
      check(link.length<=2048&&/^https:\/\//i.test(link)&&!/[\s\\]/.test(link)&&URL.canParse(link),'Укажите ссылку HTTPS на товар');
      const u=new URL(link),host=u.hostname.replace(/\.$/,'');
      check(!u.username&&!u.password&&host.includes('.')&&!isIP(host)&&! /\.(?:local|localhost|internal)$/i.test(host),'Нужна публичная ссылка на товар');
      url=u.href;
    }
    check(!photo||PHOTO.test(photo),'Прикрепите своё фото товара');
    return {...(url?{url}:{}),...(photo?{photo}:{}),...itemOptions(item)};
  });
  return {rows,rate};
}
function priceTotals(items,rate,terms){
  const fen=items.some(i=>i.cny==null)?null:items.reduce((sum,i)=>sum+Math.round(i.cny*100)*(i.qty??1),0);
  check(fen==null||Number.isSafeInteger(fen),'Заявка слишком большая');
  const kopeks=fen==null?null:Number((BigInt(fen)*BigInt(Math.round(rate*1e6))+500000n)/1000000n);
  check(kopeks==null||Number.isSafeInteger(kopeks),'Заявка слишком большая');
  const goods=kopeks==null?null:kopeks/100;
  return {priceOnly:true,pricingMode:'price-only',items,rate,...priceTerms(terms),cny:fen==null?null:fen/100,goods,total:goods};
}
function itemPriceOnly(item){
  const {kg,kind,weightSource,...rest}=item;
  return rest;
}
function migrateOpen(request){
  if(!request||request.priceOnly||request.orderId||request.paid||!['pending','estimated'].includes(request.status))return false;
  const items=request.items.map(itemPriceOnly);
  for(const key of ['kg','shipping','shippingPerKg','commission','commissionPercent','retryCursor'])delete request[key];
  const next=priceTotals(items,request.rate,request);
  Object.assign(request,next,{status:next.total==null?'pending':'estimated'});
  return true;
}
function migratePriceOnly(s){
  for(const request of s.china||[])migrateOpen(request);
  for(const draft of Object.values(s.chinaBatches||{}))if(!draft.priceOnly){
    draft.items=draft.items.map(itemPriceOnly);
    for(const key of ['kg','shipping','shippingPerKg','commission','commissionPercent'])delete draft[key];
    Object.assign(draft,{priceOnly:true,pricingMode:'price-only',...priceTerms(draft)});
  }
  s.chinaPricing=priceTerms(s.chinaPricing);
}
function priceQuote(items,rate,terms){
  const validated=priceInputs(items,rate);
  const rows=validated.rows.map((row,i)=>({...row,cny:number(items[i].cny,1000000,2,'Проверьте цену в юанях за 1 шт.'),priceSource:'admin'}));
  return priceTotals(rows,validated.rate,terms);
}
function priceCorrect(request,corrections){
  check(Array.isArray(corrections)&&corrections.length>0&&corrections.length<=request.items.length,'Укажите позиции для уточнения');
  const rows=request.items.slice(),changed=new Set();
  for(const entry of corrections){
    const i=entry?.index;
    check(Number.isSafeInteger(i)&&i>=0&&i<rows.length&&!changed.has(i),'Проверьте номер позиции');
    changed.add(i);
    const old=rows[i],item={...old},opts=itemOptions(entry);
    check(entry.cny!=null&&entry.cny!==''||Object.keys(opts).length,'Укажите цену или характеристики товара');
    Object.assign(item,opts);
    if(entry.cny!=null&&entry.cny!==''){
      const cny=number(entry.cny,1000000,2,'Введите точную цену в юанях за 1 шт.');
      if(cny!==old.cny){item.cny=cny;item.priceSource='customer';}
    }
    if(JSON.stringify(item)!==JSON.stringify(old))rows[i]=item;
  }
  const next=priceTotals(rows,request.rate,request);
  return {...next,status:next.total==null?'pending':'estimated'};
}

// Internal aggregator for previously validated OCR batches or owner quotes.
function totals(items, rate, terms) {
  // Prices and weight are PER UNIT. Compute in fen/grams/kopeks; round once
  // across the complete shipment, irrespective of how it was uploaded.
  const config=pricing(terms);
  const grams = items.reduce((sum, i) => sum + Math.round(i.kg * 1000)*(i.qty??1), 0);
  check(Number.isSafeInteger(grams),'Заявка слишком большая');
  const shipping = Number((BigInt(grams)*BigInt(Math.round(config.shippingPerKg*100))+500n)/1000n);
  const fen = items.some(i => i.cny == null) ? null :
    items.reduce((sum, i) => sum + Math.round(i.cny * 100)*(i.qty??1), 0);
  check(Number.isSafeInteger(grams) && Number.isSafeInteger(shipping) && (fen==null || Number.isSafeInteger(fen)), 'Заявка слишком большая');
  const goods = fen == null ? null : Number(
    (BigInt(fen) * BigInt(Math.round(rate * 1e6)) + 500000n) / 1000000n);
  check(goods==null||Number.isSafeInteger(goods),'Заявка слишком большая');
  const commission=goods==null?null:Number((BigInt(goods)*BigInt(Math.round(config.commissionPercent*100))+5000n)/10000n);
  check(goods==null || Number.isSafeInteger(goods+commission+shipping),'Заявка слишком большая');
  return {
    items, rate, cny: fen == null ? null : fen / 100, kg: grams / 1000,
    goods: goods == null ? null : goods / 100, shipping: shipping / 100,
    ...(terms===undefined?{}:{...config,commission:commission==null?null:commission/100}),
    total: goods == null ? null : (goods + shipping + commission) / 100,
  };
}

// Prices/weights supplied by a browser are accepted only in the authenticated admin flow.
function quote(items, rate, terms) {
  const validated = inputs(items, rate);
  const rows = validated.rows.map((item, index) => ({
    ...item, cny: number(items[index].cny, 1000000, 2, 'Проверьте цену в юанях за 1 шт.'),
    kg: number(items[index].kg, 1000, 3, 'Проверьте вес в кг за 1 шт.'),
    ...(items[index].kind?{kind:items[index].kind}:{}),
  }));
  return totals(rows, validated.rate, terms);
}

const kindLabels = Object.freeze({
  outerwear:'Верхняя одежда', shoes:'Обувь', hoodie:'Худи / джинсы',
  bag:'Сумка / рюкзак', light:'Футболка / шорты', perfume:'Духи',
  tech:'Техника', small:'Мелкий аксессуар', underwear:'Бельё / носки', other:'Другое',
});
const weights = {
  outerwear:1.4, shoes:1.1, hoodie:0.75, bag:0.65, light:0.3,
  perfume:0.45, tech:0.45, small:0.15, underwear:0.15, other:0.5,
};
const patterns = [
  ['underwear', /\b(?:underwear|boxer[ -]briefs?|boxer[ -]shorts?|swimming[ -]trunks|bathing[ -]trunks|briefs?|underpants|lingerie|bikini)\b|трус[ыо]|нижнее бель[её]|内裤|内衣|平角裤|三角裤|男士内裤|泳裤/i],
  ['small', /\b(?:socks?|earbuds?|rings?|bracelets?|phone[ -]cases?|watch[ -]bands?|cables?|earrings?|necklaces?)\b|носк[иаов]|чехол|футляр|серьги|кабел[ья]|袜子|手链|手机壳|耳塞|蓝牙耳机|项链|耳夹|耳钉|数据线/i],
  ['outerwear', /\b(?:boots?|coats?|parkas?|puffers?|down[ -]jackets?)\b|пуховик|пальто|парка|сапог|靴|羽绒服|棉衣|大衣|厚外套/i],
  ['shoes', /\b(?:shoes?|sneakers?|trainers?|loafers?|sneakerheads?)\b|обувь|кроссов[ко]|кеды|туфли|鞋|板鞋|运动鞋/i],
  ['hoodie', /\b(?:hoodies?|sweatshirts?|sweaters?|jeans|trousers|pullovers?|jackets?|pants)\b|толстовк|джинс|свитер|худи|брюк|куртк|卫衣|针织衫|毛衣|牛仔裤|长裤|夹克/i],
  ['bag', /\b(?:backpacks?|handbags?|waistbags?|bags?|purses?)\b|сумк|рюкзак|背包|手提包|双肩包|挎包/i],
  ['light', /\b(?:t[- ]?shirts?|shirts?|shorts|caps?|sandals?|vests?|blouses?|skirts?|dresses?)\b|футболк|рубашк|шорт[ыа]|кепк|платье|短袖|短裤|帽子|衬衫|T恤|连衣裙/i],
  ['perfume', /\b(?:perfume|fragrance|parfum|cologne)\b|парфюм|духи|香水/i],
  ['tech', /\b(?:headphones?|headsets?|phones?|smartphones?|speakers?|keyboards?|chargers?|powerbanks?)\b|наушник|колонк|смартфон|телефон|头戴式耳机|手机|键盘|数码|充电宝|音箱/i],
];

function weightFor(link, text='', kind) {
  const hints=String(text).normalize('NFKC');
  const matches=[...hints.matchAll(/(?:^|[^\d.,])(\d{1,5}(?:[.,]\d{1,3})?)\s*(kg\b|grams?\b|g\b|公斤|千克|克|кг(?![а-я])|г(?![а-я]))/gi)];
  if (matches.length===1) {
    const [, n, unit]=matches[0];
    const grams=Math.round(Number(n.replace(',', '.'))*(/^(kg|кг|公斤|千克)$/i.test(unit)?1000:1));
    if(grams>=30 && grams<=30000)return {kg:grams/1000,weightSource:'label'};
  }
  if(kind) {
    check(typeof kind==='string' && Object.hasOwn(kindLabels,kind),'Проверьте тип товара');
    return {kg:weights[kind],kind,weightSource:'type'};
  }
  let path=new URL(link).pathname;
  try {path=decodeURIComponent(path)}catch{ /* leave encoded */ }
  const clues=(hints+' '+path).replaceAll('_',' ');
  // A brand and clothing-size grid can identify a product family even when
  // a marketplace variant-selection screenshot omits the item title.
  if(/(?:^|[^A-Z])(?:O|B|@|®)?PSD\b/i.test(clues)&&/(?:size|尺码|размер)/i.test(clues)&&
    (/\b(?:XL|2XL|XXL)\b/i.test(clues)||/(?:select\s*specs|colou?r\s*classi[f]?ication|选择规格|颜色分类)/i.test(clues)))
    return {kg:weights.underwear,kind:'underwear',weightSource:'auto'};
  const match=patterns.find(([,pattern])=>pattern.test(clues));
  return match?{kg:weights[match[0]],kind:match[0],weightSource:'auto'}:{kg:weights.other,weightSource:'default'};
}

function updateCustomerEstimate(request,corrections) {
  check(Array.isArray(corrections)&&corrections.length>0&&corrections.length<=request.items.length,'Укажите позиции для уточнения');
  const rows=request.items.slice();
  const changed=new Set();
  for(const entry of corrections){
    const index=entry?.index;
    check(Number.isSafeInteger(index)&&index>=0&&index<rows.length&&!changed.has(index),'Проверьте номер позиции');
    changed.add(index);
    const old=rows[index];
    const item={...old};
    const options=itemOptions(entry);
    check(entry.cny!=null&&entry.cny!=='' || entry.kind || Object.keys(options).length,'Укажите цену, тип или характеристики товара');
    Object.assign(item,options);
    if(entry.cny!=null&&entry.cny!==''){
      const cny=number(entry.cny,1000000,2,'Введите цену в юанях за 1 шт., например 129,90');
      if(cny!==old.cny){item.cny=cny;item.priceSource='customer';}
    }
    if(entry.kind && old.weightSource!=='label')Object.assign(item,weightFor(old.url,'',entry.kind));
    if(JSON.stringify(item)===JSON.stringify(old))continue;
    rows[index]=item;
  }
  const updated=totals(rows,request.rate,pricing(request));
  return {...updated,status:updated.total==null?'pending':'estimated'};
}

// Detect warm sale ribbons and isolated orange/red prices without analysing or
// storing a screenshot elsewhere. The alternate read is only used for missed
// labels; a competing amount still requires confirmation by a person.
async function colourPriceCrop(buffer,bandsOnly=false){
  const {data,info:{width,height}}=await sharp(buffer,{limitInputPixels:100000000}).rotate()
    .resize({width:980,height:1900,fit:'inside',withoutEnlargement:true})
    .flatten({background:'white'}).toColourspace('srgb').removeAlpha()
    .raw().toBuffer({resolveWithObject:true});
  const rows=new Uint16Array(height),red=Buffer.alloc(width*height,255);
  for(let y=0;y<height;y++) {
    for(let x=0;x<width;x++){
      const n=y*width+x,i=3*n,r=data[i],g=data[i+1],b=data[i+2];
      if(r>=155&&r>g+60&&r>b+48){
        rows[y]++;
        red[n]=0;
      }
    }
  }
  const bands=[];
  for(let y=0;y<height;y++){
    if(rows[y]<width*.46)continue;
    const start=y;
    while(y<height&&rows[y]>=width*.46)y++;
    const size=y-start;
    if(size>=22 && size<=Math.min(height*.38,300))bands.push({top:start,height:size});
  }
  if(bands.length){
    const band=bands[0];
    // Invert the text on a solid orange bar, keeping the complete row so that
    // we see a competing list price instead of taking the first number.
    return sharp(data,{raw:{width,height,channels:3}})
      .extract({left:0,top:band.top,width,height:band.height})
      .extractChannel(1).negate().normalize()
      .extend({top:12,bottom:12,left:12,right:12,background:'white'}).png().toBuffer();
  }
  if(bandsOnly||!rows.some(n=>n>width*.02))return null;
  let top=rows.findIndex(n=>n>width*.007),bottom=rows.findLastIndex(n=>n>width*.007);
  top=Math.max(0,top-12);bottom=Math.min(height,bottom+13);
  if(bottom-top<15)return null;
  return sharp(red,{raw:{width,height,channels:1}}).extract({left:0,top,width,height:bottom-top}).png().toBuffer();
}

// Chinese variant sheets often contain a solid promotional ribbon above the
// selected item's current price. The ribbon's own text is a discount, NOT
// the price. Look for an isolated red row immediately below it, excluding
// the card borders and the smaller coupon badges farther down.
async function selectedPriceCrop(buffer){
  const {data,info:{width,height}}=await sharp(buffer,{limitInputPixels:100000000}).rotate()
    .resize({width:700,height:1500,fit:'inside',withoutEnlargement:false})
    .flatten({background:'white'}).toColourspace('srgb').removeAlpha()
    .raw().toBuffer({resolveWithObject:true});
  if(height<width*1.25)return null;
  const rows=new Uint16Array(height),leftRows=new Uint16Array(height);
  const xStart=Math.floor(width*.055),xEnd=Math.floor(width*.52);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const n=(y*width+x)*3,r=data[n],g=data[n+1],b=data[n+2];
    if(r>115&&r-g>30&&r-b>30){rows[y]++;if(x>=xStart&&x<xEnd)leftRows[y]++}
  }
  for(let y=Math.floor(height*.08);y<height*.72;y++){
    if(rows[y]<width*.67)continue;
    const top=y;
    while(y<height&&rows[y]>=width*.67)y++;
    if(y-top<Math.max(7,height*.008)||y-top>height*.12)continue;
    const base=y,limit=Math.min(height,base+Math.ceil(height*.072));
    // The price should start on white below the ribbon, in a large enough
    // isolated row. The line right at the card border is not text.
    for(let n=base+Math.floor(height*.004);n<limit;n++){
      if(leftRows[n]<3||leftRows[n]>(xEnd-xStart)*.85)continue;
      const start=n;
      while(n<limit&&leftRows[n]>=3&&leftRows[n]<(xEnd-xStart)*.85)n++;
      if(n-start<Math.max(7,height*.008))continue;
      const cropTop=Math.max(base,start-5),cropBottom=Math.min(limit,n+6);
      return sharp(data,{raw:{width,height,channels:3}})
        .extract({left:xStart,top:cropTop,width:xEnd-xStart,height:cropBottom-cropTop})
        .extractChannel(1).normalize()
        .extend({top:12,bottom:12,left:12,right:12,background:'white'}).png().toBuffer();
    }
  }
  return null;
}
const variantSheet=/select\s*specs|colou?r\s*classi[f]?ication|选择规格|颜色分类|选择商品/i;
function explicitPrice(data){
  if(!/(?:CN)?¥|\b(?:CNY|RMB)(?![A-Z])|元/i.test(String(data.text||'').normalize('NFKC')))return null;
  const parsed=verifiedTextPrice(data);
  return parsed.ranged?null:parsed.cny;
}

// A compact OCR pass is useful on a low-CPU host only for a recognizable
// variant sheet. Require at least two matching displayed prices (one MUST
// have an explicit yuan sign and high OCR confidence) plus recognized type.
// A misread standalone number in the fast pass may not be used.
function compactSpecResult(data,link,priceOnly=false){
  const text=String(data.text||'').normalize('NFKC');
  if(!variantSheet.test(text)||!/(?:size|尺码|размер)/i.test(text))return null;
  const parsed=verifiedTextPrice(data);
  if(parsed.cny==null||parsed.ranged||parsed.values.length!==1)return null;
  const seen=new Set(),other=new Set();let explicit=false;
  for(const [index,line] of text.split(/\r?\n/).entries()){
    // An OCR Y in place of ¥ may corroborate a real explicit ¥ reading, but
    // must not introduce a price of its own. Discount lines cannot corroborate.
    if(parsed.discounts.length&&/(?:直降|立减|已省|再减|优惠金额|节省|立省|减免|save|off)/i.test(line))continue;
    for(const m of line.matchAll(/(?:¥|\bY|\bCNY|\bRMB)\s*(\d{1,6}(?:[.,]\d{1,2})?)(?![\d.,%])/gi)){
      const n=Number(m[1].replace(',','.'));
      if(n===parsed.cny){seen.add(index);if(!/^Y/i.test(m[0]))explicit=true;}else other.add(n);
    }
  }
  if(!explicit||seen.size<2||other.size)return null;
  if(!priceOnly&&weightFor(link,text).weightSource==='default')return null;
  return {text,cny:parsed.cny,candidates:[parsed.cny]};
}

// Sparse layout preserves separated price labels on a screenshot. Require an
// explicit currency and check confidence for the actual price, not the whole page.
async function readPrice(tsv, png, engine, singleWordMode, isCancelled) {
  const lines = new Map();
  for (const row of tsv.split('\n')) {
    const cols = row.split('\t');
    if (cols[0] !== '5' || !cols[11]?.trim()) continue;
    const key = cols.slice(1, 5).join(':');
    if (!lines.has(key)) lines.set(key, []);
    const [left, top, width, height] = cols.slice(6, 10).map(Number);
    lines.get(key).push({
      text: cols[11].normalize('NFKC').trim(), score: Number(cols[10]),
      box: { left, top, width, height },
    });
  }
  let result = null;
  let labels = 0;
  for (const words of lines.values()) {
    const line = words.map(w => w.text).join(' ');
    const currency = /(?:CN)?¥|\b(?:CNY|RMB)(?![A-Z])|元/gi;
    const count = line.match(currency)?.length || 0;
    if (!count) continue;
    labels += count;
    if (labels > 1 || /\d\s*[-~–—至/]\s*\d/.test(line)) return null;
    const match = /(?<![A-Z\d.,])(?:(?:CN)?¥|CNY|RMB)\s*(\d{1,6}(?:[.,]\d{1,2})?)(?![\dA-Z.,%]|\s+[\d.,])/i.exec(line)
      || /(?<![A-Z\d.,])(\d{1,6}(?:[.,]\d{1,2})?)\s*(?:CNY|RMB|元)(?![A-Z\d])/i.exec(line);
    if (!match) return null;
    let offset = 0;
    const selected = [];
    for (const word of words) {
      const end = offset + word.text.length;
      if (end > match.index && offset < match.index + match[0].length) selected.push(word);
      offset = end + 1;
    }
    // Tesseract sometimes reports confidence 0 for both halves of a price
    // separated by a full-width yuan sign. Require independent confirmation
    // of both crops and an exact match, never substitute a guessed amount.
    if (selected.some(word => !(word.score >= 75))) {
      if (selected.length !== 2) return null;
      for (const word of selected) {
        const crop = await sharp(png).extract(word.box)
          .extend({ top: 12, bottom: 12, left: 12, right: 12, background: 'white' }).png().toBuffer();
        if (isCancelled()) return null;
        const { data } = await engine.recognize(crop, { tessedit_pageseg_mode: singleWordMode },
          { text: true, tsv: true });
        const scores = data.tsv.split('\n').filter(l => l.startsWith('5\t')).map(l => Number(l.split('\t')[10]));
        if (data.text.normalize('NFKC').trim() !== word.text || scores.length !== 1 ||
          !(scores[0] >= (/\d/.test(word.text) ? 85 : 60))) return null;
      }
    }
    const value = Number(match[1].replace(',', '.'));
    if (value > 0) result = value;
  }
  return result;
}


// A Chinese storefront commonly shows both an original price and a coupon
// price. Prefer a uniquely labelled current/checkout price, not the lowest
// number. Without a semantic label distinct prices are still ambiguous.
const currentPriceLabel=/(?:到手价|券后价|折后价|实付价?|现价|活动价|优惠价|拼单价|成交价|售价|促销价|秒杀价|折扣价|会员价|预估到手|到手|券后|sale\s*price|final\s*price|now\s*price|after\s*coupon)/i;
const oldPriceLabel=/(?:原价|划线价|吊牌价|参考价|市场价|日常价|原售|划线|list\s*price|original\s*price|was\s*price)/i;
function priceCandidates(raw) {
  const values=new Set(),preferred=new Set(),discounts=new Set();let ranged=false;
  const lines=String(raw||'').normalize('NFKC').replace(/(?<=\p{Script=Han})[^\S\n]+(?=\p{Script=Han})/gu,'').split(/\r?\n/).map(x=>x.replace(/(\d)\s*([.,])\s*(\d)/g,'$1$2$3').trim()).filter(Boolean);
  for(let i=0;i<lines.length;i++){
    let line=lines[i];
    // Discount amount ('save 8.7 yuan') is not the price of an item.
    line=line.replace(/(?:直降|立减|已省|再减|优惠金额|节省|立省|减免|save|off)\s*(?:¥\s*)?(\d{1,6}(?:[.,]\d{1,2})?)\s*(?:元|CNY|RMB)?/gi,(_,n)=>{discounts.add(Number(n.replace(',','.')));return ' ';});
    const label=currentPriceLabel.test(line), old=oldPriceLabel.test(line);
    if((label||/¥|RMB|CNY|元/i.test(line))&&/\d\s*[-~–—至/]\s*\d/.test(line)){ranged=true;continue;}
    const prices=new Set();
    for(const m of line.matchAll(/(?:CN\s*)?¥\s*(\d{1,6}(?:[.,]\d{1,2})?)(?![\d.,%])|\b(?:CNY|RMB)\s*(\d{1,6}(?:[.,]\d{1,2})?)(?![\d.,%])|(\d{1,6}(?:[.,]\d{1,2})?)\s*(?:CNY|RMB|元)(?![\dA-Z])/gi)){
      const n=Number((m[1]||m[2]||m[3]).replace(',','.'));if(n>0)prices.add(n);
    }
    // Current price followed by a bare amount is meaningful in a Chinese UI;
    // a bare number without that label is never treated as a monetary price.
    if(!prices.size&&label&&!old){
      const m=line.match(/(?:到手价|券后价|折后价|实付价?|现价|活动价|优惠价|拼单价|成交价|售价|促销价|秒杀价|折扣价|会员价|预估到手|到手|券后|sale\s*price|final\s*price|now\s*price|after\s*coupon)\s*[:：]?\s*(\d{1,6}(?:[.,]\d{1,2})?)(?![\d.,%])/i);
      if(m&&Number(m[1].replace(',','.'))>0)prices.add(Number(m[1].replace(',','.')));
      else if(i+1<lines.length&&/^\s*(?:¥\s*)?\d{1,6}(?:[.,]\d{1,2})?\s*(?:元)?\s*$/.test(lines[i+1])){
        const n=Number(lines[i+1].replace(/[^\d.,]/g,'').replace(',','.'));if(n>0)prices.add(n);
      }
    }
    for(const n of prices)values.add(n);
    if(label&&!old&&prices.size===1)preferred.add([...prices][0]);
  }
  return {values:[...values],preferred:[...preferred],discounts:[...discounts],ranged,
    cny:!ranged&&preferred.size===1?[...preferred][0]:!ranged&&values.size===1?[...values][0]:null};
}
function verifiedTextPrice(data) {
  const parsed=priceCandidates(data.text);
  // Trust only a high-enough-confidence OCR number in the selected candidate.
  if(parsed.cny!=null){
    const words=String(data.tsv||'').split('\n').filter(l=>l.startsWith('5\t')).map(l=>l.split('\t'));
    const matches=words.some(w=>{
      const raw=(w[11]||'').normalize('NFKC');
      if(Number(w[10])<60||!/[0-9]/.test(raw))return false;
      const candidates=raw.match(/\d{1,6}(?:[.,]\d{1,2})?/g)||[];
      return candidates.some(x=>Number(x.replace(',','.'))===parsed.cny);
    });
    if(!matches)return {...parsed,cny:null};
  }
  return parsed;
}

// One lazy WASM worker for the whole service, with bounded backlog and idle eviction.
// If it is busy or fails, preserve the request for manual pricing without guessing.
let worker, idleTimer, queue = Promise.resolve(), pending = 0, languagePath;
let lastPriceEngine='none';

async function closeWorker() {
  const old = worker;
  worker = null;
  await old?.terminate().catch(() => {});
}

async function recognize(buffer, deadline, link, priceOnly=false,skipNative=false) {
  const remaining = deadline - Date.now();
  if (remaining <= 0) return null;
  clearTimeout(idleTimer);
  let timer, cancelled = false, provisional=null, stage='init',native=false,fallback=false,engine;
  const budget=Math.min(priceOnly?55000:18000,remaining);
  const until=Date.now()+budget;
  const timeLeft=()=>until-Date.now();
  const job = async () => {
    const { createWorker, OEM, PSM } = require('tesseract.js');
    if(priceOnly&&!skipNative){
      engine=await require('./native-ocr').nativeEngine(until).catch(()=>null);
      native=!!engine;
    }
    if (!engine&&!worker) {
      const fs=require('node:fs/promises');
      const path=require('node:path');
      if(!languagePath){
        const directory=await fs.mkdtemp(path.join(require('node:os').tmpdir(),'shop-ocr-'));
        try{
          for(const code of ['eng','chi_sim']){
            await fs.copyFile(path.join(require('@tesseract.js-data/'+code).langPath+'_best_int',code+'.traineddata.gz'),
              path.join(directory,code+'.traineddata.gz'));
          }
          languagePath=directory;
        }catch(e){await fs.rm(directory,{force:true,recursive:true}).catch(()=>{});throw e}

      }
      const next = await createWorker('eng+chi_sim', OEM.LSTM_ONLY, {
        langPath:languagePath,cacheMethod: 'none', errorHandler: () => {},
      });
      if (cancelled) return next.terminate();
      worker = next;
      worker.worker.on('error', closeWorker);
      await worker.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT, user_defined_dpi: '300' });
    }
    if(!engine){engine=worker;worker.worker.ref()}
    if(priceOnly)lastPriceEngine=native?engine.label:'wasm';
    stage='prepare-image';
    // Pinduoduo variant sheets typically have large explicit price text.
    // Avoid the much larger 1900-pixel resample on a cold/slow server when
    // a smaller pass independently supplies two corroborating prices.
    if(link&&new URL(link).hostname==='mobile.yangkeduo.com'){
      const meta=await sharp(buffer).metadata();
      if(meta.width>=320&&meta.height>=meta.width*1.35&&timeLeft()>1600){
        stage='compact-spec-ocr';
        const compact=await sharp(buffer,{limitInputPixels:100000000}).rotate()
          .resize({width:840,height:1200,fit:'inside',withoutEnlargement:false})
          .flatten({background:'white'}).greyscale().png().toBuffer();
        if(cancelled)return null;
        const {data:small}=await engine.recognize(compact,{},{text:true,tsv:true});
        const fast=compactSpecResult(small,link,priceOnly);
        if(fast&&!cancelled)return fast;
        // Never set provisional from this lower-resolution pass: a visible
        // decimal point can vanish. If it was inconclusive, use full OCR.
      }
    }
    const png = await sharp(buffer, { limitInputPixels: 100000000 }).rotate()
      .resize({ width: 1100, height: 1900, fit: 'inside', withoutEnlargement: false })
      .flatten({ background: 'white' }).greyscale().png().toBuffer();
    if (cancelled) return null;
    stage='page-ocr';
    const { data } = await engine.recognize(png, {}, { text: true, tsv: true });
    let text=data.text||'';
    const parsed=verifiedTextPrice(data);
    // Keep an already verified full-page price and category clues. Optional
    // header/crop OCR must not erase a usable result on a slow server.
    provisional={text,cny:parsed.cny,ambiguous:parsed.ranged||parsed.values.length>1&&parsed.cny==null,
      candidates:parsed.values};
    // Spec-selection overlays often obscure the original product name. Extract
    // the visible header of tall screenshots separately for brand/type clues;
    // do not use values from this crop as a price.
    try{if(!priceOnly&&!cancelled&&timeLeft()>1200&&variantSheet.test(text)&&weightFor(link||'https://example.org/',text).weightSource==='default'){
      stage='type-header';
      const meta=await sharp(buffer).metadata();
      if(meta.height>meta.width*1.35){
        const left=Math.round(meta.width*.23),top=Math.round(meta.height*.09);
        const width=Math.round(meta.width*.50),height=Math.round(meta.height*.067);
        if(width>10&&height>10){
          const header=await sharp(buffer).rotate().extract({left,top,width,height}).resize({width:Math.max(500,width*4)})
            .greyscale().normalize().png().toBuffer();
          const extra=await engine.recognize(header,{tessedit_pageseg_mode:PSM.SINGLE_LINE},{text:true,tsv:true});
          // Logo letters are often preceded by an emblem which Tesseract
          // interprets as O/@/B and marks low-confidence. Require agreement
          // with the independent spec-sheet and size text for this one clue.
          const headerText=extra.data.text||'';
          if(extra.data.confidence>=40||(/(?:O|B|@|®)?PSD\b/i.test(headerText)&&
              /(?:size|尺码|размер)/i.test(text)))text+=' '+headerText;
          provisional={...provisional,text};
        }
      }
    }}catch{ /* an optional brand crop must never discard the price OCR */ }
    if(cancelled)return provisional;
    if(parsed.ranged)return {text,cny:null,ambiguous:true,candidates:parsed.values};
    if(parsed.preferred.length===1&&parsed.cny!=null)return {text,cny:parsed.cny,candidates:parsed.values};
    if(parsed.values.length>1)return {text,cny:null,ambiguous:true,candidates:parsed.values};
    // A confirmed explicit current-price label, or repeating identical
    // explicit price on a spec sheet, needs no second expensive full-band OCR.
    if(parsed.cny!=null&&variantSheet.test(text)&&!parsed.ranged)return {text,cny:parsed.cny,candidates:parsed.values};
    if(timeLeft()<900)return provisional;
    stage='verify-page-price';
    const rawFirst=await readPrice(data.tsv || '', png, engine, PSM.SINGLE_WORD, () => cancelled||timeLeft()<450);
    const first=rawFirst!=null&&(!parsed.discounts.includes(rawFirst)||parsed.values.includes(rawFirst))?rawFirst:parsed.cny;
    if(first!=null&&parsed.cny===first)provisional={text,cny:first,candidates:parsed.values};
    if(cancelled)return provisional;
    if(first==null&&timeLeft()>1800&&variantSheet.test(text)){
      stage='selected-price';
      const focused=await selectedPriceCrop(buffer);
      if(focused&&!cancelled&&timeLeft()>700){
        const {data:priceData}=await engine.recognize(focused,{tessedit_pageseg_mode:PSM.SINGLE_LINE},{text:true,tsv:true});
        const found=explicitPrice(priceData);
        if(found!=null&&(!parsed.values.length||parsed.values.includes(found))&&!parsed.discounts.includes(found)&&timeLeft()>900){
          const {data:second}=await engine.recognize(focused,{tessedit_pageseg_mode:PSM.SINGLE_WORD},{text:true,tsv:true});
          if(explicitPrice(second)===found)return {text,cny:found,candidates:[found]};
        }
      }
    }
    if(cancelled||timeLeft()<900)return provisional;
    stage='alternate-price';
    const crop=await colourPriceCrop(buffer,first!=null);
    if(crop&&!cancelled&&timeLeft()>700){
      const alternate=await engine.recognize(crop,{},{text:true,tsv:true});
      const other=verifiedTextPrice(alternate.data);
      let cny=await readPrice(alternate.data.tsv||'',crop,engine,PSM.SINGLE_WORD,()=>cancelled||timeLeft()<450) ?? other.cny;
      if(parsed.discounts.includes(cny)&&!parsed.values.includes(cny))cny=null;
      const combined=[...new Set([...parsed.values,...other.values.filter(v=>!parsed.discounts.includes(v)||parsed.values.includes(v)),...[first,cny].filter(v=>v!=null)])];
      if(other.preferred.length===1&&other.cny!=null)return {text:text+' '+alternate.data.text,cny:other.cny,candidates:combined};
      if(other.ranged||combined.length>1)return {text:text+' '+alternate.data.text,cny:null,ambiguous:true,candidates:combined};
      return {text:text+' '+alternate.data.text,cny:cny??first,candidates:combined};
    }
    return {text,cny:first,candidates:parsed.values};
  };
  try {
    return await Promise.race([
      job(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('OCR timeout')), budget);
      }),
    ]);
  } catch (error) {
    cancelled = true;
    if(process.env.RENDER)console.warn('China OCR interrupted',native?'native':'wasm',stage,error?.message==='OCR timeout'?'timeout':'error',provisional?.cny!=null?'price-preserved':'no-verified-price');
    if(!native)await closeWorker();
    if(native&&!provisional&&error?.message!=='OCR timeout'&&deadline-Date.now()>2000)fallback=true;
    else return provisional;
  } finally {
    clearTimeout(timer);
    worker?.worker.unref();
    idleTimer = setTimeout(closeWorker, 30000);
    idleTimer.unref();
  }
  if(fallback)return recognize(buffer,deadline,link,priceOnly,true);
}

async function scan(buffer, deadline, link, priceOnly=false) {
  if (pending >= 8 || Date.now() >= deadline) return null;
  pending++;
  const current = queue.then(() => recognize(buffer, deadline, link,priceOnly));
  queue = current.catch(() => null);
  try { return await current; }
  finally { pending--; }
}

async function estimate(items, readPhoto, rate, options={}) {
  const validated = inputs(items, rate);
  const deadline = Date.now() + Math.min(78000,Math.max(26000,items.length*18000));
  for (const [index,item] of validated.rows.entries()) {
    const image = await readPhoto(item.photo);
    check(Buffer.isBuffer(image) && image.length > 0, 'Фото не найдено. Загрузите изображение заново.');
    const result = await scan(image, deadline,item.url);
    const clues=result?.text||'';
    const kind=items[index].kind;
    const guess=weightFor(item.url,clues,kind);
    const needsPage=result?.cny==null || guess.weightSource==='default';
    const page=needsPage && productUrl(item.url) ? await productPage(item.url,{
      fetchImpl:options.fetchImpl,timeout:Math.min(Math.max(1000,deadline-Date.now()),6500),
    }):null;
    item.cny = result?.ambiguous ? (result.candidates?.length&&result.candidates.includes(page?.cny)?page.cny:null) : result?.cny ?? page?.cny ?? null;
    item.priceSource=item.cny==null?'unknown':result?.cny!=null?'photo':'link';
    let weight=guess.weightSource==='default'&&page?.text?weightFor(item.url,clues+' '+page.text):guess;
    Object.assign(item,weight);
    if(process.env.RENDER)console.info('China estimate sources',item.priceSource,item.weightSource);
  }
  return totals(validated.rows, validated.rate, options.pricing);
}

async function priceEstimate(items,readPhoto,rate,options={}){
  const validated=priceInputs(items,rate);
  // One bounded queue and enough wall time on Render's 0.15 CPU. The
  // request is preserved even if OCR is saturated or the marketplace blocks.
  const deadline=Date.now()+Math.min(70000,Math.max(62000,items.length*34000));
  for(const item of validated.rows){
    let result=null, page=null;
    if(item.photo){
      const image=await readPhoto(item.photo);
      check(Buffer.isBuffer(image)&&image.length>0,'Фото не найдено. Загрузите изображение заново.');
      result=await scan(image,deadline,item.url,true);
    }
    if(result?.cny==null&&item.url&&productUrl(item.url)&&Date.now()<deadline){
      page=await productPage(item.url,{fetchImpl:options.fetchImpl,timeout:Math.min(Math.max(1000,deadline-Date.now()),6500)});
    }
    item.cny=result?.ambiguous?(result.candidates?.length&&result.candidates.includes(page?.cny)?page.cny:null):result?.cny??page?.cny??null;
    item.priceSource=item.cny==null?'unknown':result?.cny!=null?'photo':'link';
    if(process.env.RENDER)console.info('China price source',item.priceSource,item.photo?lastPriceEngine:'no-photo');
  }
  return priceTotals(validated.rows,validated.rate,options.pricing);
}

// Small deterministic fixture, executed once per deployed revision. Verifies
// the actual OCR binary and language data on the hosting instance without
// exercising customer records or exposing an OCR endpoint.
async function selfTest(){
  const start=Date.now();
  const fixture=await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="640" height="320"><rect width="100%" height="100%" fill="white"/><text x="35" y="185" font-family="DejaVu Sans" font-size="68" font-weight="bold" fill="#222">CNY 20.20</text></svg>')).webp({quality:90}).toBuffer();
  const result=await priceEstimate([{photo:'/media/11111111-1111-1111-1111-111111111111'}],async()=>fixture,.5);
  return {ok:result.cny===20.2&&result.total===10.1,engine:lastPriceEngine,duration:Date.now()-start};
}

module.exports = { estimate, quote, totals, weightFor, kindLabels, updateCustomerEstimate, priceCandidates, compactSpecResult, pricing, itemOptions, isExpired,priceInputs,priceTerms,priceTotals,priceEstimate,priceQuote,priceCorrect,migrateOpen,migratePriceOnly,selfTest };

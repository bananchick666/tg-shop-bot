'use strict';

const { isIP } = require('node:net');
const sharp = require('sharp');
const {productPage,productUrl}=require('./price-links');

const SHIPPING_PER_KG = 20;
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
    return { url: url.href, photo: item.photo };
  });
  return { rows, rate };
}

// Internal aggregator for previously validated OCR batches or owner quotes.
function totals(items, rate) {
  // Compute amounts in fen, grams and kopeks; round once for the whole shipment.
  const grams = items.reduce((sum, i) => sum + Math.round(i.kg * 1000), 0);
  const shipping = Math.round(grams * SHIPPING_PER_KG / 10);
  const fen = items.some(i => i.cny == null) ? null :
    items.reduce((sum, i) => sum + Math.round(i.cny * 100), 0);
  const goods = fen == null ? null : Number(
    (BigInt(fen) * BigInt(Math.round(rate * 1e6)) + 500000n) / 1000000n);
  return {
    items, rate, cny: fen == null ? null : fen / 100, kg: grams / 1000,
    goods: goods == null ? null : goods / 100, shipping: shipping / 100,
    total: goods == null ? null : (goods + shipping) / 100,
  };
}

// Prices/weights supplied by a browser are accepted only in the authenticated admin flow.
function quote(items, rate) {
  const validated = inputs(items, rate);
  const rows = validated.rows.map((item, index) => ({
    ...item, cny: number(items[index].cny, 1000000, 2, 'Проверьте цену в юанях'),
    kg: number(items[index].kg, 1000, 3, 'Проверьте вес в кг'),
  }));
  return totals(rows, validated.rate);
}

const kindLabels = Object.freeze({
  outerwear:'Верхняя одежда', shoes:'Обувь', hoodie:'Худи / джинсы',
  bag:'Сумка / рюкзак', light:'Футболка / шорты', perfume:'Духи',
  tech:'Техника', small:'Мелкий аксессуар', other:'Другое',
});
const weights = {
  outerwear:1.4, shoes:1.1, hoodie:0.75, bag:0.65, light:0.3,
  perfume:0.45, tech:0.45, small:0.15, other:0.5,
};
const patterns = [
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
    check(entry.cny!=null || entry.kind,'Укажите цену или тип товара');
    if(entry.cny!=null){
      check(old.cny==null||old.priceSource==='customer','Цена уже определена. Обратитесь к менеджеру для уточнения.');
      item.cny=number(entry.cny,1000000,2,'Введите цену в юанях, например 129,90');
      item.priceSource='customer';
    }
    if(entry.kind && old.weightSource!=='label')Object.assign(item,weightFor(old.url,'',entry.kind));
    if(item.cny===old.cny && item.kg===old.kg && item.kind===old.kind && item.weightSource===old.weightSource)continue;
    rows[index]=item;
  }
  const updated=totals(rows,request.rate);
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

// One lazy WASM worker for the whole service, with bounded backlog and idle eviction.
// If it is busy or fails, preserve the request for manual pricing without guessing.
let worker, idleTimer, queue = Promise.resolve(), pending = 0;

async function closeWorker() {
  const old = worker;
  worker = null;
  await old?.terminate().catch(() => {});
}

async function recognize(buffer, deadline) {
  const remaining = deadline - Date.now();
  if (remaining <= 0) return null;
  clearTimeout(idleTimer);
  let timer, cancelled = false;
  const job = async () => {
    const { createWorker, OEM, PSM } = require('tesseract.js');
    const { langPath } = require('@tesseract.js-data/eng');
    if (!worker) {
      const next = await createWorker('eng', OEM.LSTM_ONLY, {
        langPath: langPath + '_best_int', cacheMethod: 'none', errorHandler: () => {},
      });
      if (cancelled) return next.terminate();
      worker = next;
      worker.worker.on('error', closeWorker);
      await worker.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT, user_defined_dpi: '300' });
    }
    worker.worker.ref();
    const png = await sharp(buffer, { limitInputPixels: 100000000 }).rotate()
      .resize({ width: 820, height: 1220, fit: 'inside', withoutEnlargement: true })
      .flatten({ background: 'white' }).greyscale().png().toBuffer();
    if (cancelled) return null;
    const { data } = await worker.recognize(png, {}, { text: true, tsv: true });
    const text=data.text||'';
    const normalized=text.normalize('NFKC');
    const labels=normalized.match(/(?:CN)?¥|\b(?:CNY|RMB)(?![A-Z])|元/gi)||[];
    const ambiguous=labels.length>1 || normalized.split('\n').some(line=>
      /¥|RMB|CNY|元/i.test(line) && /\d\s*[-~–—至/]\s*\d/.test(line));
    if(ambiguous||cancelled)return {text,cny:null,ambiguous};
    const first=await readPrice(data.tsv || '', png, worker, PSM.SINGLE_WORD, () => cancelled);
    if(cancelled)return null;
    // The full-image pass can see only the old price against white, missing
    // the entire coloured promotional ribbon. Compare both before quoting.
    const crop=await colourPriceCrop(buffer,first!=null);
    if(crop&&!cancelled){
      const alternate=await worker.recognize(crop,{},{text:true,tsv:true});
      const cny=await readPrice(alternate.data.tsv||'',crop,worker,PSM.SINGLE_WORD,()=>cancelled);
      if(first!=null&&cny!=null&&first!==cny)return {text,cny:null,ambiguous:true};
      return {text,cny:cny??first};
    }
    return {text,cny:first};
  };
  try {
    return await Promise.race([
      job(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('OCR timeout')), Math.min(8000, remaining));
      }),
    ]);
  } catch {
    cancelled = true;
    await closeWorker();
    return null;
  } finally {
    clearTimeout(timer);
    worker?.worker.unref();
    idleTimer = setTimeout(closeWorker, 30000);
    idleTimer.unref();
  }
}

async function scan(buffer, deadline) {
  if (pending >= 3 || Date.now() >= deadline) return null;
  pending++;
  const current = queue.then(() => recognize(buffer, deadline));
  queue = current.catch(() => null);
  try { return await current; }
  finally { pending--; }
}

async function estimate(items, readPhoto, rate, options={}) {
  const validated = inputs(items, rate);
  const deadline = Date.now() + 15000;
  for (const [index,item] of validated.rows.entries()) {
    const image = await readPhoto(item.photo);
    check(Buffer.isBuffer(image) && image.length > 0, 'Фото не найдено. Загрузите изображение заново.');
    const result = await scan(image, deadline);
    const clues=result?.text||'';
    const kind=items[index].kind;
    const guess=weightFor(item.url,clues,kind);
    const needsPage=(result?.cny==null&&!result?.ambiguous) || guess.weightSource==='default';
    const page=needsPage && productUrl(item.url) ? await productPage(item.url,{
      fetchImpl:options.fetchImpl,timeout:Math.min(deadline-Date.now(),3500),
    }):null;
    item.cny = result?.ambiguous ? null : result?.cny ?? page?.cny ?? null;
    item.priceSource=item.cny==null?'unknown':result?.cny!=null?'photo':'link';
    const weight=guess.weightSource==='default'&&page?.text?weightFor(item.url,page.text):guess;
    Object.assign(item,weight);
  }
  return totals(validated.rows, validated.rate);
}

module.exports = { estimate, quote, totals, weightFor, kindLabels, updateCustomerEstimate };

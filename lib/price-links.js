'use strict';

// Rebuild a known marketplace product route. A customer-provided URL is never
// passed to fetch directly, and tracking parameters or credentials never travel.
function productUrl(input) {
  if (typeof input !== 'string' || input.length > 2048 || /[\s\\]/.test(input) || !URL.canParse(input)) return null;
  const u = new URL(input);
  if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
  const path = u.pathname;
  const numeric = (name = 'id') => /^\d{6,20}$/.test(u.searchParams.get(name) || '') && u.searchParams.get(name);
  switch (u.hostname) {
    case 'item.taobao.com':
    case 'h5.m.taobao.com':
    case 'a.m.taobao.com':
      if (/^\/(?:awp\/core\/)?(?:item|detail)\.html?$/.test(path) && numeric())
        return 'https://item.taobao.com/item.htm?id=' + numeric();
      if (/^\/i\d{6,20}\.htm$/.test(path))return 'https://item.taobao.com/item.htm?id='+path.slice(2,-4);
      break;
    case 'detail.tmall.com':
    case 'detail.m.tmall.com':
      if (/^\/item\.html?$/.test(path) && numeric()) return 'https://detail.tmall.com/item.htm?id='+numeric();
      break;
    case 'detail.1688.com':
    case 'm.1688.com':
      if (/^\/offer\/\d{6,20}\.html$/.test(path))return 'https://detail.1688.com'+path;
      break;
    case 'item.jd.com':
    case 'item.m.jd.com':
      if (/^\/(?:product\/)?\d{6,20}\.html$/.test(path))return 'https://item.jd.com'+path.replace('/product/','/');
      break;
    case 'weidian.com':
      if (path === '/item.html' && numeric('itemID'))return 'https://weidian.com/item.html?itemID='+numeric('itemID');
      break;
    case 'mobile.yangkeduo.com':
      if (/^\/goods1?\.html$/.test(path) && numeric('goods_id'))return 'https://mobile.yangkeduo.com/goods.html?goods_id='+numeric('goods_id');
      if (/^\/goods1?\.html$/.test(path) && /^[A-Za-z0-9_-]{4,80}$/.test(u.searchParams.get('ps')||''))
        return 'https://mobile.yangkeduo.com'+path+'?ps='+encodeURIComponent(u.searchParams.get('ps'));
      break;
    case 'qr.1688.com':
      if (/^\/s\/[A-Za-z0-9_-]{4,80}$/.test(path))return 'https://qr.1688.com'+path;
      break;
    case 'm.tb.cn':
      if (/^\/h\.[A-Za-z0-9_-]{4,48}$/.test(path))return 'https://m.tb.cn'+path;
      break;
  }
  return null;
}

function parseProduct(html) {
  const values = new Set(), labels = [], currencies = new Set(), prices = [];
  let ambiguous=false;
  const add=(price,currency)=>{
    if (typeof price!=='number' && typeof price!=='string')return;
    if (!/^(CNY|RMB)$/i.test(String(currency||'').trim()))return;
    const raw=String(price).trim();
    if (!/^\d{1,6}(?:\.\d{1,2})?$/.test(raw) || Number(raw)<=0){ambiguous=true;return}
    values.add(Number(raw));
  };
  const tags=html.matchAll(/<meta\s+([^<>]{1,2048})>/gi);
  for(const [,attrs] of tags) {
    const fields={};
    for(const [,key,,value] of attrs.matchAll(/\b(property|itemprop|name|content)\s*=\s*(["'])(.*?)\2/gi)){
      fields[key.toLowerCase()]=value.trim();
    }
    const name=(fields.property||fields.itemprop||fields.name||'').toLowerCase();
    if(!fields.content)continue;
    if(['product:price:amount','og:price:amount','price'].includes(name))prices.push(fields.content);
    if(['product:price:currency','og:price:currency','pricecurrency'].includes(name))currencies.add(fields.content.toUpperCase());
    if(name==='og:title')labels.push(fields.content);
  }
  if(currencies.size===1)for(const price of prices)add(price,[...currencies][0]);
  if(currencies.size>1)ambiguous=true;
  const title=/<title[^>]*>([^<>]{1,500})<\/title>/i.exec(html);
  if(title)labels.push(title[1]);
  // Only JSON-LD products and exact offer prices. Do not scrape unrelated
  // numbers from comments, crossed-out prices or shipping fees.
  const scripts=html.matchAll(/<script\b[^>]{0,512}\btype\s*=\s*['"]application\/ld\+json['"][^>]{0,256}>([\s\S]*?)<\/script\s*>/gi);
  for(const [,source] of scripts){
    if(source.length>192*1024)continue;
    let data;
    try{data=JSON.parse(source)}catch{continue}
    const nodes=Array.isArray(data)?data:Array.isArray(data?.['@graph'])?data['@graph']:[data];
    for(const node of nodes){
      if(node?.['@type']!=='Product')continue;
      if(typeof node.name==='string')labels.push(node.name.slice(0,320));
      const offers=Array.isArray(node.offers)?node.offers:[node.offers];
      for(const offer of offers){
        if(!offer)continue;
        if(offer.lowPrice!=null||offer.highPrice!=null){
          if (offer.lowPrice!==offer.highPrice) ambiguous=true;
          else add(offer.lowPrice,offer.priceCurrency);
        }
        add(offer.price,offer.priceCurrency);
      }
    }
  }
  return {cny:!ambiguous&&values.size===1?[...values][0]:null,text:[...new Set(labels)].join(' ').slice(0,2000)};
}

const maxSize=750000;
async function productPage(input,{fetchImpl=globalThis.fetch,timeout=3500}={}){
  let target=productUrl(input);
  if(!target||timeout<100)return null;
  const signal=AbortSignal.timeout(Math.ceil(timeout));
  try{
    const visited=new Set();
    while(target&&visited.size<3&&!visited.has(target)){
      visited.add(target);
      const response=await fetchImpl(target,{redirect:'manual',signal,credentials:'omit',
        headers:{Accept:'text/html,application/xhtml+xml','Accept-Language':'zh-CN,zh;q=0.8'}});
      if(response.status>=300&&response.status<400){
        await response.body?.cancel();
        const to=response.headers.get('location');
        target=to?productUrl(new URL(to,target).href):null;
        continue;
      }
      const type=response.headers.get('content-type')||'';
      if(!response.ok||!response.body||!/^(text\/html|application\/xhtml\+xml)(?:;|$)/i.test(type)||
          Number(response.headers.get('content-length'))>maxSize){
        await response.body?.cancel();return null;
      }
      let length=0;
      const chunks=[];
      for await(const bytes of response.body){
        length+=bytes.byteLength;
        if(length>maxSize)return null;
        chunks.push(bytes);
      }
      const encoding=/charset\s*=\s*['"]?(?:gbk|gb2312|gb18030)/i.test(type)?'gb18030':'utf-8';
      const page=new TextDecoder(encoding).decode(Buffer.concat(chunks));
      return parseProduct(page);
    }
  }catch{ /* Network, bot protection, dynamic markup or invalid redirect: let the buyer provide the price. */ }
  return null;
}

module.exports={productUrl,productPage,parseProduct};

const tg=window.Telegram?.WebApp;
const syncViewport=()=>{document.body.classList.toggle('keyboard',!!window.visualViewport&&window.innerHeight-window.visualViewport.height>130)};
window.visualViewport?.addEventListener('resize',syncViewport);
const $=q=>document.querySelector(q);
const root=$('#root'),head=$('#head'),nav=$('#nav'),sheet=$('#sheet');
const esc=value=>String(value??'').replace(/[<>"'&]/g,c=>({'<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;','&':'&amp;'}[c]));
const icon=(name,size=22)=>`<svg width="${size}" height="${size}" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><use href="/assets/icons.svg#${name}"/></svg>`;
const categories={shoes:'Обувь',clothes:'Одежда',tech:'Техника и аксессуары',perfume:'Духи'};
const subs={'t-shirts':'Футболки и майки',longsleeves:'Лонгсливы',hoodies:'Кофты и свитшоты',sweaters:'Свитера',jackets:'Куртки и пуховики',vests:'Жилетки',pants:'Штаны и джинсы',shorts:'Шорты',shirts:'Рубашки',socks:'Носки',accessories:'Аксессуары'};
const tabs={home:['house','Главная'],catalog:['layout-grid','Каталог'],favorites:['heart','Избранное'],cart:['shopping-bag','Корзина'],profile:['user-round','Профиль']};
const status={new:'Новый',confirmed:'Подтверждён',sent:'Отправлен',completed:'Завершён',cancelled:'Отменён'};
const payments={cash:'Наличные',card:'Карта или ЕРИП',crypto:'Криптовалюта'};
const pref=(key,def='')=>{try{return decodeURIComponent(document.cookie.split('; ').find(x=>x.startsWith(key+'='))?.split('=')[1]||def)}catch{return def}};
function cookie(key,value,days=180){document.cookie=key+'='+encodeURIComponent(value)+'; Max-Age='+days*86400+'; Path=/; SameSite=Lax'+(location.protocol==='https:'?'; Secure':'')}
const save=(key,value)=>{try{localStorage.setItem('shop-v2/'+key,JSON.stringify(value))}catch{}};
const load=(key,def)=>{try{return JSON.parse(localStorage.getItem('shop-v2/'+key))??def}catch{return def}};
let currency=['BYN','USD','RUB'].includes(pref('shop_currency',load('currency','BYN')))?pref('shop_currency',load('currency','BYN')):'BYN';
let motion=pref('shop_motion',load('motion',matchMedia('(prefers-reduced-motion: reduce)').matches?'off':'on'))==='on';
document.body.classList.toggle('still',!motion);
let s={},cart=[],favorites=[],promo=null,stack=[{page:'home'}],timer,busy=false,bonus=0;
const palettes={
 auto:['Как в Telegram','#ffffff','#c1fb00'],
 day:['Лайм','#ffffff','#c1fb00'],
 night:['Графит','#17181b','#c1fb00'],
 ink:['Ночь','#030304','#e1e3ff'],
 iris:['Ирис','#f7f5ff','#c6b2ff'],
 oat:['Лён','#faf6ef','#ffcd8e'],
 ice:['Лёд','#f3f9ff','#99d4ff'],
 berry:['Ягода','#fff5f7','#ffb3cf'],
 forest:['Хвоя','#10241f','#8cf9cc'],
 ocean:['Океан','#091c33','#81ddff'],
 plum:['Слива','#28172e','#f2a9fa'],
 copper:['Медь','#251b17','#ffb47b']
};
let theme=pref('shop_theme',load('theme','auto'));
if(!Object.hasOwn(palettes,theme))theme='auto';
const darkOS=matchMedia('(prefers-color-scheme: dark)');
function setTheme(){
 const resolved=theme==='auto'?((tg?.initData?tg.colorScheme==='dark':darkOS.matches)?'night':'day'):theme;
 const [,paper,accent]=palettes[resolved];
 const html=document.documentElement;
 html.dataset.mode=['night','ink','forest','ocean','plum','copper'].includes(resolved)?'dark':'light';
 html.style.setProperty('--paper',paper);
 html.style.setProperty('--lime',accent);
 $('meta[name=theme-color]').content=paper;
 if(tg?.initData&&tg.isVersionAtLeast?.('6.9')){tg.setHeaderColor(paper);tg.setBackgroundColor(paper)}
}
setTheme();tg?.onEvent?.('themeChanged',setTheme);darkOS.addEventListener?.('change',setTheme);
function appearance(){
 modal('Оформление',`<div class="themes">${Object.entries(palettes).map(([id,[label,bg,accent]])=>`<button data-act="theme:${id}" aria-pressed="${theme===id}"><i style="background:${bg}"><b style="background:${accent}">${id===theme?icon('check',16):''}</b></i>${label}</button>`).join('')}</div>`);
}
async function resizeImage(blob){
 if(!blob.type.startsWith('image/')||blob.type==='image/svg+xml')return blob;
 const url=URL.createObjectURL(blob);
 const photo=new Image();
 try{
   photo.src=url;await photo.decode();
   const w=photo.naturalWidth,h=photo.naturalHeight,ratio=Math.min(1,2100/Math.max(w,h));
   if(!w||!h||ratio===1&&blob.size<2500000&&/^image\/(jpeg|png|webp)$/.test(blob.type))return blob;
   const canvas=document.createElement('canvas');
   canvas.width=Math.max(1,Math.round(w*ratio));canvas.height=Math.max(1,Math.round(h*ratio));
   const ctx=canvas.getContext('2d',{alpha:false});
   ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);
   ctx.imageSmoothingQuality='high';ctx.drawImage(photo,0,0,canvas.width,canvas.height);
   const compact=await new Promise(r=>canvas.toBlob(r,'image/jpeg',.91));
   canvas.width=canvas.height=1;
   return compact||blob;
 }catch{return blob}finally{URL.revokeObjectURL(url)}
}

const here=()=>stack.at(-1);
const userKey=()=>s.client?.id||'guest';
const find=id=>s.products.find(p=>p.id===id);
const num=v=>Number(v).toLocaleString('ru-RU',{maximumFractionDigits:2});
const byn=n=>num(n)+' BYN';
const money=n=>currency==='USD'?'≈ '+num(n/s.rates.USD)+' USD':currency==='RUB'?'≈ '+num(n*s.rates.RUB)+' ₽':byn(n);
const date=d=>new Date(d).toLocaleDateString('ru-RU',{day:'numeric',month:'short',year:'numeric',timeZone:'Europe/Minsk'});
function toast(msg){
 const el=$('#toast');el.textContent=msg;el.classList.add('show');
 clearTimeout(timer);timer=setTimeout(()=>el.classList.remove('show'),3500);
}
function haptic(type='light'){if(tg?.initData&&tg.isVersionAtLeast?.('6.1')&&motion)tg.HapticFeedback?.impactOccurred(type)}
async function api(path,body,method=body?'POST':'GET',format='json'){
 if(body instanceof Blob)body=await resizeImage(body);
 const headers={'X-Telegram-Init-Data':tg?.initData||''};
 if(body&&!(body instanceof Blob)){headers['Content-Type']='application/json';body=JSON.stringify(body)}
 let response;
 try{response=await fetch(path,{method,headers,body,signal:AbortSignal.timeout(90000)})}
 catch{throw Error('Нет связи с магазином. Проверьте интернет и повторите попытку.')}
 if(response.ok&&format==='blob')return response.blob();
 const data=await response.json().catch(()=>({error:'Сервер ещё просыпается. Повторите через минуту.'}));
 if(!response.ok||data.error){
   const err=Error(data.error||'Не удалось выполнить запрос');
   if(response.status===429)err.retry=Math.min(65,Number(response.headers.get('Retry-After'))||62);
   throw err;
 }
 return data;
}
async function refresh(){s=await api('/api/shop');document.title=s.brand}
function go(page,args={},replace=false){
 clearTimeout(timer);$('#toast').classList.remove('show');
 if(sheet.open)sheet.close();
 here().y=window.scrollY;
 if(replace)stack=[{page,...args}];else stack.push({page,...args});
 render();
}
function back(){
 if(busy)return;
 if(sheet.open){sheet.close();return}
 if(stack.length>1)stack.pop();else stack=[{page:'home'}];
 render(true);
}
function btn(action,text,cls='primary',glyph=''){
 return `<button type="button" class="${cls}" data-act="${esc(action)}">${glyph?icon(glyph,19):''}${text}</button>`;
}
const ib=(a,label,i,c='round')=>`<button type="button" class="${c}" data-act="${esc(a)}" aria-label="${esc(label)}">${icon(i)}</button>`;
const row=(a,i,title,hint='')=>`<button class="row" data-act="${esc(a)}">${icon(i)}<span>${esc(title)}${hint?`<small>${esc(hint)}</small>`:''}</span>${icon('chevron-right',18)}</button>`;
function modal(title,body){sheet.innerHTML=`<div class="section"><h2>${esc(title)}</h2>${ib('close','Закрыть','x')}</div>${body}`;sheet.showModal()}
function login(){
 modal('Откройте Telegram',`<p>Для заказа и личных скидок нужен ваш профиль Telegram. Откройте магазин через кнопку бота.</p>${s.botName?`<a class="primary" href="https://t.me/${esc(s.botName)}?start=shop">Перейти к боту ${icon('arrow-up-right')}</a>`:contact()}`);
}
function contact(){return `<a class="row" href="https://t.me/${esc(s.contact)}" target="_blank" rel="noopener">${icon('send')}<span>@${esc(s.contact)}<small>Написать лично в Telegram</small></span>${icon('arrow-up-right',19)}</a>`}
function chrome(){
 document.body.classList.toggle('subpage',stack.length>1);
 const page=here().page;
 const canBack=stack.length>1||!(page in tabs);
 if(tg?.initData&&tg.isVersionAtLeast?.('6.1')){if(canBack)tg.BackButton.show();else tg.BackButton.hide()}
 const badge=cart.reduce((n,x)=>n+x.qty,0);
 head.innerHTML=`<div class="topbar">${canBack?ib('back','Назад','arrow-left'):''}
 <button class="brand ${s.brand.length>10?'long':''}" data-act="home" aria-label="${esc(s.brand)}, на главную"><span class="mark"></span>${esc(s.brand)}</button>
 <div class="tools">${page==='admin'?'':`<button class="currency" data-act="currency">${currency} ${icon('chevron-down',15)}</button>${ib('search','Поиск товаров','search','bare')}${ib('support','Помощь','headset','bare')}`}</div></div>`;
 nav.hidden=page==='admin'||!!here().admin;
 const active=page in tabs?page:['product','preorders','search'].includes(page)?'catalog':page==='checkout'?'cart':page==='rewards'?'home':'profile';
 nav.innerHTML=`<div class="tabs">${Object.entries(tabs).map(([k,[i,label]])=>`<button data-act="${k}" ${k===active?'aria-current="page"':''}><span>${icon(i,23)}${k==='cart'&&badge?`<b>${badge}</b>`:''}</span>${label}</button>`).join('')}</div>`;
}
const empty=(glyph,title,desc,action='catalog',label='В каталог')=>`<div class="empty"><div>${icon(glyph,34)}</div><h2>${title}</h2><p>${desc}</p>${btn(action,label,'primary')}</div>`;
const special=()=>`<div class="special"><button data-act="china"><span class="special-art">${icon('package',29)}</span><span>Заказать из Китая<small>Расчёт по фото и ссылке</small></span>${icon('arrow-up-right',20)}</button>
<button data-act="preorders"><span class="special-art">${icon('clock-3',29)}</span><span>Предзаказ<small>Товары под заказ</small></span>${icon('arrow-up-right',20)}</button></div>`;
function home(){
 const r=s.rewards;
 const popular=s.products.filter(p=>p.salesCount>0).sort((a,b)=>b.salesCount-a.salesCount).slice(0,4);
 return `<div class="sales-home">
 ${special()}
 ${s.products.length?`<div class="section"><h1>Новинки</h1>${btn('catalog','Смотреть все','link')}</div>${grid(s.products.slice(0,4))}`:''}
 <div class="section"><h2>Категории</h2>${btn('catalog','Все товары '+icon('arrow-right',16),'link')}</div>
 <div class="categories">${Object.entries(categories).map(([id,name])=>`<button class="cat" data-act="cat:${id}"><img src="/assets/${id}.webp" width="554" height="554" alt=""><span>${name}</span><i>${icon('arrow-up-right',17)}</i></button>`).join('')}</div>
 ${popular.length?`<div class="section"><h2>Популярное</h2><small>По завершённым покупкам</small></div>${grid(popular,true)}`:''}
 <div class="section"><h2>Бонусы и призы</h2></div>
 ${r.weeklyEnabled?`<button class="hero" data-act="${r.freeReady?'wheel':'wallet'}">
 <span class="hero-copy"><b>Колесо<br>фортуны</b><span>${r.freeReady?'Бесплатно раз в неделю':'Следующая попытка '+date(r.nextAt)}</span>
 <strong>${r.freeReady?'Крутить':'Мои призы'} ${icon('arrow-up-right',19)}</strong></span></button>`:''}
 <div class="perks">${r.superEnabled?`<button class="gold" data-act="super"><i>${icon('sparkle',16)}</i><span>Суперколесо<small>${r.credits?'Попыток · '+r.credits:'За каждые '+byn(r.threshold)}</small></span>${icon('arrow-up-right',17)}</button>`:''}
 <button data-act="draws">${icon('gift',24)}<span>Розыгрыши<small>Призы и условия</small></span>${icon('arrow-up-right',17)}</button></div>
 <div class="rows">${row('reviews','star','Отзывы',s.reviews.length?'Опубликовано отзывов · '+s.reviews.length:'Покупки глазами клиентов')}${row('support','truck','Доставка и оплата','Гомель и вся Беларусь')}</div>
 <footer>${btn('privacy','Конфиденциальность и cookie','link')}</footer></div>`;
}
function grid(list,popular=false){
 return `<div class="products">${list.map(p=>`<article class="product">
 <button data-act="product:${p.id}"><div><img loading="lazy" src="${esc(p.images[0]||'/assets/'+p.category+'.webp')}" alt="">${p.stock===0?`<small>${p.preorder?'Предзаказ':'Нет в наличии'}</small>`:''}</div>
 <strong>${money(p.price)}</strong><span>${esc(p.brand&&!p.name.toLowerCase().includes(p.brand.toLowerCase())?p.brand+' · '+p.name:p.name)}</span>${p.reviewCount?`<span class="catalog-rating">★ ${num(p.rating)} · ${p.reviewCount}</span>`:''}${popular?`<span class="catalog-rating">Куплено: ${p.salesCount} шт.</span>`:''}</button>
 ${ib('fav:'+p.id,'В избранное','heart','round fav '+(favorites.includes(p.id)?'on':''))}</article>`).join('')}</div>`;
}
function matching(){
 const v=here(), q=v.q?.trim().toLowerCase()||'';
 const list=s.products.filter(p=>(v.page!=='favorites'||favorites.includes(p.id))&&(v.page!=='preorders'||(p.stock===0&&p.preorder))
 &&(!v.cat||p.category===v.cat)&&(!v.sub||p.subcategory===v.sub)&&(!v.size||p.sizes.includes(v.size))
 &&(!v.brand||p.brand===v.brand)&&(!v.min||p.price>=Number(v.min))&&(!v.max||p.price<=Number(v.max))
 &&(!q||[p.name,p.brand,p.description,categories[p.category],subs[p.subcategory],...p.colors,...p.sizes].join(' ').toLowerCase().includes(q)));
 if(v.sort)list.sort((a,b)=>v.sort==='asc'?a.price-b.price:b.price-a.price);
 if(list.length)return grid(list);
 if(v.page==='favorites')return empty('heart','Ваше избранное','Нажмите на сердце рядом с товаром, чтобы вернуться к нему позже.');
 if(v.q||v.size||v.brand||v.min||v.max)return empty('search','Ничего не нашли','Попробуйте другой запрос или измените фильтры.','reset','Сбросить фильтры');
 return empty('package-open',v.page==='preorders'?'Пока нет предзаказов':'Готовим новое поступление','Здесь скоро появятся товары. Уже сейчас можно заказать из Китая по ссылке и фото.','china','Заказать из Китая');
}
const options=(obj,active)=>Object.entries(obj).map(([k,v])=>`<option value="${esc(k)}" ${k===active?'selected':''}>${esc(v)}</option>`).join('');
function catalog(){
 const v=here();
 if(v.page==='favorites'){const hidden=favorites.filter(id=>!find(id)).length;return '<h1>Избранное</h1>'+matching()+(hidden?'<div class="box"><p>Сейчас недоступно товаров из избранного: '+hidden+'. Они сохранены на случай поступления.</p>'+btn('clear-hidden-favorites','Убрать недоступные','secondary')+'</div>':'');}
 const pills=(obj,key)=>`<div class="scroll">${Object.entries(obj).map(([k,name])=>btn('filter-'+key+':'+k,esc(name),'pill '+((v[key]||'')===k?'active':''))).join('')}</div>`;
 return `<h1>${v.page==='preorders'?'Предзаказ':v.page==='search'?'Поиск':categories[v.cat]||'Каталог'}</h1>
 <div class="searchline"><label>${icon('search',20)}<input type="search" id="search" aria-label="Поиск товаров" placeholder="Поиск по каталогу" value="${esc(v.q)}"></label>${ib('filters','Фильтры','sliders-horizontal','round '+(v.brand||v.size||v.min||v.max||v.sort?'lit':''))}</div>
 ${pills({'':'Все',...categories},'cat')}${v.cat==='clothes'?pills({'':'Вся одежда',...subs},'sub'):''}
 <div id="results">${matching()}</div>${v.page==='catalog'&&s.products.length?special():''}`;
}
function filters(){
 const v=here();
 const list=s.products.filter(p=>!v.cat||v.cat===p.category);
 const choices=(key,arr)=>options(Object.fromEntries([['','Все'],...new Set(arr.filter(Boolean).map(x=>[x,x]))]),v[key]);
 modal('Фильтры',`<form id="filters" class="form"><label>Сортировка<select name="sort">${options({'':'Сначала новые',asc:'Сначала дешевле',desc:'Сначала дороже'},v.sort)}</select></label>
 <div class="pair"><label>Цена от, BYN<input type="number" step="0.01" min="0" name="min" value="${esc(v.min)}"></label><label>До, BYN<input type="number" step="0.01" min="0" name="max" value="${esc(v.max)}"></label></div>
 <label>Размер<select name="size">${choices('size',list.flatMap(p=>p.sizes))}</select></label>
 <label>Бренд<select name="brand">${choices('brand',list.map(p=>p.brand))}</select></label>
 <button class="primary">Показать товары</button>${btn('reset','Сбросить всё','link')}</form>`);
}
const variantStock=(p,size='',color='')=>Array.isArray(p.variantStock)?(p.variantStock.find(v=>v.size===size&&v.color===color)?.stock??0):p.stock;
function variantLabel(p,n){return n===0?p.preorder?'Предзаказ':'Нет в наличии':n==null?'В наличии':'В наличии · '+n;}
function refreshVariant(form,p){
 if(!form||!p)return;
 const fd=Object.fromEntries(new FormData(form)),n=variantStock(p,fd.size||'',fd.color||'');
 const button=form.querySelector('button.primary');
 form.querySelector('#variant-availability').textContent=variantLabel(p,n);
 button.disabled=n===0&&!p.preorder;
 button.lastChild.textContent=n===0&&p.preorder?' В корзину для предзаказа':' В корзину';
}
function detail(){
 const p=find(here().id);
 if(!p)return empty('package','Товар недоступен','Возможно, он уже продан.');
 const reviewsForProduct=s.reviews.filter(r=>r.productId===p.id);
 const choices=(key,title,list)=>!list.length?'':`<fieldset><legend>${title}</legend>${list.map((x,i)=>`<label class="choice"><input type="radio" name="${key}" required value="${esc(x)}" ${i?'':'checked'}><span>${esc(x)}</span></label>`).join('')}</fieldset>`;
 return `<div class="detail"><div><div class="gallery">${(p.images.length?p.images:['/assets/'+p.category+'.webp']).map((img,i)=>`<img loading="${i?'lazy':'eager'}" src="${esc(img)}" alt="${esc(p.name)}">`).join('')}</div>${p.images.length>1?'<p class="hint">Листайте фото вбок · '+p.images.length+'</p>':''}</div>
 <form id="product" class="form"><div class="section"><h1>${esc(p.name)}</h1>${ib('fav:'+p.id,'В избранное','heart','round fav '+(favorites.includes(p.id)?'on':''))}</div>
 <span>${p.brand?esc(p.brand)+' · ':''}<span id="variant-availability">${variantLabel(p,variantStock(p,p.sizes[0]||'',p.colors[0]||''))}</span></span>
 <strong class="price" id="detailprice">${allPrices(p.price)}</strong><p class="preserve">${esc(p.description)}</p>
 ${p.samplePrice?choices('format','Формат',['Флакон','Отливант']):''}${choices('size','Размер',p.sizes)}${p.sizeChart?.length?btn('size-chart','Таблица размеров','secondary') : ''}${choices('color',p.category==='perfume'?'Аромат':'Цвет',p.colors)}
 <button class="primary" ${variantStock(p,p.sizes[0]||'',p.colors[0]||'')===0&&!p.preorder?'disabled':''}>${icon('shopping-bag',19)} ${variantStock(p,p.sizes[0]||'',p.colors[0]||'')===0&&p.preorder?'В корзину для предзаказа':'В корзину'}</button>${btn('share','Поделиться товаром','secondary','share-2')}</form></div>
 <section class="product-reviews"><div class="section"><h2>Отзывы о товаре</h2>${p.reviewCount?`<strong>★ ${num(p.rating)} · ${p.reviewCount}</strong>`:''}</div>${reviewsForProduct.map(r=>reviewCard(r,false)).join('')||'<p class="hint">Пока нет отзывов. После покупки вы можете оставить первый.</p>'}</section>`;
}
function allPrices(price){return `${byn(price)}<small>≈ ${num(price/s.rates.USD)} USD · ${num(price*s.rates.RUB)} RUB</small>`}

let sync=Promise.resolve();
function persist(){
 const data={cart:structuredClone(cart),favorites:[...favorites]};
 save(userKey(),data);
 if(s.client)sync=sync.then(()=>api('/api/account',data)).catch(()=>toast('Изменения сохранены только на устройстве. Проверьте соединение.'));
}
function fixCart(){
 cart=cart.filter(v=>find(v.id));
 // Keep favorite IDs even when a product is temporarily sold out.
}
function changeQty(i,delta){
 const item=cart[i],p=find(item.id);
 if(delta>0){
   if(item.qty>=99)throw Error('До 99 штук в одной позиции');
   const stock=variantStock(p,item.size,item.color);
   if(stock!=null&&!(stock===0&&p.preorder)&&cart.filter(x=>x.id===p.id&&(!p.variantStock||x.size===item.size&&x.color===item.color)).reduce((n,x)=>n+x.qty,0)>=stock)throw Error('Больше нет выбранного варианта в наличии');
 }
 item.qty+=delta;
 if(item.qty<=0)cart.splice(i,1);
 persist();
}
function add(fd){
 const p=find(here().id);
 const item={id:p.id,size:fd.size||'',color:fd.color||'',sample:fd.format==='Отливант',qty:0};
 let index=cart.findIndex(x=>x.id===item.id&&x.size===item.size&&x.color===item.color&&x.sample===item.sample);
 const isNew=index<0;
 if(isNew){
   if(cart.length>=30)throw Error('До 30 позиций в заказе');
   index=cart.push(item)-1;
 }
 try{changeQty(index,1)}catch(e){if(isNew)cart.pop();throw e}
 haptic('medium');chrome();
 modal('В корзине',`<p>${esc(p.name)} ${esc([item.size,item.color].filter(Boolean).join(' · '))}</p>${btn('cart','Перейти в корзину')}${btn('back-catalog','Продолжить покупки','secondary')}`);
}
function subtotal(){return cart.reduce((sum,v)=>sum+Math.round((v.sample?find(v.id).samplePrice:find(v.id).price)*100)*v.qty,0)}
const cents=v=>Math.round(Number(v)*100);
function gift(){
 if(promo?.kind!=='gift')return 0;
 return Math.max(0,...cart.map(v=>cents(v.sample?find(v.id).samplePrice:find(v.id).price)).filter(v=>v<=cents(promo.amount)));
}
const discountItemLimit=()=>s.rewardRules?.discountItemLimit??100;
const discountSubtotal=()=>cart.reduce((sum,v)=>{const p=find(v.id),price=cents(v.sample?p.samplePrice:p.price);return sum+(price>0&&price<=cents(discountItemLimit())?price*v.qty:0)},0);
const discountCents=()=>{const sum=discountSubtotal();return sum-Math.round(sum*(100-(promo?.discount||0))/100)};
const due=()=>subtotal()-discountCents()-gift();
const bonusCap=()=>Math.min(due(),cents(s.rewards.balance));
const spent=()=>Math.min(bonusCap(),cents(bonus))/100;
const total=()=>(due()-cents(spent()))/100;
function summary(){return `<div class="summary"><span>Товары <b>${byn(subtotal()/100)}</b></span>${promo?`<span>${promo.kind==='gift'?'Подарок':'Скидка '+promo.discount+'%'} <b>−${byn((subtotal()-due())/100)}</b></span>`:''}${spent()?`<span>Оплата бонусами <b>−${byn(spent())}</b></span>`:''}<strong>Итого <b>${byn(total())}</b></strong>${currency!=='BYN'?'<small>'+money(total())+'</small>':''}</div>`}
function extras(){
 return `${s.rewards.coupons.length?row('wallet','gift','Мои промокоды и подарки','Доступно · '+s.rewards.coupons.length):''}
 ${bonusCap()?`<form class="bonus form" id="bonus"><label>Списать бонусы · до ${byn(bonusCap()/100)}<input name="amount" type="number" step="0.01" min="0" max="${bonusCap()/100}" inputmode="decimal" value="${spent()}"></label><div class="pair">${btn('max-bonus','Списать все','secondary')}<button class="primary">Применить</button></div></form>`:''}
 ${promo?.discount>0?`<p>Скидка действует на товары до ${byn(discountItemLimit())} включительно.${!discountSubtotal()?' Добавьте подходящий товар или уберите промокод.':''}</p>`:''}
 ${promo?.kind==='gift'&&!gift()?`<p>Для подарка нужен товар до ${byn(promo.amount)}. Добавьте его или уберите купон.</p>`:''}`;
}
function payGlyph(key,size=21){
 if(key==='cash')return icon('banknote',size);
 const paths=key==='crypto'?'<path d="M12 2.5 21 8v8l-9 5.5L3 16V8l9-5.5Z"/><path d="m3 8 9 5.5L21 8M12 13.5v8"/>':'<rect x="2.5" y="5" width="19" height="14" rx="3"/><path d="M3 9.5h18M6 14.5h4"/>';
 return `<svg width="${size}" height="${size}" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`;
}
function paySelect(key,selected=''){
 if(key==='cash')return '<small>Согласуйте время и место расчёта при получении.</small>';
 const rows=s.paymentOptions?.[key]||[];
 const label=key==='card'?'Банк или ЕРИП':'Валюта и сеть';
 return rows.length?`<fieldset class="pay-options"><legend>${label}</legend><div class="pay-list">${rows.map(x=>`<label class="pay-option"><input type="radio" name="paymentOption" value="${esc(x.id)}" ${selected===x.id?'checked':''} required><span class="pay-option-icon">${payGlyph(key,19)}</span><span class="pay-option-name">${esc(x.label)}</span><span class="pay-option-mark" aria-hidden="true">${icon('check',15)}</span></label>`).join('')}</div></fieldset>`:`<small>${label} пока не указаны. Менеджер согласует реквизиты с вами в Telegram.</small>`;
}
function payFields(rec={}){
 const chosen=rec.payment||'cash';
 return `<fieldset class="pay form"><legend>Как оплатить</legend><div class="pay-methods">${Object.entries(payments).map(([v,n])=>`<label class="radio pay-method"><input type="radio" name="payment" value="${v}" ${chosen===v?'checked':''}><span class="pay-method-icon">${payGlyph(v)}</span><span>${n}</span></label>`).join('')}</div>
 <div class="pay-select">${paySelect(chosen,rec.paymentOption)}</div>
 <small>Дождитесь подтверждения суммы. Не присылайте данные своей карты, CVV или коды из SMS.</small></fieldset>`;
}
function payName(rec){return esc([payments[rec.payment],rec.paymentLabel].filter(Boolean).join(' · '))}
function paymentCard(rec,details=rec.paymentDetails){
 const value=typeof details==='string'?details:'';
 return `<div class="payment-card"><div class="payment-card-head"><span class="payment-card-icon">${payGlyph(rec.payment)}</span><div><h3>${payName(rec)}</h3><small>Реквизиты для оплаты</small></div></div>
 ${value.trim()?`<div class="payment-value"><pre class="payment-text">${esc(value)}</pre>${btn('copy-payment','Копировать реквизиты','secondary payment-copy','copy')}</div>`:'<p>Менеджер пришлёт реквизиты в Telegram.</p>'}
 <small>Платите только после подтверждения суммы менеджером.</small></div>`;
}
function canShowPayment(rec){return !!rec.payment&&rec.payment!=='cash'&&!rec.paid&&!rec.paymentClaimAt&&!rec.cancelRequested&&!['cancelled','completed'].includes(rec.status)&&rec.total!==0}
function paymentInfo(rec){
 if(!canShowPayment(rec))return '';
 return `<details class="payment-details"><summary>Реквизиты ${icon('chevron-down',18)}</summary>${paymentCard(rec)}</details>`;
}

function cartPage(){
 fixCart();
 if(!cart.length)return '<h1>Корзина</h1>'+empty('shopping-bag','Корзина пока пуста','Добавьте товары из каталога или оформите заявку на заказ из Китая.')+special();
 return `<h1>Корзина</h1><div class="basket"><div>${cart.map((v,i)=>{
   const p=find(v.id);return `<article class="basket-item">
    <button data-act="product:${p.id}"><img width="100" height="112" src="${esc(p.images[0]||'/assets/'+p.category+'.webp')}" alt="${esc(p.name)}"></button>
    <div><b>${esc(p.name)}</b><small>${esc([v.size,v.color,v.sample?'Отливант':'',variantStock(p,v.size,v.color)===0?(p.preorder?'Предзаказ':'Распродано'):''].filter(Boolean).join(' · '))}</small>
    <div class="stepper">${ib('minus:'+i,'Уменьшить','minus','bare')}${v.qty}${ib('plus:'+i,'Увеличить','plus','bare')}</div></div>
    <div>${ib('remove:'+i,'Убрать','trash-2','bare')}<b>${money((v.sample?p.samplePrice:p.price)*v.qty)}</b></div></article>`}).join('')}</div>
    <div class="box">${promo?row('no-promo','x',promo.kind==='gift'?'Подарок до '+byn(promo.amount):'Скидка '+promo.discount+'%','Убрать промокод'):`<form id="promo" class="inline"><input name="code" maxlength="32" aria-label="Промокод" placeholder="Промокод" required><button>Применить</button></form>`}
    ${extras()}
    ${summary()}${btn('checkout','Оформить заказ','primary','arrow-right')}<p class="hint">Стоимость доставки согласуем отдельно.</p></div></div>`;
}
const field=(name,label,attrs='')=>`<label>${label}<input name="${name}" ${attrs}></label>`;
function addressFields(address={}){
 const value=k=>' value="'+esc(address[k])+'"';
 return `${field('lastName','Фамилия','required maxlength="80" autocomplete="family-name"'+value('lastName'))}
 ${field('firstName','Имя','required maxlength="80" autocomplete="given-name"'+value('firstName'))}
 ${field('middleName','Отчество, если есть','maxlength="80" autocomplete="additional-name"'+value('middleName'))}
 ${field('phone','Телефон','type="tel" required maxlength="32" autocomplete="tel" placeholder="+375"'+value('phone'))}
 ${field('europostAddress','Город и отделение Европочты','required maxlength="300"'+value('europostAddress'))}`;
}
function deliveryAddressFields(){
 const address=s.client?.deliveryAddress;
 return addressFields(address||{})+`<label class="radio"><input type="checkbox" name="saveAddress" ${address?'checked':''}>Сохранить данные для следующих заказов</label>`;
}

function checkoutPage(){
 const pre=cart.some(v=>variantStock(find(v.id),v.size,v.color)===0);
 return `<h1>${pre?'Предзаказ':'Оформление'}</h1>
 <form id="checkout" class="basket form"><div class="form"><h2>Как получить</h2>
 <label class="radio"><input type="radio" name="delivery" value="pickup" checked>Самовывоз в Гомеле</label>
 <label class="radio"><input type="radio" name="delivery" value="delivery">Европочта по Беларуси</label>
 <fieldset class="form" id="delivery" hidden disabled>
 ${deliveryAddressFields()}
 </fieldset>
 ${total()>0?payFields():'<p>Заказ полностью покрыт скидкой или бонусами.</p>'}</div>
 <div class="box">${summary()}<p>Сроки и стоимость доставки согласуем в Telegram. ${pre?'В заказе есть позиции под заказ.':''}</p>
 <label class="radio"><input type="checkbox" required>Согласен на обработку данных для заказа</label>${btn('terms','Политика конфиденциальности','link')}
 <button class="primary">Отправить заказ ${icon('arrow-right',19)}</button></div></form>`;
}
const paymentState=o=>o.total===0?'К оплате 0 BYN':o.paid?'Оплата получена':o.paymentClaimAt?'Оплата ожидает проверки':'Оплата не подтверждена';
const chinaProgress={pending:'Ожидает выкупа',purchased:'Выкуплен',warehouse:'На складе',transit:'В пути',arrived:'Прибыл'};
function orderProgress(o){
 if(o.status==='cancelled')return '<p class="order-stop">Заказ отменён</p>';
 const steps=o.source==='china'?['Принят','Выкуплен','На складе','В пути','Прибыл','Получен']:['Принят','Подтверждён',o.delivery==='pickup'?'Готов к выдаче':'Отправлен','Получен'];
 const stage=o.source==='china'?(o.status==='completed'?5:Math.max(0,Object.keys(chinaProgress).indexOf(o.chinaStage||'pending'))):Math.max(0,['new','confirmed','sent','completed'].indexOf(o.status));
 return '<ol class="order-progress" aria-label="Этапы доставки">'+steps.map((label,i)=>'<li class="'+(i<=stage?'done':'')+'" '+(i===stage?'aria-current="step"':'')+'><span></span>'+label+'</li>').join('')+'</ol>';
}
function paymentActions(o){
 if(o.paid||o.total<=0||o.payment==='cash'||o.cancelRequested||['completed','cancelled'].includes(o.status))return '';
 const deadline=o.reserveUntil&&!o.paymentClaimAt?'<small>Резерв до '+esc(new Date(o.reserveUntil).toLocaleString('ru-RU',{timeZone:'Europe/Minsk'}))+' (Минск). Если вы оплатили, сообщите до истечения срока.</small>':'';
 return '<div class="order-pay-actions">'+deadline+(o.paymentClaimAt?'<p>Оплата ожидает проверки менеджером.</p>':'')+btn('claim-payment:'+o.id,o.paymentClaimAt?(o.receiptAttached?'Заменить чек':'Прикрепить чек'):'Я оплатил',o.paymentClaimAt?'secondary':'primary','check')+'</div>';
}
function receipt(){
 const {order,details,notified}=here().result;
 return `<div class="narrow"><div class="success">${icon('check',36)}</div><h1>Заказ принят</h1><p>№ ${order.id} · ${byn(order.total)}</p>
 <p>Проверяйте статус в профиле. Дождитесь подтверждения магазина перед оплатой.</p>
 ${order.total>0&&canShowPayment(order)?paymentCard(order,details||order.paymentDetails):''}
 ${paymentActions(order)}
 ${notified===false?'<p>Заказ сохранён. Уведомление ожидает доставки в Telegram. Номер заказа доступен в профиле.</p>':''}${contact()}${btn('orders','Мои заказы')}</div>`;
}
const faq=[
 ['Как оформить заказ?','Выберите товар, размер и цвет, добавьте его в корзину. Укажите способ получения и оплаты. Мы пришлём номер заказа в Telegram.'],
 ['Где забрать покупку?','Самовывоз в Гомеле. Точное место и время согласуем после заказа. По Беларуси отправляем Европочтой, доставку оплачивают отдельно.'],
 ['Как оплатить?','Наличные, перевод на карту или через ЕРИП и криптовалюта по согласованию. Дождитесь подтверждения суммы и реквизитов. Статус оплаты проверяет менеджер.'],
 ['Как заказать из Китая?','В разделе «Из Китая» укажите ссылку и прикрепите скриншот с ценой в юанях. Для нескольких позиций нажмите «Ещё товар». Расчёт предварительный.'],
 ['Как работает предзаказ?','Выберите товар с пометкой «Предзаказ». После оформления мы подтвердим доступность, сроки и окончательную цену.'],
 ['Что делать с промокодом?','Введите код в корзине. Скидки не суммируются. Купон с колеса можно применить один раз. Он хранится в профиле в разделе «Мои бонусы».'],
 ['Как уточнить возврат или обмен?','Укажите номер заказа и опишите ситуацию в поддержке. Менеджер ответит в Telegram.']
];
function support(){
 return `<div class="narrow"><h1>Помощь</h1>${faq.map(([q,a])=>`<details><summary>${q} ${icon('chevron-down',18)}</summary><p>${a}</p></details>`).join('')}
 <h2>Остались вопросы?</h2>${contact()}${s.client?`<form id="support" class="form"><label>Сообщение менеджеру<textarea required name="text" maxlength="1800" rows="3" placeholder="Например, уточнить сроки по заказу"></textarea></label><button class="primary">Отправить через бота</button></form>`:''}</div>`;
}
function profile(){
 const c=s.client;
 return `<div class="narrow"><div class="profile"><div>${esc(c?.firstName?.[0]||'✱')}</div><span><h1>${esc(c?.firstName||'Профиль')}</h1>${c?'Клиент №'+c.no:'Откройте магазин через Telegram'}</span></div>
 ${s.isAdmin?btn('admin','Управление магазином','primary','settings-2'):''}
 <div class="rows">${row('orders','package','Мои заказы','Покупки и заявки из Китая')}${row('favorites','heart','Избранное')}${row('wallet','banknote','Мои бонусы',byn(s.rewards.balance)+' · Пригласить друга')}${row('wheel','gift','Еженедельное колесо')}${row('super','sparkle','Суперколесо','Попыток · '+s.rewards.credits)}${row('draws','ticket-percent','Розыгрыши')}${row('reviews','star','Отзывы')}</div>
 <div class="rows">${c?row('address','truck','Адрес доставки',c.deliveryAddress?'Сохранён · изменить или удалить':'Сохранить для следующих заказов'):''}${row('appearance','sun','Оформление',palettes[theme][0])}${row('currency','banknote','Валюта',currency)}${row('motion','sparkles','Анимации',motion?'Включены':'Отключены')}${s.client?row('notifications','settings-2','Уведомления','Избранное и корзина'):''}${row('support','headset','Поддержка')}${row('privacy','circle-help','Конфиденциальность и cookie')}</div>${contact()}</div>`;
}
function orders(){
 const list=s.orders.map(o=>`<article class="box" id="${esc(o.id)}"><small>${date(o.createdAt)} · ${status[o.status]}</small><h2>${o.source==='china'?'Заказ из Китая':o.preorder?'Предзаказ':'Заказ'} ${o.id}</h2>
 ${o.items.map(i=>`<p>${esc([i.name,i.size,i.color,i.sample?'Отливант':'',i.comment].filter(Boolean).join(' · '))} × ${i.qty}${i.lineTotal!=null?' · '+byn(i.lineTotal):''}</p>`).join('')}
 ${o.source==='china'?'<small>Товары · '+byn(o.goods)+' · Доставка из Китая · '+byn(o.shipping)+(o.commission?' · Комиссия магазина · '+byn(o.commission):'')+'</small>':''}
 <b>${byn(o.total)}</b><p>${payName(o)} · ${paymentState(o)} · ${o.delivery==='pickup'?'Гомель':'Европочта'}</p>
 ${orderProgress(o)}
 ${o.tracking?'<p>Трек Европочты: <strong>'+esc(o.tracking)+'</strong></p>':''}
 ${paymentInfo(o)}${paymentActions(o)}
 ${o.bonusSpent?`<small>${o.status==='cancelled'?'Возвращено':'Списано'} бонусов · ${byn(o.bonusSpent)}</small>`:''}
 ${o.cancelRequested?'<p>Запрос на отмену передан менеджеру.</p>':!['completed','cancelled'].includes(o.status)?btn('cancel:'+o.id,'Отменить заказ','link'):''}
 ${o.reviewItems?.some(i=>!i.reviewed)?btn('review:'+o.id,'Оставить отзыв о товаре','secondary','star'):''}
 ${o.source!=='china'&&o.items.length?btn('repeat:'+o.id,'Повторить заказ','secondary','shopping-bag'):''}</article>`);
 return `<div class="narrow"><h1>Мои заказы</h1>${list.join('')}${s.china.length?'<h2>Из Китая</h2>'+s.china.map(estimateCard).join(''):''}${!list.length&&!s.china.length?empty('package','Пока нет заказов','Здесь будут ваши покупки, предзаказы и заявки из Китая.'):''}</div>`;
}
function reviewProduct(item,link=true){
 const name=item.productName||item.name;
 const category=item.productCategory||item.category;
 const photo=item.productImage||item.photo||(categories[category]?'/assets/'+category+'.webp':'');
 const id=item.productId||item.id;
 const content=`${photo?`<img loading="lazy" src="${esc(photo)}" alt="">`:''}<span>${esc(name)}${item.productImageCurrent||item.photoCurrent?'<small>Фото из карточки товара</small>':''}</span>`;
 return link&&find(id)?`<button class="review-product" data-act="product:${esc(id)}">${content}${icon('arrow-up-right',16)}</button>`:`<div class="review-product">${content}</div>`;
}
function reviewCard(r,showProduct=true){
 return `<article class="box review-card"><small>${date(r.createdAt)} · Подтверждённая покупка</small>
 ${showProduct?(r.productName?reviewProduct(r):'<small>Отзыв о заказе · без привязки к товару</small>'):''}
 <h3>${esc(r.name)} · <span class="stars" aria-label="Оценка ${r.rating} из 5">${'★'.repeat(r.rating)}</span></h3><p class="preserve">${esc(r.text)}</p></article>`;
}
function reviews(){
 return `<div class="narrow"><h1>Отзывы</h1><p>Отзывы о конкретных товарах от покупателей, получивших заказ.</p>
 ${s.reviews.map(r=>reviewCard(r)).join('')||'<h2>Пока нет отзывов</h2>'}${btn('orders','Мои заказы','secondary')}</div>`;
}
const terms=()=>`<p>Магазин ${esc(s.brand)} получает от Telegram идентификатор, имя и имя пользователя. Они нужны для доступа, номера клиента, сохранения корзины, избранного, скидок и связи с вами.</p>
<p>Для проверки оплаты можно приложить изображение чека, которое доступно только вам и владельцу. Для доставки мы также сохраняем указанные вами ФИО, телефон и отделение Европочты. Для заявок из Китая обрабатываем ссылки и фотографии на сервере. Чтобы определить цену, сервер может запросить публичную страницу товара. Загружайте только фото товара без посторонних личных данных. При желании вы можете сохранить адрес доставки отдельно и удалить его из профиля. После проверки отзыва публикуются имя, оценка, текст, название и фото товара каталога из покупки.</p>
<p>Добровольные уведомления о наличии, цене и корзине можно включить и отключить в профиле. Уведомления о заказах отправляются для их выполнения.</p>
<p>Для бонусной программы храним связь номеров пригласившего и приглашённого клиентов и операции со счётом. В розыгрыше проверяем условия, в том числе подписку, если она нужна. Публичный результат содержит номер клиента и приз.</p>
<p>Заказы и обращения получает владелец через Telegram. Для исполнения заказа данные о доставке могут передаваться перевозчику. Сервер работает на Render, данные хранятся в зашифрованном виде в Supabase, регион Франкфурт, Германия. Обработка может происходить за пределами Беларуси.</p>
<p>Сведения хранятся до выполнения заказа и пока нужны для истории покупок, поддержки и исполнения обязательных требований закона. Чтобы исправить или удалить данные либо отозвать согласие, напишите владельцу. Потребуется подтвердить принадлежность аккаунта.</p>
<p>Мы используем функциональные cookie на 180 дней для выбранной валюты, оформления и анимаций. Локальное хранилище запоминает оформление, валюту, анимации, корзину, избранное и скидку. Рекламных и аналитических cookie нет.</p>${contact()}`;
function privacy(){return `<div class="narrow"><h1>Конфиденциальность и cookie</h1>${terms()}${btn('clear','Сбросить настройки и локальные данные','secondary')}</div>`}

function kindOptions(active=''){return options({'':'Определить автоматически',...s.kinds},active)}
function chinaItem(){
 return `<fieldset class="china-item box form"><div class="section"><h2>Товар 1</h2>${ib('drop-china','Убрать товар','x')}</div>${field('url','Ссылка на товар','type="url" required maxlength="2048" placeholder="https://item.taobao.com/…"')}
 <label>Фото товара с ценой<input type="file" name="photo" accept="image/*" required><span class="uploadlabel">${icon('image-plus',20)} Выбрать фото</span></label>
 <label>Тип товара для оценки веса<select name="kind">${kindOptions()}</select></label>
 <div class="pair">${field('qty','Количество, шт.','type="number" min="1" max="99" step="1" required value="1"')}${field('size','Размер (если есть)','maxlength="60" placeholder="Например, XL"')}</div>
 ${field('color','Цвет (если есть)','maxlength="60" placeholder="Например, чёрный"')}
 ${field('comment','Комментарий к позиции','maxlength="250" placeholder="Например, артикул или вариант комплектации"')}</fieldset>`;
}
const estimateSource={photo:'по фото',link:'по ссылке',customer:'по вашим данным'};
const quoteExpired=r=>!!r.expiresAt&&Date.parse(r.expiresAt)<=Date.now();
const quoteDate=d=>new Date(d).toLocaleString('ru-RU',{dateStyle:'short',timeStyle:'short',timeZone:'Europe/Minsk'});
function itemDisplay(v,i,editable){
 const correction=editable;
 return `<fieldset class="china-line form" data-index="${i}"><div>${i+1}. <a class="source" href="${esc(v.url)}" target="_blank" rel="noopener noreferrer">${esc(s.kinds[v.kind]||'Товар')} ${icon('arrow-up-right',14)}</a> · ${v.qty??1} шт. · ≈ ${v.kg} кг/шт.
 <small>${v.cny==null?'Цену прочитать не удалось':num(v.cny)+' CNY/шт. '+(estimateSource[v.priceSource]||'')}${v.weightSource==='default'?' · примерный вес, уточните тип':v.weightSource==='vision'?' · вес оценён по изображению':v.weightSource==='auto'?' · вес по типу товара':''}</small></div>
 ${correction?field('cny','Цена за 1 шт., юани','inputmode="decimal" maxlength="10" placeholder="Например, 129,90" value="'+(v.cny??'')+'" data-start="'+(v.cny??'')+'"'):''}
 ${editable?`<div class="pair">${field('qty','Количество, шт.','type="number" min="1" max="99" step="1" required value="'+(v.qty??1)+'" data-start="'+(v.qty??1)+'"')}${field('size','Размер','maxlength="60" value="'+esc(v.size)+'" data-start="'+esc(v.size)+'"')}</div>
 ${field('color','Цвет','maxlength="60" value="'+esc(v.color)+'" data-start="'+esc(v.color)+'"')}
 ${field('comment','Комментарий','maxlength="250" value="'+esc(v.comment)+'" data-start="'+esc(v.comment)+'"')}`:`<small>${esc([v.size&&'Размер '+v.size,v.color,v.comment].filter(Boolean).join(' · '))}</small>`}
 ${editable&&v.weightSource!=='label'?`<label>Уточнить тип<select name="kind" data-start="${esc(v.kind)}">${kindOptions(v.kind)}</select></label>`:''}</fieldset>`;
}
function estimateCard(r){
 const editable=!r.orderId&&!r.paid&&['pending','estimated'].includes(r.status);
 const open=!r.orderId&&!r.paid&&['pending','estimated','confirmed'].includes(r.status);
 const rows=r.items.map((v,i)=>itemDisplay(v,i,editable)).join('');
 const expired=open&&r.status==='confirmed'&&quoteExpired(r);
 return `<article class="box estimate" id="${esc(r.id)}"><small>${date(r.createdAt)} · ${r.orderDeleted?'Связанный заказ удалён':r.orderId?'Заказ · '+(status[r.orderStatus]||'Оформлен'):r.status==='cancelled'?'Отменена':r.status==='pending'?'Уточняем цену':r.status==='estimated'?'Предварительный расчёт':expired?'Срок расчёта истёк':'Расчёт подтверждён'}</small><h2>Заявка ${esc(r.id)}</h2>
 ${editable&&r.items.some(v=>v.cny==null||v.weightSource==='default')?btn('china-retry:'+r.id,'Повторить распознавание','secondary','refresh-cw'):''}
 ${editable?`<form class="correction" data-id="${esc(r.id)}">${r.total==null?'<p>Укажите цену в юанях для позиций без цены или дождитесь ответа менеджера.</p>':''}${rows}<button class="secondary">Пересчитать заявку</button></form>`:rows}
 <div class="summary"><span>Товары<b>${r.goods==null?'Уточняются':byn(r.goods)}</b></span><span>Общий вес<b>≈ ${r.kg} кг</b></span>
 <span>Доставка<b>≈ ${byn(r.shipping)}</b></span>${r.commissionPercent>0?`<span>Комиссия магазина (${r.commissionPercent}%)<b>${r.commission==null?'Уточняется':byn(r.commission)}</b></span>`:''}${r.total==null?'':'<strong>Итого ≈ '+allPrices(r.total)+'</strong>'}</div>
 <small>1 CNY = ${num(r.rate)} BYN. Доставка из Китая по ${num(r.shippingPerKg??20)} BYN за кг. ${r.status==='confirmed'?'Сумма подтверждена менеджером. Доставку по Беларуси согласуем отдельно.':'Вес и доставка ориентировочные.'}</small>
 <p>Оплата · ${payName(r)||'Выберите способ'}</p>
 ${open&&r.status==='confirmed'&&r.expiresAt?`<p class="hint">${expired?'Срок действия истёк. Попросите менеджера обновить расчёт.':'Расчёт действителен до '+esc(quoteDate(r.expiresAt))+' (Минск).'}</p>`:''}
 ${open&&r.status==='confirmed'&&!expired?btn('china-checkout:'+r.id,'Оформить заказ','primary','arrow-right'):''}
 ${r.orderId&&!r.orderDeleted?btn('china-linked:'+r.orderId,'Открыть заказ №'+esc(r.orderId),'secondary','shopping-bag'):''}
 ${open?btn('china-withdraw:'+r.id,'Отменить заявку','link'):''}
 ${open?`<details ${!r.payment?'open':''}><summary>${r.payment?'Изменить способ оплаты':'Выбрать способ оплаты'} ${icon('chevron-down',17)}</summary><form class="china-payment form" data-id="${esc(r.id)}">${payFields(r)}<button class="primary">Сохранить</button></form></details>`:''}</article>`;
}
function chinaCheckout(){
 const r=s.china.find(v=>v.id===here().id);
 if(r&&quoteExpired(r)&&!r.orderId)return empty('clock','Срок расчёта истёк','Попросите менеджера обновить расчёт.','orders','Мои заказы');
 if(!r||r.status!=='confirmed'||r.orderId)return empty('package','Заявка уже обработана','Проверьте статус заявки в истории.','orders','Мои заказы');
 return `<div class="narrow"><h1>Заказ из Китая</h1><p>Заявка №${esc(r.id)} · ${r.items.length} позиций</p>
 <form id="china-checkout" class="form"><input type="hidden" name="quoteId" value="${esc(r.id)}"><input type="hidden" name="expectedTotal" value="${r.total}">
 <div class="box"><h2>Как получить</h2>
 <label class="radio"><input type="radio" name="delivery" value="pickup" checked>Самовывоз в Гомеле</label>
 <label class="radio"><input type="radio" name="delivery" value="delivery">Европочта по Беларуси</label>
 <fieldset class="form" id="delivery" hidden disabled>
 ${deliveryAddressFields()}
 </fieldset><p class="hint">Доставку по Беларуси согласуем отдельно.</p></div>
 ${payFields(r)}<div class="box"><div class="summary"><span>Товары<b>${byn(r.goods)}</b></span><span>Доставка из Китая<b>${byn(r.shipping)}</b></span>${r.commissionPercent>0?`<span>Комиссия магазина<b>${byn(r.commission)}</b></span>`:''}<strong>Итого<b>${byn(r.total)}</b></strong></div>
 <label class="radio"><input type="checkbox" required>Согласен на обработку данных для заказа</label>${btn('terms','Политика конфиденциальности','link')}
 <button class="primary">Подтвердить заказ ${icon('arrow-right',19)}</button></div></form></div>`;
}
function chinaPage(){
 const terms=s.chinaPricing||{shippingPerKg:20,commissionPercent:0,quoteValidityDays:3};
 return `<div class="narrow"><h1>Заказать из Китая</h1>
 <p>Добавьте ссылку и фото для каждого товара. Лучше всего подойдёт скриншот с ценой одной единицы (не итог корзины), например ¥ 129.90.</p>
 <div class="notice">${icon('truck')}<div>1 CNY = ${num(s.rates.CNY)} BYN · ${num(terms.shippingPerKg)} BYN за кг${terms.commissionPercent>0?' · Комиссия '+terms.commissionPercent+'% от товара':''}<small>Подтверждённый расчёт действителен ${terms.quoteValidityDays} дн. Оценим вес по описанию, маркировке или типу товара. Если данных мало, примем вес за 0,5 кг. Итог согласуем индивидуально.</small></div></div>
 <form id="china" class="form"><div id="china-items">${chinaItem()}</div>${btn('more-china','Ещё товар','secondary','plus')}
 <p class="hint">Добавляйте сколько нужно позиций. Если не сможем прочитать цену по фото или ссылке, попросим ввести её вручную. Не загружайте личные данные.</p>
 ${payFields()}<button class="primary">Отправить на расчёт ${icon('arrow-right',19)}</button></form>
 ${s.china.map(estimateCard).join('')}</div>`;
}
async function reviseChina(form,fd){
 const correction=form.classList.contains('correction'),id=form.dataset.id;
 const items=correction?[...form.querySelectorAll('.china-line')].flatMap(row=>{
   const edits={};
   for(const name of ['cny','qty','size','color','comment','kind']){
     const input=row.querySelector('[name='+name+']');
     if(input&&input.value!==input.dataset.start&&(name!=='cny'&&name!=='kind'||input.value))edits[name]=input.value;
   }
   return Object.keys(edits).length?[{index:Number(row.dataset.index),...edits}]:[];
 }):[];
 if(correction&&!items.length)throw Error('Для пересчёта измените цену, тип или характеристики товара');
 await api('/api/china/'+id+(correction?'/correct':'/payment'),correction?{items}:fd);
 await refresh();here().target=id;
 if(here().page==='estimate')here().result=s.china.find(r=>r.id===id);
 await render();toast(correction?'Сумма обновлена':'Способ оплаты сохранён');
}

function numberChina(){
 document.querySelectorAll('.china-item').forEach((el,i)=>el.querySelector('h2').textContent='Товар '+(i+1));
}
function resetBatch(form){
 if(!form?.dataset?.batch)return;
 const requestId=form.dataset.batch;delete form.dataset.batch;
 api('/api/china/cancel',{requestId}).catch(()=>{});
}
async function submitChina(form){
 if(!s.client)return login();
 const rows=[...form.querySelectorAll('.china-item')],submit=form.querySelector('button.primary');
 const requestId=form.dataset.batch??=crypto.randomUUID();
 const send=async(path,data)=>{
   for(let retry=0;;retry++){
     try{return await api('/api/china/'+path,data)}
     catch(err){
       if(!err.retry||retry>=2)throw err;
       submit.textContent='Большая заявка. Продолжим через минуту…';
       await new Promise(resolve=>setTimeout(resolve,err.retry*1000));
     }
   }
 };
 const files=rows.map((row,i)=>{
   const file=row.querySelector('[name=photo]').files[0];
   if(!file)throw Error('Товар '+(i+1)+'. Прикрепите фото.');
   const url=row.querySelector('[name=url]').value.trim();
   if(!/^https:\/\//i.test(url))throw Error('Товар '+(i+1)+'. Нужна ссылка HTTPS.');
   return {row,file,url};
 });
 try{
   for(const row of rows)row.disabled=true;
   form.querySelector('[data-act=more-china]').disabled=true;
   tg?.enableClosingConfirmation?.();
   for(let offset=0;offset<files.length;offset+=2){
     const items=[];
     for(const {row,file,url} of files.slice(offset,offset+2)){
       submit.textContent='Загружаем товар '+(offset+items.length+1)+' из '+rows.length;
       if(!row.dataset.photo)row.dataset.photo=(await send('media',file)).url;
       items.push({photo:row.dataset.photo,url,kind:row.querySelector('[name=kind]').value,
         ...Object.fromEntries(['qty','size','color','comment'].map(name=>[name,row.querySelector('[name='+name+']').value]))});
     }
     submit.textContent='Считываем цены · '+(offset+items.length)+' из '+rows.length;
     await send('part',{requestId,offset,items});
   }
   submit.textContent='Считаем общий вес и доставку…';
   const {payment,paymentOption}=Object.fromEntries(new FormData(form));
   const result=await send('finish',{requestId,count:rows.length,payment,paymentOption});
   s.china.unshift(result);go('estimate',{result});
 } finally {
   for(const row of rows)row.disabled=false;
   form.querySelector('[data-act=more-china]').disabled=false;
   tg?.disableClosingConfirmation?.();
 }
}
const pages={home,catalog,search:catalog,favorites:catalog,preorders:catalog,product:detail,cart:cartPage,checkout:checkoutPage,receipt,support,profile,orders,reviews,privacy,china:chinaPage,'china-checkout':chinaCheckout,
 estimate:()=>`<div class="narrow"><h1>Заявка принята</h1>${estimateCard(here().result)}${contact()}${btn('orders','Мои заказы')}</div>`};
async function render(restore=false){
 if(sheet.open)sheet.close();
 chrome();
 const v=here();
 if(v.page==='rewards'){
   if(!$('#rewards-css'))document.head.insertAdjacentHTML('beforeend','<link id="rewards-css" rel="stylesheet" href="/rewards.css?v=22">');
   root.innerHTML='<div class="waiting">Загружаем призы…</div>';
   try{
     const {mountRewards}=await import('/rewards.js?v=22');
     if(here()===v)await mountRewards(root,{api,toast,esc,icon,refresh,back,tab:v.tab,admin:!!v.admin&&s.isAdmin,motion,botName:s.botName,login,guest:!s.client,publicRules:s.rewardRules,
        applyCoupon(coupon){promo=coupon;save('promo'+userKey(),promo);go('cart',{},true)}});
   }catch(e){if(here()===v)root.innerHTML=empty('circle-alert','Не удалось открыть',esc(e.message),'back','Вернуться')}
 }else if(v.page==='admin'&&s.isAdmin){
   if(!$('#admin-css'))document.head.insertAdjacentHTML('beforeend','<link id="admin-css" rel="stylesheet" href="/admin.css?v=22">');
   root.innerHTML='<div class="waiting">Загружаем управление…</div>';
   try{
     const {mountAdmin}=await import('/admin.js?v=22');
     if(here()===v)await mountAdmin(root,{api,toast,icon,esc,refresh,back,categories,subs,openPrizes:tab=>go('rewards',{admin:true,tab})});
   }catch(e){root.innerHTML=empty('circle-alert','Не удалось открыть',esc(e.message),'back','Вернуться')}
 }else root.innerHTML=(pages[v.page]||home)();
 if(here()!==v)return;
 if(!restore&&motion&&root.animate){
   root.animate([{opacity:.42,transform:'translateY(14px)'},{opacity:1,transform:'translateY(0)'}],{duration:310,easing:'cubic-bezier(.16,.8,.24,1)'});
   [...root.querySelectorAll('.cat,.product,.perks button')].slice(0,10).forEach((el,i)=>el.animate([{opacity:.22,transform:'translateY(16px)'},{opacity:1,transform:'translateY(0)'}],{duration:350,delay:i*42,fill:'backwards',easing:'cubic-bezier(.15,.7,.2,1)'}));
 }
 window.scrollTo(0,restore?v.y||0:0);
 if(v.target)document.getElementById(v.target)?.scrollIntoView({block:'start'});
 if(v.page==='search')$('#search')?.focus({preventScroll:true});
}
async function handle(action,button){
 const [a,k]=action.split(':');
 const v=here();
 if(a==='copy-payment'){
   const value=button.closest('.payment-card')?.querySelector('.payment-text')?.textContent;
   if(!value)return;
   try{await navigator.clipboard.writeText(value);toast('Реквизиты скопированы');haptic()}
   catch{
     const field=document.createElement('textarea');field.value=value;field.readOnly=true;
     field.style.cssText='position:fixed;left:0;top:0;opacity:0;pointer-events:none';
     document.body.append(field);field.select();field.setSelectionRange(0,field.value.length);
     let copied=false;try{copied=document.execCommand('copy')}catch{}finally{field.remove()}
     if(copied){toast('Реквизиты скопированы');haptic()}
     else{const node=button.closest('.payment-card').querySelector('.payment-text');const range=document.createRange();range.selectNodeContents(node);const selection=window.getSelection();selection?.removeAllRanges();selection?.addRange(range);toast('Выделено. Скопируйте реквизиты')}
   }
   return;
 }
 if(a==='close')return sheet.close();
 if(a==='back'||a==='back-catalog'){if(a==='back-catalog')sheet.close();return back()}
 if(a in tabs)return go(a,{},true);
 if(a==='admin'&&!s.isAdmin)return;
 if(a==='appearance')return appearance();
 if(a==='theme'&&Object.hasOwn(palettes,k)){
   theme=k;save('theme',k);cookie('shop_theme',k);setTheme();haptic();return render();
 }
 if(['wheel','super','wallet','draws'].includes(a))return go('rewards',{tab:a==='wheel'?'weekly':a});
 if(a==='max-bonus'){bonus=bonusCap()/100;v.y=scrollY;return render(true)}
 if(a==='china-retry'){
   if(!s.client)return login();
   busy=true;button.disabled=true;const original=button.innerHTML;button.textContent='Распознаём фото и ссылку…';
   try{
     const result=await api('/api/china/'+encodeURIComponent(k)+'/retry',{});
     await refresh();
     if(here().page==='estimate')here().result=s.china.find(r=>r.id===k);
     here().target=k;await render();
     toast(result.improved?'Расчёт обновлён':'Точную цену или тип не удалось определить. Уточните вручную.');
   }finally{busy=false;button.disabled=false;button.innerHTML=original}
   return;
 }
 if(a==='china-checkout'){await refresh();return go('china-checkout',{id:k})}
 if(a==='china-linked'){await refresh();return go('orders',{target:k},true)}
 if(a==='china-withdraw'){
  return modal('Отменить заявку?',`<form id="china-withdraw" class="form"><input type="hidden" name="id" value="${esc(k)}"><p>Заявка ещё не оформлена в заказ. После отмены расчёт будет закрыт.</p><button class="primary">Подтвердить отмену</button>${btn('close','Оставить заявку','secondary')}</form>`);
 }
 if(a==='claim-payment'){
   const o=s.orders.find(v=>v.id===k)||here().result?.order;
   if(!o)return;
   return modal('Сообщить об оплате',`<form id="claim-payment" class="form"><p>Заказ № ${esc(k)} · ${byn(o.total)}</p><p>Менеджер проверит поступление средств. Не прикрепляйте данные карты, CVV или SMS-коды.</p><input type="hidden" name="id" value="${esc(k)}"><label>Чек (необязательно)<input type="file" name="receipt" accept="image/*"></label><button class="primary">${o.paymentClaimAt?'Отправить чек':'Я оплатил'}</button>${btn('close','Назад','secondary')}</form>`);
 }
 if(a==='cancel'){
   const order=s.orders.find(o=>o.id===k);
   if(!order)return;
   const manual=order.paid||order.paymentClaimAt||order.status==='sent';
   return modal('Отменить заказ?',`<form id="cancel" class="form"><p>№ ${esc(k)} · ${byn(order.total)}. ${manual?'Заказ оплачен или отправлен. Менеджер проверит запрос и согласует отмену.':order.source==='china'?'Заказ из Китая будет отменён. Отмену нельзя будет отозвать.':'Товары вернутся в продажу. Отмену нельзя будет отозвать.'}</p>
   <input type="hidden" name="id" value="${esc(k)}"><label>Причина, если хотите рассказать<textarea rows="3" name="reason" maxlength="500"></textarea></label>
   <button class="primary">${manual?'Запросить отмену':'Подтвердить отмену'}</button>${btn('close','Оставить заказ','secondary')}</form>`);
 }
 if(a==='currency'){
   modal('Валюта',`<p>Сумма заказа фиксируется в BYN. Остальные цены ориентировочные.</p>${['BYN','USD','RUB'].map(n=>row('currency-set:'+n,n===currency?'check':'banknote',n,n==='BYN'?'Белорусский рубль':n==='USD'?'1 USD = '+num(s.rates.USD)+' BYN':'1 BYN = '+num(s.rates.RUB)+' RUB')).join('')}`);
   return;
 }
 if(a==='currency-set'){currency=k;save('currency',k);cookie('shop_currency',k);sheet.close();if(['checkout','china'].includes(v.page))chrome();else render();return}
 if(a==='clear-hidden-favorites'){favorites=favorites.filter(id=>find(id));persist();return render()}
 if(a==='notifications'){
  if(!s.client)return login();
  const p=s.client.notifications||{};
  return modal('Уведомления',`<form id="notifications" class="form"><p>Только по вашему желанию. Не чаще одного сообщения в день.</p><label class="radio"><input type="checkbox" name="favorites" ${p.favorites?'checked':''}>Поступления и снижение цен товаров из избранного</label><label class="radio"><input type="checkbox" name="cart" ${p.cart?'checked':''}>Одно напоминание о незавершённой покупке</label><p class="hint">Сообщения о ваших заказах и запросах необходимы для их обработки и не отключаются здесь.</p><button class="primary">Сохранить</button></form>`);
 }
 if(a==='motion'){motion=!motion;save('motion',motion?'on':'off');cookie('shop_motion',motion?'on':'off');document.body.classList.toggle('still',!motion);return render()}
 if(a==='clear'){
   for(const name of ['shop_motion','shop_currency','shop_theme'])cookie(name,'',0);
   try{for(const key of Object.keys(localStorage))if(key.startsWith('shop-v2/'))localStorage.removeItem(key)}catch{}
   location.reload();return;
 }
 if(a==='terms')return modal('Конфиденциальность',terms());
 if(a==='cat')return go('catalog',{cat:k});
 if(a==='filter-cat'){Object.assign(v,{cat:k,sub:'',brand:'',size:''});return render()}
 if(a==='filter-sub'){v.sub=k;return render()}
 if(a==='filters')return filters();
 if(a==='reset'){const {page,cat}=v;stack[stack.length-1]={page,cat};return render()}
 if(a==='product')return go('product',{id:k});
 if(a==='size-chart'){
   const chart=find(v.id)?.sizeChart;
   if(!chart?.length)return;
   return modal('Таблица размеров',`<div class="size-table"><table><thead><tr>${chart[0].map(cell=>`<th scope="col">${esc(cell)}</th>`).join('')}</tr></thead><tbody>${chart.slice(1).map(row=>`<tr>${row.map((cell,i)=>i===0?`<th scope="row">${esc(cell)}</th>`:`<td>${esc(cell)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);
 }
 if(a==='address'){
   if(!s.client)return login();
   return modal('Адрес доставки',`<form id="address" class="form">${addressFields(s.client.deliveryAddress||{})}<p class="hint">Данные доступны только вам и используются при оформлении доставки.</p><button class="primary">Сохранить</button>${s.client.deliveryAddress?btn('forget-address','Удалить сохранённый адрес','secondary'):''}</form>`);
 }
 if(a==='forget-address'){
   await api('/api/account/address',{address:null});await refresh();await render();toast('Сохранённый адрес удалён');return;
 }
 if(a==='repeat'){
   if(!s.client)return login();
   busy=true;button.disabled=true;
   try{
     await sync;
     const r=await api('/api/orders/'+encodeURIComponent(k)+'/repeat',{});
     cart=r.cart;const data={cart:structuredClone(cart),favorites:[...favorites]};save(userKey(),data);
     await refresh();
     if(!r.added){toast('Товары из заказа сейчас недоступны');return}
     go('cart',{},true);toast('Добавлено в корзину: '+r.added+' шт.'+(r.unavailable?'. Недоступно: '+r.unavailable+' шт.':'')+' Проверьте сумму.');
   }finally{busy=false;button.disabled=false}
   return;
 }
 if(a==='fav'){
   if(favorites.includes(k))favorites=favorites.filter(id=>id!==k);else favorites.push(k);
   persist();haptic();button.classList.toggle('on',favorites.includes(k));
   if(v.page==='favorites')render();else toast(favorites.includes(k)?'Добавлено в избранное':'Удалено из избранного');
   return;
 }
 if(a==='share'){
   const link=s.botName?'https://t.me/'+s.botName+'?start=p_'+v.id:location.origin+'/?product='+v.id;
   if(navigator.share)await navigator.share({title:find(v.id).name,url:link});
   else{await navigator.clipboard.writeText(link);toast('Ссылка скопирована')}
   return;
 }
 if(['minus','plus','remove'].includes(a)){changeQty(+k,a==='minus'?-1:a==='plus'?1:-99);v.y=scrollY;return render(true)}
 if(a==='no-promo'){promo=null;save('promo'+userKey(),null);return render()}
 if(a==='checkout'){
   if(!s.client)return login();
   if(!cart.length)return;
   if(promo?.kind==='gift'&&!gift())throw Error('Добавьте подходящий товар или уберите купон');
   if(promo?.discount>0&&!discountSubtotal())throw Error('Скидка действует на товары до '+byn(discountItemLimit())+' включительно. Добавьте подходящий товар или уберите промокод.');
   return go('checkout',{requestId:crypto.randomUUID()});
 }
 if(a==='review'){
  const items=s.orders.find(o=>o.id===k)?.reviewItems?.filter(i=>!i.reviewed)||[];
  if(!items.length)return toast('Вы уже оставили отзывы о товарах этого заказа');
  return modal('Ваш отзыв о товаре',`<form id="review" class="form"><input type="hidden" name="orderId" value="${esc(k)}"><label>Товар из заказа<select name="productId">${items.map(i=>`<option value="${esc(i.id)}">${esc(i.name)}</option>`).join('')}</select></label><div id="review-item">${reviewProduct(items[0],false)}</div><label>Оценка<select name="rating">${[5,4,3,2,1].map(n=>`<option value="${n}">${'★'.repeat(n)}</option>`).join('')}</select></label>
  <label>Впечатления<textarea name="text" rows="4" maxlength="1800" placeholder="Как подошёл товар и что хотелось бы улучшить?" required></textarea></label><p class="hint">После проверки опубликуем ваше имя, оценку, текст и сведения о товаре.</p><button class="primary">Отправить отзыв</button></form>`);
 }
 if(a==='more-china'){
   resetBatch($('#china'));
   $('#china-items').insertAdjacentHTML('beforeend',chinaItem());numberChina();
   $('#china-items').lastElementChild.scrollIntoView({block:'center',behavior:motion?'smooth':'instant'});return;
 }
 if(a==='drop-china'){
   const container=$('#china-items');
   if(container.children.length>1){resetBatch($('#china'));button.closest('fieldset').remove();numberChina()}
   return;
 }
 if(a==='orders'||a==='china'){
   if(a==='orders'&&!s.client)return login();
   await sync;await refresh();
 }
 if(a in pages||a==='admin')return go(a);
}
document.addEventListener('click',async e=>{
 const button=e.target.closest('button[data-act]');
 if(!button||button.closest('.adm-panel')||button.disabled||busy)return;
 try{await handle(button.dataset.act,button)}catch(err){if(err.name!=='AbortError')toast(err.message)}
});
sheet.addEventListener('click',e=>{if(e.target===sheet){const r=sheet.getBoundingClientRect();if(e.clientY<r.top||e.clientY>r.bottom||e.clientX<r.left||e.clientX>r.right)sheet.close()}});
document.addEventListener('input',e=>{if(e.target.id==='search'){here().q=e.target.value;$('#results').innerHTML=matching()}});
document.addEventListener('change',e=>{
 const target=e.target;
 if(target.closest('.adm-panel,.rw'))return;
 if(target.name==='productId'&&target.closest('#review')){const order=s.orders.find(o=>o.id===$('#review [name=orderId]').value);const item=order?.reviewItems.find(i=>i.id===target.value);if(item)$('#review-item').innerHTML=reviewProduct(item,false)}
 if(target.name==='payment')target.closest('.pay').querySelector('.pay-select').innerHTML=paySelect(target.value);
 if(target.closest('#china'))resetBatch($('#china'));
 if(target.name==='photo'){delete target.closest('fieldset').dataset.photo;target.nextElementSibling.textContent=target.files[0]?.name||'Выбрать фото'}
 if(target.name==='delivery'){
   const show=target.value==='delivery';
   $('#delivery').hidden=!show;$('#delivery').disabled=!show;
 }
 if(['size','color'].includes(target.name)&&target.closest('#product'))refreshVariant(target.closest('#product'),find(here().id));
 if(target.name==='format'){const p=find(here().id);$('#detailprice').innerHTML=allPrices(target.value==='Отливант'?p.samplePrice:p.price)}
});
document.addEventListener('submit',async e=>{
 const form=e.target,formId=form.getAttribute('id');
 if(form.closest('.adm-panel,.rw'))return;
 e.preventDefault();
 if(busy)return;
 const fd=Object.fromEntries(new FormData(form)),submit=e.submitter;
 const original=submit?.innerHTML;
 busy=true;
 if(submit){submit.disabled=true;submit.textContent=formId==='china'?'Считываем цены…':'Секунду…'}
 try{
  if(form.matches('.correction,.china-payment'))return await reviseChina(form,fd);
  switch(formId){
   case 'bonus':bonus=Number(fd.amount);here().y=scrollY;render(true);break;
   case 'claim-payment':{
     const path='/api/orders/'+encodeURIComponent(fd.id)+'/payment-claim';
     const file=form.querySelector('[name=receipt]').files[0];
     await api(path,file||{});
     sheet.close();await refresh();go('orders',{target:fd.id},true);toast('Оплата передана на проверку');break;
   }
   case 'cancel':{
     const r=await api('/api/orders/'+fd.id+'/cancel',{confirmed:true,reason:fd.reason});
     sheet.close();await refresh();render();toast(r.order.cancelRequested?'Запрос отправлен менеджеру':'Заказ отменён');break;
   }
   case 'product':add(fd);break;
   case 'filters':Object.assign(here(),fd);render();break;
   case 'promo':{
     if(!s.client){login();break}
     const r=await api('/api/validate-promocode',fd);
     if(!r.valid)throw Error('Промокод не действует');
     promo={code:fd.code.trim().toUpperCase(),...r};save('promo'+userKey(),promo);render();break;
   }
   case 'china-withdraw':{
     await api('/api/china/'+encodeURIComponent(fd.id)+'/withdraw',{confirmed:true});
     sheet.close();await refresh();go('orders',{target:fd.id},true);toast('Заявка отменена');break;
   }
   case 'china-checkout':{
     const result=await api('/api/china/'+encodeURIComponent(fd.quoteId)+'/checkout',{...fd,saveAddress:fd.saveAddress==='on',expectedTotal:Number(fd.expectedTotal)});
     await refresh().catch(()=>{});haptic('medium');go('receipt',{result},true);break;
   }
   case 'checkout':{
     await sync;
     const result=await api('/api/checkout',{...fd,saveAddress:fd.saveAddress==='on',requestId:here().requestId,items:cart,code:promo?.code||'',expectedTotal:total(),bonusSpent:spent()});
     cart=[];promo=null;bonus=0;save('promo'+userKey(),null);save(userKey(),{cart,favorites});
     s.orders.unshift(result.order);await refresh().catch(()=>{});
     haptic('medium');go('receipt',{result},true);break;
   }
   case 'notifications':await api('/api/account/notifications',{favorites:form.elements.favorites.checked,cart:form.elements.cart.checked});await refresh();sheet.close();render();toast('Настройки уведомлений сохранены');break;
   case 'support':await api('/api/support',fd);toast('Отправлено. Ответ придёт в Telegram.');form.reset();break;
   case 'address':await api('/api/account/address',{address:fd});await refresh();render();toast('Адрес сохранён');break;
   case 'review':await api('/api/reviews',{...fd,rating:Number(fd.rating)});await refresh();render();toast('Спасибо! Отзыв отправлен на проверку.');break;
   case 'china':await submitChina(form);break;
  }
 }catch(err){
   const warn=document.createElement('p');warn.setAttribute('role','alert');warn.className='error';warn.textContent=err.message;
   form.querySelector('.error')?.remove();form.append(warn);
   if(!sheet.open)toast(err.message);
 }finally{busy=false;if(submit){submit.disabled=false;submit.innerHTML=original}}
});
async function start(){
 const slow=setTimeout(()=>{if($('#waitText'))$('#waitText').textContent='Магазин просыпается. Иногда на это нужна минута…'},3500);
 try{
  tg?.ready();if(tg?.initData){tg.expand();tg.BackButton?.onClick(back);setTheme()}
  await refresh();
  const local=load(userKey(),{});
  cart=s.client?.cart??local.cart??[];favorites=s.client?.favorites??local.favorites??[];fixCart();
  const stored=load('promo'+userKey(),null);
  if(stored&&s.client&&stored.code){
    const checked=await api('/api/validate-promocode',{code:stored.code}).catch(()=>null);
    if(checked?.valid)promo={code:stored.code,...checked};
  }
  const params=new URLSearchParams(location.search);
  const target=tg?.initDataUnsafe?.start_param||'';
  const product=target.startsWith('p_')?target.slice(2):params.get('product');
  if(params.has('admin')&&s.isAdmin)stack.push({page:'admin'});
  else if(params.has('rewardsAdmin')&&s.isAdmin)stack.push({page:'rewards',admin:true,tab:'settings'});
  else if(params.has('orders')&&s.client)stack.push({page:'orders',target:params.get('chinaId')});
  else if(params.has('giveaways')||params.has('wheel')||params.has('bonus')||params.has('rewards')){
    const tab=params.has('giveaways')?'draws':params.has('bonus')?'wallet':params.get('rewards')||params.get('wheel');
    stack.push({page:'rewards',tab:['wallet','super','draws'].includes(tab)?tab:'weekly'});
  }
  else if(params.has('china'))stack.push({page:'china'});
  else if(params.has('profile'))stack.push({page:'profile'});
  else if(product&&find(product))stack.push({page:'product',id:product});
  await render();
 }catch(e){
  root.innerHTML=`<div class="empty"><div>${icon('refresh-cw',32)}</div><h2>Магазин на паузе</h2><p>${esc(e.message)}</p><a class="primary" href="${esc(location.pathname+location.search)}">Попробовать ещё раз</a><a href="https://t.me/bananchick666">Написать в поддержку</a></div>`;
 }finally{clearTimeout(slow)}
}
start();

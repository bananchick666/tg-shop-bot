const tg=window.Telegram?.WebApp;
const syncViewport=()=>{document.body.classList.toggle('keyboard',!!window.visualViewport&&window.innerHeight-window.visualViewport.height>130)};
window.visualViewport?.addEventListener('resize',syncViewport);
const $=q=>document.querySelector(q);
const root=$('#root'),head=$('#head'),nav=$('#nav'),sheet=$('#sheet');
const esc=value=>String(value??'').replace(/[<>"'&]/g,c=>({'<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;','&':'&amp;'}[c]));
const icon=(name,size=22)=>`<svg width="${size}" height="${size}" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><use href="/assets/icons.svg#${name}"/></svg>`;
const categories={shoes:'Обувь',clothes:'Одежда',tech:'Техника и аксессуары',perfume:'Духи'};
const subs={'t-shirts':'Футболки и майки',longsleeves:'Лонгсливы',hoodies:'Кофты и свитшоты',sweaters:'Свитера',jackets:'Куртки и пуховики',vests:'Жилетки',pants:'Штаны и джинсы',shorts:'Шорты',shirts:'Рубашки',accessories:'Аксессуары'};
const tabs={home:['house','Главная'],catalog:['layout-grid','Каталог'],favorites:['heart','Избранное'],cart:['shopping-bag','Корзина'],profile:['user-round','Профиль']};
const status={new:'Новый',confirmed:'Подтверждён',sent:'Отправлен',completed:'Завершён',cancelled:'Отменён'};
const payments={cash:'Наличные',card:'Карта или ЕРИП',crypto:'Криптовалюта'};
const pref=(key,def='')=>{try{return decodeURIComponent(document.cookie.split('; ').find(x=>x.startsWith(key+'='))?.split('=')[1]||def)}catch{return def}};
function cookie(key,value,days=180){document.cookie=key+'='+encodeURIComponent(value)+'; Max-Age='+days*86400+'; Path=/; SameSite=Lax'+(location.protocol==='https:'?'; Secure':'')}
const save=(key,value)=>{try{localStorage.setItem('shop-v2/'+key,JSON.stringify(value))}catch{}};
const load=(key,def)=>{try{return JSON.parse(localStorage.getItem('shop-v2/'+key))??def}catch{return def}};
let currency=['BYN','USD','RUB'].includes(pref('shop_currency'))?pref('shop_currency'):'BYN';
let motion=pref('shop_motion',matchMedia('(prefers-reduced-motion: reduce)').matches?'off':'on')==='on';
document.body.classList.toggle('still',!motion);
let s={},cart=[],favorites=[],promo=null,stack=[{page:'home'}],timer,busy=false,spinning=false;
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
async function api(path,body,method=body?'POST':'GET'){
 const headers={'X-Telegram-Init-Data':tg?.initData||''};
 if(body&&!(body instanceof Blob)){headers['Content-Type']='application/json';body=JSON.stringify(body)}
 let response;
 try{response=await fetch(path,{method,headers,body,signal:AbortSignal.timeout(45000)})}
 catch{throw Error('Нет связи с магазином. Проверьте интернет и повторите попытку.')}
 const data=await response.json().catch(()=>({error:'Сервер ещё просыпается. Повторите через минуту.'}));
 if(!response.ok||data.error)throw Error(data.error||'Не удалось выполнить запрос');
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
 nav.hidden=page==='admin';
 const active=page in tabs?page:['product','preorders','search'].includes(page)?'catalog':page==='checkout'?'cart':page==='wheel'?'home':'profile';
 nav.innerHTML=`<div class="tabs">${Object.entries(tabs).map(([k,[i,label]])=>`<button data-act="${k}" ${k===active?'aria-current="page"':''}><span>${icon(i,23)}${k==='cart'&&badge?`<b>${badge}</b>`:''}</span>${label}</button>`).join('')}</div>`;
}
const empty=(glyph,title,desc,action='catalog',label='В каталог')=>`<div class="empty"><div>${icon(glyph,34)}</div><h2>${title}</h2><p>${desc}</p>${btn(action,label,'primary')}</div>`;
const special=()=>`<div class="special"><button data-act="china"><span class="special-art">${icon('package',29)}</span><span>Заказать из Китая<small>Расчёт по фото и ссылке</small></span>${icon('arrow-up-right',20)}</button>
<button data-act="preorders"><span class="special-art">${icon('clock-3',29)}</span><span>Предзаказ<small>Товары под заказ</small></span>${icon('arrow-up-right',20)}</button></div>`;
function home(){
 const max=Math.max(...s.wheel.segments);
 return `${s.wheel.enabled?`<button class="hero" data-act="wheel">
 <span class="hero-copy"><b>Колесо<br>фортуны</b><span>${s.spin?'Ваш результат за сегодня':max?'Скидка до '+max+'% каждый день':'Одна попытка в день'}</span>
 <strong>${s.spin?'Мой результат':'Крутить'} ${icon('arrow-up-right',19)}</strong></span></button>`:''}
 <div class="section"><h1>Категории</h1>${btn('catalog','Все товары '+icon('arrow-right',16),'link')}</div>
 <div class="categories">${Object.entries(categories).map(([id,name])=>`<button class="cat" data-act="cat:${id}"><img src="/assets/${id}.webp" width="554" height="554" alt=""><span>${name}</span><i>${icon('arrow-up-right',17)}</i></button>`).join('')}</div>
 ${special()}
 ${s.products.length?`<div class="section"><h2>Новинки</h2>${btn('catalog','Смотреть все','link')}</div>${grid(s.products.slice(0,4))}`:''}
 <div class="rows">${row('reviews','star','Отзывы',s.reviews.length?'Опубликовано отзывов · '+s.reviews.length:'Покупки глазами клиентов')}${row('support','truck','Доставка и оплата','Гомель и вся Беларусь')}</div>
 <footer>${btn('privacy','Конфиденциальность и cookie','link')}</footer>`;
}
function grid(list){
 return `<div class="products">${list.map(p=>`<article class="product">
 <button data-act="product:${p.id}"><div><img loading="lazy" src="${esc(p.images[0]||'/assets/'+p.category+'.webp')}" alt="">${p.stock===0?`<small>${p.preorder?'Предзаказ':'Нет в наличии'}</small>`:''}</div>
 <strong>${money(p.price)}</strong><span>${esc([p.brand,p.name].filter(Boolean).join(' · '))}</span></button>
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
 if(v.page==='favorites')return '<h1>Избранное</h1>'+matching();
 const pills=(obj,key)=>`<div class="scroll">${Object.entries(obj).map(([k,name])=>btn('filter-'+key+':'+k,esc(name),'pill '+((v[key]||'')===k?'active':''))).join('')}</div>`;
 return `<h1>${v.page==='preorders'?'Предзаказ':v.page==='search'?'Поиск':categories[v.cat]||'Каталог'}</h1>
 <div class="searchline"><label>${icon('search',20)}<input type="search" id="search" aria-label="Поиск товаров" placeholder="Название, бренд или размер" value="${esc(v.q)}"></label>${ib('filters','Фильтры','sliders-horizontal','round '+(v.brand||v.size||v.min||v.max||v.sort?'lit':''))}</div>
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
function detail(){
 const p=find(here().id);
 if(!p)return empty('package','Товар недоступен','Возможно, он уже продан.');
 const choices=(key,title,list)=>!list.length?'':`<fieldset><legend>${title}</legend>${list.map((x,i)=>`<label class="choice"><input type="radio" name="${key}" required value="${esc(x)}" ${i?'':'checked'}><span>${esc(x)}</span></label>`).join('')}</fieldset>`;
 return `<div class="detail"><div><div class="gallery">${(p.images.length?p.images:['/assets/'+p.category+'.webp']).map(img=>`<img src="${esc(img)}" alt="${esc(p.name)}">`).join('')}</div>${p.images.length>1?'<p class="hint">Листайте фото вбок · '+p.images.length+'</p>':''}</div>
 <form id="product" class="form"><div class="section"><h1>${esc(p.name)}</h1>${ib('fav:'+p.id,'В избранное','heart','round fav '+(favorites.includes(p.id)?'on':''))}</div>
 <span>${esc(p.brand)} · ${p.stock===0?p.preorder?'Предзаказ':'Нет в наличии':p.stock==null?'В наличии':'В наличии · '+p.stock}</span>
 <strong class="price" id="detailprice">${allPrices(p.price)}</strong><p class="preserve">${esc(p.description)}</p>
 ${p.samplePrice?choices('format','Формат',['Флакон','Отливант']):''}${choices('size','Размер',p.sizes)}${choices('color','Цвет',p.colors)}
 <button class="primary" ${p.stock===0&&!p.preorder?'disabled':''}>${icon('shopping-bag',19)} ${p.stock===0&&p.preorder?'В корзину для предзаказа':'В корзину'}</button>${btn('share','Поделиться товаром','secondary','share-2')}</form></div>`;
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
 favorites=favorites.filter(id=>find(id));
}
function changeQty(i,delta){
 const item=cart[i],p=find(item.id);
 if(delta>0){
   if(item.qty>=99)throw Error('До 99 штук в одной позиции');
   if(p.stock!=null&&!(p.stock===0&&p.preorder)&&cart.filter(x=>x.id===p.id).reduce((n,x)=>n+x.qty,0)>=p.stock)throw Error('Больше нет в наличии');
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
const total=()=>Math.round(subtotal()*(100-(promo?.discount||0))/100)/100;
function summary(){return `<div class="summary"><span>Товары <b>${byn(subtotal()/100)}</b></span>${promo?`<span>Скидка ${promo.discount}% <b>−${byn(subtotal()/100-total())}</b></span>`:''}<strong>Итого <b>${byn(total())}</b></strong>${currency!=='BYN'?'<small>'+money(total())+'</small>':''}</div>`}
function cartPage(){
 fixCart();
 if(!cart.length)return '<h1>Корзина</h1>'+empty('shopping-bag','Корзина пока пуста','Добавьте товары из каталога или оформите заявку на заказ из Китая.')+special();
 return `<h1>Корзина</h1><div class="basket"><div>${cart.map((v,i)=>{
   const p=find(v.id);return `<article class="basket-item">
    <button data-act="product:${p.id}"><img width="100" height="112" src="${esc(p.images[0]||'/assets/'+p.category+'.webp')}" alt="${esc(p.name)}"></button>
    <div><b>${esc(p.name)}</b><small>${esc([v.size,v.color,v.sample?'Отливант':'',p.stock===0?(p.preorder?'Предзаказ':'Распродано'):''].filter(Boolean).join(' · '))}</small>
    <div class="stepper">${ib('minus:'+i,'Уменьшить','minus','bare')}${v.qty}${ib('plus:'+i,'Увеличить','plus','bare')}</div></div>
    <div>${ib('remove:'+i,'Убрать','trash-2','bare')}<b>${money((v.sample?p.samplePrice:p.price)*v.qty)}</b></div></article>`}).join('')}</div>
    <div class="box">${promo?row('no-promo','x','Скидка '+promo.discount+'%','Убрать промокод'):`<form id="promo" class="inline"><input name="code" maxlength="32" aria-label="Промокод" placeholder="Промокод" required><button>Применить</button></form>`}
    ${s.spin?.discount&&!s.spin.used&&promo?.code!==s.spin.code?btn('use-spin','Скидка колеса '+s.spin.discount+'%','secondary','gift'):''}
    ${summary()}${btn('checkout','Оформить заказ','primary','arrow-right')}<p class="hint">Стоимость доставки согласуем отдельно.</p></div></div>`;
}
const field=(name,label,attrs='')=>`<label>${label}<input name="${name}" ${attrs}></label>`;
function checkoutPage(){
 const pre=cart.some(v=>find(v.id)?.stock===0);
 return `<h1>${pre?'Предзаказ':'Оформление'}</h1>
 <form id="checkout" class="basket form"><div class="form"><h2>Как получить</h2>
 <label class="radio"><input type="radio" name="delivery" value="pickup" checked>Самовывоз в Гомеле</label>
 <label class="radio"><input type="radio" name="delivery" value="delivery">Европочта по Беларуси</label>
 <fieldset class="form" id="delivery" hidden disabled>
 ${field('lastName','Фамилия','required maxlength="80" autocomplete="family-name"')}
 ${field('firstName','Имя','required maxlength="80" autocomplete="given-name"')}
 ${field('middleName','Отчество, если есть','maxlength="80" autocomplete="additional-name"')}
 ${field('phone','Телефон','type="tel" required maxlength="32" autocomplete="tel" placeholder="+375"')}
 ${field('europostAddress','Город и отделение Европочты','required maxlength="300"')}
 </fieldset>
 <h2>Как оплатить</h2>${Object.entries(payments).map(([v,n])=>`<label class="radio"><input type="radio" name="payment" value="${v}" ${v==='cash'?'checked':''}>${n}</label>`).join('')}
 <p class="hint">Перевод по реквизитам после подтверждения. Не присылайте данные своей карты, CVV или коды из SMS.</p></div>
 <div class="box">${summary()}<p>Сроки и стоимость доставки согласуем в Telegram. ${pre?'В заказе есть позиции под заказ.':''}</p>
 <label class="radio"><input type="checkbox" required>Согласен на обработку данных для заказа</label>${btn('terms','Политика конфиденциальности','link')}
 <button class="primary">Отправить заказ ${icon('arrow-right',19)}</button></div></form>`;
}
function receipt(){
 const {order,details,notified}=here().result;
 return `<div class="narrow"><div class="success">${icon('check',36)}</div><h1>Заказ принят</h1><p>№ ${order.id} · ${byn(order.total)}</p>
 <p>Проверяйте статус в профиле. Дождитесь подтверждения магазина перед оплатой.</p>
 ${order.payment!=='cash'?`<div class="box"><h2>${payments[order.payment]}</h2><p class="preserve">${esc(details||'Менеджер пришлёт реквизиты в Telegram.')}</p></div>`:''}
 ${notified===false?'<p>Заказ сохранён, но Telegram не подтвердил доставку сообщения. Напишите нам номер заказа.</p>':''}${contact()}${btn('orders','Мои заказы')}</div>`;
}
function wheel(){
 if(!s.wheel.enabled)return empty('gift','Пауза','Колесо временно отключено.');
 const r=s.spin, segments=s.wheel.segments,n=segments.length;
 const gradient=segments.map((v,i)=>`${i%2?'#1e1e1f':'var(--lime)'} ${i*360/n}deg ${(i+1)*360/n}deg`).join(',');
 return `<div class="wheelpage"><h1>Колесо фортуны</h1><p>Одна попытка в день. Скидка действует до полуночи по Минску.</p>
 <div class="wheel-wrap"><div class="rotor" style="background:conic-gradient(${gradient})">${segments.map((v,i)=>`<b style="transform:rotate(${(i+.5)*360/n}deg);color:${i%2?'#fff':'#111'}">${v?v+'%':'—'}</b>`).join('')}</div><i class="hub">✱</i></div>
 <div id="wheel-result">${r?award(r):btn('spin','Крутить колесо','primary','rotate-cw')}</div><p class="hint">Шанс каждого сектора одинаковый. Прочерк означает, что скидка не выпала.</p></div>`;
}
function award(r){
 return (r.discount?`<h2>Скидка ${r.discount}%</h2>${r.used?'<p>Скидка использована.</p>':`<p>Личный промокод на один заказ.</p>${btn('copy-spin',esc(r.code),'secondary','copy')}${btn('use-spin','Применить в корзине')}`}`:'<h2>Сегодня без скидки</h2>')+'<p>Новая попытка в 00:00 по Минску.</p>';
}
async function spin(){
 if(spinning||s.spin)return;
 if(!s.client)return login();
 spinning=true;
 const rotor=$('.rotor');
 try{
  const result=await api('/api/spin',{});
  const old=here();s.spin=result;
  if(old.page!=='wheel')return;
  if(result.segments.join()!==s.wheel.segments.join()){s.wheel.segments=result.segments;render();return}
  const angle=1800-(result.index+.5)*360/result.segments.length;
  const anim=rotor.animate([{transform:'rotate(0)'},{transform:'rotate('+angle+'deg)'}],{duration:motion?3600:1,easing:'cubic-bezier(.15,.64,.13,1)',fill:'forwards'});
  await anim.finished;
  if(result.discount&&!promo){promo={code:result.code,discount:result.discount};save('promo'+userKey(),promo)}
  if(here()===old){$('#wheel-result').innerHTML=award(result);haptic('medium')}
 }finally{spinning=false}
}
const faq=[
 ['Как оформить заказ?','Выберите товар, размер и цвет, добавьте его в корзину. Укажите способ получения и оплаты. Мы пришлём номер заказа в Telegram.'],
 ['Где забрать покупку?','Самовывоз в Гомеле. Точное место и время согласуем после заказа. По Беларуси отправляем Европочтой, доставку оплачивают отдельно.'],
 ['Как оплатить?','Наличные, перевод на карту или через ЕРИП и криптовалюта по согласованию. Дождитесь подтверждения суммы и реквизитов. Статус оплаты проверяет менеджер.'],
 ['Как заказать из Китая?','В разделе «Из Китая» укажите ссылку и прикрепите скриншот с ценой в юанях. Для нескольких позиций нажмите «Ещё товар». Расчёт предварительный.'],
 ['Как работает предзаказ?','Выберите товар с пометкой «Предзаказ». После оформления мы подтвердим доступность, сроки и окончательную цену.'],
 ['Что делать с промокодом?','Введите код в корзине. Скидки не суммируются. Выигрыш колеса действует на один заказ в день получения.'],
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
 <div class="rows">${row('orders','package','Мои заказы','Покупки и заявки из Китая')}${row('favorites','heart','Избранное')}${s.wheel.enabled?row('wheel','gift','Колесо фортуны'):''}${row('reviews','star','Отзывы')}</div>
 <div class="rows">${row('currency','banknote','Валюта',currency)}${row('motion','sparkles','Анимации',motion?'Включены':'Отключены')}${row('support','headset','Поддержка')}${row('privacy','circle-help','Конфиденциальность и cookie')}</div>${contact()}</div>`;
}
function orders(){
 const list=s.orders.map(o=>`<article class="box"><small>${date(o.createdAt)} · ${status[o.status]}</small><h2>${o.preorder?'Предзаказ':'Заказ'} ${o.id}</h2>
 ${o.items.map(i=>`<p>${esc([i.name,i.size,i.color,i.sample?'Отливант':''].filter(Boolean).join(' · '))} × ${i.qty}</p>`).join('')}
 <b>${byn(o.total)}</b><p>${payments[o.payment]} · ${o.paid?'Оплата получена':'Оплата не подтверждена'} · ${o.delivery==='pickup'?'Гомель':'Европочта'}</p>
 ${o.status==='completed'&&!o.reviewed?btn('review:'+o.id,'Оставить отзыв','secondary','star'):''}</article>`);
 return `<div class="narrow"><h1>Мои заказы</h1>${list.join('')}${s.china.length?'<h2>Из Китая</h2>'+s.china.map(estimateCard).join(''):''}${!list.length&&!s.china.length?empty('package','Пока нет заказов','Здесь будут ваши покупки, предзаказы и заявки из Китая.'):''}</div>`;
}
function reviews(){
 return `<div class="narrow"><h1>Отзывы</h1><p>После получения заказа можно оставить отзыв в разделе «Мои заказы».</p>
 ${s.reviews.map(r=>`<article class="box"><small>${date(r.createdAt)}</small><h3>${esc(r.name)} · ${'★'.repeat(r.rating)}</h3><p class="preserve">${esc(r.text)}</p></article>`).join('')||'<h2>Пока нет отзывов</h2>'}${btn('orders','Мои заказы','secondary')}</div>`;
}
const terms=()=>`<p>Магазин ${esc(s.brand)} получает от Telegram идентификатор, имя и имя пользователя. Они нужны для доступа, номера клиента, сохранения корзины, избранного, скидок и связи с вами.</p>
<p>Для доставки мы также сохраняем указанные вами ФИО, телефон и отделение Европочты. Для заявок из Китая обрабатываем ссылки и фотографии на сервере. Загружайте только фото товара без посторонних личных данных. После проверки отзыва публикуются имя, оценка и текст.</p>
<p>Заказы и обращения получает владелец через Telegram. Для исполнения заказа данные о доставке могут передаваться перевозчику. Сервер работает на Render, данные хранятся в зашифрованном виде в Supabase, регион Франкфурт, Германия. Обработка может происходить за пределами Беларуси.</p>
<p>Сведения хранятся до выполнения заказа и пока нужны для истории покупок, поддержки и исполнения обязательных требований закона. Чтобы исправить или удалить данные либо отозвать согласие, напишите владельцу. Потребуется подтвердить принадлежность аккаунта.</p>
<p>Мы используем функциональные cookie на 180 дней только при выборе валюты и анимаций. Локальное хранилище запоминает корзину, избранное и скидку. Рекламных и аналитических cookie нет.</p>${contact()}`;
function privacy(){return `<div class="narrow"><h1>Конфиденциальность и cookie</h1>${terms()}${btn('clear','Сбросить настройки и локальные данные','secondary')}</div>`}

function chinaItem(){
 return `<fieldset class="china-item box form"><div class="section"><h2>Товар</h2>${ib('drop-china','Убрать товар','x')}</div>${field('url','Ссылка на товар','type="url" required maxlength="2048" placeholder="https://item.taobao.com/…"')}
 <label>Фото товара с ценой<input type="file" name="photo" accept="image/jpeg,image/png,image/webp" required><span class="uploadlabel">${icon('image-plus',20)} Выбрать фото до 6 МБ</span></label></fieldset>`;
}
function estimateCard(r){
 return `<article class="box"><small>${date(r.createdAt)} · ${r.status==='pending'?'Уточняем цену':r.status==='estimated'?'Предварительный расчёт':'Менеджер обновил расчёт'}</small><h2>Заявка ${esc(r.id)}</h2>
 ${r.items.map((v,i)=>`<p>${i+1}. ${v.cny==null?'Цена уточняется':num(v.cny)+' CNY'} · ≈ ${v.kg} кг</p>`).join('')}
 <div class="summary"><span>Товары<b>${r.goods==null?'Уточняются':byn(r.goods)}</b></span><span>Общий вес<b>≈ ${r.kg} кг</b></span>
 <span>Доставка<b>≈ ${byn(r.shipping)}</b></span>${r.total==null?'<p>Цена не распознана однозначно. Менеджер проверит фото и пришлёт расчёт через бота.</p>':'<strong>Итого ≈ '+allPrices(r.total)+'</strong>'}</div>
 <small>1 CNY = ${num(r.rate)} BYN. Вес и доставка ориентировочные, окончательную сумму согласуем индивидуально.</small></article>`;
}
function chinaPage(){
 return `<div class="narrow"><h1>Заказать из Китая</h1>
 <p>Пришлите ссылку и фото для каждого товара. На скриншоте должна быть видна одна цена в юанях, например ¥ 129.90.</p>
 <div class="notice">${icon('truck')}<div>1 CNY = ${num(s.rates.CNY)} BYN · 20 BYN за кг<small>Оценка примерная. Если вес определить нельзя, считаем по 0,5 кг за товар. Итог согласуем индивидуально.</small></div></div>
 <form id="china" class="form"><div id="china-items">${chinaItem()}</div>${btn('more-china','Ещё товар','secondary','plus')}
 <p class="hint">До 5 позиций. Мы обработаем фото и передадим заявку менеджеру. Не загружайте личные данные.</p>
 <button class="primary">Отправить на расчёт ${icon('arrow-right',19)}</button></form>
 ${s.china.map(estimateCard).join('')}</div>`;
}
async function submitChina(form){
 if(!s.client)return login();
 const items=[];
 for(const item of form.querySelectorAll('fieldset')){
   const file=item.querySelector('[name=photo]').files[0];
   if(file.size>6291456)throw Error('Фото должно быть до 6 МБ');
   const {url:photo}=await api('/api/china/media',file);
   items.push({photo,url:item.querySelector('[name=url]').value.trim()});
 }
 const result=await api('/api/china',{items});
 s.china.unshift(result);go('estimate',{result});
}
const pages={home,catalog,search:catalog,favorites:catalog,preorders:catalog,product:detail,cart:cartPage,checkout:checkoutPage,receipt,wheel,support,profile,orders,reviews,privacy,china:chinaPage,
 estimate:()=>`<div class="narrow"><h1>Заявка принята</h1>${estimateCard(here().result)}${contact()}${btn('orders','Мои заказы')}</div>`};
async function render(restore=false){
 if(sheet.open)sheet.close();
 chrome();
 const v=here();
 if(v.page==='admin'&&s.isAdmin){
   if(!$('#admin-css'))document.head.insertAdjacentHTML('beforeend','<link id="admin-css" rel="stylesheet" href="/admin.css?v=2">');
   root.innerHTML='<div class="waiting">Загружаем управление…</div>';
   try{
     const {mountAdmin}=await import('/admin.js?v=2');
     if(here()===v)await mountAdmin(root,{api,toast,icon,esc,refresh,back,categories,subs});
   }catch(e){root.innerHTML=empty('circle-alert','Не удалось открыть',esc(e.message),'back','Вернуться')}
 }else root.innerHTML=(pages[v.page]||home)();
 if(!restore&&motion)root.animate([{opacity:.55,transform:'translateY(5px)'},{opacity:1,transform:'translateY(0)'}],{duration:185,easing:'ease-out'});
 window.scrollTo(0,restore?v.y||0:0);
 if(v.page==='search')$('#search')?.focus({preventScroll:true});
}
async function handle(action,button){
 const [a,k]=action.split(':');
 const v=here();
 if(a==='close')return sheet.close();
 if(a==='back'||a==='back-catalog'){if(a==='back-catalog')sheet.close();return back()}
 if(a in tabs)return go(a,{},true);
 if(a==='admin'&&!s.isAdmin)return;
 if(a==='currency'){
   modal('Валюта',`<p>Сумма заказа фиксируется в BYN. Остальные цены ориентировочные.</p>${['BYN','USD','RUB'].map(n=>row('currency-set:'+n,n===currency?'check':'banknote',n,n==='BYN'?'Белорусский рубль':n==='USD'?'1 USD = '+num(s.rates.USD)+' BYN':'1 BYN = '+num(s.rates.RUB)+' RUB')).join('')}`);
   return;
 }
 if(a==='currency-set'){currency=k;cookie('shop_currency',k);sheet.close();if(['checkout','china'].includes(v.page))chrome();else render();return}
 if(a==='motion'){motion=!motion;cookie('shop_motion',motion?'on':'off');document.body.classList.toggle('still',!motion);return render()}
 if(a==='clear'){
   for(const name of ['shop_motion','shop_currency'])cookie(name,'',0);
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
 if(a==='spin')return spin();
 if(a==='copy-spin'){await navigator.clipboard.writeText(s.spin.code);toast('Промокод скопирован');return}
 if(a==='use-spin'){promo={code:s.spin.code,discount:s.spin.discount};save('promo'+userKey(),promo);return go('cart',{},true)}
 if(a==='checkout'){
   if(!s.client)return login();
   if(!cart.length)return;
   return go('checkout',{requestId:crypto.randomUUID()});
 }
 if(a==='review'){
  return modal('Ваш отзыв',`<form id="review" class="form"><input type="hidden" name="orderId" value="${esc(k)}"><label>Оценка<select name="rating">${[5,4,3,2,1].map(n=>`<option value="${n}">${'★'.repeat(n)}</option>`).join('')}</select></label>
  <label>Впечатления<textarea name="text" rows="4" maxlength="1800" required></textarea></label><p class="hint">После проверки опубликуем ваше имя, оценку и текст.</p><button class="primary">Отправить</button></form>`);
 }
 if(a==='more-china'){if($('#china-items').children.length<5)$('#china-items').insertAdjacentHTML('beforeend',chinaItem());else toast('До 5 товаров в одной заявке');return}
 if(a==='drop-china'){if($('#china-items').children.length>1)button.closest('fieldset').remove();return}
 if(a==='orders'||a==='china'||a==='wheel'){
   if(a==='orders'&&!s.client)return login();
   await sync;await refresh();
 }
 if(a in pages||a==='admin')return go(a);
}
document.addEventListener('click',async e=>{
 const button=e.target.closest('button[data-act]');
 if(!button||button.closest('.adm-panel')||button.disabled||busy)return;
 if(button.dataset.act==='spin'&&spinning)return;
 try{await handle(button.dataset.act,button)}catch(err){if(err.name!=='AbortError')toast(err.message)}
});
sheet.addEventListener('click',e=>{if(e.target===sheet){const r=sheet.getBoundingClientRect();if(e.clientY<r.top||e.clientY>r.bottom||e.clientX<r.left||e.clientX>r.right)sheet.close()}});
document.addEventListener('input',e=>{if(e.target.id==='search'){here().q=e.target.value;$('#results').innerHTML=matching()}});
document.addEventListener('change',e=>{
 const target=e.target;
 if(target.closest('.adm-panel'))return;
 if(target.name==='photo'){target.nextElementSibling.textContent=target.files[0]?.name||'Выбрать фото до 6 МБ'}
 if(target.name==='delivery'){
   const show=target.value==='delivery';
   $('#delivery').hidden=!show;$('#delivery').disabled=!show;
 }
 if(target.name==='format'){const p=find(here().id);$('#detailprice').innerHTML=allPrices(target.value==='Отливант'?p.samplePrice:p.price)}
});
document.addEventListener('submit',async e=>{
 const form=e.target;
 if(form.closest('.adm-panel'))return;
 e.preventDefault();
 if(busy)return;
 const fd=Object.fromEntries(new FormData(form)),submit=e.submitter;
 const original=submit?.innerHTML;
 busy=true;
 if(submit){submit.disabled=true;submit.textContent=form.id==='china'?'Считываем цены…':'Секунду…'}
 try{
  switch(form.id){
   case 'product':add(fd);break;
   case 'filters':Object.assign(here(),fd);render();break;
   case 'promo':{
     if(!s.client){login();break}
     const r=await api('/api/validate-promocode',fd);
     if(!r.valid)throw Error('Промокод не действует');
     promo={code:fd.code.trim().toUpperCase(),discount:r.discount};save('promo'+userKey(),promo);render();break;
   }
   case 'checkout':{
     await sync;
     const result=await api('/api/checkout',{...fd,requestId:here().requestId,items:cart,code:promo?.code||'',expectedTotal:total()});
     cart=[];promo=null;save('promo'+userKey(),null);save(userKey(),{cart,favorites});
     s.orders.unshift(result.order);if(s.spin?.code&&result.order.code===s.spin.code)s.spin.used=true;
     haptic('medium');go('receipt',{result},true);break;
   }
   case 'support':await api('/api/support',fd);toast('Отправлено. Ответ придёт в Telegram.');form.reset();break;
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
  tg?.ready();if(tg?.initData){tg.expand();tg.BackButton?.onClick(back);if(tg.isVersionAtLeast?.('6.9'))tg.setHeaderColor('#ffffff')}
  await refresh();
  const local=load(userKey(),{});
  cart=s.client?.cart??local.cart??[];favorites=s.client?.favorites??local.favorites??[];fixCart();
  const stored=load('promo'+userKey(),null);
  if(stored&&s.client&&stored.code){
    const checked=await api('/api/validate-promocode',{code:stored.code}).catch(()=>null);
    if(checked?.valid)promo={code:stored.code,discount:checked.discount};
  }
  const params=new URLSearchParams(location.search);
  const target=tg?.initDataUnsafe?.start_param||'';
  const product=target.startsWith('p_')?target.slice(2):params.get('product');
  if(params.has('admin')&&s.isAdmin)stack.push({page:'admin'});
  else if(params.has('china'))stack.push({page:'china'});
  else if(params.has('profile'))stack.push({page:'profile'});
  else if(product&&find(product))stack.push({page:'product',id:product});
  await render();
 }catch(e){
  root.innerHTML=`<div class="empty"><div>${icon('refresh-cw',32)}</div><h2>Магазин на паузе</h2><p>${esc(e.message)}</p><a class="primary" href="${esc(location.pathname+location.search)}">Попробовать ещё раз</a><a href="https://t.me/bananchick666">Написать в поддержку</a></div>`;
 }finally{clearTimeout(slow)}
}
start();

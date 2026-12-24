const names={weekly:'Еженедельное',super:'Суперколесо',wallet:'Мои бонусы',draws:'Розыгрыши',settings:'Награды',manage:'Розыгрыши',accounts:'Счета'};
const kinds={discount:'Скидка, %',bonus:'Бонусы, BYN',gift:'Товар до, BYN'};
const fmt=n=>Number(n).toLocaleString('ru-RU',{maximumFractionDigits:2});
const byn=n=>fmt(n)+' BYN';
const date=t=>new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Minsk',month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'}).format(new Date(t));
const local=t=>new Date(t+10800000).toISOString().slice(0,16);
const value=s=>Number(String(s).trim().replace(',','.'));
const prizeLabel=p=>p.kind==='discount'?'Скидка '+fmt(p.amount)+'%':p.kind==='bonus'?byn(p.amount)+' на счёт':'Товар до '+byn(p.amount)+' в подарок';
const short=p=>p.kind==='discount'?fmt(p.amount)+'%':(p.kind==='bonus'?'+':'до ')+fmt(p.amount);
const pt=(r,angle)=>[180+r*Math.sin(angle*Math.PI/180),180-r*Math.cos(angle*Math.PI/180)];
const arc=(r,from,to)=>`M 180 180 L ${pt(r,from).join(' ')} A ${r} ${r} 0 ${to-from>180?1:0} 1 ${pt(r,to).join(' ')} Z`;
function sectors(prizes){
  // Identical weights repeat for readability. Each prize retains its real total angle.
  let ids=prizes.map((_,i)=>i);
  if(prizes.length===2&&prizes.every(p=>p.weight===50))ids=[0,1,0,1,0,1,0,1];
  if(prizes.map(p=>p.weight).join()==='10,10,10,70')ids=[0,3,3,1,3,3,2,3,3,3];
  let from=0;
  return ids.map((index,i)=>{
    const p=prizes[index],span=3.6*p.weight/ids.filter(n=>n===index).length;
    const start=from;from+=span;
    return {start,span,angle:start+span/2,p,index,i};
  });
}
function face(type,prizes,esc,rotation){
  const premium=type==='super',slices=sectors(prizes);
  const defs=`<defs>
    <linearGradient id="rwedge" x2="95%" y2="100%"><stop stop-color="#fff"/><stop offset=".18" stop-color="#8f949a"/><stop offset=".33" stop-color="#fff"/><stop offset=".6" stop-color="#6c757d"/><stop offset=".83" stop-color="#fff"/><stop offset="1" stop-color="#a1a5a9"/></linearGradient>
    <linearGradient id="rwgold" x2="83%" y2="100%"><stop stop-color="#fff8d8"/><stop offset=".24" stop-color="#c88a38"/><stop offset=".49" stop-color="#ffefb0"/><stop offset=".83" stop-color="#ae6b1f"/><stop offset="1" stop-color="#f8d583"/></linearGradient>
    <radialGradient id="rwdepth"><stop stop-color="#000" stop-opacity=".18"/><stop offset=".67" stop-color="#fff" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".21"/></radialGradient>
    </defs>`;
  const metal=premium?'url(#rwgold)':'url(#rwedge)';
  const ticks=Array.from({length:48},(_,i)=>`<circle cx="180" cy="12" r="${i%4?1.05:2.55}" transform="rotate(${i*7.5} 180 180)" fill="${premium?'#ffde91':'#eff3e8'}"/>`).join('');
  const wedges=slices.map(({p,i,index,start,angle,span})=>{
    const gold=premium&&(prizes.length===4?index!==3:i%2===0);
    const bg=premium?(gold?metal:i%2?'#362735':'#211722'):i%2?'#17191b':'#c3fc10';
    const ink=(premium?gold:!(i%2))?'#141510':premium?'#ffdd9e':'#f9fcff';
    const text=short(p),size=Math.min(span>=33?21:15,Math.floor(Math.min(90,span*2.5)/text.length));
    const relative=(angle+rotation)%360,flip=relative>90&&relative<270?' rotate(180 180 66)':'';
    return `<path d="${arc(158,start,start+span)}" fill="${bg}" stroke="${premium?'#926c3d':'#4c5154'}" stroke-width="1.25"/>
      ${span>=19&&size>=11?`<text x="180" y="66" dominant-baseline="central" text-anchor="middle" fill="${ink}" font-size="${size}" transform="rotate(${angle} 180 180)${flip}">${esc(text)}</text>`:''}`;
  }).join('');
  return `<div class="rw-wheel" aria-hidden="true">
    <svg viewBox="0 0 360 360" class="rw-rotor" style="transform:rotate(${rotation}deg)">${defs}
    <circle cx="180" cy="180" r="178" fill="${metal}"/>
    <circle cx="180" cy="180" r="173" fill="${premium?'#35202c':'#21252b'}"/>
    ${ticks}<circle cx="180" cy="180" r="161" fill="${metal}"/>${wedges}
    <circle cx="180" cy="180" r="158" fill="url(#rwdepth)"/>
    <circle cx="180" cy="180" r="40" fill="#141414"/><circle cx="180" cy="180" r="36" fill="${metal}"/>
    <g stroke="#191619" stroke-width="9" stroke-linecap="round">${[0,60,120].map(a=>`<path d="M180 161V199" transform="rotate(${a} 180 180)"/>`).join('')}</g>
    </svg>
    <svg class="rw-needle" viewBox="0 0 42 46"><path fill="${premium?'#fff0ab':'#c3fc10'}" stroke="#151519" stroke-linejoin="round" stroke-width="2.6" d="M6 3H36Q41 3 39 8L23 42Q21 46 19 42L3 8Q1 3 6 3Z"/></svg>
  </div>`;
}

export async function mountRewards(root,{api,toast,esc,icon,refresh,back,tab='weekly',admin=false,motion=true,applyCoupon,botName,login,guest=false,publicRules}){
  const panel=document.createElement('section');panel.className='rw';root.replaceChildren(panel);
  const el=q=>panel.querySelector(q);
  const tabs=admin?['settings','manage','accounts']:['weekly','super','wallet','draws'];
  if(!tabs.includes(tab))tab=tabs[0];
  const e=v=>esc(String(v??''));
  const glyph=(v,n=18)=>icon(v,n);
  const btn=(key,text,g='',cls='rw-btn')=>`<button type="button" class="${cls}" data-rw="${e(key)}">${g?glyph(g):''}${e(text)}</button>`;
  const line=(left,right)=>`<div class="rw-line"><span>${e(left)}</span><b>${e(right)}</b></div>`;
  let data,prize=null,busy=false,editing=null,attemptId=null,profile=null,rotation=0;
  const moving=()=>motion&&!document.body.classList.contains('still')&&!matchMedia('(prefers-reduced-motion: reduce)').matches;
  const intro=`<div class="rw-loader" role="status">${glyph('gift',28)} Загружаем призы…</div>`;
  async function load(){
    if(guest&&!admin&&publicRules){
      data={rules:publicRules,credits:0,balance:0,threshold:publicRules.threshold,referralPercent:publicRules.referralPercent,freeReady:true,coupons:[],draws:[],history:[]};
    }else data=await api('/api/rewards'+(admin?'/admin':''));
  }
  function showError(err){
    const target=el('.rw-error');
    if(target){target.textContent=err.message;target.scrollIntoView({block:'nearest'})}
    else toast(err.message);
  }
  async function run(fn){
    if(busy)return;busy=true;
    const error=el('.rw-error');if(error)error.textContent='';
    panel.setAttribute('aria-busy','true');
    try{await fn()}catch(err){showError(err)}
    finally{busy=false;panel.removeAttribute('aria-busy')}
  }
  function tabsMarkup(){
    return `<div class="rw-nav${admin?' rw-owner':''}">${tabs.map(k=>`<button type="button" data-rw="tab:${k}" aria-pressed="${tab===k}">${e(names[k])}</button>`).join('')}</div>`;
  }
  const alert=`<div role="alert" class="rw-error"></div>`;
  function couponButton(c){return btn('coupon:'+c.code,'Применить в корзине','shopping-bag','rw-btn rw-apply')}
  function winnings(){
    if(!prize)return '';
    return `<div class="rw-win" role="status"><span>Ваш приз</span><strong>${e(prize.label)}</strong>
      ${prize.code?couponButton(prize):btn('tab:wallet','Мой баланс','arrow-right','rw-btn rw-apply')}</div>`;
  }
  function wheel(){
    const rule=data.rules[tab],premium=tab==='super';
    const ready=rule.enabled&&(premium?data.credits>0:data.freeReady);
    const title=premium?'Суперколесо':'Колесо недели';
    const help=premium?`За каждые полные ${byn(data.threshold)} в одном оплаченном и завершённом заказе вы получаете попытку.`:'Одна бесплатная попытка каждые 7 дней. Каждый сектор приносит приз.';
    const next=ready?'':premium?'Чтобы получить попытку, завершите покупку.':'Следующая попытка '+date(data.nextAt)+' по Минску';
    return `<div class="rw-feature ${premium?'rw-gold':'rw-free'}${prize?' rw-awarded':''}"><div class="rw-plate">${face(tab,rule.prizes,e,rotation)}</div>
      <div class="rw-copy"><h1>${title}</h1><p>${e(help)}</p>
      ${premium?`<b>Попыток · ${data.credits}</b>`:''}
      <div data-rw-result>${winnings()}</div>
      ${!rule.enabled?'<p>Колесо временно отключено.</p>':guest?btn('login','Открыть в Telegram','send'):
        ready?btn('spin',premium?'Крутить суперколесо':'Крутить бесплатно','rotate-cw','rw-btn rw-spin'):
        `<p class="rw-when">${e(next)}</p>`}
      </div></div>${alert}
      <div class="rw-block"><h2>Призы и шансы</h2>${rule.prizes.map(p=>line(prizeLabel(p),fmt(p.weight)+'%')).join('')}
      <p>Промокоды действуют на один заказ. Полученные призы и история начислений сохраняются в разделе «Мои бонусы».</p></div>`;
  }
  function wallet(){
    if(guest)return guestNotice();
    const link=botName&&data.no?`https://t.me/${botName}?start=ref_${data.no}`:'';
    return `<div class="rw-balance"><span>Бонусный счёт</span><strong>${byn(data.balance)}</strong>
       <p>Выберите оплату бонусами в корзине. Один бонус равен одному белорусскому рублю.</p></div>
       <div class="rw-block"><h2>Пригласить друга</h2>
       <p>${data.referralPercent?`Получайте ${fmt(data.referralPercent)}% от суммы, которую приглашённый друг оплатит после скидок. Бонусы поступят после завершения заказа.`:'Сейчас бонусы за приглашения отключены.'} Ссылка действует для новых покупателей.</p>
       ${line('Приглашено друзей',data.referrals)}
       ${link?`<a class="rw-btn" href="https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent('Моя ссылка на магазин')}" target="_blank" rel="noopener">${glyph('send')} Отправить приглашение</a>
        <div class="rw-share"><input aria-label="Ссылка на приглашение" readonly value="${e(link)}">${btn('copy','Копировать','copy','rw-sub')}</div>`:'<p>Ссылка появится при запуске через бота.</p>'}
       </div>${alert}
       <div class="rw-block"><h2>Мои призы</h2>
       ${data.coupons.map(c=>`<article class="rw-ticket"><strong>${e(c.label)}</strong>
       <code>${e(c.code)}</code>${c.kind==='gift'?`<p>Добавьте в корзину товар не дороже ${byn(c.amount)}. Самый дорогой подходящий товар станет бесплатным в количестве одной штуки.</p>`:''}
       ${couponButton(c)}</article>`).join('')||'<p>Здесь появятся ваши личные промокоды и подарки.</p>'}</div>
       <div class="rw-block"><h2>История</h2>${data.history.map(h=>`<div class="rw-line"><span>${e(h.reason)}<small>${date(h.at)} по Минску</small></span><b>${h.amount?(h.amount>0?'+':'')+byn(h.amount):''} ${h.credits?(h.credits>0?'+':'')+h.credits+' попыт.':''}</b></div>`).join('')||'<p>Начислений и списаний пока нет.</p>'}</div>`;
  }
  function guestNotice(){
    return `<div class="rw-block"><h2>Откройте магазин в Telegram</h2><p>Для участия нужен личный профиль.</p>${btn('login','Перейти к боту','send')}</div>`;
  }
  function accounts(){
    if(!profile)return `<form data-kind="lookup" class="rw-form">
      <h1>Счета клиентов</h1>
      <label>Номер клиента<input name="no" placeholder="Например, 10001" maxlength="16" inputmode="numeric" pattern="[0-9]+" required></label>
      <p>Посмотрите номер в заказе или в разделе «Клиенты». Здесь можно изменить баланс и число попыток суперколеса.</p>
      ${alert}<button class="rw-btn">${glyph('search')} Найти клиента</button></form>`;
    const audit=profile.audit.map(a=>`<article class="rw-ticket">
        <small>${date(a.at)} по Минску</small>
        <strong>${e(a.note)}</strong>
        ${line('Бонусы',byn(a.oldBalance)+' → '+byn(a.balance))}
        ${line('Попытки',a.oldCredits+' → '+a.credits)}
      </article>`).join('');
    return `<form data-kind="adjust" class="rw-form">
      <h1>Клиент №${e(profile.no)}</h1>
      <b>${e([profile.name,profile.username&&'@'+profile.username].filter(Boolean).join(' · '))}</b>
      ${btn('lookup','Другой клиент','search','rw-sub')}
      <h2>Остаток после изменения</h2>
      <p>Сейчас на счёте ${byn(profile.balance)}. Попыток суперколеса · ${profile.credits}. Укажите итоговые значения в полях ниже.</p>
      <label>Бонусный баланс, BYN<input type="number" step="0.01" min="0" max="10000000" inputmode="decimal" name="balance" required value="${profile.balance}"></label>
      <label>Попытки суперколеса<input type="number" step="1" min="0" max="100000000" inputmode="numeric" name="credits" required value="${profile.credits}"></label>
      <label>Причина изменения<textarea name="note" rows="2" required maxlength="240" placeholder="Например, компенсация за задержку"></textarea></label>
      <p>Причину видите только вы. Клиент увидит сумму и число попыток в истории.</p>
      ${alert}<button class="rw-btn">Обновить счёт</button></form>
      <div class="rw-block"><h2>Журнал ручных изменений</h2>
        ${audit||'<p>Изменений пока нет.</p>'}
      </div>`;
  }
  function drawCard(g){
    const ended=g.endAt<=Date.now()||g.closedAt;
    const prizes=g.prizes.map(p=>`<li>${e(p)}</li>`).join('');
    const dates=date(g.endAt)+' по Минску';
    const winners=g.winners.map(w=>`<li>${e(w.prize)} · ${w.mine?'Вы выиграли!':'Клиент №'+e(w.no)}${admin?` <a href="${w.username?'https://t.me/'+e(w.username):'tg://user?id='+e(w.userId)}">Открыть профиль</a>`:''}</li>`).join('');
    return `<article class="rw-draw"><h2>${e(g.title)}</h2><p>${ended?'Итоги':'До'} ${e(dates)} · Участников ${g.count}</p>
      <h3>Призы</h3><ul>${prizes}</ul>
      ${g.closedAt?`<h3>Итоги</h3><ul>${winners||'<li>Нет участников, выполнивших условия.</li>'}</ul>`:
        `<h3>Условия участия</h3><ul>${g.minSpend?`<li>Оплатите и завершите покупки на общую сумму от ${byn(g.minSpend)}.</li>`:''}
        ${g.minRefs?`<li>Пригласите новых покупателей по вашей ссылке · ${g.minRefs}</li>`:''}
        ${g.channel?`<li>Подпишитесь на <a href="https://t.me/${e(g.channel.slice(1))}" target="_blank" rel="noopener">${e(g.channel)}</a> до подведения итогов.</li>`:''}
        <li>Одна заявка с аккаунта. Победителя каждого приза случайно выберет бот.</li></ul>`}
      ${admin?`<div class="rw-actions">${!g.count&&!ended?btn('edit:'+g.id,'Изменить','pencil','rw-sub'):''}${btn('remove:'+g.id,'Удалить','trash-2','rw-sub')}</div>`:
        g.closedAt?'':ended?btn('reload','Проверить итоги','refresh-cw','rw-sub'):g.joined?`<b class="rw-joined">${glyph('circle-check')} Вы участвуете</b>`:btn('enter:'+g.id,'Участвовать','gift')}
      </article>`;
  }
  function drawEditor(g){
    const end=local(g.endAt||Date.now()+86400000);
    return `<form class="rw-form" data-kind="draw">
      <h2>${g.id?'Изменить розыгрыш':'Новый розыгрыш'}</h2>
      <label>Название<input name="title" value="${e(g.title)}" maxlength="100" required></label>
      <label>Призы, каждый с новой строки<textarea name="prizes" rows="3" required maxlength="2400" placeholder="Например, сертификат на 25 BYN">${e(g.prizes?.join('\n'))}</textarea></label>
      <p>Один приз на строку, до 20 призов. Бот выберет разных победителей.</p>
      <label>Дата и время окончания по Минску<input type="datetime-local" value="${end}" name="end" required></label>
      <h3>Что проверить</h3><p>Нулевые значения и пустой канал не ограничивают участие. После первой заявки изменить условия нельзя.</p>
      <label>Сумма завершённых покупок, BYN<input type="number" step="0.01" min="0" name="minSpend" value="${g.minSpend||0}" required></label>
      <label>Приглашено друзей<input type="number" step="1" min="0" name="minRefs" value="${g.minRefs||0}" required></label>
      <label>Подписка на публичный канал<input name="channel" value="${e(g.channel)}" maxlength="33" placeholder="@название_канала"></label>
      <p>Сначала добавьте бота администратором канала. Бот проверит подписку при подаче заявки и перед выдачей приза.</p>
      ${alert}<button class="rw-btn">${g.id?'Сохранить изменения':'Опубликовать розыгрыш'}</button>${btn('return','Назад','','rw-sub')}</form>`;
  }
  function drawPage(){
    if(guest)return guestNotice();
    if(editing)return drawEditor(editing);
    return `<div class="rw-block"><h1>Розыгрыши</h1>
     ${admin?btn('create','Создать розыгрыш','plus'):''}
     ${alert}${data.draws.map(drawCard).join('')||`<div class="rw-blank">${glyph('gift',38)}<b>Розыгрышей пока нет</b><p>${admin?'Укажите призы, время и условия участия.':'Здесь появятся призы и условия участия.'}</p></div>`}</div>`;
  }
  function prizeRow(p){
    return `<div class="rw-prize">
      <label>Вид приза<select name="kind">${Object.entries(kinds).map(([v,t])=>`<option value="${v}" ${p.kind===v?'selected':''}>${t}</option>`).join('')}</select></label>
      <label>Размер<input type="number" name="amount" inputmode="decimal" step="0.01" min="0.01" required value="${e(p.amount)}"></label>
      <label>Шанс, %<input type="number" name="weight" inputmode="numeric" min="1" max="99" required value="${e(p.weight)}"></label>
      <button type="button" class="rw-x" data-rw="drop" aria-label="Удалить приз">${glyph('trash-2')}</button>
      </div>`;
  }
  function settings(){
    const {rules}=data;
    return `<form data-kind="settings" class="rw-form">
      <h1>Награды</h1><label>Бонус за покупки друзей, %<input type="number" step="0.01" min="0" max="100" name="refer" required value="${rules.referralPercent}"></label>
      <label>Сумма за попытку суперколеса, BYN<input type="number" step="0.01" min="0.01" name="threshold" required value="${rules.threshold}"></label>
      <p>Начисления идут за завершённые оплаченные заказы. Новые правила действуют на будущие начисления.</p>
      ${['weekly','super'].map(key=>`<section class="rw-editor" data-wheel="${key}"><h2>${names[key]}</h2>
        <label class="rw-toggle"><input type="checkbox" name="enabled" ${rules[key].enabled?'checked':''}>Колесо включено</label>
        <div class="rw-prizes">${rules[key].prizes.map(prizeRow).join('')}</div>
        <output></output>${btn('add-prize','Добавить приз','plus','rw-sub')}</section>`).join('')}
      <p>Укажите от 2 до 16 призов для каждого колеса. Общий шанс должен составлять 100%. Для скидок выберите целое число процентов.</p>
      ${alert}<button class="rw-btn">Сохранить правила</button></form>`;
  }
  function odds(){
    for(const editor of panel.querySelectorAll('.rw-editor')){
      const total=[...editor.querySelectorAll('[name=weight]')].reduce((n,f)=>n+value(f.value),0);
      editor.querySelector('output').textContent='Всего '+fmt(total)+'% из 100%';
    }
  }
  function render(){
    if(!panel.isConnected)return;
    const content=tab==='settings'?settings():tab==='accounts'?accounts():['manage','draws'].includes(tab)?drawPage():tab==='wallet'?wallet():wheel();
    panel.innerHTML=tabsMarkup()+content;
    if(tab==='settings')odds();
  }
  async function spin(){
    const type=tab,old=data.rules[type];
    const rotor=el('.rw-rotor'),control=el('.rw-spin');
    attemptId??=crypto.randomUUID();
    control.disabled=true;control.textContent='Выбираем приз…';
    let next;
    try{next=await api('/api/rewards/spin',{type,requestId:attemptId})}
    catch(err){control.disabled=false;control.textContent='Повторить';throw err}
    attemptId=null;
    const {prize:result}=next;
    const options=sectors(next.rules[type].prizes).filter(v=>v.index===result.index);
    const target=options[Math.floor(Math.random()*options.length)];
    const angle=target?1800-target.angle:0;
    const animate=moving()&&target&&rotor?.animate&&panel.isConnected&&JSON.stringify(old)===JSON.stringify(next.rules[type]);
    if(animate){
      control.textContent='Колесо крутится…';
      const animation=rotor.animate([{transform:'rotate('+rotation+'deg)'},{transform:'rotate('+angle+'deg)'}],
        {duration:type==='super'?4050:3250,easing:'cubic-bezier(.12,.62,.14,1)',fill:'forwards'});
      await animation.finished.catch(()=>{});
    }
    data=next;prize=result;rotation=angle%360;render();
    if(moving()&&el('.rw-win')){
      el('.rw-win').animate?.([{opacity:0.6,transform:'translateY(12px)'},{opacity:1,transform:'translateY(0px)'}],{duration:320,easing:'ease-out'});
      window.Telegram?.WebApp?.HapticFeedback?.notificationOccurred?.('success');
    }
    await refresh?.();
  }
  function parseSettings(form,fd){
    const rules={referralPercent:value(fd.get('refer')),threshold:value(fd.get('threshold'))};
    for(const editor of form.querySelectorAll('.rw-editor')){
      const prizes=[...editor.querySelectorAll('.rw-prize')].map(row=>({kind:row.querySelector('select').value,
        amount:value(row.querySelector('[name=amount]').value),weight:value(row.querySelector('[name=weight]').value)}));
      rules[editor.dataset.wheel]={enabled:editor.querySelector('[name=enabled]').checked,prizes};
    }
    return rules;
  }
  panel.addEventListener('submit',event=>{
    event.preventDefault();event.stopPropagation();
    const form=event.target;
    run(async()=>{
      const fd=new FormData(form),rules=form.dataset.kind==='settings';
      if(form.dataset.kind==='lookup'){
        profile=await api('/api/rewards/admin/accounts/'+encodeURIComponent(fd.get('no').trim()));
        render();return;
      }
      if(form.dataset.kind==='adjust'){
        const change={balance:value(fd.get('balance')),credits:value(fd.get('credits')),note:fd.get('note').trim(),version:profile.version};
        if(!change.note)throw Error('Укажите причину изменения');
        if(change.balance===profile.balance&&change.credits===profile.credits)throw Error('Счёт не изменился');
        if(!window.confirm(`Обновить счёт клиента №${profile.no}?\nБонусы  ${byn(profile.balance)} → ${byn(change.balance)}\nПопытки  ${profile.credits} → ${change.credits}`))return;
        profile=await api('/api/rewards/admin/accounts/'+profile.no,change);
        render();toast('Счёт обновлён');await refresh?.();return;
      }
      const body=rules?parseSettings(form,fd):{
        id:editing?.id,title:fd.get('title'),prizes:fd.get('prizes').split('\n').map(s=>s.trim()).filter(Boolean),
        endAt:Date.parse(fd.get('end')+':00+03:00'),minSpend:value(fd.get('minSpend')),
        minRefs:value(fd.get('minRefs')),channel:fd.get('channel').trim()};
      await api('/api/rewards/admin/'+(rules?'settings':'draws'),body);
      editing=null;await load();render();toast(rules?'Правила сохранены':'Розыгрыш сохранён');await refresh?.();
    });
  });
  panel.addEventListener('input',odds);
  panel.addEventListener('click',event=>{
    const control=event.target.closest('button[data-rw]');if(!control||busy)return;
    event.preventDefault();event.stopPropagation();
    const [action,id]=control.dataset.rw.split(':');
    run(async()=>{
      if(action==='tab'){
        if(!tabs.includes(id)||id===tab)return;
        tab=id;prize=null;attemptId=null;editing=null;profile=null;rotation=0;render();return;
      }
      if(action==='spin')return spin();
      if(action==='coupon'){
        const coupon=data.coupons.find(c=>c.code===id);
        if(coupon)return applyCoupon(coupon);
        throw Error('Приз уже использован.');
      }
      if(action==='login')return login?.();
      if(action==='copy'){
        const input=el('.rw-share input');
        try{await navigator.clipboard.writeText(input.value);toast('Ссылка скопирована')}
        catch{input.focus();input.select();toast('Скопируйте выделенную ссылку')}
        return;
      }
      if(action==='reload'){await load();render();return}
      if(action==='enter'){data=await api('/api/rewards/draws/'+id+'/enter',{});render();toast('Заявка на участие принята');return}
      if(action==='create'){editing={};render();return}
      if(action==='lookup'){profile=null;render();return}
      if(action==='edit'){editing=data.draws.find(g=>g.id===id);render();return}
      if(action==='return'){editing=null;render();return}
      if(action==='remove'){
        if(!window.confirm('Удалить розыгрыш вместе со списком участников?'))return;
        await api('/api/rewards/admin/draws/'+id,undefined,'DELETE');await load();render();toast('Розыгрыш удалён');return;
      }
      if(action==='drop'){
        const row=control.closest('.rw-prize');
        if(row.parentElement.children.length<=2)return toast('Оставьте минимум два приза');
        row.remove();odds();return;
      }
      if(action==='add-prize'){
        const list=control.closest('.rw-editor').querySelector('.rw-prizes');
        if(list.children.length>=16)return toast('До 16 призов на колесе');
        list.insertAdjacentHTML('beforeend',prizeRow({kind:'discount',weight:5,amount:5}));odds();return;
      }
      if(action==='back')return back?.();
    });
  });
  panel.innerHTML=intro;
  try{await load();render()}
  catch(err){panel.innerHTML=`<p class="rw-error" role="alert">${e(err.message)}</p>${btn('reload','Обновить','refresh-cw')}${btn('back','Назад','','rw-sub')}`}
}

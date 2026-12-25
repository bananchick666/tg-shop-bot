import {renderFinance} from './finance-admin.js';
const tabs = {
  finance: ['Финансы', 'banknote'],
  products: ['Товары', 'package'], orders: ['Заказы', 'shopping-bag'],
  china: ['Китай', 'truck'], clients: ['Клиенты', 'user-round'],
  reviews: ['Отзывы', 'star'], promos: ['Промокоды', 'ticket-percent'],
  wheel: ['Призы', 'gift'], notifications: ['Уведомления','message-circle'], settings: ['Магазин', 'settings-2'],
};
const statuses = {
  new: 'Новый', confirmed: 'Подтверждён', sent: 'Отправлен',
  completed: 'Завершён', cancelled: 'Отменён',
};
const stages = { pending: 'Уточнить цену', estimated: 'Оценка готова', confirmed: 'Подтверждено', cancelled: 'Отменена' };
const chinaStages={pending:'Ожидает выкупа',purchased:'Выкуплен',warehouse:'На складе',transit:'В пути',arrived:'Прибыл'};
const methods = { cash: 'Наличные', card: 'Карта / ЕРИП', crypto: 'Криптовалюта' };
const byn = new Intl.NumberFormat('ru-BY', { style: 'currency', currency: 'BYN', currencyDisplay: 'code' });
const minsk = new Intl.DateTimeFormat('ru-BY', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Minsk' });
const money = v => byn.format(v);
const when = v => v && Number.isFinite(+new Date(v)) ? minsk.format(new Date(v)) : '—';
const fields = (s = '') => s.split(',').map(t => t.trim()).filter(Boolean);
const archived = p => !p.active || (p.stock === 0 && !p.preorder);
const payment = o => [methods[o.payment] || 'Уточнить', o.paymentLabel].filter(Boolean).join(' · ');
const number = v => Number(String(v).trim().replace(',', '.'));
const encoded = v => encodeURIComponent(String(v));
const pick = (items, id) => items.find(entry => String(entry.id) === String(id));
function safeLink(value, local = false) {
  if (typeof value !== 'string') return '';
  if (local && /^\/(?![\\/])/.test(value) && !value.includes('\\')) return value;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password) return url.href;
  } catch { /* Invalid imported URL */ }
  return '';
}

export async function mountAdmin(root, { api, toast, icon, esc, refresh, back, categories, subs, openPrizes }) {
  // All handlers live on this mount, never on the document or on the shared store root.
  const panel = document.createElement('section');
  panel.className = 'adm-panel';
  panel.setAttribute('aria-label', 'Управление магазином');
  root.replaceChildren(panel);
  const el = selector => panel.querySelector(selector);
  const e = value => esc(String(value ?? ''));
  const iconOnly = (action, name, label, value = '') =>
    `<button type="button" class="adm-icon" data-adm="${action}" data-value="${e(value)}" aria-label="${e(label)}" title="${e(label)}">${icon(name, 19)}</button>`;
  const button = (action, label, glyph = '', value = '', variant = '') =>
    `<button type="button" class="adm-btn ${variant}" data-adm="${action}" data-value="${e(value)}">${glyph ? icon(glyph, 18) : ''}${e(label)}</button>`;
  const submit = (label, glyph = 'check') =>
    `<button class="adm-btn adm-primary" type="submit">${icon(glyph, 18)}${e(label)}</button>`;
  const line = (label, value) => `<div class="adm-line"><span>${e(label)}</span><strong>${e(value)}</strong></div>`;
  const opts = (entries, current) => Object.entries(entries).map(([v, label]) =>
    `<option value="${e(v)}"${String(current) === v ? ' selected' : ''}>${e(label)}</option>`).join('');
  const input = (label, name, value = '', attrs = '') =>
    `<label class="adm-label"><span>${e(label)}</span><input name="${name}" value="${e(value)}" ${attrs}></label>`;
  const textarea = (label, name, value, attrs = '') =>
    `<label class="adm-label"><span>${e(label)}</span><textarea name="${name}" rows="3" ${attrs}>${e(value)}</textarea></label>`;
  const select = (label, name, entries, value) =>
    `<label class="adm-label"><span>${e(label)}</span><select name="${name}">${opts(entries, value)}</select></label>`;
  const toggle = (label, name, checked) => `<label class="adm-switch"><input type="checkbox" name="${name}"${checked ? ' checked' : ''}><span>${e(label)}</span></label>`;
  const tag = (text, accent = false) => `<span class="adm-tag${accent ? ' adm-live' : ''}">${e(text)}</span>`;
  const empty = (glyph, title, caption = '') => `<div class="adm-empty">${icon(glyph, 38)}<b>${e(title)}</b>${caption ? `<p>${e(caption)}</p>` : ''}</div>`;
  const target = 'target="_blank" rel="noopener noreferrer"';
  const productCategories = Object.fromEntries(Object.entries(categories).filter(([id]) => ['shoes', 'clothes', 'tech', 'perfume'].includes(id)));
  let data, editing = null, images = [], tab = 'finance', busy = false, dirty = false;
  let filter = '', query = '', pageSize = 25;

  function setBusy(flag) {
    busy = flag;
    panel.setAttribute('aria-busy', String(flag));
    panel.querySelectorAll('button, input, select, textarea').forEach(ctrl => {
      if (flag && !ctrl.disabled) { ctrl.disabled = true; ctrl.dataset.admBusy = ''; }
      if (!flag && ctrl.hasAttribute('data-adm-busy')) { ctrl.disabled = false; delete ctrl.dataset.admBusy; }
    });
  }

  function confirmAction(question, yes = 'Подтвердить') {
    const dialog = document.createElement('dialog');
    dialog.className = 'adm-dialog';
    dialog.innerHTML = `<form method="dialog"><h3>${e(question)}</h3><div class="adm-actions">
      <button value="cancel" class="adm-btn" autofocus>Назад</button>
      <button value="yes" class="adm-btn adm-warn">${e(yes)}</button>
    </div></form>`;
    panel.append(dialog);
    return new Promise(resolve => {
      dialog.addEventListener('close', () => { dialog.remove(); resolve(dialog.returnValue === 'yes'); }, { once: true });
      dialog.showModal();
    });
  }

  async function load() {
    const [fresh,finance] = await Promise.all([api('/api/admin'),api('/api/admin/finance').catch(()=>null)]);
    data = { orders: [], products: [], promos: [], clients: [], china: [], reviews: [], payments: {}, ...fresh, finance };
    if (!Array.isArray(data.clients)) data.clients = Object.values(data.clients || {});
    if (panel.isConnected) render();
  }

  async function run(fn) {
    if (busy) return;
    setBusy(true);
    try { await fn(); }
    catch (error) {
      if (panel.isConnected) {
        const warning = el('.adm-error');
        if (warning) warning.textContent = error.message || 'Не удалось сохранить изменения';
        else toast(error.message || 'Не удалось сохранить изменения');
      }
    } finally { setBusy(false); }
  }

  async function mutate(path, body, message, method = 'POST') {
    const result = await api('/api/admin/' + path, body, method);
    dirty = false;
    editing = null;
    images = [];
    toast(result?.notified === false ? 'Сохранено. Уведомление в очереди; проверьте раздел «Уведомления».' : message);
    const [admin, shop] = await Promise.allSettled([load(), refresh()]);
    if (admin.status === 'rejected' && panel.isConnected) showRetry('Сохранено. Обновите список, чтобы увидеть изменения.');
    else if (shop.status === 'rejected') toast('Сохранено. Обновите витрину перед выходом.');
  }

  function showRetry(message) {
    panel.innerHTML = `<div class="adm-empty">${icon('circle-alert', 36)}<b>${e(message)}</b>${button('reload', 'Повторить', 'refresh-cw')}</div>`;
  }

  function render() {
    const counts = {
      orders: data.orders.filter(o => o.status === 'new' || o.cancelRequested).length,
      china: data.china.filter(c => !c.orderId && ['pending','estimated'].includes(c.status)).length,
      reviews: data.reviews.filter(r => !r.approved).length,
      notifications: (data.notifications||[]).filter(n=>n.status==='failed'&&!n.marketing).length,
    };
    const nav = Object.entries(tabs).map(([key, [title, glyph]]) =>
      `<button type="button" class="adm-tab" data-adm="tab" data-value="${key}" aria-label="${title}" aria-pressed="${tab === key}">
        ${icon(glyph, 20)}<span>${title}</span>${counts[key] ? `<b aria-hidden="true">${counts[key] > 99 ? '99+' : counts[key]}</b>` : ''}
      </button>`).join('');
    panel.innerHTML = `<div class="adm-header">
        <h1>Управление</h1><div>${iconOnly('reload', 'refresh-cw', 'Обновить данные')}${iconOnly('exit', 'store', 'На витрину')}</div>
      </div>
      <nav class="adm-nav" aria-label="Разделы управления">${nav}</nav>
      <div class="adm-body"></div>`;
    const body = el('.adm-body');
    if (editing) {
      body.innerHTML = tab === 'products' ? productEditor(editing) : promoEditor(editing);
      if (tab === 'products') {
        setCategory();
        drawPhotos();
      }
    } else if (tab === 'wheel') {
      body.innerHTML = `<div class="adm-editor"><h2>Призы</h2>
        <div class="adm-card"><h3>Колёса и бонусы</h3>
          <p>Настройте призы и шансы на каждом колесе. Укажите сумму для новой попытки и процент бонусов за покупки друзей.</p>
          ${button('prizes', 'Настроить награды', 'settings-2', 'settings', 'adm-primary')}
        </div><div class="adm-card"><h3>Розыгрыши</h3>
          <p>Задайте условия участия, призы и дату завершения. Бот проверит условия и выберет победителей.</p>
          ${button('prizes', 'Управлять розыгрышами', 'gift', 'manage')}
        </div></div>`;
    } else if (tab === 'finance') body.innerHTML = renderFinance(data.finance,{e,button,line,input,select,submit,money,when});
    else if (tab === 'notifications') {
      const labels={notifyOrder:'Новый заказ',notifyStatus:'Статус заказа',notifyCancellation:'Отмена',notifyChina:'Заявка из Китая',notifyQuote:'Подтверждённый расчёт',notifyPaymentClaim:'Сообщение об оплате',reply:'Уведомление покупателю'};
      const rows=(data.notifications||[]);
      body.innerHTML='<div class="adm-editor"><h2>Очередь Telegram</h2><p>Заказы сохранены. Система повторяет неудачные попытки после задержки. После неопределённого ответа Telegram отдельные сообщения могут повториться.</p>'+
      (rows.length?rows.map(n=>`<article class="adm-card"><h3>${e(labels[n.method]||'Уведомление')} ${e(n.reference||'')}</h3>${line('Статус',n.status==='failed'?'Не доставлено':'Ожидает отправки')}${line('Попыток',n.tries)}${n.status==='pending'?line('Не ранее',when(n.due)):n.marketing?'<p>Рассылка не повторяется.</p>':button('retry-notification','Повторить отправку','refresh-cw',n.id)}</article>`).join(''):empty('check','Нет отложенных уведомлений'))+'</div>';
    } else if (tab === 'settings') body.innerHTML = storeForm();
    else {
      const filtering = {
        products: { '': 'На витрине', ...productCategories, preorder: 'Предзаказ', hidden: 'Архив' },
        orders: { '': 'Все статусы', unpaid: 'Неоплаченные', cancelRequested: 'Запрос на отмену', ...statuses }, china: { '': 'Все заявки', ...stages },
        reviews: { '': 'Все отзывы', pending: 'На проверке', live: 'Опубликованы' },
      }[tab];
      const hint = {
        products: 'Имя, бренд', orders: 'Номер, имя', china: 'Номер, имя',
        clients: 'Номер, имя или @username', reviews: 'Товар, текст, заказ', promos: 'Найти промокод',
      }[tab];
      const create = tab === 'products' ? 'Добавить товар' : tab === 'promos' ? 'Добавить промокод' : '';
      body.innerHTML = `<div class="adm-toolbar"><h2>${tabs[tab][0]} <small>${data[tab].length}</small></h2>
          ${create ? button('edit', create, 'plus', '', 'adm-primary') : ''}</div>
        <div class="adm-filter">
          <label class="adm-search">${icon('search', 18)}<input type="search" aria-label="Поиск" data-query placeholder="${hint}" value="${e(query)}"></label>
          ${filtering ? `<select aria-label="Фильтр" data-filter>${opts(filtering, filter)}</select>` : ''}
        </div><div class="adm-list"></div>`;
      renderList();
    }
  }

  function matches(obj) {
    if (tab === 'products') {
      if (archived(obj) !== (filter === 'hidden')) return false;
      if (filter === 'preorder' && !obj.preorder) return false;
      if (filter in productCategories && obj.category !== filter) return false;
    }
    if (filter && tab === 'reviews' && (filter === 'live') !== !!obj.approved) return false;
    if (filter && ['orders', 'china'].includes(tab) && (filter === 'cancelRequested' ? !obj.cancelRequested : filter === 'unpaid' ? obj.paid||obj.total<=0||obj.status==='cancelled' : filter !== obj.status)) return false;
    const search = query.trim().replace(/^[@#]/, '').toLocaleLowerCase('ru');
    if (['orders', 'china'].includes(tab) && /^id:\d+$/.test(search)) return String(obj.userId) === search.slice(3);
    if (!search) return true;
    return [
      obj.id, obj.brand, obj.name, obj.code, obj.no, obj.customerNo, obj.username, obj.phone,
      obj.userId, obj.firstName, obj.lastName, obj.text, obj.orderId, obj.productName, ...(obj.items || []).map(it => it.name),
    ].join(' ').toLocaleLowerCase('ru').includes(search);
  }

  function renderList() {
    const list = data[tab].filter(matches);
    el('.adm-toolbar small').textContent = list.length;
    const hidden = tab === 'products' && data.products.filter(archived).length;
    const display = { products: productRow, orders: orderRow, clients: clientRow, china: chinaRow, promos: promoRow, reviews: reviewRow }[tab];
    const blank = {
      products: hidden ? ['Витрина пуста', 'В архиве осталось товаров · ' + hidden + '. Выберите «Архив», чтобы пополнить запас.'] :
        ['Каталог пока пуст', 'Добавьте товар здесь или отправьте боту команду /add.'],
      orders: ['Заказов пока нет', 'Новые заказы будут появляться здесь и в боте.'],
      promos: ['Промокодов пока нет', 'Создайте первый код со скидкой для покупателей.'],
      clients: ['Пока нет клиентов'], reviews: ['Пока нет отзывов'], china: ['Заявок пока нет'],
    }[tab];
    el('.adm-list').innerHTML = !list.length ?
      (filter || query ? empty('search', 'Ничего не найдено') : empty(tabs[tab][1], ...blank)) :
      list.slice(0, pageSize).map(display).join('') +
      (list.length > pageSize ? button('more', 'Показать ещё', 'chevron-down') : '');
  }

  function productRow(p) {
    const photo = safeLink(p.images?.[0], true);
    const soldOut = p.stock === 0 && !p.preorder;
    const status = soldOut ? 'Остаток 0' : !p.active ? 'Скрыт' : p.stock === 0 ? 'Предзаказ' :
      (p.stock == null ? 'В наличии' : 'Остаток ' + p.stock + ' шт.');
    return `<article class="adm-card">
      <div class="adm-product">
        ${photo ? `<img loading="lazy" src="${e(photo)}" alt="" referrerpolicy="no-referrer">` : `<span class="adm-no-photo">${icon('package')}</span>`}
        <div><small>${e([productCategories[p.category], p.brand].filter(Boolean).join(' · '))}</small>
          <h3>${e(p.name)}</h3><b>${money(p.price)}</b> ${tag(status, !archived(p))}</div></div>
      <div class="adm-actions">${button('edit', soldOut ? 'Пополнить запас' : 'Изменить', 'pencil', p.id)}
        ${soldOut ? '' : iconOnly('toggle', p.active ? 'eye-off' : 'eye', p.active ? 'В архив' : 'Вернуть на витрину', p.id)}
        ${iconOnly('remove', 'trash-2', 'Удалить товар', p.id)}</div></article>`;
  }

  function promoRow(p) {
    const now = new Date(Date.now() + 10800000).toISOString().slice(0, 10);
    const status = !p.active ? 'Отключён' : p.expires && p.expires < now ? 'Истёк' : p.limit && p.used >= p.limit ? 'Исчерпан' : 'Активен';
    return `<article class="adm-card">
      <div class="adm-line"><h3>${e(p.code)}</h3><strong>−${e(p.discount)}%</strong></div>
      <div class="adm-meta">${tag(status, status === 'Активен')}<span>Применений ${e(p.used || 0)} / ${e(p.limit ?? '∞')}</span>
        ${p.expires ? `<span>До ${e(p.expires.split('-').reverse().join('.'))}</span>` : ''}</div>
      <div class="adm-actions">${button('edit', 'Изменить', 'pencil', p.code)}
        ${iconOnly('copy', 'copy', 'Копировать промокод', p.code)}
        ${iconOnly('toggle', p.active ? 'eye-off' : 'eye', p.active ? 'Отключить код' : 'Включить код', p.code)}
        ${iconOnly('remove', 'trash-2', 'Удалить промокод', p.code)}</div></article>`;
  }

  function productEditor(p) {
    const price = 'inputmode="decimal" maxlength="12" placeholder="0,00"';
    return `<form class="adm-editor" data-form="product">
      <h2>${p.id ? 'Изменить товар' : 'Новый товар'}</h2>
      <div class="adm-card">
        ${input('Название', 'name', p.name, 'required maxlength="120"')}
        <div class="adm-pair adm-categories">${select('Категория', 'category', productCategories, p.category)}
          ${select('Подкатегория', 'subcategory', { '': 'Без подкатегории', ...subs }, p.subcategory)}</div>
        ${input('Бренд', 'brand', p.brand, 'maxlength="80"')}
        ${textarea('Описание', 'description', p.description, 'maxlength="2500"')}
      </div>
      <div class="adm-card">
        <h3>Цена и наличие</h3>
        <div class="adm-pair">${input('Цена, BYN', 'price', p.price, price + ' required')}
          ${input('Отливант, BYN', 'samplePrice', p.samplePrice, price)}
          ${input('Себестоимость единицы, BYN', 'unitCost', p.unitCost, 'inputmode="decimal" maxlength="14" placeholder="Неизвестна"')}
          ${input('Себестоимость отливанта, BYN', 'sampleUnitCost', p.sampleUnitCost, 'inputmode="decimal" maxlength="14" placeholder="Неизвестна"')}
          ${input('Остаток, шт.', 'stock', p.stock, 'type="number" inputmode="numeric" min="0" max="999999" placeholder="Без лимита"')}</div>
        <p>Себестоимость видна только владельцу. Пустое поле = неизвестно, 0 = действительно бесплатно. Она зафиксируется в новых заказах.</p>
        ${toggle('Предзаказ при нулевом остатке', 'preorder', !!p.preorder)}
        <p>Пустой остаток означает, что количество не ограничено. При остатке 0 товар уйдёт в архив, если вы не включите предзаказ.</p>
        ${input('Размеры через запятую', 'sizes', p.sizes?.join(', '), 'placeholder="XS, S, M, L"')}
        ${input('Цвета через запятую', 'colors', p.colors?.join(', '), 'placeholder="Белый, чёрный"')}
        ${toggle('Учитывать остатки по размеру и цвету','variantMode',Array.isArray(p.variantStock))}
        <div class="adm-variant-stock"></div>
        ${textarea('Таблица размеров (необязательно)', 'sizeChart', (p.sizeChart||[]).map(row=>row.join(' | ')).join('\n'), 'maxlength="20000" placeholder="Размер | Грудь, см | Длина, см"')}
        <p>Первой строкой укажите столбцы, дальше по одному размеру на строку. Разделяйте столбцы символом |. Не используйте пример как фактические размеры: заполните реальные данные товара.</p>
      </div>
      <div class="adm-card"><h3>Фотографии</h3>
        <p>Выберите одно или несколько фото. Первое станет обложкой. Чтобы сменить её, нажмите на звезду под нужным снимком.</p>
        <p class="adm-count" role="status"></p>
        <div class="adm-photos"></div>
        <label class="adm-upload">${icon('image-plus', 20)} Добавить фото<input type="file" accept="image/*" multiple></label>
        <div class="adm-inline">${input('Или добавьте ссылку', 'imageUrl', '', 'type="url" placeholder="https://" maxlength="2048"')}
          ${iconOnly('add-link', 'plus', 'Добавить ссылку')}</div>
      </div>
      ${toggle('Показывать при наличии или предзаказе', 'active', p.active !== false)}
      ${editorFooter('Сохранить товар')}
    </form>`;
  }

  function editorFooter(label) {
    return `<p role="alert" class="adm-error"></p>
      <div class="adm-actions">${submit(label)}${button('cancel', 'Назад')}</div>`;
  }

  function drawVariantStock(){
    const area=el('.adm-variant-stock'); if(!area)return;
    const enabled=el('[name=variantMode]').checked;
    const stock=el('[name=stock]');stock.disabled=enabled;
    const old=new Map((editing.variantStock||[]).map(v=>[JSON.stringify([v.size,v.color]),v.stock]));
    for(const input of area.querySelectorAll('input'))old.set(input.dataset.variant,input.value);
    if(!enabled){area.hidden=true;for(const input of area.querySelectorAll('input'))input.disabled=true;return;}
    area.hidden=false;
    const sizes=el('[name=sizes]').disabled?[]:[...new Set(fields(el('[name=sizes]').value))];
    const colors=[...new Set(fields(el('[name=colors]').value))];
    area.innerHTML='<p>Укажите свободный остаток каждой комбинации, без уже зарезервированных товаров.</p><div class="adm-variant-grid">'+(sizes.length?sizes:['']).flatMap(size=>(colors.length?colors:['']).map(color=>{
      const key=JSON.stringify([size,color]);
      return `<label><span>${e([size,color].filter(Boolean).join(' · ')||'Единый вариант')}</span><input data-variant="${e(key)}" type="number" min="0" max="999999" step="1" inputmode="numeric" required value="${e(old.get(key)??0)}"></label>`;
    })).join('')+'</div>';
  }
  function setCategory() {
    const current = el('[name=category]').value;
    const sub = current === 'clothes' && el('[name=subcategory]').value;
    const perfume = current === 'perfume';
    const shoe = current === 'shoes';
    const sizes = shoe || (current === 'clothes' && (sub !== 'accessories' ||
      (editing.subcategory === 'accessories' && editing.sizes?.length)));
    for (const [name, visible] of [['subcategory', current === 'clothes'], ['samplePrice', perfume], ['sampleUnitCost', perfume], ['sizes', sizes]]) {
      const control = el('[name=' + name + ']');
      control.disabled = !visible;
      control.closest('label').hidden = control.disabled;
    }
    const description = {
      perfume: 'Ноты аромата, концентрация, объём флакона и отливанта',
      tech: 'Модель, совместимость и комплектация',
      shoes: 'Материал, посадка, длина стельки',
      't-shirts': 'Крой, материал и длина по спинке',
      longsleeves: 'Посадка, состав ткани и длина рукава',
      hoodies: 'Плотность, капюшон и начёс',
      sweaters: 'Состав пряжи, вязка и посадка',
      jackets: 'Сезон, утеплитель и длина изделия',
      vests: 'Утеплитель, длина и обхват груди',
      pants: 'Обхват талии, посадка и длина по внутреннему шву',
      shorts: 'Обхват талии, длина и материал',
      socks: 'Состав, высота и размер стопы',
      shirts: 'Тип воротника, длина рукава и состав',
      accessories: 'Назначение, материал и габариты',
    };
    el('[name=description]').placeholder = description[sub || current] || 'Крой, материал, особенности модели';
    el('[name=sizes]').placeholder = shoe ? '39, 40, 40.5, 41' : sub === 'socks' ? '36–41, 42–46' :
      sub === 'pants' ? 'W30 L32, W32 L32' : 'XS, S, M, L';
    el('[name=colors]').previousElementSibling.textContent = perfume ? 'Варианты аромата через запятую' : 'Цвета через запятую';
    el('[name=colors]').placeholder = perfume ? 'Если есть выбор' : 'Белый, чёрный';
    el('[name=price]').previousElementSibling.textContent = perfume ? 'Флакон, BYN' : 'Цена, BYN';
    drawVariantStock();
  }

  function drawPhotos() {
    const area = el('.adm-photos');
    el('.adm-count').textContent = images.length ? 'Добавлено фото · ' + images.length : '';
    area.replaceChildren();
    images.forEach((photo, i) => {
      const card = document.createElement('div');
      const img = document.createElement('img');
      img.loading = 'lazy';
      img.decoding = 'async';
      img.alt = 'Фото ' + (i + 1);
      img.referrerPolicy = 'no-referrer';
      if (typeof photo === 'string') img.src = safeLink(photo, true);
      else {
        const preview = URL.createObjectURL(photo);
        img.onload = img.onerror = () => URL.revokeObjectURL(preview);
        img.src = preview;
      }
      card.innerHTML = `<div>${i ? iconOnly('cover', 'star', 'Сделать обложкой', i) : tag('Обложка', true)}
        ${iconOnly('drop-photo', 'x', 'Убрать фото ' + (i + 1), i)}</div>`;
      card.prepend(img);
      area.append(card);
    });
  }

  function addImageUrl() {
    const input = el('[name=imageUrl]');
    const value = input.value.trim();
    const link = safeLink(value);
    if (!link) {
      input.focus();
      toast('Нужна корректная ссылка HTTPS');
      return false;
    }
    if (!images.includes(link)) images.push(link);
    input.value = '';
    dirty = true;
    drawPhotos();
    return true;
  }

  function promoEditor(p) {
    return `<form class="adm-editor" data-form="promo"><h2>${p.code ? 'Изменить промокод' : 'Новый промокод'}</h2>
      <div class="adm-card">
        ${input('Код', 'code', p.code, 'required minlength="3" maxlength="32" autocapitalize="characters" placeholder="SHOP15" ' + (p.code ? 'readonly' : ''))}
        <p>От 3 до 32 букв, цифр, дефисов или подчёркиваний. Регистр не важен.</p>
        <div class="adm-pair">
          ${input('Скидка, %', 'discount', p.discount, 'type="number" inputmode="numeric" min="1" max="100" required')}
          ${input('Лимит применений', 'limit', p.limit, 'type="number" inputmode="numeric" min="1" max="1000000" placeholder="Без лимита"')}
        </div>
        ${input('Последний день действия', 'expires', p.expires, 'type="date"')}
        <p>Даты указаны по Минску. Оставьте дату пустой для бессрочного промокода.</p>
        ${toggle('Активен', 'active', p.active !== false)}
      </div>${editorFooter('Сохранить промокод')}</form>`;
  }

  function summary(title, subtitle, status, attention = false) {
    return `<summary><div><h3>${e(title)}</h3><small>${e(subtitle)}</small></div>
      ${tag(status, attention)}${icon('chevron-down', 18)}</summary>`;
  }

  function contact(o) {
    const id = String(o.userId ?? o.id);
    const username = /^\w{3,32}$/.test(o.username) ? o.username : '';
    if (!/^\d+$/.test(id)) return '';
    const url = username ? 'https://t.me/' + username : 'tg://user?id=' + id;
    return `<div class="adm-contact">
        <a class="adm-btn" href="${e(url)}" ${target}>${icon('arrow-up-right', 17)}${username ? '@' + e(username) : 'В Telegram'}</a>
        ${button('message', 'От бота', 'send', id)}
      </div>`;
  }

  function orderRow(o) {
    return `<details class="adm-card">
      ${summary('#' + o.id, when(o.createdAt) + ' · ' + money(o.total),
        o.cancelRequested ? 'Запрос на отмену' : statuses[o.status], o.status === 'new' || o.cancelRequested)}
      <div class="adm-info">${o.source==='china' ? tag('Из Китая', true) : o.preorder ? tag('Предзаказ', true) : ''}
        ${line('Клиент', '#' + (o.customerNo || o.userId))}
        ${contact(o)}
        ${o.cancelRequested ? `<section class="adm-cancellation">
          <h4>Клиент просит отменить заказ</h4>
          <p>${e(o.cancelReason || 'Причина не указана')}</p>
          <p>${e(statuses[o.status])} · ${o.paid ? 'Оплата получена' : 'Оплата не подтверждена'}</p>
          <p>Согласуйте возврат товара и денег с клиентом. Бот не переводит деньги автоматически.</p>
          ${button('approve-cancel', 'Подтвердить отмену', 'check', o.id, 'adm-warn')}
          ${button('deny-cancel', 'Оставить заказ', 'x', o.id)}
        </section>` : o.status === 'cancelled' && o.cancelReason ? line('Причина отмены', o.cancelReason) : ''}
        ${o.items.map(it => `<div class="adm-item">
          <h4>${e(it.name)}</h4><p>${e([it.size, it.color, it.sample ? 'Отливант' : '', it.preorder ? 'Предзаказ' : '',it.comment].filter(Boolean).join(' · '))}</p>
          ${line(it.lineTotal!=null?'Стоимость '+it.qty+' шт.':it.qty + ' × ' + money(it.price), money(it.lineTotal??it.price * it.qty))}
        </div>`).join('')}
        ${o.discount ? line(o.code || 'Скидка', Number.isFinite(o.discountAmount)?'−'+money(o.discountAmount)+' (до '+o.discount+'%)':'−' + o.discount + '%') : ''}
        ${o.giftDiscount > 0 ? line('Подарок', '−' + money(o.giftDiscount)) : ''}
        ${o.bonusSpent > 0 ? line('Списано бонусами', '−' + money(o.bonusSpent)) : ''}
        ${o.source==='china'?line('Заявка из Китая',o.chinaId)+line('Товары',money(o.goods))+line('Доставка из Китая',money(o.shipping))+(o.commission?line('Комиссия магазина',money(o.commission)):''):''}
        ${line('Сумма заказа', money(o.total))}
        ${line('Себестоимость зафиксированная при покупке',o.financeCost==null?'Неизвестна':money(o.financeCost))}
        <form data-form="finance-cost" data-id="${e(o.id)}">
          ${input('Фактические расходы на заказ целиком, BYN','actualCost',o.actualCost,'inputmode="decimal" maxlength="14" placeholder="Неизвестна / по стоимости товара"')}
          <p>Укажите все фактические затраты на этот заказ, включая отдельную доставку, если она вам обошлась в деньги. Пустое поле возвращает исходную стоимость при покупке (если была известна).</p>
          ${submit('Сохранить себестоимость')}
        </form>
        ${line('Оплата', payment(o))}
        ${line('Статус оплаты',o.total===0?'Доплата не требуется':o.paid?'Оплата получена':o.paymentClaimAt?'Ожидает проверки':'Не подтверждена')}
        ${o.receiptAttached?button('view-receipt','Открыть чек','image',o.id):''}
        ${o.reserveUntil&&!o.paid&&!o.paymentClaimAt?line('Резерв до',when(o.reserveUntil)):''}
        ${line('Получение', o.delivery === 'pickup' ? 'Самовывоз в Гомеле' : 'Европочта')}
        ${o.lastName || o.firstName ? line('Получатель', [o.lastName, o.firstName, o.middleName].filter(Boolean).join(' ')) : ''}
        ${o.phone ? line('Телефон', o.phone) : ''}
        ${o.europostAddress ? line('Отделение', o.europostAddress) : ''}
        ${o.status === 'cancelled' ? '<p>Заказ отменён. Изменить его статус нельзя.</p>' : o.cancelRequested ? '' : `
          <form data-form="status" data-id="${e(o.id)}">
            ${select('Статус доставки / заказа', 'status', statuses, o.status)}
            ${o.source==='china'?select('Этап из Китая','chinaStage',chinaStages,o.chinaStage||'pending'):''}
            ${o.delivery==='delivery'?input('Трек-номер Европочты','tracking',o.tracking,'maxlength="80" autocomplete="off"'):''}
            ${toggle('Оплата получена', 'paid', !!o.paid)}
            ${o.paymentClaimAt&&!o.paid?toggle('Отклонить заявление оплаты','rejectPayment',false):''}
            ${submit('Сохранить статус')}
          </form>`}
        ${button('remove', 'Удалить заказ', 'trash-2', o.id)}
      </div></details>`;
  }

  function clientRow(c) {
    const purchases = data.orders.filter(o => String(o.userId) === String(c.id));
    const total = purchases.reduce((sum, o) => sum + (o.status === 'completed' ? o.total : 0), 0);
    const name = [c.firstName, c.lastName].filter(Boolean).join(' ') || (c.username ? '@' + c.username : 'Покупатель');
    return `<details class="adm-card">
      ${summary(name, c.username ? '@' + c.username : 'Telegram ID ' + c.id, '#' + c.no)}
      <div class="adm-info">
        ${line('Telegram ID', c.id)}${line('Регистрация', when(c.createdAt))}${line('Последний визит', when(c.lastSeen))}
        ${line('Заказов', purchases.length)}${line('Сумма завершённых', money(total))}
        ${contact(c)}
        ${purchases.length ? button('client-orders', 'Заказы клиента', 'shopping-bag', c.id) : ''}
        ${data.china.some(r => String(r.userId) === String(c.id)) ? button('client-china', 'Заявки из Китая', 'truck', c.id) : ''}
      </div></details>`;
  }

  function chinaRow(c) {
    const name = c.username ? '@' + c.username : 'Клиент #' + (c.customerNo || c.userId);
    const locked=!!c.orderId||c.paid||c.status==='cancelled';
    const expired=c.status==='confirmed'&&!locked&&Date.parse(c.expiresAt)<=Date.now();
    const sources = { customer: 'Цена от покупателя', photo: 'Цена с фото', link: 'Цена по ссылке', unknown: 'Нужна цена' };
    return `<details class="adm-card">
      ${summary('#' + c.id, name + ' · ' + when(c.createdAt), c.orderDeleted?'Заказ удалён':c.orderId ? 'Заказ оформлен' : expired?'Срок истёк':stages[c.status], !c.orderId && (c.status !== 'confirmed'||expired))}
      <form class="adm-info" data-form="china" data-id="${e(c.id)}">
        ${c.orderId ? `<h4>Оформлен заказ №${e(c.orderId)}</h4>${c.orderDeleted?'':button('china-order', 'Открыть заказ', 'shopping-bag', c.orderId)}` : ''}
        ${contact(c)}
        ${line('Оплата', payment(c))}
        ${c.items.map((it, i) => {
          const image = safeLink(it.photo, true), link = safeLink(it.url);
          return `<div class="adm-item">
            <div class="adm-product">
              ${image ? `<button type="button" class="adm-enlarge" data-adm="photo" aria-label="Увеличить фото товара ${i + 1}"><img src="${e(image)}" loading="lazy" referrerpolicy="no-referrer" alt="Фото товара ${i + 1}"></button>` : ''}
              <div><h4>Товар ${i + 1} · ${it.qty??1} шт.</h4>
                <small>${e([it.size&&'Размер '+it.size,it.color,it.comment].filter(Boolean).join(' · '))}</small>
                ${c.status !== 'confirmed' && sources[it.priceSource] ? `<small>${e(sources[it.priceSource])}</small>` : ''}
                ${c.status !== 'confirmed' && it.weightSource === 'default' ? '<small>Вес по умолчанию. Проверьте вручную.</small>' : ''}
                ${link ? `<a href="${e(link)}" class="adm-source" ${target}>${e(new URL(link).hostname)} ${icon('external-link', 15)}</a>` : 'Проверьте ссылку'}</div>
            </div>
            <div class="adm-pair">
              ${input('Цена за 1 шт., CNY', 'cny', it.cny, locked ? 'readonly' : 'inputmode="decimal" required maxlength="13"')}
              ${input('Вес за 1 шт., кг', 'kg', it.kg, locked ? 'readonly' : 'inputmode="decimal" required maxlength="12"')}
            </div>
          </div>`;
        }).join('')}
        <p>${c.orderId ? '' : 'Проверьте цены и вес. Расчёт предварительный. '}Курс за 1 CNY — ${e(c.rate)} BYN, доставка — ${e(c.shippingPerKg??20)} BYN/кг, комиссия магазина — ${e(c.commissionPercent??0)}% от товара.</p>
        ${c.expiresAt&&!c.orderId?`<p>${expired?'Срок истёк. Отправьте обновлённый расчёт.':'Расчёт действителен до '+e(when(c.expiresAt))}</p>`:''}
        <div class="adm-estimate" aria-live="polite">${c.total == null ? 'Заполните все позиции' : line('Итого с доставкой', money(c.total))}</div>
        ${locked ? '' : submit('Отправить расчёт', 'send')}
        ${button('remove', 'Удалить заявку', 'trash-2', c.id)}
      </form>
    </details>`;
  }

  function chinaItems(form) {
    const fd = new FormData(form);
    const weights = fd.getAll('kg');
    return fd.getAll('cny').map((price, i) => ({ cny: number(price), kg: number(weights[i]) }));
  }

  function estimate(form) {
    const items = chinaItems(form);
    const box = form.querySelector('.adm-estimate');
    if (!items.every(it => it.cny > 0 && it.kg > 0 && Number.isFinite(it.cny + it.kg))) {
      box.textContent = 'Для расчёта нужны цена и вес каждого товара';
      return;
    }
    const request=pick(data.china, form.dataset.id);
    const fen = items.reduce((sum, item, i) => sum + Math.round(item.cny * 100)*(request.items[i].qty??1), 0);
    const grams = items.reduce((sum, item, i) => sum + Math.round(item.kg * 1000)*(request.items[i].qty??1), 0);
    const rate = request.rate;
    const goods = Number((BigInt(fen) * BigInt(Math.round(rate * 1e6)) + 500000n) / 1000000n);
    const shipping = Number((BigInt(grams)*BigInt(Math.round((request.shippingPerKg??20)*100))+500n)/1000n);
    const commission=Number((BigInt(goods)*BigInt(Math.round((request.commissionPercent??0)*100))+5000n)/10000n);
    box.innerHTML = line('Товары · ' + (fen / 100).toFixed(2) + ' CNY', money(goods / 100)) +
      line('Доставка · ' + (grams / 1000) + ' кг', money(shipping / 100)) + line('Комиссия магазина',money(commission/100)) + line('Итого ≈', money((goods + shipping + commission) / 100));
  }

  function reviewRow(r) {
    return `<article class="adm-card">
      <div class="adm-line"><h3>${e(r.name || 'Клиент #' + r.customerNo)}</h3>${tag(r.rating + ' / 5', r.rating >= 4)}</div>
      <small>${e(when(r.createdAt))} · Заказ #${e(r.orderId)}</small>
      ${r.productId?`<div class="adm-review-product">${safeLink(r.productImage,true)?`<img loading="lazy" src="${e(safeLink(r.productImage,true))}" alt="">`:''}<span><strong>${e(r.productName||'Товар из заказа')}</strong>${r.productImageCurrent?'<small>Фото из карточки товара</small>':''}</span></div>`:'<small>Старый отзыв о заказе · без привязки к товару</small>'}
      <div class="adm-review">${e(r.text)}</div>
      <div class="adm-meta">${tag(r.approved ? 'Опубликован' : 'На проверке', r.approved)}</div>
      <div class="adm-actions">${button('toggle', r.approved ? 'Скрыть' : 'Опубликовать', r.approved ? 'eye-off' : 'check', r.id)}
        ${iconOnly('message', 'send', 'Ответить покупателю от бота', r.userId)}
        ${iconOnly('remove', 'trash-2', 'Удалить отзыв', r.id)}</div></article>`;
  }

  function messageDialog(userId) {
    const dialog = document.createElement('dialog');
    const customer = pick(data.clients, userId);
    const recipient = customer?.username ? '@' + customer.username : 'Клиент #' + (customer?.no || userId);
    dialog.className = 'adm-dialog';
    dialog.innerHTML = `<form data-form="message" data-id="${e(userId)}"><h3>${e(recipient)}</h3>
      ${textarea('Сообщение от имени бота', 'text', '', 'required maxlength="1000" autofocus')}
      <p class="adm-error" role="alert"></p>
      <div class="adm-actions">${submit('Отправить', 'send')}${button('close', 'Отмена')}</div></form>`;
    panel.append(dialog);
    dialog.addEventListener('close', () => dialog.remove(), { once: true });
    dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
    dialog.showModal();
  }

  function showPhoto(img) {
    const dialog = document.createElement('dialog');
    dialog.className = 'adm-dialog adm-lightbox';
    dialog.innerHTML = iconOnly('close', 'x', 'Закрыть фото');
    dialog.append(img.cloneNode());
    panel.append(dialog);
    dialog.addEventListener('close', () => dialog.remove(), { once: true });
    dialog.showModal();
  }

  function storeForm() {
    const attrs = 'inputmode="decimal" required maxlength="14"';
    const terms=data.chinaPricing||{shippingPerKg:20,commissionPercent:0,quoteValidityDays:3};
    return `<form class="adm-editor" data-form="settings">
      <h2>Настройки магазина</h2>
      <div class="adm-card">
        ${input('Название магазина', 'brand', data.brand, 'required maxlength="60"')}
        ${input('Контакт в Telegram', 'contact', data.contact || '', 'required maxlength="33" placeholder="@username" autocomplete="off"')}
      </div>
      <div class="adm-card">
        <h3>Курсы валют</h3>
        <p>Укажите курсы для пересчёта цен. Заказы оформляются в белорусских рублях.</p>
        ${input('Белорусских рублей за 1 USD', 'USD', data.rates.USD, attrs)}
        ${input('Российских рублей за 1 BYN', 'RUB', data.rates.RUB, attrs)}
        ${input('Белорусских рублей за 1 CNY', 'CNY', data.rates.CNY ?? 0.5, attrs)}
      </div>
      <div class="adm-card"><h3>Резерв товаров</h3>${input('Срок резерва для перевода, минут','reservationMinutes',data.reservationMinutes??60,'type="number" min="5" max="10080" required')}<p>По истечении срока неоплаченный резерв возвращается в продажу. Заявленная оплата, наличные и оплаченные заказы исключены.</p></div>
      <div class="adm-card">
        <h3>Заказы из Китая</h3>
        <p>Параметры фиксируются при создании новой заявки. Текущие заявки сохраняют свой курс и тариф.</p>
        ${input('Доставка, BYN за кг','shippingPerKg',terms.shippingPerKg,attrs)}
        ${input('Комиссия от стоимости товара, %','commissionPercent',terms.commissionPercent,attrs)}
        ${input('Срок расчёта, 1–30 дней','quoteValidityDays',terms.quoteValidityDays,'type="number" min="1" max="30" step="1" required')}
      </div>
      <h2>Способы оплаты</h2>
      <p>Наличные доступны всегда. Для карты и криптовалюты добавьте варианты на выбор. Покупатель увидит только реквизиты выбранного варианта. Без реквизитов оплату нужно согласовать лично.</p>
      <p>Не указывайте CVV, PIN, пароли и секретные фразы.</p>
      ${paymentSection('card')}${paymentSection('crypto')}
      ${editorFooter('Сохранить настройки')}</form>
      <section class="adm-card"><h3>Резервное копирование</h3><p>Зашифрованная копия базы и фотографий проверяется перед скачиванием. Для восстановления нужен исходный SHOP_KEY. Храните файл и ключ отдельно, не передавайте третьим лицам.</p>${button('download-backup','Скачать резервную копию','package')}</section>`;
  }

  function paymentRow(type, option = {}) {
    const bank = type === 'card';
    return `<div class="adm-payment" data-id="${e(option.id)}">
      ${input(bank ? 'Банк или ЕРИП' : 'Монета и сеть', 'label', option.label,
        'autocomplete="off" maxlength="75" required placeholder="' + (bank ? 'Название банка' : 'Например, USDT · TRC20') + '"')}
      ${textarea('Реквизиты для перевода', 'details', option.details,
        'autocomplete="off" maxlength="1200" required placeholder="' +
        (bank ? 'Получатель и номер для перевода или путь в ЕРИП' : 'Публичный адрес кошелька в этой сети') + '"')}
      ${button('drop-payment', 'Убрать вариант', 'trash-2', type)}
    </div>`;
  }

  function paymentSection(type) {
    const rows = data.paymentOptions?.[type] || [];
    const legacy = data.payments?.[type];
    return `<section class="adm-card"><h3>${methods[type]}</h3>
      <div class="adm-payments" data-payment="${type}">${rows.map(item => paymentRow(type, item)).join('')}</div>
      ${button('add-payment', type === 'card' ? 'Добавить банк или ЕРИП' : 'Добавить сеть', 'plus', type)}
      ${legacy ? `${textarea('Прежние реквизиты', type, legacy, 'autocomplete="off" maxlength="1200"')}
        <p>Применяются, если список вариантов пуст. Чтобы их отключить, очистите это поле.</p>` : ''}
    </section>`;
  }

  function readPayments(type) {
    const seen = new Set();
    return [...el('[data-payment=' + type + ']').children].map(row => {
      const label = row.querySelector('[name=label]').value.trim();
      const details = row.querySelector('[name=details]').value.trim();
      if (!label || !details) throw new Error('Для каждого варианта укажите название и реквизиты.');
      const key = label.toLowerCase();
      if (seen.has(key)) throw new Error('Названия вариантов должны различаться. Повторяется «' + label + '».');
      seen.add(key);
      return {id: row.dataset.id || undefined, label, details};
    });
  }

  async function save(form) {
    const fd = new FormData(form);
    const v = Object.fromEntries(fd);
    const id = form.dataset.id;
    switch (form.dataset.form) {
      case 'product': {
        if (v.imageUrl?.trim() && !addImageUrl()) return;
        drawVariantStock();
        const product = {
          ...(editing.id ? { id: editing.id } : {}), category: v.category, subcategory: v.subcategory || '',
          name: v.name, brand: v.brand, description: v.description, price: v.price,
          sizeChart: (v.sizeChart||'').trim().split(/\n/).map(row=>row.trim()).filter(Boolean).map(row=>row.split('|').map(cell=>cell.trim())),
          samplePrice: v.samplePrice || null, unitCost:v.unitCost||null, sampleUnitCost:v.sampleUnitCost||null, sizes: fields(v.sizes), colors: fields(v.colors),
          variantStock: fd.has('variantMode')?[...form.querySelectorAll('[data-variant]')].map(input=>{const [size,color]=JSON.parse(input.dataset.variant);return{size,color,stock:input.value};}):null,
          stock: v.stock || null, active: fd.has('active'), preorder: fd.has('preorder'),
        };
        if (product.price.trim() === '' || !(number(product.price) > 0)) return toast('Проверьте цену');
        await run(async () => {
          // Save each completed upload in the draft so validation errors never re-upload it.
          for (let i = 0; i < images.length; i++) {
            if (typeof images[i] !== 'string') {
              el('.adm-error').textContent = 'Загрузка фото ' + (i + 1) + ' из ' + images.length + '…';
              const photo = await api('/api/admin/media', images[i], 'POST');
              if (!safeLink(photo.url, true)) throw new Error('Не удалось загрузить фото');
              images[i] = photo.url;
            }
          }
          el('.adm-error').textContent = '';
          await mutate('products', { ...product, images }, 'Товар сохранён');
        });
        break;
      }
      case 'promo': {
        if (!editing.code && data.promos.some(p => p.code === v.code.trim().toUpperCase())) {
          return toast('Код уже существует. Откройте его для редактирования.');
        }
        await run(() => mutate('promos', {
          code: v.code, discount: v.discount, limit: v.limit || null,
          expires: v.expires, active: fd.has('active'),
        }, 'Промокод сохранён'));
        break;
      }
      case 'settings': {
        const paymentOptions = { card: readPayments('card'), crypto: readPayments('crypto') };
        await run(() => mutate('settings', {
          reservationMinutes:number(v.reservationMinutes),brand: v.brand, contact: v.contact.trim().replace(/^@/, ''),
          rates: { USD: number(v.USD), RUB: number(v.RUB), CNY: number(v.CNY) },
          chinaPricing:{shippingPerKg:number(v.shippingPerKg),commissionPercent:number(v.commissionPercent),quoteValidityDays:number(v.quoteValidityDays)},
          payments: { card: v.card?.trim() || '', crypto: v.crypto?.trim() || '' },
          paymentOptions,
        }, 'Настройки сохранены'));
        break;
      }
      case 'finance-expense':
        await run(() => mutate('finance/expenses', {...(id?{id}:{}), day:v.day, category:v.category, amount:v.amount, label:v.label}, 'Расход сохранён'));
        break;
      case 'finance-cost':
        await run(() => mutate('finance/orders/'+encoded(id), {actualCost:v.actualCost||null}, 'Себестоимость сохранена'));
        break;
      case 'status':
        if(fd.has('rejectPayment')&&fd.has('paid'))return toast('Выберите только одно действие с оплатой');
        if (v.status === 'cancelled' && !await confirmAction('Отменить заказ и вернуть товары на склад? Изменить статус после отмены нельзя.', 'Отменить заказ')) return;
        await run(() => mutate('orders/' + encoded(id), { status: v.status, paid: fd.has('paid'), rejectPayment:fd.has('rejectPayment'), ...(v.tracking!==undefined?{tracking:v.tracking}:{}), ...(v.chinaStage?{chinaStage:v.chinaStage}:{}) }, 'Статус изменён'));
        break;
      case 'china': {
        if (pick(data.china, id)?.orderId) return;
        const items = chinaItems(form);
        if (!items.every(it => it.cny > 0 && it.kg > 0 && Number.isFinite(it.cny + it.kg))) return toast('Проверьте цены и вес всех товаров');
        if (!await confirmAction('Подтвердить расчёт и отправить его покупателю?', 'Отправить')) return;
        await run(() => mutate('china/' + encoded(id), { items }, 'Расчёт подтверждён'));
        break;
      }
      case 'message':
        if (!v.text.trim()) return;
        await run(async () => {
          await api('/api/admin/message', { userId: id, text: v.text.trim() });
          form.closest('dialog').close();
          toast('Сообщение отправлено');
        });
        break;
    }
  }

  function go(next, search = '') {
    editing = null;
    query = search;
    images = [];
    tab = next;
    pageSize = 25;
    filter = '';
    dirty = false;
    render();
    panel.scrollIntoView({ block: 'start' });
  }

  async function act(control) {
    const { adm: action, value } = control.dataset;
    if (['exit', 'tab', 'reload', 'cancel', 'client-orders', 'client-china', 'china-order', 'finance-order', 'finance-unpaid'].includes(action) &&
      dirty && !await confirmAction('Выйти без сохранения изменений?', 'Выйти')) return;
    switch (action) {
      case 'finance-order': return go('orders',value);
      case 'finance-unpaid':
        go('orders');filter='unpaid';render();return;
      case 'finance-remove':
        if(await confirmAction('Удалить запись о расходе из расчёта?','Удалить'))return run(()=>mutate('finance/expenses/'+encoded(value),{confirmed:true},'Расход удалён','DELETE'));
        return;
      case 'finance-export': return run(async()=>{
        const report=await api('/api/admin/finance/export');
        const url=URL.createObjectURL(new Blob([report.csv],{type:'text/csv;charset=utf-8'}));
        const a=document.createElement('a');a.href=url;a.download=report.filename||'shop-finance.csv';document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);
        toast('Отчёт подготовлен для Excel');
      });
      case 'exit': return back();
      case 'download-backup': return run(async()=>{
        const response=await fetch('/api/admin/backup',{signal:AbortSignal.timeout(120000),headers:{'x-telegram-init-data':window.Telegram?.WebApp?.initData||''}});
        if(!response.ok){const result=await response.json().catch(()=>({}));throw Error(result.error||'Не удалось скачать копию');}
        const blob=await response.blob(),url=URL.createObjectURL(blob),a=document.createElement('a');
        a.href=url;a.download='shop-backup-'+new Date().toISOString().slice(0,10)+'.shopbackup';
        document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);
        toast('Проверенная зашифрованная копия подготовлена');
      });
      case 'retry-notification': return run(() => mutate('notifications/' + encoded(value) + '/retry',{},'Уведомление отправлено'));
      case 'reload':
        dirty = false;
        editing = null;
        return run(load);
      case 'tab': return go(value);
      case 'cancel': return go(tab, query);
      case 'more': pageSize += 25; return renderList();
      case 'edit':
        editing = value ? (tab === 'products' ? pick(data.products, value) : data.promos.find(p => p.code === value)) : {};
        if (!editing) return;
        images = [...(editing.images || [])];
        render();
        return panel.scrollIntoView({ block: 'start' });
      case 'cover':
        images.unshift(...images.splice(Number(value), 1));
        dirty = true;
        return drawPhotos();
      case 'drop-photo':
        images.splice(Number(value), 1);
        dirty = true;
        return drawPhotos();
      case 'add-link': return addImageUrl();
      case 'prizes': return openPrizes(value);
      case 'view-receipt': {
        return run(async()=>{
          const blob=await api('/api/orders/'+encoded(value)+'/receipt',undefined,'GET','blob');
          const url=URL.createObjectURL(blob),dlg=document.createElement('dialog');
          const img=document.createElement('img');img.src=url;img.alt='Чек оплаты';img.style.maxWidth='100%';
          const close=document.createElement('button');close.type='button';close.className='adm-btn';close.textContent='Закрыть';close.onclick=()=>dlg.close();
          dlg.append(img,close);document.body.append(dlg);dlg.addEventListener('close',()=>{URL.revokeObjectURL(url);dlg.remove();},{once:true});dlg.showModal();
        });
      }
      case 'add-payment': {
        const list = el('[data-payment=' + value + ']');
        list.insertAdjacentHTML('beforeend', paymentRow(value));
        list.lastElementChild.querySelector('input').focus();
        dirty = true;
        break;
      }
      case 'drop-payment': {
        const row = control.closest('.adm-payment');
        const label = row.querySelector('input').value.trim();
        if ((label || row.querySelector('textarea').value.trim()) &&
          !await confirmAction('Убрать ' + (label ? '«' + label + '»' : 'вариант') + ' из способов оплаты?', 'Убрать')) return;
        row.remove();
        el('[data-adm=add-payment][data-value=' + value + ']').focus();
        dirty = true;
        break;
      }
      case 'approve-cancel':
      case 'deny-cancel': {
        const order = pick(data.orders, value);
        if (!order?.cancelRequested) return;
        const approve = action === 'approve-cancel';
        const question = approve ?
          'Отменить заказ №' + value + ' и вернуть товар на склад? Денежный перевод нужно вернуть самостоятельно.' :
          'Отклонить запрос на отмену заказа №' + value + '? Покупатель получит текущий статус.';
        if (!await confirmAction(question, approve ? 'Отменить заказ' : 'Оставить заказ')) return;
        return run(() => mutate('orders/' + encoded(value),
          { resolve: true, status: approve ? 'cancelled' : order.status, paid: !!order.paid },
          approve ? 'Заказ отменён' : 'Запрос на отмену отклонён'));
      }
      case 'toggle':
        if (tab === 'reviews') {
          const review = pick(data.reviews, value);
          return run(() => mutate('reviews/' + encoded(value), { approved: !review.approved }, review.approved ? 'Отзыв скрыт' : 'Отзыв опубликован'));
        }
        if (tab === 'products') {
          const p = pick(data.products, value);
          return run(() => mutate('products', { id: p.id, active: !p.active }, p.active ? 'Товар в архиве' : 'Товар на витрине'));
        }
        if (tab === 'promos') {
          const p = data.promos.find(p => p.code === value);
          return run(() => mutate('promos', { code: p.code, active: !p.active }, p.active ? 'Код отключён' : 'Код активирован'));
        }
        break;
      case 'copy':
        try { await navigator.clipboard.writeText(value); toast('Код скопирован'); }
        catch { toast('Промокод ' + value); }
        break;
      case 'remove': {
        if (tab === 'orders' || tab === 'china') {
          const record = pick(data[tab], value);
          if (!record) return;
          const title = tab === 'orders' ? 'заказ' : 'заявку из Китая';
          const restored = tab === 'orders' && !record.paid && ['new','confirmed'].includes(record.status);
          const hint = restored ? 'Зарезервированные товары вернутся на склад.' :
            'Деньги не возвращаются автоматически.';
          if (!await confirmAction('Удалить ' + title + ' №' + value + ' из истории магазина и покупателя? ' + hint + ' Восстановить запись нельзя.', 'Удалить')) return;
          return run(() => mutate(tab + '/' + encoded(value), { confirmed: true }, 'Запись удалена', 'DELETE'));
        }
        const title = { products: 'товар', promos: 'промокод', reviews: 'отзыв' }[tab];
        if (title && await confirmAction('Удалить ' + title + ' навсегда?', 'Удалить')) {
          await run(() => mutate(tab + '/' + encoded(value), undefined, 'Удалено', 'DELETE'));
        }
        break;
      }
      case 'china-order': return go('orders', value);
      case 'client-orders': return go('orders', 'id:' + value);
      case 'client-china': return go('china', 'id:' + value);
      case 'photo': return showPhoto(control.querySelector('img'));
      case 'message': return messageDialog(value);
      case 'close': return control.closest('dialog').close();
    }
  }

  panel.addEventListener('submit', event => {
    event.stopPropagation();
    if (!event.target.dataset.form) return;
    event.preventDefault();
    if (!busy) save(event.target).catch(error => toast(error.message));
  });
  panel.addEventListener('click', event => {
    const control = event.target.closest('[data-adm]');
    if (!control) return;
    event.preventDefault();
    if (!busy) act(control).catch(error => toast(error.message));
  });
  panel.addEventListener('input', ({ target: field }) => {
    if (field.hasAttribute('data-query')) {
      query = field.value;
      pageSize = 25;
      renderList();
      return;
    }
    const form = field.closest('form');
    if (!form || form.dataset.form === 'message') return;
    dirty = true;
    if (form.dataset.form === 'china') estimate(form);
  });
  panel.addEventListener('change', ({ target: field }) => {
    if (field.hasAttribute('data-filter')) {
      filter = field.value;
      pageSize = 25;
      renderList();
    }
    if (field.name === 'category' || field.name === 'subcategory') setCategory();
    if(['sizes','colors','variantMode'].includes(field.name))drawVariantStock();
    if (field.type === 'file') {
      const files = Array.from(field.files);
      field.value = '';
      if (!files.length) return;
      if (files.some(f => f.type && !f.type.startsWith('image/') && f.type !== 'application/octet-stream')) return toast('Выберите файлы изображений');
      images.push(...files);
      dirty = true;
      drawPhotos();
    }
  });
  panel.addEventListener('keydown', event => {
    if (event.key === 'Enter' && event.target.name === 'imageUrl') {
      event.preventDefault();
      if (!busy) addImageUrl();
    }
  });
  panel.addEventListener('toggle', event => {
    const form = event.target.querySelector('form[data-form=china]');
    if (event.target.open && form) estimate(form);
  }, true);

  panel.innerHTML = '<div role="status" class="adm-empty">Загружаем данные…</div>';
  try { await load(); }
  catch (error) { showRetry(error.message || 'Не удалось открыть кабинет'); }
}

const tabs = {
  products: ['Товары', 'package'], orders: ['Заказы', 'shopping-bag'],
  china: ['Китай', 'truck'], clients: ['Клиенты', 'user-round'],
  reviews: ['Отзывы', 'star'], promos: ['Промокоды', 'ticket-percent'],
  wheel: ['Колесо', 'sparkle'], settings: ['Магазин', 'settings-2'],
};
const statuses = {
  new: 'Новый', confirmed: 'Подтверждён', sent: 'Отправлен',
  completed: 'Завершён', cancelled: 'Отменён',
};
const stages = { pending: 'Уточнить цену', estimated: 'Оценка готова', confirmed: 'Подтверждено' };
const methods = { cash: 'Наличные', card: 'Карта / ЕРИП', crypto: 'Криптовалюта' };
const byn = new Intl.NumberFormat('ru-BY', { style: 'currency', currency: 'BYN', currencyDisplay: 'code' });
const minsk = new Intl.DateTimeFormat('ru-BY', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Minsk' });
const money = v => byn.format(v);
const when = v => v && Number.isFinite(+new Date(v)) ? minsk.format(new Date(v)) : '—';
const fields = s => s.split(',').map(t => t.trim()).filter(Boolean);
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

export async function mountAdmin(root, { api, toast, icon, esc, refresh, back, categories, subs }) {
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
  let data, editing = null, images = [], tab = 'products', busy = false, dirty = false;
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
    const fresh = await api('/api/admin');
    data = { orders: [], products: [], promos: [], clients: [], china: [], reviews: [], payments: {}, ...fresh };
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
    toast(result?.notified === false ? 'Сохранено, но уведомление не доставлено. Напишите клиенту в Telegram.' : message);
    const [admin, shop] = await Promise.allSettled([load(), refresh()]);
    if (admin.status === 'rejected' && panel.isConnected) showRetry('Сохранено. Обновите список, чтобы увидеть изменения.');
    else if (shop.status === 'rejected') toast('Сохранено. Обновите витрину перед выходом.');
  }

  function showRetry(message) {
    panel.innerHTML = `<div class="adm-empty">${icon('circle-alert', 36)}<b>${e(message)}</b>${button('reload', 'Повторить', 'refresh-cw')}</div>`;
  }

  function render() {
    const counts = {
      orders: data.orders.filter(o => o.status === 'new').length,
      china: data.china.filter(c => c.status !== 'confirmed').length,
      reviews: data.reviews.filter(r => !r.approved).length,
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
      body.innerHTML = wheelForm();
      drawWheel();
    } else if (tab === 'settings') body.innerHTML = storeForm();
    else {
      const filtering = {
        products: { '': 'Все категории', ...productCategories, preorder: 'Предзаказ', hidden: 'Скрыты' },
        orders: { '': 'Все статусы', ...statuses }, china: { '': 'Все заявки', ...stages },
        reviews: { '': 'Все отзывы', pending: 'На проверке', live: 'Опубликованы' },
      }[tab];
      const hint = {
        products: 'Имя, бренд', orders: 'Номер, имя', china: 'Номер, имя',
        clients: 'Номер, имя или @username', reviews: 'Текст, заказ', promos: 'Найти промокод',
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
    if (filter && tab === 'products') {
      if (filter === 'preorder' ? !obj.preorder : filter === 'hidden' ? obj.active : obj.category !== filter) return false;
    }
    if (filter && tab === 'reviews' && (filter === 'live') !== !!obj.approved) return false;
    if (filter && ['orders', 'china'].includes(tab) && filter !== obj.status) return false;
    const search = query.trim().replace(/^[@#]/, '').toLocaleLowerCase('ru');
    if (['orders', 'china'].includes(tab) && /^id:\d+$/.test(search)) return String(obj.userId) === search.slice(3);
    if (!search) return true;
    return [
      obj.id, obj.brand, obj.name, obj.code, obj.no, obj.customerNo, obj.username, obj.phone,
      obj.userId, obj.firstName, obj.lastName, obj.text, obj.orderId, ...(obj.items || []).map(it => it.name),
    ].join(' ').toLocaleLowerCase('ru').includes(search);
  }

  function renderList() {
    const list = data[tab].filter(matches);
    const display = { products: productRow, orders: orderRow, clients: clientRow, china: chinaRow, promos: promoRow, reviews: reviewRow }[tab];
    const blank = {
      products: ['Каталог пока пуст', 'Добавьте товар здесь или отправьте боту команду /add.'],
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
    const status = !p.active ? 'Скрыт' : p.stock === 0 ? (p.preorder ? 'Предзаказ' : 'Нет в наличии') :
      (p.stock == null ? 'В наличии' : 'Остаток ' + p.stock + ' шт.');
    return `<article class="adm-card">
      <div class="adm-product">
        ${photo ? `<img loading="lazy" src="${e(photo)}" alt="" referrerpolicy="no-referrer">` : `<span class="adm-no-photo">${icon('package')}</span>`}
        <div><small>${e([productCategories[p.category], p.brand].filter(Boolean).join(' · '))}</small>
          <h3>${e(p.name)}</h3><b>${money(p.price)}</b> ${tag(status, p.active && p.stock !== 0)}</div></div>
      <div class="adm-actions">${button('edit', 'Изменить', 'pencil', p.id)}
        ${iconOnly('toggle', p.active ? 'eye-off' : 'eye', p.active ? 'Скрыть товар' : 'Показать товар', p.id)}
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
        <div class="adm-pair">${select('Категория', 'category', productCategories, p.category)}
          ${select('Подкатегория', 'subcategory', { '': 'Без подкатегории', ...subs }, p.subcategory)}</div>
        ${input('Бренд', 'brand', p.brand, 'maxlength="80"')}
        ${textarea('Описание', 'description', p.description, 'maxlength="2500"')}
      </div>
      <div class="adm-card">
        <h3>Цена и наличие</h3>
        <div class="adm-pair">${input('Цена, BYN', 'price', p.price, price + ' required')}
          ${input('Отливант, BYN', 'samplePrice', p.samplePrice, price)}
          ${input('Остаток, шт.', 'stock', p.stock, 'type="number" inputmode="numeric" min="0" max="999999" placeholder="Без лимита"')}</div>
        ${toggle('Предзаказ при нулевом остатке', 'preorder', !!p.preorder)}
        <p>Пустой остаток означает, что количество не ограничено. Для продажи только по предзаказу укажите 0 и включите предзаказ.</p>
        ${input('Размеры через запятую', 'sizes', p.sizes?.join(', '), 'placeholder="XS, S, M, L"')}
        ${input('Цвета через запятую', 'colors', p.colors?.join(', '), 'placeholder="Белый, чёрный"')}
      </div>
      <div class="adm-card"><h3>Фотографии</h3>
        <p>До 10 фото в формате JPG, PNG или WebP, до 6 МБ каждое. Первое фото будет обложкой.</p>
        <div class="adm-photos"></div>
        <label class="adm-upload">${icon('image-plus', 20)} Загрузить фото<input type="file" accept="image/jpeg,image/png,image/webp" multiple></label>
        <div class="adm-inline">${input('Или добавьте ссылку', 'imageUrl', '', 'type="url" placeholder="https://" maxlength="2048"')}
          ${iconOnly('add-link', 'plus', 'Добавить ссылку')}</div>
      </div>
      ${toggle('Показывать на витрине', 'active', p.active !== false)}
      ${editorFooter('Сохранить товар')}
    </form>`;
  }

  function editorFooter(label) {
    return `<p role="alert" class="adm-error"></p>
      <div class="adm-actions">${submit(label)}${button('cancel', 'Назад')}</div>`;
  }

  function setCategory() {
    const current = el('[name=category]').value;
    for (const [name, category] of [['subcategory', 'clothes'], ['samplePrice', 'perfume']]) {
      const control = el('[name=' + name + ']');
      control.disabled = current !== category;
      control.closest('label').hidden = control.disabled;
    }
  }

  function drawPhotos() {
    const area = el('.adm-photos');
    area.replaceChildren();
    images.forEach((photo, i) => {
      const card = document.createElement('div');
      const img = document.createElement('img');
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
    if (!link || images.length >= 10) {
      input.focus();
      toast(!link ? 'Нужна корректная ссылка HTTPS' : 'Можно добавить до 10 фото');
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
      ${summary('#' + o.id, when(o.createdAt) + ' · ' + money(o.total), statuses[o.status], o.status === 'new')}
      <div class="adm-info">${o.preorder ? tag('Предзаказ', true) : ''}
        ${line('Клиент', '#' + (o.customerNo || o.userId))}
        ${contact(o)}
        ${o.items.map(it => `<div class="adm-item">
          <h4>${e(it.name)}</h4><p>${e([it.size, it.color, it.sample ? 'Отливант' : '', it.preorder ? 'Предзаказ' : ''].filter(Boolean).join(' · '))}</p>
          ${line(it.qty + ' × ' + money(it.price), money(it.price * it.qty))}
        </div>`).join('')}
        ${o.discount ? line(o.code || 'Скидка', '−' + o.discount + '%') : ''}
        ${line('Сумма заказа', money(o.total))}
        ${line('Оплата', methods[o.payment] || 'Уточнить')}
        ${line('Получение', o.delivery === 'pickup' ? 'Самовывоз в Гомеле' : 'Европочта')}
        ${o.lastName || o.firstName ? line('Получатель', [o.lastName, o.firstName, o.middleName].filter(Boolean).join(' ')) : ''}
        ${o.phone ? line('Телефон', o.phone) : ''}
        ${o.europostAddress ? line('Отделение', o.europostAddress) : ''}
        ${o.status === 'cancelled' ? '<p>Заказ отменён. Изменить его статус нельзя.</p>' : `
          <form data-form="status" data-id="${e(o.id)}">
            ${select('Статус заказа', 'status', statuses, o.status)}
            ${toggle('Оплата получена', 'paid', !!o.paid)}
            ${submit('Сохранить статус')}
          </form>`}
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
    return `<details class="adm-card">
      ${summary('#' + c.id, name + ' · ' + when(c.createdAt), stages[c.status], c.status !== 'confirmed')}
      <form class="adm-info" data-form="china" data-id="${e(c.id)}">
        ${contact(c)}
        ${c.items.map((it, i) => {
          const image = safeLink(it.photo, true), link = safeLink(it.url);
          return `<div class="adm-item">
            <div class="adm-product">
              ${image ? `<button type="button" class="adm-enlarge" data-adm="photo" aria-label="Увеличить фото товара ${i + 1}"><img src="${e(image)}" loading="lazy" referrerpolicy="no-referrer" alt="Фото товара ${i + 1}"></button>` : ''}
              <div><h4>Товар ${i + 1}</h4>
                ${link ? `<a href="${e(link)}" class="adm-source" ${target}>${e(new URL(link).hostname)} ${icon('external-link', 15)}</a>` : 'Проверьте ссылку'}</div>
            </div>
            <div class="adm-pair">
              ${input('Цена, CNY', 'cny', it.cny, 'inputmode="decimal" required maxlength="13"')}
              ${input('Вес, кг', 'kg', it.kg, 'inputmode="decimal" required maxlength="12"')}
            </div>
          </div>`;
        }).join('')}
        <p>Проверьте цены и вес. Расчёт предварительный. Курс за 1 CNY — ${e(c.rate)} BYN, почта — 20 BYN/кг.</p>
        <div class="adm-estimate" aria-live="polite">${c.total == null ? 'Заполните все позиции' : line('Итого с доставкой', money(c.total))}</div>
        ${submit('Отправить расчёт', 'send')}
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
    const fen = items.reduce((sum, item) => sum + Math.round(item.cny * 100), 0);
    const grams = items.reduce((sum, item) => sum + Math.round(item.kg * 1000), 0);
    const rate = pick(data.china, form.dataset.id).rate;
    const goods = Number((BigInt(fen) * BigInt(Math.round(rate * 1e6)) + 500000n) / 1000000n);
    const shipping = Math.round(grams * 20 / 10);
    box.innerHTML = line('Товары · ' + (fen / 100).toFixed(2) + ' CNY', money(goods / 100)) +
      line('Доставка · ' + (grams / 1000) + ' кг', money(shipping / 100)) + line('Итого ≈', money((goods + shipping) / 100));
  }

  function reviewRow(r) {
    return `<article class="adm-card">
      <div class="adm-line"><h3>${e(r.name || 'Клиент #' + r.customerNo)}</h3>${tag(r.rating + ' / 5', r.rating >= 4)}</div>
      <small>${e(when(r.createdAt))} · Заказ #${e(r.orderId)}</small>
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
      <div class="adm-card">
        <h3>Реквизиты для оплаты</h3>
        <p>Покупатели увидят эти данные для перевода. Не указывайте коды CVV, PIN, пароли или секретные фразы. Если поле пустое, перевод нужно согласовать лично.</p>
        ${textarea('Карта или ЕРИП', 'card', data.payments.card, 'autocomplete="off" maxlength="1200" placeholder="Получатель и номер для перевода или путь в ЕРИП"')}
        ${textarea('Криптовалюта', 'crypto', data.payments.crypto, 'autocomplete="off" maxlength="1200" placeholder="Монета, сеть, адрес кошелька"')}
      </div>
      ${editorFooter('Сохранить настройки')}</form>`;
  }

  function segment(value) {
    return `<div>${input('Скидка, %', 'sector', value, 'type="number" inputmode="numeric" min="0" max="100" required')}
      ${iconOnly('delete-segment', 'x', 'Убрать сектор')}</div>`;
  }

  function wheelForm() {
    return `<form class="adm-editor" data-form="wheel"><h2>Колесо фортуны</h2>
      <div class="adm-card">${toggle('Колесо доступно покупателям', 'enabled', data.wheel.enabled)}
        <div class="adm-preview"><svg viewBox="0 0 220 220" role="img" aria-label="Предпросмотр колеса"></svg>
          <div class="adm-odds"></div>
        </div>
        <p>Все секторы равновероятны. Ноль означает попытку без приза. Каждый покупатель может крутить колесо один раз в день до полуночи по Минску.</p>
      </div>
      <div class="adm-card"><h3>Секторы</h3><p>От 2 до 16 секторов. Укажите скидку от 0 до 100%.</p>
        <div class="adm-segments">${data.wheel.segments.map(segment).join('')}</div>
        ${button('add-segment', 'Добавить сектор', 'plus')}
      </div>
      ${editorFooter('Сохранить колесо')}</form>`;
  }

  function drawWheel() {
    const sectors = [...panel.querySelectorAll('[name=sector]')];
    const n = sectors.length;
    const point = (angle, distance) => [110 + Math.sin(angle) * distance, 110 - Math.cos(angle) * distance];
    const step = Math.PI * 2 / n;
    let wins = 0;
    el('.adm-preview svg').innerHTML = sectors.map((input, i) => {
      input.previousElementSibling.textContent = '№ ' + (i + 1) + ', %';
      const value = input.validity.valid ? Number(input.value) : null;
      const [x, y] = point(step * (i + 0.5), 78);
      if (value) wins++;
      return `<path d="M110,110 L${point(i * step, 106)} A106,106 0 0,1 ${point((i + 1) * step, 106)} Z"
          stroke="#fff" stroke-width="1.5" fill="${value ? '#c1fb00' : '#171818'}"/>
        <text x="${x}" y="${y + 3.5}" text-anchor="middle" fill="${value ? '#131410' : '#fff'}" font-size="${n > 12 ? 9 : 12}" font-weight="800">${value === null ? '?' : value + '%'}</text>`;
    }).join('') + '<circle cx="110" cy="110" r="13" fill="#fff"/><circle cx="110" cy="110" r="7" fill="#101110"/>';
    el('.adm-odds').innerHTML = line('Секторов', n) + line('Со скидкой', wins) +
      line('Шанс выигрыша', Number((wins * 100 / n).toFixed(1)) + '%');
    panel.querySelectorAll('[data-adm=delete-segment]').forEach(btn => { btn.disabled = n <= 2; });
    el('[data-adm=add-segment]').disabled = n >= 16;
  }

  async function save(form) {
    const fd = new FormData(form);
    const v = Object.fromEntries(fd);
    const id = form.dataset.id;
    switch (form.dataset.form) {
      case 'product': {
        if (v.imageUrl?.trim() && !addImageUrl()) return;
        const product = {
          ...(editing.id ? { id: editing.id } : {}), category: v.category, subcategory: v.subcategory || '',
          name: v.name, brand: v.brand, description: v.description, price: v.price,
          samplePrice: v.samplePrice || null, sizes: fields(v.sizes), colors: fields(v.colors),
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
      case 'wheel':
        await run(() => mutate('settings', {
          wheel: { enabled: fd.has('enabled'), segments: fd.getAll('sector').map(Number) },
        }, 'Колесо обновлено'));
        break;
      case 'settings':
        await run(() => mutate('settings', {
          brand: v.brand, contact: v.contact.trim().replace(/^@/, ''),
          rates: { USD: number(v.USD), RUB: number(v.RUB), CNY: number(v.CNY) },
          payments: { card: v.card.trim(), crypto: v.crypto.trim() },
        }, 'Настройки сохранены'));
        break;
      case 'status':
        if (v.status === pick(data.orders, id)?.status && fd.has('paid') === !!pick(data.orders, id)?.paid) return toast('Этот статус уже установлен');
        if (v.status === 'cancelled' && !await confirmAction('Отменить заказ и вернуть товары на склад? Изменить статус после отмены нельзя.', 'Отменить заказ')) return;
        await run(() => mutate('orders/' + encoded(id), { status: v.status, paid: fd.has('paid') }, 'Статус изменён'));
        break;
      case 'china': {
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
    if (['exit', 'tab', 'reload', 'cancel', 'client-orders', 'client-china'].includes(action) &&
      dirty && !await confirmAction('Выйти без сохранения изменений?', 'Выйти')) return;
    switch (action) {
      case 'exit': return back();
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
      case 'add-segment':
        if (el('.adm-segments').children.length >= 16) return;
        el('.adm-segments').insertAdjacentHTML('beforeend', segment(0));
        dirty = true;
        return drawWheel();
      case 'delete-segment':
        if (el('.adm-segments').children.length <= 2) return;
        control.parentElement.remove();
        dirty = true;
        return drawWheel();
      case 'toggle':
        if (tab === 'reviews') {
          const review = pick(data.reviews, value);
          return run(() => mutate('reviews/' + encoded(value), { approved: !review.approved }, review.approved ? 'Отзыв скрыт' : 'Отзыв опубликован'));
        }
        if (tab === 'products') {
          const p = pick(data.products, value);
          return run(() => mutate('products', { id: p.id, active: !p.active }, p.active ? 'Товар скрыт' : 'Товар на витрине'));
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
        const title = { products: 'товар', promos: 'промокод', reviews: 'отзыв' }[tab];
        if (title && await confirmAction('Удалить ' + title + ' навсегда?', 'Удалить')) {
          await run(() => mutate(tab + '/' + encoded(value), undefined, 'Удалено', 'DELETE'));
        }
        break;
      }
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
    if (field.name === 'sector') drawWheel();
    if (form.dataset.form === 'china') estimate(form);
  });
  panel.addEventListener('change', ({ target: field }) => {
    if (field.hasAttribute('data-filter')) {
      filter = field.value;
      pageSize = 25;
      renderList();
    }
    if (field.name === 'category') setCategory();
    if (field.type === 'file') {
      const files = Array.from(field.files);
      field.value = '';
      if (files.length + images.length > 10) return toast('Не более 10 фото на один товар');
      if (files.some(f => !['image/jpeg', 'image/png', 'image/webp'].includes(f.type) || f.size > 6 * 1024 * 1024)) {
        return toast('Выберите JPG, PNG или WebP до 6 МБ');
      }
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

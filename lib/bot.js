'use strict';

const { randomBytes } = require('node:crypto');

const categories = { shoes: 'Обувь', clothes: 'Одежда', tech: 'Техника и аксессуары', perfume: 'Духи' };
const subcategories = {
  't-shirts': 'Футболки и майки', longsleeves: 'Лонгсливы', hoodies: 'Кофты и свитшоты', sweaters: 'Свитера',
  jackets: 'Куртки и пуховики', vests: 'Жилетки', pants: 'Штаны и джинсы', shorts: 'Шорты',
  shirts: 'Рубашки', accessories: 'Аксессуары'
};
const statuses = {
  new: 'Новый', confirmed: 'Подтверждён', sent: 'Отправлен', completed: 'Завершён', cancelled: 'Отменён'
};
const methods = { cash: 'Наличные', card: 'Карта / ЕРИП', crypto: 'Криптовалюта' };
const fields = {
  name: 'Как называется товар? Пришлите название до 120 символов.',
  category: 'Выберите категорию.',
  subcategory: 'В какой раздел одежды добавить товар?',
  price: 'Укажите цену в BYN, например 89,90.',
  samplePrice: 'Если продаёте отливанты, укажите цену отливанта в BYN.',
  photo: 'Отправьте одно фото товара как фотографию. Другие снимки можно добавить в мини-приложении.',
  brand: 'Пришлите название бренда.',
  sizes: 'Укажите размеры или объёмы через запятую, например S, M, L.',
  colors: 'Укажите цвета через запятую.',
  description: 'Пришлите описание товара до 2 500 символов.',
  stock: 'Сколько штук в наличии? Введите 0, если товар закончился. Пропустите, чтобы не ограничивать количество.',
  confirm: 'Проверьте карточку перед публикацией.'
};
const optional = ['samplePrice', 'photo', 'brand', 'sizes', 'colors', 'description', 'stock'];
const cb = (text, callback_data) => ({ text, callback_data });
const button = (text, url) => ({ text, url });
const web = (text, url) => ({ text, web_app: { url } });
const lines = (...v) => v.filter(Boolean).join('\n');
const money = value => Number(value).toFixed(2).replace('.', ',') + ' BYN';
const validId = id => /^[1-9]\d{0,15}$/.test(String(id)) && Number.isSafeInteger(Number(id));
const validName = name => /^[a-zA-Z0-9_]{5,32}$/.test(name || '');
const bestPhoto = msg => (msg?.photo || []).reduce((a, b) => !a || b.width * b.height > a.width * a.height ? b : a, null)?.file_id;
const nonce = () => randomBytes(6).toString('hex');

function wizardSteps(p) {
  return ['name', 'category', ...(p.category === 'clothes' ? ['subcategory'] : []), 'price',
    ...(p.category === 'perfume' ? ['samplePrice'] : []), 'photo', 'brand', 'sizes', 'colors', 'description', 'stock', 'confirm'];
}

function wizardView(draft, error = '') {
  const { step, product: p } = draft;
  const action = (text, name) => cb(text, 'w:' + draft.key + ':' + name);
  const rows = [];
  if (step === 'category' || step === 'subcategory') {
    const choices = Object.entries(step === 'category' ? categories : subcategories);
    for (let i = 0; i < choices.length; i += 2) {
      rows.push(choices.slice(i, i + 2).map(([v, name]) => action(name, v)));
    }
  }
  if (step === 'confirm') {
    rows.push([action('Опубликовать', 'publish')]);
    rows.push([action(p.preorder ? 'Отключить предзаказ' : 'Включить предзаказ · остаток 0', 'preorder')]);
  }
  if (optional.includes(step)) rows.push([action('Пропустить', 'skip'), action('К проверке', 'finish')]);
  rows.push([...(step === 'name' ? [] : [action('‹ Назад', 'back')]), action('Отмена', 'cancel')]);
  const summary = step === 'confirm' ? lines(
    p.name, [categories[p.category], subcategories[p.subcategory]].filter(Boolean).join(' · '),
    money(p.price), p.samplePrice && 'Отливант · ' + money(p.samplePrice),
    p.images?.length ? 'Фото добавлено' : 'Без фото', p.brand, p.sizes?.join(', '), p.colors?.join(', '),
    p.description, 'Остаток · ' + (p.stock ?? 'без ограничений'), p.preorder && 'Доступен по предзаказу'
  ) : '';
  return { text: lines('Новый товар  ·  ' + (wizardSteps(p).indexOf(step) + 1) + ' / ' + wizardSteps(p).length,
    error, fields[step], summary), rows };
}

function applyWizardInput(draft, input, action, image) {
  const { product: p, step } = draft;
  const steps = wizardSteps(p);
  const index = steps.indexOf(step);
  if (action === 'preorder' && step === 'confirm') {
    if (p.preorder) {
      p.preorder = false;
      p.stock = draft.previousStock ?? null;
    } else {
      draft.previousStock = p.stock ?? null;
      p.preorder = true;
      p.stock = 0;
    }
  } else if (action === 'back' && index > 0) {
    if (step === 'confirm') p.preorder = false;
    draft.step = steps[index - 1];
  } else if (['skip', 'finish'].includes(action) && optional.includes(step)) {
    if (step === 'photo') p.images = [];
    else delete p[step];
    draft.step = action === 'finish' ? 'confirm' : steps[index + 1];
  } else {
    switch (step) {
      case 'category':
      case 'subcategory': {
        if (!Object.hasOwn(step === 'category' ? categories : subcategories, action)) return 'Нажмите кнопку под сообщением.';
        if (step === 'category' && p.category !== action) {
          delete p.subcategory;
          delete p.samplePrice;
        }
        p[step] = action;
        break;
      }
      case 'price':
      case 'samplePrice': {
        const amount = input.replace(',', '.');
        if (!/^\d+([.]\d{1,2})?$/.test(amount) || +amount <= 0 || +amount > 1e6) return 'Проверьте цену, можно указать до двух знаков после запятой.';
        p[step] = +amount;
        break;
      }
      case 'stock':
        if (!/^\d{1,6}$/.test(input)) return 'Укажите целое число от 0 до 999 999.';
        p.stock = Number(input);
        break;
      case 'photo':
        if (!image) return 'Не удалось сохранить фото. Попробуйте ещё раз.';
        p.images = [image];
        break;
      case 'sizes':
      case 'colors': {
        const list = [...new Set(input.split(',').map(s => s.trim()).filter(Boolean))];
        if (!list.length || list.length > 40 || list.some(s => s.length > 60)) return 'Допустимо до 40 вариантов по 60 символов.';
        p[step] = list;
        break;
      }
      case 'confirm': return 'Нажмите «Опубликовать» или вернитесь к редактированию.';
      default: {
        const limit = { name: 120, brand: 80, description: 2500 }[step];
        if (!input || input.length > limit) return 'Введите текст до ' + limit + ' символов.';
        p[step] = input;
      }
    }
    draft.step = wizardSteps(p)[index + 1];
  }
  draft.key = nonce();
}

function splitText(value) {
  const parts = [];
  let text = String(value);
  while (text.length > 4000) {
    let end = text.lastIndexOf('\n', 4000);
    if (end < 1500) end = 4000;
    if (/[\uD800-\uDBFF]/.test(text[end - 1])) end--;
    parts.push(text.slice(0, end));
    text = text.slice(end).replace(/^\n/, '');
  }
  if (text) parts.push(text);
  return parts;
}

function faq(text) {
  const q = text.toLowerCase();
  if (/кита|юан|taobao|1688|pinduoduo|weidian/.test(q)) return chinaHelp;
  if (/достав|самовывоз|забра|почт|гомел|получить заказ/.test(q)) return 'Самовывоз в Гомеле или доставка Европочтой по Беларуси. Выберите способ в корзине. Время и точную стоимость доставки согласуем при подтверждении.';
  if (/оплат|плат[иьёе]|карто[йч]|ерип|крипт|наличн/.test(q)) return 'При оформлении выберите наличные, карту / ЕРИП или криптовалюту. Данные для перевода придут в сообщении о заказе. Дождитесь подтверждения суммы и не сообщайте никому CVV и коды из SMS.';
  if (/колес|промокод|скидк/.test(q)) return 'Колесо доступно раз в сутки. Выигранную скидку можно применить один раз до полуночи по Минску. В корзине можно использовать один промокод.';
  if (/где (мой )?заказ|статус|истори[яю] заказ|отслед/.test(q)) return 'Ваши заказы и их статус доступны в профиле. Нажмите /orders для просмотра в чате.';
  if (/предзаказ|наличи|нет в продаже/.test(q)) return 'Откройте карточку товара. Если он временно закончился и доступен к заказу, в ней можно оформить предзаказ. Срок уточним после заявки.';
  if (/как (заказ|оформ|куп)|куда нажать/.test(q)) return howTo;
  if (/^(привет|здравствуй(те)?|добрый (день|вечер)|доброе утро)[\s!,.]*$/i.test(q)) return 'Здравствуйте! Могу подсказать, как оформить заказ, оплатить его, выбрать доставку или заказать из Китая.';
  return '';
}

const howTo = 'Откройте каталог, выберите товар, размер и цвет. Добавьте в корзину, укажите промокод, способ получения и оплату. После оформления вы получите номер заказа.';
const chinaHelp = 'Заказать из Китая\n\nПришлите одно фото товара с ценой в юанях. В подпись вставьте только ссылку на товар, например https://item.taobao.com/item.htm?id=12345678.\n\nДля нескольких товаров откройте форму в магазине. Вес и доставка предварительные, точную сумму подтвердит менеджер.';

function createBot({ token, adminId, url, transact, savePhoto, upsertProduct, submitChina, registerUser, read, fetchImpl = globalThis.fetch }) {
  const owner = String(adminId);
  const base = url.replace(/\/+$/, '');
  const open = web('Открыть магазин  ↗', base);
  const adminApp = web('Управление магазином  ↗', base + '/?admin=1');
  const chinaApp = web('Заказать из Китая  ↗', base + '/?china=1');
  const home = cb('В меню', 'home');
  const support = cb('Поддержка', 'support');
  const escalate = cb('Не помогло · Вопрос менеджеру', 'escalate');
  const getState = async () => read ? await read() : {};
  const getDraft = async userId => read ? (await read()).drafts?.[userId] : transact(s => s.drafts?.[userId]);

  async function telegram(method, body) {
    try {
      const response = await fetchImpl('https://api.telegram.org/bot' + token + '/' + method, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body), signal: AbortSignal.timeout(8500)
      });
      const json = await response.json();
      if (!response.ok || !json.ok) throw new Error();
      return json.result;
    } catch {
      throw new Error('Telegram не подтвердил операцию ' + method);
    }
  }

  async function send(id, text, rows = []) {
    if (!validId(id)) throw new Error('Не указан личный чат');
    const parts = splitText(text);
    const sentIds = [];
    for (let i = 0; i < parts.length; i++) {
      const payload = {
        chat_id: id, text: parts[i], link_preview_options: { is_disabled: true },
        ...(rows.length && i === parts.length - 1 ? { reply_markup: { inline_keyboard: rows } } : {})
      };
      let result;
      try {
        result = await telegram('sendMessage', payload);
      } catch (error) {
        // Telegram can reject tg://user links when the buyer's privacy settings forbid them.
        if (!payload.reply_markup || !rows.flat().some(b => b.url?.startsWith('tg://user?'))) throw error;
        payload.reply_markup.inline_keyboard = rows.map(r => r.filter(b => !b.url?.startsWith('tg://user?'))).filter(r => r.length);
        result = await telegram('sendMessage', payload);
      }
      if (Number.isSafeInteger(result?.message_id)) sentIds.push(result.message_id);
    }
    return sentIds;
  }

  async function setup(secret) {
    await telegram('setWebhook', { url: base + '/webhook', secret_token: secret,
      max_connections: 1, allowed_updates: ['message', 'callback_query'] });
    const commands = [
      { command: 'start', description: 'Магазин и главное меню' },
      { command: 'orders', description: 'Мои заказы' },
      { command: 'china', description: 'Заказать из Китая' },
      { command: 'help', description: 'Как сделать заказ' },
      { command: 'support', description: 'Вопросы и поддержка' },
      { command: 'contacts', description: 'Связаться с магазином' }
    ];
    const jobs = [
      telegram('setMyCommands', { commands }),
      telegram('setChatMenuButton', { menu_button: { type: 'web_app', text: 'Магазин', web_app: { url: base } } })
    ];
    if (validId(owner)) jobs.push(telegram('setMyCommands', {
      scope: { type: 'chat', chat_id: owner },
      commands: [
        { command: 'admin', description: 'Управление магазином' },
        { command: 'add', description: 'Добавить товар' },
        { command: 'cancel', description: 'Закрыть диалог' },
        ...commands
      ]
    }));
    if (read && transact) jobs.push(installProfile());
    const result = await Promise.allSettled(jobs);
    if (result.some(r => r.status === 'rejected')) console.warn('Telegram: часть настроек профиля или меню не установлена');
    return true;
  }

  async function installProfile() {
    // Keep later edits made by the owner through BotFather.
    const state = await read();
    const tasks = [
      ['setMyShortDescription', 'short_description', 'Обувь, одежда, техника и парфюмерия. Заказы из Китая. Самовывоз в Гомеле и доставка по Беларуси.'],
      ['setMyDescription', 'description',
        'Выберите товар в каталоге или закажите из Китая по фото и ссылке.\n\n' +
        'В магазине можно сохранить понравившиеся вещи, получить скидку и оформить предзаказ. ' +
        'Здесь, в чате, вы сможете следить за заказами и задавать вопросы менеджеру.\n\n' +
        'Нажмите «Старт», чтобы открыть магазин.']
    ];
    for (const [method, key, text] of tasks) {
      if (state.botProfile?.[key]) continue;
      await telegram(method, { [key]: text });
      await transact(s => { (s.botProfile ??= {})[key] = true; });
    }
  }

  const nameOf = state => validName(state.contact) ? state.contact : 'bananchick666';
  const contactButton = state => button('Написать @' + nameOf(state), 'https://t.me/' + nameOf(state));
  const person = user => lines(validName(user.username) && '@' + user.username, 'Telegram ID · ' + (user.userId || user.id));
  const profile = user => validName(user.username)
    ? button('Профиль клиента', 'https://t.me/' + user.username)
    : button('Профиль клиента', 'tg://user?id=' + (user.userId || user.id));

  async function sendOwner(user, text, extraRows = []) {
    const userId = String(user.userId || user.id);
    if (!validId(userId)) throw new Error('Не указан клиент');
    const ids = await send(owner, text, [
      [profile(user), cb('Ответить от магазина', 'reply:' + userId)], [adminApp], ...extraRows
    ]);
    if (ids.length) {
      // Only a message ID received from Telegram may bind an administrator's Reply to a customer.
      await transact(s => {
        const links = s.drafts.replyLinks ??= {};
        for (const id of ids) links[id] = userId;
        const keys = Object.keys(links);
        for (const k of keys.slice(0, -500)) delete links[k];
      });
    }
  }

  async function both(toOwner, toCustomer) {
    const result = await Promise.allSettled([toOwner, toCustomer]);
    if (result.some(r => r.status === 'rejected')) throw new Error('Часть уведомлений Telegram не доставлена');
  }

  function orderText(o, state, admin, history = false) {
    const type = o.preorder ? 'Предзаказ' : 'Заказ';
    const details = o.items.map((v, i) => lines(
      (i + 1) + '. ' + v.name + (v.sample ? ' · отливант' : '') + (v.preorder ? ' · предзаказ' : ''),
      [v.size && 'Размер ' + v.size, v.color, v.qty + ' × ' + money(v.price)].filter(Boolean).join(' · ')
    ));
    const pay = o.payment || 'cash';
    const transfer = state.payments?.[pay];
    return lines(
      (admin ? '●  ' : '✓  ') + type + ' №' + o.id,
      history && 'Статус · ' + statuses[o.status],
      o.paid && 'Оплата получена',
      o.customerNo && 'Клиент №' + o.customerNo,
      admin && person(o),
      o.createdAt && new Date(o.createdAt).toLocaleString('ru-RU', { timeZone: 'Europe/Minsk' }),
      '\n' + details.join('\n\n'),
      o.discount && 'Скидка ' + o.discount + '% · ' + o.code,
      '\n' + (o.delivery === 'delivery' ? 'Доставка Европочтой' : 'Самовывоз · Гомель'),
      admin && [o.lastName, o.firstName, o.middleName].filter(Boolean).join(' '),
      admin && o.phone,
      admin && o.europostAddress,
      'Оплата · ' + methods[pay], 'Итого за товары · ' + money(o.total),
      !admin && ['new', 'confirmed'].includes(o.status) && pay !== 'cash' && (transfer ? '\nРеквизиты\n' + transfer : 'Реквизиты пришлёт менеджер после подтверждения.'),
      !admin && o.status === 'new' && '\nДождитесь подтверждения магазина. Если потребуется доставка, её стоимость согласуем отдельно.',
      !admin && 'Связь · @' + nameOf(state)
    );
  }

  async function notifyOrder(order) {
    const state = await getState();
    await both(
      sendOwner(order, orderText(order, state, true)),
      send(order.userId, orderText(order, state, false), [[open], [cb('Мои заказы', 'orders'), support]])
    );
  }

  async function notifyStatus(order) {
    await send(order.userId, 'Заказ №' + order.id + '\nСтатус · ' + statuses[order.status] + (order.paid ? '\nОплата получена' : '\nОплата не подтверждена'), [[cb('Мои заказы', 'orders'), support]]);
  }

  function quoteText(r, state, admin) {
    const approx = r.total != null && state.rates?.USD > 0 && state.rates.RUB > 0
      ? '≈ ' + (r.total / state.rates.USD).toFixed(2) + ' USD  ·  ' + (r.total * state.rates.RUB).toFixed(2) + ' RUB' : '';
    return lines(
      'Китай  ·  Заявка №' + r.id,
      r.customerNo && 'Клиент №' + r.customerNo, admin && person(r),
      r.status === 'confirmed' ? 'Расчёт обновлён менеджером' : 'Предварительный расчёт',
      ...r.items.map((item, i) => lines(
        '\n' + (i + 1) + '. ' + (item.cny == null ? 'Цена уточняется' : item.cny + ' CNY') + ' · ≈ ' + item.kg + ' кг',
        admin && item.url, admin && /^https:\/\//.test(item.photo) && 'Фото · ' + item.photo
      )),
      '\nКурс · 1 CNY = ' + r.rate + ' BYN',
      r.goods == null ? 'Цену товаров уточнит менеджер.' : 'Товары · ' + r.cny + ' CNY / ' + money(r.goods),
      'Вес ≈ ' + r.kg + ' кг', 'Доставка ≈ ' + money(r.shipping),
      r.total != null && 'Всего ≈ ' + money(r.total), approx,
      '\nВес и стоимость доставки ориентировочные. Итог зависит от фактического веса и условий выкупа.',
      !admin && 'Связь · @' + nameOf(state)
    );
  }

  async function notifyChina(request) {
    const state = await getState();
    await both(
      sendOwner(request, quoteText(request, state, true)),
      send(request.userId, quoteText(request, state, false), [[chinaApp], [support]])
    );
  }

  async function notifyQuote(request) {
    await send(request.userId, quoteText(request, await getState(), false), [[chinaApp], [support]]);
  }

  async function notifySupport(user, text) {
    const state = await getState();
    const no = user.no || state.clients?.find(c => c.id === String(user.id))?.no;
    await sendOwner(user, lines('Вопрос из магазина', no && 'Клиент №' + no, person(user), '\n' + text));
  }

  async function reply(userId, text) {
    if (!validId(userId) || !text?.trim()) throw new Error('Не указан текст ответа');
    await send(userId, 'Ответ магазина\n\n' + text.trim(), [[cb('Задать вопрос', 'support')], [open]]);
  }

  async function showOrders(id, isAdmin, page = 0) {
    const s = await getState();
    const owns = o => isAdmin || String(o.userId) === String(id);
    const all = [...(s.orders || []).filter(owns), ...(s.china || []).filter(owns).map(o => ({ ...o, china: true }))]
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    const pageSize = 5;
    const start = page * pageSize;
    const results = all.slice(start, start + pageSize);
    const list = results.map(o => lines(
      '\n' + (o.china ? 'Китай' : o.preorder ? 'Предзаказ' : 'Заказ') + ' №' + o.id,
      (statuses[o.status] || { pending: 'Уточняем цену', estimated: 'Рассчитан' }[o.status] || 'В обработке')
        + (o.total != null ? ' · ' + money(o.total) : ''),
      isAdmin && o.customerNo && 'Клиент №' + o.customerNo
    ));
    const pages = [];
    if (page) pages.push(cb('‹ Новее', 'orders:' + (page - 1)));
    if (all.length > start + pageSize) pages.push(cb('Дальше ›', 'orders:' + (page + 1)));
    await send(id, lines(isAdmin ? 'Все заказы' : 'Мои заказы', ...list, !list.length && 'Здесь появятся ваши заказы и заявки из Китая.'), [
      ...(pages.length ? [pages] : []),
      ...results.map(o => [cb((o.china ? 'Китай' : 'Заказ') + ' №' + o.id + '  ›', (o.china ? 'cn:' : 'ord:') + o.id + ':' + page)]),
      [isAdmin ? adminApp : web('Открыть профиль  ↗', base + '/?profile=1')], [home, support]
    ]);
  }

  async function showOrder(id, isAdmin, action) {
    const [kind, requestId, page] = action.split(':');
    const state = await getState();
    const list = kind === 'cn' ? state.china : state.orders;
    const o = list?.find(row => String(row.id) === requestId && (isAdmin || String(row.userId) === String(id)));
    if (!o) return send(id, 'Заказ не найден.', [[cb('К заказам', 'orders')]]);
    const text = kind === 'cn' ? quoteText(o, state, isAdmin) : orderText(o, state, isAdmin, true);
    const back = [[cb('‹ К заказам', 'orders:' + page), home]];
    if (isAdmin) return sendOwner(o, text, back);
    return send(id, text, [[contactButton(state)], ...back]);
  }

  async function startDraft(id, type, extra = {}) {
    return transact(s => {
      const draft = { type, key: nonce(), created: Date.now(), ...extra };
      s.drafts[id] = draft;
      return draft;
    });
  }

  async function clearDraft(id, key) {
    await transact(s => { if (!key || s.drafts[id]?.key === key) delete s.drafts[id]; });
  }

  async function wizard(id, update, userDraft) {
    const msg = update.message;
    const value = msg?.text?.trim() || '';
    const data = update.callback_query?.data;
    const [, key, action] = data?.split(':') || [];
    const file = bestPhoto(msg);
    let image;
    if (file && userDraft?.step === 'photo' && userDraft.lastUpdate !== update.update_id) {
      try { image = await savePhoto(file); } catch { /* Re-prompt without returning the Telegram file URL. */ }
    }
    const result = await transact(s => {
      const draft = s.drafts[id];
      if (!draft || draft.type !== 'product') return { text: 'Эта карточка закрыта. Начните заново с /add.' };
      if (data && draft.key !== key) return wizardView(draft, 'Эта кнопка устарела. Используйте кнопки ниже.');
      if (userDraft && userDraft.key !== draft.key) return wizardView(draft);
      if (update.update_id != null && draft.lastUpdate === update.update_id) return null;
      draft.lastUpdate = update.update_id;
      if (action === 'cancel') {
        delete s.drafts[id];
        return { text: 'Черновик закрыт.', rows: [[adminApp]] };
      }
      if (action === 'publish' && draft.step === 'confirm') {
        let p;
        try { p = upsertProduct(s, draft.product); } catch (e) {
          if (e.status === 400) return wizardView(draft, 'Проверьте поля и вернитесь к редактированию.');
          throw e;
        }
        delete s.drafts[id];
        return { text: '✓  Товар опубликован\n' + p.name + ' · ' + money(p.price), rows: [[adminApp], [open]] };
      }
      const error = applyWizardInput(draft, value, action, image);
      return wizardView(draft, error);
    });
    if (result) await send(id, result.text, result.rows);
  }

  const limits = new Map();
  const helpTimes = [];
  function allow(id, kind, seconds) {
    const now = Date.now();
    const key = id + ':' + kind;
    if (limits.get(key) > now) return false;
    if (limits.size > 2000) for (const [k, until] of limits) if (until <= now) limits.delete(k);
    limits.set(key, now + seconds * 1000);
    return true;
  }

  async function acceptChina(msg) {
    const photoId = bestPhoto(msg);
    const link = msg.caption?.trim() || '';
    const id = msg.from.id;
    if (!photoId || !/^https:\/\/[^\s\\]+$/i.test(link) || !URL.canParse(link) ||
        link.length > 2048 || new URL(link).username || new URL(link).password || /https?:\/\//i.test(link.slice(8))) {
      return send(id, chinaHelp, [[chinaApp], [home]]);
    }
    if (!allow(id, 'china', 15)) return send(id, 'Подождите 15 секунд перед новой заявкой.', [[chinaApp]]);
    try {
      const photo = await savePhoto(photoId, id);
      await submitChina(msg.from, [{ url: link, photo }]);
      // submitChina handles both receipts. Do not send duplicate confirmations.
    } catch (e) {
      await send(id, e.status === 400 ? 'Проверьте ссылку и фото товара с ценой.' :
        'Не удалось получить подтверждение. Проверьте /orders перед повторной отправкой.', [[chinaApp], [support]]);
    }
  }

  async function handle(update) {
    const msg = update?.message;
    const query = update?.callback_query;
    const from = query?.from || msg?.from;
    const chat = query?.message?.chat || msg?.chat;
    if (!validId(from?.id) || from.is_bot || chat?.type !== 'private' || chat.id !== from.id ||
        msg?.web_app_data || (query && msg)) return;
    const id = from.id;
    const isAdmin = String(id) === owner;
    const text = msg?.text?.trim() || '';
    const action = query?.data || '';
    const command = text.match(/^\/([a-zA-Z]+)(?:@[\w]+)?(?:\s|$)/)?.[1]?.toLowerCase();
    if (query) await telegram('answerCallbackQuery', { callback_query_id: query.id }).catch(() => {});
    if (!isAdmin && (['admin', 'add', 'cancel'].includes(command) || /^(w:|reply:|add$|admin$)/.test(action))) {
      return send(id, 'Эта команда доступна владельцу магазина.', [[open]]);
    }
    const client = registerUser ? await registerUser(from) : undefined;
    if (isAdmin) {
      if (command === 'cancel') {
        await clearDraft(id);
        return send(id, 'Диалог закрыт.', [[adminApp], [home]]);
      }
      if (command === 'admin' || action === 'admin') {
        return send(id, 'Управление магазином\n\nТовары, заказы, заявки, клиенты и скидки доступны в панели. Чтобы добавить товар прямо здесь, нажмите /add. Закрыть текущий диалог можно командой /cancel.',
          [[adminApp], [cb('＋ Добавить товар', 'add'), cb('Все заказы', 'orders')], [home]]);
      }
      if (command === 'add' || action === 'add') {
        const d = await startDraft(id, 'product', { product: { images: [] }, step: 'name', lastUpdate: update.update_id });
        const view = wizardView(d);
        return send(id, view.text, view.rows);
      }
      if (action.startsWith('w:')) return wizard(id, update);
      if (action.startsWith('reply:')) {
        const recipient = action.slice(6);
        if (!validId(recipient) || recipient === owner) return;
        await startDraft(id, 'reply', { recipient });
        return send(id, 'Ответ клиенту ' + recipient + '\n\nПришлите одно текстовое сообщение. Его доставит бот от имени магазина. Для отмены нажмите /cancel.');
      }
      if (!query && !command) {
        const d = await getDraft(id);
        if (msg.reply_to_message?.message_id && text) {
          const links = await getDraft('replyLinks');
          const recipient = links?.[msg.reply_to_message.message_id];
          if (validId(recipient)) {
            await reply(recipient, text);
            if (d?.type === 'reply') await clearDraft(id, d.key);
            return send(id, '✓  Ответ отправлен клиенту ' + recipient + '.');
          }
          if (d?.type !== 'product') return send(id, 'Не удалось определить клиента. Нажмите «Ответить от магазина» под его сообщением.');
        }
        if (d?.type === 'product') return wizard(id, update, d);
        if (d?.type === 'reply') {
          if (Date.now() - d.created > 10 * 60000) {
            await clearDraft(id, d.key);
            return send(id, 'Время для ответа истекло. Выберите получателя заново.');
          }
          if (!text) return send(id, 'Пришлите текстовый ответ или нажмите /cancel.');
          await reply(d.recipient, text);
          await clearDraft(id, d.key);
          return send(id, '✓  Ответ отправлен клиенту ' + d.recipient + '.');
        }
      }
    }
    if (/^orders(?::\d+)?$/.test(action) || command === 'orders') {
      return showOrders(id, isAdmin, Number(action.split(':')[1]) || 0);
    }
    if (/^(cn|ord):[\w-]{1,48}:\d{1,8}$/.test(action)) return showOrder(id, isAdmin, action);
    const state = await getState();
    const contact = contactButton(state);
    const human = id + ':human';
    if (command || action === 'home') limits.delete(human);
    const mainMenu = [[open], [chinaApp], [cb('Мои заказы', 'orders'), support], [contact]];
    if (isAdmin) mainMenu.push([cb('Управление магазином', 'admin')]);
    switch (command || action) {
      case 'start':
      case 'home':
        if (isAdmin && !query) await clearDraft(id);
        if (command === 'start') {
          const productId = text.match(/^\/start p_([a-f0-9-]{36})$/)?.[1];
          const target = productId && state.products?.find(p => p.id === productId && p.active);
          if (target) return send(id, target.name + ' · ' + money(target.price), [[web('Посмотреть товар', base + '/?product=' + target.id)], [home]]);
        }
        return send(id, lines(
          '✳  ' + (state.brand || 'Shop'),
          '\n' + (from.first_name ? from.first_name + ', добро пожаловать!' : 'Добро пожаловать!'),
          client?.no && 'Ваш номер · ' + client.no,
          '\nОбувь, одежда, техника и парфюмерия. Можно заказать товар из Китая по ссылке и фото.',
          '\nСамовывоз в Гомеле · Доставка по Беларуси'
        ), mainMenu);
      case 'contacts':
        return send(id, 'Связь с магазином\n\n@' + nameOf(state) + '\nМожно также написать вопрос здесь, в чате с ботом.', [[contact], [home, support]]);
      case 'howto':
      case 'help':
        return send(id, howTo + '\n\nСамовывоз в Гомеле или доставка Европочтой по Беларуси.',
          [[open], [cb('Способы оплаты', 'payment'), cb('Доставка', 'shipping')], [support, home]]);
      case 'support':
        return send(id, 'Чем помочь?\n\nВыберите тему или напишите вопрос. Если я не смогу ответить, передам его менеджеру вместе с вашим профилем Telegram.', [
          [cb('Как заказать', 'howto'), cb('Оплата', 'payment')], [cb('Доставка', 'shipping'), cb('Скидки', 'discount')],
          [cb('Заказ из Китая', 'china')], [escalate], [contact], [home]
        ]);
      case 'escalate':
        limits.set(human, Date.now() + 300000);
        return send(id, 'Опишите вопрос одним сообщением. Передам его менеджеру вместе с вашим профилем Telegram. Для отмены вернитесь в меню.', [[home], [contact]]);
      case 'payment':
      case 'shipping':
      case 'discount':
        return send(id, faq({ payment: 'оплата', shipping: 'доставка', discount: 'скидка' }[action || command]), [[open], [escalate], [support, home]]);
      case 'china':
        return send(id, chinaHelp, [[chinaApp], [home, support]]);
    }
    if (query || command) return send(id, 'Выберите действие в меню.', mainMenu);
    if (msg.photo || /^https?:\/\//i.test(text)) return acceptChina(msg);
    if (!text) return send(id, 'Напишите вопрос текстом. Для заказа из Китая используйте /china.', [[support, home]]);
    const answer = limits.get(human) > Date.now() ? '' : faq(text);
    if (answer) return send(id, answer, [[open], [escalate], [support], [contact]]);
    if (isAdmin) return send(id, 'Нажмите /admin для управления или ответьте на сообщение клиента.', [[adminApp], [home]]);
    const now = Date.now();
    while (helpTimes.length && helpTimes[0] <= now - 60000) helpTimes.shift();
    if (helpTimes.length >= 20) return send(id, 'Сейчас поступает много вопросов. Можно связаться с менеджером напрямую.', [[contact]]);
    if (!allow(id, 'help', 20)) return send(id, 'Подождите 20 секунд перед следующим вопросом или напишите напрямую.', [[contact]]);
    helpTimes.push(now);
    limits.delete(human);
    try {
      await notifySupport(from, text);
    } catch {
      return send(id, 'Не удалось передать вопрос. Напишите менеджеру напрямую.', [[contact]]);
    }
    await send(id, 'Передал ваш вопрос менеджеру. Ответ придёт в этот чат или вам напишут лично.', [[contact], [home]]);
  }
  return { setup, handle, notifyOrder, notifyStatus, notifyChina, notifyQuote, notifySupport, reply };
}

module.exports = { createBot };

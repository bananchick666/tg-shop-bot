'use strict';

const { randomBytes, randomUUID } = require('node:crypto');
const { summary: rewardSummary } = require('./rewards');
const {isExpired}=require('./china');
const legacyChina=r=>r.priceOnly!==true&&r.pricingMode!=='price-only'&&(r.shipping!=null||r.commission!=null||r.kg!=null);

const categories = { shoes: 'Обувь', clothes: 'Одежда', tech: 'Техника и аксессуары', perfume: 'Духи' };
const subcategories = {
  't-shirts': 'Футболки и майки', longsleeves: 'Лонгсливы', hoodies: 'Кофты и свитшоты', sweaters: 'Свитера',
  jackets: 'Куртки и пуховики', vests: 'Жилетки', pants: 'Штаны и джинсы', shorts: 'Шорты',
  shirts: 'Рубашки', socks: 'Носки', accessories: 'Аксессуары'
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
  photo: 'Пришлите фотографии по одной или альбомом. Можно отправить изображение как файл до 20 МБ. Первое фото будет обложкой.',
  brand: 'Пришлите название бренда.',
  sizes: 'Укажите доступные размеры через запятую.',
  variants: 'Варианты аромата через запятую, если они есть. Для одного аромата нажмите «Пропустить».',
  colors: 'Укажите цвета через запятую.',
  description: 'Пришлите описание товара до 2 500 символов.',
  stock: 'Сколько штук в наличии? Введите 0, если товар закончился. Пропустите, чтобы не ограничивать количество.',
  confirm: 'Проверьте карточку перед публикацией.'
};
const optional = ['samplePrice', 'photo', 'brand', 'sizes', 'colors', 'variants', 'description', 'stock'];
const cb = (text, callback_data) => ({ text, callback_data });
const button = (text, url) => ({ text, url });
const web = (text, url) => ({ text, web_app: { url } });
const lines = (...v) => v.filter(Boolean).join('\n');
const money = value => Number(value).toFixed(2).replace('.', ',') + ' BYN';
const validId = id => /^[1-9]\d{0,15}$/.test(String(id)) && Number.isSafeInteger(Number(id));
const validName = name => /^[a-zA-Z0-9_]{5,32}$/.test(name || '');
function bestPhoto(msg) {
  const image = (msg?.photo || []).reduce((a, b) => !a || b.width * b.height > a.width * a.height ? b : a, null);
  if (image) return image.file_id;
  const doc = msg?.document;
  if (doc && /^image\//i.test(doc.mime_type || '') && !(doc.file_size > 20 * 1024 * 1024)) return doc.file_id;
}
const nonce = () => randomBytes(6).toString('hex');
const primary = btn => ({ ...btn, style: 'primary' });
const success = btn => ({ ...btn, style: 'success' });

function wizardSteps(p) {
  const options = p.category === 'perfume' ? ['variants'] :
    p.category === 'tech' || p.subcategory === 'accessories' ? ['colors'] : ['sizes', 'colors'];
  return ['name', 'category', ...(p.category === 'clothes' ? ['subcategory'] : []), 'price',
    ...(p.category === 'perfume' ? ['samplePrice'] : []), 'photo', 'brand', ...options, 'description', 'stock', 'confirm'];
}

// Ask only for options that a buyer will be able to select on this card.
const clothingPrompts = {
  't-shirts': ['футболки или майки', 'крой, материал и длину по спинке'],
  longsleeves: ['лонгслива', 'посадку, состав ткани и длину рукава'],
  hoodies: ['кофты или свитшота', 'плотность, наличие капюшона и начёса'],
  sweaters: ['свитера', 'состав пряжи, вязку и посадку'],
  jackets: ['куртки или пуховика', 'сезон, утеплитель и длину изделия'],
  vests: ['жилетки', 'вид утеплителя, длину и обхват груди'],
  pants: ['брюк или джинсов', 'обхват талии, посадку и длину по внутреннему шву'],
  shorts: ['шорт', 'обхват талии, длину и материал'],
  shirts: ['рубашки', 'тип воротника, длину рукава и состав'],
  socks: ['носков', 'состав, высоту и размер стопы'],
  accessories: ['аксессуара', 'назначение, материал и габариты']
};
function prompt(step, p) {
  const garment = clothingPrompts[p.subcategory];
  if (step === 'photo' && p.images?.length) {
    return 'Добавлено фото · ' + p.images.length + '\nМожно прислать ещё или нажать «Дальше» для заполнения бренда.';
  }
  if (step === 'sizes') {
    if (p.category === 'shoes') return 'Размеры обуви через запятую, например 39, 40, 40.5, 41.';
    if (p.subcategory === 'socks') return 'Размеры носков через запятую, например 36–40, 42–46.';
    if (garment) return 'Размеры ' + garment[0] + ' через запятую, например ' +
      (p.subcategory === 'pants' ? 'W30 L32, W32 L32.' : 'S, M, L.');
  }
  if (step === 'colors' && p.category === 'tech') return 'Какие цвета устройства доступны? Укажите через запятую или пропустите.';
  if (step === 'price' && p.category === 'perfume') return 'Цена полного флакона в BYN, например 125.';
  if (step === 'description') {
    if (garment) return 'В описании укажите ' + garment[1] + '.';
    if (p.category === 'tech') return 'Укажите модель, совместимость, комплектацию и состояние устройства.';
    if (p.category === 'perfume') return 'Опишите аромат, концентрацию и объём флакона в мл. Если есть отливант, укажите и его объём.';
    if (p.category === 'shoes') return 'Опишите материал, состояние и посадку обуви. По желанию добавьте длину стельки.';
  }
  return fields[step];
}

function wizardView(draft, error = '') {
  const { step, product: p } = draft;
  const action = (text, name) => cb(text, 'w:' + draft.key + ':' + name);
  const rows = [];
  if (step === 'category' || step === 'subcategory') {
    const choices = Object.entries(step === 'category' ? categories : subcategories);
    for (let i = 0; i < choices.length;) {
      const count = choices[i][1].length <= 12 && choices[i + 1]?.[1].length <= 12 ? 2 : 1;
      rows.push(choices.slice(i, i + count).map(([v, name]) => action(name, v)));
      i += count;
    }
  }
  if (step === 'confirm') {
    rows.push([success(action(p.stock === 0 && !p.preorder ? 'Сохранить в архиве' : 'Опубликовать', 'publish'))]);
    rows.push([action(p.preorder ? 'Отключить предзаказ' : 'Включить предзаказ · остаток 0', 'preorder')]);
  }
  if (step === 'photo' && p.images?.length) {
    rows.push([primary(action('Дальше', 'next')), action('К проверке', 'finish')], [action('Убрать последнее фото', 'remove')]);
  } else if (optional.includes(step)) rows.push([action('Пропустить', 'skip'), action('К проверке', 'finish')]);
  rows.push([...(step === 'name' ? [] : [action('‹ Назад', 'back')]), action('Отмена', 'cancel')]);
  const summary = step === 'confirm' ? lines(
    p.name, [categories[p.category], subcategories[p.subcategory]].filter(Boolean).join(' · '),
    money(p.price), p.samplePrice && 'Отливант · ' + money(p.samplePrice),
    p.images?.length ? 'Фотографий · ' + p.images.length : 'Без фото', p.brand, p.sizes?.join(', '), p.colors?.join(', '),
    p.description, 'Остаток · ' + (p.stock ?? 'без ограничений'), p.preorder && 'Доступен по предзаказу',
    p.stock === 0 && !p.preorder && 'Остаток равен нулю. Карточка останется в архиве, пока вы не пополните запас или не включите предзаказ.'
  ) : '';
  return { text: lines('Новый товар  ·  ' + (wizardSteps(p).indexOf(step) + 1) + ' / ' + wizardSteps(p).length,
    error, prompt(step, p), summary), rows };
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
  } else if (step === 'photo' && p.images.length && action === 'remove') {
    p.images.pop();
  } else if (step === 'photo' && p.images.length && action === 'next') {
    draft.step = 'brand';
  } else if (step === 'photo' && p.images.length && input && !image && !action) {
    if (input.length > 80) return 'Название бренда должно быть до 80 символов.';
    p.brand = input;
    draft.step = steps[steps.indexOf('brand') + 1];
  } else if (action === 'back' && index > 0) {
    if (step === 'confirm') p.preorder = false;
    draft.step = steps[index - 1];
  } else if (['skip', 'finish'].includes(action) && optional.includes(step)) {
    if (step === 'photo') { if (action === 'skip') p.images = []; }
    else delete p[step === 'variants' ? 'colors' : step];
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
        if (p[step] !== action) {
          delete p.sizes;
          delete p.colors;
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
        if (!image) return 'Не удалось сохранить фото. Пришлите изображение до 20 МБ или используйте мини-приложение.';
        p.images.push(image);
        draft.key = nonce();
        return;
      case 'sizes':
      case 'variants':
      case 'colors': {
        const list = [...new Set(input.split(',').map(s => s.trim()).filter(Boolean))];
        if (!list.length || list.length > 40 || list.some(s => s.length > 60)) return 'Допустимо до 40 вариантов по 60 символов.';
        p[step === 'variants' ? 'colors' : step] = list;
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
  if (/оплат|плат[иьёе]|карто[йч]|ерип|крипт|наличн/.test(q)) return 'При оформлении выберите наличные, карту или ЕРИП, либо криптовалюту. Затем выберите банк или сеть из доступных. Для Китая нажмите «Открыть расчёт» в сообщении о заявке. Перед переводом дождитесь подтверждения суммы и проверьте реквизиты.';
  if (/кол[её]с|промокод|скидк/.test(q)) return 'Еженедельное колесо даёт шанс получить персональный промокод. Суперколесо открывается за покупки. Чтобы увидеть свои попытки и призы, нажмите /wheel. В корзине можно использовать один промокод. Скидки и бонусы действуют в пределах общей суммы корзины; актуальный лимит указан в магазине.';
  if (/розыгрыш|конкурс|победител/.test(q)) return 'Откройте /giveaways, выберите приз и посмотрите условия. Нажмите кнопку участия в самом магазине. После завершения бот сообщит результат победителю.';
  if (/бонус|реферал|пригласить друга/.test(q)) return 'Нажмите /bonus, чтобы найти персональную ссылку и баланс. Делитесь ссылкой с новыми покупателями. Начисления зависят от оплаченных и завершённых заказов друзей. Списать бонусы можно в корзине, если общая стоимость товаров не выше указанного там лимита.';
  if (/отмен|передумал|удалить заказ/.test(q)) return 'Откройте /orders и перейдите к заказам в магазине. Выберите нужный номер и подтвердите отмену. Если кнопки отмены нет, свяжитесь с менеджером.';
  if (/где (мой )?заказ|статус|истори[яю] заказ|отслед/.test(q)) return 'Ваши заказы и их статус доступны в профиле. Нажмите /orders для просмотра в чате.';
  if (/предзаказ|наличи|нет в продаже/.test(q)) return 'Откройте карточку товара. Если он временно закончился и доступен к заказу, в ней можно оформить предзаказ. Срок уточним после заявки.';
  if (/как (заказ|оформ|куп)|куда нажать/.test(q)) return howTo;
  if (/^(привет|здравствуй(те)?|добрый (день|вечер)|доброе утро)[\s!,.]*$/i.test(q)) return 'Здравствуйте! Могу подсказать, как оформить заказ, оплатить его, выбрать доставку или заказать из Китая.';
  return '';
}

const howTo = 'Как заказать\n\n1. Откройте товар и выберите нужный вариант.\n2. Добавьте в корзину, примените промокод или бонусы.\n3. Выберите способ получения и оплаты, затем отправьте заказ.\n\nНомер заказа и статус появятся в /orders.';
const chinaHelp = 'Заказать из Китая\n\nПришлите ссылку HTTPS (например https://item.taobao.com/item.htm?id=12345678) или фото товара с ценой в юанях. Можно отправить фото со ссылкой в подписи. Определим цену по фото или ссылке и пересчитаем в BYN. Если цена не читается, попросим ввести точную цифру.\n\nЧтобы объединить несколько товаров в одну заявку, сначала нажмите «Собрать общий список». Для одного товара сразу отправьте ссылку или фото.';

function chinaCaption(caption){
  const url=String(caption||'').trim();
  if(!url||!/^https:\/\/[^\s\\]+$/i.test(url)||!URL.canParse(url)||url.length>2048||
      new URL(url).username||new URL(url).password||/https?:\/\//i.test(url.slice(8)))return null;
  return {url};
}

function createBot({ token, adminId, additionalAdminIds=[], privateAdminIds=[], additionalContacts=[], url, transact, savePhoto, upsertProduct, submitChina,
  appendChina, finishChina, cancelChina, registerUser, read, getBotName, fetchImpl = globalThis.fetch }) {
  const owner = String(adminId);
  const {adminIds,notificationAdminIds,contacts}=require('./admin-access');
  const notificationRecipients=notificationAdminIds(adminId,additionalAdminIds,privateAdminIds);
  const administrators=adminIds(adminId,additionalAdminIds,privateAdminIds);
  const isAdministrator=id=>administrators.includes(String(id));
  const base = url.replace(/\/+$/, '');
  const open = primary(web('Открыть магазин  ↗', base));
  const adminApp = web('Управление магазином  ↗', base + '/?admin=1');
  const adminRewards = web('Розыгрыши и награды  ↗', base + '/?rewardsAdmin=1');
  const ordersApp = web('Заказы в магазине  ↗', base + '/?orders=1');
  const wheelApp = web('Два колеса', base + '/?wheel=1');
  const bonusApp = web('Мои бонусы', base + '/?bonus=1');
  const drawsApp = web('Розыгрыши', base + '/?giveaways=1');
  const chinaOrder = r => primary(web(!r.orderId&&!r.paid&&r.status!=='cancelled'&&r.items?.some(i=>i.cny==null)?'Ввести точную цену  ↗':'Открыть расчёт  ↗', base + '/?orders=1&chinaId=' + encodeURIComponent(r.id)));
  const chinaApp = web('Заказать из Китая  ↗', base + '/?china=1');
  const chinaStart = cb('Собрать общий список', 'cnlist:new');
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

  async function send(id, text, rows = [], editId) {
    if (!validId(id)) throw new Error('Не указан личный чат');
    const parts = splitText(text);
    const sentIds = [];
    for (let i = 0; i < parts.length; i++) {
      const title = parts[i].split('\n', 1)[0].trimEnd();
      const payload = {
        chat_id: id, text: parts[i], link_preview_options: { is_disabled: true },
        ...(i === 0 && title && title.length < 82 && parts[i].includes('\n')
          ? { entities: [{ type: 'bold', offset: 0, length: title.length }] } : {}),
        ...(rows.length && i === parts.length - 1 ? { reply_markup: { inline_keyboard: rows } } : {})
      };
      let result;
      if (editId && parts.length === 1) {
        try {
          await telegram('editMessageText', { ...payload, message_id: editId });
          return [editId];
        } catch { /* The counter may have been deleted. Send a fresh prompt instead. */ }
      }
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
      { command: 'bonus', description: 'Бонусы и приглашение друга' },
      { command: 'wheel', description: 'Еженедельное колесо и суперколесо' },
      { command: 'giveaways', description: 'Розыгрыши и призы' },
      { command: 'help', description: 'Как сделать заказ' },
      { command: 'support', description: 'Вопросы и поддержка' },
      { command: 'contacts', description: 'Связаться с магазином' }
    ];
    const jobs = [
      telegram('setMyCommands', { commands }),
      telegram('setChatMenuButton', { menu_button: { type: 'web_app', text: 'Магазин', web_app: { url: base } } })
    ];
    for (const administrator of administrators) jobs.push(telegram('setMyCommands', {
      scope: { type: 'chat', chat_id: administrator },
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
    const revision = 4;
    const tasks = [
      ['setMyShortDescription', 'short_description', '🛍 Одежда, обувь, техника и ароматы | 🇨🇳 Заказы из Китая | 🎁 Бонусы | Гомель и вся Беларусь'],
      ['setMyDescription', 'description',
        '🛍 Твой магазин прямо в Telegram!\n\n' +
        '👕 Одежда, обувь, техника, ароматы — выбирай в каталоге и оформляй заказ.\n' +
        '🇨🇳 Нашёл товар из Китая? Пришли ссылку или фото, чтобы узнать стоимость товара в BYN.\n' +
        '🎁 Крути колёса, участвуй в розыгрышах, получай бонусы за приглашения друзей.\n' +
        '📦 Самовывоз в Гомеле и доставка по Беларуси.\n' +
        '💬 Следи за заказами и связывайся с менеджером прямо здесь.\n\n' +
        '👇 Нажми «Старт», чтобы открыть магазин.']
    ];
    let updated = false;
    for (const [method, key, text] of tasks) {
      if (state.botProfile?.[key] === revision) continue;
      await telegram(method, { [key]: text });
      await transact(s => { (s.botProfile ??= {})[key] = revision; });
      updated = true;
    }
    if (updated) console.log('Telegram profile descriptions updated (revision ' + revision + ')');
  }

  const namesOf = state => contacts(state,additionalContacts);
  const contactText = state => namesOf(state).map(name=>'@'+name).join(' · ');
  const contactRows = state => namesOf(state).map(name=>[button('Написать @'+name,'https://t.me/'+name)]);
  const person = user => lines(validName(user.username) && '@' + user.username, 'Telegram ID · ' + (user.userId || user.id));
  const profile = user => validName(user.username)
    ? button('Профиль клиента', 'https://t.me/' + user.username)
    : button('Профиль клиента', 'tg://user?id=' + (user.userId || user.id));

  async function sendOwner(user, text, extraRows = [], recipient) {
    const userId = String(user.userId || user.id);
    if (!validId(userId)) throw new Error('Не указан клиент');
    const deliver=async admin=>{
    const ids = await send(admin, text, [
      [profile(user), cb('Ответить от магазина', 'reply:' + userId)], [adminApp], ...extraRows
    ]);
    if (ids.length) {
      // Only a message ID received from Telegram may bind an administrator's Reply to a customer.
      await transact(s => {
        const links = s.drafts.replyLinks ??= {};
        for (const id of ids) links[String(admin)+':'+id] = userId;
        const keys = Object.keys(links);
        for (const k of keys.slice(0, -500)) delete links[k];
      });
    }
    };
    if(recipient)return deliver(recipient);
    const results=await Promise.allSettled(notificationRecipients.map(deliver));
    if(results.some((r,i)=>i>0&&r.status==='rejected'))console.warn('Additional administrator notification not delivered');
    if(results[0]?.status==='rejected')throw results[0].reason;
  }

  async function both(toOwner, toCustomer) {
    const result = await Promise.allSettled([toOwner, toCustomer]);
    if (result.some(r => r.status === 'rejected')) throw new Error('Часть уведомлений Telegram не доставлена');
  }

  function paymentText(record, state, admin) {
    const type = record.payment || 'cash';
    const method = [methods[type], record.paymentLabel].filter(Boolean).join(' · ');
    const legacy = state.payments?.[type];
    // New orders snapshot a single destination. Do not mix in other accounts on later edits.
    const details = record.paymentDetails || (!record.paymentLabel && typeof legacy === 'string' ? legacy : '');
    const mayPay = !admin && !record.paid && !record.paymentClaimAt && !record.cancelRequested && record.total > 0 &&
      ['new', 'confirmed', 'estimated'].includes(record.status) && type !== 'cash';
    return lines('Оплата · ' + method, record.paid && 'Оплата получена',
      !record.paid && record.paymentClaimAt && 'Оплата заявлена, ожидает проверки',
      !record.paid && record.total === 0 && 'Доплата не требуется',
      mayPay && (details ? 'Реквизиты\n' + details : 'Реквизиты пришлёт менеджер после подтверждения.'));
  }

  function orderText(o, state, admin, history = false) {
    const type = o.source==='china' ? 'Заказ из Китая' : o.preorder ? 'Предзаказ' : 'Заказ';
    const details = o.items.map((v, i) => lines(
      (i + 1) + '. ' + v.name + (v.sample ? ' · отливант' : '') + (v.preorder ? ' · предзаказ' : ''),
      [v.size && 'Размер ' + v.size, v.color, v.lineTotal!=null?v.qty+' шт. · '+money(v.lineTotal):v.qty+' × '+money(v.price),v.comment&&'Комментарий: '+v.comment].filter(Boolean).join(' · ')
    ));
    return lines(
      (admin ? '●  ' : '✓  ') + type + ' №' + o.id,
      history && 'Статус · ' + statuses[o.status],
      o.tracking && 'Трек Европочты · '+o.tracking,
      o.source==='china' && 'Китай · '+chinaStage(o),
      !o.paid&&!o.paymentClaimAt&&o.status!=='cancelled'&&(o.reserveUntil||o.status==='new'&&o.cashHoldUntil)&&'Резерв до '+new Date(o.reserveUntil||o.cashHoldUntil).toLocaleString('ru-RU',{timeZone:'Europe/Minsk'}),
      o.cancelRequested && 'Ожидает решения по запросу на отмену',
      (o.status === 'cancelled' || o.cancelRequested) && o.cancelReason && 'Причина отмены · ' + o.cancelReason,
      o.customerNo && 'Клиент №' + o.customerNo,
      admin && person(o),
      o.createdAt && new Date(o.createdAt).toLocaleString('ru-RU', { timeZone: 'Europe/Minsk' }),
      '\n' + details.join('\n\n'),
      o.discount && 'Скидка ' + (Number.isFinite(o.discountAmount)?money(o.discountAmount)+' (до '+o.discount+'%)':o.discount+'%') + ' · ' + o.code,
      o.bonusSpent > 0 && 'Списано бонусами · ' + money(o.bonusSpent),
      o.giftDiscount > 0 && 'Подарок · ' + money(o.giftDiscount),
      '\n' + (o.delivery === 'delivery' ? 'Доставка Европочтой' : 'Самовывоз · Гомель'),
      admin && [o.lastName, o.firstName, o.middleName].filter(Boolean).join(' '),
      admin && o.phone,
      admin && o.europostAddress,
      o.source==='china' && 'Заявка №'+o.chinaId,
      o.source==='china' && 'Товары · '+money(o.goods),
      o.source==='china' && legacyChina(o) && o.shipping>0 && 'Доставка по прежнему расчёту · '+money(o.shipping),
      o.source==='china' && legacyChina(o) && o.commission>0 && 'Комиссия по прежнему расчёту · '+money(o.commission),
      (o.source==='china'?'Стоимость заказа · ':'Итого за товары · ') + money(o.total), paymentText(o, state, admin),
      !admin && o.status === 'new' && '\nДождитесь подтверждения магазина. Если потребуется доставка, её стоимость согласуем отдельно.',
      !admin && 'Связь · ' + contactText(state)
    );
  }

  async function notifyOrder(order) {
    const state = await getState();
    await both(
      sendOwner(order, orderText(order, state, true)),
      send(order.userId, orderText(order, state, false), [[primary(ordersApp)], [cb('Мои заказы', 'orders'), support]])
    );
  }

  const chinaStage=o=>({pending:'Ожидает выкупа',purchased:'Выкуплен',warehouse:'На складе',transit:'В пути',arrived:'Прибыл'})[o.chinaStage||'pending'];
  async function notifyPaymentClaim(order){
    await sendOwner(order,lines('Покупатель заявил оплату · №'+order.id,person(order),money(order.total),order.receiptId?'Чек прикреплён. Откройте заказ в панели.':'Проверьте поступление средств в панели.'));
  }
  async function notifyStatus(order) {
    const completed = order.status === 'completed';
    await send(order.userId, lines('Заказ №' + order.id, 'Статус · ' + statuses[order.status],
      order.paid ? 'Оплата получена' : order.total === 0 ? 'Доплата не требуется' : order.paymentClaimAt?'Оплата заявлена, ожидает проверки':'Оплата не подтверждена',
      order.tracking&&'Трек Европочты · '+order.tracking,
      order.source==='china'&&'Китай · '+chinaStage(order),
      order.status === 'cancelled' && order.cancelReason && 'Причина · ' + order.cancelReason,
      completed && order.rewardSettlement?.credits > 0 && 'Начислено попыток суперколеса · ' + order.rewardSettlement.credits,
      completed && '\nКак вам покупка? В разделе «Мои заказы» можно поделиться впечатлениями.'),
      [[primary(ordersApp)], ...(completed ? [[bonusApp, wheelApp]] : []), [cb('Мои заказы', 'orders'), support]]);
  }

  async function notifyCancellation(order) {
    const pending = order.cancelRequested;
    const text = lines((pending ? 'Запрос на отмену' : 'Заказ отменён') + ' · №' + order.id,
      order.cancelReason && 'Причина · ' + order.cancelReason);
    await both(
      sendOwner(order, lines(text, order.customerNo && 'Клиент №' + order.customerNo, person(order),
        pending && 'Проверьте оплату и отправку, затем примите решение в панели магазина.')),
      send(order.userId, lines(text, pending && 'Мы получили запрос. Дождитесь ответа магазина.',
        !pending && order.bonusSpent > 0 && 'Возвращено бонусами · ' + money(order.bonusSpent)),
      [[primary(ordersApp)], [support]])
    );
  }

  function quoteText(r, state, admin) {
    const large = r.items.length > 10;
    const items = large ? r.items.slice(0, 5) : r.items;
    const approx = r.total != null && state.rates?.USD > 0 && state.rates.RUB > 0
      ? '≈ ' + (r.total / state.rates.USD).toFixed(2) + ' USD  ·  ' + (r.total * state.rates.RUB).toFixed(2) + ' RUB' : '';
    return lines(
      'Китай  ·  Заявка №' + r.id,
      r.customerNo && 'Клиент №' + r.customerNo, admin && person(r),
      r.status === 'cancelled' ? 'Заявка отменена' : r.orderId ? 'Заказ №'+r.orderId : r.status === 'confirmed' ? (isExpired(r)?'Срок расчёта истёк. Попросите менеджера обновить сумму.':'Расчёт подтверждён менеджером. Оформите заказ в мини-приложении.') : 'Предварительный расчёт',
      r.status==='confirmed'&&!r.orderId&&r.expiresAt&&'Действителен до · '+new Date(r.expiresAt).toLocaleString('ru-RU',{timeZone:'Europe/Minsk'})+' (Минск)',
      'Позиций · ' + r.items.length,
      ...items.map((item, i) => lines(
        '\n' + (i + 1) + '. ' + (item.cny == null ? 'Цена уточняется' : item.cny + ' CNY'+(item.qty>1?'/шт.':'')) + (item.qty>1?' · '+item.qty+' шт.':''),
        [item.size&&'Размер '+item.size,item.color,item.comment&&'Комментарий: '+item.comment].filter(Boolean).join(' · '),
        admin && (!large || item.url?.length < 240) && item.url,
        admin && /^https:\/\//.test(item.photo) && (!large || item.photo.length < 240) && 'Фото · ' + item.photo
      )),
      large && (admin ? 'Показаны первые 5 позиций. Полная заявка доступна в разделе «Китай» в управлении магазином.' :
        'Показаны первые 5 позиций. В расчёт входят все товары заявки.'),
      '\nКурс · 1 CNY = ' + r.rate + ' BYN',
      r.goods == null ? (admin ? 'Для расчёта не хватает цен.' : 'Не удалось прочитать цену. Нажмите «Ввести точную цену» и укажите точную цифру в юанях для каждой пропущенной позиции.') :
        'Товары · ' + r.cny + ' CNY / ' + money(r.goods),
      legacyChina(r)&&r.shipping>0&&('Доставка по прежнему расчёту · '+money(r.shipping)),
      legacyChina(r)&&r.commission>0&&('Комиссия по прежнему расчёту · '+money(r.commission)),
      r.total != null && 'Итого · ' + money(r.total), approx,
      r.payment && paymentText(r, state, admin),
      !admin && !r.payment && r.total!=null && 'Нажмите «Открыть расчёт», чтобы выбрать способ оплаты.',
      !admin && 'Связь · ' + contactText(state)
    );
  }

  async function notifyChina(request) {
    const state = await getState();
    await both(
      sendOwner(request, quoteText(request, state, true)),
      send(request.userId, quoteText(request, state, false), [[chinaOrder(request)], [chinaApp], [support]])
    );
  }

  async function notifyQuote(request) {
    await send(request.userId, quoteText(request, await getState(), false), [[chinaOrder(request)], [chinaApp], [support]]);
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
      (o.cancelRequested ? 'Запрос на отмену' : statuses[o.status] || { pending: 'Уточняем цену', estimated: 'Рассчитан' }[o.status] || 'В обработке')
        + (o.total != null ? ' · ' + money(o.total) : ''),
      isAdmin && o.customerNo && 'Клиент №' + o.customerNo
    ));
    const pages = [];
    if (page) pages.push(cb('‹ Новее', 'orders:' + (page - 1)));
    if (all.length > start + pageSize) pages.push(cb('Дальше ›', 'orders:' + (page + 1)));
    await send(id, lines(isAdmin ? 'Все заказы' : 'Мои заказы', ...list, !list.length && 'Здесь появятся ваши заказы и заявки из Китая.'), [
      ...(pages.length ? [pages] : []),
      ...results.map(o => [cb((o.china ? 'Китай' : 'Заказ') + ' №' + o.id + '  ›', (o.china ? 'cn:' : 'ord:') + o.id + ':' + page)]),
      [isAdmin ? adminApp : primary(ordersApp)], [home, support]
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
    if (isAdmin) return sendOwner(o, text, back, id);
    return send(id, text, [[kind === 'cn' ? chinaOrder(o) : primary(ordersApp)], ...contactRows(state), ...back]);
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

  let photoCounter;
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
      if (!wizardSteps(draft.product).includes(draft.step)) {
        draft.step = draft.product.category === 'perfume' ? 'variants' : 'colors';
        delete draft.product.sizes;
        draft.key = nonce();
        return wizardView(draft);
      }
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
        require('./audit').audit(s,id,'products.save',p.id);
        delete s.drafts[id];
        const hidden = p.stock === 0 && !p.preorder;
        return { text: (hidden ? 'Товар в архиве' : '✓  Товар опубликован') + '\n' + p.name + ' · ' + money(p.price), rows: [[adminApp], [open]] };
      }
      const error = applyWizardInput(draft, value, action, image);
      return wizardView(draft, error);
    });
    if (!result) return;
    const group = image && msg?.media_group_id;
    const previous = group && photoCounter?.group === group ? photoCounter.id : undefined;
    const [messageId] = await send(id, result.text, result.rows, previous);
    photoCounter = group && messageId ? { group, id: messageId } : null;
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

  // Keep the list separate from an owner's product draft. Only the cursor lives
  // here. appendChina holds the items and performs the per-position validation.
  const listKey = id => 'cnList:' + id;
  const chinaQueue = new Map();
  function inOrder(id, fn) {
    const pending = (chinaQueue.get(id) || Promise.resolve()).catch(() => {}).then(fn);
    chinaQueue.set(id, pending);
    return pending.finally(() => {
      if (chinaQueue.get(id) === pending) chinaQueue.delete(id);
    });
  }

  function showList(id, list, hint = '') {
    const key = ':' + list.requestId + ':' + list.count;
    return send(id, lines('Общий список · Китай', 'Позиций в заявке · ' + list.count,
      hint && '\n' + hint,
      '\nОтправляйте по одной ссылке HTTPS или фотографии с ценой в юанях. Можно добавить ссылку в подпись к фото.',
      list.count && 'Когда закончите, нажмите «Посчитать всё».'),
    [
      ...(list.count ? [[cb('Посчитать всё', 'cnlist:finish' + key)]] : []),
      [cb('Продолжить список', 'cnlist:more' + key), cb('Отменить список', 'cnlist:cancel' + key)]
    ]);
  }

  async function listAction(user, action) {
    const { id } = user;
    const key = listKey(id);
    const [, op, requestId, count] = action.split(':');
    let list = await getDraft(key);
    if (op === 'new') {
      if (!list) list = await startDraft(key, 'china', { requestId: randomUUID(), count: 0 });
      return showList(id, list);
    }
    if (!list) {
      return send(id, op ? 'Этот список закрыт. Чтобы проверить отправленную заявку, нажмите /orders.' : chinaHelp,
        [[chinaStart], [chinaApp], [home, support]]);
    }
    if (op && (requestId !== list.requestId || count !== String(list.count))) {
      return showList(id, list, 'Список изменился. Пользуйтесь кнопками под этим сообщением.');
    }
    if (op === 'cancel') {
      try {
        await cancelChina(user, list.requestId);
        await clearDraft(key, list.key);
      } catch {
        return showList(id, list, 'Не удалось закрыть список. Повторите отмену.');
      }
      return send(id, 'Список отменён. Следующая ссылка или фото оформит отдельную заявку.', [[chinaStart], [home]]);
    }
    if (op === 'finish' && list.count) {
      try {
        // The service saves the request and sends both receipts.
        await finishChina(user, list.requestId, list.count);
        await clearDraft(key, list.key);
      } catch {
        return showList(id, list, 'Расчёт пока не подтверждён. Проверьте /orders. Если заявки там нет, повторите расчёт.');
      }
      return;
    }
    return showList(id, list);
  }

  async function acceptChina(msg) {
    const photoId = bestPhoto(msg);
    const caption=String(msg.caption||msg.text||'').trim();
    const item=caption?chinaCaption(caption):{};
    const id = msg.from.id;
    const key = listKey(id);
    const list = await getDraft(key);
    if (!item || (!photoId && !item.url)) {
      if (list) return showList(id, list, 'Позиция не добавлена. Отправьте одну ссылку HTTPS или фото товара. Подпись к фото — только ссылка.');
      return send(id, chinaHelp, [[chinaStart], [chinaApp], [home]]);
    }
    if (list) {
      if (msg.message_id != null && msg.message_id <= list.lastMessage) return;
      let updated;
      try {
        const photo = photoId?await savePhoto(photoId,id):null;
        const result = await appendChina(msg.from,list.requestId,list.count,[{...item,...photo?{photo}:{}}]);
        updated = await transact(s => {
          const current = s.drafts[key];
          if (current?.requestId !== list.requestId) return null;
          current.count = result.count;
          current.lastMessage = msg.message_id;
          return current;
        });
      } catch (e) {
        return showList(id, list, e.status === 400 ? 'Проверьте ссылку или фото. Затем отправьте эту позицию заново.' :
          'Не удалось подтвердить добавление. Отправьте эту позицию ещё раз.');
      }
      if (updated) return showList(id, updated, '✓  Позиция добавлена.');
      return;
    }
    if (!allow(id, 'china', 15)) return send(id, 'Подождите 15 секунд перед новой заявкой.', [[chinaApp]]);
    try {
      const photo = photoId?await savePhoto(photoId,id):null;
      await submitChina(msg.from,[{...item,...photo?{photo}:{}}]);
      // submitChina handles both receipts. Do not send duplicate confirmations.
    } catch (e) {
      await send(id, e.status === 400 ? 'Проверьте ссылку или фото товара с ценой.' :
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
    const isAdmin = isAdministrator(id);
    const text = msg?.text?.trim() || '';
    const action = query?.data || '';
    const command = text.match(/^\/([a-zA-Z]+)(?:@[\w]+)?(?:\s|$)/)?.[1]?.toLowerCase();
    if (query) await telegram('answerCallbackQuery', { callback_query_id: query.id }).catch(() => {});
    if (!isAdmin && (['admin', 'add', 'cancel'].includes(command) || /^(w:|reply:|add$|admin$)/.test(action))) {
      return send(id, 'Эта команда доступна администраторам магазина.', [[open]]);
    }
    const referral = text.match(/^\/start(?:@[\w]+)?\s+ref_([0-9]{1,24})$/i)?.[1];
    const client = registerUser ? await registerUser(from, referral) : undefined;
    if (isAdmin) {
      if (command === 'cancel') {
        await clearDraft(id);
        return send(id, 'Диалог закрыт.', [[adminApp], [home]]);
      }
      if (command === 'admin' || action === 'admin') {
        return send(id, 'Управление магазином\n\nДобавить товар можно прямо здесь. Для редактирования карточек, удаления заказов и настройки способов оплаты откройте панель.\n\nВ разделе наград можно создать розыгрыш, задать призы и условия участия.',
          [[primary(adminApp)], [cb('＋ Добавить товар', 'add'), cb('Все заказы', 'orders')], [adminRewards], [home]]);
      }
      if (command === 'add' || action === 'add') {
        const d = await startDraft(id, 'product', { product: { images: [] }, step: 'name', lastUpdate: update.update_id });
        const view = wizardView(d);
        return send(id, view.text, view.rows);
      }
      if (action.startsWith('w:')) return wizard(id, update);
      if (action.startsWith('reply:')) {
        const recipient = action.slice(6);
        if (!validId(recipient) || isAdministrator(recipient)) return;
        await startDraft(id, 'reply', { recipient });
        return send(id, 'Ответ клиенту ' + recipient + '\n\nПришлите одно текстовое сообщение. Его доставит бот от имени магазина. Для отмены нажмите /cancel.');
      }
      if (!query && !command) {
        const d = await getDraft(id);
        if (msg.reply_to_message?.message_id && text) {
          const links = await getDraft('replyLinks');
          const recipient = links?.[String(id)+':'+msg.reply_to_message.message_id] ?? (String(id)===owner?links?.[msg.reply_to_message.message_id]:undefined);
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
    const contact = contactRows(state);
    const human = id + ':human';
    if (command || action === 'home') limits.delete(human);
    if (action.startsWith('cnlist:')) return inOrder(id, () => listAction(from, action));
    const mainMenu = [[open], [cb('Из Китая', 'china'), cb('Мои заказы', 'orders')],
      [wheelApp, drawsApp], [bonusApp, cb('Пригласить', 'bonus')], [support], ...contact];
    if (isAdmin) mainMenu.push([cb('Управление магазином', 'admin')]);
    switch (command || action) {
      case 'start':
      case 'home':
        if (isAdmin && !query) await clearDraft(id);
        if (command === 'start') {
          const productId = text.match(/^\/start p_([a-f0-9-]{36})$/)?.[1];
          const target = productId && state.products?.find(p => p.id === productId && p.active && (p.stock !== 0 || p.preorder));
          if (target) return send(id, target.name + ' · ' + money(target.price), [[web('Посмотреть товар', base + '/?product=' + target.id)], [home]]);
        }
        return send(id, lines(
          '✳  ' + (state.brand || 'Shop'),
          '\n' + (from.first_name ? from.first_name + ', добро пожаловать!' : 'Добро пожаловать!'),
          client?.no && 'Ваш номер · ' + client.no,
          '\nЗагляните в каталог или пришлите фото со ссылкой на товар из Китая. Персональная ссылка для друзей доступна в /bonus.',
          '\nСамовывоз в Гомеле · Доставка по Беларуси'
        ), mainMenu);
      case 'bonus': {
        const info = rewardSummary(state, id);
        const botName = getBotName?.();
        const share = validName(botName) && /^\d+$/.test(String(client?.no))
          ? 'https://t.me/' + botName + '?start=ref_' + client.no : '';
        return send(id, lines('Бонусы и друзья',
          '\nНа счёте · ' + money(info.balance), 'Приглашено друзей · ' + info.referrals,
          info.referralPercent > 0 ? '\nПригласите нового покупателя по своей ссылке. После завершения заказа вам начислят ' +
            info.referralPercent + '% от оплаченной суммы. Бонусы можно потратить в корзине.' : '\nНачисления за приглашения приостановлены.',
          share && '\nВаша ссылка\n' + share,
          '\nБаланс и действующие условия доступны в магазине.'),
        [[primary(bonusApp)], ...(share ? [[button('Пригласить друга', 'https://t.me/share/url?url=' + encodeURIComponent(share))]] : []), [home]]);
      }
      case 'wheel': {
        const info = rewardSummary(state, id);
        return send(id, lines('Два колеса с призами', '\nЕженедельное колесо',
          !info.weeklyEnabled ? 'Приостановлено' : info.freeReady ? 'Бесплатная попытка уже доступна.' :
            'Следующая попытка · ' + new Date(info.nextAt).toLocaleString('ru-RU', { timeZone:'Europe/Minsk' }) + ' по Минску',
          '\nСуперколесо', 'Попыток · ' + info.credits, !info.superEnabled ? 'Приостановлено' :
            'По одной попытке за каждые ' + money(info.threshold) + ' накопленных оплаченных и завершённых покупок. Остаток сохраняется.',
            'Накоплено к попытке · '+money(info.progress||0)+' из '+money(info.threshold)),
          [[primary(wheelApp)], [bonusApp, drawsApp], [home]]);
      }
      case 'giveaways':
        return send(id, 'Розыгрыши\n\nОткройте список, выберите приз и проверьте условия. Для участия нажмите кнопку в карточке розыгрыша.',
          [[primary(drawsApp)], ...(isAdmin ? [[adminRewards]] : []), [home]]);
      case 'contacts':
        return send(id, 'Связь с магазином\n\n' + contactText(state) + '\nМожно также написать вопрос здесь, в чате с ботом.', [...contact, [home, support]]);
      case 'howto':
      case 'help':
        return send(id, howTo + '\n\nСамовывоз в Гомеле или доставка Европочтой по Беларуси.',
          [[open], [cb('Способы оплаты', 'payment'), cb('Доставка', 'shipping')], [support, home]]);
      case 'support':
        return send(id, 'Чем помочь?\n\nВыберите тему или напишите вопрос. Если я не смогу ответить, передам его менеджеру вместе с вашим профилем Telegram.', [
          [cb('Как заказать', 'howto'), cb('Оплата', 'payment')], [cb('Доставка', 'shipping'), cb('Скидки', 'discount')],
          [cb('Заказ из Китая', 'china'), cb('Бонусы и друзья', 'bonus')], [ordersApp], [escalate], ...contact, [home]
        ]);
      case 'escalate':
        limits.set(human, Date.now() + 300000);
        return send(id, 'Опишите вопрос одним сообщением. Передам его менеджеру вместе с вашим профилем Telegram. Для отмены вернитесь в меню.', [[home], ...contact]);
      case 'payment':
      case 'shipping':
      case 'discount':
        return send(id, faq({ payment: 'оплата', shipping: 'доставка', discount: 'скидка' }[action || command]), [[open], [escalate], [support, home]]);
      case 'china':
        return inOrder(id, () => listAction(from, 'china'));
    }
    if (query || command) return send(id, 'Выберите действие в меню.', mainMenu);
    if (msg.photo || msg.document || /^https?:\/\//i.test(text)) return inOrder(id, () => acceptChina(msg));
    if (!text) return send(id, 'Напишите вопрос текстом. Для заказа из Китая используйте /china.', [[support, home]]);
    const answer = limits.get(human) > Date.now() ? '' : faq(text);
    if (answer === chinaHelp) return inOrder(id, () => listAction(from, 'china'));
    if (answer) return send(id, answer, [[open], [escalate], [support], ...contact]);
    if (isAdmin) return send(id, 'Нажмите /admin для управления или ответьте на сообщение клиента.', [[adminApp], [home]]);
    const now = Date.now();
    while (helpTimes.length && helpTimes[0] <= now - 60000) helpTimes.shift();
    if (helpTimes.length >= 20) return send(id, 'Сейчас поступает много вопросов. Можно связаться с менеджером напрямую.', [...contact]);
    if (!allow(id, 'help', 20)) return send(id, 'Подождите 20 секунд перед следующим вопросом или напишите напрямую.', [...contact]);
    helpTimes.push(now);
    limits.delete(human);
    try {
      await notifySupport(from, text);
    } catch {
      return send(id, 'Не удалось передать вопрос. Напишите менеджеру напрямую.', [...contact]);
    }
    await send(id, 'Передал ваш вопрос менеджеру. Ответ придёт в этот чат или вам напишут лично.', [...contact, [home]]);
  }
  return { setup, handle, notifyOrder, notifyStatus, notifyPaymentClaim, notifyCancellation, notifyChina, notifyQuote, notifySupport, reply };
}

module.exports = { createBot };

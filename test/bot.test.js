'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createBot } = require('../lib/bot');

const owner = 8301;
const buyer = 5050;
const url = 'https://store.example';
const token = 'example-private-token';

function fixture(overrides = {}) {
  const calls = [];
  const files = [];
  const products = [];
  let state = { drafts: {} };
  let id = 100;
  let queue = Promise.resolve();
  const bot = createBot({
    token, adminId: String(owner), url,
    async transact(fn) {
      const job = queue.then(async () => {
        const copy = structuredClone(state);
        const result = await fn(copy);
        state = copy;
        return result;
      });
      queue = job.catch(() => {});
      return job;
    },
    async savePhoto(file) {
      files.push(file);
      return '/media/9b7a56c0-fe27-4389-b4ad-c1734405d782';
    },
    upsertProduct(_, body) {
      assert.equal(body.id, undefined);
      products.push(structuredClone(body));
      return { ...body, id: 'new-id' };
    },
    async fetchImpl(target, init) {
      assert.ok(target.startsWith('https://api.telegram.org/bot' + token + '/'));
      assert.equal(init.method, 'POST');
      const method = target.split('/').pop();
      const payload = JSON.parse(init.body);
      calls.push({ method, ...payload });
      const fail = overrides.fail?.(method, payload);
      if (fail === 'network') throw new Error(target);
      return Response.json(fail ? { ok: false, description: target } : { ok: true, result: true });
    },
    ...overrides
  });
  const messages = () => calls.filter(c => c.method === 'sendMessage');
  const last = () => messages().at(-1);
  const buttons = () => last()?.reply_markup?.inline_keyboard.flat() || [];
  function button(label) {
    const found = buttons().find(b => label.test(b.text));
    assert.ok(found, 'Missing button ' + label + ' in ' + JSON.stringify(last()));
    assert.ok(Buffer.byteLength(found.callback_data) <= 64);
    return found.callback_data;
  }
  function message(text, user = owner, extra = {}) {
    return { update_id: ++id, message: { message_id: id, text, from: { id: user, first_name: 'Фёдор' },
      chat: { id: user, type: 'private' }, ...extra } };
  }
  function callback(data, user = owner, chatId = user) {
    return { update_id: ++id, callback_query: { id: String(id), from: { id: user }, data,
      message: { chat: { id: chatId, type: 'private' } } } };
  }
  const say = (...args) => bot.handle(message(...args));
  const press = (...args) => bot.handle(callback(...args));
  const tap = label => press(button(label));
  return { bot, calls, products, files, messages, last, buttons, button, say, press, tap, message, callback };
}

test('setup installs the secret webhook before commands and scopes owner commands to the private chat', async () => {
  const f = fixture();
  assert.equal(await f.bot.setup('webhook_secret'), true);
  assert.equal(f.calls[0].method, 'setWebhook');
  assert.equal(f.calls[0].secret_token, 'webhook_secret');
  assert.equal(f.calls[0].url, url + '/webhook');
  assert.equal(f.calls[0].max_connections, 1);
  assert.deepEqual(f.calls[0].allowed_updates.sort(), ['callback_query', 'message']);
  const lists = f.calls.filter(c => c.method === 'setMyCommands');
  const global = lists.find(c => !c.scope || c.scope.type === 'default');
  const admin = lists.find(c => c.scope?.type === 'chat');
  assert.deepEqual(global.commands.map(c => c.command).sort(), ['bonus', 'china', 'contacts', 'giveaways', 'help', 'orders', 'start', 'support', 'wheel']);
  assert.equal(String(admin.scope.chat_id), String(owner));
  assert.ok(admin.commands.some(c => c.command === 'add'));
  assert.ok(admin.commands.some(c => c.command === 'admin'));
  assert.ok(f.calls.some(c => c.method === 'setChatMenuButton' && c.menu_button.web_app.url === url));
});

test('webhook status is independent of menu availability and never exposes a token', async () => {
  assert.equal(await fixture({ fail: method => method !== 'setWebhook' }).bot.setup('test'), true);
  for (const fail of ['network', true]) {
    const f = fixture({ fail: () => fail });
    await assert.rejects(f.bot.setup('test'), err => !String(err).includes(token));
    assert.equal(f.calls.length, 1);
  }
});

test('start and legacy buttons still work, /admin opens admin=1 only for the owner', async () => {
  const f = fixture();
  await f.say('/start a', buyer);
  assert.ok(f.buttons().some(b => b.web_app?.url === url));
  assert.equal(JSON.stringify(f.last()).includes('admin=1'), false);
  await f.press('contacts', buyer);
  assert.match(f.last().text, /@bananchick666/);
  await f.press('howto', buyer);
  assert.match(f.last().text, /корзин/i);
  await f.say('/admin', owner);
  assert.ok(f.buttons().some(b => b.web_app?.url === url + '/?admin=1' || b.web_app?.url === url + '?admin=1'));
  await f.say('/help', buyer);
  assert.match(f.last().text, /Гомел/);
  assert.equal(f.calls.filter(c => c.method === 'answerCallbackQuery').length, 2);
});

test('web_app_data, group, spoofed chat and non-owner messages cannot write a product or see the admin button', async () => {
  let writes = 0;
  const f = fixture({ transact() { writes++; } });
  await f.say('/admin', buyer);
  await f.say('/add', buyer);
  await f.say('/add', owner, { chat: { id: owner, type: 'group' } });
  await f.say('/add', owner, { chat: { id: buyer, type: 'private' } });
  await f.say('/add', buyer, { chat: { id: owner, type: 'private' } });
  await f.say(undefined, buyer, { web_app_data: { data: '{"action":"order"}' } });
  await f.press('w:any:publish', buyer);
  await f.press('w:any:publish', owner, buyer);
  assert.equal(writes, 0);
  assert.equal(JSON.stringify(f.calls).includes('admin=1'), false);
  assert.ok(f.messages().every(c => c.chat_id === buyer));
  assert.equal(f.products.length, 0);
});

test('a private /add validates inputs, stores the best Telegram photo and publishes once on confirmation', async () => {
  const f = fixture();
  await f.say('/add');
  assert.match(f.last().text, /названи/i);
  const title = f.message('Футболка <A>');
  await f.bot.handle(title);
  const clothes = f.button(/Одежда/);
  await f.bot.handle(title);
  await f.press(clothes);
  await f.tap(/Футболки/);
  await f.say('0');
  assert.match(f.last().text, /цен/i);
  await f.say('11.279');
  assert.match(f.last().text, /цен/i);
  await f.say('89,90');
  assert.match(f.last().text, /фото/i);
  await f.say(undefined, owner, { photo: [
    { file_id: 'small', width: 120, height: 80 }, { file_id: 'large', width: 720, height: 1400 }
  ] });
  assert.deepEqual(f.files, ['large']);
  await f.say('Label');
  await f.say('XS, S, M, M');
  await f.say('Синий, Белый');
  await f.say('Ткань из хлопка.');
  await f.say('4');
  assert.equal(f.products.length, 0);
  assert.match(f.last().text, /Футболка <A>/);
  assert.match(f.last().text, /89[,.]90/);
  const publish = f.button(/Опубликовать/);
  await f.press(publish, buyer);
  await f.press(publish, owner, buyer);
  assert.equal(f.products.length, 0);
  await Promise.all([f.press(publish), f.press(publish)]);
  assert.equal(f.products.length, 1);
  const product = f.products[0];
  assert.equal(product.category, 'clothes');
  assert.equal(product.subcategory, 't-shirts');
  assert.equal(product.name, 'Футболка <A>');
  assert.equal(product.price, 89.9);
  assert.equal(product.stock, 4);
  assert.equal(product.description, 'Ткань из хлопка.');
  assert.equal(product.brand, 'Label');
  assert.deepEqual(product.colors, ['Синий', 'Белый']);
  assert.deepEqual(product.sizes, ['XS', 'S', 'M']);
  assert.deepEqual(product.images, ['/media/9b7a56c0-fe27-4389-b4ad-c1734405d782']);
});

test('old buttons become inert on cancellation, optional fields can be skipped and prices revised', async () => {
  const f = fixture();
  await f.say('/add');
  await f.say('Первая вещь');
  const stale = f.button(/Обувь/);
  await f.say('/cancel');
  await f.say('/add');
  await f.say('Духи №1');
  await f.press(stale);
  await f.tap(/Духи/);
  await f.say('120');
  await f.tap(/Назад/);
  await f.say('125');
  await f.say('19');
  await f.tap(/Пропустить/);
  await f.tap(/К проверке/);
  await f.tap(/Опубликовать/);
  assert.equal(f.products.length, 1);
  assert.equal(f.products[0].category, 'perfume');
  assert.equal(f.products[0].price, 125);
  assert.equal(f.products[0].samplePrice, 19);
  assert.deepEqual(f.products[0].images, []);
});

test('a Telegram download error keeps the photo prompt open and never leaks details', async () => {
  const f = fixture({ savePhoto: async () => { throw new Error(token); } });
  await f.say('/add');
  await f.say('Кеды');
  await f.tap(/Обувь/);
  await f.say('95');
  await f.say(undefined, owner, { photo: [{ file_id: 'photo', width: 960, height: 1280 }] });
  assert.match(f.last().text, /фото/i);
  assert.ok(f.button(/Пропустить/));
  assert.equal(JSON.stringify(f.calls).includes(token), false);
});

const order = {
  id: '3D4EF567AB99', userId: String(buyer), username: 'test_user', total: 152.10, discount: 10, code: 'SALE',
  delivery: 'delivery', firstName: 'Вася', lastName: 'Иванов', middleName: '', phone: '+375 33 000 00 00',
  europostAddress: 'Гомель, отделение 22', status: 'new',
  items: [{ name: 'Футболка <А>', price: 84.50, size: 'M', color: 'синий', qty: 2 }]
};
test('order receipts reach both parties and a status change reaches only the buyer', async () => {
  const f = fixture();
  await f.bot.notifyOrder(order);
  assert.equal(f.messages().length, 2);
  const admin = f.messages().find(c => String(c.chat_id) === String(owner));
  const customer = f.messages().find(c => String(c.chat_id) === String(buyer));
  for (const msg of [admin, customer]) {
    assert.ok(msg.text.includes(order.id));
    assert.match(msg.text, /152[,.]10 BYN/);
    assert.match(msg.text, /10%/);
    assert.ok(msg.text.includes('синий'));
    assert.equal(msg.parse_mode, undefined);
  }
  assert.ok(admin.text.includes(order.phone));
  assert.ok(admin.text.includes(order.europostAddress));
  assert.ok(admin.text.includes('@test_user'));
  assert.equal(customer.text.includes(order.phone), false);
  await f.bot.notifyStatus({ ...order, status: 'sent' });
  assert.equal(String(f.last().chat_id), String(buyer));
  assert.match(f.last().text, /отправлен/i);
});

test('notification errors are isolated, long orders fit Telegram limits and no sensitive error is returned', async () => {
  const f = fixture({ fail: (_, data) => String(data.chat_id) === String(buyer) && 'network' });
  const items = Array.from({ length: 60 }, (_, i) => ({ ...order.items[0], name: 'Товар '.repeat(16) + i }));
  await assert.rejects(f.bot.notifyOrder({ ...order, items }), e => !String(e).includes(token));
  const adminMessages = f.messages().filter(c => String(c.chat_id) === String(owner));
  assert.ok(adminMessages.length > 1);
  assert.ok(adminMessages.every(c => c.text.length <= 4096));
  assert.match(adminMessages.at(-1).text, /152[,.]10 BYN/);
});

test('private orders, registration, payment options and contact links are scoped to the recipient', async () => {
  const logged = [];
  const f = fixture({
    registerUser: async user => { logged.push(user.id); return { no: 42 }; },
    read: async () => ({ brand: 'Shop', contact: 'owner_xyz', payments: { card: 'ЕРИП 1234567', crypto: 'TOKEN-TEST' },
      orders: [{ ...order, id: 'B00000000001', userId: '79' }, order] }),
  });
  await f.say('/contacts', buyer);
  assert.match(f.last().text, /@owner_xyz/);
  await f.say('/orders', buyer);
  assert.ok(logged.includes(buyer));
  assert.match(f.last().text, /3D4EF567AB99/);
  assert.doesNotMatch(f.last().text, /B00000000001/);
  await f.say('/orders');
  assert.match(f.last().text, /B00000000001/);
  await f.bot.notifyOrder({ ...order, payment: 'card', customerNo: 777, preorder: true });
  const forOwner = f.messages().filter(m => String(m.chat_id) === String(owner)).at(-1);
  assert.match(forOwner.text, /777/);
  assert.match(forOwner.text, /предзаказ/i);
  assert.ok(forOwner.reply_markup.inline_keyboard.flat().some(b => b.url === 'https://t.me/test_user'));
  const forUser = f.messages().filter(m => String(m.chat_id) === String(buyer)).at(-1);
  assert.match(forUser.text, /ЕРИП 1234567/);
  assert.doesNotMatch(forUser.text, /TOKEN-TEST/);
});

test('FAQ handles common questions and support accepts an owner answer via an inline action', async () => {
  const f = fixture();
  await f.say('Как получить заказ, есть доставка?', buyer);
  assert.match(f.last().text, /Гомел/);
  assert.ok(f.messages().every(m => m.chat_id === buyer));
  await f.say('Хочу подобрать любимую модель для друга', buyer);
  const adminMsg = f.messages().find(m => String(m.chat_id) === String(owner));
  assert.ok(adminMsg.text.includes('для друга'));
  const answer = adminMsg.reply_markup.inline_keyboard.flat().find(b => /Ответить/.test(b.text));
  assert.ok(answer?.callback_data);
  await f.press(answer.callback_data, buyer);
  await f.press(answer.callback_data);
  await f.say('Пожалуйста, пришлите размер');
  const toBuyer = f.messages().filter(m => String(m.chat_id) === String(buyer)).at(-1);
  assert.match(toBuyer.text, /пришлите размер/);
});

test('China accepts one photo or link; invalid captions and group input are refused', async () => {
  const submitted = [];
  const f = fixture({ submitChina: async (...args) => { submitted.push(args); return { id: 'CN-1' }; } });
  await f.say('/china', buyer);
  assert.match(f.last().text, /фото/i);
  const photo = [{ file_id: 'p', width: 10, height: 20 }];
  const link = 'https://item.taobao.com/item.htm?id=1234';
  await f.say(undefined, buyer, { photo, caption: 'Брюки' });
  await f.say(undefined, buyer, { photo, caption: link + ' https://example.com' });
  await f.say(undefined, buyer, { photo, caption: link, chat: { id: buyer, type: 'group' } });
  assert.equal(submitted.length, 0);
  assert.equal(f.files.length, 0);
  await f.say(undefined, buyer, { photo, caption: link });
  assert.equal(submitted.length, 1);
  assert.equal(submitted[0][0].id, buyer);
  assert.equal(submitted[0][1].length, 1);
  assert.equal(submitted[0][1][0].url, link);
  assert.match(submitted[0][1][0].photo, /^\/media\//);
});

test('wizard toggles preorder availability at confirmation only once stock is zero', async () => {
  const f = fixture();
  await f.say('/add');
  await f.say('Кеды');
  await f.tap(/Обувь/);
  await f.say('120');
  await f.tap(/К проверке/);
  await f.tap(/предзаказ/i);
  assert.match(f.last().text, /предзаказ/i);
  await f.tap(/Опубликовать/);
  assert.equal(f.products[0].stock, 0);
  assert.equal(f.products[0].preorder, true);
});

test('order callbacks never reveal a different user’s order or contact data', async () => {
  const f = fixture({ read: async () => ({ orders: [order] }) });
  await f.say('/orders', owner);
  const data = f.button(/3D4EF567AB99/);
  await f.press(data);
  assert.match(f.last().text, /Футболка/);
  assert.ok(f.last().text.includes(order.phone));
  await f.press(data, 9999);
  assert.ok(!f.last().text.includes(order.phone));
  assert.doesNotMatch(f.last().text, /Футболка/);
  await f.press(data, buyer);
  assert.match(f.last().text, /Футболка/);
  assert.ok(!f.last().text.includes(order.phone));
});

test('a native owner reply can only target a saved notification and unknown text has a cooldown', async () => {
  const out = [];
  let i = 1;
  const f = fixture({ fetchImpl: async (target, init) => {
    const payload = JSON.parse(init.body);
    const result = { message_id: i++ };
    out.push({ ...result, ...payload });
    return Response.json({ ok: true, result });
  } });
  await f.say('хочу подобрать рюкзак для друга', buyer);
  const notification = out.find(m => String(m.chat_id) === String(owner));
  assert.ok(notification.reply_markup.inline_keyboard.flat().some(b => b.url === 'tg://user?id=' + buyer));
  await f.say('а ещё заколку', buyer);
  assert.equal(out.filter(m => String(m.chat_id) === String(owner)).length, 1);
  await f.say('Тест', owner, { reply_to_message: { message_id: 999, text: 'Telegram ID · 123' } });
  assert.equal(out.some(m => String(m.chat_id) === '123'), false);
  await f.say('Какой цвет интересует?', owner, { reply_to_message: { message_id: notification.message_id } });
  assert.equal(out.filter(m => String(m.chat_id) === String(buyer)).at(-1).text.includes('Какой цвет'), true);
});

test('China notifications preserve historical delivery charges and private media links only for the owner', async () => {
  const request = {
    id: 'Q1234', userId: String(buyer), username: 'test_user', customerNo: 555, rate: 0.5, kg: 1.5, cny: 100,
    goods: 50, shipping: 30, total: 80, items: [{ url: 'https://example.com/item', photo: 'https://example.com/temporary',
      kg: 1.5, cny: 100 }]
  };
  const f = fixture({ read: async () => ({ china: [request], rates: { USD: 3.2, RUB: 27 } }) });
  await f.bot.notifyChina(request);
  const adminMsg = f.messages().find(m => String(m.chat_id) === String(owner));
  const buyerMsg = f.messages().find(m => String(m.chat_id) === String(buyer));
  assert.match(adminMsg.text, /temporary/);
  assert.match(adminMsg.text, /555/);
  assert.doesNotMatch(buyerMsg.text, /temporary/);
  for (const msg of [adminMsg, buyerMsg]) {
    assert.match(msg.text, /25\.00 USD/);
    assert.match(msg.text, /2160\.00 RUB/);
    assert.match(msg.text, /80,00 BYN/);
    assert.match(msg.text, /Доставка по прежнему расчёту · 30,00 BYN/);
    assert.doesNotMatch(msg.text,/кг|вес/i);
  }
  await f.say('/orders', buyer);
  const open = f.button(/Q1234/);
  await f.press(open, buyer);
  assert.match(f.last().text, /80,00 BYN/);
  await f.press(open, 789);
  assert.doesNotMatch(f.last().text, /80,00 BYN/);
  await f.bot.notifyQuote({ ...request, status: 'confirmed' });
  assert.equal(String(f.last().chat_id), String(buyer));
  assert.match(f.last().text, /менеджер/);
});

test('repeated support requests cannot flood the owner and an independent customer can still contact them', async () => {
  const f = fixture();
  for (let i = 0; i < 10; i++) await f.say('Уточните способ ремонта молнии', buyer);
  await f.say('Помогите подобрать подарок', 3434);
  const admin = f.messages().filter(m => String(m.chat_id) === String(owner));
  assert.equal(admin.length, 2);
  assert.match(admin[1].text, /подобрать подарок/);
});

test('the customer can explicitly escalate a topic after an unhelpful FAQ reply', async () => {
  const f = fixture();
  await f.say('Потерялась доставка, что делать?', buyer);
  await f.press(f.button(/Не помогло/), buyer);
  await f.say('Моя доставка задержалась', buyer);
  const admin = f.messages().filter(m => String(m.chat_id) === String(owner));
  assert.equal(admin.length, 1);
  assert.match(admin[0].text, /доставка задержалась/);
});

test('profile update replaces old descriptions once without changing the shop name', async () => {
  const state = { drafts: {}, botProfile: { description: 3, short_description: 3 } };
  const f = fixture({ read: async () => state, transact: async fn => fn(state) });
  await f.bot.setup('one');
  await f.bot.setup('two');
  assert.equal(f.calls.filter(c => c.method === 'setMyName').length, 0);
  assert.equal(f.calls.filter(c => c.method === 'setMyDescription').length, 1);
  assert.equal(f.calls.filter(c => c.method === 'setMyShortDescription').length, 1);
  const long = f.calls.find(c => c.method === 'setMyDescription');
  const short = f.calls.find(c => c.method === 'setMyShortDescription');
  assert.ok(long.description.length <= 512 && long.description.includes('Китая'));
  assert.ok(short.short_description.length <= 120 && short.short_description.includes('Гомел'));
  assert.ok(long.description.includes('🛍') && long.description.includes('🎁') && long.description.includes('стоимость товара в BYN') && !long.description.includes('с доставкой'));
  assert.deepEqual(state.botProfile, { description: 4, short_description: 4 });
});

function chinaListFixture(overrides = {}) {
  const calls = { append: [], finish: [], cancel: [], single: [] };
  const bot = fixture({
    submitChina: async (...args) => { calls.single.push(args); },
    appendChina: async (...args) => { calls.append.push(args); return { count: args[2] + args[3].length }; },
    finishChina: async (...args) => { calls.finish.push(args); return { id: 'CN-TEST' }; },
    cancelChina: async (...args) => { calls.cancel.push(args); },
    ...overrides
  });
  const click = regex => bot.press(bot.button(regex), buyer);
  const photo = i => bot.message(undefined, buyer, {
    photo: [{ file_id: 'p' + i, width: 10, height: 20 }],
    caption: 'https://item.taobao.com/item.htm?id=' + i
  });
  const start = async () => { await bot.say('/china', buyer); await click(/общий список/i); };
  return { ...bot, events: calls, click, photo, start };
}

test('China list accumulates many photos without throttling or duplicate items and sends one request', async () => {
  const f = chinaListFixture();
  await f.start();
  assert.match(f.last().text, /0/);
  const item = f.photo(0);
  await f.bot.handle(item);
  await f.bot.handle(item);
  const earlyFinish = f.button(/Посчитать всё/i);
  await Promise.all(Array.from({ length: 10 }, (_, i) => f.bot.handle(f.photo(i + 1))));
  assert.equal(f.events.single.length, 0);
  assert.equal(f.events.append.length, 11);
  const requestId = f.events.append[0][1];
  assert.match(requestId, /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/);
  for (const [i, [user, id, offset, items]] of f.events.append.entries()) {
    assert.equal(user.id, buyer);
    assert.equal(id, requestId);
    assert.equal(offset, i);
    assert.equal(items.length, 1);
    assert.equal(items[0].url, 'https://item.taobao.com/item.htm?id=' + i);
    assert.match(items[0].photo, /^\/media\//);
  }
  await f.press(earlyFinish, buyer);
  assert.equal(f.events.finish.length, 0);
  await f.say('/china', buyer);
  assert.match(f.last().text, /11/);
  await f.click(/Продолжить/i);
  const finish = f.button(/Посчитать всё/i);
  await f.press(finish, 987654);
  assert.equal(f.events.finish.length, 0);
  await Promise.all([f.press(finish, buyer), f.press(finish, buyer)]);
  assert.equal(f.events.finish.length, 1);
  assert.equal(f.events.finish[0][0].id, buyer);
  assert.deepEqual(f.events.finish[0].slice(1), [requestId, 11]);
  await f.bot.handle(f.photo(11));
  assert.equal(f.events.single.length, 1);
});

test('China list rejects malformed photos, protects a fresh list against old buttons, supports cancellation', async () => {
  const f = chinaListFixture();
  await f.start();
  await f.say(undefined, buyer, { photo: [{ file_id: 'bad' }], caption: 'Текст вместо ссылки' });
  assert.equal(f.files.length, 0);
  assert.equal(f.events.append.length, 0);
  await f.bot.handle(f.photo(0));
  const cancel = f.button(/Отменить список/i);
  await f.press(cancel, buyer);
  assert.equal(f.events.cancel.length, 1);
  assert.equal(f.events.cancel[0][1], f.events.append[0][1]);
  await f.start();
  await f.press(cancel, buyer);
  await f.bot.handle(f.photo(1));
  assert.equal(f.events.cancel.length, 1);
  assert.equal(f.events.append[1][2], 0);
  assert.notEqual(f.events.append[0][1], f.events.append[1][1]);
});

test('China list keeps prior progress on upload and finish failures', async () => {
  const offsets = [];
  let attempts = 0;
  const f = chinaListFixture({
    appendChina: async (_, id, offset) => {
      offsets.push(offset);
      if (offsets.length === 2) throw new Error(token);
      return { count: offset + 1 };
    },
    finishChina: async (_, id, count) => {
      attempts++;
      if (attempts === 1) throw new Error(token);
      assert.equal(count, 2);
    }
  });
  await f.start();
  for (let n = 0; n < 3; n++) await f.bot.handle(f.photo(n));
  assert.deepEqual(offsets, [0, 1, 1]);
  await f.click(/Посчитать всё/i);
  assert.match(f.last().text, /2/);
  await f.click(/Посчитать всё/i);
  assert.equal(attempts, 2);
  assert.equal(JSON.stringify(f.calls).includes(token), false);
});

test('large China requests send bounded summaries and deep link to the admin panel', async () => {
  const request = {
    id: 'CN-1234', userId: String(buyer), username: 'test_user', customerNo: 555, rate: 0.5,
    kg: 40, cny: 800, goods: 400, shipping: 800, total: 1200, status: 'estimated',
    items: Array.from({ length: 40 }, (_, i) => ({
      url: 'https://item.example.com/' + i + '/' + 'a'.repeat(1000),
      photo: 'https://photos.example.com/' + i,
      kg: 1, cny: 20
    }))
  };
  const f = fixture({ read: async () => ({ china: [request] }) });
  await f.bot.notifyChina(request);
  assert.equal(f.messages().length, 2);
  const adminMsg = f.messages().find(m => String(m.chat_id) === String(owner));
  assert.match(adminMsg.text, /40/);
  assert.match(adminMsg.text, /5\. 20 CNY/);
  assert.doesNotMatch(adminMsg.text, /6\. 20 CNY/);
  assert.match(adminMsg.text, /1200,00 BYN/);
  assert.ok(adminMsg.reply_markup.inline_keyboard.flat().some(b => b.web_app?.url.includes('admin=1')));
  await f.say('/orders', owner);
  await f.tap(/CN-1234/);
  assert.equal(f.messages().length, 4);
  assert.match(f.last().text, /1200,00 BYN/);
});

test('store navigation links to two wheels, giveaways, owner controls, orders and wallet', async () => {
  const f = fixture();
  await f.say('/start', buyer);
  for (const q of ['wheel', 'bonus', 'giveaways']) {
    assert.ok(f.buttons().some(b => b.web_app?.url === url + '/?' + q + '=1'));
  }
  assert.ok(f.buttons().some(b => b.style === 'primary'));
  assert.ok(f.last().entities.some(e => e.type === 'bold'));
  assert.doesNotMatch(JSON.stringify(f.last()), /rewardsAdmin/);
  await f.say('/admin');
  assert.match(JSON.stringify(f.buttons()), /rewardsAdmin=1/);
  await f.say('/orders', buyer);
  assert.match(JSON.stringify(f.buttons()), /orders=1/);
  await f.say('/wheel', buyer);
  assert.match(f.last().text, /недел/i);
  assert.match(f.last().text, /супер/i);
  await f.say('/giveaways', buyer);
  assert.match(JSON.stringify(f.buttons()), /giveaways=1/);
  assert.doesNotMatch(JSON.stringify(f.last()), /rewardsAdmin/);
});

test('referral code is read only from a valid private start command, share button uses this client number', async () => {
  const registrations = [];
  const f = fixture({
    getBotName: () => 'shopp66_bot',
    async registerUser(from, ref) { registrations.push([from.id, ref]); return { no: '10058' }; }
  });
  await f.say('/start ref_10001', buyer);
  await f.say('/start ref_10001/xx', buyer);
  await f.say('ref_10001', buyer);
  await f.say('/start ref_10001', buyer, { chat: { id: -22, type: 'group' } });
  await f.say('/bonus', buyer);
  assert.deepEqual(registrations.filter(x => !!x[1]), [[buyer, '10001']]);
  assert.match(f.last().text, /https:\/\/t.me\/shopp66_bot\?start=ref_10058/);
  assert.match(decodeURIComponent(f.buttons().find(b => b.url?.startsWith('https://t.me/share/url')).url), /ref_10058/);
});

test('perfume wizard skips size and color, keeps every photo, accepts image documents and removes the last photo', async () => {
  let index = 0;
  const f = fixture({ savePhoto: async () => '/media/' + (++index) });
  await f.say('/add');
  await f.say('Древесный аромат');
  await f.tap(/^Духи$/);
  await f.say('99.90');
  await f.say('15');
  for (let i=0;i<12;i++) {
    await f.say(undefined, owner, { photo: [{file_id: 'p' + i, width: 1200, height: 900}] });
  }
  assert.match(f.last().text, /12/);
  await f.say(undefined, owner, {document:{file_id:'bad',mime_type:'application/pdf'}});
  assert.equal(index,12);
  await f.say(undefined, owner, {document:{file_id:'d',mime_type:'image/png',file_size:11*1024*1024}});
  assert.equal(index,13);
  await f.tap(/Убрать последнее/);
  await f.tap(/Дальше/);
  await f.say('Мой бренд');
  assert.doesNotMatch(f.last().text, /размеры|цвета/i);
  assert.match(f.last().text, /объём|аромат/i);
  await f.tap(/Пропустить/);
  await f.say('50 мл, древесный');
  await f.say('5');
  await f.tap(/Опубликовать/);
  assert.equal(f.products[0].images.length,12);
  assert.equal(f.products[0].description, '50 мл, древесный');
  assert.equal(f.products[0].sizes, undefined);
  assert.equal(f.products[0].colors, undefined);
});

test('category specific prompts and shoe size options avoid irrelevant fields', async () => {
  for (const [section, sub, words] of [
    [/Обувь/, null, /размеры обуви/i], [/Техника/, null, /устройств|цвет/i],
    [/Одежда/, /Штаны/, /талии|W30/], [/Одежда/, /Куртки/, /куртки|пуховик/i],
    [/Одежда/, /Аксессуары/, /цвет/i]
  ]) {
    const f=fixture();
    await f.say('/add');await f.say('Тест');await f.tap(section);
    if(sub) await f.tap(sub);
    await f.say('100');await f.tap(/Пропустить/);await f.say('Бренд');
    assert.match(f.last().text,words);
  }
});

test('receipts show the chosen account, redeemed bonuses and gift and never reveal an unrelated account', async () => {
  const f=fixture({read:async()=>({payments:{card:'legacy',crypto:'old-crypto'}})});
  await f.bot.notifyOrder({...order,payment:'card',paymentLabel:'Банк Пример',paymentDetails:'ЕРИП тест',bonusSpent:5,giftDiscount:2, status:'new'});
  const msg=f.messages().find(m=>String(m.chat_id)===String(buyer));
  assert.match(msg.text,/Банк Пример/);assert.match(msg.text,/ЕРИП тест/);
  assert.match(msg.text,/бонус/i);assert.match(msg.text,/подар/i);
  assert.doesNotMatch(msg.text,/legacy|old-crypto/);
  assert.ok(msg.reply_markup.inline_keyboard.flat().some(b=>b.web_app?.url.includes('orders=1')));
});

test('China pending receipt asks the buyer to enter the price, links to the correct order and displays only selected network', async()=>{
  const f=fixture({read:async()=>({rates:{USD:3,RUB:28},payments:{crypto:'all networks'}})});
  const req={id:'CN-A1',userId:String(buyer),status:'pending',items:[{kg:.6,cny:null}],kg:.6,shipping:12,rate:.5,goods:null,total:null};
  await f.bot.notifyChina(req);
  const forUser=()=>f.messages().filter(m=>String(m.chat_id)===String(buyer)).at(-1);
  assert.match(forUser().text,/введите|укажите/i);
  assert.ok(forUser().reply_markup.inline_keyboard.flat().some(b=>b.web_app?.url===url+'/?orders=1&chinaId=CN-A1'));
  await f.bot.notifyQuote({...req,status:'confirmed',total:62,goods:50,cny:100,payment:'crypto',paymentLabel:'TestNet',paymentDetails:'wallet-example'});
  assert.match(forUser().text,/TestNet/);assert.match(forUser().text,/wallet-example/);assert.doesNotMatch(forUser().text,/all networks/);
});

test('cancellation and a pending cancellation have distinct receipts for owner and customer', async () => {
  const f = fixture();
  for (const pending of [true, false]) {
    const cancelled = { ...order, paid: pending, status: pending ? 'sent' : 'cancelled',
      cancelRequested: pending, cancelReason: 'Ошибка с размером', customerNo: 577 };
    await f.bot.notifyCancellation(cancelled);
    const latest = f.messages().slice(-2);
    const own = latest.find(m => String(m.chat_id) === String(owner));
    const customer = latest.find(m => String(m.chat_id) === String(buyer));
    for (const m of latest) {
      assert.match(m.text, pending ? /запрос на отмену/i : /заказ отменён/i);
      assert.match(m.text, /Ошибка с размером/);
      assert.ok(m.text.includes(order.id));
      assert.ok(!m.text.includes(order.phone));
    }
    assert.ok(own.reply_markup.inline_keyboard.flat().some(b => b.url === 'https://t.me/test_user'));
    assert.match(JSON.stringify(own), /admin=1/);
    assert.doesNotMatch(JSON.stringify(customer), /admin=1/);
    assert.match(JSON.stringify(customer), /orders=1/);
  }
});

test('photo album refreshes the same counter and buttons without losing files during edits', async () => {
  const sent = [];
  let messageId = 100;
  const f = fixture({
    async fetchImpl(target, init) {
      const method = target.split('/').pop();
      const payload = JSON.parse(init.body);
      if (method === 'answerCallbackQuery') return Response.json({ok:true,result:true});
      const result = { ...payload, message_id: payload.message_id || ++messageId };
      sent.push({ method, ...result });
      return Response.json({ok:true,result});
    }
  });
  const click = pattern => f.press(sent.at(-1).reply_markup.inline_keyboard.flat().find(b => pattern.test(b.text)).callback_data);
  await f.say('/add');
  await f.say('Тест');
  await click(/Обувь/);
  await f.say('90');
  for (let i=0; i<3; i++) {
    await f.say(undefined, owner, { media_group_id:'album-a', photo:[{ file_id:'p' + i, width:900, height:1200 }] });
  }
  assert.deepEqual(sent.slice(-3).map(m => m.method), ['sendMessage', 'editMessageText', 'editMessageText']);
  assert.equal(new Set(sent.slice(-3).map(m => m.message_id)).size, 1);
  assert.match(sent.at(-1).text, /фото · 3/);
  await click(/К проверке/);
  await click(/Опубликовать/);
  assert.equal(f.products[0].images.length, 3);
});

test('zero stock archived product is marked as hidden and an old share link cannot reopen it', async () => {
  const hidden = { id:'1a0ee884-b3c1-443b-a7cc-f128493b12ea', name:'Тест скрытый', active:true, stock:0, preorder:false };
  const f = fixture({read: async () => ({ products:[hidden] })});
  await f.say('/start p_' + hidden.id, buyer);
  assert.doesNotMatch(f.last().text, /Тест скрытый/);
  const a = fixture();
  await a.say('/add');
  await a.say('Тест');
  await a.tap(/Техника/);
  await a.say('50');
  for (let i=0; i<4; i++) await a.tap(/Пропустить/);
  await a.say('0');
  await a.tap(/Сохранить в архиве/);
  assert.equal(a.products[0].stock, 0);
  assert.match(a.last().text, /архиве/);
});

test('bonus and wheel summaries use customer balances and current owner settings', async () => {
  const state = {
    benefits: {
      accounts: { [buyer]: {funds: 340, credits: 3, coupons: []} }, refs:{ 123:String(buyer) },
      rules: { weekly:{enabled:false}, super:{enabled:true}, threshold:75, referralPercent:8 }
    }
  };
  const f = fixture({read:async () => state});
  await f.say('/bonus', buyer);
  assert.match(f.last().text, /3,40 BYN/);
  assert.match(f.last().text, /8%/);
  await f.say('/wheel', buyer);
  assert.match(f.last().text, /75,00 BYN/);
  assert.match(f.last().text, /приостановлено/i);
  assert.match(f.last().text, /попыток · 3/i);
  await f.say('/bonus', owner);
  assert.doesNotMatch(f.last().text, /3,40 BYN/);
});

test('a zero balance after paying with bonuses never requests a second payment', async () => {
  const f = fixture();
  await f.bot.notifyOrder({ ...order, payment:'card', paymentDetails:'do-not-show', total:0, bonusSpent:152.10 });
  const user = f.messages().find(m => String(m.chat_id) === String(buyer));
  assert.doesNotMatch(user.text, /do-not-show/);
  assert.match(user.text, /доплата не требуется/i);
});

test('China bot accepts link or photo or both; no variant fields are requested',async()=>{
 const f=chinaListFixture();
 await f.start();
 assert.doesNotMatch(f.last().text,/Количество:|Размер:|Цвет:|Комментарий:|вес/i);
 const photo=[{file_id:'p',width:10,height:20}];
 const caption='https://item.taobao.com/item.htm?id=1234';
 await f.say(undefined,buyer,{photo,caption:caption+'\nКоличество: 2'});
 await f.say(undefined,buyer,{photo,caption:caption+'\nРазмер: M'});
 assert.equal(f.events.append.length,0);
 await f.say(undefined,buyer,{photo,caption});
 assert.equal(f.events.append.length,1);
 const item=f.events.append[0][3][0];
 assert.deepEqual(Object.keys(item).sort(),['photo','url']);
 await f.say(caption,buyer);
 await f.say(undefined,buyer,{photo});
 assert.equal(f.events.append.length,3);
 assert.deepEqual(Object.keys(f.events.append[1][3][0]),['url']);
 assert.deepEqual(Object.keys(f.events.append[2][3][0]),['photo']);
});
test('price-only quote omits shipping and weight; unresolved price has dedicated entry button',async()=>{
 const f=fixture({read:async()=>({rates:{USD:3,RUB:28},payments:{}})});
 const req={id:'CN-PRICE',userId:String(buyer),status:'pending',pricingMode:'price-only',priceOnly:true,cny:null,goods:null,total:null,
   rate:.5,items:[{url:'https://example.com/item',cny:null,priceSource:'unknown'}]};
 await f.bot.notifyChina(req);
 const forUser=()=>f.messages().filter(m=>String(m.chat_id)===String(buyer)).at(-1);
 assert.match(forUser().text,/точную цифру в юанях/);
 assert.doesNotMatch(forUser().text,/(?:^|\s)вес(?:\s|$)|кг|комиссия|доставка/i);
 assert.ok(forUser().reply_markup.inline_keyboard.flat().some(b=>b.text.includes('Ввести точную цену')&&b.web_app?.url===url+'/?orders=1&chinaId=CN-PRICE'));
 await f.bot.notifyQuote({...req,status:'confirmed',cny:52,goods:26,total:26,items:[{...req.items[0],cny:52,priceSource:'customer'}]});
 assert.match(forUser().text,/26,00 BYN/);
 assert.doesNotMatch(forUser().text,/(?:^|\s)вес(?:\s|$)|кг|комиссия|доставка/i);
});

test('two administrators have management menus, receive support, and contacts include both', async()=>{
 const second=8302,f=fixture({additionalAdminIds:[String(second)],additionalContacts:['second_admin']});
 await f.bot.setup('test');
 assert.deepEqual(f.calls.filter(c=>c.method==='setMyCommands'&&c.scope).map(c=>String(c.scope.chat_id)).sort(),[String(owner),String(second)]);
 await f.say('/admin',second);assert.match(f.last().text,/Управление магазином/);
 await f.say('/admin',buyer);assert.match(f.last().text,/доступна администраторам/);
 await f.say('/contacts',buyer);assert.match(f.last().text,/@bananchick666/);assert.match(f.last().text,/@second_admin/);
 assert.ok(f.buttons().some(b=>b.url==='https://t.me/second_admin'));
 await f.bot.notifySupport({id:buyer},'Вопрос');
 assert.ok(f.messages().some(m=>String(m.chat_id)===String(owner)&&m.text.includes('Вопрос')));
 assert.ok(f.messages().some(m=>String(m.chat_id)===String(second)&&m.text.includes('Вопрос')));
});
test('native replies are scoped to each administrator chat even if message IDs collide',async()=>{
 const second=8302, customers=[5050,5051],out=[],counts={};
 const f=fixture({additionalAdminIds:[String(second)],fetchImpl:async(target,init)=>{
  const p=JSON.parse(init.body);const method=target.split('/').pop();
  const id=p.chat_id||0;const msg=counts[id]=(counts[id]||0)+1;
  out.push({...p,method,message_id:msg});
  return Response.json({ok:true,result:{message_id:msg}});
 }});
 await f.bot.notifySupport({id:customers[0]},'First');
 await f.say('/admin',second);
 await f.bot.notifySupport({id:customers[1]},'Second');
 await f.say('Reply one',second,{reply_to_message:{message_id:1}});
 assert.equal(out.some(m=>String(m.chat_id)===String(customers[0])&&m.text.includes('Reply one')),true);
 await f.say('Reply two',owner,{reply_to_message:{message_id:2}});
 assert.equal(out.some(m=>String(m.chat_id)===String(customers[1])&&m.text.includes('Reply two')),true);
});


test('private administrators have management permissions but no public contact or unsolicited admin alerts',async()=>{
 const second=8302,privateId=8303,f=fixture({additionalAdminIds:[String(second),String(privateId)],privateAdminIds:[String(privateId)],additionalContacts:['second_admin']});
 await f.bot.setup('test');
 assert.deepEqual(f.calls.filter(c=>c.method==='setMyCommands'&&c.scope).map(c=>String(c.scope.chat_id)).sort(),[String(owner),String(second),String(privateId)]);
 await f.say('/admin',privateId);assert.match(f.last().text,/Управление магазином/);
 await f.say('/add',privateId);assert.ok(f.last().text.includes('товар'));
 await f.say('/cancel',privateId);assert.match(f.last().text,/Диалог закрыт/);
 await f.say('/contacts',buyer);assert.match(f.last().text,/@bananchick666/);assert.match(f.last().text,/@second_admin/);
 assert.equal(JSON.stringify(f.last()).includes(String(privateId)),false);
 const count=f.messages().length;await f.bot.notifySupport({id:buyer},'Private role alert test');
 assert.deepEqual(f.messages().slice(count).map(m=>String(m.chat_id)).sort(),[String(owner),String(second)]);
 await f.say('/admin',buyer);assert.match(f.last().text,/доступна администраторам/);
});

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
  assert.deepEqual(global.commands.map(c => c.command).sort(), ['china', 'contacts', 'help', 'orders', 'start', 'support']);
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

test('China requests must combine a photo with a single link, and group input is refused', async () => {
  const submitted = [];
  const f = fixture({ submitChina: async (...args) => { submitted.push(args); return { id: 'CN-1' }; } });
  await f.say('/china', buyer);
  assert.match(f.last().text, /фото/i);
  const photo = [{ file_id: 'p', width: 10, height: 20 }];
  const link = 'https://item.taobao.com/item.htm?id=1234';
  await f.say(link, buyer);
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

test('China notifications include rates, approximate weight and private media links only for the owner', async () => {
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
    assert.match(msg.text, /1.5 кг/);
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

test('first initialization sets concise Russian profile descriptions once without changing the shop name', async () => {
  const state = { drafts: {} };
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
});

'use strict';

const { isIP } = require('node:net');
const sharp = require('sharp');

const SHIPPING_PER_KG = 20;
const PHOTO = /^\/media\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

function check(ok, message) {
  if (!ok) throw Object.assign(new Error(message), { status: 400 });
}

function number(value, max, places, label) {
  if (typeof value === 'string') {
    value = value.trim().replace(',', '.');
    check(/^\d+(?:\.\d+)?$/.test(value), label);
    value = Number(value);
  }
  check(Number.isFinite(value) && value > 0 && value <= max &&
    Number(value.toFixed(places)) === value, label);
  return value;
}

function inputs(items, rate) {
  check(Array.isArray(items) && items.length >= 1 && items.length <= 5,
    'Добавьте от 1 до 5 товаров. Для каждого нужны ссылка и фото.');
  rate = number(rate, 1000, 6, 'Проверьте курс юаня');
  const rows = items.map(item => {
    const link = typeof item?.url === 'string' ? item.url.trim() : '';
    check(link.length <= 2048 && /^https:\/\//i.test(link) && !/[\s\\]/.test(link) &&
      URL.canParse(link), 'Укажите ссылку HTTPS на товар');
    const url = new URL(link);
    const host = url.hostname.replace(/\.$/, '');
    // A link is a reference for the owner. Never request it, even for metadata.
    check(!url.username && !url.password && host.includes('.') && !isIP(host) &&
      !/\.(?:local|localhost|internal)$/i.test(host), 'Нужна публичная ссылка на товар');
    check(typeof item.photo === 'string' && PHOTO.test(item.photo), 'Прикрепите фото каждого товара');
    return { url: url.href, photo: item.photo };
  });
  return { rows, rate };
}

function totals(items, rate) {
  // Compute amounts in fen, grams and kopeks; round once for the whole shipment.
  const grams = items.reduce((sum, i) => sum + Math.round(i.kg * 1000), 0);
  const shipping = Math.round(grams * SHIPPING_PER_KG / 10);
  const fen = items.some(i => i.cny == null) ? null :
    items.reduce((sum, i) => sum + Math.round(i.cny * 100), 0);
  const goods = fen == null ? null : Number(
    (BigInt(fen) * BigInt(Math.round(rate * 1e6)) + 500000n) / 1000000n);
  return {
    items, rate, cny: fen == null ? null : fen / 100, kg: grams / 1000,
    goods: goods == null ? null : goods / 100, shipping: shipping / 100,
    total: goods == null ? null : (goods + shipping) / 100,
  };
}

// Prices/weights supplied by a browser are accepted only in the authenticated admin flow.
function quote(items, rate) {
  const validated = inputs(items, rate);
  const rows = validated.rows.map((item, index) => ({
    ...item, cny: number(items[index].cny, 1000000, 2, 'Проверьте цену в юанях'),
    kg: number(items[index].kg, 1000, 3, 'Проверьте вес в кг'),
  }));
  return totals(rows, validated.rate);
}

function estimateWeight(link, text) {
  // A printed weight is useful, but a capacity in GB or a size is not a weight.
  const weights = [...text.matchAll(/\b(\d{1,5}(?:[.,]\d{1,3})?)\s*(kg|grams?|g)\b/gi)];
  if (weights.length === 1) {
    const [, n, unit] = weights[0];
    const grams = Math.round(Number(n.replace(',', '.')) * (/^kg$/i.test(unit) ? 1000 : 1));
    if (grams >= 30 && grams <= 30000) return grams / 1000;
  }
  let path = new URL(link).pathname;
  try { path = decodeURIComponent(path); } catch { /* use the encoded slug */ }
  const clues = (path + ' ' + text).replaceAll('_', ' ');
  for (const [pattern, kg] of [
    [/\b(?:boots?|coats?|puffers?)\b|靴|羽绒服/i, 1.4],
    [/\b(?:shoes?|sneakers?|trainers?|jackets?)\b|鞋|夹克/i, 1.1],
    [/\b(?:hoodies?|sweatshirts?|sweaters?|jeans|trousers|backpacks?)\b|卫衣|牛仔裤|背包/i, 0.75],
    [/\b(?:perfume|fragrance|headphones?)\b|香水|头戴式耳机/i, 0.45],
    [/\b(?:shirts?|shorts|caps?|sandals?)\b|短袖|短裤|帽子/i, 0.3],
    [/\b(?:socks?|earbuds?|rings?|bracelets?|phone[ -]cases?)\b|袜子|手链|手机壳/i, 0.15],
  ]) if (pattern.test(clues)) return kg;
  return 0.5;
}

// Sparse layout preserves separated price labels on a screenshot. Require an
// explicit currency and check confidence for the actual price, not the whole page.
async function readPrice(tsv, png, engine, singleWordMode, isCancelled) {
  const lines = new Map();
  for (const row of tsv.split('\n')) {
    const cols = row.split('\t');
    if (cols[0] !== '5' || !cols[11]?.trim()) continue;
    const key = cols.slice(1, 5).join(':');
    if (!lines.has(key)) lines.set(key, []);
    const [left, top, width, height] = cols.slice(6, 10).map(Number);
    lines.get(key).push({
      text: cols[11].normalize('NFKC').trim(), score: Number(cols[10]),
      box: { left, top, width, height },
    });
  }
  let result = null;
  let labels = 0;
  for (const words of lines.values()) {
    const line = words.map(w => w.text).join(' ');
    const currency = /(?:CN)?¥|\b(?:CNY|RMB)(?![A-Z])|元/gi;
    const count = line.match(currency)?.length || 0;
    if (!count) continue;
    labels += count;
    if (labels > 1 || /\d\s*[-~–—至/]\s*\d/.test(line)) return null;
    const match = /(?<![A-Z\d.,])(?:(?:CN)?¥|CNY|RMB)\s*(\d{1,6}(?:[.,]\d{1,2})?)(?![\dA-Z.,%]|\s+[\d.,])/i.exec(line)
      || /(?<![A-Z\d.,])(\d{1,6}(?:[.,]\d{1,2})?)\s*(?:CNY|RMB|元)(?![A-Z\d])/i.exec(line);
    if (!match) return null;
    let offset = 0;
    const selected = [];
    for (const word of words) {
      const end = offset + word.text.length;
      if (end > match.index && offset < match.index + match[0].length) selected.push(word);
      offset = end + 1;
    }
    // Tesseract sometimes reports confidence 0 for both halves of a price
    // separated by a full-width yuan sign. Require independent confirmation
    // of both crops and an exact match, never substitute a guessed amount.
    if (selected.some(word => !(word.score >= 75))) {
      if (selected.length !== 2) return null;
      for (const word of selected) {
        const crop = await sharp(png).extract(word.box)
          .extend({ top: 12, bottom: 12, left: 12, right: 12, background: 'white' }).png().toBuffer();
        if (isCancelled()) return null;
        const { data } = await engine.recognize(crop, { tessedit_pageseg_mode: singleWordMode },
          { text: true, tsv: true });
        const scores = data.tsv.split('\n').filter(l => l.startsWith('5\t')).map(l => Number(l.split('\t')[10]));
        if (data.text.normalize('NFKC').trim() !== word.text || scores.length !== 1 ||
          !(scores[0] >= (/\d/.test(word.text) ? 85 : 60))) return null;
      }
    }
    const value = Number(match[1].replace(',', '.'));
    if (value > 0) result = value;
  }
  return result;
}

// One lazy WASM worker for the whole service, with bounded backlog and idle eviction.
// If it is busy or fails, preserve the request for manual pricing without guessing.
let worker, idleTimer, queue = Promise.resolve(), pending = 0;

async function closeWorker() {
  const old = worker;
  worker = null;
  await old?.terminate().catch(() => {});
}

async function recognize(buffer, deadline) {
  const remaining = deadline - Date.now();
  if (remaining <= 0) return null;
  clearTimeout(idleTimer);
  let timer, cancelled = false;
  const job = async () => {
    const { createWorker, OEM, PSM } = require('tesseract.js');
    const { langPath } = require('@tesseract.js-data/eng');
    if (!worker) {
      const next = await createWorker('eng', OEM.LSTM_ONLY, {
        langPath: langPath + '_best_int', cacheMethod: 'none', errorHandler: () => {},
      });
      if (cancelled) return next.terminate();
      worker = next;
      worker.worker.on('error', closeWorker);
      await worker.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT, user_defined_dpi: '300' });
    }
    worker.worker.ref();
    const png = await sharp(buffer, { limitInputPixels: 20000000 }).rotate()
      .resize({ width: 820, height: 1220, fit: 'inside', withoutEnlargement: true })
      .flatten({ background: 'white' }).greyscale().png().toBuffer();
    if (cancelled) return null;
    const { data } = await worker.recognize(png, {}, { text: true, tsv: true });
    const cny = await readPrice(data.tsv || '', png, worker, PSM.SINGLE_WORD, () => cancelled);
    return { text: data.text || '', cny };
  };
  try {
    return await Promise.race([
      job(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('OCR timeout')), Math.min(8000, remaining));
      }),
    ]);
  } catch {
    cancelled = true;
    await closeWorker();
    return null;
  } finally {
    clearTimeout(timer);
    worker?.worker.unref();
    idleTimer = setTimeout(closeWorker, 30000);
    idleTimer.unref();
  }
}

async function scan(buffer, deadline) {
  if (pending >= 3 || Date.now() >= deadline) return null;
  pending++;
  const current = queue.then(() => recognize(buffer, deadline));
  queue = current.catch(() => null);
  try { return await current; }
  finally { pending--; }
}

async function estimate(items, readPhoto, rate) {
  const validated = inputs(items, rate);
  const deadline = Date.now() + 15000;
  for (const item of validated.rows) {
    const image = await readPhoto(item.photo);
    check(Buffer.isBuffer(image) && image.length > 0, 'Фото не найдено. Загрузите изображение заново.');
    const result = await scan(image, deadline);
    item.cny = result?.cny ?? null;
    item.kg = estimateWeight(item.url, result?.text || '');
  }
  return totals(validated.rows, validated.rate);
}

module.exports = { estimate, quote };

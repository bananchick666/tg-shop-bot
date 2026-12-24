'use strict';
const { upsertProduct } = require('./shop');

// The listing sizes refer to one garment, even when two size labels were selected.
// Keep the tag size visible where it differs from the seller's fit estimate.
const listings = [
  {
    listing: '1088827408', photos: 1, subcategory: 'pants', brand: 'MOONINTROLL',
    name: 'Прямые мужские джинсы', price: 60, sizes: ['S–M'], colors: ['Чёрный'],
    description: 'Б/у, отличное состояние. Прямой крой.\nШирина пояса 41 см, ширина штанины у бедра 31 см, по низу 23 см. Длина 98 см.',
  },
  {
    listing: '1088825959', photos: 1, subcategory: 'pants', brand: 'WORKER',
    name: 'Мужские джинсы', price: 40, sizes: ['M–L'], colors: ['Чёрный'],
    description: 'Б/у, хорошее состояние.\nШирина пояса 41–45 см, ширина штанины у бедра 33 см, по низу 28 см. Длина 102 см.',
  },
  {
    listing: '1084087444', photos: 3, subcategory: 'accessories', brand: 'Supreme',
    name: 'Сумка через плечо (реплика)', price: 40, sizes: [], colors: ['Чёрный'],
    description: 'Реплика Supreme. Б/у, состояние 10/10. Сумка унисекс со съёмным ремнём и наружным карманом.',
  },
  {
    listing: '1088827874', photos: 1, subcategory: 'pants', brand: '',
    name: 'Женские джинсы клёш', price: 60, sizes: ['XS–S'], colors: ['Чёрный'],
    description: 'Б/у, отличное состояние.\nШирина пояса 35 см, ширина штанины у бедра 23 см, по низу 22 см. Длина 109 см.',
  },
  {
    listing: '1084574394', photos: 3, subcategory: 'hoodies', brand: 'DEFEND PARIS',
    name: 'Камуфляжный свитшот', price: 40, sizes: ['M–L (бирка XL)'], colors: ['Серый'],
    description: 'Б/у, состояние 8/10. Свитшот унисекс с камуфляжным принтом.\nВ объявлении указан размер M–L, на бирке XL. Перед заказом уточните замеры в поддержке.',
  },
  {
    listing: '1098172854', photos: 5, subcategory: 't-shirts', brand: 'adidas',
    name: 'Футболка с принтом на спине', price: 40, sizes: ['L–XL (бирка M)'], colors: ['Бежевый'],
    description: 'Б/у, состояние 10/10. Хлопковая футболка унисекс свободного кроя Loose Fit.\nВ объявлении указан размер L–XL, на бирке M. Перед заказом уточните замеры в поддержке.',
  },
];

function correctScent(state) {
  const product = state.products.find(p => p.category === 'perfume' && p.brand === 'AREON' &&
    p.name === 'Ароматизатор в машину' && p.colors?.includes('Cocounat'));
  if (!product) return;
  product.colors = [...new Set(product.colors.map(value => value === 'Cocounat' ? 'Coconut' : value))];
  for (const client of state.clients || []) {
    for (const item of client.cart || []) {
      if (item.id === product.id && item.color === 'Cocounat') item.color = 'Coconut';
    }
  }
}

function importCatalog(db) {
  return db.transact(state => {
    state.migrations ??= {};
    if (state.migrations.kufarSixV1) return 0;
    correctScent(state);
    const socks=state.products.find(p=>p.category==='clothes' && p.subcategory==='accessories' &&
      p.brand==='Nike' && p.name==='Носки nike elite');
    if(socks) Object.assign(socks,{name:'Носки Nike Elite',subcategory:'socks'});
    // upsertProduct inserts at the front. Preserve the requested listing order.
    for (const { listing, photos, ...data } of listings.toReversed()) {
      const images = Array.from({ length: photos }, (_, i) => '/assets/catalog/' + listing + '-' + i + '.webp');
      upsertProduct(state, { ...data, category: 'clothes', images, active: true, preorder: false, stock: 1 });
    }
    state.migrations.kufarSixV1 = true;
    return listings.length;
  });
}

module.exports = { importCatalog };

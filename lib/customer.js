'use strict';

const {randomUUID}=require('node:crypto');
const opts=require('./options');
const check=(condition,message,status=400)=>{if(!condition)throw Object.assign(Error(message),{status,public:true})};
const fulfilled=order=>order.status==='completed'&&(order.paid===true||order.total===0);

// A particular catalog product, not a title or variant supplied by a browser.
// Historic order-wide reviews intentionally have no product association.
function reviewItems(s,order){
  const found=new Map();
  for(const item of order.items||[]){
    if(!item.id||found.has(item.id))continue;
    const historical=order.source!=='china'?item.productImage||'':'';
    const current=order.source!=='china'&&!historical?s.products.find(p=>p.id===item.id):null;
    const fallback=current?.images?.[0]||'';
    found.set(item.id,{id:item.id,name:item.name,photo:historical||fallback,category:item.productCategory||current?.category||'',photoCurrent:!!fallback});
  }
  return [...found.values()];
}
function reviewChoices(s,order){
  if(!fulfilled(order))return [];
  return reviewItems(s,order).map(item=>({...item,reviewed:s.reviews.some(r=>r.orderId===order.id&&r.productId===item.id)}));
}
function createReview(s,client,body,message,now=new Date().toISOString()){
 const {orderId,productId,rating,text}=body||{};
 const order=s.orders.find(o=>o.id===orderId&&o.userId===client.id&&fulfilled(o));
 check(order,'Отзыв доступен после завершения оплаченного заказа',409);
 const choices=reviewItems(s,order);
 // Preserve compatibility with a previously-open form if it had precisely one product.
 const item=productId===undefined&&choices.length===1?choices[0]:choices.find(i=>i.id===productId);
 check(item,'Выберите товар из заказа',409);
 check(!s.reviews.some(r=>r.orderId===order.id&&r.productId===item.id),'Вы уже оставили отзыв на этот товар в заказе',409);
 check(Number.isInteger(rating)&&rating>=1&&rating<=5,'Выберите оценку');
 const review={id:randomUUID(),orderId,userId:client.id,customerNo:client.no,name:client.firstName||'Покупатель',rating,text:message(text),createdAt:now,approved:false,
   productId:item.id,productName:item.name,productImage:item.photo,productImageCurrent:item.photoCurrent,productCategory:item.category,source:order.source==='china'?'china':'catalog'};
 s.reviews.unshift(review);
 return review;
}
function publicReviews(s){
  return s.reviews.filter(r=>r.approved).map(({name,rating,text,createdAt,productId,productName,productImage,productImageCurrent,productCategory,source})=>{
    if(!productId)return {name,rating,text,createdAt};
    if(source==='china'||String(productId).startsWith('china:'))return {name,rating,text,createdAt,productName};
    return {name,rating,text,createdAt,productId,productName,productImage,productImageCurrent,productCategory};
  });
}
function catalog(s){
  const stats=new Map();
  function get(id){
    if(!stats.has(id))stats.set(id,{salesCount:0,reviewCount:0,ratingSum:0});
    return stats.get(id);
  }
  for(const o of s.orders){
    if(o.source==='china'||!fulfilled(o))continue;
    for(const i of o.items||[]){if(i.id&&Number.isInteger(i.qty)&&i.qty>0)get(i.id).salesCount+=i.qty}
  }
  for(const r of s.reviews){
    if(!r.approved||!r.productId)continue;
    const a=get(r.productId);a.reviewCount++;a.ratingSum+=r.rating;
  }
  return s.products.filter(opts.visible).map(p=>{
    const a=stats.get(p.id)||{salesCount:0,reviewCount:0,ratingSum:0};
    const view=Object.fromEntries(['id','category','subcategory','name','brand','description','price','sizes','colors','images','active','preorder','stock','samplePrice','sizeChart'].filter(key=>p[key]!==undefined).map(key=>[key,p[key]]));
    if(Array.isArray(p.variantStock))view.variantStock=p.variantStock.map(({size,color,stock})=>({size,color,stock}));
    return {...view,salesCount:a.salesCount,reviewCount:a.reviewCount,rating:a.reviewCount?Math.round(a.ratingSum/a.reviewCount*10)/10:null};
  });
}
function saveAddress(client,body,shop){
  if(body===null){delete client.deliveryAddress;return null}
  check(body&&typeof body==='object'&&!Array.isArray(body),'Укажите адрес доставки');
  const {delivery,...address}=shop.deliveryFields({...body,delivery:'delivery'});
  return client.deliveryAddress=address;
}
function rememberAddress(client,body,order,shop){
 if(body?.saveAddress===true&&order.delivery==='delivery')saveAddress(client,order,shop);
}
function repeatOrder(s,client,body,shop){
 const order=s.orders.find(o=>o.id===body.orderId&&o.userId===client.id&&o.source!=='china');
 check(order,'Заказ не найден',404);
 const cart=structuredClone(client.cart||[]);
 let added=0,unavailable=0;
 for(const i of order.items){
   if(!Number.isInteger(i.qty)||i.qty<=0)continue;
   const p=s.products.find(p=>p.id===i.id&&opts.visible(p));
   const size=i.size||'',color=i.color||'',sample=i.sample===true;
   if(!p||!(p.sizes?.length?p.sizes.includes(size):!size)||!(p.colors?.length?p.colors.includes(color):!color)||(sample&&!(p.category==='perfume'&&p.samplePrice))){
     unavailable+=i.qty;continue;
   }
   if(Array.isArray(p.variantStock)&&!p.variantStock.some(v=>(v.size||'')===size&&(v.color||'')===color)){unavailable+=i.qty;continue}
   const index=cart.findIndex(x=>x.id===p.id&&(x.size||'')===size&&(x.color||'')===color&&!!x.sample===sample);
   if(index<0&&cart.length>=30){unavailable+=i.qty;continue}
   const stock=shop.stockFor?shop.stockFor(p,size,color):p.stock;
   const used=cart.filter(x=>x.id===p.id&&(!Array.isArray(p.variantStock)||((x.size||'')===size&&(x.color||'')===color))).reduce((sum,x)=>sum+x.qty,0);
   const capacity=stock==null||(stock===0&&p.preorder)?99:Math.max(0,stock-used);
   const quantity=Math.min(i.qty,99-(index<0?0:cart[index].qty),capacity);
   if(quantity>0){
     if(index<0)cart.push({id:p.id,size,color,sample,qty:quantity});
     else cart[index].qty+=quantity;
     added+=quantity;
   }
   unavailable+=i.qty-quantity;
 }
 client.cart=cart;
 return {cart,added,unavailable};
}
module.exports={reviewChoices,createReview,publicReviews,catalog,saveAddress,rememberAddress,repeatOrder};

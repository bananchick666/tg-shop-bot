'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const sh=require('../lib/shop');
const opts=require('../lib/options');
test('checkout uses private bank settings, never takes payment instructions from the customer',()=>{
 const s=sh.initialState();
 const product=sh.upsertProduct(s,{name:'AA',category:'tech',price:25,stock:1,images:Array.from({length:31},(_,i)=>'https://example.com/'+i+'.jpg')});
 assert.equal(product.images.length,31);
 sh.updateSettings(s,{paymentOptions:{card:[{label:'Банк',details:'реквизиты'}],crypto:[{label:'USDT TON',details:'адрес'}]}});
 const pub=opts.publicOptions(s);assert.equal(pub.card[0].details,undefined);
 const body={items:[{id:product.id}],requestId:'company-123',payment:'card',paymentDetails:'подмена',delivery:'pickup'};
 assert.throws(()=>sh.checkout(s,body,{id:5}));
 const order=sh.checkout(s,{...body,paymentOption:pub.card[0].id},{id:5}).order;
 assert.equal(order.paymentDetails,'реквизиты');assert.equal(order.paymentLabel,'Банк');
 assert.equal(opts.visible(product),false);
 assert.throws(()=>opts.customerCancel(s,{id:4},order.id,{}));
 assert.throws(()=>opts.customerCancel(s,{id:5},order.id,{confirmed:false}));
 opts.customerCancel(s,{id:5},order.id,{confirmed:true,reason:'Передумал'});
 assert.equal(order.status,'cancelled');assert.equal(product.stock,1);assert.equal(opts.visible(product),true);
 assert.throws(()=>opts.customerCancel(s,{id:5},order.id,{confirmed:true}));
 assert.equal(product.stock,1);
});
test('paid orders request cancellation, owner removal needs confirmation',()=>{
 const s=sh.initialState();s.orders=[{userId:'5',id:'order123',requestId:'request-01',paid:true,status:'confirmed',items:[]}];
 opts.customerCancel(s,{id:5},'order123',{confirmed:true});
 assert.equal(s.orders[0].status,'confirmed');assert.ok(s.orders[0].cancelRequested);
 assert.throws(()=>opts.erase(s,'orders','order123',false));
 opts.erase(s,'orders','order123',true);assert.equal(s.orders.length,0);
});


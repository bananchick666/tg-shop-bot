'use strict';
// Local CPU image classification, used only when OCR and product metadata cannot
// identify a type. The only network requests are for fixed public model weights;
// no customer photo or product URL is transmitted to the model provider.
const {createHash}=require('node:crypto');
const fs=require('node:fs/promises');
const path=require('node:path');
const sharp=require('sharp');
const BASE='https://storage.googleapis.com/tfjs-models/savedmodel/mobilenet_v2_1.0_224/';
const FILES={
 'model.json':[112708,'12e180771864a87473ae06988b8564d9fd077b11c1854030e90509917203cf6f'],
 'group1-shard1of4':[4194304,'b837ab72b76b59e217750e0afed94b8f877fce7fff71b8d9cead71fc11612d8c'],
 'group1-shard2of4':[4194304,'4b9b02a59ecfea1a698a576f1400e876170ef78abe0e06b16195ebfe2983f6d5'],
 'group1-shard3of4':[4194304,'fab6533531d17b78ad67223c82d9a452263ccc4d309a20db91a5de3714aa6a00'],
 'group1-shard4of4':[1402028,'617fd3639ac5cfb94a971bef032fcdfa7690816d524117f54a9cc693d0b2c5f4'],
};
const groups=[
 ['underwear',/^(?:bikini|maillot|swimming trunks|sock)/i],
 ['shoes',/^(?:running shoe|loafer|sandal|clog|cowboy boot|boot)/i],
 ['hoodie',/^(?:sweatshirt|jean|cardigan)/i],
 ['outerwear',/^(?:fur coat|trench coat|parka|coat)/i],
 ['light',/^(?:jersey|miniskirt|gown|overskirt|sarong|polo shirt)/i],
 ['bag',/^(?:backpack|purse|mailbag|suitcase|wallet|handbag)/i],
 ['perfume',/^perfume/i],
 ['tech',/^(?:cellular telephone|laptop|notebook|computer keyboard|loudspeaker|desktop computer|monitor|iPod|headphone)/i],
 ['small',/^(?:sunglass|sunglasses|necklace|bracelet|watch|safety pin|bow tie)/i],
];
function chooseKind(predictions){
 const scores=new Map();
 for(const {className,probability} of predictions){
  const found=groups.find(([,pattern])=>pattern.test(className||''));
  if(found)scores.set(found[0],(scores.get(found[0])||0)+probability);
 }
 const top=[...scores].sort((a,b)=>b[1]-a[1]);
 // Never convert a low-confidence guess into an asserted package weight.
 if(!top.length||top[0][1]<0.60||top[0][1]-(top[1]?.[1]||0)<0.30)return null;
 return top[0][0];
}
let loading,failedAt=0,running=false,model;
async function modelFile(name,dir){
 const expected=FILES[name];if(!expected)throw Error('Unknown vision model file');
 let b;
 if(dir)b=await fs.readFile(path.join(dir,name));
 else{
  const response=await fetch(BASE+name,{signal:AbortSignal.timeout(18000),redirect:'error'});
  if(!response.ok||Number(response.headers.get('content-length'))>expected[0])throw Error('Vision model unavailable');
  const chunks=[];let n=0;
  for await(const part of response.body){n+=part.byteLength;if(n>expected[0])throw Error('Vision file too large');chunks.push(part)}
  b=Buffer.concat(chunks);
 }
 if(b.length!==expected[0]||createHash('sha256').update(b).digest('hex')!==expected[1])throw Error('Vision model checksum');
 return b;
}
async function loadModel(dir){
 if(model)return model;
 if(failedAt&&Date.now()-failedAt<600000)return null;
 if(!loading)loading=(async()=>{
  const tf=require('@tensorflow/tfjs-core');require('@tensorflow/tfjs-backend-cpu');
  const converter=require('@tensorflow/tfjs-converter');
  const labels=require('@tensorflow-models/mobilenet/dist/imagenet_classes').IMAGENET_CLASSES;
  const [json,...weights]=await Promise.all(Object.keys(FILES).map(name=>modelFile(name,dir)));
  const info=JSON.parse(json),data=Buffer.concat(weights);
  await tf.setBackend('cpu');await tf.ready();
  const graph=await converter.loadGraphModel(tf.io.fromMemory({
   modelTopology:info.modelTopology,weightSpecs:info.weightsManifest.flatMap(g=>g.weights),
   weightData:data.buffer.slice(data.byteOffset,data.byteOffset+data.byteLength),
  }));
  model={tf,graph,labels};return model;
 })().catch(()=>{failedAt=Date.now();return null}).finally(()=>{loading=null});
 return loading;
}
async function classifyProduct(buffer,{modelDir,timeout=14000}={}){
 if(running||process.memoryUsage().rss>335*1024*1024)return null;
 running=true;
 let timer;
 try{
  const session=await Promise.race([loadModel(modelDir),new Promise(resolve=>{timer=setTimeout(()=>resolve(null),timeout)})]);
  if(!session)return null;
  const {tf,graph,labels}=session;
  const raw=await sharp(buffer,{limitInputPixels:100000000}).rotate().resize(224,224,{fit:'contain',background:'white'}).flatten({background:'white'}).toColourspace('srgb').removeAlpha().raw().toBuffer();
  const output=tf.tidy(()=>{
   const input=tf.div(tf.tensor4d(raw,[1,224,224,3]),255);
   return tf.softmax(tf.slice(graph.predict(input),[0,1],[-1,1000]));
  });
  let values;
  try{values=await output.data()}finally{output.dispose()}
  const ranked=Array.from(values,(probability,i)=>({className:labels[i],probability})).sort((a,b)=>b.probability-a.probability);
  return chooseKind(ranked.slice(0,8));
 }catch{return null}
 finally{clearTimeout(timer);running=false}
}
module.exports={classifyProduct,chooseKind};

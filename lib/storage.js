'use strict';
const {createHash, randomBytes, randomUUID, createCipheriv, createDecipheriv}=require('node:crypto');
const {promisify}=require('node:util');
const {gzip,gunzip}=require('node:zlib');
const zip=promisify(gzip), unzip=promisify(gunzip);
const hash=s=>createHash('sha256').update(s).digest();
function encrypt(key,bytes,id){
  const iv=randomBytes(12),enc=createCipheriv('aes-256-gcm',key,iv);
  enc.setAAD(Buffer.from(id));
  const data=Buffer.concat([enc.update(bytes),enc.final()]);
  return Buffer.concat([iv,enc.getAuthTag(),data]).toString('base64');
}
function decrypt(key,payload,id){
  const b=Buffer.from(payload,'base64');
  if(b.length<28)throw Error('Invalid encrypted payload');
  const dec=createDecipheriv('aes-256-gcm',key,b.subarray(0,12));
  dec.setAAD(Buffer.from(id));dec.setAuthTag(b.subarray(12,28));
  return Buffer.concat([dec.update(b.subarray(28)),dec.final()]);
}
const BACKUP_AAD='shop-backup-v1';
const UUID=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
function mediaReferences(value,ids=new Set()){
  if(typeof value==='string'){
    const exact=value.match(/^\/media\/([0-9a-f-]{36})(?:\?|$)/i);
    if(exact&&UUID.test(exact[1]))ids.add(exact[1]);
  }else if(Array.isArray(value))for(const item of value)mediaReferences(item,ids);
  else if(value&&typeof value==='object')for(const v of Object.values(value))mediaReferences(v,ids);
  return ids;
}
async function restoreIsolated(archive,key){
  if(!/^[a-f0-9]{64}$/.test(key||''))throw Error('Backup key required');
  const encryptionKey=hash('storage:'+key);
  const open=(payload,id)=>decrypt(encryptionKey,payload,id);
  const bundle=JSON.parse((await unzip(open(Buffer.from(archive).toString('utf8').trim(),BACKUP_AAD))).toString());
  if(bundle?.format!==1||!Number.isSafeInteger(bundle.version)||bundle.version<0||!Array.isArray(bundle.media))throw Error('Invalid backup format');
  const snapshot=JSON.parse((await unzip(open(bundle.payload,'state:'+bundle.version))).toString());
  if(!snapshot||typeof snapshot!=='object'||Array.isArray(snapshot))throw Error('Invalid backup state');
  const media=new Map();
  for(const entry of bundle.media){
    if(!UUID.test(entry.id)||media.has(entry.id))throw Error('Invalid backup media index');
    const data=open(entry.payload,entry.id),cut=data.indexOf(10);
    if(cut<0||cut>80||!data.subarray(cut+1).length)throw Error('Invalid backup media');
    media.set(entry.id,{owner:data.subarray(0,cut).toString(),bytes:data.subarray(cut+1)});
  }
  for(const ref of mediaReferences(snapshot))if(!media.has(ref))throw Error('Backup references missing media');
  // Isolated reader, never writes to the original database.
  return {version:bundle.version,createdAt:bundle.createdAt,mediaCount:media.size,
    read:async()=>structuredClone(snapshot),get:async id=>{const file=media.get(id);return file?{owner:file.owner,bytes:Buffer.from(file.bytes)}:null}};
}
async function verifyBackup(archive,key){
  const store=await restoreIsolated(archive,key);
  const state=await store.read();
  return {ok:true,version:store.version,createdAt:store.createdAt,mediaCount:store.mediaCount,
    products:state.products?.length??0,orders:state.orders?.length??0};
}
function makeStore({init,production=false,url,publishable,key,fetchImpl=fetch}){
  if ((production || url || key || publishable) && !(url && publishable && /^[a-f0-9]{64}$/.test(key||'')))
    throw Error('Storage configuration incomplete');
  const media=new Map(), encryptionKey=hash('storage:'+key);
  let snapshot, version=-1, lastCheck=0, queue=Promise.resolve();
  const seal=(bytes,id)=>encrypt(encryptionKey,bytes,id),open=(payload,id)=>decrypt(encryptionKey,payload,id);
  async function rest(path,method='GET',body){
    const res=await fetchImpl(url+'/rest/v1/'+path,{method,signal:AbortSignal.timeout(12000),
      headers:{apikey:publishable,'x-shop-key':hash('access:'+key).toString('hex'),
        'Content-Type':'application/json',Prefer:'return=representation','Cache-Control':'no-store'},
      body:body?JSON.stringify(body):undefined});
    if(!res.ok){
      const e=new Error('Storage HTTP '+res.status);e.conflict=res.status===409;throw e;
    }
    return res.json();
  }
  const encode=async (state,v)=>seal(await zip(JSON.stringify(state)),'state:'+v);
  async function load(force=false){
    if(!url){snapshot??=init();return}
    if(!force && snapshot && Date.now()-lastCheck<5000) return;
    if(snapshot && !force){
      const v=await rest('shop_state?id=eq.1&select=version');
      if(v[0]?.version===version){lastCheck=Date.now();return}
    }
    const row=(await rest('shop_state?id=eq.1&select=payload,version'))[0];
    if(!row){
      if(snapshot)throw Error('Missing shop record');
      const s=init();
      try{
        const result=await rest('shop_state?select=version','POST',{id:1,version:0,payload:await encode(s,0)});
        if(result[0]?.version!==0)throw Error('Storage not writable');
        snapshot=s;version=0;
      }catch(e){if(e.conflict)return load(true);throw e}
    }else{
      snapshot=JSON.parse((await unzip(open(row.payload,'state:'+row.version))).toString());
      version=row.version;
    }
    lastCheck=Date.now();
  }
  function serialize(job){
    const result=queue.then(job);queue=result.catch(()=>{});return result;
  }
  const read=()=>serialize(async()=>{await load();return structuredClone(snapshot)});
  // Callbacks must be side-effect free: a concurrent deploy may win a compare-and-swap.
  function transact(fn){
    return serialize(async()=>{
      await load();
      for(let attempt=0;attempt<4;attempt++){
        const next=structuredClone(snapshot), value=await fn(next);
        if(JSON.stringify(next)===JSON.stringify(snapshot))return value;
        if(url){
          const rows=await rest('shop_state?id=eq.1&version=eq.'+version+'&select=version','PATCH',
            {version:version+1,payload:await encode(next,version+1),updated_at:new Date().toISOString()});
          if(!rows.length){await load(true);continue}
        }
        version++;snapshot=next;lastCheck=Date.now();
        return structuredClone(value);
      }
      throw Error('Storage contention');
    });
  }
  async function put(bytes,owner=''){
    const id=randomUUID(), payload=seal(Buffer.concat([Buffer.from(String(owner)+'\n'),bytes]),id);
    if(url)await rest('shop_media?select=id','POST',{id,payload});
    else media.set(id,payload);
    return id;
  }
  async function get(id){
    if(typeof id!=='string'||!UUID.test(id))return null;
    id=id.toLowerCase();
    const payload=url?(await rest('shop_media?id=eq.'+id+'&select=payload'))[0]?.payload:media.get(id);
    if(!payload)return null;
    const bytes=open(payload,id), cut=bytes.indexOf(10);
    if(cut<0||cut>80||cut===bytes.length-1)throw Error('Invalid media payload');
    return {owner:bytes.subarray(0,cut).toString(),bytes:bytes.subarray(cut+1)};
  }
  async function exportBackup({maxBytes=Infinity}={}){
    if(!/^[a-f0-9]{64}$/.test(key||''))throw Error('Configured backup key required');
    // Capture one immutable state version first. Media are immutable and append-only.
    // Keyset paging avoids skipping earlier rows when new media are uploaded.
    return serialize(async()=>{
      const row=(await rest('shop_state?id=eq.1&select=payload,version'))[0];
      if(!row||!Number.isSafeInteger(row.version)||row.version<0)throw Error('Missing shop record');
      const bundle={format:1,version:row.version,createdAt:new Date().toISOString(),payload:row.payload,media:[]};
      let bytes=Buffer.byteLength(bundle.payload);
      for(let cursor='';;){
        const rows=await rest('shop_media?select=id,payload&order=id.asc&limit=100'+(cursor?'&id=gt.'+cursor:''));
        if(!Array.isArray(rows)||rows.some(row=>!UUID.test(row.id)||(cursor&&row.id<=cursor)))throw Error('Invalid backup media page');
        bytes+=rows.reduce((sum,r)=>sum+Buffer.byteLength(r.payload),0);
        if(bytes>maxBytes)throw Object.assign(Error('Копия слишком большая для загрузки через приложение. Используйте команду резервного копирования.'),{status:413});
        bundle.media.push(...rows);
        if(rows.length<100)break;
        cursor=rows.at(-1).id;
      }
      const archive=Buffer.from(seal(await zip(JSON.stringify(bundle)),BACKUP_AAD));
      await verifyBackup(archive,key);
      return archive;
    });
  }
  return {read,transact,put,get,exportBackup,remote:!!url};
}
module.exports={makeStore,verifyBackup,restoreIsolated};

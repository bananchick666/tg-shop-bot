'use strict';
const {createHash, randomBytes, randomUUID, createCipheriv, createDecipheriv}=require('node:crypto');
const {promisify}=require('node:util');
const {gzip,gunzip}=require('node:zlib');
const zip=promisify(gzip), unzip=promisify(gunzip);
const hash=s=>createHash('sha256').update(s).digest();
function makeStore({init,production=false,url,publishable,key,fetchImpl=fetch}){
  if ((production || url || key || publishable) && !(url && publishable && /^[a-f0-9]{64}$/.test(key||'')))
    throw Error('Storage configuration incomplete');
  const media=new Map(), encryptionKey=hash('storage:'+key);
  let snapshot, version=-1, lastCheck=0, queue=Promise.resolve();
  function seal(bytes,id){
    const iv=randomBytes(12), enc=createCipheriv('aes-256-gcm',encryptionKey,iv);
    enc.setAAD(Buffer.from(id));
    const data=Buffer.concat([enc.update(bytes),enc.final()]);
    return Buffer.concat([iv,enc.getAuthTag(),data]).toString('base64');
  }
  function open(payload,id){
    const b=Buffer.from(payload,'base64'), dec=createDecipheriv('aes-256-gcm',encryptionKey,b.subarray(0,12));
    dec.setAAD(Buffer.from(id)); dec.setAuthTag(b.subarray(12,28));
    return Buffer.concat([dec.update(b.subarray(28)),dec.final()]);
  }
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
    if(!/^[a-f0-9-]{36}$/.test(id))return null;
    const payload=url?(await rest('shop_media?id=eq.'+id+'&select=payload'))[0]?.payload:media.get(id);
    if(!payload)return null;
    const bytes=open(payload,id), cut=bytes.indexOf(10);
    return {owner:bytes.subarray(0,cut).toString(),bytes:bytes.subarray(cut+1)};
  }
  return {read,transact,put,get,remote:!!url};
}
module.exports={makeStore};

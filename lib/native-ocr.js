'use strict';
// Trusted local Tesseract CLI, one process at a time (the caller's OCR queue).
// The customer image stays in memory and travels only over a local stdin pipe.
const fs=require('node:fs/promises');
const {existsSync}=require('node:fs');
const {spawn,execFile}=require('node:child_process');
const {promisify}=require('node:util');
const {gunzip}=require('node:zlib');
const path=require('node:path');
const os=require('node:os');
const unzip=promisify(gunzip),run=promisify(execFile);
const root=path.join(__dirname,'..','.native-ocr','root');
let selected,languageData;
function nativeText(tsv){
 const lines=new Map(),scores=[];
 for(const raw of tsv.split('\n')){
  const row=raw.split('\t');
  if(row[0]!=='5'||!row[11]?.trim())continue;
  const key=row.slice(1,5).join(':');
  if(!lines.has(key))lines.set(key,[]);
  lines.get(key).push(row.slice(11).join('\t'));
  const conf=Number(row[10]);if(Number.isFinite(conf)&&conf>=0)scores.push(conf);
 }
 return {text:[...lines.values()].map(v=>v.join(' ')).join('\n'),tsv,
  confidence:scores.length?scores.reduce((sum,n)=>sum+n,0)/scores.length:0};
}
async function binary(){
 if(!selected)selected=(async()=>{
  const bundled=path.join(root,'usr','bin','tesseract');
  const choices=[...(existsSync(bundled)?[bundled]:[]),'tesseract'];
  for(const executable of choices){
   const env={PATH:process.env.PATH||'/usr/local/bin:/usr/bin:/bin',LANG:'C.UTF-8',LC_ALL:'C.UTF-8',OMP_THREAD_LIMIT:'1',OMP_NUM_THREADS:'1'};
   if(executable===bundled)env.LD_LIBRARY_PATH=path.join(root,'usr','lib','x86_64-linux-gnu')
    ;
   try{
    const {stdout}=await run(executable,['--version'],{env,timeout:5000,maxBuffer:16384});
    if(!/^tesseract 5\./i.test(stdout))continue;
    return {executable,env,label:'native '+stdout.split('\n')[0]};
   }catch{}
  }
  return null;
 })();
 return selected;
}
async function languages(){
 if(!languageData)languageData=(async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'shop-native-ocr-'));
  try{
   for(const lang of ['eng','chi_sim']){
    const zipped=path.join(require('@tesseract.js-data/'+lang).langPath+'_best_int',lang+'.traineddata.gz');
    await fs.writeFile(path.join(dir,lang+'.traineddata'),await unzip(await fs.readFile(zipped)),{mode:0o600});
   }
   return dir;
  }catch(e){await fs.rm(dir,{force:true,recursive:true}).catch(()=>{});throw e}
 })().catch(e=>{languageData=null;throw e});
 return languageData;
}
async function nativeEngine(deadline){
 const found=await binary();if(!found)return null;
 const dir=await languages();
 return {label:found.label,recognize:async(buffer,params={})=>{
  const remaining=deadline-Date.now();if(remaining<150)throw Error('OCR timeout');
  return new Promise((resolve,reject)=>{
   const child=spawn(found.executable,['stdin','stdout','--tessdata-dir',dir,'-l','eng+chi_sim',
    '--oem','1','--psm',String(params.tessedit_pageseg_mode??11),'-c','user_defined_dpi=300','-c','tessedit_create_tsv=1','-c','tessedit_create_txt=0'],
     {env:found.env,stdio:['pipe','pipe','pipe'],windowsHide:true});
   const chunks=[];let bytes=0,settled=false;
   const finish=(error,value)=>{
    if(settled)return;settled=true;clearTimeout(timer);
    if(error){child.kill('SIGKILL');reject(error)}else resolve(value);
   };
   const timer=setTimeout(()=>finish(Error('OCR timeout')),remaining);
   child.stdout.on('data',part=>{bytes+=part.length;if(bytes>1024*1024)finish(Error('OCR output too large'));else chunks.push(part)});
   // Drain stderr, never log customer OCR content.
   child.stderr.resume();child.on('error',()=>finish(Error('Native OCR unavailable')));
   child.on('close',code=>code===0?finish(null,{data:nativeText(Buffer.concat(chunks).toString('utf8'))}):
    finish(Error('Native OCR failed')));
   child.stdin.on('error',()=>{});child.stdin.end(buffer);
  });
 }};
}
module.exports={nativeEngine,nativeText,binary};

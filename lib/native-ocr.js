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
const root=path.join(path.dirname(require.resolve('@tesseract.js-data/eng/package.json')),'shop-native-ocr','root');
const oldRoot=path.join(__dirname,'..','.native-ocr','root');
let selected,languageData,checkedAt=0,diagnosticLanguage=false;
const diagnostic=(...args)=>{if(process.env.RENDER)console.info('Native OCR',...args)};
function errorKind(error){
 // Never print executable paths, stderr, environment, customer OCR or stack.
 const stderr=typeof error?.stderr==='string'?error.stderr:'';
 const missing=stderr.match(/error while loading shared libraries:\s*(lib[A-Za-z0-9._+-]{1,70}\.so(?:\.[0-9]+)*)/);
 if(missing)return 'missing-library '+missing[1];
 if(/GLIBC(?:XX)?_[0-9.]+.*not found/.test(stderr))return 'runtime-ABI-mismatch';
 if(error?.killed||error?.signal==='SIGTERM')return 'probe-timeout';
 if(error?.code==='ENOENT')return 'missing-executable';
 if(error?.code==='EACCES')return 'permission-denied';
 if(Number.isInteger(error?.code))return 'exit-'+error.code;
 return 'unavailable';
}
function childEnvironment(bundle){
 const env={PATH:process.env.PATH||'/usr/local/bin:/usr/bin:/bin',LANG:'C.UTF-8',LC_ALL:'C.UTF-8',OMP_THREAD_LIMIT:'1',OMP_NUM_THREADS:'1'};
 const inherited=(process.env.LD_LIBRARY_PATH||'').split(path.delimiter).filter(v=>path.isAbsolute(v)&&!/[\r\n\0]/.test(v)).slice(0,8);
 if(bundle)inherited.unshift(path.join(bundle,'usr','lib','x86_64-linux-gnu'));
 if(inherited.length)env.LD_LIBRARY_PATH=inherited.join(path.delimiter);
 return env;
}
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
 if(selected){
  const prior=await selected;
  if(prior||Date.now()-checkedAt<60000)return prior;
  selected=null;
 }
 if(!selected)selected=(async()=>{
  checkedAt=Date.now();
  const bundles=[{bundle:root,source:'npm-bundle'},{bundle:oldRoot,source:'legacy-bundle'}];
  const choices=[];
  for(const entry of bundles){
   const executable=path.join(entry.bundle,'usr','bin','tesseract');
   if(existsSync(executable)){diagnostic('probe',entry.source,'present');choices.push({...entry,executable})}
   else diagnostic('probe',entry.source,'missing');
  }
  choices.push({source:'system',executable:'tesseract'});
  for(const {executable,bundle,source} of choices){
   const env=childEnvironment(bundle);
   try{
    const {stdout}=await run(executable,['--version'],{env,timeout:12000,maxBuffer:16384});
    const version=String(stdout).match(/^tesseract 5\.\d+(?:\.\d+)?/i)?.[0];
    if(!version){diagnostic('probe',source,'unexpected-version');continue}
    diagnostic('probe',source,'ready',version);
    return {executable,env,bundle,source,label:'native '+version};
   }catch(error){diagnostic('probe',source,errorKind(error))}
  }
  diagnostic('probe','no-native-engine');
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
 let dir;
 try{
  const prebuilt=found.bundle&&path.join(found.bundle,'tessdata');
  if(prebuilt&&['eng','chi_sim'].every(lang=>existsSync(path.join(prebuilt,lang+'.traineddata')))){
   dir=prebuilt;if(!diagnosticLanguage){diagnostic('language-data','bundled-ready');diagnosticLanguage=true}
  }else{
   dir=await languages();if(!diagnosticLanguage){diagnostic('language-data','temp-ready');diagnosticLanguage=true}
  }
 }catch(error){diagnostic('language-data',error?.code==='EACCES'?'permission-denied':'preparation-failed');return null;}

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
module.exports={nativeEngine,nativeText,binary,errorKind};

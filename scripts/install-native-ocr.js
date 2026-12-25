'use strict';
// Render native runtimes are Debian 12 amd64. Install a rootless copy of
// the official, checksum-pinned Debian packages at build time only.
// If the mirror or shared libraries are unavailable, startup uses the
// bounded local WASM engine. No customer data is available to this script.
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const {gunzipSync}=require('node:zlib');
if(!process.env.RENDER&&!process.argv.includes('--force'))process.exit(0);
if(process.platform!=='linux'||process.arch!=='x64'){console.info('Native OCR bundle: unsupported build platform; using WASM');process.exit(0)}
// Anchor the bundle in an installed dependency, not an ignored hidden
// source-tree directory or an extraneous npm package that can be pruned.
const base=path.join(path.dirname(require.resolve('@tesseract.js-data/eng/package.json')),'shop-native-ocr');
const url='https://deb.debian.org/debian/pool/main/';
const packages=[
 ['t/tesseract/tesseract-ocr_5.3.0-2_amd64.deb','311fed91c7311cfee54c28a0f21d700377b8131a9d114628d36d2563f99e1730'],
 ['t/tesseract/libtesseract5_5.3.0-2_amd64.deb','19b1719f30235eaf209866b219d4dbdd4dddd813758a8d5b9715c78c40702ff1'],
 ['l/leptonlib/liblept5_1.82.0-3+b3_amd64.deb','cddc18cffc38bb1839f2b5336822646b34dafc5dd40468b658d26c20e0eb97af'],
];
// SHA256 from https://packages.debian.org/bookworm/amd64/<package>/download
// (official Debian package metadata, not a third-party binary).
const exec=(file,args,env)=>execFileSync(file,args,{timeout:65000,maxBuffer:16384,env:env||{PATH:process.env.PATH||'/usr/bin:/bin',LANG:'C.UTF-8'}});
let tmp;
try{
 fs.mkdirSync(base,{recursive:true});
 tmp=fs.mkdtempSync(path.join(base,'build-'));
 const root=path.join(tmp,'root');fs.mkdirSync(root);
 for(const [remote,hash] of packages){
  const filename=path.join(tmp,path.basename(remote));
  exec('curl',['--fail','--silent','--show-error','--location','--proto','=https','--proto-redir','=https','--tlsv1.2','--retry','1','--max-time','35','-o',filename,url+remote]);
  const actual=createHash('sha256').update(fs.readFileSync(filename)).digest('hex');
  if(actual!==hash)throw Error('Debian package checksum mismatch');
  exec('dpkg-deb',['-x',filename,root]);
 }
 const tessdata=path.join(root,'tessdata');fs.mkdirSync(tessdata);
 for(const lang of ['eng','chi_sim']){
  const zipped=path.join(require('@tesseract.js-data/'+lang).langPath+'_best_int',lang+'.traineddata.gz');
  fs.writeFileSync(path.join(tessdata,lang+'.traineddata'),gunzipSync(fs.readFileSync(zipped)),{mode:0o644});
 }
 const env={PATH:process.env.PATH||'/usr/bin:/bin',LANG:'C.UTF-8',OMP_THREAD_LIMIT:'1',
  LD_LIBRARY_PATH:path.join(root,'usr','lib','x86_64-linux-gnu')};
 const executable=path.join(root,'usr','bin','tesseract');
 const shared=require('./native-ocr-deps').collectNativeLibraries(root,executable,env);
 console.info('Native OCR shared dependencies bundled:',shared.total,'(copied '+shared.copied+', '+Math.round(shared.bytes/1024/1024)+' MB; glibc excluded)');
 const version=exec(executable,['--version'],env).toString().split('\n')[0];
 if(!/^tesseract 5\.3\.0/i.test(version))throw Error('Unexpected OCR binary version');
 const langs=exec(path.join(root,'usr','bin','tesseract'),['--tessdata-dir',tessdata,'--list-langs'],env).toString();
 if(!/^eng$/m.test(langs)||!/^chi_sim$/m.test(langs))throw Error('OCR languages unavailable');
 fs.rmSync(path.join(base,'root'),{recursive:true,force:true});
 fs.renameSync(root,path.join(base,'root'));
 console.info('Native OCR bundle installed:',version,'(Debian packages SHA256 verified; npm dependency bundle; eng+chi_sim verified)');
}catch(e){
 console.warn('Native OCR bundle unavailable; local system binary or WASM fallback will be used:',e?.message==='Debian package checksum mismatch'?'checksum mismatch':'download/extract/runtime check failed');
}finally{if(tmp)fs.rmSync(tmp,{recursive:true,force:true})}

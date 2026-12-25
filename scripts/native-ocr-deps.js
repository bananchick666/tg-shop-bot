'use strict';
// Render build and run images may contain different optional Debian shared
// libraries. Bundle the complete resolved dependency closure of the verified
// OCR executable. Keep the runtime's own glibc and loader: replacing them
// can break the system ABI. No customer data or network access is involved.
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const systemRoots=['/usr/lib/x86_64-linux-gnu','/lib/x86_64-linux-gnu'];
const soname=/^lib[A-Za-z0-9._+-]{1,120}\.so(?:\.[0-9]+)*$/;
const glibc=/^lib(?:c|m|mvec|pthread|dl|rt|resolv|util|anl|BrokenLocale|thread_db|nss_[A-Za-z0-9_]+)\.so(?:\.[0-9]+)*$/;
const under=(file,root)=>file===root||file.startsWith(root+path.sep);
function parseResolved(text){
 const libraries=[];
 for(const raw of String(text).split('\n')){
  const line=raw.trim();
  if(!line.includes('=>'))continue; // kernel vDSO / ELF interpreter
  const match=line.match(/^(\S+)\s+=>\s+(\S+)(?:\s+\(.*\))?$/);
  if(!match||!soname.test(match[1])||!path.isAbsolute(match[2]))throw Error('Unresolved or unsafe OCR shared dependency');
  if(!glibc.test(match[1]))libraries.push({name:match[1],file:match[2]});
 }
 if(!libraries.length)throw Error('No OCR shared dependencies detected');
 return libraries;
}
function collectNativeLibraries(root,executable,env){
 const lib=path.join(root,'usr','lib','x86_64-linux-gnu');
 fs.mkdirSync(lib,{recursive:true});
 const realBundle=fs.realpathSync(lib);
 const allowed=[...systemRoots.filter(v=>fs.existsSync(v)).map(v=>fs.realpathSync(v)),realBundle];
 const inspect=()=>parseResolved(execFileSync('/usr/bin/ldd',[executable],{
  env:{...env,LD_LIBRARY_PATH:lib},timeout:15000,maxBuffer:64000
 }).toString());
 let copied=0,bytes=0;
 for(const {name,file} of inspect()){
  const source=fs.realpathSync(file);
  if(!allowed.some(v=>under(source,v)))throw Error('Unsafe OCR shared dependency path');
  if(under(source,realBundle))continue;
  const stat=fs.statSync(source);
  if(!stat.isFile()||stat.size<1000)throw Error('Invalid OCR shared dependency');
  if(++copied>128||(bytes+=stat.size)>256*1024*1024)throw Error('OCR shared dependency bundle too large');
  const target=path.join(lib,name);
  // Never follow an unexpected target symlink outside the bundle. Official
  // Debian package symlinks are already picked by ldd and skipped above.
  if(fs.existsSync(target)||fs.lstatSync(target,{throwIfNoEntry:false}))throw Error('OCR shared dependency conflict');
  fs.copyFileSync(source,target,fs.constants.COPYFILE_EXCL);
  fs.chmodSync(target,0o644);
 }
 // Verify the exact deployment environment resolves every non-glibc SONAME
 // from the bundle; the runtime's optional system libraries are not needed.
 const after=inspect();
 for(const entry of after){
  if(!under(fs.realpathSync(entry.file),realBundle))throw Error('OCR shared dependency remained outside bundle');
 }
 return {copied,total:after.length,bytes};
}
module.exports={parseResolved,collectNativeLibraries};

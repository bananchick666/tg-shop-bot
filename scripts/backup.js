'use strict';
// Export is explicit and read-only; verify never opens a database connection.
const fs=require('node:fs/promises');
const {makeStore,verifyBackup}=require('../lib/storage');
const {initialState}=require('../lib/shop');
require('dotenv').config({quiet:true});
(async()=>{
 const [action,file]=process.argv.slice(2);
 if(!file||!['export','verify'].includes(action))throw Error('Usage: node scripts/backup.js export|verify FILE');
 const key=process.env.SHOP_KEY;
 if(action==='export'){
  const store=makeStore({init:initialState,production:true,url:process.env.SUPABASE_URL,publishable:process.env.SUPABASE_PUBLISHABLE_KEY,key});
  const archive=await store.exportBackup();
  await fs.writeFile(file,archive,{flag:'wx',mode:0o600});
  console.log('Encrypted backup exported and verified:',await verifyBackup(archive,key));
 }else console.log('Verified in isolated storage:',await verifyBackup(await fs.readFile(file),key));
})().catch(err=>{console.error('Backup operation failed:',err.name==='Error'?err.message:'Could not verify backup');process.exitCode=1;});

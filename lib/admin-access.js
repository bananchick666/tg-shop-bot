'use strict';
// Never authorize by username, client supplied flags, or an unverified profile.
const idPattern=/^[1-9]\d{0,15}$/;
const namePattern=/^[A-Za-z][A-Za-z0-9_]{3,31}$/;
const list=values=>Array.isArray(values)?values:String(values??'').split(',');
function adminIds(owner,additional=[],accessOnly=[]){
  const values=[owner,...list(additional),...list(accessOnly)]
    .map(v=>String(v??'').trim()).filter(Boolean);
  return [...new Set(values.filter(v=>idPattern.test(v)))];
}
// Access-only configuration takes precedence for alerts, except the primary owner.
function notificationAdminIds(owner,additional=[],accessOnly=[]){
  const excluded=new Set(adminIds('',accessOnly));
  return adminIds(owner,additional).filter(id=>id===String(owner??'').trim()||!excluded.has(id));
}
function contacts(state,additional=[]){
  const names=[state?.contact||'bananchick666',...(Array.isArray(additional)?additional:String(additional).split(','))]
    .map(v=>String(v??'').trim().replace(/^@/,'')).filter(v=>namePattern.test(v));
  return [...new Map(names.map(v=>[v.toLowerCase(),v])).values()];
}
module.exports={adminIds,notificationAdminIds,contacts};

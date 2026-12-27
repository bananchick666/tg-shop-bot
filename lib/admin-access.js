'use strict';
// Never authorize by username, client supplied flags, or an unverified profile.
const idPattern=/^[1-9]\d{0,15}$/;
const namePattern=/^[A-Za-z][A-Za-z0-9_]{3,31}$/;
function adminIds(owner,additional=[]){
  const values=[owner,...(Array.isArray(additional)?additional:String(additional).split(','))]
    .map(v=>String(v??'').trim()).filter(Boolean);
  return [...new Set(values.filter(v=>idPattern.test(v)))];
}
function contacts(state,additional=[]){
  const names=[state?.contact||'bananchick666',...(Array.isArray(additional)?additional:String(additional).split(','))]
    .map(v=>String(v??'').trim().replace(/^@/,'')).filter(v=>namePattern.test(v));
  return [...new Map(names.map(v=>[v.toLowerCase(),v])).values()];
}
module.exports={adminIds,contacts};

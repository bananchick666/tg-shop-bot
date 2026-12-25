'use strict';
const {randomUUID}=require('node:crypto');
// Operational security journal. Never record request bodies, credentials, or personal notes.
function audit(s,actor,action,entity=''){
  const entry={id:randomUUID(),at:new Date().toISOString(),actor:String(actor),action,entity:String(entity).slice(0,128)};
  const log=s.adminAudit??=[];
  log.unshift(entry);
  if(log.length>1000)log.length=1000;
  return entry;
}
module.exports={audit};

import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {assertRoot,canonical,effective,freeBytes,key,label,live,MiB,readPolicy,rootRow,store,uuid} from './db.mjs';
import {capturePath,clientOf,clientRel,inspectBatch,launchInfo,readJson,regular,safePath,signature} from './files.mjs';

export const rootById=(db,id)=>db.prepare('SELECT * FROM roots WHERE id=?').get(id);
export function findRoot(db,c) {
  const dir=(c.base??c).runtimeDir;
  if(!fs.existsSync(dir))return;
  return db.prepare('SELECT * FROM roots WHERE rootKey=?').get(key(canonical(dir)));
}
export function register(c) {
  const base=c.base??c;
  fs.mkdirSync(base.runtimeDir,{recursive:true});
  return store(db=>rootRow(db,base));
}
// A project shares one balance across all services, players and volumes.
export function usageIndex(db){
  const volumes=new Map(),projects=new Map();
  let account=0;
  const rows=db.prepare(`SELECT r.project,r.volume,sum(i.bytes+i.reserved) used,sum(i.reserved) held
    FROM items i JOIN roots r ON r.id=i.root GROUP BY r.project,r.volume`);
  for(const row of rows.iterate()){
    const volume=volumes.get(row.volume)??{used:0,held:0};
    volume.used+=row.used;volume.held+=row.held;
    volumes.set(row.volume,volume);
    projects.set(row.project,(projects.get(row.project)??0)+row.used);
    account+=row.used;
  }
  return {account,projects,volumes};
}
export function balances(db,root,policy,providerId,usage=usageIndex(db)) {
  const limits=effective(db,root,policy,providerId);
  const {account}=usage,project=usage.projects.get(root.project)??0;
  const {used:volume,held}=usage.volumes.get(root.volume)??{used:0,held:0};
  const free=freeBytes(root.dir),minimum=Math.ceil(limits.minFreeMiB*MiB);
  const remaining={disk:free-minimum-held};
  const warnings=[];
  if(free<limits.warnFreeMiB*MiB)warnings.push('LOW_DISK_SPACE');
  for(const [scope,used] of Object.entries({account,volume,project})){
    const limit=Math.floor(limits[scope+'MiB']*MiB);
    remaining[scope]=limit-used;
    if(used>=limit*limits.warnAtPercent/100)warnings.push(scope+'_QUOTA');
  }
  return {limits,remaining,warnings,freeBytes:free,minFreeBytes:minimum,
    availableBytes:Math.max(0,Math.min(...Object.values(remaining)))};
}
function finish(db,item,bytes,state,stamp=null){
  db.prepare('UPDATE items SET state=?,bytes=?,reserved=0,signature=?,finished=? WHERE id=?')
    .run(state,bytes,stamp,Date.now(),item.id);
}
function abandon(db,item,root){
  // Unknown or incomplete results are never cleanup candidates.
  let bytes=0;
  try {
    if(item.provider==='capture'){
      const dir=safePath(root,item.rel);
      for(const name of fs.readdirSync(dir))bytes+=Number(regular(path.join(dir,name)).size);
    } else bytes=Number(regular(safePath(root,item.rel,{directory:false})).size);
  }catch(e){
    if(e.code!=='ENOENT')return;
  }
  if(bytes)finish(db,item,bytes,'incomplete');
  else db.prepare('DELETE FROM items WHERE id=?').run(item.id);
}
export function settle(db,item,root) {
  if(!item||item.state!=='pending')return;
  try{
    const dir=safePath(root,item.rel);
    const m=readJson(path.join(dir,'manifest.json'));
    if(!m.terminal||m.id!==item.id)return;
    if(m.state==='failed'||m.state==='interrupted')return abandon(db,item,root);
    const snap=inspectBatch(root,item);
    finish(db,item,snap.bytes,'ready',snap.signature);
  }catch {/* Partial writes stay reserved until the client has stopped. */}
}
// Recover CLI-started captures without polling game processes or traversing old frames.
export function settlePending(db) {
  for(const item of db.prepare("SELECT * FROM items WHERE state='pending'").all()){
    const root=rootById(db,item.root);
    try{
      assertRoot(root);
      if(item.provider==='capture') {
        settle(db,item,root);
        if(Date.now()-item.created>60000&&live(launchInfo(root,clientOf(item.rel))?.pid)===false&&
           db.prepare('SELECT state FROM items WHERE id=?').get(item.id)?.state==='pending')abandon(db,item,root);
      }else if(live(item.owner)===false)abandon(db,item,root);
    }catch{/* Inaccessible roots keep their reservations. */}
  }
}

export function reserve(rootId,{providerId,kind,rel,bytes,retention='keep',id=randomUUID(),runId=randomUUID(),player=null}) {
  label(providerId);label(kind);
  if(!uuid.test(id)||!uuid.test(runId)||!Number.isSafeInteger(bytes)||bytes<=0||!['keep','temp'].includes(retention))
    throw Error('Invalid storage reservation');
  const parts=rel.split('/');
  if(!parts.every(v=>/^[a-zA-Z0-9_.-]+$/.test(v)&&!v.endsWith('.')))throw Error('Unsafe storage path');
  if(providerId==='capture'&&capturePath.exec(rel)?.[1]!==id)throw Error('Invalid capture path');
  if(providerId!=='capture'&&retention!=='keep')throw Error('Only the capture provider can issue temporary files');
  return store(db=>{
    const policy=readPolicy(),root=rootById(db,rootId);
    assertRoot(root);settlePending(db);
    if(root.type==='observed')throw Error('Inventory-only directory');
    const existing=db.prepare('SELECT * FROM items WHERE id=?').get(id);
    if(existing&&(existing.root!==rootId||existing.rel!==rel||existing.provider!==providerId||existing.kind!==kind||
        existing.retention!==retention||existing.state!=='pending'||existing.reserved!==bytes))throw Error('Reservation ID already used');
    const budget=balances(db,root,policy,providerId);
    if(!existing){
      if(bytes>budget.availableBytes) {
        const scopes=Object.keys(budget.remaining).filter(k=>budget.remaining[k]<bytes);
        const shortfall=bytes-Math.min(...Object.values(budget.remaining));
        const error=Error('Storage limit ('+scopes.join(', ')+') for project '+root.project+': need '+bytes+' bytes, available '+budget.availableBytes+
          ', short by '+shortfall+'. Reduce the capture or check mc_storage_status and mc_storage_plan.');
        error.code='STORAGE_LIMIT';error.projectId=root.project;error.shortfall=shortfall;throw error;
      }
      if(parts.length>1)safePath(root,parts.slice(0,-1).join('/'),{create:true});
      if(fs.existsSync(path.join(root.dir,rel)))throw Error('Output already exists');
      db.prepare(`INSERT INTO items(id,root,rel,player,run,provider,kind,retention,state,bytes,reserved,created,owner)
        VALUES(?,?,?,?,?,?,?,?,'pending',0,?,?,?)`).run(id,rootId,rel,player,runId,providerId,kind,retention,bytes,Date.now(),process.pid);
    }
    return {id,rootId,runId:existing?.run??runId,projectId:root.project,serviceId:root.service,bytes,retention,
      minFreeBytes:budget.minFreeBytes,warnings:budget.warnings};
  });
}
export function abort(id) {
  store(db=>{
    const item=db.prepare("SELECT * FROM items WHERE id=? AND state='pending'").get(id);
    if(item)abandon(db,item,rootById(db,item.root));
  });
}
export function commit(id) {
  return store(db=>{
    const item=db.prepare('SELECT * FROM items WHERE id=?').get(id);
    if(!item)throw Error('Unknown reservation');
    if(item.state!=='pending')return;
    const root=rootById(db,item.root);
    if(item.provider==='capture')return settle(db,item,root);
    const s=regular(safePath(root,item.rel,{directory:false}));
    finish(db,item,Number(s.size),'ready',signature(s));
    return Number(s.size);
  });
}
export function writeProtected(c,rel,kind,data) {
  const root=register(c);
  const ticket=reserve(root.id,{providerId:'bridge',kind,rel,bytes:Buffer.byteLength(data)});
  const file=path.join(root.dir,rel);
  try {fs.writeFileSync(file,data,{flag:'wx'});commit(ticket.id);return file;}
  catch(e){abort(ticket.id);throw e;}
}
// Track individual external outputs without granting a scanner or a cleaner access
// to the surrounding server. Account for both files during an atomic replacement.
export function replaceProtected(c,file,kind,data){
  const dir=path.dirname(file),name=path.basename(file);
  if(!/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*\.jar$/.test(name))throw Error('Invalid JAR filename');
  fs.mkdirSync(dir,{recursive:true});
  const root=store(db=>rootRow(db,c,{dir,type:'external'}));
  const temp=name+'.'+randomUUID()+'.tmp',ticket=reserve(root.id,{
    providerId:'bridge',kind,rel:temp,bytes:Buffer.byteLength(data)
  });
  const target=path.join(root.dir,name),staged=path.join(root.dir,temp);
  try {
    fs.writeFileSync(staged,data,{flag:'wx'});
    store(db=>{
      assertRoot(root);
      if(fs.existsSync(target))regular(target);
      fs.renameSync(staged,target);
      const s=regular(target);
      db.prepare('DELETE FROM items WHERE root=? AND rel=?').run(root.id,name);
      db.prepare('UPDATE items SET rel=? WHERE id=?').run(name,ticket.id);
      finish(db,ticket,Number(s.size),'ready',signature(s));
    });
  }catch(e){abort(ticket.id);throw e;}
}
export function retain(c,{id,action}) {
  if(!uuid.test(id)||!['keep','release'].includes(action))throw Error('Invalid capture retention request');
  return store(db=>{
    const root=findRoot(db,c);
    if(!root)throw Error('No registered captures for this runtime');
    assertRoot(root);
    const rel=clientRel(c)+'/screenshots/captures/'+id;
    const row=()=>db.prepare("SELECT * FROM items WHERE root=? AND rel=? AND provider='capture'").get(root.id,rel);
    settle(db,row(),root);
    const item=row();
    if(!item||item.state!=='ready')throw Error('Only successfully settled, managed captures support retention changes');
    const pinned=db.prepare('SELECT 1 FROM refs WHERE item=?').get(id);
    if(action==='keep')db.prepare('INSERT OR IGNORE INTO refs VALUES(?,?)').run(id,'user');
    else {
      if(item.retention!=='temp'||pinned)throw Error('Protected capture cannot be released');
      db.prepare('UPDATE items SET released=coalesce(released,?) WHERE id=?').run(Date.now(),id);
    }
    return {id,action,retention:action==='keep'?'keep':'temp',eligibleAt:expiry(row(),readPolicy(),action==='keep')};
  });
}
export function expiry(item,policy,pinned=false){
  if(item.retention!=='temp'||item.state!=='ready'||pinned)return null;
  return item.released===null?item.finished+policy.retention.temporaryHours*3600000:
    item.released+policy.retention.releaseGraceMinutes*60000;
}

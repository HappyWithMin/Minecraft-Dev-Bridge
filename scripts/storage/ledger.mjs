// Project-wide reservations and settlement adapted to separate lab evidence roots (upstream 0.8.0, MIT).
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {assertDir,currentRun,rootId,hash,identity,layout,MiB,physicalFree,regular,stamp,stat,store} from './db.mjs';
import {fault} from '../diagnostics.mjs';
import {checkPid} from '../windows.mjs';
import {evidenceStamp} from '../testlab.mjs';

export const validCapture=/^(?:\d{8}-\d{6}-(?:clip|shot)(?:-[A-Za-z0-9_-]{1,40})?-[a-f0-9]{8}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/;
const nameOK=n=>typeof n==='string'&&n!=='.'&&n!=='..'&&n!=='__proto__'&&!/[\\/:*?"<>|\0]|[. ]$/.test(n)&&n.length>0;
export function locate(ctx,area,name,create=false){
  if(!Object.hasOwn(ctx.dirs,area)||!nameOK(name))throw fault('STORAGE_PATH','Invalid storage location');
  const dir=ctx.dirs[area];
  assertDir(dir,create);
  return path.join(dir,name);
}
const find=(db,ctx,area,name)=>db.prepare('SELECT * FROM objects WHERE service=? AND area=? AND name=?').get(ctx.service,area,name);
const alive=pid=>checkPid(pid)!=='gone';

function effectiveLimits(db,ctx,provider){
  const limits={...ctx.policy.limits};
  if(!ctx.policy.rules.length)return limits;
  const members=db.prepare('SELECT service,binding,environment FROM services WHERE project=?').all(ctx.project);
  for(const {match,limits:rule} of ctx.policy.rules){
    if(match.projectId&&match.projectId!==ctx.project||match.providerId&&match.providerId!==provider||
      !members.some(m=>(!match.serviceId||[m.binding,m.service].includes(match.serviceId))&&(!match.environment||match.environment===m.environment)))continue;
    for(const [k,value] of Object.entries(rule))
      limits[k]=(['minFreeMiB','warnFreeMiB'].includes(k)?Math.max:Math.min)(limits[k],value);
  }
  return limits;
}
// New project writes and shared admission consult the same committed and
// reserved amounts while holding the same SQLite writer lock.
export function usageFor(db,volume,project=null){
  const q=db.prepare(`SELECT coalesce(sum(bytes+reserved),0) total,
    coalesce(sum(bytes+reserved) FILTER(WHERE project=?),0) project,
    coalesce(sum(bytes+reserved) FILTER(WHERE volume=?),0) vol,
    coalesce(sum(reserved) FILTER(WHERE volume=?),0) held
    FROM objects JOIN services USING(service) WHERE state!='legacy'`).get(project,volume,volume);
  const shared=db.prepare(`SELECT coalesce(sum(bytes),0) total,
    coalesce(sum(bytes) FILTER(WHERE volume=?),0) vol FROM shared_files`).get(volume);
  return {account:q.total+shared.total,project:q.project,vol:q.vol+shared.vol,held:q.held,shared:shared.total};
}
export function budget(db,ctx,dir,provider='capture') {
  const volume=String(fs.statSync(dir,{bigint:true}).dev);
  const {account,project,shared,vol,held}=usageFor(db,volume,ctx.project);
  const free=physicalFree(dir),limits=effectiveLimits(db,ctx,provider);
  const used={account,volume:vol,project,shared};
  const remaining={account:Math.floor(limits.accountMiB*MiB)-used.account,project:Math.floor(limits.projectMiB*MiB)-used.project,volume:Math.floor(limits.volumeMiB*MiB)-used.volume,disk:free-Math.ceil(limits.minFreeMiB*MiB)-held};
  const warnings=free<limits.warnFreeMiB*MiB?['LOW_DISK_SPACE']:[];
  for(const k of ['account','project','volume'])if(remaining[k]<=limits[k+'MiB']*MiB*(1-limits.warnAtPercent/100))warnings.push(k.toUpperCase()+'_QUOTA');
  return {volume,free,limits,used,remaining,warnings,available:Math.max(0,Math.min(...Object.values(remaining)))};
}
export function reserve(ctx,area,name,kind,bytes,{retention='keep',runId,requestId}={}) {
  if(!Number.isSafeInteger(bytes)||bytes<=0||!['temp','keep'].includes(retention)||retention==='temp'&&area!=='captures')throw Error('Invalid reservation');
  if(area==='captures'&&!validCapture.test(name))throw Error('Invalid capture id');
  const file=locate(ctx,area,name,true),dir=path.dirname(file),run=runId??currentRun(ctx)?.runId??randomUUID();
  return store(ctx,db=>{
    const old=find(db,ctx,area,name);
    if(old&&requestId&&old.id===requestId&&old.state==='pending'&&old.reserved===bytes&&old.retention===retention&&old.kind===kind)return old;
    if(old||stat(file))throw fault('STORAGE_COLLISION','Storage target already exists');
    const b=budget(db,ctx,dir,area==='captures'?'capture':'bridge');
    if(bytes>b.available)throw fault('STORAGE_LIMIT','Insufficient project quota or disk space','用 mc_storage_status 查余额，主动降低采集规模或预览可回收内容。',{need:bytes,available:b.available,shortfall:bytes-b.available,scopes:Object.keys(b.remaining).filter(k=>b.remaining[k]<bytes)});
    const id=requestId??randomUUID();
    db.prepare("INSERT INTO objects(id,service,area,name,kind,run,volume,retention,state,reserved,created,writer) VALUES(?,?,?,?,?,?,?,?,'pending',?,?,?)")
      .run(id,ctx.service,area,name,kind,run,b.volume,retention,bytes,Date.now(),process.pid);
    return {...find(db,ctx,area,name),warnings:b.warnings};
  });
}

export function inspectBatch(ctx,item,{strict=false,folder=item.name,withHash=false}={}) {
  if(!validCapture.test(item.name))throw Error('Invalid batch');
  const dir=locate(ctx,'captures',folder),ds=assertDir(dir);
  const manifest=path.join(dir,'manifest.json');
  if(regular(manifest).size>2n*BigInt(MiB))throw Error('Unexpected manifest size');
  const raw=fs.readFileSync(manifest),m=JSON.parse(raw);
  if(m.id!==item.name||!m.terminal||!Array.isArray(m.frames)||m.frames.length>120||m.frames.length!==m.savedFrames)
    throw Error('Unsettled or invalid capture manifest');
  const valid=m.storageVersion===1&&m.runId===item.run&&(m.retention===item.retention||item.retention==='keep'&&m.retention==='temp')&&['completed','stopped'].includes(m.state)&&
    m.inFlight===0&&m.writeFailures===0&&!m.error;
  if(strict&&!valid)throw Error('Capture not eligible');
  const names=new Set(['manifest.json']);
  for(const f of m.frames) {
    if(!/^frame-\d{4}\.png$/.test(f.file)||names.has(f.file))throw Error('Invalid capture file');
    names.add(f.file);
  }
  let bytes=0,sha=null;const stamps=[],byName={},files=fs.readdirSync(dir).sort();
  if(files.includes('index.html'))names.add('index.html');
  if(files.length!==names.size||files.some(n=>!names.has(n)))throw Error('Unrecognized file in capture');
  for(const n of files){
    const file=path.join(dir,n),s=regular(file);
    if(s.dev!==ds.dev)throw Error('Volume mismatch');
    bytes+=Number(s.size);
    byName[n]=stamp(s);
    if(n!=='index.html')stamps.push([n,stamp(s)]);
    if(withHash&&item.kind==='shot'&&n.endsWith('.png')&&s.size<48n*BigInt(MiB))sha=hash(fs.readFileSync(file));
  }
  const signature=hash(JSON.stringify([identity(ds),hash(raw),stamps]));
  const originalSignature=item.meta==='v2'?hash(JSON.stringify([identity(ds),hash(JSON.stringify(m)),...stamps])):signature;
  return {dir,bytes,sha,signature,originalSignature,valid,files,m,stamps:byName,viewer:byName['index.html']??null};
}
export function settle(ctx,name,{refresh=false}={}) {
  const row=store(ctx,db=>find(db,ctx,'captures',name));
  if(!row||row.state==='legacy')return;
  if(!refresh&&row.state!=='pending')return brief(row,ctx.policy);
  let snap;
  try{snap=inspectBatch(ctx,row,{withHash:true});}
  catch{return brief(row,ctx.policy);}
  return store(ctx,db=>{
    const item=find(db,ctx,'captures',name);
    if(!item||item.id!==row.id)return;
    if(item.state==='pending'||refresh&&item.signature===snap.signature){
      const state=snap.valid?'ready':'incomplete';
      const duplicate=snap.sha?db.prepare("SELECT name FROM objects WHERE service=? AND kind='shot' AND state='ready' AND meta=? AND id!=? LIMIT 1").get(ctx.service,snap.sha,item.id)?.name:null;
      db.prepare('UPDATE objects SET state=?,bytes=?,reserved=0,finished=coalesce(finished,?),signature=?,meta=? WHERE id=?')
        .run(state,snap.bytes,Date.now(),snap.signature,snap.sha,item.id);
      return {...brief(find(db,ctx,'captures',name),ctx.policy),...(duplicate?{duplicateOf:duplicate}:{})};
    }
    return brief(item,ctx.policy);
  });
}
export function abandon(ctx,ticket) {
  const f=locate(ctx,ticket.area,ticket.name);
  let bytes=0;
  if(stat(f)){
    if(ticket.area==='captures'){assertDir(f);for(const n of fs.readdirSync(f))bytes+=Number(regular(path.join(f,n)).size);}
    else bytes=Number(regular(f).size);
  }
  store(ctx,db=>{
    if(bytes)db.prepare("UPDATE objects SET state='incomplete',reserved=0,bytes=?,finished=? WHERE id=? AND state='pending'").run(bytes,Date.now(),ticket.id);
    else db.prepare("DELETE FROM objects WHERE id=? AND state='pending'").run(ticket.id);
  });
}
export function reconcile(ctx,{beforeLaunch=false}={}) {
  const pending=store(ctx,db=>db.prepare("SELECT * FROM objects WHERE service=? AND state='pending'").all(ctx.service));
  for(const r of pending)try{
    if(r.area==='captures'&&settle(ctx,r.name)?.state!=='pending')continue;
    const fresh=Date.now()-r.created<60000;
    if(r.area==='captures'){
      const launch=currentRun(ctx);
      if(!launch||alive(launch.pid))continue;
      if(fresh&&!(beforeLaunch&&launch.runId===r.run&&launch.gameDir===path.join(ctx.runtime,'client')))continue;
    }else if(fresh||alive(r.writer))continue;
    abandon(ctx,r);
  }catch{/* Keep the reservation if ownership cannot be verified. */}
}
export function expiry(row,policy) {
  if(row.state!=='ready'||row.retention!=='temp'||row.area!=='captures')return null;
  return row.released!=null?row.released+policy.retention.releaseGraceMinutes*60000:
    row.finished+(row.kind==='clip'?policy.retention.clipHours:policy.retention.temporaryHours)*3600000;
}
export function brief(row,policy) {
  return {state:row.state,bytes:row.bytes,reserved:row.reserved,retention:row.retention,eligibleAt:expiry(row,policy)};
}
export function retain(ctx,{id,action}) {
  settle(ctx,id);
  return store(ctx,db=>{
    const item=find(db,ctx,'captures',id);
    if(!item||item.state!=='ready'&&!(item.state==='imported'&&action==='keep')||!['keep','release'].includes(action))throw fault('CAPTURE_PROTECTED','Only settled managed captures can change retention');
    if(action==='release'&&item.retention!=='temp')throw fault('CAPTURE_PROTECTED','Protected evidence cannot be released');
    if(action==='keep')db.prepare("UPDATE objects SET retention='keep',released=NULL WHERE id=?").run(item.id);
    else db.prepare('UPDATE objects SET released=coalesce(released,?) WHERE id=?').run(Date.now(),item.id);
    return {id,...brief(find(db,ctx,'captures',id),ctx.policy)};
  });
}
export function writeProtected(c,area,file,kind,data,{replace=false}={}) {
  const ctx=layout(c),name=path.basename(file);
  if(path.join(ctx.dirs[area],name)!==file)throw Error('Storage path mismatch');
  const staged=replace?name+'.'+randomUUID()+'.tmp':name;
  const ticket=reserve(ctx,area,staged,kind,Buffer.byteLength(data)),target=locate(ctx,area,staged);
  try{
    fs.writeFileSync(target,data,{flag:'wx'});
    store(ctx,db=>{
      if(replace){
        if(stat(file))regular(file);
        fs.renameSync(target,file);
        db.prepare('DELETE FROM objects WHERE service=? AND area=? AND name=?').run(ctx.service,area,name);
      }
      const s=regular(file);
      db.prepare("UPDATE objects SET name=?,state='ready',bytes=?,reserved=0,finished=?,signature=? WHERE id=?")
        .run(name,Number(s.size),Date.now(),stamp(s),ticket.id);
    });
  }catch(e){abandon(ctx,ticket);throw e;}
  return file;
}
export async function capture(c,options,single,retention='keep',rpc) {
  const ctx=layout(c);reconcile(ctx);
  const frames=single?1:Math.ceil(options.durationMs*options.fps/1000);
  const name=evidenceStamp()+'-'+(single?'shot':'clip')+(options.label?'-'+options.label:'')+'-'+randomUUID().slice(0,8);
  const ticket=reserve(ctx,'captures',name,single?'shot':'clip',5*options.width*options.height*frames+MiB,{retention});
  let result;
  try {
    result=await rpc(c,single?'screenshot':'capture_start',{...options,storageId:name,runId:ticket.run,retention,
      minFreeBytes:Math.ceil(ctx.policy.limits.minFreeMiB*MiB)});
  }catch(e){
    if(e.bridgeCode==='CLIENT_PROTOCOL'||e.bridgeCode==='CLIENT_OFFLINE'||e.cause?.code==='ECONNREFUSED'||e.bridgeCode==='CLIENT_RPC')abandon(ctx,ticket);
    throw e;
  }
  if((single?result.captureId:result.id)!==name){
    abandon(ctx,ticket);
    return {...result,storage:{retention:'keep',warning:'OLD_CLIENT_RESTART_REQUIRED'}};
  }
  const usage=single?settle(ctx,name):brief(ticket,ctx.policy);
  return {...result,storage:{...usage,warnings:ticket.warnings,projectId:ctx.project,serviceId:ctx.service,rootId:rootId(ctx),runId:ticket.run}};
}

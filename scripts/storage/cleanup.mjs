// Cleanup requires a current owner, a stopped client and a matching one-use snapshot.
// Derived from HappyWithMin/Minecraft-Dev-Bridge 0.8.0 cleanup rules (MIT).
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {store,layout,verifyScope,currentRun,hash,stat,regular,stamp} from './db.mjs';
import {checkPid} from '../windows.mjs';
import {fault} from '../diagnostics.mjs';
import {expiry,inspectBatch,locate,reconcile} from './ledger.mjs';
import {gallery} from '../capture.mjs';
import {compactPacks,duplicatePacks} from '../pack-cache.mjs';
import {refresh} from './catalog.mjs';

function idle(db,ctx){
  const launching=db.prepare('SELECT pid FROM launching WHERE service=?').get(ctx.service);
  if(launching&&checkPid(launching.pid)!=='gone')throw fault('CLIENT_BUSY','Client is starting');
  const info=currentRun(ctx);
  if(!info||checkPid(info.pid)!=='gone'||info.gameDir!==path.join(ctx.runtime,'client'))throw fault('CLIENT_BUSY','Client active or ownership uncertain');
  return hash(JSON.stringify(info));
}
function witness(db,ctx,item,now){
  const due=expiry(item,ctx.policy);
  if(due===null||due>now)throw Error('Protected or not due');
  const s=inspectBatch(ctx,item,{strict:true});
  if(!item.signature||s.signature!==item.signature)throw Error('Batch changed');
  if(s.viewer&&(regular(path.join(s.dir,'index.html')).size>1048576n||fs.readFileSync(path.join(s.dir,'index.html'),'utf8')!==gallery(s.m)))throw Error('Viewer changed');
  return {id:item.id,name:item.name,bytes:s.bytes,signature:s.signature,viewer:s.viewer,run:item.run,due};
}
export function planCleanup(c,args={},automatic=false){
  const {limit=20,targetBytes,minAgeMs=0,previewOnly=false,category='temporary'}=args;
  const ctx=layout(c);verifyScope(ctx,c,args);
  if(category==='rebuildable') {
    if(automatic)throw fault('STALE_PLAN','Cache cleanup requires a manual plan');
    const owner=store(ctx,db=>{try{return idle(db,ctx);}catch{return null;}});
    if(!owner||!c.projectRoot||!c.serverDir)return {planId:null,category,estimatedBytes:0,entries:[],skipped:{unverifiedOwner:1}};
    // Hash large files outside the write transaction. A restart invalidates both checks.
    const entries=[];let estimatedBytes=0;
    for(const pack of duplicatePacks(c)){
      if(entries.length>=limit||targetBytes&&estimatedBytes>=targetBytes)break;
      entries.push(pack);estimatedBytes+=pack.size;
    }
    return store(ctx,db=>{
      if(owner!==idle(db,ctx))throw fault('STALE_PLAN','Client changed while scanning caches');
      const planId=entries.length&&!previewOnly?randomUUID():null;
      const expiresAt=planId?Date.now()+ctx.policy.retention.planMinutes*60000:null;
      if(planId){
        db.prepare('DELETE FROM plans WHERE expires<=?').run(Date.now());
        db.prepare('INSERT INTO plans VALUES(?,?,?,?)').run(planId,ctx.service,expiresAt,JSON.stringify({
          category,owner,automatic:false,policy:hash(JSON.stringify(ctx.policy)),entries}));
      }
      return {planId,category,expiresAt,estimatedBytes,entries:entries.map(e=>({id:e.group+'/'+e.name,bytes:e.size}))};
    });
  }
  if(category!=='temporary')throw Error('Unknown cleanup category');
  reconcile(ctx);
  return store(ctx,db=>{
    const now=Date.now(),entries=[],skipped={};
    let bytes=0,owner;
    try{owner=idle(db,ctx);}catch(e){return {planId:null,estimatedBytes:0,skipped:{clientActiveOrUnknown:1},entries:[]};}
    const query=db.prepare("SELECT * FROM objects WHERE service=? AND area='captures' AND retention='temp' AND state='ready' ORDER BY finished");
    for(const item of query.iterate(ctx.service)){
      if(entries.length>=limit||targetBytes&&bytes>=targetBytes)break;
      if(item.finished>now-minAgeMs)continue;
      try{
        const entry=witness(db,ctx,item,now);entries.push(entry);bytes+=entry.bytes;
      }catch(e){const reason=e.message==='Protected or not due'?'retained':'changedOrUnknown';skipped[reason]=(skipped[reason]??0)+1;}
    }
    if(!previewOnly)db.prepare('DELETE FROM plans WHERE expires<=?').run(now);
    const planId=!previewOnly&&entries.length?randomUUID():null,expires=now+ctx.policy.retention.planMinutes*60000;
    if(planId)db.prepare('INSERT INTO plans VALUES(?,?,?,?)').run(planId,ctx.service,expires,JSON.stringify({automatic,owner,policy:hash(JSON.stringify(ctx.policy)),entries}));
    return {planId,expiresAt:planId?expires:null,estimatedBytes:bytes,skipped,entries:entries.map(e=>({id:e.name,bytes:e.bytes}))};
  });
}
export function executeCleanup(c,planId,automatic=false){
  const ctx=layout(c);
  const outcome=store(ctx,db=>{
    const saved=db.prepare('SELECT * FROM plans WHERE service=? AND id=?').get(ctx.service,planId);
    if(!saved||saved.expires<=Date.now())throw fault('STALE_PLAN','Unknown or expired cleanup plan');
    const plan=JSON.parse(saved.body);
    if(plan.automatic!==automatic||plan.policy!==hash(JSON.stringify(ctx.policy))||plan.owner!==idle(db,ctx))throw fault('STALE_PLAN','Client or policy changed');
    db.prepare('DELETE FROM plans WHERE id=?').run(planId);
    const result={deleted:0,deletedBytes:0,skipped:[]};
    if(plan.category==='rebuildable'){
      if(automatic||!c.projectRoot)throw fault('STALE_PLAN','Cache cleanup requires a project and explicit plan');
      // Only exact local duplicates verified at execution are eligible. Never touch the source ZIP.
      const current=new Map(duplicatePacks(c).map(e=>[e.group+'/'+e.name,e]));
      const safe=[];
      for(const e of plan.entries){
        const id=e.group+'/'+e.name,now=current.get(id);
        if(!now||JSON.stringify(now)!==JSON.stringify(e))result.skipped.push({id,reason:'changedOrUnavailable'});
        else safe.push(now);
      }
      const {removed,bytes}=compactPacks(c,safe);
      result.deleted=removed;result.deletedBytes=bytes;result.category='rebuildable';
    }else for(const entry of plan.entries){
      let moved,original;
      try {
        const r=db.prepare('SELECT * FROM objects WHERE service=? AND id=?').get(ctx.service,entry.id);
        if(!r||JSON.stringify(witness(db,ctx,r,Date.now()))!==JSON.stringify(entry))throw Error('Changed since preview');
        original=locate(ctx,'captures',r.name);
        const pending=r.name+'.removing-'+planId;
        moved=locate(ctx,'captures',pending);
        if(stat(moved))throw Error('Conflicting pending cleanup');
        fs.renameSync(original,moved);
        const s=inspectBatch(ctx,r,{strict:true,folder:pending});
        if(s.signature!==entry.signature||s.viewer!==entry.viewer)throw Error('Changed while detaching');
        const files=s.files.sort((a,b)=>Number(a==='manifest.json')-Number(b==='manifest.json'));
        for(const n of files){
          const file=path.join(moved,n);
          if(stamp(regular(file))!==s.stamps[n])throw Error('File changed');
          fs.unlinkSync(file);
        }
        fs.rmdirSync(moved);
        db.prepare('DELETE FROM objects WHERE id=?').run(r.id);
        db.prepare("DELETE FROM physical WHERE service=? AND area='captures' AND substr(name,1,?)=?").run(ctx.service,r.name.length+1,r.name+'/');
        result.deleted++;result.deletedBytes+=entry.bytes;
      }catch(e){
        if(moved&&original&&stat(moved)&&!stat(original))try{fs.renameSync(moved,original);}catch{}
        result.skipped.push({id:entry.name,reason:'changedOrUnavailable'});
      }
    }
    db.prepare('INSERT INTO audit VALUES(?,?,?,?,?)').run(Date.now(),ctx.service,automatic?'expired':'plan',result.deletedBytes,result.deleted);
    db.exec('DELETE FROM audit WHERE rowid NOT IN (SELECT rowid FROM audit ORDER BY rowid DESC LIMIT 500)');
    return result;
  });
  if(outcome.category==='rebuildable'&&outcome.deleted)try{refresh(ctx);}catch{outcome.refreshRequired=true;}
  return outcome;
}
export async function withLaunch(c,start) {
  const ctx=layout(c);reconcile(ctx,{beforeLaunch:true});
  let cleanup;
  if(ctx.policy.cleanupMode==='auto'){
    const plan=planCleanup(c,{limit:32},true);
    if(plan.planId)cleanup=executeCleanup(c,plan.planId,true);
  }
  store(ctx,db=>{
    const old=db.prepare('SELECT pid FROM launching WHERE service=?').get(ctx.service);
    if(old&&checkPid(old.pid)!=='gone')throw fault('CLIENT_BUSY','Concurrent launch');
    db.prepare('INSERT OR REPLACE INTO launching VALUES(?,?)').run(ctx.service,process.pid);
  });
  try{return {...await start(ctx),...(cleanup?{cleanup}:{})};}
  finally{store(ctx,db=>db.prepare('DELETE FROM launching WHERE service=? AND pid=?').run(ctx.service,process.pid));}
}

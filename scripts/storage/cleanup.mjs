import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {gallery} from '../capture.mjs';
import {assertRoot,freeBytes,hash,live,readPolicy,store,uuid} from './db.mjs';
import {cachePath,clientOf,idleClient,inspectBatch,players,regular,safePath,signature,traverse} from './files.mjs';
import {expiry,rootById,settlePending} from './ledger.mjs';

function idle(db,root,rel,cache) {
  const start=db.prepare('SELECT pid FROM launching WHERE root=?').get(root.id);
  if(start&&live(start.pid)!==false)throw Error('client starting');
  const state=idleClient(root,clientOf(rel),cache);
  if(!state)throw Error('client active or unverified');
  return state;
}
function itemRow(db,id) {
  return db.prepare('SELECT i.*,EXISTS(SELECT 1 FROM refs WHERE item=i.id) pinned FROM items i WHERE i.id=?').get(id);
}
function batch(db,root,id,policy) {
  const item=itemRow(db,id);
  if(!item||item.root!==root.id||item.provider!=='capture')throw Error('capture missing');
  const due=expiry(item,policy,item.pinned);
  if(due===null||due>Date.now())throw Error('protected or not expired');
  const state=idle(db,root,item.rel,false);
  const snap=inspectBatch(root,item);
  if(!item.signature||snap.signature!==item.signature)throw Error('changed capture');
  if(snap.stamps['index.html']&&fs.readFileSync(path.join(snap.dir,'index.html'),'utf8')!==gallery(snap.manifest))
    throw Error('modified viewer');
  return {rootId:root.id,id,rel:item.rel,run:item.run,retention:item.retention,bytes:snap.bytes,state,stamps:snap.stamps,signature:snap.signature};
}
function cacheFile(db,root,rel) {
  if(!cachePath.test(rel))throw Error('invalid cache location');
  const state=idle(db,root,rel,true);
  const file=safePath(root,rel,{directory:false}),s=regular(file);
  return {rootId:root.id,rel,bytes:Number(s.size),state,signature:signature(s)};
}
const digest=entry=>hash(JSON.stringify(entry));
const trusted=p=>p.cleanupMode==='auto'&&p.automaticCleanup.trustedProviders.includes('capture');

export function planCleanup({projectId,serviceId,rootId,category='temporary',targetBytes,limit=100}={},automatic=false) {
  return store(db=>{
    const policy=readPolicy();
    if(automatic&&(!trusted(policy)||!rootId||category!=='temporary'))return null;
    settlePending(db);
    const entries=[],skipped={};
    let bytes=0;
    const full=()=>entries.length>=limit||targetBytes!==undefined&&bytes>=targetBytes;
    const skip=why=>{const reason=why.code??why.message??why;skipped[reason]=(skipped[reason]??0)+1;};
    const add=fn=>{
      if(full())return;
      try{const entry=fn();entries.push(entry);bytes+=entry.bytes;}catch(e){skip(e);}
    };
    const roots=db.prepare("SELECT * FROM roots WHERE type='runtime'").all()
      .filter(r=>(projectId===undefined||projectId===r.project)&&(!serviceId||serviceId===r.service)&&(!rootId||rootId===r.id));
    for(const root of roots) {
      if(full())break;
      try {
        assertRoot(root);
        if(category==='temporary'){
          const rows=db.prepare(`SELECT id FROM items WHERE root=? AND provider='capture' AND retention='temp' AND state='ready'
            ORDER BY released IS NULL,finished`).all(root.id);
          for(const r of rows){
            if(full())break;
            add(()=>batch(db,root,r.id,policy));
          }
        } else if(category==='rebuildable'&&!automatic){
          for(const client of players(root))for(const cache of ['.lwjgl','.fabric/processedMods','downloads']){
            if(full())break;
            try{
              traverse(root,client+'/'+cache,rel=>{
                if(cachePath.test(rel))add(()=>cacheFile(db,root,rel));
              },()=>skip('unverified file'));
            }catch(e){if(e.code!=='ENOENT')skip(e);}
          }
        }
      }catch(e){skip(e);}
    }
    const expires=Date.now()+policy.retention.planMinutes*60000;
    db.prepare('DELETE FROM plans WHERE expires<=?').run(Date.now());
    const planId=entries.length?randomUUID():null;
    if(planId)db.prepare('INSERT INTO plans VALUES(?,?,?)').run(planId,expires,JSON.stringify({
      policy:digest(policy),automatic,category,projectId,entries
    }));
    return {planId,expiresAt:planId?expires:null,category,estimatedBytes:bytes,skipped,
      entries:entries.map(({rootId,id,rel,bytes})=>({rootId,id,rel,bytes})),
      remainingBytes:Math.max(0,(targetBytes??0)-bytes),limitReached:entries.length>=limit};
  });
}

function removeBatch(root,entry,planId) {
  const src=safePath(root,entry.rel);
  const rel=entry.rel+'.removing-'+planId;
  const dest=path.join(root.dir,rel);
  if(fs.existsSync(dest))throw Error('pending cleanup already exists');
  fs.renameSync(src,dest);
  try {
    const snap=inspectBatch(root,entry,rel);
    if(snap.signature!==entry.signature||digest(snap.stamps)!==digest(entry.stamps))throw Error('changed during cleanup');
    // Delete exactly the checked files, keeping the manifest until the last step.
    const names=Object.keys(snap.stamps).sort((a,b)=>Number(a==='manifest.json')-Number(b==='manifest.json'));
    for(const name of names) {
      const file=safePath(root,rel+'/'+name,{directory:false});
      if(signature(regular(file))!==snap.stamps[name])throw Error('changed during cleanup');
      fs.unlinkSync(file);
    }
    fs.rmdirSync(dest);
  }catch(e){
    if(!fs.existsSync(src))fs.renameSync(dest,src);
    throw e;
  }
}

export function executeCleanup(planId,automatic=false) {
  if(!uuid.test(planId))throw Error('Invalid cleanup plan ID');
  return store(db=>{
    const saved=db.prepare('SELECT * FROM plans WHERE id=?').get(planId);
    if(!saved||saved.expires<=Date.now())throw Error('Unknown, consumed or expired cleanup plan');
    const plan=JSON.parse(saved.body),policy=readPolicy();
    if(plan.policy!==digest(policy)||plan.automatic!==automatic||automatic&&!trusted(policy))
      throw Error('Storage policy changed. Preview again.');
    db.prepare('DELETE FROM plans WHERE id=?').run(planId);
    const result={planId,automatic,deletedBytes:0,deleted:0,skipped:[],volumes:{}};
    for(const entry of plan.entries){
      try{
        const root=rootById(db,entry.rootId);
        if(!root||root.type!=='runtime'||plan.projectId!==undefined&&plan.projectId!==root.project)throw Error('unknown or reassigned root');
        const expected=plan.category==='temporary'?batch(db,root,entry.id,policy):cacheFile(db,root,entry.rel);
        if(digest(expected)!==digest(entry))throw Error('changed after preview');
        const volume=result.volumes[root.volume]??={before:freeBytes(root.dir)};
        if(entry.id) {
          removeBatch(root,entry,planId);
          db.prepare('DELETE FROM items WHERE id=?').run(entry.id);
        } else {
          const file=safePath(root,entry.rel,{directory:false});
          if(signature(regular(file))!==entry.signature)throw Error('file changed');
          fs.unlinkSync(file);
        }
        db.prepare('UPDATE roots SET scan=NULL WHERE id=?').run(root.id);
        result.deletedBytes+=entry.bytes;result.deleted++;
        volume.after=freeBytes(root.dir);
      }catch(e){result.skipped.push({rootId:entry.rootId,rel:entry.rel,reason:e.message});}
    }
    db.prepare('INSERT INTO audit VALUES(?,?)').run(Date.now(),JSON.stringify({
      planId,automatic,deletedBytes:result.deletedBytes,deleted:result.deleted,skipped:result.skipped.length,
      entries:plan.entries.map(e=>[e.rootId,e.id??hash(e.rel)])
    }));
    db.exec('DELETE FROM audit WHERE rowid NOT IN (SELECT rowid FROM audit ORDER BY rowid DESC LIMIT 200)');
    return result;
  });
}

export function automaticCleanup(rootId,targetBytes) {
  if(!trusted(readPolicy()))return;
  const plan=planCleanup({rootId,targetBytes},true);
  if(plan?.planId)return executeCleanup(plan.planId,true);
}

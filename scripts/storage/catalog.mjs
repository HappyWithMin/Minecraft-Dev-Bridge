import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {assertDir,layout,verifyScope,store,stamp,identity,stat,hash,currentRun,MiB,storageHome,policy} from './db.mjs';
import {budget,expiry,inspectBatch,reconcile,validCapture} from './ledger.mjs';

// Only a complete scan of the original location can reduce an imported charge.
// Keep missing rows as protected history: a restored file becomes billable again.
function importedChanges(ctx,items,scanned,historical){
  const found=new Map(historical.map(([,area,name,,volume,bytes])=>[area+'/'+name,{volume,bytes}]));
  const changes=[];
  for(const row of items){
    if(scanned.get(row.area)!==row.volume||row.reserved)continue;
    const sample=found.get(row.area+'/'+row.name);
    if(sample&&sample.volume!==row.volume)continue;
    let state=sample?'imported':'missing',signature=row.signature;
    if(sample&&row.area==='captures'&&row.retention==='temp'&&validCapture.test(row.name)){
      try{
        const snap=inspectBatch(ctx,row,{strict:true});
        if(snap.originalSignature===row.signature&&snap.bytes===sample.bytes){
          state='ready';signature=snap.signature;
        }
      }catch{/* Unknown or changed evidence stays protected. */}
    }
    const bytes=sample?.bytes??0;
    if(state!==row.state||bytes!==row.bytes)changes.push([state,bytes,signature,row.id,row.state,row.retention]);
  }
  return changes;
}

// Explicit inventory only. Ordinary status, input and capture polling never walk the laboratory.
export function refresh(ctx) {
  reconcile(ctx);
  const start=Date.now();
  const {previous,imported,origin}=store(ctx,db=>{
    const {legacyRoot}=db.prepare('SELECT legacyRoot FROM services WHERE service=?').get(ctx.service);
    return {
      previous:db.prepare('SELECT area,name,signature,sha FROM physical WHERE service=?').all(ctx.service),
      imported:db.prepare("SELECT * FROM objects WHERE service=? AND state IN ('imported','missing')").all(ctx.service),
      origin:legacyRoot?db.prepare('SELECT * FROM roots WHERE id=?').get(legacyRoot):null
    };
  });
  if(origin){
    const original=assertDir(origin.dir);
    if(origin.identity&&identity(original)!==origin.identity||String(original.dev)!==origin.volume)
      throw Error('Historical storage root changed; refusing to adjust charges');
  }
  const old=new Map(previous.map(f=>[f.area+'/'+f.name,f]));
  const measured=[],historical=[],scanned=new Map();
  let skipped=0,rehashed=0;
  const roots={...ctx.dirs,clientLogs:path.join(ctx.runtime,'client','logs')};
  if(ctx.shared&&!ctx.player){
    roots.bots=path.join(path.dirname(ctx.dirs.captures),'bots');
    roots.serverLogs=path.join(path.dirname(ctx.runtime),'server','logs');
  }
  for(const [area,root] of Object.entries(roots)){
    if(!stat(root)){
      // Do not infer deletion from an unavailable external evidence volume.
      if(imported.length&&root.startsWith(ctx.runtime+path.sep)&&stat(ctx.runtime)){
        let parent=path.dirname(root);
        while(parent!==ctx.runtime&&!stat(parent))parent=path.dirname(parent);
        scanned.set(area,String(assertDir(parent).dev));
      }
      continue;
    }
    const dirInfo=assertDir(root),before=skipped;
    const visit=(dir,rel='',depth=0)=>{
      if(depth>10){skipped++;return 0;}
      let size=0;
      for(const e of fs.readdirSync(dir,{withFileTypes:true})){
        const name=rel?rel+'/'+e.name:e.name,file=path.join(dir,e.name);
        if(e.isSymbolicLink()||area==='staged'&&!/^[\w.-]+\.jar$/i.test(name)){skipped++;continue;}
        const info=stat(file);
        if(!info||info.isSymbolicLink()){skipped++;continue;}
        let bytes;
        if(info.isDirectory())bytes=visit(file,name,depth+1);
        else if(info.isFile()){
          bytes=Number(info.size);
          const signature=stamp(info),cached=old.get(area+'/'+name);
          let sha=cached?.signature===signature?cached.sha:null;
          if(!sha&&area==='captures'&&/-shot-.*\/frame-0000\.png$/.test(name)&&bytes<=48*MiB){
            sha=hash(fs.readFileSync(file));rehashed++;
          }
          measured.push([ctx.service,area,name,String(info.dev),identity(info),bytes,signature,sha]);
        }else{skipped++;continue;}
        size+=bytes;
        if(depth===0){
          const kind=area==='captures'?(e.name.includes('-clip-')?'clip':e.name.includes('-shot-')?'shot':'capture'):
            area==='reports'&&name.includes('-motion-')?'motion':area;
          historical.push([ctx.service,area,name,kind,String(info.dev),bytes,Number(info.mtimeMs),stamp(info)]);
        }
      }
      return size;
    };
    visit(root);
    if(before===skipped)scanned.set(area,String(dirInfo.dev));
  }
  // A replacement evidence directory on the same disk tells us nothing about
  // v1/v2 files under the old runtime. Leave their charges and protection intact.
  if(origin){
    if(path.relative(path.join(ctx.runtime,'client','screenshots','captures'),roots.captures))scanned.delete('captures');
    if(path.relative(path.join(ctx.runtime,'reports'),roots.reports))scanned.delete('reports');
  }
  const changes=importedChanges(ctx,imported,scanned,historical);
  return store(ctx,db=>{
    const prior=db.prepare('SELECT lastScan FROM services WHERE service=?').get(ctx.service);
    if(prior.lastScan>start)throw Error('Newer inventory already committed');
    db.prepare('DELETE FROM physical WHERE service=?').run(ctx.service);
    const put=db.prepare('INSERT INTO physical VALUES(?,?,?,?,?,?,?,?)');
    for(const row of measured)put.run(...row);
    const adjust=db.prepare("UPDATE objects SET state=?,bytes=?,signature=? WHERE id=? AND state=? AND retention=?");
    let adjusted=0;
    for(const row of changes)adjusted+=adjust.run(...row).changes;
    const insert=db.prepare("INSERT INTO objects(id,service,area,name,kind,run,volume,retention,state,bytes,created,finished,signature) VALUES(?,?,?,?,?,'legacy',?,'keep','legacy',?,?,?,?) ON CONFLICT(service,area,name) DO UPDATE SET bytes=excluded.bytes,signature=excluded.signature WHERE objects.state='legacy'");
    const names=new Set();
    for(const [service,area,name,kind,volume,bytes,mtime,signature] of historical){
      names.add(area+'/'+name);
      insert.run(randomUUID(),service,area,name,kind,volume,bytes,mtime,mtime,signature);
    }
    const remove=db.prepare("DELETE FROM objects WHERE id=? AND state!='pending'");
    for(const r of db.prepare('SELECT id,area,name,state,created FROM objects WHERE service=?').all(ctx.service)){
      if(r.created>=start||['pending','imported','missing'].includes(r.state)||names.has(r.area+'/'+r.name))continue;
      if(roots[r.area]&&!stat(path.join(roots[r.area],r.name)))remove.run(r.id);
    }
    db.prepare('UPDATE services SET lastScan=? WHERE service=?').run(Date.now(),ctx.service);
    return {files:measured.length,skipped,rehashed,adjusted};
  });
}
export function storageStatus(c,args={}){
  const {refresh:scan=false,details=false,limit=10,offset=0}=args;
  const ctx=layout(c),scope=verifyScope(ctx,c,args);
  const values=[ctx.service];
  let filter='service=?';
  for(const [key,column] of [['volume','volume'],['kind','kind'],['runId','run']]){
    if(args[key]!==undefined){filter+=' AND '+column+'=?';values.push(args[key]);}
  }
  const scanned=scan?refresh(ctx):undefined;
  if(!scan)reconcile(ctx);
  return store(ctx,db=>{
    let volumePath=ctx.dirs.captures;
    while(!stat(volumePath)&&path.dirname(volumePath)!==volumePath)volumePath=path.dirname(volumePath);
    const b=budget(db,ctx,volumePath);
    const usage=db.prepare("SELECT count(*) items,coalesce(sum(CASE WHEN state='legacy' THEN bytes ELSE 0 END),0) legacyBytes,coalesce(sum(CASE WHEN state!='legacy' THEN bytes ELSE 0 END),0) managedBytes,coalesce(sum(reserved),0) reservedBytes,coalesce(sum(CASE WHEN retention='keep' OR state NOT IN ('ready','pending') THEN bytes ELSE 0 END),0) protectedBytes,coalesce(sum(CASE WHEN retention='temp' AND state='ready' THEN bytes ELSE 0 END),0) temporaryBytes FROM objects WHERE "+filter).get(...values);
    const {lastScan,binding,legacyRoot}=db.prepare('SELECT lastScan,binding,legacyRoot FROM services WHERE service=?').get(ctx.service);
    const physical=db.prepare('SELECT coalesce(sum(bytes),0) bytes FROM (SELECT max(bytes) bytes FROM physical WHERE service=? GROUP BY physicalId)').get(ctx.service).bytes;
    const dup=db.prepare('SELECT coalesce(sum(n),0) n FROM (SELECT count(*)-1 n FROM physical WHERE service=? AND sha IS NOT NULL GROUP BY sha)').get(ctx.service).n;
    const {limits,used}=b,{cleanupMode}=ctx.policy;
    const categories=Object.fromEntries(db.prepare('SELECT area,sum(bytes) bytes FROM objects WHERE '+filter+' GROUP BY area').all(...values).map(r=>[r.area,r.bytes]));
    const result={...scope,volume:b.volume,cleanupMode,usage,totals:usage,categories,projectUsedBytes:used.project,
      accountUsedBytes:used.account,accountLimitBytes:limits.accountMiB*MiB,volumeUsedBytes:used.volume,volumeLimitBytes:limits.volumeMiB*MiB,
      sharedUsedBytes:used.shared,sharedLimitBytes:limits.sharedMiB*MiB,sharedRemainingBytes:limits.sharedMiB*MiB-used.shared,
      projectLimitBytes:limits.projectMiB*MiB,remaining:b.remaining,availableBytes:b.available,freeBytes:b.free,warnings:b.warnings,
      inventory:lastScan?{asOf:lastScan,physicalBytes:physical,duplicateShots:dup,...scanned}:null};
    // Keep the v2 array and entry names without granting access to other bindings.
    const projectId=scope.projectId,serviceId=binding??scope.serviceId,rootId=legacyRoot??scope.rootId;
    result.nodeId=db.prepare('SELECT node FROM meta').get().node;
    result.asOf=Date.now();
    result.errors=[];
    result.projects=[{...usage,projectId,limitBytes:result.projectLimitBytes,usedBytes:used.project,
      remainingBytes:b.remaining.project,overLimitBytes:Math.max(0,-b.remaining.project)}];
    result.services=[{...usage,serviceId,projectId}];
    result.volumes=db.prepare("SELECT volume,count(*) items,sum(CASE WHEN state!='legacy' THEN bytes ELSE 0 END) managedBytes,sum(reserved) reservedBytes FROM objects WHERE "+filter+" GROUP BY volume").all(...values);
    if(!result.volumes.length&&!args.volume)result.volumes.push({volume:b.volume,items:0,managedBytes:0,reservedBytes:0});
    for(const v of result.volumes)if(v.volume===b.volume)Object.assign(v,{usedBytes:used.volume,limitBytes:result.volumeLimitBytes,freeBytes:b.free});
    result.directories=[{projectId,serviceId,rootId,environment:scope.environment,volume:b.volume,path:ctx.runtime,usage,
      budget:{limits,remaining:b.remaining,freeBytes:b.free,availableBytes:b.available,warnings:b.warnings},inventory:result.inventory}];
    if(details){
      const rows=db.prepare('SELECT id,name,area,kind,run,volume,state,bytes,reserved,retention,finished,released FROM objects WHERE '+filter+' ORDER BY created DESC,id LIMIT ? OFFSET ?').all(...values,limit+1,offset);
      result.entries=rows.slice(0,limit).map(r=>({...r,eligibleAt:expiry(r,ctx.policy),rootId,projectId,serviceId,
        player:ctx.player??c.username,runId:r.run,reservedBytes:r.reserved,finishedAt:r.finished,
        relativePath:ctx.dirs[r.area]?path.relative(c.base?.runtimeDir??ctx.runtime,path.join(ctx.dirs[r.area],r.name)).split(path.sep).join('/'):undefined}));
      result.nextOffset=rows.length>limit?offset+limit:null;
    }
    return result;
  });
}
export function runSummary(c){
  const ctx=layout(c),run=currentRun(ctx)?.runId;
  reconcile(ctx);
  if(!run)return;
  return store(ctx,db=>{
    const rows=db.prepare("SELECT kind,count(*) count,sum(bytes) bytes,sum(reserved) reserved FROM objects WHERE service=? AND run=? GROUP BY kind").all(ctx.service,run);
    return {runId:run,outputs:rows.reduce((n,r)=>n+r.count,0),bytes:rows.reduce((n,r)=>n+r.bytes,0),
      reservedBytes:rows.reduce((n,r)=>n+r.reserved,0),byKind:Object.fromEntries(rows.map(r=>[r.kind,r.count]))};
  });
}
export function packBudget(ctx,overrides={}){
  const cap=Math.floor(ctx.policy.limits.packMiB*MiB);
  const elsewhere=store(ctx,db=>db.prepare("SELECT coalesce(sum(n),0) n FROM (SELECT max(p.bytes) n FROM physical p JOIN services s ON s.service=p.service WHERE s.project=? AND s.service<>? AND p.area='downloads' GROUP BY p.physicalId)").get(ctx.project,ctx.service).n);
  return {pruneOnLaunch:overrides.pruneOnLaunch===true,maxFiles:overrides.maxFiles??12,maxBytes:Math.min(overrides.maxBytes??cap,Math.max(0,cap-elsewhere)),
    minFreeBytes:Math.ceil(ctx.policy.limits.minFreeMiB*MiB)};
}
export function overall(ctx,projectOnly=false){
  return store(ctx,db=>totalsFor(db,projectOnly?ctx.project:null));
}
function totalsFor(db,id){
  return {
    ...db.prepare("SELECT count(*) services,count(DISTINCT project) projects FROM services WHERE (? IS NULL OR project=?)").get(id,id),
    ...db.prepare("SELECT count(*) items,coalesce(sum(bytes),0) bytes,coalesce(sum(reserved),0) reservedBytes,coalesce(sum(CASE WHEN state='legacy' THEN 1 ELSE 0 END),0) legacy FROM objects JOIN services USING(service) WHERE (? IS NULL OR project=?)").get(id,id),
    ...db.prepare('SELECT count(*) files,coalesce(sum(n),0) uniquePhysicalBytes FROM (SELECT physicalId,max(bytes) n FROM physical JOIN services USING(service) WHERE (? IS NULL OR project=?) GROUP BY physicalId)').get(id,id),
    journal:db.prepare('PRAGMA journal_mode').get().journal_mode,
    integrity:db.prepare('PRAGMA quick_check').get().quick_check
  };
}
export function accountSummary(detail=false){
  const home=storageHome(),p=policy(home),ctx={home};
  return store(ctx,db=>{
    const totals=totalsFor(db,null);
    const projects=db.prepare("SELECT project projectId,count(DISTINCT service) roots,sum(bytes+reserved) usedBytes FROM objects JOIN services USING(service) WHERE state!='legacy' GROUP BY project ORDER BY usedBytes DESC").all();
    for(const row of projects)row.limitBytes=(p.projects[row.projectId]?.projectMiB??p.limits.projectMiB)*MiB;
    const volumes=db.prepare("SELECT volume,sum(n) usedBytes FROM (SELECT volume,bytes+reserved n FROM objects WHERE state!='legacy' UNION ALL SELECT volume,bytes FROM shared_files) GROUP BY volume").all();
    const shared=db.prepare('SELECT count(*) files,coalesce(sum(bytes),0) usedBytes FROM shared_files').get();
    const usedBytes=volumes.reduce((sum,row)=>sum+row.usedBytes,0);
    const roots=detail?db.prepare('SELECT service,project,runtime,lastScan FROM services ORDER BY project,runtime').all():undefined;
    const services=db.prepare(`SELECT s.service serviceId,s.project projectId,count(o.id) items,
      coalesce(sum(o.bytes),0) managedBytes,coalesce(sum(o.reserved),0) reservedBytes,
      coalesce(sum(CASE WHEN o.retention='keep' OR o.state!='ready' THEN o.bytes ELSE 0 END),0) protectedBytes,
      coalesce(sum(CASE WHEN o.retention='temp' AND o.state='ready' THEN o.bytes ELSE 0 END),0) temporaryBytes,
      coalesce(sum(CASE WHEN o.retention='temp' AND o.state='ready' AND
        coalesce(o.released+?,o.finished+CASE WHEN o.kind='clip' THEN ? ELSE ? END)<=? THEN o.bytes ELSE 0 END),0) expiredBytes
      FROM services s LEFT JOIN objects o ON o.service=s.service AND o.state!='legacy' GROUP BY s.service`)
      .all(p.retention.releaseGraceMinutes*60000,p.retention.clipHours*3600000,p.retention.temporaryHours*3600000,Date.now());
    const {node:nodeId}=db.prepare('SELECT node FROM meta').get();
    return {version:1,nodeId,asOf:Date.now(),policyVersion:p.version,partial:false,services,totals,limits:p.limits,usedBytes,projects,volumes,shared,roots};
  });
}

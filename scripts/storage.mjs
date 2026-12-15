import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {assertRoot,home,live,MiB,readPolicy,store,uuid} from './storage/db.mjs';
import {clientRel,inspectBatch,inventory,launchInfo,regular,safePath} from './storage/files.mjs';
import {abort,balances,expiry,findRoot,register,reserve,settle,settlePending,usageIndex} from './storage/ledger.mjs';
import {automaticCleanup} from './storage/cleanup.mjs';
export {register,reserve,commit,abort,retain,writeProtected,replaceProtected} from './storage/ledger.mjs';
export {planCleanup,executeCleanup} from './storage/cleanup.mjs';

export async function withLaunch(c,start) {
  const root=register(c);
  automaticCleanup(root.id);
  store(db=>{
    const claim=db.prepare('SELECT pid FROM launching WHERE root=?').get(root.id);
    if(claim&&live(claim.pid)!==false)throw Error('Client launch already in progress');
    db.prepare('INSERT OR REPLACE INTO launching VALUES(?,?)').run(root.id,process.pid);
    safePath(root,clientRel(c),{create:true});
  });
  try{return await start();}
  finally{store(db=>db.prepare('DELETE FROM launching WHERE root=? AND pid=?').run(root.id,process.pid));}
}

export function beginCapture(c,options,single,retention='keep') {
  const root=register(c),id=randomUUID(),client=clientRel(c);
  const frames=single?1:Math.ceil(options.fps*options.durationMs/1000);
  const info=launchInfo(root,client);
  const request={id,providerId:'capture',kind:single?'screenshot':'capture',player:c.username??null,
    runId:uuid.test(info?.runId)?info.runId:randomUUID(),rel:client+'/screenshots/captures/'+id,
    bytes:5*options.width*options.height*frames+MiB,retention};
  try{return reserve(root.id,request);}
  catch(e) {
    if(e.code!=='STORAGE_LIMIT'||!automaticCleanup(root.id,e.shortfall)?.deletedBytes)throw e;
    return reserve(root.id,request);
  }
}
export async function capture(c,options,single,retention,rpc) {
  const ticket=beginCapture(c,options,single,retention);
  let result;
  try {
    result=await rpc(c,single?'screenshot':'capture_start',{...options,storageId:ticket.id,
      runId:ticket.runId,retention:ticket.retention,minFreeBytes:ticket.minFreeBytes});
  }catch(e){
    // A lost response may leave a live recorder. Keep its reservation until reconciliation.
    if(!/timeout|timed out|aborted|socket|other side closed/i.test(e.cause?.message??e.message))abort(ticket.id);
    throw e;
  }
  const id=single?result.captureId:result.id;
  if(id!==ticket.id){
    abort(ticket.id);
    return {...result,storage:{retention:'keep',warning:'Older client. Restart to enable storage accounting.'}};
  }
  const storage=finishCapture(c,id);
  return {...result,storage:{...storage,reservationBytes:ticket.bytes,warnings:ticket.warnings}};
}
export function finishCapture(c,id) {
  if(!uuid.test(id))return;
  return store(db=>{
    const root=findRoot(db,c);
    if(!root)return;
    const row=()=>db.prepare('SELECT i.*,EXISTS(SELECT 1 FROM refs WHERE item=i.id) pinned FROM items i WHERE id=? AND root=? AND rel=?')
      .get(id,root.id,clientRel(c)+'/screenshots/captures/'+id);
    const before=row();
    if(!before)return;
    if(before.state==='pending')settle(db,before,root);
    // Reading a saved frame must not rescan the entire sequence. A later
    // explicit refresh accounts for viewers generated after CLI settlement.
    const item=row();
    if(!item)return;
    return {rootId:root.id,projectId:root.project,serviceId:root.service,bytes:item.bytes,retention:item.pinned?'keep':item.retention,
      state:item.state,eligibleAt:expiry(item,readPolicy(),item.pinned)};
  });
}

function reconcile(root) {
  const items=store(db=>db.prepare("SELECT * FROM items WHERE root=? AND state!='pending'").all(root.id));
  const changes=[];
  for(const item of items){
    try{
      const file=safePath(root,item.rel,{directory:item.provider==='capture'});
      const bytes=item.provider==='capture'?inspectBatch(root,item).bytes:Number(regular(file).size);
      if(bytes!==item.bytes)changes.push({item,bytes});
    }catch(e){
      if(e.code==='ENOENT'&&!fs.existsSync(path.join(root.dir,item.rel)))changes.push({item,missing:true});
    }
  }
  if(changes.length)store(db=>{
    assertRoot(root);
    for(const {item,bytes,missing} of changes) {
      if(missing&&!fs.existsSync(path.join(root.dir,item.rel)))db.prepare('DELETE FROM items WHERE id=?').run(item.id);
      else if(!missing)db.prepare('UPDATE items SET bytes=? WHERE id=? AND bytes=?').run(bytes,item.id,item.bytes);
    }
  });
}

const newTotals=()=>({managedBytes:0,reservedBytes:0,protectedBytes:0,temporaryBytes:0,expiredBytes:0,items:0});
function add(t,s){for(const k of Object.keys(newTotals()))t[k]+=s[k];}
export function storageStatus({projectId,serviceId,rootId,volume,environment,player,kind,runId,refresh=false,details=false,offset=0,limit=50}={}) {
  const policy=readPolicy();
  const selected=db=>db.prepare('SELECT * FROM roots ORDER BY project,service,dir').all()
    .filter(r=>(projectId===undefined||r.project===projectId)&&(!serviceId||r.service===serviceId)&&(!rootId||r.id===rootId)&&(!volume||r.volume===volume)&&(!environment||r.environment===environment));
  const links=new Set(),errors=[];
  // Directory walks can be expensive. They are opt-in and never hold the accounting lock.
  if(refresh)for(const root of store(selected))try{
    assertRoot(root);
    reconcile(root);
    if(root.type!=='external'){
      root.scan=JSON.stringify(inventory(root,links));
      store(db=>db.prepare('UPDATE roots SET scan=? WHERE id=?').run(root.scan,root.id));
    }
  }catch(e){errors.push({rootId:root.id,error:e.message});}
  return store(db=>{
    settlePending(db);
    const roots=selected(db);
    const nodeId=db.prepare('SELECT node FROM meta').get().node;
    const totals=newTotals(),projects=new Map(),services=new Map(),volumes=new Map(),directories=[],entries=[],usageByScope=usageIndex(db);
    const diskInventory={measuredBytes:0,files:0,skipped:0,unmeasuredRoots:0,categories:{}};
    let matched=0;
    for(const root of roots) {
      const usage=newTotals();
      const query=db.prepare(`SELECT i.*,EXISTS(SELECT 1 FROM refs WHERE item=i.id) pinned
        FROM items i WHERE root=? ORDER BY created DESC`);
      for(const item of query.iterate(root.id)){
        if(player&&item.player!==player||kind&&item.kind!==kind||runId&&item.run!==runId)continue;
        const due=expiry(item,policy,item.pinned);
        const temporary=due!==null;
        usage.items++;usage.managedBytes+=item.bytes;usage.reservedBytes+=item.reserved;
        if(!temporary)usage.protectedBytes+=item.bytes;
        else {usage.temporaryBytes+=item.bytes;if(due<=Date.now())usage.expiredBytes+=item.bytes;}
        if(details&&matched>=offset&&entries.length<limit)entries.push({id:item.id,rootId:root.id,projectId:root.project,runId:item.run,player:item.player,
          kind:item.kind,state:item.state,bytes:item.bytes,reservedBytes:item.reserved,retention:item.pinned?'keep':item.retention,
          relativePath:item.rel,finishedAt:item.finished,eligibleAt:due});
        matched++;
      }
      let budget=null;
      try{assertRoot(root);budget=balances(db,root,policy,'capture',usageByScope);}
      catch(e){errors.push({rootId:root.id,error:e.message});}
      const scan=root.scan?JSON.parse(root.scan):null;
      if(root.type!=='external'){
        if(!scan)diskInventory.unmeasuredRoots++;
        else {
          diskInventory.measuredBytes+=scan.bytes;
          diskInventory.files+=scan.files;
          diskInventory.skipped+=scan.skipped;
          for(const [k,v] of Object.entries(scan.categories))diskInventory.categories[k]=(diskInventory.categories[k]??0)+v;
        }
      }
      directories.push({rootId:root.id,projectId:root.project,serviceId:root.service,type:root.type,environment:root.environment,volume:root.volume,
        path:root.dir,lastRegisteredAt:root.seen,usage,budget,inventory:scan});
      if(!projects.has(root.project))projects.set(root.project,{projectId:root.project,...newTotals()});
      const project=projects.get(root.project);
      if(budget&&project.limitBytes===undefined){
        project.limitBytes=Math.floor(budget.limits.projectMiB*MiB);
        // Quota usage stays project-wide even when the caller selects one player or service.
        project.usedBytes=usageByScope.projects.get(root.project)??0;
        project.remainingBytes=budget.remaining.project;
        project.overLimitBytes=Math.max(0,-project.remainingBytes);
      }
      add(project,usage);
      if(!services.has(root.service))services.set(root.service,{serviceId:root.service,projectId:root.project,...newTotals()});
      if(!volumes.has(root.volume))volumes.set(root.volume,{volume:root.volume,freeBytes:budget?.freeBytes,...newTotals()});
      add(services.get(root.service),usage);add(volumes.get(root.volume),usage);add(totals,usage);
    }
    return {nodeId,asOf:Date.now(),policyPath:path.join(home(),'policy.json'),cleanupMode:policy.cleanupMode,
      totals,inventory:diskInventory,projects:[...projects.values()],services:[...services.values()],volumes:[...volumes.values()],directories,errors,
      ...(details?{entries,nextOffset:matched>offset+limit?offset+limit:null}:{})};
  });
}

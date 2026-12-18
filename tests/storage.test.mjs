import {isolateStorage} from './isolate-storage.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {layout,store,defaults,MiB,indexPath,identity,stamp,hash,stat} from '../scripts/storage/db.mjs';
import {reserve,settle,retain,writeProtected,capture,reconcile,abandon} from '../scripts/storage/ledger.mjs';
import {overall,refresh,storageStatus} from '../scripts/storage/catalog.mjs';
import {planCleanup,executeCleanup,withLaunch} from '../scripts/storage/cleanup.mjs';
import {execute,preflight} from '../scripts/tools.mjs';
import {removeTree} from '../scripts/copy-tree.mjs';

function fixture(t){
 const home=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'bridge-空间-')));
  isolateStorage(t,home);
 const old=process.env.MCTESTLAB_HOME;
 process.env.MCTESTLAB_HOME=home;
 t.after(()=>{if(old===undefined)delete process.env.MCTESTLAB_HOME;else process.env.MCTESTLAB_HOME=old;
   assert.ok(path.basename(home).startsWith('bridge-空间-'));removeTree(home);});
 const config=(n,projectId='p1')=>{
  const base=path.join(home,'instances',n),runtimeDir=path.join(base,'bridge'),captureDir=path.join(home,'evidence',n),projectRoot=path.join(home,'work',n);
  const c={projectRoot,runtimeDir,captureDir,reportDir:path.join(captureDir,'reports'),serverDir:path.join(base,'server'),projectId};
  for(const d of [projectRoot,c.serverDir,c.reportDir,path.join(runtimeDir,'client'),path.join(captureDir,'captures')])fs.mkdirSync(d,{recursive:true});
  fs.writeFileSync(path.join(runtimeDir,'client','launch-state.json'),JSON.stringify({gameDir:path.join(runtimeDir,'client'),startedAt:new Date().toISOString(),runId:randomUUID(),pid:2000000000}));
  return c;
 };
 const policy=(o={})=>fs.writeFileSync(path.join(home,'storage','policy.json'),JSON.stringify({limits:{minFreeMiB:0,warnFreeMiB:0},...o}));
 fs.mkdirSync(path.join(home,'storage'));policy();
 return {c:config('A'),config,policy,home};
}
function fake(c,{retention='temp',data='image',fail=false}={}){
 const ctx=layout(c),name='20261218-000000-shot-probe-'+randomUUID().slice(0,8);
 const t=reserve(ctx,'captures',name,'shot',32*1024,{retention});
 const dir=path.join(ctx.dirs.captures,name);
 fs.mkdirSync(dir);fs.writeFileSync(path.join(dir,'frame-0000.png'),data);
 const m={storageVersion:1,runId:t.run,retention,id:name,terminal:true,state:fail?'failed':'completed',writeFailures:0,error:null,inFlight:0,
   savedFrames:1,frames:[{file:'frame-0000.png',sampleIndex:0}]};
 fs.writeFileSync(path.join(dir,'manifest.json'),JSON.stringify(m));
 return {ctx,name,dir,t,m};
}
const expire={retention:{temporaryHours:0,clipHours:0,releaseGraceMinutes:0}};
test('WAL, stable service and cross-process quota reservations under one project',async t=>{
 const {c,config,policy}=fixture(t);const b=config('B'),z=config('Z','other');
 policy({limits:{projectMiB:1,minFreeMiB:0}});
 const module=new URL('../scripts/storage/ledger.mjs',import.meta.url).href,db=new URL('../scripts/storage/db.mjs',import.meta.url).href;
 const start=(cfg)=>new Promise((resolve,reject)=>{
   const p=spawn(process.execPath,['--input-type=module','-e',"import{reserve}from '"+module+"';import{layout}from '"+db+"';try{reserve(layout(JSON.parse(process.argv[1])),'reports','apply.json','scenario',800000);console.log('ok')}catch(e){console.log(e.bridgeCode||e.message)}",JSON.stringify(cfg)],{windowsHide:true,stdio:['ignore','pipe','ignore']});
   let txt='';p.stdout.on('data',s=>txt+=s);p.once('error',reject);p.once('close',()=>resolve(txt.trim()));
 });
 assert.deepEqual((await Promise.all([start(c),start(b)])).sort(),['STORAGE_LIMIT','ok']);
 assert.equal(overall(layout(c)).journal,'wal');
 assert.notEqual(layout(c).service,layout(b).service);
 assert.equal(storageStatus(c).remaining.project,MiB-800000);
 assert.ok(reserve(layout(z),'reports','separate.json','scenario',800000).id);
});
test('legacy captures, reports, bot evidence and custom caches are inventoried without charge or deletion',t=>{
 const {c}=fixture(t);const d=path.join(c.captureDir,'captures','old');
 fs.mkdirSync(d);fs.writeFileSync(path.join(d,'frame.png'),'legacy');
 fs.writeFileSync(path.join(c.reportDir,'old.json'),'report');
 const ctx=layout(c);refresh(ctx);const status=storageStatus(c);
 assert.equal(status.usage.legacyBytes,12);assert.equal(status.usage.managedBytes,0);
 assert.equal(status.inventory.physicalBytes,12);assert.equal(planCleanup(c).planId,null);
 assert.equal(refresh(ctx).rehashed,0);assert.ok(fs.existsSync(d));
});
test('terminal batch settlement, byte duplicate detection and one-use plan',t=>{
 const {c,policy}=fixture(t);policy(expire);
 const a=fake(c),b=fake(c);assert.equal(settle(a.ctx,a.name).state,'ready');
 assert.equal(settle(b.ctx,b.name).duplicateOf,a.name);
 assert.equal(storageStatus(c).usage.reservedBytes,0);
 const p=planCleanup(c);assert.equal(p.entries.length,2);
 retain(a.ctx,{id:a.name,action:'keep'});
 const r=executeCleanup(c,p.planId);assert.equal(r.deleted,1);assert.ok(fs.existsSync(a.dir));assert.ok(!fs.existsSync(b.dir));
 assert.throws(()=>executeCleanup(c,p.planId),/expired/);
 assert.throws(()=>retain(a.ctx,{id:a.name,action:'release'}),/Protected/);
});
test('failed, protected, changed, busy and unrecognized captures cannot be removed',t=>{
 const {c,policy}=fixture(t);policy(expire);
 const a=fake(c),b=fake(c,{fail:true}),k=fake(c,{retention:'keep'});
 assert.equal(settle(b.ctx,b.name).state,'incomplete');reconcile(k.ctx);
 const p=planCleanup(c);assert.equal(p.entries.length,1);
 fs.writeFileSync(path.join(a.dir,'note.txt'),'user');
 assert.equal(executeCleanup(c,p.planId).deleted,0);
 const x=fake(c);settle(x.ctx,x.name);
 const plan=planCleanup(c);fs.writeFileSync(path.join(c.runtimeDir,'client','launch-state.json'),JSON.stringify({pid:process.pid,gameDir:path.join(c.runtimeDir,'client')}));
 assert.equal(planCleanup(c).planId,null);assert.throws(()=>executeCleanup(c,plan.planId),/active/);
 for(const item of [a,b,k,x])assert.ok(fs.existsSync(item.dir));
});
test('automatic cleanup is scoped, expiry and grace are distinct, new requests do not shorten grace',async t=>{
 const {c,config,policy}=fixture(t);policy({cleanupMode:'auto',retention:{temporaryHours:0,releaseGraceMinutes:15}});
 const a=fake(c),b=fake(config('B')),d=fake(c);reconcile(a.ctx);reconcile(b.ctx);
 const retained=retain(a.ctx,{id:a.name,action:'release'});
 assert.ok(retained.eligibleAt>Date.now());
 assert.equal(retain(a.ctx,{id:a.name,action:'release'}).eligibleAt,retained.eligibleAt);
 const res=await withLaunch(c,async()=>({started:true}));
 assert.equal(res.cleanup.deleted,1);assert.ok(!fs.existsSync(d.dir));assert.ok(fs.existsSync(a.dir));assert.ok(fs.existsSync(b.dir));
});
test('unchanged capture request is idempotent, rejected reservations never execute the caller',async t=>{
 const {c,policy}=fixture(t);policy({limits:{projectMiB:1,minFreeMiB:0}});
 let calls=0;
 await assert.rejects(capture(c,{width:1920,height:1080},true,'keep',()=>{calls++}),e=>e.bridgeCode==='STORAGE_LIMIT'&&e.details.shortfall>0);
 assert.equal(calls,0);
 const ctx=layout(c),ticket=reserve(ctx,'reports','one.json','motion',700);
 assert.equal(reserve(ctx,'reports','one.json','motion',700,{requestId:ticket.id}).id,ticket.id);
 abandon(ctx,ticket);assert.equal(storageStatus(c).usage.reservedBytes,0);
 assert.throws(()=>preflight([{tool:'mc_screenshot',args:{retention:'temp'}}]),/temporary/);
 assert.throws(()=>preflight([{tool:'mc_storage_clean',args:{planId:'x'}}]),/not allowed/);
});
test('quota shortfall preserves staged JARs, status and cleanup paths remain available',async t=>{
 const {c,policy}=fixture(t);const dest=path.join(c.serverDir,'plugins','update','x.jar');
 writeProtected(c,'staged',dest,'staged',Buffer.from('old'),{replace:true});
 policy({limits:{projectMiB:0}});
 assert.throws(()=>writeProtected(c,'staged',dest,'staged',Buffer.from('new'),{replace:true}),/quota/);
 assert.equal(fs.readFileSync(dest,'utf8'),'old');
 assert.equal((await execute('mc_storage_status',{},c)).availableBytes,0);
 assert.equal((await execute('mc_status',{},c)).available,false);
});
test('power-loss residue and changed policy never turn evidence into expired temporary files',t=>{
 const {c,policy}=fixture(t);policy(expire);const a=fake(c);
 const p=planCleanup(c);policy({});
 assert.throws(()=>executeCleanup(c,p.planId),/policy/);
 const b=fake(c);fs.unlinkSync(path.join(b.dir,'manifest.json'));
 store(b.ctx,db=>db.prepare('UPDATE objects SET created=0 WHERE id=?').run(b.t.id));reconcile(b.ctx);
 const s=storageStatus(c,{details:true});
 assert.equal(s.entries.find(e=>e.name===b.name).state,'incomplete');assert.ok(fs.existsSync(a.dir));
});

test('independent runtimes, shared lab and players charge the same mapped project across services',t=>{
  const {c,home,policy}=fixture(t);
  const independent={runtimeDir:path.join(home,'separate'),serverDir:path.join(home,'work','A','servers','one'),serviceId:'local'};
  const second={...independent,runtimeDir:path.join(home,'elsewhere')};
  policy({projectRoots:{other:[path.join(home,'work')],p1:[path.join(home,'work','A')]},
    limits:{projectMiB:1,minFreeMiB:0},projects:{p1:{projectMiB:2}}});
  const ctx=layout(independent);
  assert.equal(ctx.project,'p1');
  assert.equal(layout(c).home,ctx.home);
  assert.equal(layout({runtimeDir:path.join(home,'unknown')}).project,'unassigned');
  assert.deepEqual([defaults.limits.accountMiB,defaults.limits.volumeMiB,defaults.limits.projectMiB,defaults.limits.sharedMiB],[102400,81920,30720,30720]);
  reserve(ctx,'reports','a','report',MiB);
  reserve(layout(second),'reports','b','report',MiB);
  assert.equal(storageStatus(c).remaining.project,0);
  assert.throws(()=>reserve(layout(c),'reports','c','report',1),e=>e.details.scopes.includes('project'));
  assert.equal(layout({...independent,projectId:'other'}).policy.limits.projectMiB,1);
  assert.throws(()=>storageStatus({...independent,projectId:'other'}),e=>e.bridgeCode==='STORAGE_OWNER');
});
test('shared allowance is separate, verified, idempotent and subject to disk and account caps',async t=>{
  const {admitShared,syncShared,admitLaunch}=await import('../scripts/storage/shared.mjs');
  const {hash}=await import('../scripts/storage/db.mjs');
  const {accountSummary}=await import('../scripts/storage/catalog.mjs');
  const {home,policy,c}=fixture(t);
  const dir=path.join(home,'servers','paper-26.4'),jar=path.join(dir,'paper-26.4-1.jar'),repo=jar.slice(0,-4);
  fs.mkdirSync(repo,{recursive:true});fs.writeFileSync(path.join(repo,'.ready'),'');
  fs.writeFileSync(jar,'paper');
  fs.writeFileSync(path.join(dir,'meta.json'),JSON.stringify({project:'paper',mcVersion:'26.4',buildId:1,jarName:path.basename(jar),sha256:hash('paper')}));
  for(const name of ['shared','account','volume']){
    policy({limits:{[name+'MiB']:0,minFreeMiB:0}});
    assert.throws(()=>admitShared(home,jar),e=>e.details.scopes.includes(name));
  }
  policy({limits:{projectMiB:0,minFreeMiB:0}});
  assert.ok(admitShared(home,jar).added);
  assert.equal(admitShared(home,jar).added,false);
  assert.equal(storageStatus(c).sharedLimitBytes,30*1024**3);
  assert.equal(storageStatus(c).projectUsedBytes,0);
  assert.equal(storageStatus(c).volumeUsedBytes,5);
  const client='clients/versions/26.4/26.4.jar';
  fs.mkdirSync(path.dirname(path.join(home,client)),{recursive:true});fs.writeFileSync(path.join(home,client),'client');
  fs.writeFileSync(path.join(home,'storage','shared.json'),JSON.stringify({[client]:hash('client')}));
  policy({limits:{sharedMiB:10/MiB,minFreeMiB:0}});
  assert.throws(()=>syncShared(home),e=>e.details.scopes.includes('shared'));
  assert.equal(accountSummary().shared.usedBytes,5);
  policy();
  admitLaunch(home,{...c,minecraftRoot:path.join(home,'clients')},[path.join(home,client)]);
  assert.equal(syncShared(home),2);
  assert.equal(accountSummary().usedBytes,11);
  assert.throws(()=>layout({...c,reportDir:dir}),e=>e.bridgeCode==='STORAGE_OWNER');
  assert.throws(()=>layout({runtimeDir:path.join(home,'clients','arbitrary')}),e=>e.bridgeCode==='STORAGE_OWNER');
  const plugin=path.join(c.serverDir,'plugin.jar');fs.writeFileSync(plugin,'paper');
  assert.throws(()=>admitShared(home,plugin),/Only prepared/);
  fs.writeFileSync(jar,'tamper');assert.throws(()=>admitShared(home,jar),/digest/);
  fs.unlinkSync(jar);fs.unlinkSync(path.join(dir,'meta.json'));
  syncShared(home);assert.equal(storageStatus(c).accountUsedBytes,6);
  policy({limits:{accountMiB:1,minFreeMiB:0}});
  assert.throws(()=>reserve(layout(c),'reports','test','report',MiB),e=>e.details.scopes.includes('account'));
});
test('v2 import retains references, per-volume totals and protected batches across repeated opens',async t=>{
  const {DatabaseSync}=await import('node:sqlite');
  const {home,policy}=fixture(t),runtime=path.join(home,'independent');
  fs.mkdirSync(runtime);policy({limits:{serviceMiB:1,minFreeMiB:0}});
  const db=new DatabaseSync(path.join(home,'storage','index.sqlite'));
  db.exec("CREATE TABLE roots(id,dir,service,project,volume,server,environment,type); CREATE TABLE items(id,root,rel,kind,run,bytes,reserved,created,finished); CREATE TABLE refs(item,holder); CREATE TABLE plans(id); CREATE TABLE launching(root); CREATE TABLE audit(at); PRAGMA user_version=2");
  db.prepare("INSERT INTO roots VALUES('r',?,'s','legacy',?,NULL,'local','runtime')").run(runtime,String(fs.statSync(runtime,{bigint:true}).dev));
  const id=randomUUID();
  for(const n of ['a','b'])db.prepare("INSERT INTO items VALUES(?,'r',?,'legacy-frame','run',512000,0,0,1)").run(n,'client/screenshots/captures/'+id+'/'+n);
  db.exec("INSERT INTO refs VALUES('a','holder')");db.close();
  const legacy=path.join(home,'storage','index.sqlite'),initial=hash(fs.readFileSync(legacy));
  const c={runtimeDir:runtime},status=storageStatus(c,{details:true,rootId:'r',serviceId:'s'});
  assert.equal(status.entries.length,1);assert.equal(status.entries[0].retention,'keep');
  assert.equal(status.projectId,'legacy');assert.equal(status.projectUsedBytes,1024000);
  assert.equal(storageStatus(c).remaining.project,MiB-1024000);
  assert.throws(()=>reserve(layout(c),'reports','test','report',MiB),e=>e.bridgeCode==='STORAGE_LIMIT');
  assert.equal(store(layout(c),db=>db.prepare('SELECT count(*) n FROM refs').get().n),1);
  assert.equal(hash(fs.readFileSync(legacy)),initial);
  assert.ok(fs.existsSync(indexPath(path.join(home,'storage'))));
  assert.equal(status.services[0].serviceId,'s');
  assert.equal(status.directories[0].rootId,'r');
  assert.equal(status.projects[0].usedBytes,1024000);
  assert.equal(status.volumes[0].managedBytes,1024000);
  assert.equal(status.entries[0].runId,'run');
  assert.throws(()=>storageStatus(c,{rootId:'another'}),e=>e.bridgeCode==='STORAGE_OWNER');
  const original=new DatabaseSync(legacy,{readOnly:true});
  try{assert.equal(original.prepare('PRAGMA user_version').get().user_version,2);}finally{original.close();}
  const folder=path.join(runtime,'client','screenshots','captures',id);
  fs.mkdirSync(folder,{recursive:true});
  const frame=path.join(folder,'frame-0000.png');
  fs.writeFileSync(frame,'small');
  assert.equal(storageStatus(c).projectUsedBytes,1024000);
  assert.equal(storageStatus(c,{refresh:true}).projectUsedBytes,5);
  fs.unlinkSync(frame);fs.rmdirSync(folder);
  const gone=storageStatus(c,{refresh:true,details:true});
  assert.equal(gone.projectUsedBytes,0);
  assert.equal(gone.entries[0].state,'missing');
  fs.mkdirSync(folder);fs.writeFileSync(frame,'restored');
  assert.equal(storageStatus(c,{refresh:true}).projectUsedBytes,8);
  assert.equal(store(layout(c),db=>db.prepare('SELECT count(*) n FROM refs').get().n),1);
  assert.equal(hash(fs.readFileSync(legacy)),initial);
});

test('upstream per-directory managed items import only once and summaries still merge by node',async t=>{
  const {DatabaseSync}=await import('node:sqlite');
  const {snapshot,merge}=await import('../scripts/storage-cli.mjs');
  const {home}=fixture(t),runtimeDir=path.join(home,'local'),c={runtimeDir,projectId:'local'};
  const local=path.join(runtimeDir,'storage');
  fs.mkdirSync(local,{recursive:true});
  const ctx=layout(c),db=new DatabaseSync(path.join(local,'index.sqlite'));
  db.exec('CREATE TABLE lab_meta(version); INSERT INTO lab_meta VALUES(1); CREATE TABLE services(service,owner,dirs,runtime); CREATE TABLE objects(id,service,area,name,kind,run,volume,state,bytes,reserved,created,finished)');
  db.prepare("INSERT INTO services VALUES('old',?,?,?)").run(ctx.owner,JSON.stringify(ctx.dirs),ctx.runtime);
  db.exec("INSERT INTO objects VALUES('item','old','reports','a.json','report','run','v','ready',1234,0,1,2)");db.close();
  assert.equal(storageStatus(c).projectUsedBytes,1234);
  assert.equal(storageStatus(c).projectUsedBytes,1234);
  const a=snapshot(),b=snapshot();
  assert.equal(merge([a,b]).projects[0].managedBytes,1234);
  assert.equal(a.usedBytes,1234);
});

test('a failed historical upgrade rolls back schema changes without invalidating v2',async t=>{
  const {DatabaseSync}=await import('node:sqlite');
  const {home,c}=fixture(t),file=path.join(home,'storage','index.sqlite');
  const db=new DatabaseSync(file);
  db.exec("CREATE TABLE plans(id); INSERT INTO plans VALUES('untouched'); CREATE TABLE launching(root); CREATE TABLE audit(at); CREATE TABLE roots(id); PRAGMA user_version=2");
  db.close();
  assert.throws(()=>storageStatus(c),/no such table: previous\.items/);
  const empty=new DatabaseSync(indexPath(path.dirname(file)),{readOnly:true});
  try{assert.equal(empty.prepare('PRAGMA user_version').get().user_version,0);}finally{empty.close();}
  const check=new DatabaseSync(file,{readOnly:true});
  try{
    assert.equal(check.prepare('PRAGMA user_version').get().user_version,2);
    assert.equal(check.prepare('SELECT id FROM plans').get().id,'untouched');
    assert.equal(check.prepare("SELECT count(*) n FROM sqlite_master WHERE name='objects'").get().n,0);
  }finally{check.close();}
});
test('an independent config can query quota before first launch without creating a runtime',t=>{
  const {home}=fixture(t),runtimeDir=path.join(home,'not-created');
  assert.equal(storageStatus({runtimeDir,projectId:'new-project'}).accountUsedBytes,0);
  assert.ok(!fs.existsSync(runtimeDir));
});

test('pre-reserved reports grow, fall back to a receipt under pressure, and release failed reservations',async t=>{
  const {withReport}=await import('../scripts/storage/report.mjs');
  const {c,policy}=fixture(t),dir=c.reportDir;
  const result={name:'large',passed:true,steps:[{step:{tool:'mc_server_command'},result:{output:'x'.repeat(80000)},elapsedMs:3}]};
  const run=f=>withReport(c,path.join(dir,f),'scenario',async()=>{
    assert.equal(storageStatus(c).usage.reservedBytes,65536);
    return result;
  });
  policy({limits:{projectMiB:65536/MiB,minFreeMiB:0}});
  const receipt=await run('receipt.json');
  assert.equal(receipt.reportWarning,'STORAGE_LIMIT');
  const saved=JSON.parse(fs.readFileSync(receipt.reportPath,'utf8'));
  assert.ok(saved.passed&&saved.reportTruncated);assert.equal(saved.steps[0].tool,'mc_server_command');
  assert.equal(storageStatus(c).projectUsedBytes,fs.statSync(receipt.reportPath).size);
  policy();
  const full=await run('full.json');
  assert.deepEqual(JSON.parse(fs.readFileSync(full.reportPath,'utf8')),result);
  const before=storageStatus(c).projectUsedBytes;
  await assert.rejects(withReport(c,path.join(dir,'not-written.json'),'motion',async()=>{throw Error('not dispatched');}),/not dispatched/);
  assert.equal(storageStatus(c).projectUsedBytes,before);
  assert.equal(storageStatus(c).usage.reservedBytes,0);
  assert.equal(fs.existsSync(path.join(dir,'not-written.json')),false);
  const lost=path.join(dir,'lost.json');
  const dispatched=await withReport(c,lost,'scenario',async()=>{
    fs.unlinkSync(lost);
    return result;
  });
  assert.equal(dispatched.passed,true);
  assert.equal(dispatched.reportWarning,'REPORT_WRITE_FAILED');
  assert.equal(dispatched.reportPath,undefined);
  assert.equal(storageStatus(c).usage.reservedBytes,0);
});
test('changing evidence directories on the same disk cannot release historical charges',async t=>{
  const {DatabaseSync}=await import('node:sqlite');
  const {home,c}=fixture(t);
  const db=new DatabaseSync(path.join(home,'storage','index.sqlite'));
  db.exec("PRAGMA user_version=2; CREATE TABLE roots(id,dir,service,project,volume,server,environment,type); CREATE TABLE items(id,root,rel,kind,run,bytes,reserved,created,finished); CREATE TABLE refs(item,holder)");
  db.prepare("INSERT INTO roots VALUES('r',?,'original','p1',?,NULL,'local','runtime')").run(c.runtimeDir,String(stat(c.runtimeDir).dev));
  db.exec("INSERT INTO items VALUES('old','r','reports/example.json','report','run',128,0,0,1),('old2','r','client/screenshots/captures/a/frame-0000.png','shot','run',1024,0,0,1)");
  db.close();
  // This runtime now uses the lab's separate evidence directory.
  assert.equal(storageStatus(c,{refresh:true}).projectUsedBytes,1152);
});
test('legacy temporary eligibility requires an exact, unreferenced, unchanged batch at its original location',async t=>{
  const {DatabaseSync}=await import('node:sqlite');
  const {home,policy}=fixture(t),runtimeDir=path.join(home,'old-runtime'),c={runtimeDir,projectId:'old'};
  const client=path.join(runtimeDir,'client'),root=path.join(client,'screenshots','captures');
  fs.mkdirSync(root,{recursive:true});policy(expire);
  fs.writeFileSync(path.join(client,'launch-state.json'),JSON.stringify({pid:2000000000,gameDir:client,startedAt:new Date().toISOString()}));
  const db=new DatabaseSync(path.join(home,'storage','index.sqlite'));
  db.exec("CREATE TABLE roots(id,dir,service,project,volume,server,environment,type,identity); CREATE TABLE items(id,root,rel,kind,run,bytes,reserved,created,finished,retention,state,provider,signature); CREATE TABLE refs(item,holder); PRAGMA user_version=2");
  const s=stat(runtimeDir);
  db.prepare("INSERT INTO roots VALUES('root',?,'service','old',?,NULL,'local','runtime',?)").run(runtimeDir,String(s.dev),identity(s));
  function batch(){
    const id=randomUUID(),dir=path.join(root,id),data='image';
    fs.mkdirSync(dir);
    const m={id,runId:'run',retention:'temp',storageVersion:1,terminal:true,state:'completed',inFlight:0,writeFailures:0,savedFrames:1,frames:[{file:'frame-0000.png'}]};
    const raw=JSON.stringify(m,null,2);
    fs.writeFileSync(path.join(dir,'manifest.json'),raw);fs.writeFileSync(path.join(dir,'frame-0000.png'),data);
    const sig=hash(JSON.stringify([identity(stat(dir)),hash(JSON.stringify(m)),...fs.readdirSync(dir).sort().map(f=>[f,stamp(stat(path.join(dir,f)))])]));
    db.prepare("INSERT INTO items VALUES(?,'root',?,'screenshot','run',?,0,0,1,'temp','ready','capture',?)").run(id,'client/screenshots/captures/'+id,data.length+raw.length,sig);
    return id;
  }
  const valid=batch(),pinned=batch(),changed=batch(),kept=batch();
  db.prepare('INSERT INTO refs VALUES(?,?)').run(pinned,'report');db.close();
  fs.writeFileSync(path.join(root,changed,'frame-0000.png'),'edited');
  assert.equal(planCleanup(c).planId,null);
  retain(layout(c),{id:kept,action:'keep'});
  const status=storageStatus(c,{refresh:true,details:true});
  const byName=id=>status.entries.find(e=>e.name===id);
  assert.equal(byName(valid).state,'ready');
  assert.equal(byName(pinned).retention,'keep');
  assert.equal(byName(kept).retention,'keep');
  assert.equal(byName(changed).eligibleAt,null);
  assert.deepEqual(planCleanup(c).entries.map(e=>e.id),[valid]);
  assert.ok(fs.existsSync(path.join(root,pinned)));
  const hold=storageStatus(c).projectUsedBytes;
  fs.unlinkSync(path.join(root,changed,'frame-0000.png'));
  fs.symlinkSync(path.join(root,valid),path.join(root,'unsafe'),process.platform==='win32'?'junction':'dir');
  const partial=storageStatus(c,{refresh:true});
  assert.ok(partial.inventory.skipped>0);
  assert.equal(partial.projectUsedBytes,hold);
});

test('concurrent hosts import the old ledger once, share reservations and leave the old file unchanged',async t=>{
  const {DatabaseSync}=await import('node:sqlite');
  const {home,c,config,policy}=fixture(t),other=config('second'),legacy=path.join(home,'storage','index.sqlite');
  policy({limits:{projectMiB:1,minFreeMiB:0}});
  const db=new DatabaseSync(legacy);
  db.exec("PRAGMA user_version=2; CREATE TABLE roots(id,dir,service,project,volume,server,environment,type); CREATE TABLE items(id,root,rel,kind,run,bytes,reserved,created,finished); CREATE TABLE refs(item,holder)");
  db.prepare("INSERT INTO roots VALUES('r',?,'original','p1',?,NULL,'local','runtime')").run(c.runtimeDir,String(stat(c.runtimeDir).dev));
  db.exec("INSERT INTO items VALUES('old','r','reports/legacy.json','report','run',131072,0,0,1)");
  db.close();
  const original=hash(fs.readFileSync(legacy));
  const worker="import {layout} from './scripts/storage/db.mjs';import {reserve} from './scripts/storage/ledger.mjs';"+
    "try{reserve(layout(JSON.parse(process.argv[1])),'reports',process.argv[2],'scenario',524288);console.log('ok')}catch(e){console.log(e.bridgeCode??e.message)}";
  const start=(cfg,i)=>new Promise((resolve,reject)=>{
    const proc=spawn(process.execPath,['--input-type=module','-e',worker,JSON.stringify(cfg),i+'.json'],{windowsHide:true,stdio:['ignore','pipe','pipe']});
    let out='',err='';
    proc.stdout.on('data',s=>out+=s);proc.stderr.on('data',s=>err+=s);
    proc.once('error',reject);proc.once('close',code=>code?reject(Error(err)):resolve(out.trim()));
  });
  assert.deepEqual((await Promise.all([c,other,c,other].map(start))).sort(),['STORAGE_LIMIT','STORAGE_LIMIT','STORAGE_LIMIT','ok']);
  assert.equal(storageStatus(c).projectUsedBytes,655360);
  assert.equal(hash(fs.readFileSync(legacy)),original);
  assert.equal(overall(layout(c)).integrity,'ok');
});
test('a 0.9.0 unified index can be cloned without reactivating cleanup plans',async t=>{
  const {home,c}=fixture(t);
  const original=layout(c),item=fake(c);
  settle(original,item.name);
  const before=storageStatus(c);
  store(original,db=>db.prepare('INSERT INTO plans VALUES(?,?,?,?)').run('stale',original.service,Date.now()+10000,'{}'));
  const isolated=path.join(home,'separate-ledger');
  fs.mkdirSync(isolated);
  fs.copyFileSync(indexPath(original.home),path.join(isolated,'index.sqlite'));
  process.env.MCBRIDGE_STORAGE_DIR=isolated;
  try{
    const after=storageStatus(c);
    assert.equal(after.projectUsedBytes,before.projectUsedBytes);
    assert.equal(after.nodeId,before.nodeId);
    assert.equal(store(layout(c),db=>db.prepare('SELECT count(*) n FROM plans').get().n),0);
  }finally{process.env.MCBRIDGE_STORAGE_DIR=original.home;}
});

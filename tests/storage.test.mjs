import {isolateStorage} from './isolate-storage.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {layout,store,defaults,MiB} from '../scripts/storage/db.mjs';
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
  const c={runtimeDir:runtime},status=storageStatus(c,{details:true});
  assert.equal(status.entries.length,1);assert.equal(status.entries[0].retention,'keep');
  assert.equal(status.projectId,'legacy');assert.equal(status.projectUsedBytes,1024000);
  assert.equal(storageStatus(c).remaining.project,MiB-1024000);
  assert.throws(()=>reserve(layout(c),'reports','test','report',MiB),e=>e.bridgeCode==='STORAGE_LIMIT');
  assert.equal(store(layout(c),db=>db.prepare('SELECT count(*) n FROM refs').get().n),1);
  assert.equal(fs.readdirSync(path.join(home,'storage')).filter(n=>n.endsWith('.bak')).length,1);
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
  assert.throws(()=>storageStatus(c),/no such table: items/);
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

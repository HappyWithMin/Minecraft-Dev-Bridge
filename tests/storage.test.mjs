import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {spawn,spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {execute,definitions} from '../scripts/tools.mjs';
import {playerConfig} from '../scripts/client.mjs';
import {register,reserve,commit,abort,beginCapture,finishCapture,storageStatus,planCleanup,executeCleanup,retain,withLaunch,replaceProtected} from '../scripts/storage.mjs';
import {home,MiB,store} from '../scripts/storage/db.mjs';
import {admin,discover,merge,snapshot} from '../scripts/storage-cli.mjs';

function fixture(t) {
  const base=fs.mkdtempSync(path.join(os.tmpdir(),'mcbridge-storage-'));
  process.env.MCBRIDGE_STORAGE_DIR=path.join(base,'storage');
  t.after(()=>{
    assert.equal(path.dirname(base),os.tmpdir());
    assert.ok(path.basename(base).startsWith('mcbridge-storage-'));
    fs.rmSync(base,{recursive:true,force:true});
  });
  return {serverDir:path.join(base,'server'),runtimeDir:path.join(base,'runtime'),username:'Probe'};
}
function policy(settings) {
  fs.mkdirSync(home(),{recursive:true});
  fs.writeFileSync(path.join(home(),'policy.json'),JSON.stringify(settings));
}
function fakeClient(c,pid=2147483647) {
  const gameDir=path.join(c.runtimeDir,'client');
  fs.mkdirSync(gameDir,{recursive:true});
  fs.writeFileSync(path.join(gameDir,'launch-state.json'),JSON.stringify({pid,gameDir,runId:randomUUID()}));
  return gameDir;
}
function shot(c,retention='temp',incomplete=false) {
  const ticket=beginCapture(c,{width:640,height:360},true,retention);
  const dir=path.join(c.runtimeDir,'client','screenshots','captures',ticket.id);
  fs.mkdirSync(dir);
  const manifest={id:ticket.id,runId:ticket.runId,state:'completed',storageVersion:1,kind:'screenshot',terminal:true,
    retention,frames:[{file:'frame-0000.png'}],savedFrames:1,writeFailures:0,inFlight:0};
  const file=path.join(dir,manifest.frames[0].file);
  fs.writeFileSync(file,'test-frame');
  fs.writeFileSync(path.join(dir,'manifest.json'),JSON.stringify(manifest));
  if(!incomplete)assert.equal(finishCapture(c,ticket.id).state,'ready');
  return {...ticket,dir,file};
}

test('offline MCP/CLI inventory works without game configuration and leaves no managed data',async t=>{
  const c=fixture(t);
  const cli=spawnSync(process.execPath,['scripts/cli.mjs','mc_storage_status'],{encoding:'utf8',env:{...process.env,MCBRIDGE_CONFIG:path.join(c.runtimeDir,'missing.json')}});
  assert.equal(cli.status,0,cli.stderr);
  assert.equal(JSON.parse(cli.stdout).totals.managedBytes,0);
  assert.equal(definitions.length,39);
  assert.equal((await execute('mc_storage_plan')).planId,null);
  await assert.rejects(execute('mc_storage_clean',{planId:'bogus',dir:c.runtimeDir}),/unexpected/);
  await assert.rejects(execute('mc_run_scenario',{name:'negative',steps:[{tool:'mc_storage_plan'}]},c),/not allowed/);
  await assert.rejects(execute('mc_run_scenario',{name:'negative',steps:[{tool:'mc_screenshot',args:{retention:'temp'}}]},c),/cannot be temporary/);
  assert.equal(fs.existsSync(c.runtimeDir),false);
});

test('same service across directories and players, independent service, preserved legacy files',t=>{
  const c=fixture(t),other={...c,runtimeDir:c.runtimeDir+'2'},third={...c,runtimeDir:c.runtimeDir+'3',serverDir:c.serverDir+'3'};
  const a=register(c),b=register(other),d=register(third);
  assert.equal(a.service,b.service);assert.notEqual(a.service,d.service);
  assert.throws(()=>register({...third,runtimeDir:c.runtimeDir}),/conflict/);
  assert.throws(()=>register({...c,runtimeDir:path.join(c.runtimeDir,'players','nested')}),/overlap/);
  const p=playerConfig(c,'Second');fakeClient(p);fakeClient(other);
  const captured=shot(p,'keep',true);
  const old=path.join(other.runtimeDir,'client','screenshots','captures',randomUUID());
  fs.mkdirSync(old,{recursive:true});fs.writeFileSync(path.join(old,'frame-0000.png'),'legacy');
  const totals=storageStatus({refresh:true,details:true});
  assert.equal(totals.services.length,2);assert.equal(totals.directories.length,3);
  assert.equal(totals.totals.reservedBytes,0);
  assert.equal(totals.totals.managedBytes,totals.totals.protectedBytes);
  assert.ok(totals.totals.protectedBytes>0);
  assert.equal(storageStatus({player:'Second',details:true}).entries[0].id,captured.id);
  assert.equal(planCleanup().planId,null);
  assert.equal(fs.existsSync(path.join(old,'frame-0000.png')),true);
  assert.equal(fs.existsSync(path.join(captured.dir,'index.html')),false);
});

test('temporary release, protection, cleanup preview and one-use deletion',async t=>{
  const c=fixture(t);fakeClient(c);
  policy({retention:{releaseGraceMinutes:0}});
  const a=shot(c),b=shot(c),keep=shot(c,'keep');
  assert.equal(planCleanup().planId,null);
  for(const capture of [a,b])await execute('mc_capture_retain',{id:capture.id,action:'release'},c);
  const plan=await execute('mc_storage_plan');
  assert.equal(plan.entries.length,2);
  assert.ok(fs.existsSync(a.file));
  retain(c,{id:b.id,action:'keep'});
  const result=await execute('mc_storage_clean',{planId:plan.planId});
  assert.equal(result.deleted,1,JSON.stringify(result));
  assert.equal(result.skipped.length,1);
  assert.ok(!fs.existsSync(a.dir)&&fs.existsSync(b.file)&&fs.existsSync(keep.file));
  assert.throws(()=>executeCleanup(plan.planId),/consumed/);
  assert.throws(()=>retain(c,{id:b.id,action:'release'}),/Protected/);
  assert.equal(storageStatus().totals.temporaryBytes,0);
});

test('changed previews, unknown files, hardlinks, active clients, policy changes and expired plans are protected',t=>{
  const c=fixture(t);const client=fakeClient(c);
  policy({retention:{temporaryHours:0}});
  const a=shot(c),b=shot(c),d=shot(c);
  const expiring=planCleanup();
  store(db=>db.prepare('UPDATE plans SET expires=0').run());
  assert.throws(()=>executeCleanup(expiring.planId),/expired/);
  const obsolete=planCleanup();
  policy({retention:{temporaryHours:1}});
  assert.throws(()=>executeCleanup(obsolete.planId),/policy changed/);
  policy({retention:{temporaryHours:0}});
  const plan=planCleanup();assert.equal(plan.entries.length,3);
  fs.appendFileSync(a.file,' changed');
  fs.writeFileSync(path.join(b.dir,'proof.txt'),'important');
  fs.linkSync(d.file,path.join(client,'copy'));
  assert.equal(executeCleanup(plan.planId).deleted,0);
  assert.equal(planCleanup().entries.length,0);
  const x=shot(c);
  const later=planCleanup();fakeClient(c,process.pid);
  assert.equal(executeCleanup(later.planId).deleted,0);
  assert.ok(fs.existsSync(x.file));
  assert.equal(planCleanup().entries.length,0);
});

test('directory links cannot redirect an approved cleanup',t=>{
  const c=fixture(t);fakeClient(c);policy({retention:{temporaryHours:0}});
  const a=shot(c),plan=planCleanup(),other=a.dir+'-moved';
  fs.renameSync(a.dir,other);
  fs.symlinkSync(other,a.dir,process.platform==='win32'?'junction':'dir');
  assert.equal(executeCleanup(plan.planId).deleted,0);
  assert.ok(fs.existsSync(path.join(other,'frame-0000.png')));
});

test('automatic cleanup requires opt-in, provider trust and same root',async t=>{
  const c=fixture(t),other={...c,runtimeDir:c.runtimeDir+'-more'};
  fakeClient(c);fakeClient(other);
  const a=shot(c),b=shot(other);
  const settings={cleanupMode:'auto',retention:{temporaryHours:0}};
  policy(settings);
  await withLaunch(c,async()=>assert.ok(fs.existsSync(a.file)));
  policy({...settings,automaticCleanup:{trustedProviders:['capture']}});
  await withLaunch(c,async()=>assert.equal(fs.existsSync(a.file),false));
  assert.ok(fs.existsSync(b.file));
});

test('rebuildable cache plans use a closed list and never delete configuration or original packs',t=>{
  const c=fixture(t),game=fakeClient(c);
  register(c);
  const files=['bridge-token.txt','mods/minecraft-dev-bridge.jar','downloads/'+randomUUID()+'/'+'e'.repeat(40),
    '.lwjgl/3.4.3/x64/glfw.dll','.fabric/processedMods/mixinextras-5012ffdaa.jar','resourcepacks/pack.zip','downloads/log.json','options.txt'];
  for(const rel of files){
    const target=path.join(game,rel);fs.mkdirSync(path.dirname(target),{recursive:true});fs.writeFileSync(target,rel);
  }
  assert.equal(planCleanup().planId,null);
  const plan=planCleanup({category:'rebuildable'});
  assert.equal(plan.entries.length,3);
  assert.equal(executeCleanup(plan.planId).deleted,3);
  assert.deepEqual(files.map(rel=>fs.existsSync(path.join(game,rel))),[true,true,false,false,false,true,true,true]);
});

test('fresh installs use the default quotas and a local policy overrides only specified limits',t=>{
  const c=fixture(t);
  register({...c,environment:'ci'});
  const quotas=()=>{
    const {account,volume,project}=storageStatus().directories[0].budget.remaining;
    return [account,volume,project].map(bytes=>bytes/(1024*MiB));
  };
  assert.deepEqual(quotas(),[100,80,30]);
  policy({limits:{serviceMiB:2048}});
  assert.deepEqual(quotas(),[100,80,2]);
  policy({limits:{serviceMiB:1,projectMiB:3072}});
  assert.deepEqual(quotas(),[100,80,3]);
});

test('project usage spans services, pending work and new directories without charging other projects',async t=>{
  const c={...fixture(t),projectId:'Sample'};
  const a=register({...c,serviceId:'first'});
  const b=register({...c,serverDir:c.serverDir+'2',runtimeDir:c.runtimeDir+'2',serviceId:'second'});
  const other=register({...c,projectId:'Other',serverDir:c.serverDir+'3',runtimeDir:c.runtimeDir+'3'});
  policy({rules:[{match:{projectId:'Sample'},limits:{projectMiB:2}}]});
  const req={providerId:'test',kind:'data',rel:'a.bin',bytes:MiB};
  const one=reserve(a.id,req);
  fs.writeFileSync(path.join(a.dir,req.rel),Buffer.alloc(MiB));
  commit(one.id);
  const two=reserve(b.id,req);
  assert.equal(two.projectId,'Sample');
  const next=register({...c,runtimeDir:c.runtimeDir+'4',serverDir:c.serverDir+'4'});
  assert.throws(()=>reserve(next.id,req),e=>e.code==='STORAGE_LIMIT'&&e.projectId==='Sample'&&e.shortfall===MiB);
  const free=reserve(other.id,req);
  const status=await execute('mc_storage_status',{projectId:'Sample'});
  assert.equal(status.services.length,3);
  assert.equal(status.projects.length,1);
  assert.equal(status.projects[0].remainingBytes,0);
  assert.equal(status.totals.managedBytes,MiB);
  assert.equal(status.totals.reservedBytes,MiB);
  for(const {budget} of status.directories){
    assert.equal(budget.remaining.project,0);
    assert.equal(budget.remaining.service,undefined);
    assert.equal(budget.limits.serviceMiB,undefined);
    assert.deepEqual(budget.warnings,['project_QUOTA']);
  }
  const filtered=storageStatus({serviceId:'second'});
  assert.equal(filtered.directories[0].budget.remaining.project,0);
  assert.equal(filtered.projects[0].usedBytes,2*MiB);
  assert.throws(()=>register({...c,projectId:'Other',serviceId:'first'}),/conflict/);
  abort(free.id);abort(two.id);
  assert.equal(storageStatus({projectId:'Sample'}).projects[0].remainingBytes,MiB);
});

test('Git worktrees share a project, independent repositories and explicit project roots stay separate',t=>{
  const c=fixture(t),base=path.dirname(c.runtimeDir);
  const repo=path.join(base,'main'),tree=path.join(base,'branch');
  const git=path.join(repo,'.git','worktrees','branch');
  fs.mkdirSync(git,{recursive:true});fs.mkdirSync(tree);
  fs.writeFileSync(path.join(tree,'.git'),'gitdir: '+git+'\n');
  fs.writeFileSync(path.join(git,'commondir'),'../..\n');
  const create=dir=>register({runtimeDir:path.join(dir,'runtime'),serverDir:path.join(dir,'server')});
  const first=create(repo),second=create(tree);
  assert.notEqual(first.service,second.service);
  assert.match(first.project,/^git-/);
  assert.equal(second.project,first.project);
  const clone=path.join(base,'other','main');
  fs.mkdirSync(path.join(clone,'.git'),{recursive:true});
  assert.notEqual(create(clone).project,first.project);
  policy({projectRoots:{Game:[path.join(base,'project')],Mapped:[repo]}});
  assert.equal(create(path.join(tree,'child')).project,'Mapped');
  assert.equal(create(path.join(base,'project','a')).project,'Game');
  assert.equal(create(path.join(base,'project','b')).project,'Game');
  assert.equal(create(path.join(base,'project2')).project,'unassigned');
  assert.equal(create(path.join(base,'misc')).project,'unassigned');
});

test('separate projects can share a server, legacy policy rules cap a whole project and external writes use its budget',t=>{
  const c={...fixture(t),projectId:'First'};
  const a=register(c);
  const b=register({...c,runtimeDir:c.runtimeDir+'2',projectId:'Second'});
  assert.notEqual(a.service,b.service);
  const peer={...c,runtimeDir:c.runtimeDir+'3',serverDir:c.serverDir+'3'};
  const r=register(peer);
  policy({rules:[{match:{serviceId:a.service},limits:{serviceMiB:0}}]});
  assert.throws(()=>beginCapture(peer,{width:640,height:360},true),/project First/);
  const file=path.join(peer.serverDir,'plugins','update','example.jar');
  assert.throws(()=>replaceProtected(peer,file,'staged',Buffer.from('test')),/project First/);
  assert.equal(fs.existsSync(file),false);
  const status=storageStatus();
  assert.equal(status.projects.find(p=>p.projectId==='Second').limitBytes,30720*MiB);
  assert.equal(status.directories.find(d=>d.rootId===r.id).budget.limits.projectMiB,0);
});

test('v1 migration keeps all committed bytes, reservations and references and applies a single project cap',t=>{
  const c=fixture(t),second={...c,serverDir:c.serverDir+'2',runtimeDir:c.runtimeDir+'2'};
  fakeClient(c);
  const frame=shot(c,'temp');
  retain(c,{id:frame.id,action:'keep'});
  const b=register(second);
  const req={providerId:'test',kind:'result',bytes:MiB,rel:'sample'};
  const pending=reserve(b.id,req);
  const before=storageStatus().totals;
  store(db=>db.exec('DROP INDEX roots_project; ALTER TABLE roots DROP COLUMN project; PRAGMA user_version=1'));
  policy({projectRoots:{Merged:[path.dirname(c.runtimeDir)]},limits:{serviceMiB:1}});
  const after=storageStatus();
  assert.deepEqual(after.totals,before);
  assert.equal(after.services.length,2);
  assert.equal(after.projects.length,1);
  assert.equal(after.projects[0].projectId,'Merged');
  assert.equal(after.projects[0].remainingBytes,-before.managedBytes);
  assert.equal(after.projects[0].overLimitBytes,before.managedBytes);
  assert.equal(after.totals.protectedBytes,before.managedBytes);
  assert.ok(fs.existsSync(frame.file));
  assert.throws(()=>reserve(frame.rootId,req),e=>e.shortfall===MiB+before.managedBytes);
  abort(pending.id);
  assert.equal(storageStatus().totals.reservedBytes,0);
});

test('project reassignment is atomic and cleanup previews stay scoped to the reviewed project',async t=>{
  const c={...fixture(t),projectId:'Old',serviceId:'task'};
  fakeClient(c);policy({retention:{temporaryHours:0}});
  const frame=shot(c);
  assert.throws(()=>admin(['assign-project','New','task','missing']),/Unknown service/);
  const plan=await execute('mc_storage_plan',{projectId:'Old'});
  assert.equal(plan.entries.length,1);
  assert.equal(admin(['assign-project','New','task']).directories,1);
  assert.equal(executeCleanup(plan.planId).deleted,0);
  assert.equal(planCleanup({projectId:'Old'}).entries.length,0);
  assert.equal(storageStatus({projectId:'New'}).totals.items,1);
  assert.ok(fs.existsSync(frame.file));
});

test('generic reservation and commit, limits inherited by new services, invalid policy fails closed',t=>{
  const c=fixture(t);c.environment='ci';
  const r=register(c);
  policy({rules:[{match:{environment:'ci'},limits:{projectMiB:3}}]});
  const req={providerId:'profiler',kind:'profile',rel:'result.json',bytes:2*MiB,id:randomUUID()};
  const reservation=reserve(r.id,req);
  assert.equal(reserve(r.id,req).id,reservation.id);
  assert.throws(()=>beginCapture(c,{width:640,height:360},true),/project/);
  fs.writeFileSync(path.join(r.dir,req.rel),'{}');commit(reservation.id);
  assert.equal(storageStatus().totals.managedBytes,2);
  const a=beginCapture(c,{width:640,height:360},true);abort(a.id);
  assert.equal(storageStatus().totals.reservedBytes,0);
  for(const limits of [{minFreeMiB:2**30},{volumeMiB:0},{accountMiB:0}]) {
    policy({limits});assert.throws(()=>beginCapture(c,{width:640,height:360},true),/Storage limit/);
  }
  policy({cleanupMode:'unexpected'});
  assert.throws(()=>planCleanup(),/policy/);
});

test('two CLI processes on distinct services cannot spend the same remaining project quota',async t=>{
  const c={...fixture(t),projectId:'Shared'};
  policy({limits:{projectMiB:3}});
  const a=register(c),b=register({...c,serverDir:c.serverDir+'2',runtimeDir:c.runtimeDir+'2'});
  assert.notEqual(a.service,b.service);
  const run=id=>new Promise((resolve,reject)=>{
    const text="import {reserve} from './scripts/storage.mjs';try{reserve(process.argv[1],{providerId:'new',kind:'test',rel:process.argv[2],bytes:2097152});console.log('ok');setTimeout(()=>{},1200)}catch(e){console.log(e.code)}";
    const p=spawn(process.execPath,['--input-type=module','-e',text,id,randomUUID()],{windowsHide:true});
    p.once('error',reject);let result='';
    p.stdout.on('data',s=>result+=s);
    p.once('close',()=>resolve(result.trim()));
  });
  assert.deepEqual((await Promise.all([run(a.id),run(b.id)])).sort(),['STORAGE_LIMIT','ok']);
  assert.equal(storageStatus().totals.reservedBytes,0);
});

test('discovery is read-only and historical directories can be observed before a service takes ownership',t=>{
  const c=fixture(t),client=fakeClient(c);
  fs.mkdirSync(path.join(client,'mods'));
  fs.writeFileSync(path.join(client,'mods','minecraft-dev-bridge.jar'),'bridge');
  fs.writeFileSync(path.join(client,'bridge-token.txt'),'not-a-real-token');
  assert.equal(discover(path.dirname(c.runtimeDir)).directories.length,1);
  assert.ok(!fs.existsSync(home()));
  const old=admin(['observe',c.runtimeDir]);
  const seen=storageStatus({refresh:true});
  assert.ok(seen.inventory.measuredBytes>0);
  assert.equal(seen.totals.managedBytes,0);
  assert.equal(seen.directories[0].type,'observed');
  assert.equal(planCleanup({category:'rebuildable'}).planId,null);
  assert.equal(register(c).id,old.rootId);
  assert.equal(storageStatus().directories[0].type,'runtime');
});

test('redacted machine summaries coalesce repeated reports and exclude stale nodes',t=>{
  const c=fixture(t);fakeClient(c);shot(c,'keep');
  const current=snapshot();
  assert.ok(!JSON.stringify(current).includes('mcbridge-storage-'));
  const another={...current,nodeId:randomUUID()};
  const stale={...current,nodeId:randomUUID(),asOf:1};
  const report=merge([current,current,another,stale]);
  assert.equal(report.nodes.length,3);
  assert.equal(report.services[0].items,2);
  assert.equal(report.projects[0].items,2);
  assert.equal(report.nodes.filter(n=>n.stale).length,1);
});

test('replacing a staged server JAR checks space first and preserves the old one when over quota',async t=>{
  const c=fixture(t);
  const args={source:path.join(path.dirname(c.runtimeDir),'source.jar'),filename:'example.jar'};
  fs.writeFileSync(args.source,Buffer.from('504b0304abcd','hex'));
  const result=await execute('mc_stage_plugin',args,c);
  assert.equal(storageStatus().totals.managedBytes,6);
  policy({limits:{accountMiB:0}});
  fs.writeFileSync(args.source,Buffer.from('504b030400','hex'));
  await assert.rejects(execute('mc_stage_plugin',args,c),/Storage limit/);
  assert.equal(fs.readFileSync(result.path).toString('hex'),'504b0304abcd');
});

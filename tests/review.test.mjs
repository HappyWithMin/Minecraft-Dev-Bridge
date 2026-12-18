import {isolateStorage} from './isolate-storage.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import crypto from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {execute} from '../scripts/tools.mjs';
import {root} from '../scripts/paths.mjs';
import {checkPath,readJson} from '../scripts/local-path.mjs';
import {labHome} from '../scripts/testlab.mjs';
import {duplicatePacks,compactPacks,restorePacks,digest} from '../scripts/pack-cache.mjs';
import {pruneDownloads} from '../scripts/client.mjs';
import {inspectStorage,planLink} from '../scripts/lab-storage.mjs';
import {waitForEvent} from '../scripts/observe.mjs';
import {copyTree,removeTree} from '../scripts/copy-tree.mjs';

function fixture(t){
 const home=fs.mkdtempSync(path.join(os.tmpdir(),'bridge-审查-'));
  isolateStorage(t,home);
 t.after(()=>{assert.equal(path.dirname(home),os.tmpdir());removeTree(home);});
 const projectRoot=path.join(home,'work','Case'),instance=path.join(home,'instances','Case');
 const c={serverDir:path.join(instance,'server'),runtimeDir:path.join(instance,'bridge'),projectRoot};
 const parent=path.join(home,'servers','paper-26.4'),pack=path.join(c.serverDir,'plugins','Test','pack');
 const group=crypto.randomUUID(),downloads=path.join(c.runtimeDir,'client','downloads',group);
 for(const f of [projectRoot,parent,pack,downloads])fs.mkdirSync(f,{recursive:true});
 const data=Buffer.from('504b0304f0a08080','hex'),source=path.join(pack,'中文.zip');
 fs.writeFileSync(source,data);
 const cache=path.join(downloads,digest(source,'sha1'));fs.writeFileSync(cache,data);
 fs.writeFileSync(path.join(home,'lab.json'),'{"schema":1}');
 fs.writeFileSync(path.join(instance,'instance.json'),JSON.stringify({project:projectRoot,serverPort:25600,clientPort:45600}));
 fs.writeFileSync(path.join(c.serverDir,'server.properties'),'server-ip=127.0.0.1\nserver-port=25600\nonline-mode=false\n');
 return {home,parent,c,downloads,data,source,cache};
}
test('UTF-8 roots and BOM files work; damaged, relative or volume lab paths never fall back',t=>{
 const {home}=fixture(t);
 const f=path.join(home,'配置.json');fs.writeFileSync(f,'\uFEFF{"home":"我的世界"}');
 assert.equal(readJson(f).home,'我的世界');
 const good=path.join(home,'我的世界','技能库');
 assert.equal(checkPath(good),good);
 const damaged=new TextDecoder('gbk').decode(Buffer.from(path.join(good,'示例','分篇原稿')));
 assert.throws(()=>checkPath(damaged),/GBK/);
 for(const x of ['relative',path.parse(home).root,damaged])assert.throws(()=>labHome({MCTESTLAB_HOME:x}));
 assert.equal(labHome({MCTESTLAB_HOME:'off'}),null);
});
test('only identical, hash-addressed packs can be evicted and restored without a network or shared mutable inode',async t=>{
 const {home,c,data,source,cache,downloads}=fixture(t);
 const keep=path.join(downloads,'private.zip');fs.writeFileSync(keep,data);
 const files=duplicatePacks(c);assert.equal(files.length,1);
 const scan=await inspectStorage({home,packs:true});assert.equal(scan.verifiedCopies,1);assert.equal(scan.savedBytes,0);
 assert.deepEqual(fs.readFileSync(cache),data);
 assert.equal(compactPacks(c,files).removed,1);assert.ok(!fs.existsSync(cache));assert.ok(fs.existsSync(keep));
 assert.equal(restorePacks(c).restored,1);assert.deepEqual(fs.readFileSync(cache),data);
 assert.equal(fs.statSync(cache).nlink,1);assert.equal(restorePacks(c).restored,0);
 fs.writeFileSync(cache,Buffer.from(data).reverse());
 assert.equal(duplicatePacks(c).length,0);assert.equal(compactPacks(c,files).removed,0);assert.deepEqual(fs.readFileSync(source),data);
 pruneDownloads(path.dirname(downloads),{maxFiles:1,maxBytes:2});assert.ok(fs.existsSync(keep));
});
test('changed source, malicious reference or directory junction never replaces a cache',t=>{
 const {c,source,cache,data,home}=fixture(t);
 const list=duplicatePacks(c);
 compactPacks(c,list);fs.writeFileSync(source,Buffer.from(data).reverse());
 assert.equal(restorePacks(c).missing,1);assert.equal(fs.existsSync(cache),false);
 const f=path.join(c.runtimeDir,'cache-reuse.json');
 fs.writeFileSync(f,JSON.stringify({schema:1,packs:[{...list[0],source:['..','evil.zip']}]}));
 assert.throws(()=>restorePacks(c),/index/);
 const link=path.join(c.serverDir,'plugins','alias');
 fs.symlinkSync(home,link,process.platform==='win32'?'junction':'dir');
 assert.equal(duplicatePacks(c).length,0);
});
test('managed server link requires matching Minecraft line, prepared marker and verified shared JAR',t=>{
 const {c,home,parent}=fixture(t),file=path.join(parent,'paper-26.4-67.jar'),repo=file.slice(0,-4);
 fs.writeFileSync(file,'ready');fs.mkdirSync(repo);fs.writeFileSync(path.join(repo,'.ready'),'ok');
 const meta={mcVersion:'26.4',project:'paper',buildId:67,jarName:path.basename(file),sha256:digest(file)};
 fs.writeFileSync(path.join(parent,'meta.json'),JSON.stringify(meta));
 const dest=path.join(c.serverDir,'server.jar'),marker=path.join(c.serverDir,'.plugdev-server-jar.json');
 fs.copyFileSync(file,dest);fs.writeFileSync(marker,JSON.stringify({source:file,preparedSource:file}));
 assert.equal(planLink(home,c.serverDir).kind,'duplicate');
 fs.writeFileSync(dest,'own');assert.equal(planLink(home,c.serverDir),null);
 fs.writeFileSync(file,'other');assert.equal(planLink(home,c.serverDir),null);
});
test('events require a valid cursor, skip historical messages on implicit wait, detect connection changes and loss',async()=>{
 let calls=0;
 const r=await waitForEvent(async q=>{
   if(++calls===1){assert.equal(q.since,undefined);return {latest:42,session:'s',events:[{seq:42}]};}
   assert.equal(q.since,42);return {session:'s',latest:44,next:43,events:[{seq:43,text:'测试'}]};
 },{event:{types:['title'],contains:'测试'}});
 assert.equal(r.next,43);assert.equal(r.event.text,'测试');
 await assert.rejects(waitForEvent(async()=>({lost:true}),{event:{since:3}}),e=>e.bridgeCode==='EVENT_GAP');
 let session=1;
 await assert.rejects(waitForEvent(async()=>({session:session++,latest:12,events:[]}),{event:{types:['system']}}),e=>e.bridgeCode==='CLIENT_CHANGED');
});
test('late invalid chat, events and completion steps do not run earlier mutations',async()=>{
 for(const [tool,args] of [['mc_chat',{message:' /stop'}],['mc_chat',{message:'a\nb'}],['mc_wait',{event:{},path:'screen',equals:null}],['mc_events',{limit:999}],['mc_tab_complete',{text:'help'}],['mc_status',{brief:true,fields:['slots']}]]){
  await assert.rejects(execute('mc_run_scenario',{name:'x',steps:[{tool:'mc_stop'},{tool,args}],validateOnly:true}),/steps\[1\]/);
 }
});
test('standalone install initializes with bundled versions and no private parent configuration',t=>{
 const {home}=fixture(t),copy=path.join(home,'独立安装');
 fs.mkdirSync(copy);for(const f of ['scripts','minecraft-versions.json','package.json'])copyTree(path.join(root,f),path.join(copy,f));
 const r=spawnSync(process.execPath,['scripts/mcp.mjs'],{cwd:copy,input:'{"jsonrpc":"2.0","method":"tools/list","id":1}\n',encoding:'utf8',windowsHide:true,env:{...process.env,MCTESTLAB_HOME:'off',MCBRIDGE_CONFIG:path.join(home,'absent.json')}});
 assert.equal(r.status,0,r.stderr);assert.ok(JSON.parse(r.stdout).result.tools.find(t=>t.name==='mc_events'));
});

test('storage filters stay in the selected service and protect against mismatched scopes',async t=>{
 const {c}=fixture(t);
 const before=await execute('mc_storage_status',{refresh:true,details:true},c);
 const {rootId,serviceId,environment,projectId}=before;
 assert.ok(rootId&&serviceId&&environment&&projectId);
 const first=before.entries[0];assert.ok(first);
 const scoped=await execute('mc_storage_status',{rootId,serviceId,environment,projectId,runId:first.run,kind:first.kind,volume:first.volume,details:true},c);
 assert.ok(scoped.usage.items>0);
 assert.deepEqual(scoped.totals,scoped.usage);
 assert.ok(scoped.entries.every(e=>e.run===first.run&&e.kind===first.kind&&e.volume===first.volume));
 const missing=await execute('mc_storage_status',{runId:'no-such-run',details:true},c);
 assert.equal(missing.usage.items,0);assert.deepEqual(missing.entries,[]);
 for(const key of ['rootId','serviceId','environment','projectId'])
   await assert.rejects(execute('mc_storage_status',{[key]:'unrelated'},c),e=>e.bridgeCode==='STORAGE_OWNER');
 await assert.rejects(execute('mc_storage_plan',{rootId:'unrelated'},c),e=>e.bridgeCode==='STORAGE_OWNER');
});
test('rebuildable cleanup checks stopped owner, changed source and a fresh one-use preview',async t=>{
 const {c,source,cache,data}=fixture(t);
 const gameDir=path.join(c.runtimeDir,'client');
 const plan=()=>execute('mc_storage_plan',{category:'rebuildable'},c);
 const clean=planId=>execute('mc_storage_clean',{planId},c);
 assert.equal((await plan()).planId,null);
 fs.writeFileSync(path.join(gameDir,'launch-state.json'),JSON.stringify({gameDir,pid:2000000000,runId:crypto.randomUUID(),startedAt:new Date().toISOString()}));
 const first=await plan();assert.equal(first.estimatedBytes,data.length);
 assert.ok(fs.existsSync(cache));fs.writeFileSync(source,'changed');
 assert.equal((await clean(first.planId)).deleted,0);assert.ok(fs.existsSync(cache));
 fs.writeFileSync(source,data);
 const second=await plan();assert.ok(second.planId);
 assert.equal((await clean(second.planId)).deleted,1);
 assert.deepEqual(fs.readFileSync(source),data);assert.equal(fs.existsSync(cache),false);
 await assert.rejects(clean(second.planId),e=>e.bridgeCode==='STALE_PLAN');
 assert.equal(restorePacks(c).restored,1);assert.deepEqual(fs.readFileSync(cache),data);
});

test('event regex waits page across non-matches without advancing past the first match',async()=>{
  const r=await waitForEvent(async query=>{
    assert.equal(query.matches,undefined);
    return query.since===0?{latest:4,truncated:true,next:2,events:[{text:'miss',seq:1},{text:'miss',seq:2}]}:
      {latest:4,next:4,events:[{text:'ready 1',seq:3},{text:'ready 2',seq:4}]};
  },{event:{since:0,matches:'^ready [0-9]$'}});
  assert.equal(r.next,3);
  const validate=args=>execute('mc_run_scenario',{validateOnly:true,name:'event',steps:[args]});
  await validate({tool:'mc_events',args:{limit:200}});
  await assert.rejects(validate({tool:'mc_wait',args:{event:{matches:'('}}}),/pattern/);
});
test('staged package replaces obsolete sources, keeps other files and can roll back',async t=>{
  const {prepareSource}=await import('../scripts/install-local.mjs');
  const {home}=fixture(t),target=path.join(home,'packaged'),source=path.join(target,'src','main');
  fs.mkdirSync(source,{recursive:true});fs.writeFileSync(path.join(source,'Obsolete.java'),'obsolete');
  fs.writeFileSync(path.join(target,'local.txt'),'local');
  const backup=prepareSource(target);
  assert.equal(fs.readFileSync(path.join(backup,'src','main','Obsolete.java'),'utf8'),'obsolete');
  assert.equal(fs.existsSync(path.join(source,'Obsolete.java')),false);
  assert.equal(fs.readFileSync(path.join(target,'local.txt'),'utf8'),'local');
  assert.equal(readJson(path.join(target,'package.json')).version,readJson(path.join(target,'.codex-plugin','plugin.json')).version);
  assert.equal(readJson(path.join(target,'package.json')).version,readJson(path.join(target,'.claude-plugin','plugin.json')).version);
  const local=path.join(target,'src','marker.txt');fs.writeFileSync(local,'keep');
  fs.renameSync(path.join(target,'.claude-plugin'),path.join(target,'old-manifest'));
  fs.symlinkSync(path.join(target,'old-manifest'),path.join(target,'.claude-plugin'),process.platform==='win32'?'junction':'dir');
  assert.throws(()=>prepareSource(target),/Linked/);
  assert.equal(fs.readFileSync(local,'utf8'),'keep');
});

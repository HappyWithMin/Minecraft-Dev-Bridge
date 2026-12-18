import {isolateStorage} from './isolate-storage.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import net from 'node:net';
import {checkControlPort,sameProcess,launchState} from '../scripts/windows.mjs';
import {crashCode,diagnose,phaseOf,probe,unavailable,latestCrash,graphicsNotes} from '../scripts/lifecycle.mjs';
import {audit} from '../scripts/audit.mjs';
import {execute,waitForState} from '../scripts/tools.mjs';
import {logTail,recordCall,history,fault} from '../scripts/diagnostics.mjs';
import {removeTree} from '../scripts/copy-tree.mjs';

function env(t) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'bridge-runtime-'));
  isolateStorage(t,dir);
  fs.mkdirSync(path.join(dir,'client','logs'),{recursive:true});
  fs.mkdirSync(path.join(dir,'client','crash-reports'),{recursive:true});
  t.after(()=>{assert.equal(path.dirname(dir),os.tmpdir());removeTree(dir);});
  return {runtimeDir:dir,projectRoot:dir,serverDir:dir,clientPort:18199};
}
test('Windows reused cmd PID and subsequent unrelated Java are not the original client',()=>{
  const state={pid:26836,startedAt:'2026-12-13T17:28:04.937Z'};
  const startMs=Date.parse(state.startedAt);
  assert.equal(sameProcess(state,{name:'cmd',startMs}),'reused');
  assert.equal(sameProcess(state,{name:'javaw.exe',startMs:startMs+300000}),'reused');
  assert.equal(sameProcess(state,{name:'javaw',startMs:startMs-200}),'alive');
  assert.equal(sameProcess(state,{name:'javaw',startMs:null}),'unknown');
  assert.equal(sameProcess(state,null),'gone');
});
test('occupied loopback endpoint is never replaced',async t=>{
  const server=net.createServer();
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(()=>server.close());
  await assert.rejects(checkControlPort(server.address().port),e=>e.bridgeCode==='PORT_OCCUPIED');
});
test('first probe, missing logs and crash history are observations; guarded scenario still fails',async t=>{
  const c=env(t);
  const status=await execute('mc_status',{fields:['connected']},c);
  assert.equal(status.phase,'offline');assert.equal(status.available,false);
  assert.equal(status.ready,false);assert.equal(status.connected,false);
  await assert.rejects(execute('mc_status',{strict:true},c),e=>e.bridgeCode==='CLIENT_OFFLINE');
  for(const target of ['client','server','launcher','crash']){
    const r=await execute('mc_logs',{target},c);assert.equal(r.available,false);
  }
  const result=await execute('mc_run_scenario',{name:'offline',steps:[{tool:'mc_status'}]},c);
  assert.equal(result.passed,false);assert.equal(result.failure.code,'CLIENT_OFFLINE');
  const log=await execute('mc_run_scenario',{name:'no-log',steps:[{tool:'mc_logs',args:{target:'launcher'}}]},c);
  assert.equal(log.passed,false);assert.equal(log.failure.code,'LOG_NOT_CREATED');
});
test('log cursor handles split multibyte lines, no duplicate lines, rotation and same-length replacement',t=>{
  const c=env(t),file=path.join(c.runtimeDir,'client','logs','latest.log');
  fs.writeFileSync(file,'one\n');
  const a=logTail(file);
  const bytes=Buffer.from('中文\n');
  fs.appendFileSync(file,bytes.subarray(0,2));
  const b=logTail(file,{cursor:a.cursor});assert.equal(b.matched,0);assert.equal(b.cursor,a.cursor);
  fs.appendFileSync(file,bytes.subarray(2));
  const d=logTail(file,{cursor:b.cursor});assert.equal(d.text,'中文');assert.ok(!d.rotated);
  assert.equal(logTail(file,{cursor:d.cursor}).matched,0);
  fs.writeFileSync(file,'two\n三四\n');
  const e=logTail(file,{cursor:d.cursor});assert.equal(e.rotated,true);assert.equal(e.matched,2);
  fs.writeFileSync(file,'x\n');
  assert.equal(logTail(file,{cursor:e.cursor}).text,'x');
});
test('Vulkan crash is correlated by launch and never attributed to a subsequent run',async t=>{
  const c=env(t),crash=path.join(c.runtimeDir,'client','crash-reports','crash-2026-12-14_16.52.17-client.txt');
  const text='java.lang.IllegalStateException: 6s timeout reached when waiting for VK semaphore: Queue 0xff\nTOP_OF_PIPE = END_RENDER_PASS GUI before blur\nGraphics Device: NVIDIA GeForce RTX 4060 Laptop GPU\nprivate';
  fs.writeFileSync(crash,text);
  const state={pid:1,startedAt:new Date(Date.now()-5000).toISOString()};
  const r=unavailable(c,state,'gone','CLIENT_OFFLINE');
  assert.equal(r.phase,'crashed');assert.equal(r.crash.code,'VK_SEMAPHORE_TIMEOUT');assert.equal(r.crash.checkpoint,'GUI before blur');
  assert.doesNotMatch(JSON.stringify(r),/private/);
  const prev=new Date(Date.now()-60000);fs.utimesSync(crash,prev,prev);
  assert.equal(unavailable(c,state,'gone','CLIENT_OFFLINE').phase,'exited');
  assert.ok(latestCrash(c));assert.equal(crashCode('VK_ERROR_DEVICE_LOST'),'GPU_DEVICE_LOST');
  assert.equal(crashCode('swapchain out of date'),null);
  fs.writeFileSync(path.join(c.runtimeDir,'client','logs','latest.log'),'[System] [CHAT] VK_ERROR_DEVICE_LOST\n');
  assert.equal(unavailable(c,state,'alive','CLIENT_OFFLINE').phase,'starting');
});
test('game-thread timeout uses a separate pulse; no synthetic live player or readiness',async t=>{
  const c=env(t),calls=[];
  const s=await probe(c,{},1100,async (_,op)=>{
    calls.push(op);
    if(op==='status')throw fault('TIMEOUT','Status timeout');
    return {stalled:true,tickAgeMs:5100,frameAgeMs:5000};
  });
  assert.deepEqual(calls,['status','pulse']);assert.equal(s.available,false);assert.equal(s.phase,'stalled');assert.equal(s.connected,null);
  await assert.rejects(probe(c,{},1100,async()=>{throw fault('CLIENT_RPC','Unauthorized');}),/Unauthorized/);
});
test('readiness distinguishes user interaction, loading and changed PID',async t=>{
  const c=env(t);
  assert.equal(phaseOf({connected:true,gui:{overlay:true}}),'loading');
  assert.equal(phaseOf({connected:true,screen:'InventoryScreen'}),'needs_input');
  assert.equal(phaseOf({connected:false,screen:'ConnectScreen'}),'connecting');
  assert.equal(phaseOf({connected:false,screen:'DisconnectedScreen'}),'disconnected');
  assert.equal(phaseOf({connected:true,screen:null}),'ready');
  const read=async()=>({pid:9,available:true,screen:'ConfirmScreen',connected:false});
  const r=await diagnose(c,{waitMs:5000},()=>false,read);
  assert.equal(r.phase,'needs_input');assert.equal(r.attempts,1);assert.equal(r.ready,false);
  await assert.rejects(diagnose(c,{expectedPid:2},()=>false,read),e=>e.bridgeCode==='CLIENT_CHANGED');
  await assert.rejects(diagnose(c,{},()=>true,read),e=>e.bridgeCode==='CANCELLED');
});
test('side effect free input validation, retryable waits and activity metadata',async t=>{
  const c=env(t);
  fs.writeFileSync(path.join(c.runtimeDir,'client','launch-state.json'),'{"pid":"bad"}');
  assert.throws(()=>launchState(c),/Invalid/);
  await assert.rejects(execute('mc_launch',{viewport:{width:1,height:10}},c),/invalid/);
  await assert.rejects(execute('mc_launch',{backend:'d3d'},c),/expected/);
  let i=0;
  const result=await waitForState(async()=>{if(!i++)throw fault('CLIENT_OFFLINE','fake');return {connected:true};},{path:'connected',equals:true,timeoutMs:2500});
  assert.ok(result.passed);
  recordCall(c,'mc_status',Date.now(),{phase:'starting',available:false});
  assert.equal(history(c).phases.starting,1);
  recordCall(c,'mc_diagnose',Date.now(),{phase:'crashed',available:false,failure:{code:'VK_SEMAPHORE_TIMEOUT'}});
  const summary=history(c,{failuresOnly:true});
  assert.equal(summary.observedIncidents,1);assert.equal(summary.failed,0);
  assert.equal(summary.recent[0].code,'VK_SEMAPHORE_TIMEOUT');
});

test('selected GPU is not inferred from the installed adapters, validation detects mismatches',t=>{
  const c=env(t);
  fs.writeFileSync(path.join(c.runtimeDir,'client','logs','latest.log'),[
    'Graphics card #0 name: NVIDIA GeForce RTX 4060 Laptop GPU',
    '[14:00:00] [Render thread/INFO]: Using graphics backend Vulkan, using drivers: 1.4.303',
    '[14:00:00] [Render thread/INFO]: Using graphics device: Intel(R) Graphics (INTEL)',
    '[14:00:00] [Render thread/INFO]: [System] [CHAT] Using graphics device: NVIDIA RTX 4060',
    'Caused by: java.lang.IllegalStateException: 6s timeout reached when waiting for VK semaphore'
  ].join('\n'));
  const r=audit(c,1,Date.now()+1000);
  assert.deepEqual(r.logs.devices,{intel:1});assert.deepEqual(r.logs.backends,{vulkan:1});
  assert.equal(r.logs.affected.gpuTimeout,1);
  const s={graphics:{rtx:false,backend:'Vulkan'},render:{width:960,height:600}};
  const expected={backend:'opengl',viewport:{width:960,height:540}};
  assert.deepEqual(graphicsNotes(s,expected,{rtx:['4060']}),['RTX_NOT_SELECTED','BACKEND_MISMATCH','VIEWPORT_MISMATCH']);
  assert.deepEqual(graphicsNotes(s,{backend:'auto'}),[]);
});
test('launcher log decodes legacy Windows Chinese and filters complete lines',t=>{
  const file=path.join(env(t).runtimeDir,'client','launch.log');
  fs.writeFileSync(file,Buffer.from('d6d0cec40d0a','hex'));
  const a=logTail(file,{contains:'中文'});
  assert.equal(a.encoding,'gb18030');assert.equal(a.text,'中文');
});
test('wait time covers retries instead of admitting a stale assertion',async()=>{
  let budget=0;
  await assert.rejects(waitForState(async(_,ms)=>{budget=ms;throw fault('TIMEOUT','status');},{path:'connected',equals:false,timeoutMs:80}),
    e=>e.bridgeCode==='WAIT_TIMEOUT');
  assert.ok(budget>0&&budget<=80);
});

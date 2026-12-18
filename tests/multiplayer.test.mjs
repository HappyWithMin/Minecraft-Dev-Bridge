import {isolateStorage} from './isolate-storage.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {definitions,execute,captureFailure} from '../scripts/tools.mjs';
import {clientCommand} from '../scripts/commands.mjs';
import {playerConfig,prepareLaunch} from '../scripts/players.mjs';
import {layout,store} from '../scripts/storage/db.mjs';
import {reserve,reconcile} from '../scripts/storage/ledger.mjs';
import {selectBackend} from '../scripts/lifecycle.mjs';
import {waitForLog,diagnostic,logGroup} from '../scripts/diagnostics.mjs';
import {rcon,PacketDecoder,packet} from '../scripts/rcon.mjs';
import {removeTree} from '../scripts/copy-tree.mjs';

function fixture(t){
  const runtimeDir=fs.mkdtempSync(path.join(os.tmpdir(),'bridge-routing-'));
  isolateStorage(t,runtimeDir);
  t.after(()=>{assert.equal(path.dirname(runtimeDir),os.tmpdir());removeTree(runtimeDir);});
  return {runtimeDir,username:'Primary',serverPort:25600,serverHost:'127.0.0.1',serverDir:runtimeDir};
}
const listen=(s,port=0)=>new Promise((ok,fail)=>s.once('error',fail).listen(port,'127.0.0.1',()=>ok(s.address().port)));
async function mock(t,base,name,cb){
  const server=http.createServer((req,res)=>{
    let raw='';
    req.on('data',x=>{raw+=x;});
    req.on('end',()=>{
      const data=JSON.parse(raw);
      const out=cb(data)??{ok:true,pid:process.pid,connected:true};
      if(!out.ok)res.statusCode=400;
      const payload={bridgeProtocol:2,...out};
      if(data.op==='status'&&data.fields?.length&&out.ok)
        for(const key of Object.keys(payload))if(key!=='ok'&&!data.fields.includes(key))delete payload[key];
      res.end(JSON.stringify(payload));
    });
  });
  const port=await listen(server);
  t.after(()=>{server.close();server.closeAllConnections();});
  const cfg=playerConfig(base,name);
  if(cfg===base)base.clientPort=port;
  const gameDir=path.join(cfg.runtimeDir,'client');
  fs.mkdirSync(gameDir,{recursive:true});
  fs.writeFileSync(path.join(gameDir,'bridge-token.txt'),'test');
  fs.writeFileSync(path.join(gameDir,'launch-state.json'),JSON.stringify({pid:process.pid,runId:randomUUID(),gameDir,username:name,port,startedAt:new Date().toISOString()}));
}
function use(t,c){
  const old=process.env.MCBRIDGE_CONFIG;
  const file=path.join(c.runtimeDir,'config.json');
  fs.writeFileSync(file,JSON.stringify(c));
  process.env.MCBRIDGE_CONFIG=file;
  t.after(()=>{if(old===undefined)delete process.env.MCBRIDGE_CONFIG;else process.env.MCBRIDGE_CONFIG=old;});
}
const validate=steps=>execute('mc_run_scenario',{name:'offline',steps,validateOnly:true});
test('single MCP surface accepts local and upstream operations with complete preflight',async()=>{
  const names=new Set(definitions.map(d=>d.name));
  assert.equal(names.size,45);
  for(const tool of ['players','chat_click','type','options','connection','turn','container_button','drag_slots','parkour','motion','history','diagnose','text','terrain'])
    assert.ok(names.has('mc_'+tool),tool);
  const steps=[{tool:'mc_players'},{tool:'mc_turn',args:{yaw:180,pitch:10,durationMs:100}},
    {tool:'mc_chat_click',args:{seq:25,index:0}},{tool:'mc_options',args:{set:{mainHand:'LEFT',skinParts:{hat:false}}}},
    {tool:'mc_connection',args:{action:'connect'}},{tool:'mc_type',args:{text:'中文\n',replace:true}},
    {tool:'mc_click_slot',args:{containerId:1,slot:-999,button:0,mode:'PICKUP'}},
    {tool:'mc_drag_slots',args:{containerId:1,slots:[0,1],button:1}},{tool:'mc_container_button',args:{containerId:1,button:0}},
    {tool:'mc_wait',args:{matches:'Screen$',path:'screen'}},{tool:'mc_key',args:{key:'key.playerlist',holdMs:25}}];
  assert.ok((await validate(steps)).valid);
  for(const [tool,args] of [['mc_type',{text:'\0'}],['mc_turn',{yaw:2,pitch:91,durationMs:1}],
    ['mc_options',{set:{fullscreen:true}}],['mc_drag_slots',{containerId:2,slots:[1,1],button:1}],
    ['mc_click_slot',{containerId:1,slot:1,button:3,mode:'PICKUP'}],['mc_key',{key:'f11'}],
    ['mc_connection',{action:'connect',address:'other'}],['mc_key',{key:'ctrl+b'}],['mc_wait',{path:'screen',matches:'('}]])
    await assert.rejects(validate([steps[1],{tool,args}]),/steps\[1\]/);
  await assert.rejects(execute('mc_mouse',{action:'click',x:1}),e=>diagnostic(e).code==='INVALID_ARGUMENT');
});
test('per-player RPC, mixed scenario and cleanup use the selected identities only',async t=>{
  const c=fixture(t),seen=[];
  for(const n of [c.username,'Guest'])await mock(t,c,n,d=>{seen.push([n,d.op,d.expectedPid]);});
  use(t,c);
  assert.equal((await execute('mc_players')).players.filter(p=>p.connected).length,2);
  const b=playerConfig(c,'Guest'), x=layout(c), y=layout(b);
  assert.equal(y.home,x.home);assert.equal(y.project,x.project);assert.notEqual(y.service,x.service);
  assert.notEqual(y.dirs.captures,x.dirs.captures);
  await assert.rejects(prepareLaunch({...c,username:'Other',maxPlayers:1}),/limit/);
  seen.length=0;
  const report=await execute('mc_run_scenario',{name:'test',player:'Guest',steps:[
    {tool:'mc_turn',args:{yaw:90,pitch:0,durationMs:100}},
    {tool:'mc_options',player:c.username,args:{reset:true}},
    {tool:'mc_type',args:{text:'ok'}},{assert:{path:'connected',equals:true}}]});
  assert.equal(report.passed,true,report.error);
  assert.deepEqual(seen.slice(0,4).map(a=>a.slice(0,2)),[['Guest','turn'],[c.username,'options'],['Guest','type'],['Guest','status']]);
  assert.deepEqual(seen.filter(a=>a[1]==='stop'),[['Guest','stop',process.pid],[c.username,'stop',process.pid]]);
  assert.equal((await execute('mc_stop')).stopped.length,2);
  assert.equal((await execute('mc_shutdown',{all:true})).shutdown.length,2);
  await assert.rejects(execute('mc_shutdown',{player:'Guest',all:true}),/all/);
});
test('a stale shutdown request never cancels an unrelated live wait',async t=>{
  const c=fixture(t);let ready=false;
  await mock(t,c,c.username,d=>d.op==='quit'?{ok:false,error:'wrong pid'}:{ok:true,connected:ready});
  use(t,c);
  const result=execute('mc_wait',{path:'connected',equals:true,timeoutMs:2000});
  await assert.rejects(execute('mc_shutdown',{expectedPid:1}),/wrong pid/);
  ready=true;assert.equal((await result).passed,true);
});
test('player names and paths cannot alias the main identity or follow junctions',t=>{
  const c=fixture(t);
  for(const n of ['..','x/y','NUL','com2','primary','名字','A'.repeat(17)])assert.throws(()=>playerConfig(c,n));
  const dir=path.join(c.runtimeDir,'players');fs.mkdirSync(dir);
  fs.symlinkSync(c.runtimeDir,path.join(dir,'Guest'),process.platform==='win32'?'junction':'dir');
  assert.throws(()=>playerConfig(c,'Guest'),/link/);
});
test('a queued feedback timeout never replays or invalidates a sent command',async t=>{
  const c=fixture(t),calls=[];
  let expired='feedback';
  await mock(t,c,c.username,({op})=>{
    if(op==='status')return;
    calls.push(op);
    if(op===expired)return {ok:false,error:'Queued action expired without execution'};
    if(op==='command')return {ok:true,cursor:7,session:'session',tick:100};
    return {ok:false,error:'Client restarted during feedback'};
  });
  use(t,c);
  const send=extra=>execute('mc_client_command',{command:'probegui',timeoutMs:1000,...extra});
  assert.equal((await send()).outcome,'sent');
  await assert.rejects(send({expect:'opened'}),e=>e.bridgeCode==='COMMAND_EXPECTATION');
  expired='command';
  await assert.rejects(send(),e=>e.bridgeCode==='TIMEOUT');
  expired=null;
  await assert.rejects(send(),e=>e.bridgeCode==='CLIENT_RPC');
  assert.deepEqual(calls,['command','feedback','command','feedback','command','command','feedback']);
});
test('late feedback cannot match, cancellation is honored and no command is replayed',async()=>{
  let calls=0;
  await assert.rejects(clientCommand(async(op,args,ms)=>{
    if(op==='command'){calls++;return {cursor:1,session:'abc'};}
    assert.ok(ms>0&&ms<=80);await delay(100);return {messages:['accepted'],cursor:2};
  },{command:'list',timeoutMs:80,expect:'accepted'},()=>false),e=>e.bridgeCode==='COMMAND_EXPECTATION');
  assert.equal(calls,1);
  let cancel=false;
  await assert.rejects(clientCommand(async op=>{
    if(op==='command')return {cursor:1};
    cancel=true;return {messages:['ok']};
  },{command:'list',timeoutMs:500},()=>cancel),e=>e.bridgeCode==='CANCELLED');
});
test('scenario estimates include motion, feedback, logs and readiness waits',async()=>{
  for(const action of [{tool:'mc_motion',args:{segments:[{ticks:180,keys:[]}]}},
    {tool:'mc_client_command',args:{command:'list',timeoutMs:10000}},
    {tool:'mc_logs',args:{target:'server',waitMs:60000}},
    {tool:'mc_server_command',args:{command:'list',waitReadyMs:10000}}])
    assert.equal((await validate(Array(40).fill(action))).warning,'ESTIMATE_OVER_DEADLINE');
});
test('failed, interrupted, empty and pending clips cannot pass a scenario',()=>{
  const ok={state:'completed',terminal:true,savedFrames:1};
  for(const more of [{state:'interrupted'},{state:'failed'},{savedFrames:0},{error:'write'},{inFlight:1},{writeFailures:1},{terminal:false}])
    assert.ok(captureFailure({...ok,...more}));
  assert.equal(captureFailure(ok),null);assert.equal(captureFailure({...ok,state:'stopped'}),null);
});
test('only two recent VK semaphore reports affect Windows auto mode, never an explicit backend',t=>{
  const c=fixture(t),dir=path.join(c.runtimeDir,'client','crash-reports');
  fs.mkdirSync(dir,{recursive:true});
  const reports=[1,2].map(i=>path.join(dir,'crash-2026-12-18_00.00.0'+i+'-client.txt'));
  const err='6s timeout reached when waiting for VK semaphore';
  fs.writeFileSync(reports[0],err);assert.equal(selectBackend(c,'auto','win32').backend,'auto');
  fs.writeFileSync(reports[1],"Couldn't acquire next surface texture");assert.equal(selectBackend(c,'auto','win32').backend,'auto');
  fs.writeFileSync(reports[1],err);
  assert.equal(selectBackend(c,'auto','win32').backend,'opengl');
  assert.equal(selectBackend(c,'vulkan','win32').backend,'vulkan');
  assert.equal(selectBackend(c,'auto','linux').backend,'auto');
  fs.utimesSync(reports[0],0,0);assert.equal(selectBackend(c,'auto','win32').backend,'auto');
});
test('bounded log wait resumes after a cursor and reports watchdog separately',async t=>{
  const c=fixture(t),file=path.join(c.runtimeDir,'latest.log');
  fs.writeFileSync(file,'[WARN] old\n');
  const {cursor}=await waitForLog(file,{});
  const result=waitForLog(file,{cursor,waitMs:2000,contains:'responded',summary:true});
  fs.appendFileSync(file,'[ERROR] The server has not responded for 10 seconds!\n');
  const next=await result;
  assert.equal(next.groups.watchdog.count,1);
  assert.equal(logGroup('GTVirtualUI.foo.buildPack(Resource.java:10)'),'packBuild');
  assert.equal(logGroup('[Server thread/WARN]: [GTVirtualUI] [页面文件] demo.yml:1：这个文件是给更新版本的插件写的（schema 2，本插件认到 1）'),'pageSchema');
  assert.equal((await waitForLog(file,{cursor:next.cursor,waitMs:15})).timedOut,true);
});
test('RCON waits for the unopened port but never resends a dispatched command',async t=>{
  const temp=net.createServer(),port=await listen(temp);
  await new Promise(r=>temp.close(r));
  let sent=0;
  const server=net.createServer(socket=>{
    const decoder=new PacketDecoder();
    socket.on('data',data=>{for(const p of decoder.push(data)){
      if(p.type===3)socket.write(packet(1,2));
      else if(p.id===2){sent++;socket.destroy();}
    }});
  });
  const start=delay(100).then(()=>listen(server,port));
  t.after(()=>server.close());
  await assert.rejects(rcon({port,password:'test',waitReadyMs:2000},'list'),e=>e.bridgeCode==='RCON_OUTCOME_UNKNOWN');
  await start;assert.equal(sent,1);
});
test('pre-launch settlement requires a matching stopped run for recent reservations',t=>{
  const c=fixture(t),gameDir=path.join(c.runtimeDir,'client'),ctx=layout(c);
  fs.mkdirSync(gameDir);
  const runId=randomUUID();
  fs.writeFileSync(path.join(gameDir,'launch-state.json'),JSON.stringify({runId,gameDir,pid:2000000000}));
  const ticket=reserve(ctx,'captures',randomUUID(),'clip',256);
  const count=()=>store(ctx,db=>db.prepare('SELECT count(*) n FROM objects WHERE id=?').get(ticket.id).n);
  reconcile(ctx);assert.equal(count(),1);
  reconcile(ctx,{beforeLaunch:true});assert.equal(count(),0);
});

test('a legacy client can be inspected and stopped but receives no incompatible action',async t=>{
  const c=fixture(t),calls=[];
  await mock(t,c,c.username,d=>{calls.push(d.op);return {ok:true,pid:process.pid,bridgeProtocol:undefined};});
  await assert.rejects(execute('mc_turn',{yaw:90,pitch:0,durationMs:50},c),e=>e.bridgeCode==='CLIENT_PROTOCOL');
  assert.deepEqual(calls,['status']);
  await execute('mc_stop',{},c);
  assert.deepEqual(calls,['status','stop']);
});
test('field-filtered status preserves protocol verification for the first and following actions',async t=>{
  const c=fixture(t),calls=[];
  await mock(t,c,c.username,d=>{calls.push(d.op);});
  await execute('mc_turn',{yaw:10,pitch:0,durationMs:50},c);
  const state=await execute('mc_status',{fields:['connected']},c);
  assert.equal(state.connected,true);
  assert.equal(state.bridgeProtocol,undefined);
  await execute('mc_events',{limit:200},c);
  assert.deepEqual(calls,['status','turn','status','events']);
});

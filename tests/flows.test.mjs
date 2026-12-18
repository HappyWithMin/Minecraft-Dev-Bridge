import {isolateStorage} from './isolate-storage.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import {gzipSync} from 'node:zlib';
import {audit} from '../scripts/audit.mjs';
import {spawnSync} from 'node:child_process';
import {checkOutput,commandIssue,normalizeCommand,clientCommand} from '../scripts/commands.mjs';
import {logTail,recordCall,history,diagnostic} from '../scripts/diagnostics.mjs';
import {execute,waitForState,content} from '../scripts/tools.mjs';
import {packet,PacketDecoder,rcon} from '../scripts/rcon.mjs';
import {removeTree} from '../scripts/copy-tree.mjs';

const temp=t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'mcbridge-flow-'));
  isolateStorage(t,root);
  t.after(()=>{assert.equal(path.dirname(root),os.tmpdir());removeTree(root);});
  return root;
};
const validate=steps=>execute('mc_run_scenario',{name:'预检',steps,validateOnly:true});
test('command rejection, resources and syntax errors cannot silently pass',()=>{
  for(const msg of ["Unknown data pack 'file/pack.zip'","Unknown function 'game:start'",'Incomplete (expected 2 coordinates)\n...3 -180<--[HERE]','未知或不完整的命令。错误见下\nfoo<--[此处]','§cUnknown command. Type "/help" for help.','Incorrect argument for command at position 3']){
    assert.throws(()=>checkOutput(msg),/rejected/);
    assert.equal(checkOutput(msg,{allowError:true,expect:msg}).outcome,'rejected');
  }
  assert.equal(commandIssue('There are 0 players online: Unknown'),null);
  assert.equal(checkOutput('').outcome,'empty');
  assert.equal(checkOutput('玩家测试通过',{expect:'通过'}).outcome,'matched');
  assert.throws(()=>checkOutput('wrong',{expect:'通过'}),/expected text/);
  assert.equal(normalizeCommand(' /say hi '),'say hi');
  assert.equal(normalizeCommand('//wand',true),'/wand');
  for(const v of ['/','a\n','a\0b','\rhello','/ say','x'.repeat(2049)])assert.throws(()=>normalizeCommand(v,true));
});
test('system message check uses the send cursor, rejects lost feedback and does not retry',async()=>{
  const calls=[];
  const call=async(op,args)=>{
    calls.push(op);
    if(op==='command')return {tick:21,cursor:12,session:'x'};
    assert.deepEqual(args,{cursor:12,session:'x'});
    return {messages:['已连接'],cursor:13};
  };
  assert.equal((await clientCommand(call,{command:'list',expect:'已连接'},()=>false)).outcome,'matched');
  assert.deepEqual(calls,['command','feedback']);
  await assert.rejects(clientCommand(async op=>op==='command'?{cursor:0}:{lost:true},{command:'test'},()=>false),/Too many/);
});
test('full preflight catches late invalid fields, guarded movements and waits without a binding',async()=>{
  const first={tool:'mc_server_command',args:{command:'list'}};
  const cases=[
    {tool:'mc_client_command',args:{command:'say a\nsay b'}},
    {tool:'mc_server_command',args:{command:' \t'}},
    {tool:'mc_status',args:{project:''}},{tool:''},{waitMs:1,args:{}},
    {assert:{path:'connected',equal:true}},{waitFor:{path:'player.y',min:20,max:1}},
    {tool:'mc_parkour',args:{targets:[{mode:'walk',x:1,y:2,z:3,runupTicks:1}]}},
    {tool:'mc_motion',args:{segments:[{ticks:1,keys:['left','right']}]}},
    {tool:'mc_motion',args:{segments:[{ticks:120,keys:[]},{ticks:61,keys:['jump']}]}},
    {tool:'mc_motion',args:{segments:[{ticks:1,keys:['use']}]}},
    {tool:'mc_motion',args:{segments:[{ticks:5,turn:'smooth',keys:[]}]}},
    {tool:'mc_key',args:{key:'F31'}}
  ];
  for(const step of cases)await assert.rejects(validate([first,step]),/steps\[1\]/);
  const valid=await validate([{waitFor:{path:'connected',equals:true,stableTicks:2}},
    {tool:'mc_motion',args:{segments:[{ticks:12,keys:['forward','jump'],until:'landed'}]}},
    {tool:'mc_parkour',args:{targets:[{mode:'sprintJump',x:1,y:2,z:3}]}}]);
  assert.deepEqual(valid,{valid:true,steps:3,waitBudgetMs:5000,actionBudgetMs:9600});
  await assert.rejects(validate(Array(4).fill({waitFor:{path:'p',min:1,timeoutMs:15000}})),/45000/);
});
test('state waits require distinct ticks, reset on failure, bound time and handle cancellation',async()=>{
  const values=[[10,true],[10,true],[11,false],[12,true],[13,true]];
  const r=await waitForState(async()=>{const [tick,status]=values.shift();return {tick,n:{status}};},{path:'n.status',equals:true,stableTicks:2});
  assert.equal(r.tick,13);
  await assert.rejects(waitForState(async()=>({}),{path:'missing',min:0,timeoutMs:50}),e=>diagnostic(e).details.missing);
  await assert.rejects(waitForState(async()=>({}),{path:'missing',min:0},()=>true),/cancelled/);
});
test('log tail handles final newline, redaction, literal filters and distinct error categories',t=>{
  const file=path.join(temp(t),'latest.log');
  fs.writeFileSync(file,'[main/ERROR]: Failed to fetch user properties\n[main/WARN]: Requested post effect does not exist: x\n[System] [CHAT] aaa<--[此处]\nrcon.password=SECRET\nAuthorization: Bearer TOKEN\n');
  assert.doesNotMatch(logTail(file).text,/SECRET|TOKEN/);
  assert.match(logTail(file,{lines:1}).text,/Authorization/);
  assert.equal(logTail(file,{contains:'[chat]'}).matched,1);
  const {groups}=logTail(file,{summary:true});
  for(const k of ['offlineAuth','command','postEffect'])assert.equal(groups[k].count,1);
});
test('journal rotates, has no argument text and malformed tails do not hide results',t=>{
  const runtimeDir=temp(t),c={runtimeDir,projectRoot:runtimeDir};
  const log=path.join(runtimeDir,'activity.jsonl');
  fs.writeFileSync(log,' '.repeat(512*1024));
  recordCall(c,'mc_client_command',Date.now(),null,Error('arguments.text: SECRET'));
  recordCall(c,'mc_status',Date.now(),{text:'SECRET'});
  const r=history(c,{failuresOnly:true});
  assert.equal(r.total,2);assert.equal(r.failed,1);assert.equal(r.malformed,1);
  assert.equal(r.counts.INVALID_ARGUMENT,1);
  assert.doesNotMatch(fs.readFileSync(log,'utf8'),/SECRET/);
});
test('Windows CLI accepts UTF-8 BOM, UTF-16LE BOM and stdin and emits structured errors',t=>{
  const dir=temp(t),json=JSON.stringify({name:'中文',steps:[{waitMs:1}],validateOnly:true});
  const run=(arg,input)=>spawnSync(process.execPath,['scripts/cli.mjs','mc_run_scenario',arg],{input,encoding:'utf8',windowsHide:true});
  for(const enc of ['utf8','utf16le']){
    const f=path.join(dir,'输入.json');
    fs.writeFileSync(f,'\uFEFF'+json,enc);
    assert.equal(JSON.parse(run('@'+f).stdout).valid,true);
  }
  assert.equal(JSON.parse(run('-',json).stdout).valid,true);
  const bad=run('-','{oops}');
  assert.equal(bad.status,1);assert.equal(JSON.parse(bad.stderr).error.code,'INVALID_JSON');
});
test('console-only runs do not stop a nonexistent client and report the first rejected step',async t=>{
  const serverDir=temp(t);let sent=0;
  const server=net.createServer(socket=>{
    const d=new PacketDecoder();
    socket.on('data',b=>{for(const p of d.push(b)) {
      if(p.type===3)socket.write(packet(p.id,2));
      else if(p.id===2){sent++;if(p.body!=='timeout')socket.write(packet(2,0,p.body==='list'?'0 players':"Unknown function 'foo'"));}
      else socket.write(packet(3,0,''));
    }});
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));t.after(()=>server.close());
  const port=server.address().port;
  fs.writeFileSync(path.join(serverDir,'server.properties'),'enable-rcon=true\nrcon.port='+port+'\nrcon.password=test');
  const run=commands=>execute('mc_run_scenario',{name:'console',steps:commands.map(command=>({tool:'mc_server_command',args:{command}}))},{serverDir,runtimeDir:serverDir});
  const ok=await run(['list']);assert.equal(ok.passed,true);assert.equal(ok.stopError,undefined);
  const bad=await run(['list','function foo','list']);assert.equal(bad.passed,false);assert.equal(bad.failedStep,1);
  assert.equal(bad.failure.code,'COMMAND_RESOURCE');assert.equal(sent,3);
  assert.equal(JSON.parse(fs.readFileSync(bad.reportPath)).failedStepInput.args.command,'function foo');
  await assert.rejects(rcon({port,password:'test',timeoutMs:500},'timeout'),e=>e.bridgeCode==='RCON_OUTCOME_UNKNOWN');
  assert.equal(sent,4);
  const batch=await run(Array(13).fill('list'));
  assert.equal(batch.passed,true);
  assert.equal(batch.steps.length,13);
  assert.equal(sent,17);
  const {withDeadline}=await import('../scripts/deadline.mjs');
  await assert.rejects(withDeadline(Date.now()+100,()=>rcon({port,password:'test',timeoutMs:10000},'timeout')),e=>e.bridgeCode==='RCON_OUTCOME_UNKNOWN');
  assert.equal(sent,18);
  await assert.rejects(withDeadline(Date.now()-1,()=>rcon({port,password:'test'},'list')),e=>e.bridgeCode==='SCENARIO_TIMEOUT');
  assert.equal(sent,18);
  fs.writeFileSync(path.join(serverDir,'storage','policy.json'),JSON.stringify({limits:{projectMiB:0,minFreeMiB:0}}));
  await assert.rejects(run(['list']),e=>e.bridgeCode==='STORAGE_LIMIT');
  assert.equal(sent,18,'must reject before dispatch if the report cannot be reserved');
});
test('MCP text and structured tool results agree',async()=>{
  const r=await content('mc_run_scenario',{validateOnly:true,name:'check',steps:[{waitMs:0}]});
  assert.deepEqual(r.structuredContent,JSON.parse(r.content[0].text));
});
test('bounded offline audit detects historical false passes without leaking logs and excludes expected rejections',t=>{
  const runtimeDir=temp(t),reportDir=path.join(runtimeDir,'reports'),captureDir=runtimeDir;
  const logs=path.join(runtimeDir,'client','logs'),clip=path.join(runtimeDir,'captures','test');
  for(const d of [reportDir,logs,clip])fs.mkdirSync(d,{recursive:true});
  fs.writeFileSync(path.join(logs,'2026-12-12-2.log.gz'),gzipSync('secret<--[HERE]\n[thread/ERROR]: Failed to fetch user properties'));
  fs.writeFileSync(path.join(logs,'latest.log'),'[thread/ERROR]: Failed to fetch user properties');
  fs.writeFileSync(path.join(reportDir,'20261213-121212-motion-test.json'),JSON.stringify({passed:false,failure:{code:'MISSED_LANDING'}}));
  for(const allowError of [false,true])fs.writeFileSync(path.join(reportDir,'20261213-121212-scenario-'+allowError+'.json'),JSON.stringify({
    passed:true,steps:[{step:{tool:'mc_server_command',args:{allowError}},result:{output:"Unknown function 'secret'"}}]
  }));
  fs.writeFileSync(path.join(reportDir,'20261213-121212-scenario-partial.json'),'{');
  fs.writeFileSync(path.join(clip,'manifest.json'),JSON.stringify({state:'completed',missedRenderSlots:4}));
  const r=audit({runtimeDir,reportDir,captureDir},7,Date.now()+1000);
  assert.equal(r.logs.affected.offlineAuth,2);assert.equal(r.logs.affected.command,1);
  assert.equal(r.reports.movements,1);assert.equal(r.reports.passedDespiteRejection,1);
  assert.equal(r.reports.failures.MISSED_LANDING,1);assert.equal(r.captures.missedRenderSlots,4);
  assert.equal(r.coverage.skipped,1);assert.doesNotMatch(JSON.stringify(r),/secret/);
});

test('command errors preserve complete redacted feedback and explicit negative assertions',()=>{
  const message='Unknown command: '+'a'.repeat(800)+' password=SECRET tail';
  assert.throws(()=>checkOutput(message),e=>e.bridgeCode==='COMMAND_SYNTAX'&&e.details.output.endsWith('[REDACTED] tail')&&!JSON.stringify(e).includes('SECRET'));
  assert.equal(checkOutput(message,{expect:'tail',allowError:true}).outcome,'rejected');
  assert.throws(()=>checkOutput(message,{expect:'missing',allowError:true}),e=>e.bridgeCode==='COMMAND_EXPECTATION');
});
test('independent runtimes support activity and explicit scenario detail',async t=>{
  const runtimeDir=temp(t),c={runtimeDir,projectId:'independent'};
  recordCall(c,'mc_status',Date.now(),{available:true});
  assert.equal(history(c,{}).total,1);
  const run=detail=>execute('mc_run_scenario',{name:'legacy',steps:[{waitMs:1}],...(detail?{detail}:{})},c);
  assert.equal((await run()).steps[0].result.waitedMs,1);
  assert.equal((await run('summary')).steps[0].waitMs,1);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { spawn } from 'node:child_process';
import readline from 'node:readline';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { packet, PacketDecoder, rcon } from '../scripts/rcon.mjs';
import { definitions, validate, checkAssertion, execute, PLAYER_TOOLS } from '../scripts/tools.mjs';
import { playerConfig, listPlayers } from '../scripts/client.mjs';

const isolated=fs.mkdtempSync(path.join(os.tmpdir(),'mcbridge-protocol-storage-'));
process.env.MCBRIDGE_STORAGE_DIR=isolated;
test.after(()=>{
  assert.equal(path.dirname(isolated),os.tmpdir());
  assert.ok(path.basename(isolated).startsWith('mcbridge-protocol-storage-'));
  fs.rmSync(isolated,{recursive:true,force:true});
});

test('RCON decoder tolerates arbitrary TCP fragmentation and combined responses',()=>{
  const bytes=Buffer.concat([packet(2,0,'多字节中文'),packet(2,0,'second'),packet(3,0,'')]);
  for(let split=1;split<bytes.length;split++) {
    const d=new PacketDecoder(), parts=[...d.push(bytes.subarray(0,split)),...d.push(bytes.subarray(split))];
    assert.deepEqual(parts.map(p=>p.body),['多字节中文','second','']);
  }
  const invalid=packet(1,0,'');invalid.writeInt32LE(-1,0);
  assert.throws(()=>new PacketDecoder().push(invalid),/size/);
});

test('RCON authenticates, returns all chunks, and rejects bad password',async()=>{
  const server=net.createServer(socket=>{
    const d=new PacketDecoder();
    socket.on('data',b=>{for(const p of d.push(b)) {
      if(p.type===3)socket.write(packet(p.body==='secret'?p.id:-1,2));
      else if(p.id===2) {
        socket.write(packet(2,0,'first'));
        socket.write(packet(2,0,' second'));
      } else if(p.id===3)socket.write(packet(3,0,'empty command response'));
    }});
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const c={port:server.address().port,password:'secret'};
  try {
    assert.equal(await rcon(c,'list'),'first second');
    await assert.rejects(rcon({...c,password:'bad'},'list'),/authentication/);
  }finally{await new Promise(r=>server.close(r));}
});

test('bounded inputs and scenarios reject malformed requests before any mutation',async()=>{
  const s=definitions.find(t=>t.name==='mc_input').inputSchema;
  validate({keys:['forward'],durationMs:300},s);
  for(const v of [{keys:['forward'],durationMs:11000},{keys:['unknown'],durationMs:100},{keys:['forward'],durationMs:NaN},{keys:[],durationMs:1,op:'quit'}])assert.throws(()=>validate(v,s));
  await assert.rejects(execute('mc_run_scenario',{name:'invalid',steps:[{tool:'mc_server_command',args:{command:'say should-never-run'}},{tool:'mc_shutdown'}]},{}),/not allowed/);
  await assert.rejects(execute('mc_run_scenario',{name:'invalid',steps:[{waitMs:1,tool:'mc_stop'}]},{}),/exactly one/);
});

test('smooth turns are bounded and usable inside scenarios',async()=>{
  const s=definitions.find(t=>t.name==='mc_turn').inputSchema;
  validate({yaw:90,pitch:-20,durationMs:800},s);
  validate({yaw:-720,pitch:180,durationMs:10000,relative:true,easing:'linear'},s);
  for(const v of [{yaw:90,pitch:0},{yaw:90,pitch:0,durationMs:0},{yaw:90,pitch:0,durationMs:10001},{yaw:90,pitch:181,durationMs:500},{yaw:Infinity,pitch:0,durationMs:500},{yaw:90,pitch:0,durationMs:500,relative:'true'},{yaw:90,pitch:0,durationMs:500,easing:'bounce'}])assert.throws(()=>validate(v,s));
  // Passes preflight, then fails only because this configuration has no client to reach.
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'mcbridge-turn-test-'));
  try {
    const report=await execute('mc_run_scenario',{name:'turn-preflight',steps:[{tool:'mc_turn',args:{yaw:90,pitch:0,durationMs:500}}]},{runtimeDir:temp,username:'Probe'});
    assert.equal(report.passed,false);assert.match(report.error,/Probe has not been launched/);
    await assert.rejects(execute('mc_run_scenario',{name:'invalid',steps:[{tool:'mc_turn',args:{yaw:90,pitch:0}}]},{runtimeDir:temp}),/durationMs: required/);
  }finally {
    assert.equal(path.dirname(temp),os.tmpdir());assert.ok(path.basename(temp).startsWith('mcbridge-turn-test-'));
    fs.rmSync(temp,{recursive:true,force:true});
  }
});

test('chat messages are length-bounded and usable inside scenarios',async()=>{
  const s=definitions.find(t=>t.name==='mc_chat').inputSchema;
  validate({message:'hello 你好'},s);validate({message:'x'.repeat(256)},s);
  for(const v of [{},{message:''},{message:'x'.repeat(257)},{message:42},{message:'hi',extra:1}])assert.throws(()=>validate(v,s));
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'mcbridge-chat-test-'));
  try {
    const report=await execute('mc_run_scenario',{name:'chat-preflight',steps:[{tool:'mc_chat',args:{message:'hello'}}]},{runtimeDir:temp,username:'Probe'});
    assert.equal(report.passed,false);assert.match(report.error,/Probe has not been launched/);
    await assert.rejects(execute('mc_run_scenario',{name:'invalid',steps:[{tool:'mc_chat',args:{message:''}}]},{runtimeDir:temp}),/invalid string length/);
  }finally {
    assert.equal(path.dirname(temp),os.tmpdir());assert.ok(path.basename(temp).startsWith('mcbridge-chat-test-'));
    fs.rmSync(temp,{recursive:true,force:true});
  }
});

test('container, key, text, mouse, option and connection tools validate their arguments',()=>{
  const schema=name=>definitions.find(t=>t.name===name).inputSchema;
  const cases={
    mc_click_slot:[[{containerId:1,slot:-999,button:1,mode:'PICKUP'},{containerId:1,slot:3,button:40,mode:'SWAP'},{containerId:1,slot:0,button:0,mode:'PICKUP_ALL'}],
      [{containerId:1,slot:-1000,button:0,mode:'PICKUP'},{containerId:1,slot:0,button:0,mode:'QUICK_CRAFT'},{containerId:1,slot:0,button:41,mode:'SWAP'},{containerId:1,slot:0,mode:'PICKUP'}]],
    mc_drag_slots:[[{containerId:1,slots:[1,2,3],button:1}],[{containerId:1,slots:[],button:0},{containerId:1,slots:[1,1],button:0},{containerId:1,slots:[1],button:3}]],
    mc_container_button:[[{containerId:1,button:2}],[{containerId:1,button:256},{button:0}]],
    mc_key:[[{key:'key.drop',modifiers:['ctrl'],holdMs:0},{key:'escape'}],[{key:''},{key:'e',holdMs:5001},{key:'e',modifiers:['meta']},{key:'e',modifiers:['ctrl','ctrl']}]],
    mc_type:[[{text:'line one\nline two',replace:true},{text:''}],[{text:'x'.repeat(1025)},{text:'a',replace:'yes'},{}]],
    mc_mouse:[[{action:'click',x:10.5,y:20,button:'right',count:2,modifiers:['shift']},{action:'scroll',scrollY:-3},{action:'up'}],
      [{action:'drag'},{action:'click',button:'x'},{action:'click',count:3},{action:'move',x:-1,y:0},{}]],
    mc_options:[[{},{set:{viewDistance:4,skinParts:{hat:false}},reset:true}],[{set:'viewDistance'},{reset:1},{other:true}]],
    mc_status:[[{},{include:['tooltips','entities']}],[{include:['chat']},{include:'tooltips'}]],
    mc_events:[[{},{since:12,limit:50,types:['chat','title'],contains:'x'}],[{limit:0},{types:['sound']},{since:-1}]],
    mc_chat_click:[[{seq:3},{seq:3,index:1}],[{seq:0},{index:1},{seq:1,index:16}]],
    mc_tab_complete:[[{text:'/warp '}],[{text:''},{text:'x'.repeat(257)},{}]],
    mc_connection:[[{action:'disconnect'},{action:'connect',resourcePacks:'prompt'}],[{action:'kick'},{action:'connect',resourcePacks:'ask'},{}]],
    mc_interact:[[{action:'drop_stack'},{action:'swap_hands'},{action:'pick'},{action:'force_close_screen'}],[{action:'throw'},{}]]
  };
  for(const [name,[good,bad]] of Object.entries(cases)) {
    for(const v of good)validate(v,schema(name));
    for(const v of bad)assert.throws(()=>validate(v,schema(name)),`${name} ${JSON.stringify(v)}`);
  }
});

test('assertions support contains and matches, and waits are checked before the client is contacted',async()=>{
  const state={screen:'net.minecraft.client.gui.screens.inventory.AnvilScreen',hud:{title:null},slots:[{name:'Probe Blade',tooltip:['Probe Blade','lore line']}]};
  assert.equal(checkAssertion(state,{path:'screen',contains:'AnvilScreen'}).passed,true);
  assert.equal(checkAssertion(state,{path:'screen',matches:'Anvil(Screen)?$'}).passed,true);
  assert.equal(checkAssertion(state,{path:'slots.0.tooltip',contains:'lore line'}).passed,true);
  assert.throws(()=>checkAssertion(state,{path:'screen',contains:'Chest'}),/failed/);
  assert.throws(()=>checkAssertion(state,{path:'hud.title',contains:''}),/failed/);
  assert.throws(()=>checkAssertion(state,{path:'screen',matches:'('}),/regular expression/);
  assert.throws(()=>checkAssertion(state,{path:'screen',contains:5}),/must be a string/);
  assert.throws(()=>checkAssertion(state,{path:'screen'}),/requires path and one of/);
  await assert.rejects(execute('mc_wait',{path:'screen',matches:'('},{}),/regular expression/);
  await assert.rejects(execute('mc_wait',{timeoutMs:100},{}),/requires path and one of/);
  await assert.rejects(execute('mc_wait',{path:'screen',equals:null,event:{contains:'x'}},{}),/not both/);
  // Conditional waits share the scenario's 45 second budget with fixed waits.
  const long={tool:'mc_wait',args:{path:'screen',equals:null,timeoutMs:30000}};
  await assert.rejects(execute('mc_run_scenario',{name:'budget',steps:[long,long]},{}),/45000/);
  await assert.rejects(execute('mc_run_scenario',{name:'bad-key',steps:[{tool:'mc_key',args:{key:'e',holdMs:9000}}]},{}),/holdMs/);
  await assert.rejects(execute('mc_connection',{action:'connect'},{serverHost:'example.com',serverPort:25565}),/local development server/);
});

test('players resolve to separate clients and scenarios check them before running',async()=>{
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'mcbridge-players-test-'));
  const c={runtimeDir:temp,username:'Probe',clientPort:25580};
  try {
    assert.equal(playerConfig(c),c);assert.equal(playerConfig(c,'Probe'),c);
    const b=playerConfig(c,'Second');
    assert.equal(b.username,'Second');assert.equal(b.runtimeDir,path.join(temp,'players','Second'));assert.equal(b.clientPort,undefined);
    // A player's settings resolve from the default ones, not from another player's.
    assert.equal(playerConfig(b,'Third').runtimeDir,path.join(temp,'players','Third'));assert.equal(playerConfig(b).username,'Probe');
    for(const bad of ['probe','two words','x'.repeat(17),'../up',''])assert.throws(()=>playerConfig(c,bad),bad);
    fs.mkdirSync(path.join(b.runtimeDir,'client'),{recursive:true});
    fs.writeFileSync(path.join(b.runtimeDir,'client','launch-state.json'),JSON.stringify({pid:-1,port:41234}));
    assert.equal(playerConfig(c,'Second').clientPort,41234);
    const listed=await listPlayers(c);
    assert.deepEqual(listed.map(p=>[p.player,p.default,p.running]),[['Probe',true,false],['Second',false,false]]);
    await assert.rejects(execute('mc_status',{player:'Ghost'},c),/Ghost has not been launched/);
    await assert.rejects(execute('mc_status',{player:'bad name'},c),/player/);
    for(const name of PLAYER_TOOLS)assert.ok(definitions.find(d=>d.name===name).inputSchema.properties.player,name);
    for(const name of ['mc_server_command','mc_stage_plugin','mc_players'])assert.equal(definitions.find(d=>d.name===name).inputSchema.properties.player,undefined,name);
    // Nothing runs when any step names an invalid player or a player for a server-only tool.
    await assert.rejects(execute('mc_run_scenario',{name:'p',steps:[{tool:'mc_status'},{tool:'mc_status',player:'no way'}]},c),/player must be/);
    await assert.rejects(execute('mc_run_scenario',{name:'p',steps:[{tool:'mc_server_command',args:{command:'list'},player:'Second'}]},c),/does not apply/);
    await assert.rejects(execute('mc_run_scenario',{name:'p',steps:[{tool:'mc_chat',args:{message:'x',player:'A'},player:'B'}]},c),/disagree/);
    await assert.rejects(execute('mc_shutdown',{all:true,player:'Second'},c),/either player or all/);
    const stopped=await execute('mc_stop',{},c);assert.deepEqual(stopped,{ok:true,stopped:[],unreachable:[]});
    // An assert without a player reads the default player.
    const plain=await execute('mc_run_scenario',{name:'p',steps:[{assert:{path:'connected',equals:true}}]},{...c,clientPort:undefined});
    assert.match(plain.error,/Probe has not been launched/);
    const report=await execute('mc_run_scenario',{name:'p',player:'Second',steps:[{tool:'mc_chat',args:{message:'x'}}]},c);
    assert.equal(report.passed,false);assert.equal(report.steps.length,0);assert.match(report.error,/fetch failed|ECONNREFUSED|ENOENT/);
    assert.match(report.stopError,/^Second: /);
  }finally {
    assert.equal(path.dirname(temp),os.tmpdir());assert.ok(path.basename(temp).startsWith('mcbridge-players-test-'));
    fs.rmSync(temp,{recursive:true,force:true});
  }
});

test('assertions reject missing fields and distinguish numeric and boolean values',()=>{
  assert.equal(checkAssertion({player:{x:4}}, {path:'player.x',min:3,max:5}).passed,true);
  assert.throws(()=>checkAssertion({connected:false},{path:'connected',equals:true}),/failed/);
  assert.throws(()=>checkAssertion({}, {path:'player.x',min:0}),/does not exist/);
});

test('plugin staging preserves an earlier staged JAR and rejects path traversal',async()=>{
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'mcbridge-stage-test-'));
  const c={serverDir:path.join(temp,'server'),runtimeDir:path.join(temp,'runtime')};
  const source=path.join(temp,'new.jar'), first=Buffer.from('504b03046669727374','hex'), second=Buffer.from('504b03047365636f6e64','hex');
  try {
    fs.writeFileSync(source,first);
    const one=await execute('mc_stage_plugin',{source,filename:'example.jar'},c);assert.equal(one.active,false);
    fs.writeFileSync(source,second);
    const two=await execute('mc_stage_plugin',{source,filename:'example.jar'},c);
    assert.notEqual(one.sha256,two.sha256);assert.deepEqual(fs.readFileSync(two.path),second);
    const backups=fs.readdirSync(path.join(c.runtimeDir,'backups'));assert.equal(backups.length,1);
    assert.deepEqual(fs.readFileSync(path.join(c.runtimeDir,'backups',backups[0])),first);
    await assert.rejects(execute('mc_stage_plugin',{source,filename:'../outside.jar'},c),/filename/);
  }finally {
    // Remove only the exact temporary directory created above, after checking its parent/prefix.
    assert.equal(path.dirname(temp),os.tmpdir());assert.ok(path.basename(temp).startsWith('mcbridge-stage-test-'));
    fs.rmSync(temp,{recursive:true,force:true});
  }
});

test('MCP stdio initializes, lists tools, reports validation errors and stays usable',async()=>{
  const p=spawn(process.execPath,['scripts/mcp.mjs'],{stdio:['pipe','pipe','pipe'],windowsHide:true});
  const lines=readline.createInterface({input:p.stdout}), pending=new Map();let stderr='';
  p.stderr.on('data',s=>stderr+=s);
  lines.on('line',s=>{const v=JSON.parse(s);pending.get(v.id)?.(v);});
  let id=0;
  function call(method,params={}){return new Promise((resolve,reject)=>{const next=++id;const t=setTimeout(()=>reject(Error('MCP timeout '+stderr)),3000);pending.set(next,v=>{clearTimeout(t);pending.delete(next);resolve(v);});p.stdin.write(JSON.stringify({jsonrpc:'2.0',id:next,method,params})+'\n');});}
  try {
    const init=await call('initialize',{protocolVersion:'2025-06-18'});assert.equal(init.result.protocolVersion,'2025-06-18');
    const tools=await call('tools/list');assert.ok(tools.result.tools.find(t=>t.name==='mc_screenshot'));
    const invalid=new Promise(resolve=>pending.set(null,resolve));
    p.stdin.write('null\n');assert.equal((await invalid).error.code,-32600);pending.delete(null);
    const bad=await call('tools/call',{name:'mc_input',arguments:{durationMs:99999,keys:[]}});assert.equal(bad.result.isError,true);
    assert.deepEqual((await call('ping')).result,{});
    assert.equal(stderr,'');
  }finally{p.stdin.end();p.kill();lines.close();}
});

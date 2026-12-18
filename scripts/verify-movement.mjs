// 仅在本项目空白实验室执行。临时平台只占用原先的空气，收尾只清除本次放置的方块。
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import {spawn} from 'node:child_process';
import readline from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';
import {root} from './paths.mjs';
import {projectConfig} from './project-config.mjs';
import {labInstance} from './testlab.mjs';

const project=fs.realpathSync(root),c=projectConfig(project),lab=labInstance(project);
const pid=Number(process.argv.find(a=>a.startsWith('--pid='))?.slice(6));
assert.ok(process.argv.includes('--isolated-probe')&&Number.isInteger(pid)&&pid>0);
assert.ok(lab?.record&&lab.name==='minecraft-dev-bridge'&&lab.server===c.serverDir&&/^Probe[a-f0-9]{8}$/.test(c.username));
const child=spawn(process.execPath,[path.join(root,'scripts/mcp.mjs')],{windowsHide:true,stdio:['pipe','pipe','inherit']});
const reader=readline.createInterface({input:child.stdout}),pending=new Map();
let seq=0;
reader.on('line',line=>{const res=JSON.parse(line);pending.get(res.id)?.(res);});
function call(method,params) {
  return new Promise((resolve,reject)=>{
    const id=++seq,timeout=setTimeout(()=>{pending.delete(id);reject(Error('Timeout '+method));},32000);
    pending.set(id,r=>{clearTimeout(timeout);pending.delete(id);if(r.error)reject(Error(r.error.message));else resolve(r.result);});
    child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n');
  });
}
async function tool(name,args={},expectedError) {
  const r=await call('tools/call',{name,arguments:{project,...args}});
  const body=r.structuredContent;
  assert.deepEqual(body,JSON.parse(r.content[0].text));
  if(expectedError) {
    assert.equal(r.isError,true,JSON.stringify(body).slice(0,400));
    assert.equal(body.failure?.code??body.error?.code,expectedError,JSON.stringify(body).slice(0,500));
  } else if(r.isError)throw Error(JSON.stringify(body).slice(0,2400));
  return body;
}
const user=c.username,placed=[],out={checks:[],routes:[],shots:[]};
const command=async(command,other={})=>(await tool('mc_server_command',{command,...other})).output;
const state=()=>tool('mc_status',{fields:['version','pid','tick','player','connected','screen','hidden','focused','mouseGrabbed','movement','input','inputRemainingMs']});
function pass(s){out.checks.push(s);console.log('PASS',s);}
async function released(){
  const s=await state();
  assert.equal(s.pid,pid);assert.equal(s.inputRemainingMs,0);assert.deepEqual(s.input.scancodes,[]);
  assert.equal(s.movement.active,false);assert.deepEqual(s.input.buttons,[]);
}
async function place(x,y,z,block='sea_lantern'){
  const pos=[x,y,z].join(' '),id='minecraft:'+block;
  const check=await command('execute if block '+pos+' minecraft:air run list');
  assert.ok(check.includes(user),'Not air: '+pos+' '+check);
  const response=await command('setblock '+pos+' '+id+' keep');
  assert.ok(/changed|placed|set block|更改|放置/i.test(response),pos+' '+response);
  placed.push([pos,id]);
}
async function position(x,y,z) {
  const text=await command('tp '+user+' '+x+' '+y+' '+z+' 0 15');
  assert.ok(text.includes(user),text);
  await tool('mc_wait',{path:'player.y',min:y-.01,max:y+.01,stableTicks:3});
  await tool('mc_wait',{path:'player.onGround',equals:true,stableTicks:2});
  const s=await state();
  assert.ok(Math.hypot(s.player.x-x,s.player.z-z)<.04,JSON.stringify(s.player));
}
async function serverPosition(target) {
  const output=await command('data get entity '+user+' Pos');
  const coords=output.match(/-?[\d.]+d\b/g)?.map(s=>parseFloat(s));
  assert.equal(coords?.length,3,output);
  assert.ok(Math.hypot(coords[0]-target.x,coords[2]-target.z)<(target.radius??.35)+.02&&Math.abs(coords[1]-target.y)<.07,output);
  return coords;
}
async function shot(label){
  const s=await tool('mc_screenshot',{width:960,height:540,label});
  assert.ok(fs.existsSync(s.path));out.shots.push(s.path);console.log('PNG',s.path);
}
let initial;
try {
  await call('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'bridge-motion',version:'1'}});
  const names=(await call('tools/list',{})).tools.map(t=>t.name);
  for(const name of ['mc_history','mc_terrain','mc_parkour','mc_motion','mc_wait'])assert.ok(names.includes(name));
  const s=await state();assert.equal(s.pid,pid);assert.ok(s.connected&&s.hidden&&!s.focused&&!s.mouseGrabbed);
  assert.equal(s.screen,null);assert.equal(s.version,'26.4');assert.equal(s.player.name,user);
  assert.match(await command('list'),new RegExp('1 .*'+user+'$'));
  initial=s.player;
  await tool('mc_stop');
  out.version=s.version;out.hidden=s.hidden;out.focused=s.focused;out.mouseGrabbed=s.mouseGrabbed;
  pass('独立隐藏客户端与新版 MCP 结构化回执');
  const invalid=await tool('mc_run_scenario',{name:'negative-resource',steps:[{tool:'mc_server_command',args:{command:'function bridge:missing'}}]},'COMMAND_RESOURCE');
  assert.equal(invalid.failedStep,0);
  await tool('mc_server_command',{command:'tp '+user+' 0 69 3 -180'},'COMMAND_SYNTAX');
  await tool('mc_client_command',{command:'bridge_command_does_not_exist',timeoutMs:1600},'COMMAND_SYNTAX');
  await tool('mc_client_command',{command:'/help',expect:'Help: Index',timeoutMs:3000});
  pass('RCON 缺失资源、错误坐标、玩家命令拒绝与 /help 回执');
  for(const [x,y,z,b] of [[-5,-57,4],[-5,-57,5],[-5,-57,7],[-3,-57,9],[-3,-56,12,'stone_slab'],[-1,-57,12],[0,-57,12],[1,-57,12],[4,-57,12]])await place(x,y,z,b);
  const reset=()=>position(-4.5,-56,4.5);
  await reset();
  const terrain=await tool('mc_terrain',{radius:6,vertical:2});
  assert.ok(terrain.surfaces.some(t=>t.x===-4.5&&t.z===7.5&&t.y===-56&&t.clear),JSON.stringify(terrain).slice(0,600));
  out.surfaces=terrain.surfaces;
  pass('实时碰撞顶面与净空扫描');
  await tool('mc_look',{yaw:-24,pitch:23});
  await tool('mc_key',{key:'F1'});
  try{await shot('parkour-start');}finally{await tool('mc_key',{key:'F1'});}
  await tool('mc_look',{yaw:170,pitch:0});
  const a=await tool('mc_motion',{label:'turn-strafe',detail:'full',segments:[
    {ticks:4,keys:['sneak','left'],turn:'smooth',yaw:-170,pitch:15},{ticks:4,keys:[]}]});
  assert.equal(a.trace.length,9);assert.equal(a.trace[4].tick-a.startTick,4);
  assert.ok(a.trace[1].yaw>170&&a.trace[1].yaw<180);
  assert.ok(a.trace.some(f=>f.sneak)&&Math.abs(a.last.x-a.initial.x)>.02);
  await released();
  await reset();
  const b=await tool('mc_motion',{label:'one-jump',segments:[{ticks:1,keys:['jump']},{ticks:18,keys:[],until:'landed'}]});
  assert.ok(b.events.some(e=>e.event==='landed')&&b.ticks>=10&&b.ticks<19);
  await tool('mc_motion',{label:'timeout',segments:[{ticks:3,keys:[],until:'landed'}]},'STEP_TIMEOUT');
  await released();
  const active=tool('mc_motion',{label:'cancel',segments:[{ticks:80,keys:['sneak']}]},'CANCELLED');
  for(let n=0;n<20;n++){if((await state()).movement.active)break;await delay(35);}
  await tool('mc_stop');await active;await released();
  pass('平滑跨角度边界、潜行横移、原地跳跃、条件超时与中途取消松键');
  const point=(x,y,z,mode='sprintJump',runupTicks)=>({x,y,z,mode,runupTicks});
  const routes=[
    {label:'corner',targets:[point(-4.5,-56,7.5),point(-2.5,-56,9.5),point(-2.5,-55.5,12.5),point(-.5,-56,12.5)]},
    {label:'runup',targets:[point(.5,-56,12.5,'walk'),point(4.5,-56,12.5,'sprintJump',4)]}
  ];
  for(const [i,plan] of routes.entries()) {
    plan.viewer=true;
    if(i===0)await reset();else await position(-.5,-56,12.5);
    let r;
    if(i===0&&process.argv.includes('--clip')) {
      await tool('mc_camera',{mode:'THIRD_PERSON_BACK'});
      const {id}=await tool('mc_capture_start',{width:960,height:540,fps:6,durationMs:5400,label:'parkour-course'});
      let capture;
      try {
        for(let k=0;k<35;k++) {
          capture=await tool('mc_capture_status',{id});
          if(capture.state==='recording')break;
          await delay(90);
        }
        assert.equal(capture.state,'recording');
        r=await tool('mc_parkour',plan);
      } finally {
        capture=await tool('mc_capture_status',{id});
        if(!capture.terminal)await tool('mc_capture_stop',{id});
        for(let k=0;k<40&&!capture.terminal;k++){await delay(100);capture=await tool('mc_capture_status',{id});}
        assert.ok(capture.terminal&&capture.savedFrames>0&&capture.writeFailures===0);
        out.capture={id,manifestPath:capture.manifestPath,frames:capture.savedFrames,missed:capture.missedRenderSlots,drops:capture.backpressureDrops};
        console.log('CLIP',JSON.stringify(out.capture));
      }
    } else r=await tool('mc_parkour',plan);
    await released();
    assert.equal(r.completed,plan.targets.length);
    assert.equal(r.events.filter(e=>e.event==='landed').length,plan.targets.filter(t=>t.mode!=='walk').length);
    const server=await serverPosition(plan.targets.at(-1));
    assert.ok(r.viewerPath&&fs.existsSync(r.viewerPath));
    out.routes.push({plan,server,ticks:r.ticks,events:r.events,reportPath:r.reportPath,viewerPath:r.viewerPath});
    console.log('ROUTE',JSON.stringify(out.routes.at(-1)));
    pass(plan.label+' 逐落点与服务端位置验证');
  }
  await tool('mc_look',{yaw:100,pitch:28});await shot('parkour-end');
  await reset();
  await tool('mc_parkour',{label:'negative-landing',targets:[point(-4.5,-56,10.5,'sprintJump',0)]},'MISSED_LANDING');
  await released();
  const history=await tool('mc_history',{failuresOnly:true});
  assert.ok(history.counts.MISSED_LANDING>0);
  const logs=await tool('mc_logs',{target:'client',summary:true});
  assert.ok(logs.groups.command?.count>=1);
  pass('偏离目标首次落地立即失败，离线可查错误码和命令日志');
} finally {
  try {
    if(initial&&(await state()).pid===pid){
      await tool('mc_stop');
      await tool('mc_camera',{mode:initial.camera});
      await command('tp '+user+' '+[initial.x,initial.y,initial.z,initial.yaw,initial.pitch].join(' '));
      for(const [pos,block] of placed.reverse()){
        await command('execute if block '+pos+' '+block+' run setblock '+pos+' minecraft:air');
        assert.ok((await command('execute if block '+pos+' minecraft:air run list')).includes(user),'Cleanup failed: '+pos);
      }
      await released();
    }
  }finally{child.stdin.end();reader.close();child.kill();}
}
console.log('RESULT',JSON.stringify(out));

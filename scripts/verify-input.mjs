// 仅在本工具自己的空白实验室运行。会重置专用 Probe 的背包，禁止指向其它项目。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import readline from 'node:readline';
import {setTimeout as delay} from 'node:timers/promises';
import {root} from './paths.mjs';
import {projectConfig} from './project-config.mjs';
import {labInstance} from './testlab.mjs';

const installation=fs.realpathSync(root);
const project=process.argv.includes('--legacy-26.3') ? path.join(installation,'.tmp','bridge-input-26.3') : installation;
const c=projectConfig(project), lab=labInstance(project);
assert.ok(lab?.record && lab.server===c.serverDir && /^Probe[a-f0-9]{8}$/.test(c.username));
assert.ok(process.argv.includes('--isolated-probe'),'Pass --isolated-probe only on the empty Bridge test instance');
const installed=JSON.parse(fs.readFileSync(path.join(root,'.mcp.json'))).mcpServers.minecraft_dev_bridge;
assert.equal(fs.realpathSync(installed.args[0]),path.join(installation,'scripts','mcp.mjs'));
const child=spawn(installed.command,installed.args,{windowsHide:true,stdio:['pipe','pipe','inherit']});
const input=readline.createInterface({input:child.stdout});
const pending=new Map();
let id=0, pid=Number(process.argv.find(a=>a.startsWith('--pid='))?.slice(6));
assert.ok(Number.isInteger(pid)&&pid>0,'Specify the PID returned by mc_launch');
input.on('line',line=>{
  const msg=JSON.parse(line);
  pending.get(msg.id)?.(msg);
});
function call(method,params) {
  return new Promise((resolve,reject)=>{
    const next=++id;
    const timer=setTimeout(()=>{pending.delete(next);reject(Error('MCP timed out: '+method));},25000);
    pending.set(next,res=>{clearTimeout(timer);pending.delete(next);resolve(res);});
    child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:next,method,params})+'\n');
  });
}
async function tool(name,args={}) {
  const {result,error}=await call('tools/call',{name,arguments:{...args,project}});
  if(error||result.isError)throw Error(name+' '+(error?.message??result.content[0].text));
  return JSON.parse(result.content[0].text);
}
const checks=[], shots=[];
const pass=s=>{checks.push(s);console.log('PASS',s)};
async function state(extra=[]) {
  const s=await tool('mc_status',{fields:['pid','connected','version','hidden','focused','mouseGrabbed','gui','screen','editBox','input','inputRemainingMs','player','target','carried','slots',...extra]});
  assert.equal(s.pid,pid);
  if(process.argv.includes('--legacy-26.3'))assert.equal(s.version,'26.3');
  assert.equal(s.hidden,true);
  assert.equal(s.focused,false);
  assert.equal(s.mouseGrabbed,false);
  assert.equal(s.connected,true);
  assert.equal(s.input.virtualFocus,true);
  return s;
}
async function until(fn,msg) {
  const end=Date.now()+5500;
  do {const s=await state();if(fn(s))return s;await delay(70);}while(Date.now()<end);
  throw Error('Timeout: '+msg);
}
const key=(key,action='tap',other={})=>tool('mc_key',{key,action,...other});
const mouse=(action,other={})=>tool('mc_mouse',{action,...other});
const text=(text,action='type',other={})=>tool('mc_text',{text,action,...other});
const cmd=command=>tool('mc_server_command',{command});
const shot=async label=>{const r=await tool('mc_screenshot',{width:960,height:600,label});shots.push(r.path);console.log('PNG',r.path)};
let mine=false;
try {
  await call('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'input-check',version:'1'}});
  const names=(await call('tools/list',{})).result.tools.map(t=>t.name);
  for(const name of ['mc_key','mc_mouse','mc_text','mc_input'])assert.ok(names.includes(name));
  let s=await state(['bindings']);
  mine=true;
  console.log('start',s.version,s.screen,s.input,s.gui);
  assert.ok((await cmd('list')).output.includes(c.username));
  if(s.screen)await tool('mc_interact',{action:'close_screen'});
  await tool('mc_stop');
  assert.equal(s.bindings['key.inventory'].scan,8);
  pass('已安装 MCP 和独立玩家，实际键位可查');
  await tool('mc_input',{keys:['right_shift'],durationMs:1500});
  s=await state();
  assert.deepEqual(s.input.scancodes,[229]);assert.equal(s.input.shift,true);assert.equal(s.input.modifiers,2);
  await key('left_shift','down');await key('RShift','up');
  s=await state();assert.equal(s.input.shift,true);assert.equal(s.input.modifiers,1);
  await key('LShift','up');assert.equal((await state()).input.shift,false);
  pass('左右 Shift 物理键与轮询相互独立');
  await key('RCtrl+RAlt+RightSuper','down',{durationMs:450});
  s=await state();assert.equal(s.input.modifiers,128+512+2048);
  await until(t=>t.input.modifiers===0,'modifier expiry');
  pass('右侧 Ctrl、Alt、Super 及超时释放');
  const p=(await state()).player;
  await tool('mc_input',{keys:['forward','sneak'],durationMs:900});
  await until(t=>t.player.sneaking && Math.hypot(t.player.x-p.x,t.player.z-p.z)>0.05,'move and sneak');
  await tool('mc_stop');await until(t=>!t.player.sneaking,'release sneak');
  pass('兼容动作移动和潜行');
  await key('F5');await until(t=>t.player.camera!==p.camera,'F5');
  await tool('mc_camera',{mode:p.camera});
  await key('F11');await state();
  await key('3');await until(t=>t.player.hotbar===2,'hotbar');
  await mouse('scroll',{dy:1});await until(t=>t.player.hotbar===1,'wheel');
  const view=(await state()).player;
  await mouse('move',{dx:46,dy:18});
  await until(t=>t.player.yaw!==view.yaw && t.player.pitch!==view.pitch,'mouse look');
  pass('F5、F11 隐藏保护、数字键、滚轮、相对转向');
  await key('Escape');
  await until(t=>t.screen?.endsWith('PauseScreen'),'pause screen');
  const pause=await state(['widgets']);
  const resume=pause.widgets.find(w=>w.active&&w.visible&&/回到游戏|继续游戏|返回游戏|返回至游戏|Back to Game/i.test(w.text));
  assert.ok(resume,JSON.stringify(pause.widgets.map(w=>w.text)));
  await assert.rejects(mouse('click',{x:resume.x,y:resume.y,screen:'stale'}),/Screen changed/);
  await tool('mc_ui_click',{screen:pause.screen,index:resume.index});
  await until(t=>!t.screen,'resume game');
  pass('拒绝过期界面与点击暂停菜单控件');
  await key('T');
  const chat=await until(t=>t.screen?.endsWith('ChatScreen') && t.editBox,'open chat');
  await text('pin','preedit',{caret:2});assert.equal((await state()).input.preedit,true);
  await text('隐藏输入🌿');
  s=await state();assert.equal(s.editBox.text,'隐藏输入🌿');assert.equal(s.input.preedit,false);
  await key('right_shift+left');s=await state();assert.equal(s.editBox.selection,'🌿');
  await shot('right-shift-selection');
  await key('right_control+A');await key('Ctrl+C');await key('End');await key('Ctrl+V');
  assert.equal((await state()).editBox.text,'隐藏输入🌿隐藏输入🌿');
  await key('Ctrl+A');await text('粘贴成功','paste');
  assert.equal((await state()).editBox.text,'粘贴成功');
  await key('Ctrl+A');await key('Backspace');
  await text('','clipboard');await key('Ctrl+V');
  assert.equal((await state()).editBox.text,'');
  await key('a');await key('Shift+B');assert.equal((await state()).editBox.text,'aB');
  await key('Backspace','down',{autoRepeat:false});await key('Backspace','repeat');await key('Backspace','up');
  assert.equal((await state()).editBox.text,'');
  await key('K','down',{durationMs:800});
  await until(t=>t.editBox.text.length>=2,'auto-repeat');
  await until(t=>t.input.scancodes.length===0,'release auto-repeat');
  await key('Escape','tap',{screen:chat.screen});await until(t=>!t.screen,'close chat');
  pass('右 Shift 选择表情、中文预编辑、私有复制粘贴、字符输入、重复键');
  await cmd('clear '+c.username);
  await tool('mc_hotbar',{slot:0});
  await cmd('item replace entity '+c.username+' hotbar.0 with minecraft:spyglass');
  await until(t=>t.slots[36].item==='minecraft:spyglass','spyglass');
  await tool('mc_input',{keys:['use'],durationMs:1700});
  await until(t=>t.player.usingItem,'mapped use');
  await tool('mc_stop');await until(t=>!t.player.usingItem,'release use');
  await mouse('down',{button:'right'});
  await until(t=>t.player.usingItem,'mouse use');
  await mouse('up',{button:'right'});await until(t=>!t.player.usingItem,'release right');
  await cmd('clear '+c.username);
  const pos=(await state()).player;
  const block=[Math.floor(pos.x),Math.floor(pos.y)+1,Math.floor(pos.z)+3].join(' ');
  await tool('mc_look',{yaw:0,pitch:0});
  const hasBlock=async type=>(await cmd('execute if block '+block+' minecraft:'+type+' run list')).output.includes(c.username);
  assert.ok(await hasBlock('air'),'Expected air at test position');
  try {
    for(const control of ['mouse','input']) {
      await cmd('setblock '+block+' minecraft:dirt');
      assert.ok(await hasBlock('dirt'));
      await until(t=>t.target?.block==='minecraft:dirt' && [t.target.x,t.target.y,t.target.z].join(' ')===block,'aim at dirt');
      const started=Date.now();
      if(control==='mouse') await mouse('down',{button:'left',durationMs:3200});
      else await tool('mc_input',{keys:['attack'],durationMs:3200});
      let seen=false,broken=false;
      do {
        const sample=await state();
        seen ||= sample.player.destroying;
        if(sample.target?.block!=='minecraft:dirt'&&await hasBlock('air')){broken=true;break;}
        await delay(70);
      } while(Date.now()-started<3500);
      console.log('dig',control,{seen,broken,ms:Date.now()-started});
      await tool('mc_stop');
      assert.ok(broken,control+' did not break dirt');
    }
  } finally {
    if(await hasBlock('dirt'))await cmd('setblock '+block+' minecraft:air');
  }
  pass('原版左右键和旧 attack/use 动作均能挖掉泥土、举起并放下望远镜');
  await cmd('clear '+c.username);
  await cmd('give '+c.username+' minecraft:stone 12');
  await key('right_ctrl','down',{autoRepeat:false});
  await key('bind:key.inventory');
  const inv=await until(t=>t.screen?.endsWith('InventoryScreen') && t.slots.some(x=>x.item==='minecraft:stone'),'open inventory');
  assert.equal(inv.input.ctrl,false);
  const at=(s,i)=>{const slot=s.slots[i];assert.ok(Number.isFinite(slot.x)&&Number.isFinite(slot.y));return {x:slot.x,y:slot.y,screen:inv.screen}};
  const source=inv.slots.find(x=>x.item==='minecraft:stone');
  assert.ok(source.slot>=36);
  await key('right_shift','down',{durationMs:2500});
  await mouse('click',at(inv,source.slot));
  s=await until(t=>t.slots.some(x=>x.slot>=9 && x.slot<36 && x.item==='minecraft:stone'),'right shift quick move');
  await key('right_shift','up');
  const moved=s.slots.find(x=>x.item==='minecraft:stone');
  await mouse('click',{...at(s,moved.slot),button:'right'});
  await until(t=>t.carried.count===6,'split stack');
  // 挖掘回归产生的掉落物可能在分堆时进入快捷栏。改用背包内空位并断言物品种类与精确数量。
  assert.ok([16,17,18].every(i=>s.slots[i].count===0));
  await mouse('down',at(s,16));
  await mouse('move',at(s,17));
  await mouse('move',at(s,18));
  await mouse('up',at(s,18));
  s=await until(t=>t.carried.count===0 && [17,18].every(i=>t.slots[i].item==='minecraft:stone' && t.slots[i].count===3),'drag distribute 3+3');
  assert.equal(s.slots[moved.slot].count,6);
  assert.equal(s.slots.reduce((n,x)=>n+(x.item==='minecraft:stone'?x.count:0),0)+s.carried.count,12);
  await shot('inventory-drag');
  await key('escape');await until(t=>!t.screen,'close inventory');
  pass('E 打开背包、右 Shift 快移、右键平分和多格拖动');
  await tool('mc_stop');
  await key('right_shift','down');await mouse('down',{button:'x2'});
  await tool('mc_stop');
  s=await state();
  assert.deepEqual(s.input.buttons,[]);assert.deepEqual(s.input.scancodes,[]);assert.equal(s.input.modifiers,0);
  const fail={name:'release-on-failure',steps:[{tool:'mc_key',args:{key:'RShift',action:'down'}},{tool:'mc_mouse',args:{action:'down',button:'x1'}},{assert:{path:'input.shift',equals:true}},{assert:{path:'hidden',equals:false}}]};
  await assert.rejects(tool('mc_run_scenario',fail),/Assertion failed: hidden/);
  s=await state();assert.deepEqual(s.input.buttons,[]);assert.deepEqual(s.input.scancodes,[]);assert.equal(s.inputRemainingMs,0);
  pass('停止、故障退出和输入清理');
  console.log(JSON.stringify({checks,shots,version:s.version,hidden:s.hidden,focused:s.focused,mouseGrabbed:s.mouseGrabbed}));
} catch (e) {
  if(mine) {
    const s=await state().catch(()=>null);
    if(s) console.log('FAIL STATE',JSON.stringify({...s,slots:s.slots?.filter(x=>x.count)}));
  }
  throw e;
} finally {
  try { if(mine) await tool('mc_stop'); }
  finally {child.stdin.end();input.close();child.kill();}
}

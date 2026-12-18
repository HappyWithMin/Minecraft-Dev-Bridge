import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {execute,content,definitions} from './tools.mjs';
import {root} from './paths.mjs';
import {projectConfig} from './project-config.mjs';
import {labInstance} from './testlab.mjs';
const project=fs.realpathSync(root),lab=labInstance(project),c=projectConfig(project);
const pid=Number(process.argv[2]);
assert.ok(lab?.record&&lab.name==='minecraft-dev-bridge'&&lab.server===c.serverDir&&/^Probe[a-f0-9]{8}$/.test(c.username));
const t=(name,args={})=>execute('mc_'+name,{project,...args});
const brief=await t('status',{brief:true});
assert.ok(brief.connected&&!brief.screen&&pid===brief.pid);
const full=await t('status');assert.equal(full.pid,pid);
assert.ok(full.hidden&&!full.focused&&!full.mouseGrabbed&&!full.capture&&!full.inputRemainingMs);
const cmd=async command=>(await t('server_command',{command})).output;
assert.match(await cmd('list'),new RegExp('1 .*'+c.username+'$'));
const label='BridgeTest'+crypto.randomUUID().slice(0,8);
const live={version:full.version,toolCount:definitions.length,bytes:{full:Buffer.byteLength(JSON.stringify(full)),brief:Buffer.byteLength(JSON.stringify(brief))}};
try {
  const tab=await t('tab_complete',{text:'/hel',limit:8});
  assert.ok(tab.suggestions.some(s=>s.applied==='/help'),JSON.stringify(tab));
  const start=(await t('events',{limit:1})).latest;
  await cmd('title '+c.username+' actionbar '+JSON.stringify(label));
  const event=await t('wait',{event:{types:['actionbar'],contains:label,since:start},timeoutMs:3000});
  assert.equal(event.event.type,'actionbar');
  const sections=await t('status',{fields:['hud','scoreboard','entities','tabList','tooltip','graphics']});
  assert.equal(sections.hud.actionBar,label);assert.ok(sections.tabList.players.some(p=>p.name===c.username));
  assert.ok(Array.isArray(sections.entities)&&Array.isArray(sections.tooltip)&&Object.hasOwn(sections.scoreboard,'sidebar'));
  const next=await t('events',{types:['actionbar'],since:event.next,contains:label});
  assert.equal(next.events.length,0);
  const sample=await content('mc_events',{project,since:start,contains:label,types:['actionbar']});
  assert.equal(sample.structuredContent.events.length,1);
  const scenario=await t('run_scenario',{name:'review-event',steps:[
    {tool:'mc_server_command',args:{command:'title '+c.username+' title '+JSON.stringify(label)}},
    {tool:'mc_wait',args:{event:{types:['title'],contains:label,since:start},timeoutMs:3000}},
    {assert:{path:'hud.title',equals:label}},{tool:'mc_motion',args:{segments:[{ticks:1,keys:['jump']},{ticks:18,keys:[],until:'landed'}]}},
    {assert:{path:'player.onGround',equals:true}}]});
  assert.ok(scenario.passed,JSON.stringify(scenario));
  const shot=await t('screenshot',{width:960,height:540,label:'review-title'});
  live.result={completion:true,event:event.event.type,paging:true,sections:Object.keys(sections),scenario:scenario.passed,ticks:scenario.steps[3].ticks,render:full.render,graphics:full.graphics,shot:shot.path};
  console.log(JSON.stringify(live));
  fs.writeFileSync(path.join(root,'.tmp','preflight-live.json'),JSON.stringify(live,null,2));
}finally{
  if((await t('status',{brief:true})).pid===pid){await cmd('title '+c.username+' clear');await t('stop');}
}

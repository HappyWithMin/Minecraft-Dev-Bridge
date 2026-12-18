import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import {setTimeout as delay} from 'node:timers/promises';
import {root} from './paths.mjs';
import {execute,content} from './tools.mjs';
import {projectConfig} from './project-config.mjs';
import {labInstance} from './testlab.mjs';
const pid=Number(process.argv[2]),project=fs.realpathSync(root),c=projectConfig(project);
assert.ok(labInstance(project)?.name==='minecraft-dev-bridge'&&Number.isInteger(pid)&&pid>0);
const t=(name,args={})=>execute('mc_'+name,{project,...args});
const s=await t('status',{fields:['pid','player','screen','capture','render','graphics','connected','hidden','focused','mouseGrabbed']});
assert.ok(s.pid===pid&&s.connected&&s.hidden&&!s.focused&&!s.mouseGrabbed&&!s.screen&&!s.capture);
assert.match((await t('server_command',{command:'list'})).output,new RegExp('1 .*'+c.username+'$'));
const before=await t('storage_status');
let clip;
try{
 const data=await content('mc_screenshot',{project,width:960,height:540,retention:'temp',label:'quota-probe',image:false});
 assert.equal(data.content.length,1);
 const shot=data.structuredContent;assert.equal(shot.storage.state,'ready');assert.equal(shot.storage.retention,'temp');
 const pin=await t('capture_retain',{id:shot.captureId,action:'keep'});assert.equal(pin.retention,'keep');
 const newClip=await t('capture_start',{width:960,height:540,retention:'temp',fps:10,durationMs:1800,label:'quota-stream'});
 clip=newClip.id;
 assert.equal(newClip.storage.state,'pending');
 const mid=await t('storage_status');assert.ok(mid.usage.reservedBytes>0);
 const end=Date.now()+18000;let info;
 do {await delay(150);info=await t('capture_status',{id:clip,detail:'summary'});}while(!info.terminal&&Date.now()<end);
 assert.equal(info.state,'completed');assert.equal(info.frames,undefined);assert.ok(info.savedFrames>0&&info.writeFailures===0);
 assert.ok(info.storage?.state==='ready'&&info.storage.bytes>0);
 const full=await t('capture_status',{id:clip});
 const release=await t('capture_retain',{id:clip,action:'release'});
 assert.ok(release.eligibleAt>Date.now()&&fs.existsSync(info.manifestPath));
 const plan=await t('storage_plan');assert.ok(!plan.planId&&plan.skipped.clientActiveOrUnknown);
 const scenario=await t('run_scenario',{name:'quota-proof',steps:[{assert:{path:'hidden',equals:true}},
  {tool:'mc_motion',args:{viewer:true,segments:[{ticks:1,keys:['jump']},{ticks:18,keys:[],until:'landed'}]}},
  {assert:{path:'player.onGround',equals:true}}]});
 assert.ok(scenario.passed,JSON.stringify(scenario));
 const after=await t('storage_status');
 assert.equal(after.usage.reservedBytes,0);
 assert.ok(after.usage.managedBytes>before.usage.managedBytes&&after.usage.temporaryBytes>0);
 const last=await t('status',{fields:['render','inputRemainingMs','capture']});
 assert.equal(last.capture,null);assert.equal(last.inputRemainingMs,0);assert.deepEqual(last.render,s.render);
 const result={graphics:s.graphics,shot:shot.captureId,clip,shotBytes:shot.storage.bytes,runId:shot.storage.runId,
    frames:[info.savedFrames,info.requestedFrames],missed:info.missedRenderSlots,drops:info.backpressureDrops,
    summaryBytes:Buffer.byteLength(JSON.stringify(info)),fullBytes:Buffer.byteLength(JSON.stringify(full)),
    scenario:scenario.passed,restored:last.render,grace:release.eligibleAt,usage:after.usage,activePlanSkipped:true};
 console.log(JSON.stringify(result));
 fs.mkdirSync(path.join(root,'.tmp'),{recursive:true});
 fs.writeFileSync(path.join(root,'.tmp','storage-live.json'),JSON.stringify(result,null,2));
}finally{
 const last=await t('status',{fields:['pid','capture']});
 if(last.pid===pid){
  if(clip&&last.capture?.id===clip)await t('capture_stop',{id:clip});
  await t('stop');
 }
}

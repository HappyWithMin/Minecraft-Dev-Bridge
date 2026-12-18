import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {root} from './paths.mjs';
import {execute} from './tools.mjs';
import {projectConfig} from './project-config.mjs';
import {labInstance} from './testlab.mjs';

const project=fs.realpathSync(root),c=projectConfig(project),lab=labInstance(project);
const [tag,pidText]=process.argv.slice(2),pid=Number(pidText);
assert.ok(lab?.name==='minecraft-dev-bridge'&&lab.record&&c.serverDir===lab.server&&/^Probe[a-f0-9]{8}$/.test(c.username));
assert.ok(Number.isSafeInteger(pid)&&pid>0&&/^[a-z0-9-]{1,22}$/.test(tag));
const tool=(name,args={})=>execute('mc_'+name,{project,...args});
const get=()=>tool('status',{fields:['pid','connected','screen','gui','hidden','focused','mouseGrabbed','player','render','graphics','fps','capture','inputRemainingMs']});
const until=Date.now()+150000;
let s;
do {
  try{s=await get();}catch(e){if(!/fetch failed|ENOENT|timeout/i.test(e.message))throw e;}
  if(s?.pid)assert.equal(s.pid,pid);
  if(s?.connected&&!s.screen&&!s.gui?.overlay&&s.player?.onGround)break;
  await delay(900);
}while(Date.now()<until);
assert.ok(s?.connected&&s.hidden&&!s.focused&&!s.mouseGrabbed&&!s.screen&&!s.capture&&!s.inputRemainingMs);
assert.equal(s.player.name,c.username);
assert.ok((await tool('server_command',{command:'list'})).output.includes('1 of a max of 2'));
console.log('READY',JSON.stringify({pid,graphics:s.graphics,render:s.render}));
const base=s.render,log=path.join(c.runtimeDir,'client','logs','latest.log');
const swaps=()=>fs.readFileSync(log,'utf8').split('\n').filter(l=>/swapchain out of date/i.test(l)).length;
const data={tag,render:base,graphics:s.graphics,groups:[]};
for(const height of [600,540]) {
  const rows=[],before=swaps();
  for(let i=0;i<7;i++) {
    const t=performance.now();
    const result=await tool('screenshot',{label:tag+'-'+height+'-'+i,width:960,height});
    const ms=Math.round(performance.now()-t);
    assert.equal(result.width,960);assert.equal(result.height,height);assert.ok(result.restored);
    const f=fs.readFileSync(result.path);assert.equal(f.readUInt32BE(16),960);assert.equal(f.readUInt32BE(20),height);
    rows.push({id:result.captureId,ms,tick:result.tick,bytes:f.length,fastPath:result.fastPath});
  }
  const stable=await get();assert.equal(stable.pid,pid);assert.deepEqual(stable.render,base);
  const samples=rows.slice(1).map(r=>r.ms).sort((a,b)=>a-b);
  const group={height,swaps:swaps()-before,medianMs:(samples[2]+samples[3])/2,samples,rows};
  data.groups.push(group);console.log('SHOTS',height,group.medianMs,samples,group.swaps);
}
const rec=await tool('capture_start',{label:tag+'-stream',width:base.width,height:base.height,fps:10,durationMs:2500});
let clip;
try{
  const end=Date.now()+20000;
  do{await delay(300);clip=await tool('capture_status',{id:rec.id});}while(!clip.terminal&&Date.now()<end);
  assert.ok(clip.terminal&&clip.state==='completed'&&clip.writeFailures===0);
}finally{if(!clip?.terminal)await tool('capture_stop',{id:rec.id});}
const {id,savedFrames,missedRenderSlots,backpressureDrops,writeFailures,observedFps,fastPath,queueLimit}=clip;
data.clip={id,savedFrames,missedRenderSlots,backpressureDrops,writeFailures,observedFps,fastPath,queueLimit};
const last=await get();assert.equal(last.pid,pid);assert.deepEqual(last.render,base);
const out=path.join(root,'.tmp','bench-'+tag+'.json');fs.writeFileSync(out,JSON.stringify(data,null,2));
console.log('CLIP',JSON.stringify(data.clip));

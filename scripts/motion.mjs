import path from 'node:path';
import fs from 'node:fs';
import {randomUUID} from 'node:crypto';
import {rpc} from './client.mjs';
import {writeProtected} from './storage/ledger.mjs';
import {trajectoryViewer} from './trajectory.mjs';
import {evidenceLabel,evidenceStamp} from './testlab.mjs';

const integer=(minimum,maximum)=>({type:'integer',minimum,maximum});
const number=(minimum,maximum)=>({type:'number',minimum,maximum});
const object=(properties,required)=>({type:'object',properties,required,additionalProperties:false});
const list=(items,maxItems)=>({type:'array',items,minItems:1,maxItems});
const keys={type:'array',items:{type:'string',enum:['forward','back','left','right','sprint','jump','sneak']},uniqueItems:true,maxItems:7};
const segment=object({ticks:integer(1,180),keys,yaw:number(-36000,36000),pitch:number(-90,90),
  turn:{type:'string',enum:['instant','linear','smooth']},until:{type:'string',enum:['landed','airborne','collision']}},['ticks','keys']);
const point=object({x:number(-30000000,30000000),y:number(-2048,2048),z:number(-30000000,30000000),
  mode:{type:'string',enum:['walk','jump','sprintJump']},runupTicks:integer(0,16),radius:number(.08,.8),timeoutTicks:integer(4,100)},['x','y','z','mode']);
const common={label:{type:'string',pattern:'^[A-Za-z0-9_-]{1,40}$'},detail:{type:'string',enum:['summary','full']},maxFall:number(.5,20),
  viewer:{type:'boolean',description:'同时写入可离线拖动逐刻查看的 HTML，返回 viewerPath。'}};
export function motionDefinitions(tool) {
  return [
    tool('mc_motion','在隐藏客户端按游戏刻执行移动。每段 ticks、keys 必填，朝向可选 instant/linear/smooth。until=landed 须先腾空，超时中止。最多 180 刻。逐刻证据写入 reportPath。',{...common,segments:list(segment,64)},['segments']),
    tool('mc_parkour','给定脚底落点序列，mode 为 walk/jump/sprintJump。自动估算助跑刻数，runupTicks 可覆盖。检查首次落地和站稳，失败松键。最多 180 刻。',{...common,targets:list(point,12),maxTicks:integer(4,180)},['targets']),
    tool('mc_terrain','仅读取附近已加载方块的碰撞表面，给出顶面中心坐标、可站立性和材质供选点。radius 默认 4，vertical 默认 3。',{radius:integer(1,8),vertical:integer(1,6),limit:integer(1,160)},[],true)
  ];
}
export function validateMotion(name,args) {
  if(name==='mc_motion'){
    let total=0;
    for(const [i,s] of args.segments.entries()){
      total+=s.ticks;
      const has=k=>s.keys.includes(k);
      if((has('forward')&&has('back'))||(has('left')&&has('right')))throw Error('segments['+i+']: conflicting movement keys');
      if(s.turn&&s.yaw===undefined&&s.pitch===undefined)throw Error('segments['+i+']: turn requires yaw or pitch');
    }
    if(total>180)throw Error('Movement must be <=180 ticks');
  } else {
    for(const [i,t] of args.targets.entries()){
      if(t.mode==='walk'&&t.runupTicks)throw Error('targets['+i+']: runupTicks applies to jumps only');
      if((t.runupTicks??0)>=(t.timeoutTicks??60))throw Error('targets['+i+']: runup must be shorter than timeout');
    }
  }
}

export async function runMotion(c,name,args) {
  const dir=c.reportDir??path.join(c.runtimeDir,'reports');
  fs.mkdirSync(dir,{recursive:true});
  const {detail,label,viewer,...plan}=args;
  const startedAt=new Date().toISOString();
  const reportPath=path.join(dir,evidenceStamp()+'-motion-'+evidenceLabel(label,name==='mc_motion'?'input':'parkour')+'-'+randomUUID().slice(0,8)+'.json');
  const result=await rpc(c,name.slice(3),plan);
  const {trace,...summary}=result;
  const report={...summary,ok:summary.passed,startedAt,finishedAt:new Date().toISOString(),reportPath,tool:name,plan};
  writeProtected(c,'reports',reportPath,'motion',JSON.stringify({...report,trace}));
  if(viewer) {
    const html=reportPath.slice(0,-5)+'.html';
    try {writeProtected(c,'reports',html,'viewer',trajectoryViewer({...report,trace}));report.viewerPath=html;}
    catch(e){report.viewerError=e.message;}
  }
  return detail==='full'?{...report,trace}:report;
}

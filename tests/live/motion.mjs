// The dedicated scratch server owns this flat-world course. Verify landings from the server too.
import fs from 'node:fs';
import {attempt,check,cmd,NAME,t,arena,sleep} from './harness.mjs';

async function position(x,z){
  await cmd('tp '+NAME+' '+x+' -56 '+z+' 0 15');
  await t('mc_wait',{path:'player.y',min:-56.01,max:-55.99,stableTicks:3});
  await t('mc_wait',{path:'player.onGround',equals:true,stableTicks:2});
}
async function landed(point){
  const msg=await cmd('data get entity '+NAME+' Pos');
  const p=msg.match(/-?[\d.]+d\b/g)?.map(parseFloat);
  return p?.length===3&&Math.hypot(p[0]-point.x,p[2]-point.z)<0.37&&Math.abs(p[1]-point.y)<0.07;
}
export default async function motion(){
  await attempt('movement and server-side parkour',async()=>{
    await arena();
    await cmd('fill -6 -57 3 6 -52 14 air');
    for(const [x,y,z,id] of [[-5,-57,4],[-5,-57,5],[-5,-57,7],[-3,-57,9],[-3,-56,12,'stone_slab'],[-1,-57,12],[0,-57,12],[1,-57,12],[4,-57,12]])
      await cmd('setblock '+[x,y,z,id??'stone'].join(' '));
    await position(-4.5,4.5);
    const terrain=await t('mc_terrain',{radius:6,vertical:2});
    check('terrain reports the landing surface and clearance',terrain.surfaces.some(p=>p.x===-4.5&&p.z===7.5&&p.y===-56&&p.clear));
    const jump=await t('mc_motion',{segments:[{ticks:1,keys:['jump']},{ticks:18,keys:[],until:'landed'}]});
    check('tick input reports a real takeoff and landing',jump.passed&&jump.ticks>=10&&jump.ticks<19&&jump.events.some(e=>e.event==='landed'),jump.error);
    const point=(x,y,z,mode='sprintJump',runupTicks)=>({x,y,z,mode,...(runupTicks?{runupTicks}:{})});
    const routes=[
      ['corner',-4.5,4.5,[point(-4.5,-56,7.5),point(-2.5,-56,9.5),point(-2.5,-55.5,12.5),point(-.5,-56,12.5)]],
      ['runup',-.5,12.5,[point(.5,-56,12.5,'walk'),point(4.5,-56,12.5,'sprintJump',4)]]
    ];
    for(const [label,x,z,targets] of routes){
      await position(x,z);
      const result=await t('mc_parkour',{label,targets,viewer:true});
      await sleep(200);
      check(label+' path finishes every target with a replay',result.passed&&result.completed===targets.length&&!!result.viewerPath&&fs.existsSync(result.viewerPath),result.error);
      check(label+' final coordinates verified over RCON',await landed(targets.at(-1)));
    }
  });
}

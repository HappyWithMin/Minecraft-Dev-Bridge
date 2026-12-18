// Exercise both identities in sequence, with at most one hidden client alive.
import {attempt,check,ready,sleep,t,NAME} from './harness.mjs';
import {content} from '../../scripts/tools.mjs';
import path from 'node:path';

export default async function named(){
  await attempt('named client lifecycle',async()=>{
    const first=await t('mc_status',{fields:['pid','connected']});
    // The multiplayer suite may already have shut down every client.
    if(first.available!==false)await t('mc_shutdown',{expectedPid:first.pid});
    for(let i=0;i<60;i++){
      if(!(await t('mc_players')).players.some(p=>p.running))break;
      await sleep(500);
    }
    if((await t('mc_players')).players.some(p=>p.running))throw Error('Previous test client still active');
    const player='BridgeGuest';
    const current=await ready(player);
    const entries=(await t('mc_players')).players;
    const guest=entries.find(p=>p.player===player),primary=entries.find(p=>p.player===NAME);
    check('named client has a private loopback port and identity',!!guest?.connected&&primary.running===false&&guest.port!==primary.port&&current.player.name===player&&current.hidden);
    const state=await t('mc_status',{player,brief:true});
    check('routed status is the same client',state.connected&&state.pid===guest.pid);
    const run=await t('mc_run_scenario',{name:'one-at-a-time',player,steps:[
      {tool:'mc_turn',args:{yaw:15,pitch:5,durationMs:250}},
      {waitFor:{path:'turnRemainingMs',equals:0}},
      {assert:{path:'player.name',equals:player}},
      {tool:'mc_server_command',args:{command:'list'}}
    ]});
    check('named scenarios preserve ownership and release inputs',run.passed&&run.steps[0].player===player&&run.steps[2].player===player&&!run.steps[3].player,run.error);
    const shot=await content('mc_screenshot',{player,width:960,height:540});
    check('named capture is under its own directory',shot.structuredContent.path.includes(path.join('players',player))&&shot.content.some(b=>b.type==='image'));
    const usage=await t('mc_storage_status',{player});
    check('named storage settles with no outstanding reservation',usage.usage.reservedBytes===0&&usage.usage.protectedBytes>0);
    const stopped=await t('mc_stop');
    check('release targets the live player only',stopped.stopped.length===1&&stopped.stopped[0]===player);
    const shutdown=await t('mc_shutdown',{all:true});
    check('shutdown all finds the named client and no old PID',shutdown.shutdown.length===1&&shutdown.shutdown[0]===player);
  });
}

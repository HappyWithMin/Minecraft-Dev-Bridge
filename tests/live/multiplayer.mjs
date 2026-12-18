// Two test players driven from one MCP surface. Runs last: it shuts every client down.
import path from 'node:path';
import { execute, content } from '../../scripts/tools.mjs';
import { t, sleep, cmd, mark, events, check, attempt, ready, c, NAME } from './harness.mjs';

const B='ProbeTwo';
const st=(player,extra={})=>t('mc_status',{...(player?{player}:{}),...extra});

export default async function multiplayer() {
  await attempt('two players', async()=>{
    await ready();
    await ready(B);
    const second=await st(B);
    check('a second client also starts hidden and unfocused',second.hidden===true&&second.focused===false,JSON.stringify({hidden:second.hidden,focused:second.focused}));
    const list=(await t('mc_players')).players.filter(p=>p.running);
    check('mc_players lists both connected clients',list.length===2&&list.every(p=>p.connected&&p.hidden===true&&p.focused===false),JSON.stringify(list.map(p=>[p.player,p.connected,p.port])));
    const a=await st(), b=await st(B);
    check('each player name is its own client',a.player.name===NAME&&b.player.name===B,`${a.player.name} / ${b.player.name}`);
    let threw='';
    try {await execute('mc_launch',{player:'ProbeThree'},{...c,maxPlayers:2});}catch(x) {threw=x.message;}
    check('the client limit is enforced',/2 test clients are already running .*limit is 2/.test(threw),threw);

    await cmd('gamemode survival @a');
    await cmd('clear @a');
    await cmd('fill -3 -60 -3 3 -56 5 air');
    await cmd(`tp ${NAME} 0.5 -60 0.5 0 0`);
    await cmd(`tp ${B} 0.5 -60 2.5 180 0`);
    await sleep(800);
    await t('mc_look',{yaw:0,pitch:15});
    await t('mc_look',{player:B,yaw:180,pitch:15});
    await sleep(300);
    const seen=await st(undefined,{include:['tablist','entities']});
    check('the default player has the second in its tab list and in sight',seen.tabList.players.some(p=>p.name===B)&&seen.entities.some(e=>e.entity==='minecraft:player'&&e.name===B)&&seen.target.type.toLowerCase()==='entity'&&seen.target.name===B,JSON.stringify({tab:seen.tabList.players.map(p=>p.name),target:seen.target}));
    const since=(await st(B)).latestEvent;
    await t('mc_chat',{message:'hello from the default player'});
    const heard=await t('mc_wait',{player:B,event:{types:['chat'],contains:'hello from the default player',since},timeoutMs:4000});
    check('a chat message from one player reaches the other',heard.event.text.includes(NAME),heard.event.text);
    const m=mark();
    await t('mc_interact',{action:'attack'});
    await sleep(600);
    const e=events(m);
    check('one player hits the other (PvP)',e.some(l=>l.startsWith(`EntityDamageByEntity ${NAME}->${B} damage=1.0 cancelled=false`)),e.join(' | '));

    await cmd(`item replace entity ${B} weapon.mainhand with emerald 3`);
    await sleep(400);
    const r=await t('mc_run_scenario',{name:'two-player-handoff',player:B,steps:[
      {tool:'mc_interact',args:{action:'drop'}},
      {tool:'mc_wait',args:{path:'player.mainHand.count',equals:2,timeoutMs:3000}},
      {tool:'mc_input',args:{keys:['forward'],durationMs:600},player:NAME},
      {tool:'mc_wait',args:{path:'inputRemainingMs',equals:0,timeoutMs:3000},player:NAME},
      {assert:{path:'player.z',min:1},player:NAME},
      {tool:'mc_server_command',args:{command:'list'}},
      {assert:{path:'player.name',equals:B}}
    ]});
    check('one scenario drives both players and asserts on each',r.passed===true,r.error??'');
    check('the report records who acted in each step',r.steps[0].player===B&&r.steps[2].player===NAME&&r.steps[5].player===undefined,JSON.stringify(r.steps.map(s=>s.player??'-')));
    await cmd('kill @e[type=item]');

    await t('mc_input',{keys:['sneak'],durationMs:8000});
    await t('mc_input',{player:B,keys:['sneak'],durationMs:8000});
    await sleep(300);
    const holding=[(await st()).inputRemainingMs,(await st(B)).inputRemainingMs];
    const s=await t('mc_stop');
    await sleep(200);
    const left=[(await st()).inputRemainingMs,(await st(B)).inputRemainingMs];
    check('mc_stop without player releases every client',holding.every(v=>v>0)&&left.every(v=>v===0)&&s.stopped.length===2,JSON.stringify({holding,left,stopped:s.stopped}));
    const shot=await content('mc_screenshot',{player:B,width:1280,height:720});
    const meta=JSON.parse(shot.content[0].text);
    check("the second player's screenshot comes back as an image from its own directory",shot.content.some(b=>b.type==='image')&&meta.path.includes(path.join('players',B)),meta.path);
    console.log(`      second player view: ${meta.path}`);
  });

  await attempt('shutdown all', async()=>{
    const r=await t('mc_shutdown',{all:true});
    for(let i=0;i<30;i++) {if((await t('mc_players')).players.every(p=>!p.running))break;await sleep(1000);}
    const list=(await t('mc_players')).players;
    check('mc_shutdown all closes both clients',r.shutdown.length===2&&list.every(p=>!p.running),JSON.stringify(list.map(p=>[p.player,p.running])));
    let threw='';
    try {await st(B,{strict:true});}catch(x) {threw=x.message;}
    check('a stopped player reports a connection error, not stale state',/fetch failed|ECONNREFUSED/.test(threw),threw);
  });
}

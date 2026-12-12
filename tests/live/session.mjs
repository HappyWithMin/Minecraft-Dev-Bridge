// Dialogs, reconnecting, regressions of the older tools, and isolation from the real desktop.
import fs from 'node:fs';
import { t, sleep, cmd, mark, events, status, check, attempt, arena, clientLog, NAME } from './harness.mjs';

export default async function session() {
  await attempt('dialog', async()=>{
    await arena();
    await cmd(`dialog show ${NAME} {type:"minecraft:notice",title:"Probe Dialog",body:{type:"minecraft:plain_message",contents:"dialog body text"},inputs:[{type:"minecraft:text",key:"name",label:"Your name"},{type:"minecraft:boolean",key:"agree",label:"Agree"}],action:{label:"Send it",action:{type:"minecraft:dynamic/custom",id:"probe:submit"}}}`);
    await t('mc_wait',{path:'screen',contains:'dialog',timeoutMs:3000});
    let s=await status();
    const box=s.widgets.find(w=>w.type==='EditBox');
    const agree=s.widgets.find(w=>w.text==='Agree'&&w.type==='Checkbox');
    check('nested dialog controls are listed with coordinates',!!box&&box.index===null&&typeof box.x==='number'&&!!agree,JSON.stringify(s.widgets.map(w=>[w.index,w.type,w.text])));
    await t('mc_mouse',{action:'click',x:box.x+box.width/2,y:box.y+box.height/2});
    const typed=await t('mc_type',{text:'Probe Name',replace:true});
    check('typing into the dialog text field',typed.value==='Probe Name',JSON.stringify(typed));
    await t('mc_mouse',{action:'click',x:agree.x+agree.width/2,y:agree.y+agree.height/2});
    s=await status();
    const send=s.widgets.find(w=>w.text==='Send it');
    const m=mark();
    await t('mc_mouse',{action:'click',x:send.x+send.width/2,y:send.y+send.height/2});
    await sleep(500);
    const e=events(m);
    check('the dialog submit reaches the server with the typed input',e.some(l=>l.startsWith('PlayerCustomClick probe:submit')&&l.includes('Probe Name')&&l.includes('agree:1b')),e.join(' | '));
  });

  await attempt('connection', async()=>{
    await arena();
    let m=mark();
    let r=await t('mc_connection',{action:'disconnect'});
    await sleep(800);
    let e=events(m);
    let s=await status();
    check('disconnect leaves like the pause-menu button',r.wasConnected===true&&s.connected===false&&/JoinMultiplayerScreen/.test(s.screen??'')&&e.some(l=>l.startsWith('PlayerQuit DISCONNECTED')),s.screen+' '+e.join(' | '));
    m=mark();
    r=await t('mc_connection',{action:'connect'});
    await t('mc_wait',{path:'connected',equals:true,timeoutMs:20000});
    await sleep(500);
    e=events(m);
    check('connect rejoins without restarting the client',r.connecting===true&&e.some(l=>l.startsWith('PlayerJoin')),e.join(' | '));
    await t('mc_wait',{path:'screen',equals:null,timeoutMs:10000});
    await cmd(`kick ${NAME} probe kick reason`);
    await t('mc_wait',{path:'screen',contains:'DisconnectedScreen',timeoutMs:5000});
    s=await status();
    check('the kick reason is readable from the disconnect screen',s.widgets.some(x=>x.text.includes('probe kick reason')),JSON.stringify(s.widgets.map(x=>x.text)));
    let threw='';
    try {await t('mc_interact',{action:'drop'});}catch(x) {threw=x.message;}
    check('world actions fail cleanly while disconnected',/not in a world/.test(threw),threw);
    await t('mc_connection',{action:'connect'});
    await t('mc_wait',{path:'connected',equals:true,timeoutMs:20000});
    await t('mc_wait',{path:'screen',equals:null,timeoutMs:10000});
    s=await status();
    check('reconnecting after a kick works',s.connected===true&&s.hidden===true&&s.focused===false,JSON.stringify({c:s.connected,h:s.hidden,f:s.focused}));
    try {await t('mc_connection',{action:'connect'});threw='';}catch(x) {threw=x.message;}
    check('connect while connected is refused',/Already connected/.test(threw),threw);
  });

  await attempt('movement, holds, view, capture', async()=>{
    await arena();
    const s0=await status();
    await t('mc_input',{keys:['forward','sprint','jump'],durationMs:1000});
    await sleep(1400);
    let s=await status();
    check('forward + sprint + jump moves south and releases',s.player.z-s0.player.z>4&&s.inputRemainingMs===0&&s.player.sprinting===false,`dz=${(s.player.z-s0.player.z).toFixed(2)}`);
    await arena();
    await t('mc_input',{keys:['sneak'],durationMs:5000});
    await sleep(300);
    const sneaking=(await status()).player.sneaking;
    await t('mc_stop');
    await sleep(200);
    s=await status();
    check('mc_stop releases a held input at once',sneaking===true&&s.player.sneaking===false&&s.inputRemainingMs===0);
    await cmd('item replace entity @p hotbar.0 with bow');
    await cmd('item replace entity @p hotbar.1 with arrow 5');
    await sleep(300);
    await t('mc_input',{keys:['use'],durationMs:1200});
    await sleep(600);
    const drawing=(await status()).player.usingItem;
    await sleep(1100);
    s=await status();
    const arrows=s.slots.filter(x=>x.item==='minecraft:arrow').reduce((n,x)=>n+x.count,0);
    check('holding use draws the bow and releasing shoots',drawing===true&&s.player.usingItem===false&&arrows===4,`drawing=${drawing} arrows=${arrows}`);
    await cmd('kill @e[type=arrow]');
    await arena();
    await t('mc_turn',{yaw:90,pitch:-20,durationMs:600});
    await t('mc_wait',{path:'turnRemainingMs',equals:0,timeoutMs:3000});
    s=await status();
    check('a smooth turn ends on the requested angles',Math.abs(s.player.yaw-90)<0.01&&Math.abs(s.player.pitch+20)<0.01,`${s.player.yaw} ${s.player.pitch}`);
    await t('mc_camera',{mode:'THIRD_PERSON_BACK'});
    check('the camera switches',(await status()).player.camera==='THIRD_PERSON_BACK');
    await t('mc_camera',{mode:'FIRST_PERSON'});
    const before=(await status()).render;
    const shot=await t('mc_screenshot',{});
    const png=fs.readFileSync(shot.path);
    check('the default screenshot is a 1920x1080 PNG and rendering is restored',png.readUInt32BE(16)===1920&&png.readUInt32BE(20)===1080&&shot.restored===true,JSON.stringify({w:shot.width,h:shot.height,restored:shot.restored}));
    const cap=await t('mc_capture_start',{width:1280,height:720,fps:10,durationMs:800});
    await t('mc_input',{keys:['forward'],durationMs:500});
    let st;const until=Date.now()+10000;
    do {await sleep(150);st=await t('mc_capture_status',{id:cap.id});}while(!st.terminal&&Date.now()<until);
    check('a capture completes while inputs run',st.state==='completed'&&st.savedFrames>=6,`${st.state} ${st.savedFrames}`);
    await sleep(300);
    s=await status();
    check('render size and fps limit are restored',JSON.stringify(s.render)===JSON.stringify(before)&&s.hidden===true&&s.focused===false&&s.mouseGrabbed===false,JSON.stringify(s.render));
    console.log(`      screenshot: ${shot.path}`);
  });

  await attempt('scenario cleanup', async()=>{
    await arena();
    const failed=await t('mc_run_scenario',{name:'failure-releases-everything',steps:[{tool:'mc_input',args:{keys:['sneak','attack'],durationMs:8000}},{tool:'mc_key',args:{key:'key.playerlist',holdMs:4000}},{waitMs:300},{assert:{path:'hidden',equals:false}}]});
    await sleep(200);
    const s=await status();
    check('a failed scenario releases inputs and held keys',failed.passed===false&&/Assertion failed/.test(failed.error)&&s.inputRemainingMs===0&&s.keysRemainingMs===0&&s.player.sneaking===false,failed.error+' keys='+s.keysRemainingMs);
  });

  await attempt('isolation from the desktop', async()=>{
    await arena();
    await t('mc_key',{key:'key.chat'});
    await sleep(200);
    // Nothing was copied inside this client yet, so a paste must produce nothing whatever the real clipboard holds.
    await t('mc_key',{key:'v',modifiers:['ctrl']});
    let r=await t('mc_type',{text:''});
    check('paste does not read the real clipboard',r.value==='',`pasted length ${r.value?.length}`);
    await t('mc_type',{text:'copy me'});
    await t('mc_key',{key:'a',modifiers:['ctrl']});
    await t('mc_key',{key:'c',modifiers:['ctrl']});
    await t('mc_type',{text:'',replace:true});
    await t('mc_key',{key:'v',modifiers:['ctrl']});
    r=await t('mc_type',{text:''});
    check('copy and paste work inside the client',r.value==='copy me',JSON.stringify(r.value));
    await t('mc_type',{text:'',replace:true});
    await t('mc_interact',{action:'close_screen'});
    const clickText=async text=>{
      const s=await status();
      const w=s.widgets.find(x=>x.text.includes(text)&&x.active);
      if(!w)throw Error(`no active widget "${text}" on ${s.screen}: ${JSON.stringify(s.widgets.map(x=>x.text))}`);
      await t('mc_mouse',{action:'click',x:w.x+w.width/2,y:w.y+w.height/2});
      await sleep(250);
    };
    await t('mc_key',{key:'escape'});
    await t('mc_wait',{path:'screen',contains:'PauseScreen',timeoutMs:3000});
    await clickText('选项');
    await clickText('资源包');
    await clickText('打开包文件夹');
    await sleep(300);
    check('opening the pack folder is blocked and logged',/\[Minecraft Dev Bridge\] blocked opening .*resourcepacks/.test(fs.readFileSync(clientLog(),'utf8')));
    await t('mc_key',{key:'escape'});
    await sleep(300);
    await t('mc_wait',{path:'loading',equals:false,timeoutMs:20000});
    await clickText('视频设置');
    let s=await status();
    const full=s.widgets.find(x=>x.text.startsWith('全屏'));
    if(!full)throw Error('fullscreen control not found: '+JSON.stringify(s.widgets.map(x=>x.text)));
    await t('mc_mouse',{action:'click',x:full.x+full.width/2,y:full.y+full.height/2});
    await sleep(600);
    s=await status();
    check('a fullscreen request leaves the window hidden',s.hidden===true&&s.focused===false&&s.render.width===960,JSON.stringify({hidden:s.hidden,focused:s.focused,render:s.render}));
    for(let i=0;i<5&&(await status()).screen;i++) {await t('mc_key',{key:'escape'});await sleep(300);}
    check('Esc walks back out of the menus',(await status()).screen===null);
  });
}

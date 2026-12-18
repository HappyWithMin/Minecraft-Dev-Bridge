// Settings, readback, waits, completions, text entry, mouse, menu buttons and keys.
import { t, sleep, cmd, mark, events, status, check, attempt, arena, NAME } from './harness.mjs';

export default async function screens() {
  await attempt('options', async()=>{
    await arena();
    const before=await t('mc_options');
    let m=mark();
    let r=await t('mc_options',{set:{viewDistance:4,mainHand:'LEFT',skinParts:{hat:false},particles:'MINIMAL',chatColors:false}});
    await sleep(600);
    let e=events(m);
    check('the server sees changed client options',e.some(l=>l.startsWith('ClientOptions')&&l.includes('view=4')&&l.includes('hand=LEFT')&&l.includes('colors=false')&&l.includes('particles=MINIMAL')),e.join(' | '));
    check('mc_options reports what changed',JSON.stringify([...r.changed].sort())===JSON.stringify(['chatColors','mainHand','particles','skinParts','viewDistance'])&&r.options.skinParts.hat===false,JSON.stringify(r.changed));
    let threw='';
    try {await t('mc_options',{set:{viewDistance:999}});}catch(x) {threw=x.message;}
    check('an out-of-range value is refused, not silently defaulted',/out of range/.test(threw),threw);
    try {await t('mc_options',{set:{fullscreen:true}});threw='';}catch(x) {threw=x.message;}
    check('a non-whitelisted option is refused',/Unknown option/.test(threw),threw.slice(0,60));
    try {await t('mc_options',{set:{guiScale:3}});threw='';}catch(x) {threw=x.message;}
    check('a GUI scale the window cannot show is refused instead of clamped',/not available right now/.test(threw),threw);
    r=await t('mc_options',{set:{guiScale:1,hideGui:true,fov:90}});
    const s=await status();
    check('guiScale / hideGui / fov apply at once',r.options.guiScale===1&&r.options.fov===90&&s.hud.hidden===true,JSON.stringify({scale:r.options.guiScale,hidden:s.hud.hidden}));
    m=mark();
    r=await t('mc_options',{set:{language:'en_us'}});
    check('a language change schedules a resource reload',r.resourceReload===true&&r.options.language==='en_us');
    await sleep(300);
    await t('mc_wait',{path:'loading',equals:false,timeoutMs:20000});
    await sleep(500);
    e=events(m);
    check('the server sees the new locale',e.some(l=>l.includes('locale=en_us')),e.join(' | '));
    m=mark();
    r=await t('mc_options',{reset:true});
    await sleep(300);
    await t('mc_wait',{path:'loading',equals:false,timeoutMs:20000});
    await sleep(500);
    e=events(m);
    check('reset restores the defaults',JSON.stringify(r.options)===JSON.stringify(before.options),JSON.stringify(r.options));
    check('the server sees the restored options',e.some(l=>l.includes('locale=zh_cn')&&l.includes('view=6')&&l.includes('hand=RIGHT')),e.join(' | '));
  });

  await attempt('events and hud readback', async()=>{
    await arena();
    const start=(await status()).latestEvent;
    await cmd(`title ${NAME} times 5 200 5`);
    await cmd(`title ${NAME} subtitle {"text":"probe subtitle"}`);
    await cmd(`title ${NAME} title {"text":"Probe Title"}`);
    await cmd(`title ${NAME} actionbar {"text":"probe actionbar"}`);
    await cmd(`tellraw ${NAME} ["plain ",{"text":"[accept]","click_event":{"action":"run_command","command":"/probetab clicked"},"hover_event":{"action":"show_text","value":"hover hint"}}]`);
    await cmd('bossbar add probe:bar "Probe Boss"');
    await cmd(`bossbar set probe:bar players ${NAME}`);
    await cmd('bossbar set probe:bar max 10');
    await cmd('bossbar set probe:bar value 4');
    await cmd('scoreboard objectives add probe dummy "Probe Board"');
    await cmd('scoreboard objectives setdisplay sidebar probe');
    await cmd('scoreboard players set alpha probe 7');
    await cmd('scoreboard players set beta probe 3');
    await cmd(`effect give ${NAME} speed 60 1 true`);
    await sleep(600);
    const ev=await t('mc_events',{since:start});
    const by=k=>ev.events.filter(x=>x.type===k).map(x=>x.text);
    check('title, subtitle and action bar arrive as events',by('title').includes('Probe Title')&&by('subtitle').includes('probe subtitle')&&by('actionbar').includes('probe actionbar'),JSON.stringify(ev.events.map(x=>x.type+':'+x.text)).slice(0,300));
    const msg=ev.events.find(x=>x.type==='system'&&x.text==='plain [accept]');
    check('tellraw arrives with its click action and hover text',!!msg&&msg.clicks?.[0]?.action==='run_command'&&msg.clicks[0].value==='/probetab clicked'&&msg.clicks[0].hover==='hover hint',JSON.stringify(msg));
    const s=await t('mc_status',{include:['scoreboard','tablist','entities']});
    check('status.hud shows the current title, subtitle, action bar and boss bar',s.hud.title==='Probe Title'&&s.hud.subtitle==='probe subtitle'&&s.hud.actionBar==='probe actionbar'&&s.hud.bossBars[0]?.name==='Probe Boss'&&Math.abs(s.hud.bossBars[0].progress-0.4)<0.01,JSON.stringify(s.hud));
    check('scoreboard sidebar lines in display order',s.scoreboard.sidebar?.title==='Probe Board'&&JSON.stringify(s.scoreboard.sidebar.lines.map(l=>[l.name,l.score]))==='[["alpha",7],["beta",3]]',JSON.stringify(s.scoreboard));
    check('the tab list has the test player',s.tabList.players.some(p=>p.name===NAME),JSON.stringify(s.tabList));
    check('player state carries effects, game mode, food, dimension',s.player.effects.some(x=>x.effect==='minecraft:speed'&&x.amplifier===1)&&s.player.gameMode==='survival'&&s.player.food===20&&s.player.dimension==='minecraft:overworld',JSON.stringify(s.player).slice(0,300));
    if(msg) {
      const m=mark();
      const c=await t('mc_chat_click',{seq:msg.seq,index:0});
      await sleep(400);
      const e=events(m);
      check('mc_chat_click runs the command as the player',c.performed===true&&e.includes('Command /probetab clicked'),JSON.stringify(c)+' '+e.join(' | '));
      await t('mc_interact',{action:'force_close_screen'});
    }
    await cmd('setblock 0 -59 2 gold_block');
    await cmd('summon pig 2.5 -60 3.5 {NoAI:1b,CustomName:"Probe Pig"}');
    await sleep(500);
    const s2=await t('mc_status',{include:['entities']});
    check('target reports the block under the crosshair',s2.target.type.toLowerCase()==='block'&&s2.target.block==='minecraft:gold_block'&&s2.target.z===2&&s2.target.face.toLowerCase()==='north',JSON.stringify(s2.target));
    check('entities lists the nearby pig with its custom name',s2.entities.some(x=>x.entity==='minecraft:pig'&&x.customName==='Probe Pig'),JSON.stringify(s2.entities).slice(0,200));
    for(const c of ['kill @e[type=pig]','bossbar remove probe:bar','scoreboard objectives remove probe','effect clear @a',`title ${NAME} clear`])await cmd(c);
  });

  await attempt('wait', async()=>{
    await arena();
    setTimeout(()=>cmd(`title ${NAME} actionbar {"text":"late signal"}`),700);
    const w=await t('mc_wait',{event:{types:['actionbar'],contains:'late signal'},timeoutMs:4000});
    check('mc_wait returns when the event arrives',w.event.text==='late signal'&&w.waitedMs>=500&&w.waitedMs<2500,JSON.stringify(w));
    setTimeout(()=>t('mc_interact',{action:'inventory'}),600);
    const w2=await t('mc_wait',{path:'screen',matches:'InventoryScreen$',timeoutMs:4000});
    check('mc_wait returns when a status condition holds',w2.passed&&w2.waitedMs>=400&&w2.waitedMs<2500,JSON.stringify(w2));
    await t('mc_interact',{action:'close_screen'});
    let threw='';const t0=Date.now();
    try {await t('mc_wait',{path:'screen',contains:'Nope',timeoutMs:600});}catch(x) {threw=x.message;}
    check('mc_wait fails with the last value after the timeout',/not met within 600 ms; last:/.test(threw)&&Date.now()-t0<1500,threw);
    const sc=await t('mc_run_scenario',{name:'wait-in-scenario',steps:[{tool:'mc_interact',args:{action:'inventory'}},{tool:'mc_wait',args:{path:'screen',contains:'InventoryScreen',timeoutMs:3000}},{assert:{path:'screen',matches:'Inventory'}},{tool:'mc_interact',args:{action:'close_screen'}},{tool:'mc_wait',args:{path:'screen',equals:null,timeoutMs:3000}}]});
    check('a scenario with wait steps and a matches assertion passes',sc.passed===true,sc.error??'');
  });

  await attempt('tab completion', async()=>{
    await arena();
    const r=await t('mc_tab_complete',{text:'/probetab '});
    check('plugin completions come back',JSON.stringify(r.suggestions.map(x=>x.text))==='["alpha","beta","gamma"]'&&r.suggestions[0].applied==='/probetab alpha',JSON.stringify(r));
    const v=await t('mc_tab_complete',{text:'/gamem'});
    check('vanilla command names complete locally',v.suggestions.some(x=>x.text==='gamemode'),JSON.stringify(v.suggestions.map(x=>x.text)));
  });

  await attempt('typing: chat box, anvil, sign, book', async()=>{
    await arena();
    await t('mc_key',{key:'key.chat'});
    await sleep(200);
    let s=await status();
    check('key.chat opens the chat screen',/ChatScreen$/.test(s.screen??''),s.screen);
    let m=mark();
    let r=await t('mc_type',{text:'typed in the chat box 你好\n'});
    await sleep(400);
    let e=events(m);
    check('typing then Enter sends the chat message and closes the box',e.includes('AsyncChat typed in the chat box 你好')&&r.screen===null,JSON.stringify(r)+' '+e.join(' | '));

    await cmd('setblock 0 -60 2 anvil');
    await cmd('item replace entity @p hotbar.0 with diamond_sword');
    await cmd(`xp set ${NAME} 30 levels`);
    await t('mc_look',{yaw:0,pitch:35});
    await sleep(400);
    await t('mc_interact',{action:'use'});
    await t('mc_wait',{path:'screen',contains:'AnvilScreen',timeoutMs:3000});
    s=await status();
    const sword=s.slots.find(x=>x.item==='minecraft:diamond_sword');
    await t('mc_click_slot',{containerId:s.containerId,slot:sword.slot,button:0,mode:'QUICK_MOVE'});
    await sleep(300);
    m=mark();
    r=await t('mc_type',{text:'Probe Blade',replace:true});
    await sleep(400);
    e=events(m);
    s=await status();
    const box=s.widgets.find(w=>w.type==='EditBox');
    check('anvil rename text reaches the server',e.includes('PrepareAnvil rename=Probe Blade')&&r.value==='Probe Blade'&&box?.value==='Probe Blade',JSON.stringify(r)+' '+e.slice(-2).join(' | '));
    await t('mc_click_slot',{containerId:s.containerId,slot:2,button:0,mode:'QUICK_MOVE'});
    await sleep(300);
    s=await status();
    check('the renamed item can be taken',s.slots.some(x=>x.name==='Probe Blade'),JSON.stringify(s.slots.filter(x=>x.item!=='minecraft:air')));
    await t('mc_interact',{action:'close_screen'});

    await cmd('setblock 0 -60 2 air');
    await cmd('item replace entity @p hotbar.0 with oak_sign');
    await t('mc_look',{yaw:0,pitch:60});
    await sleep(400);
    await t('mc_interact',{action:'use'});
    await t('mc_wait',{path:'screen',contains:'SignEditScreen',timeoutMs:3000});
    await t('mc_type',{text:'hello\nsecond line'});
    m=mark();
    await t('mc_interact',{action:'close_screen'});
    await sleep(400);
    e=events(m);
    check('sign text typed over two lines',e.includes('SignChange lines=hello|second line||'),e.join(' | '));

    await cmd('item replace entity @p hotbar.0 with writable_book');
    await t('mc_look',{yaw:0,pitch:0});
    await sleep(300);
    await t('mc_interact',{action:'use'});
    await t('mc_wait',{path:'screen',contains:'BookEditScreen',timeoutMs:3000});
    await t('mc_type',{text:'first page text'});
    s=await status();
    const signButton=s.widgets.find(w=>w.text==='署名');
    if(!signButton)throw Error('book sign button not found: '+JSON.stringify(s.widgets.map(w=>w.text)));
    await t('mc_ui_click',{screen:s.screen,index:signButton.index});
    await sleep(200);
    await t('mc_type',{text:'Probe Book'});
    s=await status();
    const finalize=s.widgets.find(w=>/署名并关闭/.test(w.text));
    if(!finalize)throw Error('sign-and-close button not found: '+JSON.stringify(s.widgets.map(w=>w.text)));
    m=mark();
    await t('mc_ui_click',{screen:s.screen,index:finalize.index});
    await sleep(500);
    e=events(m);
    check('the book is signed with the typed page and title',e.some(l=>l.startsWith('PlayerEditBook signing=true title=Probe Book')&&l.includes('first page text')),e.join(' | '));
  });

  await attempt('mouse in screens', async()=>{
    await arena();
    await t('mc_client_command',{command:'probegui'});
    await t('mc_wait',{path:'screenTitle',equals:'Probe GUI',timeoutMs:3000});
    let s=await t('mc_status',{include:['tooltips']});
    const gem=s.slots[0];
    check('status gives slot coordinates and full tooltips (lore)',typeof gem.x==='number'&&gem.tooltip.includes('lore line one')&&gem.tooltip.includes('lore line two')&&gem.tooltip[0]==='Probe Gem',JSON.stringify(gem));
    let m=mark();
    await t('mc_mouse',{action:'click',x:gem.x,y:gem.y,button:'right'});
    await sleep(350);
    let e=events(m);
    check('right click at the slot coordinates -> RIGHT (half stack)',e.some(l=>l.includes('click=RIGHT')&&l.includes('rawSlot=0')),e.join(' | '));
    m=mark();
    await t('mc_mouse',{action:'click',x:gem.x,y:gem.y});
    await sleep(350);
    await t('mc_mouse',{action:'click',x:s.slots[1].x,y:s.slots[1].y,modifiers:['shift']});
    await sleep(350);
    e=events(m);
    check('shift + left click through the mouse -> SHIFT_LEFT',e.some(l=>l.includes('click=SHIFT_LEFT')&&l.includes('rawSlot=1')),e.join(' | '));
    await t('mc_mouse',{action:'move',x:gem.x,y:gem.y});
    s=await status();
    check('move updates the reported mouse position',Math.abs(s.gui.mouseX-gem.x)<1&&Math.abs(s.gui.mouseY-gem.y)<1,JSON.stringify(s.gui));
    await t('mc_key',{key:'escape'});
    await sleep(250);
    s=await status();
    check('the Esc key closes the plugin GUI',s.screen===null,s.screen);
    let threw='';
    try {await t('mc_mouse',{action:'click',x:10,y:10});}catch(x) {threw=x.message;}
    check('the mouse is refused without a screen',/No screen is open/.test(threw),threw.slice(0,50));
    await cmd('kill @e[type=item]');
  });

  await attempt('menu buttons and keys', async()=>{
    await arena();
    await cmd('setblock 0 -60 2 enchanting_table');
    await cmd('item replace entity @p hotbar.0 with diamond_sword');
    await cmd('item replace entity @p hotbar.1 with lapis_lazuli 16');
    await cmd(`xp set ${NAME} 30 levels`);
    await t('mc_look',{yaw:0,pitch:35});
    await sleep(400);
    await t('mc_interact',{action:'use'});
    await t('mc_wait',{path:'screen',contains:'EnchantmentScreen',timeoutMs:3000});
    let s=await status();
    for(const item of ['minecraft:diamond_sword','minecraft:lapis_lazuli']) {
      await t('mc_click_slot',{containerId:s.containerId,slot:s.slots.find(x=>x.item===item).slot,button:0,mode:'QUICK_MOVE'});
      await sleep(250);
    }
    let m=mark();
    await t('mc_container_button',{containerId:s.containerId,button:0});
    await sleep(500);
    let e=events(m);
    check('enchanting option 0 -> EnchantItemEvent',e.some(l=>l.startsWith('EnchantItem button=0')),e.join(' | '));
    await t('mc_interact',{action:'close_screen'});
    await cmd('setblock 0 -60 2 air');

    await t('mc_key',{key:'key.playerlist',holdMs:1500});
    await sleep(300);
    s=await status();
    check('a held key reports its remaining time',s.keysRemainingMs>500&&s.keysRemainingMs<=1500,String(s.keysRemainingMs));
    await sleep(1600);
    s=await status();
    check('a held key releases by itself',s.keysRemainingMs===0,String(s.keysRemainingMs));
    await t('mc_key',{key:'f1'});
    await sleep(150);
    s=await status();
    check('F1 toggles the HUD through vanilla key handling',s.hud.hidden===true,JSON.stringify(s.hud.hidden));
    await t('mc_key',{key:'f1'});
    await t('mc_key',{key:'f3'});
    await sleep(150);
    s=await status();
    check('F3 toggles the debug overlay',s.hud.debug===true,JSON.stringify(s.hud.debug));
    await t('mc_key',{key:'f3'});
    await cmd('item replace entity @p hotbar.2 with stone 5');
    await t('mc_key',{key:'key.hotbar.3'});
    await sleep(200);
    m=mark();
    await t('mc_key',{key:'key.drop',modifiers:['ctrl']});
    await sleep(400);
    e=events(m);
    s=await status();
    check('a hotbar key then Ctrl+drop through raw keys',s.player.hotbar===2&&e.includes('PlayerDropItem STONE x5'),s.player.hotbar+' '+e.join(' | '));
    for(const [args,pattern] of [[{key:'f11'},/fullscreen key is blocked/],[{key:'b',modifiers:['ctrl']},/narrator/],[{key:'key.forward'},/mc_input/],[{key:'nonsense'},/Unknown key/]]) {
      let threw='';
      try {await t('mc_key',args);}catch(x) {threw=x.message;}
      check(`mc_key refuses ${JSON.stringify(args)}`,pattern.test(threw),threw.slice(0,70));
    }
    await cmd('kill @e[type=item]');
  });
}

// World actions and container clicks, checked against the events the server fires.
import { t, sleep, cmd, mark, events, status, check, attempt, arena } from './harness.mjs';

export default async function actions() {
  await attempt('mining lifecycle', async()=>{
    await arena();
    await cmd('setblock 0 -59 2 dirt');
    await sleep(300);
    let m=mark();
    await t('mc_input',{keys:['attack'],durationMs:2500});
    await sleep(3000);
    let e=events(m);
    check('hold attack breaks dirt without a spurious abort',e.includes('BlockDamage DIRT instaBreak=false')&&e.includes('BlockBreak DIRT')&&!e.some(l=>l.startsWith('BlockDamageAbort')),e.join(' | '));
    await cmd('setblock 0 -59 2 obsidian');
    await sleep(300);
    m=mark();
    await t('mc_input',{keys:['attack'],durationMs:600});
    await sleep(1200);
    e=events(m);
    const d=e.findIndex(l=>l.startsWith('BlockDamage OBSIDIAN')), a=e.findIndex(l=>l.startsWith('BlockDamageAbort OBSIDIAN'));
    check('releasing mid-mining sends exactly one abort after the start',d>=0&&a>d&&e.filter(l=>l.startsWith('BlockDamageAbort')).length===1&&!e.some(l=>l.startsWith('BlockBreak')),e.join(' | '));
    m=mark();
    await t('mc_interact',{action:'attack'});
    await sleep(500);
    e=events(m);
    check('a single attack click on a block starts mining once',e.filter(l=>l.startsWith('BlockDamage OBSIDIAN')).length===1,e.join(' | '));
    await cmd('setblock 0 -59 2 air');
  });

  await attempt('sneak + use', async()=>{
    await arena();
    await cmd('setblock 0 -59 2 chest');
    await cmd('item replace entity @p weapon.mainhand with stone 8');
    await sleep(400);
    let m=mark();
    await t('mc_input',{keys:['sneak','use'],durationMs:300});
    await sleep(700);
    let e=events(m);
    const s=await status();
    check('sneak+use in one call places against the chest instead of opening it',e.some(l=>l.startsWith('BlockPlace STONE sneaking=true'))&&!e.some(l=>l.startsWith('InventoryOpen'))&&s.screen===null,e.join(' | ')+' screen='+s.screen);
    await cmd('fill 0 -60 1 0 -58 1 air');
    await sleep(300);
    m=mark();
    await t('mc_interact',{action:'use'});
    await sleep(500);
    e=events(m);
    const s2=await status();
    check('plain use opens the chest',e.some(l=>l.startsWith('InventoryOpen CHEST'))&&/ContainerScreen/.test(s2.screen??''),e.join(' | ')+' screen='+s2.screen);
    m=mark();
    const c=await t('mc_interact',{action:'close_screen'});
    await sleep(300);
    e=events(m);
    check('close_screen (Esc) closes the chest and the server sees the close',c.closed===true&&c.screen===null&&e.some(l=>l.startsWith('InventoryClose CHEST')),JSON.stringify(c)+' '+e.join(' | '));
  });

  await attempt('drop / swap / inventory', async()=>{
    await arena();
    await cmd('item replace entity @p weapon.mainhand with stone 8');
    await sleep(300);
    let m=mark();
    await t('mc_interact',{action:'drop'});
    await sleep(400);
    let e=events(m);
    check('drop throws one item',e.includes('PlayerDropItem STONE x1'),e.join(' | '));
    m=mark();
    await t('mc_interact',{action:'drop_stack'});
    await sleep(400);
    e=events(m);
    check('drop_stack throws the rest of the stack',e.includes('PlayerDropItem STONE x7'),e.join(' | '));
    await cmd('kill @e[type=item]');
    await cmd('item replace entity @p weapon.mainhand with gold_ingot 3');
    await sleep(300);
    m=mark();
    await t('mc_interact',{action:'swap_hands'});
    await sleep(400);
    e=events(m);
    check('swap_hands fires the swap event',e.some(l=>l.startsWith('PlayerSwapHandItems main=AIR off=GOLD_INGOT')),e.join(' | '));
    const inv=await t('mc_interact',{action:'inventory'});
    check('inventory opens through the vanilla key path',/InventoryScreen$/.test(inv.screen??''),JSON.stringify(inv));
    let threw='';
    try {await t('mc_interact',{action:'drop'});}catch(x) {threw=x.message;}
    check('world actions are refused while a screen is open',/Close the current screen/.test(threw),threw);
    await t('mc_interact',{action:'close_screen'});
  });

  await attempt('entity attack and interact', async()=>{
    await arena();
    await cmd('summon pig 0.5 -60 2.5 {NoAI:1b}');
    await t('mc_look',{yaw:0,pitch:30});
    await sleep(500);
    const s=await status();
    await t('mc_interact',{action:'attack'});
    await sleep(400);
    const hit=await cmd('data get entity @e[type=pig,limit=1,sort=nearest] Health');
    check('attack hits the entity under the crosshair',s.target.type.toLowerCase()==='entity'&&s.target.entity==='minecraft:pig'&&!/10\.0f/.test(hit),s.target.type+' '+hit);
    const m=mark();
    await t('mc_input',{keys:['sneak','use'],durationMs:200});
    await sleep(500);
    const e=events(m);
    check('sneak + use on an entity is seen as sneaking',e.includes('PlayerInteractEntity PIG sneaking=true'),e.join(' | '));
    await cmd('kill @e[type=pig]');
  });

  await attempt('container click types', async()=>{
    await arena();
    await cmd('item replace entity @p hotbar.0 with stone 10');
    await t('mc_client_command',{command:'probegui'});
    await t('mc_wait',{path:'screenTitle',equals:'Probe GUI',timeoutMs:3000});
    let s=await status();
    const id=s.containerId;
    const click=async(args)=>{const m=mark();const r=await t('mc_click_slot',{containerId:id,...args});await sleep(350);return {r,e:events(m)};};
    let x=await click({slot:1,button:3,mode:'SWAP'});
    check('number key 4 over a slot -> NUMBER_KEY',x.e.some(l=>l.includes('click=NUMBER_KEY')&&l.includes('rawSlot=1')&&l.includes('hotbar=3')),x.e.join(' | '));
    x=await click({slot:0,button:40,mode:'SWAP'});
    check('off-hand key over a slot -> SWAP_OFFHAND',x.e.some(l=>l.includes('click=SWAP_OFFHAND')&&l.includes('rawSlot=0')),x.e.join(' | '));
    await click({slot:0,button:40,mode:'SWAP'});
    x=await click({slot:0,button:0,mode:'THROW'});
    check('Q over a slot -> DROP',x.e.some(l=>l.includes('click=DROP')&&l.includes('rawSlot=0')),x.e.join(' | '));
    x=await click({slot:0,button:1,mode:'THROW'});
    check('Ctrl+Q over a slot -> CONTROL_DROP',x.e.some(l=>l.includes('click=CONTROL_DROP')&&l.includes('rawSlot=0')),x.e.join(' | '));
    s=await status();
    const hot=s.slots.findIndex(v=>v.item==='minecraft:stone');
    x=await click({slot:hot,button:0,mode:'PICKUP'});
    check('left click picks the stack up and reports the carried item',x.r.carried.item==='minecraft:stone'&&x.r.carried.count===10&&x.e.some(l=>l.includes('click=LEFT')),JSON.stringify(x.r.carried));
    let m=mark();
    const d=await t('mc_drag_slots',{containerId:id,slots:[9,10,11,12],button:1});
    await sleep(400);
    let e=events(m);
    check('right drag -> InventoryDragEvent SINGLE over the four slots',e.some(l=>l.startsWith('InventoryDrag type=SINGLE slots=[9, 10, 11, 12]'))&&d.carried.count===6,e.join(' | '));
    m=mark();
    const d2=await t('mc_drag_slots',{containerId:id,slots:[18,19,20],button:0});
    await sleep(400);
    e=events(m);
    check('left drag -> InventoryDragEvent EVEN',e.some(l=>l.startsWith('InventoryDrag type=EVEN slots=[18, 19, 20]'))&&d2.carried.count===0,e.join(' | '));
    await click({slot:9,button:0,mode:'PICKUP'});
    x=await click({slot:9,button:0,mode:'PICKUP_ALL'});
    check('double click -> DOUBLE_CLICK collects matching items',x.e.some(l=>l.includes('click=DOUBLE_CLICK'))&&x.r.carried.count===10,x.e.join(' | ')+' carried='+JSON.stringify(x.r.carried));
    x=await click({slot:-999,button:1,mode:'PICKUP'});
    check('right click outside the window drops one from the cursor',x.e.some(l=>l.includes('action=DROP_ONE_CURSOR')&&l.includes('rawSlot=-999'))&&x.e.includes('PlayerDropItem STONE x1')&&x.r.carried.count===9,x.e.join(' | '));
    x=await click({slot:-999,button:0,mode:'PICKUP'});
    check('left click outside the window drops the rest',x.e.some(l=>l.includes('action=DROP_ALL_CURSOR')&&l.includes('rawSlot=-999'))&&x.e.includes('PlayerDropItem STONE x9')&&x.r.carried.count===0,x.e.join(' | '));
    let threw='';
    try {await t('mc_click_slot',{containerId:id,slot:0,button:5,mode:'PICKUP'});}catch(err) {threw=err.message;}
    check('an invalid button for the mode is refused',/Invalid button/.test(threw),threw);
    await t('mc_interact',{action:'close_screen'});
    await cmd('kill @e[type=item]');
  });

  await attempt('creative guard', async()=>{
    await arena();
    await cmd('gamemode creative @p');
    await sleep(400);
    const inv=await t('mc_interact',{action:'inventory'});
    const s=await status();
    let threw='';
    try {await t('mc_click_slot',{containerId:s.containerId,slot:0,button:0,mode:'PICKUP'});}catch(x) {threw=x.message;}
    check('slot actions are refused in the creative inventory',/CreativeModeInventoryScreen/.test(inv.screen)&&/not supported in the creative inventory/.test(threw),inv.screen+' '+threw.slice(0,60));
    await t('mc_interact',{action:'close_screen'});
    await cmd('gamemode survival @p');
  });
}

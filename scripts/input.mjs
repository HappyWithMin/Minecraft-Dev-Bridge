// SDL3 USB scancodes. Keep left/right distinct, also when a caller uses a Minecraft translation key.
const codes = new Map();
const add = (n, names) => names.split(' ').forEach((key,i)=>codes.set(key,n+i));
add(4,'abcdefghijklmnopqrstuvwxyz'.split('').join(' '));
add(30,'1 2 3 4 5 6 7 8 9 0 enter escape backspace tab space minus equal leftbracket rightbracket backslash nonushash semicolon apostrophe graveaccent comma period slash capslock');
add(58,'f1 f2 f3 f4 f5 f6 f7 f8 f9 f10 f11 f12 printscreen scrolllock pause insert home pageup delete end pagedown right left down up numlock');
add(84,'kpdivide kpmultiply kpsubtract kpadd kpenter kp1 kp2 kp3 kp4 kp5 kp6 kp7 kp8 kp9 kp0 kpdecimal nonusbackslash menu power kpequal');
add(104,'f13 f14 f15 f16 f17 f18 f19 f20 f21 f22 f23 f24');
add(224,'leftctrl leftshift leftalt leftsuper rightctrl rightshift rightalt rightsuper');
for (const [key,value] of Object.entries({
  esc:'escape',return:'enter',del:'delete',ins:'insert',pgup:'pageup',pgdn:'pagedown',grave:'graveaccent',
  equals:'equal',quote:'apostrophe',application:'menu',kpplus:'kpadd',kpminus:'kpsubtract',kpperiod:'kpdecimal',
  shift:'leftshift',ctrl:'leftctrl',alt:'leftalt',super:'leftsuper',altgr:'rightalt',
  '-':'minus','=':'equal','[':'leftbracket',']':'rightbracket','\\':'backslash',';':'semicolon',
  "'":'apostrophe',',':'comma','.':'period','/':'slash'
})) codes.set(key,codes.get(value));
const actions = new Set(['forward','back','left','right','jump','sneak','sprint','use','attack']);

export function physicalKey(key) {
  if (typeof key!=='string'||!key.trim()||key.length>160) throw Error('Expected a key name');
  const value=key.trim();
  if (/^bind:[a-zA-Z0-9_.:/-]+$/.test(value)) return value;
  const numeric=/^(?:scan(?:code)?[:._-]?|key\.keyboard\.(?=\d{2,}$))(\d+)$/i.exec(value);
  if (numeric && +numeric[1]>0 && +numeric[1]<512) return +numeric[1];
  let name=value.toLowerCase().replace(/^(key\.keyboard\.|sdl_scancode_|key_|key(?=[a-z]$)|digit(?=\d$))/,'');
  if (!codes.has(name)) name=name.replace(/[ \-_.]/g,'').replace(/^arrow/,'')
    .replace(/^(?:keypad|numpad)/,'kp').replace('control','ctrl').replace(/(?:gui|win|meta|command)$/,'super')
    .replace(/^([lr])(shift|ctrl|alt|super)$/,(_,side,mod)=>(side==='r'?'right':'left')+mod)
    .replace(/^(shift|ctrl|alt|super)(left|right)$/, '$2$1');
  if (!codes.has(name)) throw Error('Unknown key '+key+' (e.g. right_shift, F5, ArrowLeft, scan:229 or bind:key.inventory)');
  return codes.get(name);
}
export function gameKey(value) {
  return actions.has(value)?value:physicalKey(value);
}
const buttonIds = new Map([['left',1],['middle',2],['right',3],['x1',4],['x2',5],['back',4],['forward',5]]);
const unique = keys => {
  if (new Set(keys).size!==keys.length) throw Error('Duplicate key in chord');
  return keys;
};

// Called both on direct invocation and before any scenario steps are run.
export function prepareInput(tool,a) {
  if(tool==='mc_input')return {...a,keys:unique(a.keys.map(gameKey))};
  if(tool==='mc_key') {
    const {key,holdMs,modifiers=[],text=true,...rest}=a;
    if(holdMs!==undefined&&(a.action||a.durationMs!==undefined))throw Error('holdMs conflicts with action or durationMs');
    const action=a.action??(holdMs?'down':'tap'),durationMs=a.durationMs??(holdMs||undefined);
    delete rest.action;delete rest.durationMs;
    if(/^key\.(forward|back|left|right|jump|sneak|sprint|attack|use)$/i.test(key))throw Error('Use mc_input for movement bindings');
    const keys=unique([...modifiers,...key.split('+')].map(k=>physicalKey(/^key\.(?!keyboard\.)/.test(k)?'bind:'+k:k)));
    if(keys.includes(68))throw Error('The fullscreen key is blocked');
    if(keys.includes(5)&&(keys.includes(224)||keys.includes(228)))throw Error('Ctrl+B toggles the narrator and is blocked');
    if(keys.length>16)throw Error('At most 16 keys per chord');
    if (rest.autoRepeat!=null && action!=='down') throw Error('autoRepeat applies to down only');
    if (durationMs!=null && action!=='down') throw Error('durationMs applies to down only');
    return {...rest,keys,action,text,...(action==='down'?{durationMs:durationMs??10000}:{})};
  }
  if(tool==='mc_mouse') {
    if(a.count!=null&&a.action!=='click')throw Error('count requires click');
    if(a.scrollX!=null||a.scrollY!=null){
      if(a.action!=='scroll'||a.dx!=null||a.dy!=null)throw Error('Use either scrollX/Y or dx/dy for scroll');
      const {scrollX=0,scrollY=0,...rest}=a;a={...rest,dx:scrollX,dy:scrollY};
    }
    if(a.modifiers)a={...a,modifiers:a.modifiers.map(physicalKey)};
    const {action,x,y,dx,dy,button,durationMs,space}=a;
    if ((x==null)!==(y==null)) throw Error('Supply x and y together');
    const pos=x!=null, delta=dx!=null||dy!=null;
    if(space && !pos) throw Error('space requires x and y');
    if(space==='normalized' && (x>1||y>1)) throw Error('Normalized coordinates must be in [0,1]');
    if(action==='move' && pos===delta) throw Error('Move requires either x/y or dx/dy');
    if(action==='scroll' && !(dx||dy)) throw Error('Scroll requires a nonzero dx or dy');
    if(delta && !['move','scroll'].includes(action))throw Error('dx/dy apply to move or scroll');
    if(durationMs!=null && action!=='down') throw Error('durationMs applies to down only');
    if(['move','scroll'].includes(action)) {
      if(button!=null)throw Error('Unexpected button');
      return a;
    }
    const id=buttonIds.get(button??'left')??(/^[1-9]\d?$/.test(button)?Number(button):NaN);
    if(!Number.isInteger(id)||id<1||id>32)throw Error('Invalid mouse button');
    return {...a,button:id,...(action==='down'?{durationMs:durationMs??10000}:{})};
  }
  if(tool==='mc_text') {
    if(!a.text.isWellFormed()||a.text.includes('\0')||a.text.length>4096)throw Error('Invalid text or more than 4096 UTF-16 units');
    if(a.caret!=null&&(a.action!=='preedit'||a.caret>Array.from(a.text).length))throw Error('Invalid preedit caret');
    return {action:'type',...a};
  }
  return a;
}

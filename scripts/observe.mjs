import {fault} from './diagnostics.mjs';
import {setTimeout as delay} from 'node:timers/promises';

const eventTypes=['chat','system','client','title','subtitle','actionbar'];
export const eventFilter={
  since:{type:'integer',minimum:0,maximum:Number.MAX_SAFE_INTEGER},
  types:{type:'array',items:{type:'string',enum:eventTypes},uniqueItems:true,minItems:1,maxItems:6},
  contains:{type:'string',minLength:1,maxLength:200}
};
export const eventQuery={...eventFilter,limit:{type:'integer',minimum:1,maximum:200}};
export const waitEvent={type:'object',properties:{...eventFilter,matches:{type:'string',minLength:1,maxLength:160}},additionalProperties:false};

export function pattern(value){
  if(typeof value!=='string'||value.length>160||/\([^)]*[+*|][^)]*\)\s*[+*{]/.test(value))
    throw Error('Invalid or complex matches pattern');
  try{return new RegExp(value);}catch{throw Error('Invalid matches pattern');}
}

export function validateEventWait(args) {
  if(!args.event)return false;
  if(args.event.matches!==undefined)pattern(args.event.matches);
  if(Object.keys(args).some(k=>!['event','timeoutMs','project','player'].includes(k)))
    throw Error('arguments.event: cannot combine with a state condition');
  return true;
}

// Anchor the cursor before waiting. A connection change or an overwritten cursor invalidates the test.
export async function waitForEvent(read,{event,timeoutMs=5000},cancelled=()=>false) {
  const start=Date.now(),end=start+timeoutMs;
  let {since,matches,...filter}=event, session;
  const re=matches===undefined?null:pattern(matches);
  do {
    if(cancelled())throw fault('CANCELLED','Event wait cancelled');
    const anchor=since===undefined;
    const r=await read(anchor?{limit:1}:{...filter,since,limit:re?50:1},Math.max(1,end-Date.now()));
    if(cancelled())throw fault('CANCELLED','Event wait cancelled');
    if(session!==undefined&&session!==r.session)throw fault('CLIENT_CHANGED','Connection changed while waiting for an event');
    session=r.session;
    if(r.lost)throw fault('EVENT_GAP','Event cursor expired','重新读取 latestEvent 后再发起测试。');
    const found=!anchor&&r.events.find(e=>!re||re.test(e.text.slice(0,2048)));
    if(found&&Date.now()<=end)return {passed:true,event:found,next:re?found.seq:r.next,waitedMs:Date.now()-start,elapsedMs:Date.now()-start};
    since=anchor?r.latest:r.next??r.latest;
    if(!anchor&&r.truncated)continue;
    if(Date.now()<end)await delay(Math.min(80,end-Date.now()));
  }while(Date.now()<end);
  throw fault('WAIT_TIMEOUT','Timed out waiting for game event','核对事件类型、内容和游标。',{since});
}

export function checkMessage(name,args) {
  const text=name==='mc_chat'?args.message:args.text;
  if(!text.isWellFormed()||/[\p{Cc}§]/u.test(text)||!text.trim())throw Error('arguments: invalid single-line text');
  if(name==='mc_chat'&&text.trimStart().startsWith('/'))throw Error('arguments.message: use mc_client_command for a command');
  if(name==='mc_tab_complete'&&!text.startsWith('/'))throw Error('arguments.text: start command completions with /');
  return args;
}

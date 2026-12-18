import fs from 'node:fs';
import path from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {rpc} from './client.mjs';
import {diagnostic,fault} from './diagnostics.mjs';
import {launchState,checkPid,processState,windowsInventory} from './windows.mjs';

const windows=process.platform==='win32';
const codeHints={
  VK_SEMAPHORE_TIMEOUT:'Vulkan 队列等待超时。保留崩溃报告。下次可显式选 OpenGL 做对照，需 Vulkan 的场景请保持原后端。',
  GPU_DEVICE_LOST:'图形设备丢失。先检查 Windows 显卡状态和系统事件，不要循环重启。',
  OUT_OF_MEMORY:'查看内存用量和资源包大小，避免同时启动多个大型客户端。',
  MIXIN_FAILED:'检查本次游戏、Fabric 与模组版本及重复注入。',
  CLIENT_CRASH:'检查同次启动的崩溃报告。'
};
export function crashCode(text) {
  if(/timeout reached when waiting for VK semaphore/i.test(text))return 'VK_SEMAPHORE_TIMEOUT';
  if(/VK_ERROR_DEVICE_LOST|GpuDeviceLossException|DXGI_ERROR_DEVICE_(REMOVED|HUNG|RESET)/i.test(text))return 'GPU_DEVICE_LOST';
  if(/java\.lang\.OutOfMemoryError|native memory allocation .* failed/i.test(text))return 'OUT_OF_MEMORY';
  if(/MixinApplyError|InvalidInjectionException|MixinTransformerError|Mixin apply .* failed/i.test(text))return 'MIXIN_FAILED';
  if(/Reported exception thrown!|crash report has been saved|A fatal error has been detected/i.test(text))return 'CLIENT_CRASH';
  return null;
}

// No user messages or arbitrary exception text enter the lifecycle result.
function readBounded(file,since,tail=true) {
  let fd;
  try {
    const stat=fs.lstatSync(file);
    if(!stat.isFile()||stat.mtimeMs<since)return '';
    fd=fs.openSync(file,'r');
    const size=Math.min(98304,stat.size),buf=Buffer.alloc(size);
    const n=fs.readSync(fd,buf,0,size,tail?stat.size-size:0);
    return buf.toString('utf8',0,n).split(/\r?\n/).filter(l=>!l.includes('[CHAT]')).join('\n');
  }catch{return '';}finally{if(fd!==undefined)fs.closeSync(fd);}
}
export function latestCrash(c,since=0) {
  const dir=path.join(c.runtimeDir,'client','crash-reports');
  try{
    if(!fs.lstatSync(dir).isDirectory())return null;
    const file=fs.readdirSync(dir,{withFileTypes:true}).filter(f=>f.isFile()&&/^crash-\d{4}-\d{2}-\d{2}_\d{2}\.\d{2}\.\d{2}-client\.txt$/.test(f.name))
      .map(f=>path.join(dir,f.name)).sort().at(-1);
    if(!file)return null;
    const raw=readBounded(file,since,false);
    if(!raw)return null;
    const code=crashCode(raw)??'CLIENT_CRASH';
    const gpu=raw.match(/^\s*Graphics Device:\s*([^\r\n]{1,140})/m)?.[1];
    return {code,file,at:fs.statSync(file).mtime.toISOString(),gpu,
      ...(raw.includes('END_RENDER_PASS GUI before blur')?{checkpoint:'GUI before blur'}:{}),hint:codeHints[code]};
  }catch{return null;}
}
// A surface recreation is routine. Only repeated, recent semaphore crashes qualify.
export function selectBackend(c,requested='auto',platform=process.platform) {
  if(requested!=='auto'||platform!=='win32')return {backend:requested};
  const dir=path.join(c.runtimeDir,'client','crash-reports');
  try{
    if(!fs.lstatSync(dir).isDirectory())return {backend:requested};
    const last=fs.readdirSync(dir,{withFileTypes:true}).filter(f=>f.isFile()&&/^crash-\d{4}-\d{2}-\d{2}_\d{2}\.\d{2}\.\d{2}-client\.txt$/.test(f.name))
      .map(f=>path.join(dir,f.name)).sort().slice(-2);
    const cutoff=Date.now()-24*3600000;
    if(last.length===2&&last.every(file=>crashCode(readBounded(file,cutoff,false))==='VK_SEMAPHORE_TIMEOUT'))
      return {backend:'opengl',requested,reason:'VK_SEMAPHORE_TIMEOUT',recentCrashes:2,
        hint:'此客户端最近两次崩溃均为 Vulkan 信号量超时，自动模式本次使用 OpenGL。验证 Vulkan 时显式传 backend:"vulkan"。'};
  }catch{/* No current reports, keep the configured choice. */}
  return {backend:requested};
}
export function launchSignals(c,state) {
  if(!state)return {};
  const dir=path.join(c.runtimeDir,'client'),since=Date.parse(state.startedAt)-3000;
  const text=readBounded(path.join(dir,'logs','latest.log'),since)||readBounded(path.join(dir,'launch.log'),since);
  const crash=latestCrash(c,since),error=crash?.code??crashCode(text);
  const stage=/Stopping!|Idle timeout; stopping/.test(text)?'stopping':
    /Connecting to /.test(text)?'connecting':/Using graphics device:/.test(text)?'rendering':
    /loopback endpoint ready/.test(text)?'endpoint':/Loading Minecraft/.test(text)?'fabric':'starting';
  return {stage,...(error?{failure:{code:error,hint:codeHints[error]},crash}:{}),
    surfaceChanges:(text.match(/swapchain out of date/gi)??[]).length};
}
export function phaseOf(status) {
  if(status.gui?.overlay)return 'loading';
  if(status.screen) {
    if(/DisconnectedScreen|ConnectFailed/.test(status.screen))return 'disconnected';
    if(/ConnectScreen|ReceivingLevelScreen|ProgressScreen|GenericMessageScreen|LevelLoadingScreen|LoadingOverlay/.test(status.screen))return 'connecting';
    return 'needs_input';
  }
  return status.connected?'ready':'loading';
}
export function graphicsNotes(s,state,system) {
  const notes=[];
  if(s.graphics){
    if(system?.rtx?.length&&!s.graphics.rtx)notes.push('RTX_NOT_SELECTED');
    if(state?.backend&&state.backend!=='auto'&&state.backend!==s.graphics.backend.toLowerCase())notes.push('BACKEND_MISMATCH');
    if(state?.viewport&&s.render&&(state.viewport.width!==s.render.width||state.viewport.height!==s.render.height))notes.push('VIEWPORT_MISMATCH');
  }
  if(system?.unavailable)notes.push(system.reason);
  return notes;
}
const hints={
  offline:'尚无本项目启动记录。确认服务端已就绪，再用 mc_launch。',
  exited:'本项目客户端已退出。需要实机时再启动。',
  starting:'正在启动，使用 mc_diagnose 的 waitMs 等待就绪。',
  stalled:'游戏线程或渲染线程长时间无进展。查看 pulse 和崩溃报告，先不要重复操作。',
  busy:'认证端点存在但尚无实时状态。稍后复查，避免重发操作。',
  unknown:'无法确认进程归属。检查 PID 和项目端口。',
  needs_input:'先检查 screen 和 widgets，再按界面执行操作。',
  disconnected:'连接已断开，检查服务端和界面提示。',
  connecting:'连接中，稍后复查。',loading:'仍在加载，等待遮罩关闭。'
};
export function unavailable(c,state,processStatus,cause,pulse) {
  const signals=launchSignals(c,state);
  const exited=['absent','gone','reused'].includes(processStatus);
  const timeout=cause==='TIMEOUT';
  const phase=signals.failure?'crashed':timeout||pulse?(
    pulse?.stalled?'stalled':'busy'):!state?'offline':exited?'exited':processStatus==='unknown'?'unknown':'starting';
  return {ok:true,available:false,connected:exited&&!timeout?false:null,ready:false,phase,
    lastPid:state?.pid,processStatus,...signals,pulse,hint:signals.failure?.hint??hints[phase],
    ...(exited||signals.failure?{}:{retryAfterMs:1000})};
}
export async function probe(c,query={},budget=1800,request=rpc) {
  const start=Date.now();
  try {
    const value=await request(c,'status',{...query,budgetMs:Math.max(1,Math.min(15000,budget))},budget);
    return {...value,available:true};
  }catch(e) {
    const code=diagnostic(e).code;
    if(code!=='CLIENT_OFFLINE'&&code!=='TIMEOUT'&&e.name!=='TimeoutError'&&e.cause?.code!=='ECONNRESET')throw e;
    const state=launchState(c);
    let proc=state?checkPid(state.pid):'absent',pulse;
    if(code==='TIMEOUT'||e.name==='TimeoutError'){
      if(budget>=800)try{pulse=await request(c,'pulse',{},450);}catch{}
    }else if(proc==='alive'&&Date.now()-Date.parse(state.startedAt)>150000&&budget>=1000){
      proc=await Promise.race([processState(state),sleep(Math.max(1,Math.min(900,budget-(Date.now()-start))),'unknown',{ref:false})]);
    }
    return unavailable(c,state,proc,e.name==='TimeoutError'?'TIMEOUT':code,pulse);
  }
}
const fields=['version','pid','connected','tick','frame','fps','screen','gui','hidden','focused','mouseGrabbed','graphics','render','movement'];
export async function diagnose(c,{waitMs=0,inventory=false,expectedPid}={},cancelled=()=>false,read=probe) {
  const begin=Date.now();
  // The optional Windows query has its own deadline. Always probe after it for a fresh observation.
  const system=inventory?await windowsInventory():undefined;
  const end=Date.now()+waitMs;
  let last,attempts=0,stalledSince;
  do {
    if(cancelled())throw fault('CANCELLED','Readiness wait cancelled');
    const s=await read(c,{fields},waitMs?Math.max(1,Math.min(1600,end-Date.now())):1800);
    attempts++;
    const phase=s.available?phaseOf(s):s.phase;
    const current=s.available?s.pid:s.lastPid;
    if(expectedPid&&current&&current!==expectedPid)throw fault('CLIENT_CHANGED','The client PID changed while waiting');
    last={...s,phase,ready:phase==='ready',hint:s.hint??hints[phase]};
    if(phase==='stalled')stalledSince??=Date.now();else stalledSince=undefined;
    // The first resource load can pause both counters for several seconds.
    if(!waitMs||['ready','needs_input','disconnected','offline','exited','crashed'].includes(phase)||
       (phase==='stalled'&&Date.now()-stalledSince>=8000))break;
    if(Date.now()<end)await sleep(Math.min(s.available?400:Math.min(1800,400+attempts*90),end-Date.now()));
  }while(Date.now()<end);
  if(cancelled())throw fault('CANCELLED','Readiness wait cancelled');
  const state=launchState(c),signals=launchSignals(c,state);
  const previousCrash=latestCrash(c);
  return {...last,attempts,elapsedMs:Date.now()-begin,
    ...(waitMs&&Date.now()>=end&&!last.ready?{waitExpired:true}:{}),
    ...(state?{startedAt:state.startedAt,requestedBackend:state.backend,requestedViewport:state.viewport}:{}),
    ...(last.available?{surfaceChanges:signals.surfaceChanges}:{}),
    ...(last.graphics&&state?.backend&&state.backend!=='auto'?{backendMatches:state.backend===last.graphics.backend.toLowerCase()}:{}),
    ...(previousCrash&&previousCrash.file!==last.crash?.file?{previousCrash}:{}),
    ...(inventory?{system}:{}),graphicsNotes:graphicsNotes(last,state,system),windows};
}

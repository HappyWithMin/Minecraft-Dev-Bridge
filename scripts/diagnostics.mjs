import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';

export function fault(code,message,hint,details) {
  return Object.assign(new Error(message),{bridgeCode:code,hint,details});
}

export function redact(value) {
  return String(value)
    .replace(/\b(Bearer\s+)[^\s,"]+/gi,'$1[REDACTED]')
    .replace(/((?:access[-_]?token|rcon\.password|authorization|password|bridge[-_]?token)["']?[\s:=]+["']?)[^\s,"']+/gi,'$1[REDACTED]')
    .replace(/(\/(?:login|register)\s+)[^\r\n]+/gi,'$1[REDACTED]');
}

export function diagnostic(e) {
  const message=redact(e?.message??e).slice(0,1500);
  let code=e?.bridgeCode, hint=e?.hint;
  if(!code) {
    if(/bridge-token\.txt|fetch failed|ECONNREFUSED/i.test(message)) {
      code='CLIENT_OFFLINE';
      hint='检查 project 绝对路径和启动状态，已启动则查看 mc_logs target=launcher。';
    } else if(/screen changed|container changed|overlay/i.test(message)) {
      code='UI_CHANGED'; hint='先读取 screen、gui、containerId，等待界面稳定后重新定位。';
    } else if(/unknown tool|arguments\.|^steps\[|invalid|unknown key|requires|must be/i.test(message)) {
      code='INVALID_ARGUMENT'; hint='按工具参数表更正字段、类型和范围。';
    } else if(/project|binding/i.test(message)) {
      code='PROJECT_BINDING'; hint='用 project.mjs show 检查绝对路径与隔离绑定。';
    } else if(/cancelled/i.test(message)) code='CANCELLED';
    else if(/assertion/i.test(message)) code='ASSERTION_FAILED';
    else if(e?.name==='TimeoutError'||/timeout|timed out/i.test(message)) {code='TIMEOUT';hint='先核对实际状态和日志，避免重复执行。';}
    else if(['ENOENT','EPERM','EACCES','EBUSY','ENOSPC'].includes(e?.code)){code='FILE_'+e.code;hint='核对文件位置、权限、磁盘空间和占用。';}
    else code='BRIDGE_ERROR';
  }
  return {code,message,...(hint?{hint}:{}),...(e?.details?{details:e.details}:{})};
}

const patterns=[
  ['watchdog',/The server has not responded for|Server thread dump|A single server tick took|Watchdog.*(?:timed out|has not responded)/i],
  ['pageSchema',/schema\s*\d+\s*[,，]\s*本插件认到\s*\d+|(?:schema|页面).{0,100}(?:unsupported|不支持|版本不匹配|只支持|只读|只能读取)|(?:unsupported|不支持).{0,32}schema/i],
  ['packBuild',/GTVirtualUI[^\r\n]{0,240}\.buildPack\(/i],
  ['gpuTimeout',/timeout reached when waiting for VK semaphore/i],
  ['gpuLost',/VK_ERROR_DEVICE_LOST|GpuDeviceLossException|DXGI_ERROR_DEVICE_(REMOVED|HUNG|RESET)/i],
  ['bridge',/\[Minecraft Dev Bridge\].*(?:fail|error|timeout)/i],
  ['command',/<--\[(?:HERE|此处)\]|unknown or incomplete command|未知或不完整的命令/i],
  ['offlineAuth',/Failed to fetch (?:user properties|Realms feature flags)|Realms authentication error|Could not authorize you against Realms|Signaling authentication rejected|InvalidCredentialsException: Status: 401|MinecraftClientHttpException.*status=401/i],
  ['renderSurface',/Couldn't acquire next surface texture/],
  ['postEffect',/Requested post effect does not exist/],
  ['resources',/Rejecting block model|Failed to (?:apply|load|download).*pack/i],
  ['error',/\/(?:ERROR|FATAL|SEVERE)\]|Exception:|Caused by:/i],
  ['warning',/\/WARN\]/]
];
export function logGroup(line) {return patterns.find(([,pattern])=>pattern.test(line))?.[0]??'other';}

// A bounded UTF-8 tail. Never count a trailing newline as the last log line.
export function logTail(file,{lines=100,contains='',summary=false,cursor}={}) {
  if(!Number.isInteger(lines)||lines<1||lines>1000)throw Error('lines must be 1..1000');
  let fd;
  try{fd=fs.openSync(file,'r');}
  catch(e){
    if(e.code!=='ENOENT')throw e;
    return {file,available:false,reason:'LOG_NOT_CREATED',scanned:0,matched:0,truncated:false,
      hint:'当前日志尚未生成，先核对实验室绑定与启动阶段。',...(summary?{groups:{}}:{text:''})};
  }
  try {
    const stat=fs.fstatSync(fd),size=stat.size;
    const token=offset=>{
      const suffix=Buffer.alloc(Math.min(64,offset));
      if(suffix.length)fs.readSync(fd,suffix,0,suffix.length,offset-suffix.length);
      return offset+'-'+createHash('sha256').update([file,stat.ino,stat.birthtimeMs].join('|')).update(suffix).digest('hex').slice(0,16);
    };
    const offset=Number(cursor?.split('-')[0]??0);
    const valid=!!cursor&&Number.isSafeInteger(offset)&&offset>=0&&offset<=size&&cursor===token(offset);
    const requested=valid?offset:0,start=Math.max(requested,size-256*1024);
    const bytes=size-start,buf=Buffer.alloc(bytes);
    const read=bytes?fs.readSync(fd,buf,0,bytes,start):0;
    const lastNewline=buf.lastIndexOf(10,read-1);
    const end=lastNewline>=0?lastNewline+1:0;
    // Incremental callers never consume an unfinished line or half a UTF-8 codepoint.
    const view=buf.subarray(0,cursor?end:read);
    let encoding='utf-8',decoded=view.toString('utf8');
    if(path.basename(file)==='launch.log'&&decoded.includes('\uFFFD')){
      try{decoded=new TextDecoder('gb18030',{fatal:true}).decode(view);encoding='gb18030';}catch{}
    }
    const rows=decoded.split(/\r?\n/);
    if(start>requested&&rows.length>1)rows.shift();
    if(rows.at(-1)==='')rows.pop();
    const needle=contains.toLowerCase();
    const matches=rows.filter(l=>!needle||l.toLowerCase().includes(needle)).map(redact);
    const meta={file,available:true,encoding,scanned:rows.length,matched:matches.length,truncated:start>requested,
      cursor:token(start+end),...(cursor&&!valid?{rotated:true}:{})};
    if(!summary)return {...meta,truncated:meta.truncated||matches.length>lines,text:matches.slice(-lines).join('\n')};
    const groups={};
    for(const row of matches) {
      const key=logGroup(row);
      if(key==='other'&&!needle)continue;
      const g=groups[key]??={count:0,last:[]};
      g.count++;g.last.push(row.slice(0,380));
      if(g.last.length>Math.min(lines,3))g.last.shift();
    }
    return {...meta,groups};
  }finally{fs.closeSync(fd);}
}

export async function waitForLog(file,options,cancelled=()=>false) {
  const end=Date.now()+(options.waitMs??0);
  let result=logTail(file,options);
  if(!options.waitMs||result.matched||result.rotated)return result;
  for(;;){
    if(cancelled())throw fault('CANCELLED','Log wait cancelled');
    const remaining=end-Date.now();
    if(remaining<=0)return {...result,timedOut:true};
    await new Promise(resolve=>setTimeout(resolve,Math.min(250,remaining)));
    result=logTail(file,{...options,cursor:result.cursor??options.cursor});
    if(result.matched||result.rotated)return result;
  }
}

// Keep the lightweight project journal apart from prunable screenshots and scenario bodies.
// Never record arguments, chat, command output, tokens or arbitrary error text.
const MAX_BYTES=512*1024;
function journalPaths(c,create) {
  if(!c?.runtimeDir||!path.isAbsolute(c.runtimeDir))return null;
  const dir=fs.lstatSync(c.runtimeDir,{throwIfNoEntry:false});
  if(!dir?.isDirectory()||dir.isSymbolicLink())return null;
  const files=['activity.jsonl','activity.previous.jsonl'].map(name=>path.join(c.runtimeDir,name));
  for(const file of files) {
    const stat=fs.lstatSync(file,{throwIfNoEntry:false});
    if(stat&&(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1))throw Error('Unsafe activity log path');
  }
  if(create&&!fs.existsSync(c.runtimeDir))return null;
  return files;
}
export function recordCall(c,tool,start,result,error) {
  if(tool==='mc_history')return;
  try {
    const paths=journalPaths(c,true);
    if(!paths)return;
    const [file,previous]=paths;
    const problem=error?diagnostic(error):result?.failure??result?.readiness?.failure;
    const field=/^(?:arguments\.)?((?:steps\[\d+\]\s+mc_\w+\s+)?(?:arguments\.)?[a-zA-Z]+\b(?:\[\d+\]|\.[a-zA-Z]+)*)\s*:/.exec(problem?.message??'')?.[1];
    const row={at:new Date(start).toISOString(),tool:/^mc_[a-z_]{1,36}$/.test(tool)?tool:'unknown',
      ms:Date.now()-start,ok:!error&&result?.passed!==false,
      code:problem?.code,step:result?.failedStep??problem?.details?.step,phase:result?.phase??result?.readiness?.phase,
      available:result?.available,reason:result?.reason,field:problem?.code==='INVALID_ARGUMENT'?field:undefined,
      report:result?.reportPath?path.basename(result.reportPath):undefined};
    if((fs.statSync(file,{throwIfNoEntry:false})?.size??0)>=MAX_BYTES)fs.renameSync(file,previous);
    fs.appendFileSync(file,JSON.stringify(row)+'\n',{mode:0o600});
  }catch { /* Logging must not turn a completed mutation into a retryable failure. */ }
}
export function history(c,{limit=15,failuresOnly=false,tool}={}) {
  const files=journalPaths(c,false);
  if(!files)throw Error('mc_history requires a project binding');
  const rows=[];let malformed=0;
  for(const file of files.toReversed()) {
    if(!fs.existsSync(file))continue;
    if(fs.statSync(file).size>MAX_BYTES+4096)throw Error('Unexpected activity log size');
    for(const line of fs.readFileSync(file,'utf8').split('\n'))if(line) {
      try {
        const r=JSON.parse(line);
        if(!tool||r.tool===tool)rows.push(r);
      } catch {malformed++;}
    }
  }
  const failures=rows.filter(r=>!r.ok), counts={};
  const incidents=rows.filter(r=>r.ok&&['crashed','stalled'].includes(r.phase));
  for(const r of failures) {
    const key=/^[A-Z_]+$/.test(r.code)?r.code:'OTHER';
    counts[key]=(counts[key]??0)+1;
  }
  const phases=Object.create(null),timing=Object.create(null);
  for(const row of rows){
    if(/^[a-z_]{1,30}$/.test(row.phase??''))phases[row.phase]=(phases[row.phase]??0)+1;
    if(/^mc_[a-z_]{1,36}$/.test(row.tool)&&Number.isFinite(row.ms))(timing[row.tool]??=[]).push(row.ms);
  }
  for(const [name,times] of Object.entries(timing)){
    times.sort((a,b)=>a-b);
    timing[name]={count:times.length,p50Ms:times[Math.ceil(times.length*.5)-1],p95Ms:times[Math.ceil(times.length*.95)-1]};
  }
  return {journal:files[0],reports:c.reportDir,captures:c.captureDir&&path.join(c.captureDir,'captures'),phases,timing,
    total:rows.length,failed:failures.length,counts,malformed,observedIncidents:incidents.length,
    recent:(failuresOnly?rows.filter(r=>!r.ok||['crashed','stalled'].includes(r.phase)):rows).slice(-limit).reverse()};
}

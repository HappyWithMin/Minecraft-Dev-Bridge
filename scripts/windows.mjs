import {execFile,execFileSync} from 'node:child_process';
import {promisify} from 'node:util';
import path from 'node:path';
import fs from 'node:fs';
import net from 'node:net';
import {fault} from './diagnostics.mjs';

const exec=promisify(execFile);
const exe=path.join(process.env.SystemRoot??'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
const psArgs=script=>['-NoLogo','-NoProfile','-NonInteractive','-Command',
    "$ErrorActionPreference='Stop';[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);"+script];
async function powershell(script,timeout=12000) {
  const {stdout}=await exec(exe,psArgs(script),
    {encoding:'utf8',windowsHide:true,timeout,maxBuffer:64*1024});
  return JSON.parse(stdout.trim().replace(/^\uFEFF/,''));
}

export function sameProcess(state,observed) {
  if(!observed)return 'gone';
  if(!observed.name)return 'unknown';
  if(!/^(java|javaw)(?:\.exe)?$/i.test(observed.name))return 'reused';
  const since=Date.parse(state.startedAt);
  if(!Number.isFinite(since)||!Number.isFinite(observed.startMs))return 'unknown';
  if(observed.startMs>since+3000||observed.startMs<since-60000)return 'reused';
  return 'alive';
}
export function checkPid(pid) {
  if(!Number.isSafeInteger(pid)||pid<=0||pid>2147483647)return 'unknown';
  try {process.kill(pid,0);return 'alive';}catch(e){return e.code==='ESRCH'?'gone':'unknown';}
}
export function launchState(c) {
  const file=path.join(c.runtimeDir,'client','launch-state.json');
  try {
    const state=JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
    if(!Number.isSafeInteger(state.pid)||state.pid<1||state.pid>2147483647||!Number.isFinite(Date.parse(state.startedAt)))throw Error('Invalid state');
    return {pid:state.pid,startedAt:state.startedAt,backend:state.backend,viewport:state.viewport};
  }catch(e){if(e.code==='ENOENT')return null;throw fault('LAUNCH_STATE','Invalid client launch-state.json','检查此项目绑定和启动记录，先确认实例归属。');}
}
const cached=new Map();
function ownerQuery(id){
  if(!Number.isSafeInteger(id)||id<1||id>2147483647)throw Error('Invalid PID');
  return "$p=Get-Process -Id "+id+" -ErrorAction SilentlyContinue;if(!$p){'null'}else{[pscustomobject]@{name=$p.ProcessName;startMs=if($p.StartTime){([DateTimeOffset]$p.StartTime).ToUnixTimeMilliseconds()}else{$null}}|ConvertTo-Json -Compress}";
}
// project.mjs prepare is synchronous. Only inspect a live stored PID during an actual profile change.
export function processStateSync(state){
  if(!state)return 'absent';
  const existence=checkPid(state.pid);
  if(existence==='gone'||process.platform!=='win32')return existence;
  try{
    const v=execFileSync(exe,psArgs(ownerQuery(state.pid)),{encoding:'utf8',windowsHide:true,timeout:12000,maxBuffer:4096});
    return sameProcess(state,JSON.parse(v.trim()));
  }catch{return 'unknown';}
}
export async function processState(state) {
  if(!state)return 'absent';
  const existence=checkPid(state.pid);
  if(existence==='gone'||process.platform!=='win32')return existence;
  const id=state.pid;
  if(!Number.isSafeInteger(id)||id<1||id>2147483647)return 'unknown';
  const key=id+'@'+state.startedAt;
  const last=cached.get(key);
  if(last&&last.until>Date.now())return last.result;
  const result=powershell(ownerQuery(id))
    .then(v=>sameProcess(state,v)).catch(()=>'unknown');
  if(cached.size>=64)cached.clear();
  cached.set(key,{result,until:Date.now()+15000});
  return result;
}

// Never write a new token on top of an occupied endpoint, even when the stored PID is stale.
export async function checkControlPort(port) {
  if(!Number.isInteger(port)||port<1024||port>65535)throw Error('Invalid control port');
  return new Promise((resolve,reject)=>{
    const probe=net.createServer();
    probe.once('error',()=>reject(fault('PORT_OCCUPIED','Client port unavailable: '+port,'核对本项目所有者和端口，不要覆盖令牌或停止其他进程。')));
    probe.listen({host:'127.0.0.1',port,exclusive:true},()=>probe.close(resolve));
  });
}

let inventory;
export async function windowsInventory() {
  if(process.platform!=='win32')return {platform:process.platform};
  if(inventory?.until>Date.now())return inventory.value;
  const value=powershell("$v=@(Get-CimInstance Win32_VideoController -Property Name,DriverVersion,Status,ConfigManagerErrorCode | ForEach-Object {[pscustomobject]@{name=$_.Name;driver=$_.DriverVersion;status=$_.Status;deviceCode=$_.ConfigManagerErrorCode}}); [pscustomobject]@{platform='win32';build=[Environment]::OSVersion.Version.Build;adapters=$v}|ConvertTo-Json -Compress -Depth 4",35000)
    .then(info=>({...info,rtx:info.adapters.filter(a=>/\bRTX\s*\d/i.test(a.name)&&a.deviceCode===0).map(a=>a.name)}))
    .catch(e=>({platform:'win32',unavailable:true,reason:e.killed?'CIM_TIMEOUT':'CIM_UNAVAILABLE'}));
  inventory={until:Date.now()+60000,value};
  return value;
}

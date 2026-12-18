import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { artifactReady, bridgeArtifact, chooseProfile, pinnedProfile, checkVersions, migrationTarget, serverHeader } from './versions.mjs';
import { spawn, spawnSync } from 'node:child_process';
import { root, libraries } from './paths.mjs';
import {remaining} from './deadline.mjs';
import {logTail,fault} from './diagnostics.mjs';
import {admitLaunch} from './storage/shared.mjs';
import {evidenceZone,labHome} from './testlab.mjs';
import {launchState,processState,checkControlPort} from './windows.mjs';
import {isDownload,restorePacks} from './pack-cache.mjs';

export function properties(file) {
  return Object.fromEntries(fs.readFileSync(file,'utf8').split(/\r?\n/).filter(l=>l.trim()&&!/^\s*[#!]/.test(l)).map(l=>{const i=l.indexOf('=');return [l.slice(0,i).trim(),l.slice(i+1).trim()];}));
}
/**
 * Server resource packs accumulate in <gameDir>/downloads (one copy per rebuilt pack: GTGuns once
 * reached 10 GB). Before each launch keep only the newest packs within a small budget.
 */
export function pruneDownloads(gameDir,{maxFiles=12,maxBytes=512*1024**2}={}) {
  const dir=path.join(gameDir,'downloads');
  let stat;try{stat=fs.lstatSync(dir);}catch{return {removed:0,freedBytes:0};}
  if(!stat.isDirectory()||stat.isSymbolicLink())return {removed:0,freedBytes:0,skipped:'not a plain directory'};
  const files=[];
  if(!Number.isSafeInteger(maxFiles)||!Number.isSafeInteger(maxBytes)||maxFiles<1||maxBytes<0)throw Error('Invalid pack cache budget');
  for(const group of fs.readdirSync(dir,{withFileTypes:true})){
    if(!group.isDirectory())continue;
    const folder=path.join(dir,group.name);
    for(const e of fs.readdirSync(folder,{withFileTypes:true})){
      if(!e.isFile()||!isDownload(group.name,e.name))continue;
      const f=path.join(folder,e.name),s=fs.lstatSync(f);
      if(s.isFile()&&s.nlink===1)files.push({f,size:s.size,mtime:s.mtimeMs});
    }
  }
  files.sort((a,b)=>b.mtime-a.mtime);
  let kept=0,bytes=0,removed=0,freedBytes=0;
  for(const x of files){
    if(kept<maxFiles&&bytes+x.size<=maxBytes){kept++;bytes+=x.size;continue;}
    try{fs.unlinkSync(x.f);}catch{continue;}removed++;freedBytes+=x.size;
  }
  return {removed,freedBytes,kept,keptBytes:bytes};
}
const bridgeProtocol=2,verifiedClients=new Map();
function requireProtocol(status){
  if(status.bridgeProtocol!==bridgeProtocol)
    throw fault('CLIENT_PROTOCOL','Incompatible bridge client','请先正常关闭旧测试客户端，再用当前插件启动。');
}
export async function rpc(c,op,args={},timeoutMs=18000) {
  if(c.base&&!c.clientPort)throw fault('CLIENT_OFFLINE','ENOENT: this player has not been launched');
  const file=path.join(c.runtimeDir,'client','bridge-token.txt');
  if(!fs.existsSync(file))throw fault('CLIENT_OFFLINE','ENOENT: no active client token','核对 project，使用 mc_launch 启动本项目客户端。');
  const token=fs.readFileSync(file,'utf8').trim();
  const safe=['status','pulse','quit','stop'].includes(op);
  const endpoint=c.runtimeDir+'\0'+c.clientPort;
  if(!safe&&verifiedClients.get(endpoint)!==token)
    requireProtocol(await rpc(c,'status',{fields:['pid']},Math.min(3000,timeoutMs)));
  // Java filters status down to exactly the requested keys. A narrow read
  // must still verify the endpoint before the next action or launch reuse.
  if(op==='status'&&args.fields?.length&&!args.fields.includes('bridgeProtocol'))
    args={...args,fields:[...args.fields,'bridgeProtocol']};
  timeoutMs=remaining(timeoutMs);
  const response=await fetch(`http://127.0.0.1:${c.clientPort}/rpc`,{method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify({...args,op,bridgeProtocol,requestBudgetMs:Math.max(1,Math.min(15000,Math.ceil(timeoutMs)))}),signal:AbortSignal.timeout(Math.max(1,Math.ceil(timeoutMs)))});
  const data=await response.json();
  if(!response.ok||!data.ok){
    // Protocol 2 reports a job expiring on the game thread as HTTP 400.
    // Expiry of a feedback poll says nothing about a command already sent.
    const expired=response.status===400&&data.error==='Queued action expired without execution';
    throw fault(data.code??(response.status===504||expired?'TIMEOUT':'CLIENT_RPC'),data.error||('Bridge HTTP '+response.status),data.hint);
  }
  if(op==='status'||op==='pulse'){
    if(verifiedClients.size>64)verifiedClients.clear();
    if(data.bridgeProtocol===bridgeProtocol)verifiedClients.set(endpoint,token);
    else verifiedClients.delete(endpoint);
  }
  return data;
}
export function launchProfile(c,game){
  return chooseProfile(c,game??migrationTarget,game?undefined:pinnedProfile(c));
}
export async function launch(c, game,{backend='auto',viewport}={}) {
  if(!['auto','vulkan','opengl'].includes(backend))throw Error('Invalid graphics backend');
  const selected=launchProfile(c,game);
  c={...c,version:selected.name};
  const versions=await checkVersions(selected.game,c,undefined,c.projectRoot);
  versions.bridge={...versions.bridge,profile:selected.name,game:selected.game,loader:selected.loader};
  const gameDir=path.join(c.runtimeDir,'client');
  try {
    const status=await rpc(c,'status',{fields:['pid','version','connected','screen','render','graphics']},2200);
    requireProtocol(status);
    if(status.version !== selected.game) throw Error('Active client '+status.version+' differs from requested '+selected.game);
    return {alreadyRunning:true,...status,versions,settingsApplied:false};
  }catch(e) {
    if(e.bridgeCode==='CLIENT_PROTOCOL')throw e;
    if(!/ENOENT|fetch failed|ECONNREFUSED/.test(String(e)))throw Error(`Existing endpoint could not be verified: ${e.message}`);
  }
  const statePath=path.join(gameDir,'launch-state.json');
  const previous=await processState(launchState(c));
  if(previous==='alive'||previous==='unknown')throw fault('CLIENT_BUSY','Existing client is running or ownership is uncertain','先检查 mc_diagnose，勿重复启动或按旧 PID 结束进程。');
  await checkControlPort(c.clientPort);
  if(!['127.0.0.1','localhost','::1'].includes(c.serverHost))throw Error('Dedicated offline test client is restricted to your local development server');
  const props=properties(path.join(c.serverDir,'server.properties'));
  if(props['online-mode']!=='false')throw Error('This launcher uses a separate offline test identity and requires an existing local offline-mode test server. It does not change online-mode.');
  if(Number(props['server-port'])!==c.serverPort)throw Error('Configured server port does not match server.properties');
  const runningGame=/Starting minecraft server version ([\w.-]+)/i.exec(serverHeader(c.serverDir))?.[1];
  if (runningGame && runningGame !== selected.game) throw Error('Server '+runningGame+' and selected client '+selected.game+' differ; select a matching server or explicitly pin the regression profile.');
  const {jars,profile}=libraries(c);
  admitLaunch(labHome(),c,jars);
  if (!artifactReady(selected.game)) {
    const build=spawnSync(process.execPath,[path.join(root,'scripts','build.mjs'),'--config-stdin'],{
      input:JSON.stringify(c),encoding:'utf8',windowsHide:true});
    if(build.status!==0 || !artifactReady(selected.game)) throw Error('Bridge build failed for '+selected.game+': '+(build.stderr || build.error || 'artifact mismatch'));
  }
  versions.bridge.artifactCurrent=true;
  if(!/fabric/.test(profile.mainClass))throw Error('Select a Fabric loader profile');
  const username=c.username;
  if(!/^[A-Za-z0-9_]{1,16}$/.test(username))throw Error('Invalid test player name');
  const idleSeconds=c.idleTimeoutSeconds ?? 1800;
  if(!Number.isInteger(idleSeconds)||idleSeconds<0||idleSeconds>86400)throw Error('idleTimeoutSeconds must be an integer from 0 to 86400');
  fs.mkdirSync(path.join(gameDir,'mods'),{recursive:true});
  const reuse=restorePacks(c);
  const pruned={...(c.packCache?.pruneOnLaunch===true?pruneDownloads(gameDir,c.packCache):{removed:0,freedBytes:0}),reuse};
  fs.copyFileSync(bridgeArtifact(selected.game),path.join(gameDir,'mods','minecraft-dev-bridge.jar'));
  fs.writeFileSync(path.join(gameDir,'bridge-token.txt'),crypto.randomBytes(32).toString('hex'),{mode:0o600});
  const options=path.join(gameDir,'options.txt');
  if(!fs.existsSync(options))fs.writeFileSync(options,'fullscreen:false\noverrideWidth:960\noverrideHeight:600\nguiScale:2\nrenderDistance:6\nsimulationDistance:5\nmaxFps:30\nenableVsync:false\npauseOnLostFocus:false\ninactivityFpsLimit:minimized\nonboardAccessibility:false\nskipMultiplayerWarning:true\njoinedFirstServer:true\ntutorialStep:none\nlang:zh_cn\nsoundCategory_master:0.0\n');
  const uuid=crypto.createHash('md5').update('OfflinePlayer:'+username).digest();uuid[6]=(uuid[6]&15)|48;uuid[8]=(uuid[8]&63)|128;
  const args=['-Xms256M','-Xmx2G','-XX:StackShadowPages=32','--enable-native-access=ALL-UNNAMED','--add-exports','java.base/jdk.internal.misc=ALL-UNNAMED','-Dmcbridge.dedicated=true',`-Dmcbridge.port=${c.clientPort}`,'-cp',jars.join(path.delimiter),profile.mainClass,'--username',username,'--version',selected.game,'--gameDir',gameDir,'--assetsDir',path.join(c.minecraftRoot,'assets'),'--assetIndex',profile.assetIndex.id,'--uuid',uuid.toString('hex'),'--accessToken','0','--versionType','release','--width','960','--height','600','--quickPlayMultiplayer',`${c.serverHost}:${c.serverPort}`];
  args.unshift(`-Dmcbridge.idleSeconds=${idleSeconds}`,`-Dmcbridge.testProject=${c.projectRoot ?? 'legacy'}`);
  if (c.captureDir) { fs.mkdirSync(c.captureDir,{recursive:true}); args.unshift(`-Dmcbridge.captureDir=${c.captureDir}`); }
  if(backend!=='auto') {
    args.push('--graphicsBackend',backend.toUpperCase());
  }
  if(viewport){
    args[args.indexOf('--width')+1]=String(viewport.width);
    args[args.indexOf('--height')+1]=String(viewport.height);
    args.unshift('-Dmcbridge.width='+viewport.width,'-Dmcbridge.height='+viewport.height);
  }
  const log=fs.openSync(path.join(gameDir,'launch.log'),'w');
  args.unshift('-Dmcbridge.evidenceZone='+evidenceZone);
  if(process.platform==='win32')args.unshift('-Dstdout.encoding=UTF-8','-Dstderr.encoding=UTF-8');
  const child=spawn(path.join(c.javaHome,'bin','javaw.exe'),args,{cwd:gameDir,detached:true,windowsHide:true,stdio:['ignore',log,log]});
  try {await new Promise((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject);});}finally{fs.closeSync(log);}
  child.unref();
  const state={pid:child.pid,username,port:c.clientPort,runId:crypto.randomUUID(),startedAt:new Date().toISOString(),gameDir,backend,viewport};
  const temp=statePath+'.'+crypto.randomUUID()+'.tmp';
  fs.writeFileSync(temp,JSON.stringify(state,null,2),{flag:'wx'});
  fs.renameSync(temp,statePath);
  return {...state,versions,packCache:pruned,previousProcess:previous,settingsApplied:true,message:'Starting hidden client. Use mc_diagnose with waitMs to observe readiness.'};
}
export function readLog(file,lines=100) {
  return logTail(file,{lines}).text;
}

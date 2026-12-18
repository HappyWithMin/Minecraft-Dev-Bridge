import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import crypto from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {labHome,labInstance,projectKey} from './testlab.mjs';
import {readJson} from './local-path.mjs';
import {compactPacks,duplicatePacks,restorePacks,stat,regular,plainDir,digest} from './pack-cache.mjs';
import {properties} from './client.mjs';
import {admitShared} from './storage/shared.mjs';

const sum=rows=>rows.reduce((n,row)=>n+row.size,0);
const mib=n=>Math.round(n/104857.6)/10;
const line=/^(paper|folia)-(\d+\.\d+(?:\.\d+)?)-(\d+)\.jar$/;
function inside(home,file) {
  const sub=path.relative(home,file);
  return !!sub&&!path.isAbsolute(sub)&&sub.split(path.sep)[0]!=='..';
}
function verifiedBuild(home,old,hashes) {
  const name=path.basename(old),match=line.exec(name);
  if(!match)return null;
  const family=match[1]+'-'+match[2],dir=path.join(home,'servers',family),meta=path.join(dir,'meta.json');
  if(path.resolve(old)!==path.join(dir,name)||!plainDir(dir)||!regular(meta))return null;
  const info=readJson(meta);
  if(info.project!==match[1]||info.mcVersion!==match[2]||!Number.isSafeInteger(info.buildId)||
     info.buildId<Number(match[3])||info.jarName!==family+'-'+info.buildId+'.jar')return null;
  const jar=path.join(dir,info.jarName),repo=jar.slice(0,-4);
  if(!regular(jar)||!plainDir(repo)||!regular(path.join(repo,'.ready'))||stat(repo+'.lock'))return null;
  if(!hashes.has(jar))hashes.set(jar,digest(jar));
  return hashes.get(jar)===info.sha256?jar:null;
}
export function planLink(home,server,hashes=new Map()) {
  const dest=path.join(server,'server.jar'),s=stat(dest),marker=path.join(server,'.plugdev-server-jar.json');
  if(!s||!regular(marker))return null;
  const broken=s.isSymbolicLink()&&!fs.existsSync(dest);
  if(!broken&&!regular(dest))return null;
  const record=readJson(marker);
  if(!record.source||record.source!==record.preparedSource)return null;
  const source=verifiedBuild(home,record.source,hashes);
  if(!source)return null;
  if(broken){
    const link=fs.readlinkSync(dest).replace(/^\\\\\?\\/,'');
    if(path.basename(link)!==path.basename(record.source)||path.basename(path.dirname(link))!==path.basename(path.dirname(record.source)))return null;
    if(process.env.GT_PAPER_BUILD&&path.basename(source)!==path.basename(link))return null;
  }else if(record.source!==source||s.size!==regular(source).size||digest(dest)!==hashes.get(source))return null;
  return {dest,marker,record,source,kind:broken?'dangling':'duplicate',size:broken?0:s.size};
}
function applyLink(plan) {
  const {source,dest,marker,record}=plan;
  const suffix='.'+crypto.randomUUID()+'.tmp',temp=dest+suffix,staged=marker+suffix;
  try {
    fs.symlinkSync(source,temp,'file');
    if(fs.realpathSync(temp)!==fs.realpathSync(source))throw Error('JAR link verification failed');
    const data=regular(source);
    const next={...record,source,preparedSource:source,size:data.size,mtimeMs:data.mtimeMs};
    fs.writeFileSync(staged,JSON.stringify(next,null,2)+'\n',{flag:'wx'});
    fs.renameSync(temp,dest);
    fs.renameSync(staged,marker);
  } finally {
    if(stat(temp))fs.unlinkSync(temp);
    if(stat(staged))fs.unlinkSync(staged);
  }
}
function activeProjects() {
  if(process.platform!=='win32')throw Error('Automatic lab maintenance requires Windows process inspection');
  const code="$ErrorActionPreference='Stop';[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);"+
    "$p=@(Get-CimInstance Win32_Process -Filter \"Name='java.exe' OR Name='javaw.exe' OR Name='node.exe'\" | ForEach-Object {"+
    "if($_.CommandLine -match '(?i)[\\\\/]instances[\\\\/]([a-z0-9._-]+)[\\\\/](server|bridge)[\\\\/]'){$Matches[1]}});ConvertTo-Json -InputObject $p -Compress";
  const out=execFileSync(path.join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
    ['-NoProfile','-NonInteractive','-Command',code],{windowsHide:true,encoding:'utf8',timeout:45000});
  return new Set(JSON.parse(out.trim()).map(n=>n.toLowerCase()));
}
async function idleLease(ports,work) {
  const leases=[];
  try {
    for(const port of new Set(ports)){
      if(!Number.isInteger(port)||port<1024||port>65535)throw Error('Invalid port');
      const server=net.createServer(s=>s.destroy());
      await new Promise((ok,fail)=>{server.once('error',fail);server.listen({port,host:'127.0.0.1',exclusive:true},ok);});
      leases.push(server);
    }
    return work();
  }finally{for(const l of leases)l.close();}
}
export async function inspectStorage({home=labHome(),project,apply=false,links=false,packs=false,restore=false,detail=false}={}) {
  if(!home||![home,'instances','servers'].every(k=>plainDir(k===home?k:path.join(home,k)))||!regular(path.join(home,'lab.json'))||readJson(path.join(home,'lab.json')).schema!==1)
    throw Error('Expected an initialized, non-linked shared laboratory');
  if(apply&&!(links||packs||restore))throw Error('Select --links or --packs for --apply');
  if(restore&&packs)throw Error('Choose either --restore or --packs');
  const enabled=apply||restore,active=enabled?activeProjects():new Set();
  const hashes=new Map(),rows=[],counts={},ports=new Map();
  let saved=0,reclaim=0,restored=0;
  const issues=new Set(),pending=[];
  for(const name of fs.readdirSync(path.join(home,'instances')).sort()){
    const dir=path.join(home,'instances',name),file=path.join(dir,'instance.json');
    const row={name,issues:[]};
    try{
      if(!plainDir(dir)||!regular(file)){
        if(!project){row.issues.push('unregistered');rows.push(row);}continue;
      }
      const record=readJson(file);
      if(project&&projectKey(record.project)!==projectKey(project))continue;
      rows.push(row);
      if(!path.isAbsolute(record.project)||!fs.existsSync(record.project))row.issues.push('missingProject');
      const resolved=labInstance(record.project,{MCTESTLAB_HOME:home});
      if(!resolved.record||resolved.name!==name){row.issues.push('ownerMismatch');continue;}
      const {server,bridge}=resolved;
      const prop=path.join(server,'server.properties');
      if(!inside(home,server)||!plainDir(server)||!regular(prop)){row.issues.push('noServer');continue;}
      const p=properties(prop);
      const game=Number(p['server-port']);
      const candidates=[game,record.clientPort,...(p['enable-rcon']==='true'?[Number(p['rcon.port'])]:[])];
      for(const port of candidates){
        if(ports.has(port)){row.issues.push('portConflict');issues.add(ports.get(port));}
        ports.set(port,name);
      }
      if(p['online-mode']!=='false'||!['127.0.0.1','localhost','::1'].includes(p['server-ip']))row.issues.push('notLoopbackOffline');
      const jar=path.join(server,'server.jar');
      if(stat(jar)?.isSymbolicLink()&&!fs.existsSync(jar))row.issues.push('danglingJar');
      if(['libraries','versions','cache'].some(k=>plainDir(path.join(server,k))))row.issues.push('localLibraries');
      const c={projectRoot:record.project,serverDir:server,runtimeDir:bridge};
      const binding=path.join(bridge,'config.json');
      if(plainDir(bridge)&&regular(binding)){
        const b=readJson(binding);
        if(b.serverDir!==server||b.runtimeDir!==bridge||b.serverPort!==game||b.clientPort!==record.clientPort||projectKey(b.projectRoot)!==projectKey(record.project)){
          row.issues.push('bindingMismatch');continue;
        }
      }else if(plainDir(bridge))row.issues.push('unbound');
      const action=planLink(home,server,hashes);
      if(action)row.link={kind:action.kind,from:path.basename(action.record.source),to:path.basename(action.source)};
      if(active.has(name.toLowerCase())){row.issues.push('inUse');continue;}
      const eligible=!row.issues.some(i=>['notLoopbackOffline','portConflict','unbound','missingProject'].includes(i));
      const scan=()=>{
        const found=!restore&&packs&&plainDir(bridge)?duplicatePacks(c):[];
        row.copies=found.length;row.cacheMiB=mib(sum(found));reclaim+=sum(found)+(action?.size??0);
        if(!enabled||!eligible)return;
        if(links&&action){
          const checked=planLink(home,server,hashes);
          if(!checked||checked.kind!==action.kind||checked.source!==action.source)throw Error('JAR changed during scan');
          admitShared(home,checked.source);
          applyLink(checked);row.link.updated=true;saved+=checked.size;
        }
        if(packs&&found.length){
          const result=compactPacks(c,found);
          saved+=result.bytes;row.compacted=result.removed;
        }
        if(restore&&plainDir(bridge)){const v=restorePacks(c);restored+=v.bytes;row.restored=v.restored;}
      };
      if(enabled&&eligible)pending.push({row,candidates,scan});
      else if(!enabled)scan();
    }catch(e){
      if(!rows.includes(row))rows.push(row);
      row.issues.push(e.code==='EADDRINUSE'?'inUse':e.code??'invalid');
      if(detail)row.problem=e.message.slice(0,200);
    }
  }
  if(project&&!rows.length)throw Error('Project not registered in this lab');
  for(const {row,candidates,scan} of pending){
    if(issues.has(row.name))continue;
    try {await idleLease(candidates,scan);}
    catch(e){
      row.issues.push(e.code==='EADDRINUSE'?'inUse':e.code??'invalid');
      if(detail)row.problem=e.message.slice(0,200);
    }
  }
  for(const row of rows){
    if(issues.has(row.name)&&!row.issues.includes('portConflict'))row.issues.push('portConflict');
    for(const issue of row.issues)counts[issue]=(counts[issue]??0)+1;
  }
  return {home,mode:restore?'restore':apply?'apply':'audit',instances:rows.length,counts,
    verifiedCopies:rows.reduce((n,r)=>n+(r.copies??0),0),candidateMiB:mib(reclaim),
    linksUpdated:rows.filter(r=>r.link?.updated).length,cachesCompacted:rows.reduce((n,r)=>n+(r.compacted??0),0),
    savedBytes:saved,restoredBytes:restored,...(detail?{rows}:{} )};
}

if(process.argv[1]&&fs.existsSync(process.argv[1])&&fs.realpathSync(process.argv[1])===fs.realpathSync(fileURLToPath(import.meta.url))){
  try{
    const options={};
    for(let i=2;i<process.argv.length;i++){
      const flag=process.argv[i];
      if(flag==='--project'&&process.argv[i+1]&&!process.argv[i+1].startsWith('--'))options.project=path.resolve(process.argv[++i]);
      else if(['--apply','--packs','--links','--restore','--detail'].includes(flag))options[flag.slice(2)]=true;
      else throw Error('Unknown storage option: '+flag);
    }
    console.log(JSON.stringify(await inspectStorage(options)));
  }catch(e){console.error(e.message);process.exitCode=1;}
}

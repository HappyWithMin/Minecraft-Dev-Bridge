import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {readJson} from './local-path.mjs';

const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const key=/^[0-9a-f]{40}$/;
const validPart=s=>typeof s==='string'&&s.length>0&&!s.startsWith('.')&&!/[\\/:*?"<>|\0]/.test(s)&&!s.endsWith(' ')&&!s.endsWith('.');
export const isDownload=(group,name)=>uuid.test(group)&&key.test(name);
export const stat=p=>fs.lstatSync(p,{throwIfNoEntry:false});
export const plainDir=p=>stat(p)?.isDirectory()===true;
export function regular(p){
  const s=stat(p);
  return s?.isFile()&&s.nlink===1?s:null;
}
export function digest(file,algorithm='sha256'){
  const fd=fs.openSync(file,'r');
  try{
    const hash=crypto.createHash(algorithm),buf=Buffer.allocUnsafe(1024*1024);
    let n;
    while((n=fs.readSync(fd,buf,0,buf.length,null)))hash.update(buf.subarray(0,n));
    return hash.digest('hex');
  }finally{fs.closeSync(fd);}
}
function validEntry(e){
  return typeof e?.group==='string'&&typeof e.name==='string'&&isDownload(e.group,e.name)&&
    Array.isArray(e.source)&&e.source.length>=2&&e.source.length<=8&&e.source.every(validPart)&&/\.zip$/i.test(e.source.at(-1))&&
    Number.isSafeInteger(e.size)&&e.size>0&&Number.isFinite(e.mtime)&&/^[a-f0-9]{64}$/.test(e.sha256);
}
function locations(c,e){
  if(!validEntry(e))throw Error('Invalid pack reference');
  const root=path.join(c.serverDir,'plugins'),dest=path.join(c.runtimeDir,'client','downloads');
  if(![c.runtimeDir,c.serverDir,path.dirname(dest),dest,path.join(dest,e.group),root].every(plainDir))return null;
  let p=root;
  for(const part of e.source.slice(0,-1)){
    p=path.join(p,part);
    if(!plainDir(p))return null;
  }
  return {source:path.join(p,e.source.at(-1)),target:path.join(dest,e.group,e.name)};
}

function localZips(root,dir=root,parts=[],out=new Map()){
  if(!plainDir(dir)||parts.length>=8)return out;
  for(const d of fs.readdirSync(dir,{withFileTypes:true})){
    if(!validPart(d.name))continue;
    const file=path.join(dir,d.name),names=[...parts,d.name];
    if(d.isDirectory())localZips(root,file,names,out);
    if(d.isFile()&&parts.length&&/\.zip$/i.test(d.name)){
      const s=regular(file);
      if(s?.size>0){
        if(!out.has(s.size))out.set(s.size,[]);
        out.get(s.size).push({file,names});
      }
    }
  }
  return out;
}
export function duplicatePacks(c){
  const downloads=path.join(c.runtimeDir,'client','downloads');
  const found=[];
  if(![c.serverDir,c.runtimeDir,path.dirname(downloads),downloads].every(plainDir))return found;
  const bySize=localZips(path.join(c.serverDir,'plugins'));
  for(const group of fs.readdirSync(downloads,{withFileTypes:true})){
    if(!group.isDirectory()||!uuid.test(group.name))continue;
    const dir=path.join(downloads,group.name);
    for(const item of fs.readdirSync(dir,{withFileTypes:true})){
      if(!item.isFile()||!key.test(item.name))continue;
      const cache=path.join(dir,item.name),s=regular(cache);
      if(!s||!bySize.has(s.size))continue;
      const sha256=digest(cache);
      for(const zip of bySize.get(s.size)){
        zip.hash??=digest(zip.file);
        if(zip.hash!==sha256||digest(cache,'sha1')!==item.name)continue;
        found.push({source:zip.names,group:group.name,name:item.name,size:s.size,mtime:s.mtimeMs,sha256});
        break;
      }
    }
  }
  return found;
}
const manifest=c=>path.join(c.runtimeDir,'cache-reuse.json');
function load(c) {
  const file=manifest(c);
  if(!stat(file))return [];
  const info=regular(file);
  if(!info||info.size>1024*1024)throw Error('Unsafe cache reuse index');
  const data=readJson(file);
  if(data.schema!==1||!Array.isArray(data.packs)||!data.packs.every(validEntry))throw Error('Invalid cache reuse index');
  return data.packs;
}
function save(c,packs) {
  const file=manifest(c),tmp=file+'.'+crypto.randomUUID()+'.tmp';
  try {
    fs.writeFileSync(tmp,JSON.stringify({schema:1,packs})+'\n',{flag:'wx'});
    fs.renameSync(tmp,file);
  }finally{if(stat(tmp))fs.unlinkSync(tmp);}
}

// Only discard expandable copies. Keep the index durable before unlinking any cached file.
export function compactPacks(c,entries) {
  if(!entries.length)return {removed:0,bytes:0};
  const all=new Map(load(c).map(e=>[e.group+'/'+e.name,e]));
  for(const e of entries){
    if(!validEntry(e))throw Error('Invalid cache entry');
    all.set(e.group+'/'+e.name,e);
  }
  save(c,[...all.values()]);
  let removed=0,bytes=0;
  for(const e of entries){
    const loc=locations(c,e);
    if(!loc)continue;
    const {source,target}=loc;
    if(regular(source)?.size!==e.size||regular(target)?.size!==e.size||digest(source)!==e.sha256||digest(target)!==e.sha256)continue;
    if(regular(target)?.mtimeMs!==e.mtime)continue;
    fs.unlinkSync(target);removed++;bytes+=e.size;
  }
  return {removed,bytes};
}

export function restorePacks(c) {
  if(!c.projectRoot||!plainDir(c.runtimeDir)||!stat(manifest(c)))return {restored:0,bytes:0};
  let restored=0,bytes=0,missing=0;
  const retry=[];
  const limit=c.packCache?.maxBytes??(512*1024**2),count=c.packCache?.maxFiles??12;
  for(const e of load(c).sort((a,b)=>b.mtime-a.mtime)){
    if(restored>=count||bytes+e.size>limit){retry.push(e);continue;}
    const loc=locations(c,e);
    if(!loc){missing++;continue;}
    if(stat(loc.target))continue;
    if(regular(loc.source)?.size!==e.size){missing++;continue;}
    const disk=fs.statfsSync(path.dirname(loc.target));
    if(disk.bavail*disk.bsize-e.size<(c.packCache?.minFreeBytes??0)){retry.push(e);continue;}
    const tmp=loc.target+'.'+crypto.randomUUID()+'.tmp';
    try {
      fs.copyFileSync(loc.source,tmp,fs.constants.COPYFILE_EXCL);
      if(digest(tmp)!==e.sha256||digest(tmp,'sha1')!==e.name){missing++;continue;}
      fs.utimesSync(tmp,new Date(),new Date(e.mtime));
      fs.linkSync(tmp,loc.target); // Temporary and final names share only the newly copied inode.
      restored++;bytes+=e.size;
    }catch{retry.push(e);}finally{if(stat(tmp))fs.unlinkSync(tmp);}
  }
  save(c,retry);
  return {restored,bytes,missing,retry:retry.length};
}

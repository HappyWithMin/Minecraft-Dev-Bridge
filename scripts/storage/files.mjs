import fs from 'node:fs';
import path from 'node:path';
import {assertRoot,canonical,hash,identity,key,live,MiB,uuid} from './db.mjs';

export const playerName=/^[A-Za-z0-9_]{1,16}$/;
export const capturePath=/^(?:players\/[A-Za-z0-9_]{1,16}\/)?client\/screenshots\/captures\/([0-9a-f-]{36})$/;
export const cachePath=/^(?:players\/[A-Za-z0-9_]{1,16}\/)?client\/(?:downloads\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\/[a-f0-9]{40}|\.lwjgl\/[\da-z.-]+\/(?:x64|x86|arm64)\/[\w.-]+\.dll|\.fabric\/processedMods\/[\w.+-]+-[a-f0-9]{8,}\.jar)$/;
export function clientRel(c){
  if(!c.player)return 'client';
  if(!playerName.test(c.player))throw Error('Invalid player');
  return 'players/'+c.player+'/client';
}
export const signature=s=>[identity(s),s.size,s.mtimeNs,s.ctimeNs].join('/');
export function safePath(root,rel,{create=false,directory=true}={}) {
  assertRoot(root);
  const parts=rel.split('/');
  let file=root.dir;
  for(const [i,component] of parts.entries()) {
    if(!component||/[:\\\0]/.test(component)||/[. ]$/.test(component))throw Error('Unsafe storage path');
    file=path.join(file,component);
    const folder=i<parts.length-1||directory;
    if(create&&folder&&!fs.existsSync(file))fs.mkdirSync(file);
    const s=fs.lstatSync(file,{bigint:true});
    if(s.isSymbolicLink()||String(s.dev)!==root.volume||(folder?!s.isDirectory():!s.isFile()||s.nlink!==1n))
      throw Error('Unsafe link, file or volume: '+component);
  }
  if(key(canonical(file))!==key(file))throw Error('Redirected storage path');
  return file;
}
export function regular(file) {
  const s=fs.lstatSync(file,{bigint:true});
  if(!s.isFile()||s.nlink!==1n||s.isSymbolicLink())throw Error('Not a private regular file');
  return s;
}
export function readJson(file,maxBytes=MiB) {
  if(regular(file).size>maxBytes)throw Error('Unexpected metadata size');
  return JSON.parse(fs.readFileSync(file,'utf8'));
}
export function launchInfo(root,client) {
  try{return readJson(path.join(safePath(root,client),'launch-state.json'),65536);}
  catch(e){return e.code==='ENOENT'?null:{unknown:true};}
}
// A client that cannot be positively identified as stopped must retain its files.
export function idleClient(root,client,requireBridge=false) {
  const info=launchInfo(root,client);
  if(!info||live(info.pid)!==false||!info.gameDir||key(canonical(info.gameDir))!==key(path.join(root.dir,client)))return false;
  if(requireBridge) {
    safePath(root,client+'/mods/minecraft-dev-bridge.jar',{directory:false});
    safePath(root,client+'/bridge-token.txt',{directory:false});
  }
  return hash(JSON.stringify(info));
}
export function inspectBatch(root,item,folder=item.rel) {
  const match=item.rel.match(capturePath);
  if(!match||!uuid.test(item.id)||match[1]!==item.id)throw Error('Invalid capture location');
  const dir=safePath(root,folder),manifestFile=path.join(dir,'manifest.json');
  const m=readJson(manifestFile);
  if(m.id!==item.id||m.storageVersion!==1||m.runId!==item.run||m.retention!==item.retention||
      !m.terminal||!['completed','stopped'].includes(m.state)||m.inFlight!==0||m.writeFailures!==0||m.error||
      !Array.isArray(m.frames)||m.frames.length!==m.savedFrames||m.frames.length>120)
    throw Error('Unverified capture manifest');
  const names=new Set(['manifest.json']);
  for(const frame of m.frames){
    if(!/^frame-\d{4}\.png$/.test(frame.file)||names.has(frame.file))throw Error('Invalid capture frame');
    names.add(frame.file);
  }
  const actual=fs.readdirSync(dir).sort();
  const stamps={},batch=[identity(fs.statSync(dir,{bigint:true})),hash(JSON.stringify(m))];
  let bytes=0;
  if(actual.includes('index.html'))names.add('index.html');
  if(actual.length!==names.size)throw Error('Changed capture contents');
  for(const name of actual) {
    if(!names.has(name))throw Error('Unexpected capture file');
    const s=regular(path.join(dir,name));
    stamps[name]=signature(s);bytes+=Number(s.size);
    // The offline gallery is optional and can first be requested after settlement.
    if(name!=='index.html')batch.push([name,stamps[name]]);
  }
  return {dir,bytes,stamps,manifest:m,signature:hash(JSON.stringify(batch))};
}
export function players(root) {
  const clients=['client'];
  try {
    const parent=safePath(root,'players');
    for(const d of fs.readdirSync(parent,{withFileTypes:true}))
      if(d.isDirectory()&&playerName.test(d.name))clients.push('players/'+d.name+'/client');
  } catch(e){if(e.code!=='ENOENT')throw e;}
  return clients;
}
export function clientOf(rel){return rel.startsWith('players/')?rel.split('/').slice(0,3).join('/'):'client';}
export function traverse(root,rel,visit,onError) {
  const walk=(folder,prefix)=>{
    for(const d of fs.readdirSync(folder,{withFileTypes:true})){
      const file=path.join(folder,d.name),next=prefix?prefix+'/'+d.name:d.name;
      try {
        if(d.isSymbolicLink()){onError(next);continue;}
        const s=fs.lstatSync(file,{bigint:true});
        if(String(s.dev)!==root.volume||s.isSymbolicLink()){onError(next);continue;}
        if(s.isDirectory())walk(file,next);
        else if(s.isFile())visit(next,s);
      } catch {onError(next);}
    }
  };
  assertRoot(root);
  walk(rel?safePath(root,rel):root.dir,rel);
}
export function inventory(root,links) {
  const totals={asOf:Date.now(),bytes:0,files:0,skipped:0,sharedBytes:0,categories:{},players:{}};
  traverse(root,'',(rel,s)=>{
    const size=Number(s.size),client=clientOf(rel);
    const player=client==='client'?root.username:client.split('/')[1];
    if(s.nlink>1n) {
      totals.sharedBytes+=size;
      const id=identity(s);
      if(links.has(id))return;
      links.add(id);
    }
    const category=cachePath.test(rel)?'rebuildable':rel.startsWith(client+'/screenshots/captures/')?'captures':
      rel.startsWith('reports/')?'reports':rel.startsWith('backups/')?'backups':'other';
    totals.categories[category]=(totals.categories[category]??0)+size;
    if(player&&rel.startsWith(client+'/'))totals.players[player]=(Object.hasOwn(totals.players,player)?totals.players[player]:0)+size;
    totals.bytes+=size;totals.files++;
  },()=>totals.skipped++);
  return totals;
}

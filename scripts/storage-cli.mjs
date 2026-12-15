// Local administration is deliberately separate from game-facing MCP calls.
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {register,storageStatus} from './storage.mjs';
import {canonical,key,label,readPolicy,rootRow,store,uuid} from './storage/db.mjs';
import {playerName,readJson,regular} from './storage/files.mjs';

function baseOf(client) {
  const parent=path.dirname(client);
  return path.basename(path.dirname(parent))==='players'&&playerName.test(path.basename(parent))?
    path.dirname(path.dirname(parent)):parent;
}
function isClient(dir) {
  try{
    regular(path.join(dir,'bridge-token.txt'));
    regular(path.join(dir,'mods','minecraft-dev-bridge.jar'));
    const info=readJson(path.join(dir,'launch-state.json'),65536);
    return Number.isInteger(info.pid)&&!!info.gameDir;
  } catch{return false;}
}
export function discover(parent) {
  const dir=canonical(parent);
  if(dir===path.parse(dir).root)throw Error('Choose a project folder, not an entire volume');
  const found=new Map(),missing=[];
  function visit(folder) {
    if(path.basename(folder)==='client'&&isClient(folder)){
      const base=baseOf(folder);
      if(key(base).startsWith(key(dir)+path.sep)||key(base)===key(dir))found.set(key(base),base);
      return;
    }
    let entries;
    try{entries=fs.readdirSync(folder,{withFileTypes:true});}catch{missing.push(folder);return;}
    for(const d of entries) {
      if(!d.isDirectory()||d.isSymbolicLink()||['.git','node_modules','.gradle'].includes(d.name))continue;
      visit(path.join(folder,d.name));
    }
  }
  visit(dir);
  return {directories:[...found.values()],unreadable:missing};
}

export function snapshot(){
  const {nodeId,asOf,projects,services,errors}=storageStatus();
  return {version:1,nodeId,asOf,policyVersion:readPolicy().version,partial:errors.length>0,projects,services};
}
const fields=['managedBytes','reservedBytes','protectedBytes','temporaryBytes','expiredBytes','items'];
export function merge(snapshots,now=Date.now()) {
  const latest=new Map();
  for(const s of snapshots) {
    if(s?.version!==1||!uuid.test(s.nodeId)||!Number.isSafeInteger(s.asOf)||!Array.isArray(s.services))throw Error('Invalid storage snapshot');
    if(!latest.has(s.nodeId)||latest.get(s.nodeId).asOf<s.asOf)latest.set(s.nodeId,s);
  }
  const projects=new Map(),services=new Map(),nodes=[];
  for(const s of latest.values()) {
    const stale=s.asOf>now+60000||now-s.asOf>86400000;
    nodes.push({nodeId:s.nodeId,asOf:s.asOf,stale,partial:!!s.partial});
    if(stale||s.partial)continue;
    for(const row of s.services) {
      const serviceId=label(row.serviceId);
      const total=services.get(serviceId)??{serviceId};
      const projectId=label(row.projectId??'unassigned');
      const project=projects.get(projectId)??{projectId};
      for(const k of fields){
        if(!Number.isSafeInteger(row[k])||row[k]<0)throw Error('Invalid summary value');
        total[k]=(total[k]??0)+row[k];
        project[k]=(project[k]??0)+row[k];
      }
      services.set(serviceId,total);
      projects.set(projectId,project);
    }
  }
  return {nodes,projects:[...projects.values()],services:[...services.values()]};
}
export function admin([action,...args]){
  if(action==='discover'&&args.length===1)return discover(args[0]);
  if(action==='observe'&&args.length===1){
    const runtimeDir=canonical(args[0]);
    if(!discover(runtimeDir).directories.some(dir=>key(dir)===key(runtimeDir)))throw Error('Expected a discovered Bridge runtime');
    const root=store(db=>rootRow(db,{runtimeDir},{type:'observed',dir:runtimeDir}));
    return {rootId:root.id,projectId:root.project,serviceId:root.service,mode:'inventory only'};
  }
  if(action==='register'&&args.length===1){
    const c=readJson(args[0]);
    if(!path.isAbsolute(c.runtimeDir)||!path.isAbsolute(c.serverDir))throw Error('Expected absolute runtimeDir and serverDir');
    const root=register({...c,configDir:path.dirname(path.resolve(args[0]))});
    return {rootId:root.id,projectId:root.project,serviceId:root.service};
  }
  if(action==='assign-project'&&args.length>=2){
    const [projectId,...serviceIds]=args.map(label);
    return store(db=>{
      const assign=db.prepare('UPDATE roots SET project=? WHERE service=?');
      let directories=0;
      for(const id of new Set(serviceIds)){
        const {changes}=assign.run(projectId,id);
        if(!changes)throw Error('Unknown service '+id);
        directories+=changes;
      }
      return {projectId,serviceIds,directories};
    });
  }
  if(action==='summary'&&!args.length)return snapshot();
  if(action==='merge'&&args.length)return merge(args.map(file=>readJson(file,16*1024*1024)));
  throw Error('Usage: node scripts/storage-cli.mjs discover <parent> | observe <runtime> | register <config.json> | assign-project <projectId> <serviceId> ... | summary | merge <snapshot.json> ...');
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{console.log(JSON.stringify(admin(process.argv.slice(2)),null,2));}
  catch(e){console.error(e.message);process.exitCode=1;}
}

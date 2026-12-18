// Local administration and v1 snapshot exchange are separate from game-facing MCP calls.
import fs from 'node:fs';
import path from 'node:path';
import {readJson as json} from '../local-path.mjs';
import {layout,verifyScope,regular,store,storageHome,label,assertDir} from './db.mjs';
import {accountSummary} from './catalog.mjs';

const key=file=>process.platform==='win32'?file.toLowerCase():file;
const canonical=file=>fs.realpathSync.native(path.resolve(file));
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const playerName=/^[A-Za-z0-9_]{1,16}$/;
function readJson(file,max=1024*1024){
  if(regular(file).size>BigInt(max))throw Error('Oversized JSON file');
  return json(file);
}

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
function register(c){
  const ctx=layout(c);
  assertDir(c.runtimeDir,true);
  return store(ctx,()=>verifyScope(ctx,c,{}));
}
export function admin([action,...args]){
  if(action==='discover'&&args.length===1)return discover(args[0]);
  if(action==='observe'&&args.length===1){
    const runtimeDir=canonical(args[0]);
    if(!discover(runtimeDir).directories.some(dir=>key(dir)===key(runtimeDir)))throw Error('Expected a discovered Bridge runtime');
    return {...register({runtimeDir,environment:'observed'}),mode:'inventory only'};
  }
  if(action==='register'&&args.length===1){
    const c=readJson(args[0]);
    if(!path.isAbsolute(c.runtimeDir)||!path.isAbsolute(c.serverDir))throw Error('Expected absolute runtimeDir and serverDir');
    return register({...c,configDir:path.dirname(path.resolve(args[0]))});
  }
  if(action==='assign-project'&&args.length>=2){
    const [projectId,...serviceIds]=args.map(label);
    return store({home:storageHome()},db=>{
      const assign=db.prepare('UPDATE services SET project=? WHERE service=? OR binding=?');
      let directories=0;
      for(const id of new Set(serviceIds)){
        const {changes}=assign.run(projectId,id,id);
        if(!changes)throw Error('Unknown service '+id);
        directories+=changes;
      }
      return {projectId,serviceIds,directories};
    });
  }
  if(action==='summary'&&!args.length)return accountSummary();
  if(action==='merge'&&args.length)return merge(args.map(file=>readJson(file,16*1024*1024)));
  throw Error('Usage: node scripts/storage-cli.mjs discover <parent> | observe <runtime> | register <config.json> | assign-project <projectId> <serviceId> ... | summary | merge <snapshot.json> ...');
}

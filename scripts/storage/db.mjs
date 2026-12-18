// Based on HappyWithMin/Minecraft-Dev-Bridge 0.8.0 storage (MIT).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {labHome,projectKey} from '../testlab.mjs';
import {fault} from '../diagnostics.mjs';
import {migrate,importLabService} from './migrate.mjs';

export const MiB=1024**2;
export const hash=b=>createHash('sha256').update(b).digest('hex');
const key=f=>process.platform==='win32'?f.toLowerCase():f;
export const storageHome=()=>path.resolve(process.env.MCBRIDGE_STORAGE_DIR||path.join(os.homedir(),'.minecraft-dev-bridge','storage'));
export const indexPath=home=>path.join(home,'index-v3.sqlite');
const previousIndex=home=>path.join(home,'index.sqlite');
const serviceKey=runtime=>'s-'+hash(key(runtime)).slice(0,24);
export const stat=f=>fs.lstatSync(f,{bigint:true,throwIfNoEntry:false});
export const identity=s=>String(s.dev)+':'+s.ino;
export const stamp=s=>[identity(s),s.size,s.mtimeNs,s.ctimeNs].join('/');
export function assertDir(dir,create=false) {
  if(!path.isAbsolute(dir)||dir===path.parse(dir).root)throw Error('Expected an absolute private directory');
  if(!stat(dir)&&create){
    const parent=path.dirname(dir);
    if(parent!==path.parse(parent).root)assertDir(parent,true);
    try{fs.mkdirSync(dir);}catch(e){if(e.code!=='EEXIST')throw e;}
  }
  const s=stat(dir);
  if(!s?.isDirectory()||s.isSymbolicLink()||key(fs.realpathSync.native(dir))!==key(path.resolve(dir)))
    throw fault('STORAGE_PATH','Unsafe or missing directory: '+dir);
  return s;
}
export function regular(file){
  const s=stat(file);
  if(!s?.isFile()||s.isSymbolicLink()||s.nlink!==1n)throw fault('STORAGE_PATH','Not a private regular file: '+path.basename(file));
  return s;
}
export const physicalFree=dir=>{const s=fs.statfsSync(dir);return s.bavail*s.bsize;};
export function label(value) {
  if(typeof value!=='string'||!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/.test(value))throw Error('Invalid project, service, provider or environment identifier');
  return value;
}


export const defaults={
 version:1,cleanupMode:'preview',
 limits:{accountMiB:102400,volumeMiB:81920,projectMiB:30720,sharedMiB:30720,packMiB:512,minFreeMiB:1024,warnFreeMiB:5120,warnAtPercent:80},
 retention:{default:'keep',temporaryHours:24,clipHours:12,releaseGraceMinutes:15,planMinutes:10},
 projects:{},projectRoots:{},rules:[],
 automaticCleanup:{scope:'sameService',allowedClasses:['temporary'],trustedProviders:[]}
};
function validateLimits(values){
  if(!values||typeof values!=='object'||Array.isArray(values))throw Error('Invalid storage limits');
  if(Object.hasOwn(values,'serviceMiB')){
    values.projectMiB??=values.serviceMiB;
    delete values.serviceMiB;
  }
  for(const [k,v] of Object.entries(values))if(!Object.hasOwn(defaults.limits,k)||!Number.isFinite(v)||v<0||v>(k==='warnAtPercent'?100:2**30))throw Error('Invalid storage limit '+k);
}
export function policy(dir,project){
  const f=path.join(dir,'policy.json');
  if(stat(f))regular(f);
  const supplied=stat(f)?JSON.parse(fs.readFileSync(f,'utf8').replace(/^\uFEFF/,'')):{};
  if(!supplied||typeof supplied!=='object'||Array.isArray(supplied)||Object.keys(supplied).some(k=>!Object.hasOwn(defaults,k)))throw Error('Unknown storage policy');
  const p={...defaults,...supplied};
  if(p.version!==1||!['preview','auto'].includes(p.cleanupMode))throw Error('Unknown policy version/mode');
  validateLimits(p.limits);
  if(!p.projectRoots||typeof p.projectRoots!=='object'||Array.isArray(p.projectRoots))throw Error('Invalid project roots');
  const paths=new Set();
  for(const [id,dirs] of Object.entries(p.projectRoots)){
    label(id);
    if(!Array.isArray(dirs))throw Error('Invalid project directories');
    for(const dir of dirs){
      if(typeof dir!=='string'||!path.isAbsolute(dir)||path.resolve(dir)===path.parse(dir).root||paths.has(key(path.resolve(dir))))throw Error('Invalid or duplicate project directory');
      paths.add(key(path.resolve(dir)));
    }
  }
  const a={...defaults.automaticCleanup,...p.automaticCleanup};
  if(a.scope!=='sameService'||JSON.stringify(a.allowedClasses)!=='["temporary"]'||!Array.isArray(a.trustedProviders))throw Error('Unsafe automatic cleanup policy');
  a.trustedProviders.forEach(label);
  if(!Array.isArray(p.rules))throw Error('Invalid storage rules');
  for(const rule of p.rules){
    if(!rule?.match||!Object.keys(rule.match).length||Object.keys(rule.match).some(k=>!['environment','projectId','serviceId','providerId'].includes(k)))throw Error('Unknown policy selector');
    Object.values(rule.match).forEach(label);
    validateLimits(rule.limits);
  }
  if(!p.projects||typeof p.projects!=='object'||Array.isArray(p.projects))throw Error('Invalid project overrides');
  for(const [id,override] of Object.entries(p.projects)){label(id);validateLimits(override);if(Object.keys(override).some(k=>!['projectMiB','packMiB'].includes(k)))throw Error('Expected per-project quota or pack limit');}
  p.limits={...defaults.limits,...p.limits,...p.projects[project]};
  if(!p.retention||typeof p.retention!=='object'||Array.isArray(p.retention))throw Error('Invalid retention');
  p.retention={...defaults.retention,...p.retention};
  for(const [k,v] of Object.entries(p.retention)){
    if(!Object.hasOwn(defaults.retention,k)||(k==='default'?v!=='keep':(!Number.isFinite(v)||v<0||v>1000000)))throw Error('Invalid retention '+k);
  }
  if(!p.retention.planMinutes||!p.limits.packMiB||p.limits.warnFreeMiB<p.limits.minFreeMiB)throw Error('Inconsistent storage policy');
  return p;
}

function gitDirectory(start){
  for(let dir=start;dir!==path.dirname(dir);dir=path.dirname(dir)){
    let git=path.join(dir,'.git');
    if(!fs.existsSync(git))continue;
    const stat=fs.lstatSync(git);
    if(stat.isFile()&&stat.size<=4096){
      const target=/^gitdir: (.+)$/.exec(fs.readFileSync(git,'utf8').trim());
      if(!target)continue;
      git=path.resolve(dir,target[1]);
      const common=path.join(git,'commondir');
      if(fs.existsSync(common)){
        const file=fs.lstatSync(common);
        if(!file.isFile()||file.size>4096)continue;
        git=path.resolve(git,fs.readFileSync(common,'utf8').trim());
      }
    }
    if(fs.existsSync(git)&&fs.statSync(git).isDirectory())return key(canonical(git));
  }
}


function canonical(dir){return fs.realpathSync.native(dir);}
function mappedProject(paths,p){
  let match,depth=0;
  for(const [id,parents] of Object.entries(p.projectRoots))for(const parent of parents){
    const prefix=key(path.resolve(parent));
    if(prefix.length>depth&&paths.some(f=>f===prefix||f.startsWith(prefix+path.sep))){
      match=id;depth=prefix.length;
    }
  }
  return match;
}
function detectProject(dirs,p){
  const paths=dirs.filter(Boolean).map(projectKey);
  const match=mappedProject(paths,p);
  if(match)return match;
  for(const dir of paths){
    let git;
    try{git=gitDirectory(dir);}catch(e){if(!['ENOENT','ENOTDIR','EACCES','EPERM'].includes(e.code))throw e;}
    if(git)return mappedProject([git],p)??'git-'+hash(git).slice(0,24);
  }
}

export function layout(c) {
  if(c.base){
    const parent=layout(c.base),runtime=path.resolve(c.runtimeDir);
    if(!/^[A-Za-z0-9_]{1,16}$/.test(c.player)||runtime!==path.join(parent.runtime,'players',c.player))
      throw fault('STORAGE_OWNER','Player runtime mismatch');
    const evidence=c.base.captureDir?path.join(c.base.captureDir,'players',c.player):null;
    const dirs={captures:path.join(evidence??path.join(runtime,'client','screenshots'),'captures'),
      reports:path.join(evidence??runtime,'reports'),backups:path.join(runtime,'backups'),downloads:path.join(runtime,'client','downloads')};
    if(c.reportDir!==dirs.reports||path.join(c.captureDir,'captures')!==dirs.captures)
      throw fault('STORAGE_OWNER','Player evidence mismatch');
    return {...parent,runtime,dirs,player:c.player,service:serviceKey(runtime)};
  }
  const runtime=path.resolve(c.runtimeDir);
  const lab=labHome(),shared=lab&&key(path.dirname(path.dirname(runtime)))===key(path.join(lab,'instances'))&&path.basename(runtime)==='bridge';
  const captures=path.join(c.captureDir??path.join(runtime,'client','screenshots'),'captures');
  const reports=c.reportDir??path.join(runtime,'reports');
  if(shared){
    const base=path.join(lab,'evidence',path.basename(path.dirname(runtime)));
    if(key(captures)!==key(path.join(base,'captures'))||key(reports)!==key(path.join(base,'reports')))throw fault('STORAGE_OWNER','Storage evidence path mismatch');
  }
  const home=storageHome(),p=policy(home);
  const restricted=[home,...(lab?[path.join(lab,'servers'),path.join(lab,'clients')]:[])];
  for(const dir of [runtime,captures,reports,c.serverDir].filter(Boolean)){
    const dest=key(path.resolve(dir));
    if(restricted.some(root=>dest===key(root)||dest.startsWith(key(root)+path.sep)))
      throw fault('STORAGE_OWNER','Project data cannot be written into the index or shared runtime directories');
  }
  const owner=c.projectRoot?projectKey(c.projectRoot):projectKey(runtime);
  const service=serviceKey(runtime),server=c.serverDir?hash(projectKey(c.serverDir)):null;
  const binding=c.serviceId==null?null:label(c.serviceId);
  const detected=c.projectId??detectProject([c.projectRoot,runtime,c.serverDir,c.configDir],p);
  let known;
  if(!c.projectId&&(stat(indexPath(home))||stat(previousIndex(home))))known=store({home},db=>{
    const row=db.prepare("SELECT project FROM services WHERE (service=? OR binding=?) AND project!='unassigned' ORDER BY service=? DESC LIMIT 1").get(service,binding,service);
    if(row||detected||!server)return row?.project;
    return db.prepare("SELECT min(project) project FROM services WHERE server=? AND project!='unassigned' HAVING count(DISTINCT project)=1").get(server)?.project;
  });
  const project=label(c.projectId??known??detected??(c.projectRoot?'p-'+hash(owner).slice(0,24):'unassigned'));
  p.limits={...p.limits,...p.projects[project]};
  const dirs={captures,reports,backups:path.join(runtime,'backups'),downloads:path.join(runtime,'client','downloads')};
  if(c.serverDir)dirs.staged=path.join(c.serverDir,'plugins','update');
  const previous=previousIndex(path.join(shared?lab:runtime,'storage'));
  return {runtime,dirs,home,previous,project,service,binding,server,owner,environment:c.environment??(shared?'shared':'local'),shared:Boolean(shared),policy:p};
}
export const rootId=ctx=>'r-'+hash(key(ctx.runtime)).slice(0,24);
export function verifyScope(ctx,c,args){
  const scope={projectId:ctx.project,serviceId:ctx.service,rootId:rootId(ctx),environment:c.environment??(ctx.shared?'shared':'local')};
  // Old identifiers may identify the selected binding, never select another runtime.
  let previous;
  for(const [key,value] of Object.entries(scope))if(args[key]!==undefined&&args[key]!==value){
    if(key==='serviceId'||key==='rootId'){
      previous??=store(ctx,db=>db.prepare('SELECT binding serviceId,legacyRoot rootId FROM services WHERE service=?').get(ctx.service));
      if(previous[key]===args[key])continue;
    }
    throw fault('STORAGE_OWNER','Storage '+key+' does not match this client','先通过 project 和 player 选择实例，再使用该实例返回的标识。');
  }
  return scope;
}
export function currentRun(ctx){
  try{
    const f=path.join(ctx.runtime,'client','launch-state.json');
    if(regular(f).size>65536n)return null;
    const v=JSON.parse(fs.readFileSync(f,'utf8'));
    return Number.isInteger(v.pid)&&v.pid>0?v:null;
  }catch{return null;}
}

const schema=`
CREATE TABLE IF NOT EXISTS lab_meta(version INTEGER PRIMARY KEY, created INTEGER NOT NULL);
INSERT OR IGNORE INTO lab_meta VALUES(1,unixepoch()*1000);
CREATE TABLE IF NOT EXISTS services(service TEXT PRIMARY KEY,project TEXT NOT NULL,owner TEXT NOT NULL,runtime TEXT UNIQUE NOT NULL,dirs TEXT NOT NULL,lastScan INTEGER,binding TEXT,server TEXT,environment TEXT,legacyRoot TEXT);
CREATE INDEX IF NOT EXISTS idx_scope ON services(project);
CREATE TABLE IF NOT EXISTS objects(id TEXT PRIMARY KEY, service TEXT NOT NULL REFERENCES services(service),area TEXT NOT NULL,name TEXT NOT NULL,kind TEXT NOT NULL,
 run TEXT NOT NULL,volume TEXT NOT NULL,retention TEXT NOT NULL,state TEXT NOT NULL,bytes INTEGER NOT NULL DEFAULT 0,reserved INTEGER NOT NULL DEFAULT 0,
 created INTEGER NOT NULL,finished INTEGER,released INTEGER,writer INTEGER,signature TEXT,meta TEXT,UNIQUE(service,area,name));
CREATE INDEX IF NOT EXISTS idx_objects ON objects(service,area,state,finished);
CREATE INDEX IF NOT EXISTS idx_pending ON objects(state) WHERE state='pending';
CREATE TABLE IF NOT EXISTS plans(id TEXT PRIMARY KEY,service TEXT NOT NULL,expires INTEGER NOT NULL,body TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS launching(service TEXT PRIMARY KEY,pid INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS audit(at INTEGER NOT NULL,service TEXT NOT NULL,operation TEXT NOT NULL,bytes INTEGER NOT NULL,count INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS physical(service TEXT NOT NULL,area TEXT NOT NULL,name TEXT NOT NULL,volume TEXT NOT NULL,physicalId TEXT NOT NULL,bytes INTEGER NOT NULL,
 signature TEXT NOT NULL,sha TEXT,PRIMARY KEY(service,area,name));
CREATE INDEX IF NOT EXISTS idx_content ON physical(service,sha);
CREATE INDEX IF NOT EXISTS idx_inode ON physical(physicalId);
CREATE TABLE IF NOT EXISTS shared_files(path TEXT PRIMARY KEY,kind TEXT NOT NULL,volume TEXT NOT NULL,bytes INTEGER NOT NULL,signature TEXT NOT NULL,sha TEXT NOT NULL);
PRAGMA user_version=3;
`;
const require=createRequire(import.meta.url);
export function store(ctx,fn) {
  assertDir(ctx.home,true);
  const file=indexPath(ctx.home),previous=previousIndex(ctx.home);
  for(const suffix of ['','-wal','-shm','-journal'])if(stat(file+suffix))regular(file+suffix);
  const {DatabaseSync}=require('node:sqlite');
  const db=new DatabaseSync(file);
  try {
    db.exec('PRAGMA busy_timeout=15000;PRAGMA foreign_keys=ON;PRAGMA trusted_schema=OFF;');
    if(db.prepare('PRAGMA journal_mode').get().journal_mode!=='wal'&&db.prepare('PRAGMA journal_mode=WAL').get().journal_mode!=='wal')
      throw Error('WAL unavailable on this volume');
    db.exec('PRAGMA synchronous=NORMAL;PRAGMA wal_autocheckpoint=256');
    migrate(db,previous,schema,{serviceKey,detectProject:dirs=>detectProject(dirs,policy(ctx.home)),regular,stat});
    if(db.prepare('SELECT version FROM lab_meta').get()?.version!==1)throw Error('Unsupported lab storage schema');
    if(ctx.service){
      const first=register(db,ctx);
      if(first&&ctx.previous&&key(ctx.previous)!==key(previous)&&stat(ctx.previous)){
        assertDir(path.dirname(ctx.previous));regular(ctx.previous);
        importLabService(db,ctx,DatabaseSync);
      }
    }
    const result=fn(db);
    if(result?.then)throw Error('No asynchronous work inside a storage transaction');
    db.exec('COMMIT');
    return result;
  }catch(e){try{db.exec('ROLLBACK');}catch{}throw e;}
  finally {db.close();}
}
function register(db,ctx){
  const old=db.prepare('SELECT * FROM services WHERE service=?').get(ctx.service);
  const dirs=JSON.stringify(ctx.dirs);
  if(ctx.binding&&db.prepare("SELECT 1 FROM services WHERE binding=? AND project NOT IN (?,'unassigned') LIMIT 1").get(ctx.binding,ctx.project))
    throw fault('STORAGE_OWNER','This service already belongs to a different project');
  if(!old){
    db.prepare('INSERT INTO services(service,project,owner,runtime,dirs,binding,server,environment) VALUES(?,?,?,?,?,?,?,?)')
      .run(ctx.service,ctx.project,ctx.owner,ctx.runtime,dirs,ctx.binding,ctx.server,ctx.environment);
    return true;
  }
  const first=old.dirs==='{}'||old.environment==='observed';
  if(key(old.runtime)!==key(ctx.runtime)||old.project!==ctx.project&&old.project!=='unassigned'||
      !first&&(old.owner!==ctx.owner||old.dirs!==dirs)||ctx.binding&&old.binding&&ctx.binding!==old.binding)
    throw fault('STORAGE_OWNER','Conflicting project or service registration');
  if(first||old.project!==ctx.project)
    db.prepare('UPDATE services SET project=?,owner=?,dirs=?,binding=coalesce(binding,?),server=?,environment=? WHERE service=?')
      .run(ctx.project,ctx.owner,dirs,ctx.binding,ctx.server,ctx.environment,ctx.service);
  return first;
}

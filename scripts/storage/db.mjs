import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';

export const MiB=1024*1024;
export const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
export const hash=value=>createHash('sha256').update(value).digest('hex');
export const home=()=>path.resolve(process.env.MCBRIDGE_STORAGE_DIR || path.join(os.homedir(),'.minecraft-dev-bridge','storage'));
export const key=file=>process.platform==='win32'?file.toLowerCase():file;
export const canonical=file=>fs.realpathSync.native(path.resolve(file));
export const identity=stat=>String(stat.dev)+':'+stat.ino;
export const freeBytes=file=>{const s=fs.statfsSync(file);return s.bavail*s.bsize;};
export function live(pid) {
  if(!Number.isSafeInteger(pid)||pid<=0)return null;
  try {process.kill(pid,0);return true;}catch(e){return e.code==='ESRCH'?false:null;}
}
export function label(value) {
  if(typeof value!=='string'||!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/.test(value))throw Error('Invalid project, service, provider or environment identifier');
  return value;
}

const defaults={
  version:1, cleanupMode:'preview',
  limits:{accountMiB:102400,volumeMiB:81920,projectMiB:30720,minFreeMiB:1024,warnFreeMiB:5120,warnAtPercent:80},
  projectRoots:{},
  retention:{default:'keep',temporaryHours:24,releaseGraceMinutes:15,planMinutes:10},
  automaticCleanup:{scope:'sameService',allowedClasses:['temporary'],trustedProviders:[]},rules:[]
};
function fields(obj,keys) {
  if(!obj||Array.isArray(obj)||typeof obj!=='object'||Object.keys(obj).some(k=>!keys.includes(k)))throw Error('Unknown policy field or invalid object');
}
function limits(obj) {
  // Old installations may still have the v1 spelling. Never enforce two caps.
  if(obj&&Object.hasOwn(obj,'serviceMiB')){
    if(!Object.hasOwn(obj,'projectMiB'))obj.projectMiB=obj.serviceMiB;
    delete obj.serviceMiB;
  }
  fields(obj,Object.keys(defaults.limits));
  for(const [k,v] of Object.entries(obj))if(!Number.isFinite(v)||v<0||v>(k==='warnAtPercent'?100:2**32))throw Error('Invalid storage limit '+k);
}
export function readPolicy() {
  const file=path.join(home(),'policy.json');
  let overrides={};
  try {overrides=JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));}
  catch(e){if(e.code!=='ENOENT')throw Error('Cannot read storage policy: '+e.message);}
  fields(overrides,Object.keys(defaults));
  if(Object.hasOwn(overrides,'limits'))limits(overrides.limits);
  const p={...defaults,...overrides};
  for(const k of ['limits','retention','automaticCleanup']){
    fields(p[k],Object.keys(defaults[k]));p[k]={...defaults[k],...p[k]};
  }
  if(p.version!==1||!['auto','preview'].includes(p.cleanupMode)||!Array.isArray(p.rules))throw Error('Unsupported storage policy');
  if(!p.projectRoots||typeof p.projectRoots!=='object'||Array.isArray(p.projectRoots))throw Error('Invalid project roots');
  const paths=new Set();
  for(const [id,dirs] of Object.entries(p.projectRoots)){
    label(id);
    if(!Array.isArray(dirs))throw Error('Expected project directories');
    for(const dir of dirs){
      if(typeof dir!=='string'||!path.isAbsolute(dir)||path.resolve(dir)===path.parse(dir).root||paths.has(key(path.resolve(dir))))
        throw Error('Invalid or duplicate project directory');
      paths.add(key(path.resolve(dir)));
    }
  }
  for(const rule of p.rules) {
    fields(rule,['match','limits']);fields(rule.match,['environment','projectId','serviceId','providerId']);
    if(!Object.keys(rule.match).length)throw Error('Missing policy selector');
    Object.values(rule.match).forEach(label);limits(rule.limits);
  }
  const a=p.automaticCleanup,r=p.retention;
  if(a.scope!=='sameService'||JSON.stringify(a.allowedClasses)!=='["temporary"]'||!Array.isArray(a.trustedProviders))throw Error('Unsafe automatic cleanup policy');
  a.trustedProviders.forEach(label);
  if(r.default!=='keep'||![r.temporaryHours,r.releaseGraceMinutes,r.planMinutes].every(v=>Number.isFinite(v)&&v>=0&&v<=1e6)||r.planMinutes===0)throw Error('Invalid storage retention policy');
  return p;
}

const schema=`
CREATE TABLE meta(node TEXT NOT NULL);
CREATE TABLE roots(
 id TEXT PRIMARY KEY, dir TEXT UNIQUE NOT NULL, rootKey TEXT UNIQUE NOT NULL,
 identity TEXT NOT NULL, volume TEXT NOT NULL, service TEXT NOT NULL,
 server TEXT, environment TEXT NOT NULL, type TEXT NOT NULL, username TEXT,
 seen INTEGER NOT NULL, scan TEXT, project TEXT NOT NULL DEFAULT 'unassigned'
);
CREATE INDEX roots_service ON roots(service);
CREATE INDEX roots_project ON roots(project);
CREATE TABLE items(
 id TEXT PRIMARY KEY, root TEXT NOT NULL REFERENCES roots(id), rel TEXT NOT NULL,
 player TEXT, run TEXT NOT NULL, provider TEXT NOT NULL, kind TEXT NOT NULL,
 retention TEXT NOT NULL, state TEXT NOT NULL, bytes INTEGER NOT NULL, reserved INTEGER NOT NULL,
 created INTEGER NOT NULL, finished INTEGER, released INTEGER, owner INTEGER, signature TEXT,
 UNIQUE(root,rel)
);
CREATE INDEX pending ON items(state,root);
CREATE INDEX items_root ON items(root,created);
CREATE TABLE refs(item TEXT REFERENCES items(id) ON DELETE CASCADE, holder TEXT, PRIMARY KEY(item,holder));
CREATE TABLE plans(id TEXT PRIMARY KEY, expires INTEGER, body TEXT);
CREATE TABLE launching(root TEXT PRIMARY KEY, pid INTEGER);
CREATE TABLE audit(at INTEGER, entry TEXT);
PRAGMA user_version=2;
`;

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

function mappedProject(paths,policy){
  let matched,depth=0;
  for(const [id,parents] of Object.entries(policy.projectRoots))for(const parent of parents){
    const prefix=key(path.resolve(parent));
    if(prefix.length>depth&&paths.some(p=>p===prefix||p.startsWith(prefix+path.sep))){
      matched=id;depth=prefix.length;
    }
  }
  return matched;
}

// Resolve only when registering a directory. Git worktrees share their common Git directory.
function detectProject(dirs,policy){
  const paths=dirs.filter(Boolean).map(dir=>key(path.resolve(dir)));
  const matched=mappedProject(paths,policy);
  if(matched)return matched;
  for(const start of paths){
    try{
      const git=gitDirectory(start);
      if(git)return mappedProject([git],policy)??'git-'+hash(git).slice(0,24);
    }catch(e){
      // An inaccessible historical checkout must not block all other projects.
      if(!['ENOENT','ENOTDIR','EACCES','EPERM'].includes(e.code))throw e;
    }
  }
  return null;
}

function upgradeProjects(db){
  db.exec("ALTER TABLE roots ADD COLUMN project TEXT NOT NULL DEFAULT 'unassigned'; CREATE INDEX roots_project ON roots(project)");
  const policy=readPolicy(),groups=new Map();
  for(const row of db.prepare('SELECT service,dir FROM roots').iterate()){
    if(!groups.has(row.service))groups.set(row.service,[]);
    groups.get(row.service).push(row.dir);
  }
  const assign=db.prepare('UPDATE roots SET project=? WHERE service=?');
  for(const [service,dirs] of groups){
    const project=detectProject(dirs,policy);
    if(project)assign.run(project,service);
  }
  db.exec('PRAGMA user_version=2');
}

// Never keep a database or a transaction open across an await, a game RPC or a transfer.
const require=createRequire(import.meta.url);
export function store(fn) {
  const dir=home();
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  const {DatabaseSync}=require('node:sqlite');
  const db=new DatabaseSync(path.join(dir,'index.sqlite'));
  try{
    db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; BEGIN IMMEDIATE');
    const version=db.prepare('PRAGMA user_version').get().user_version;
    if(version===0){db.exec(schema);db.prepare('INSERT INTO meta VALUES(?)').run(randomUUID());}
    else if(version===1)upgradeProjects(db);
    else if(version!==2)throw Error('Unsupported storage index version');
    const result=fn(db);
    if(result?.then)throw Error('Async storage transaction');
    db.exec('COMMIT');
    return result;
  }finally{db.close();}
}

export function assertRoot(root) {
  const stat=fs.lstatSync(root.dir,{bigint:true});
  if(!stat.isDirectory()||stat.isSymbolicLink()||identity(stat)!==root.identity||key(canonical(root.dir))!==root.rootKey)
    throw Error('Storage directory changed: '+root.dir);
}
export function rootRow(db,c,{type='runtime',dir=c.runtimeDir}={}) {
  const base=c.base??c;
  if(!dir||!base.runtimeDir)throw Error('Missing runtimeDir');
  const resolved=canonical(dir),rootKey=key(resolved),s=fs.statSync(resolved,{bigint:true});
  if(!s.isDirectory()||resolved===path.parse(resolved).root)throw Error('Use a dedicated directory');
  const server=base.serverDir?hash(key(fs.existsSync(base.serverDir)?canonical(base.serverDir):path.resolve(base.serverDir))):null;
  const old=db.prepare('SELECT * FROM roots WHERE rootKey=?').get(rootKey);
  const promoting=old?.type==='observed'&&type==='runtime';
  const known=promoting?null:old;
  const requested=base.serviceId??known?.service;
  const member=known&&known.project!=='unassigned'?known:requested&&
    db.prepare("SELECT project FROM roots WHERE service=? AND type!='observed' AND project!='unassigned' LIMIT 1").get(label(requested));
  const identified=base.projectId??member?.project??
    detectProject([base.runtimeDir,base.serverDir,base.configDir],readPolicy());
  // Different projects may use the same test server with independent runtimes.
  const bound=server&&!member&&db.prepare(`SELECT service,project FROM roots
    WHERE server=? AND (? IS NULL OR project=? OR project='unassigned')
    ORDER BY project='unassigned' LIMIT 1`).get(server,identified,identified);
  const service=label(requested??bound?.service??old?.service??randomUUID());
  const project=label(identified??bound?.project??'unassigned');
  const environment=label(base.environment??old?.environment??'local');
  if(member&&member.project!==project)throw Error('Project ownership conflict. Use storage-cli.mjs assign-project to reassign an existing service.');
  if(!member&&project!=='unassigned')db.prepare("UPDATE roots SET project=? WHERE service=? AND project='unassigned'").run(project,service);
  if(old) {
    assertRoot(old);
    if(!promoting&&(old.type!==type||old.service!==service||(old.server&&server&&server!==old.server)))
      throw Error('Storage ownership conflict at '+resolved);
    db.prepare('UPDATE roots SET seen=?,server=coalesce(server,?),environment=?,username=coalesce(?,username),service=?,type=?,project=? WHERE id=?')
      .run(Date.now(),server,environment,base.username??null,service,type,project,old.id);
    return {...old,environment,type,service,project};
  }
  if(type!=='external') {
    for(const other of db.prepare("SELECT rootKey FROM roots WHERE type!='external'").all()){
      if(rootKey.startsWith(other.rootKey+path.sep)||other.rootKey.startsWith(rootKey+path.sep))
        throw Error('Nested runtime directories would overlap: '+resolved);
    }
  }
  const id=randomUUID();
  db.prepare('INSERT INTO roots VALUES(?,?,?,?,?,?,?,?,?,?,?,NULL,?)').run(id,resolved,rootKey,identity(s),String(s.dev),service,
    server,environment,type,base.username??null,Date.now(),project);
  return db.prepare('SELECT * FROM roots WHERE id=?').get(id);
}
export function effective(db,root,policy,providerId='capture') {
  const result={...policy.limits},matched=[];
  const members=policy.rules.length?db.prepare('SELECT DISTINCT service,environment FROM roots WHERE project=?').all(root.project):[];
  for(const [i,{match,limits}] of policy.rules.entries()) {
    if(match.projectId&&match.projectId!==root.project||
      !members.some(m=>(!match.serviceId||m.service===match.serviceId)&&(!match.environment||m.environment===match.environment))||
      match.providerId&&match.providerId!==providerId&&!db.prepare('SELECT 1 FROM items i JOIN roots r ON r.id=i.root WHERE r.project=? AND i.provider=?').get(root.project,match.providerId))continue;
    matched.push(i);
    for(const [name,value] of Object.entries(limits))
      result[name]=(name==='minFreeMiB'||name==='warnFreeMiB'?Math.max:Math.min)(result[name],value);
  }
  return {...result,matchedRules:matched};
}

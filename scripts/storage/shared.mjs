import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {assertDir,MiB,policy,regular,stamp,stat,storageHome,store} from './db.mjs';
import {usageFor} from './ledger.mjs';
import {fault} from '../diagnostics.mjs';
import {projectKey} from '../testlab.mjs';

function digest(file){
  const fd=fs.openSync(file,'r'),hash=createHash('sha256'),buf=Buffer.alloc(1024*1024);
  try{
    let n;
    while((n=fs.readSync(fd,buf))>0)hash.update(buf.subarray(0,n));
    return hash.digest('hex');
  }finally{fs.closeSync(fd);}
}

// Only administrator-prepared distributions can be shared. No MCP argument,
// environment name or project ID can opt a project file out of project quota.
function describe(lab,file,allowlist){
  assertDir(lab);
  assertDir(path.dirname(file));
  const relative=path.relative(lab,file).split(path.sep).join('/');
  const server=/^servers\/((?:paper|folia)-\d+\.\d+(?:\.\d+)?)\/\1-(\d+)\.jar$/.exec(relative);
  if(server){
    const dir=path.dirname(file),meta=path.join(dir,'meta.json'),repo=file.slice(0,-4);
    if(regular(meta).size>65536n||stat(repo+'.lock'))throw Error('Invalid or busy distribution');
    const info=JSON.parse(fs.readFileSync(meta,'utf8').replace(/^\uFEFF/,''));
    assertDir(repo);regular(path.join(repo,'.ready'));
    if(info.project+'-'+info.mcVersion!==server[1]||info.buildId!==Number(server[2])||info.jarName!==path.basename(file))throw Error('Server distribution mismatch');
    return {kind:'server',sha:info.sha256};
  }
  // Dependencies and resolved client JARs need a separate, user-owned allowlist.
  const client=/^clients\/versions\/([A-Za-z0-9 _.-]+)\/\1\.jar$/.test(relative);
  const library=/^(clients|servers\/((?:paper|folia)-\d+\.\d+(?:\.\d+)?)\/\2-\d+)\/libraries\/(?:[\w.-]+\/){3,}[\w.-]+\.jar$/.test(relative);
  if(!client&&!library)throw Error('Only prepared server, client or runtime library JARs may be shared');
  return {kind:client||relative.startsWith('clients/')?'client':'server',sha:allowlist[relative]};
}

function approved(home){
  const list=path.join(home,'shared.json');
  if(!stat(list))return {};
  if(regular(list).size>4n*BigInt(MiB))throw Error('Oversized shared allowlist');
  return JSON.parse(fs.readFileSync(list,'utf8').replace(/^\uFEFF/,''));
}

export const admitShared=(lab,file)=>admitAll(lab,[file])[0];

function admitAll(lab,files,allowlist=approved(storageHome())){
  if(!files.length)return [];
  const home=storageHome(),{limits}=policy(home);
  const known=store({home},db=>new Map(db.prepare('SELECT * FROM shared_files').all().map(r=>[r.path,r])));
  const verified=new Map();
  for(const file of files){
    const {kind,sha}=describe(lab,file,allowlist);
    const id=projectKey(file),s=regular(file),signature=stamp(s),volume=String(s.dev),bytes=Number(s.size);
    if(!/^[a-f0-9]{64}$/.test(sha))throw Error('Missing trusted SHA-256 for shared JAR');
    const old=known.get(id);
    if((old?.signature!==signature||old.sha!==sha)&&digest(file)!==sha)throw Error('Shared JAR digest mismatch');
    verified.set(id,{file,kind,volume,bytes,signature,sha});
  }
  // A profile may have hundreds of JARs. Check each volume only once, with
  // all replacements visible in the transaction. Roll back the whole batch on failure.
  return store({home},db=>{
    const lookup=db.prepare('SELECT * FROM shared_files WHERE path=?');
    const put=db.prepare('INSERT OR REPLACE INTO shared_files VALUES(?,?,?,?,?,?)');
    const volumes=new Set(),result=[];
    for(const [id,{file,kind,volume,bytes,signature,sha}] of verified){
      if(stamp(regular(file))!==signature)throw Error('Shared JAR changed during verification');
      const prior=lookup.get(id),added=prior?.signature!==signature||prior.sha!==sha;
      result.push({kind,bytes,added});
      if(!added)continue;
      put.run(id,kind,volume,bytes,signature,sha);
      volumes.add(volume);
    }
    for(const volume of volumes){
      const {account,shared,vol}=usageFor(db,volume);
      const used={shared,volume:vol,account};
      const scopes=Object.keys(used).filter(k=>used[k]>limits[k+'MiB']*MiB);
      if(scopes.length)throw fault('STORAGE_LIMIT','Shared runtime quota exhausted',undefined,{scopes});
    }
    return result;
  });
}

export function admitLaunch(lab,c,jars){
  if(!lab)return;
  const shared=path.join(lab,'clients'),files=[];
  if(projectKey(c.minecraftRoot)===projectKey(shared))files.push(...jars);
  const server=path.join(c.serverDir,'server.jar');
  if(stat(server)?.isSymbolicLink()){
    const source=fs.realpathSync.native(server);
    if(projectKey(source).startsWith(projectKey(path.join(lab,'servers'))+path.sep))files.push(source);
  }
  if(files.length)admitAll(lab,files);
}

export function syncShared(lab){
  const home=storageHome(),allowlist=approved(home),dir=path.join(lab,'servers'),files=[];
  if(stat(dir)){
    assertDir(dir);
    for(const name of fs.readdirSync(dir)){
      if(!/^(paper|folia)-\d+\.\d+(?:\.\d+)?$/.test(name))continue;
      const base=path.join(dir,name),meta=path.join(base,'meta.json');
      if(!stat(meta))continue;
      assertDir(base);
      if(regular(meta).size>65536n)throw Error('Oversized server metadata');
      const {buildId}=JSON.parse(fs.readFileSync(meta,'utf8').replace(/^\uFEFF/,''));
      if(!Number.isSafeInteger(buildId))throw Error('Invalid server build');
      files.push(path.join(base,name+'-'+buildId+'.jar'));
    }
  }
  for(const name of Object.keys(allowlist)){
      if(name.includes('\\')||path.posix.normalize(name)!==name||name.startsWith('../')||name.startsWith('/'))throw Error('Invalid shared path');
      files.push(path.join(lab,name));
  }
  // An explicit sync may forget missing files, never delete or move evidence.
  store({home},db=>{
    const prefix=projectKey(lab)+path.sep;
    for(const {path:file} of db.prepare('SELECT path FROM shared_files').all())
      if(file.startsWith(prefix)&&!stat(file))db.prepare('DELETE FROM shared_files WHERE path=?').run(file);
  });
  return admitAll(lab,files,allowlist).length;
}

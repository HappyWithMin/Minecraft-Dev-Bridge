import path from 'node:path';
import {randomUUID} from 'node:crypto';

// Keep the old rows and their refs intact. A frame-by-frame inventory becomes
// one protected batch in the new ledger. Never reuse old deletion tickets.
function importRoots(db,version,{serviceKey,detectProject}){
  db.exec('ALTER TABLE plans RENAME TO v2_plans; ALTER TABLE launching RENAME TO v2_launching; ALTER TABLE audit RENAME TO v2_audit');
  if(version===1){
    db.exec("ALTER TABLE roots ADD COLUMN project TEXT NOT NULL DEFAULT 'unassigned'");
    const groups=new Map();
    for(const {service,dir} of db.prepare('SELECT service,dir FROM roots').iterate()){
      if(!groups.has(service))groups.set(service,[]);
      groups.get(service).push(dir);
    }
    const assign=db.prepare('UPDATE roots SET project=? WHERE service=?');
    for(const [id,dirs] of groups)assign.run(detectProject(dirs)??'unassigned',id);
  }
  const roots=new Map(db.prepare('SELECT * FROM roots').all().map(r=>[r.id,r]));
  return ()=>{
    const add=db.prepare("INSERT INTO services(service,project,owner,runtime,dirs,binding,server,environment) VALUES(?,?,?,?,'{}',?,?,?)");
    const services=new Map();
    function register(r,runtime){
      const id=serviceKey(runtime);
      if(!services.has(id)){
        add.run(id,r.project,runtime,runtime,r.service,r.server,r.environment);
        services.set(id,r.project);
      }else if(services.get(id)!==r.project)throw Error('Conflicting historical player ownership');
      return id;
    }
    for(const r of roots.values())register(r,r.dir);
    const put=db.prepare("INSERT INTO objects(id,service,area,name,kind,run,volume,retention,state,bytes,reserved,created,finished) "+
      "VALUES(?,?,?,?,?,?,?,'keep','imported',?,?,?,?) ON CONFLICT(service,area,name) DO UPDATE SET bytes=bytes+excluded.bytes,reserved=reserved+excluded.reserved");
    for(const i of db.prepare('SELECT id,root,rel,kind,run,bytes,reserved,created,finished FROM items').iterate()){
      const r=roots.get(i.root);
      let service=serviceKey(r.dir),rel=i.rel.replaceAll('\\','/');
      const player=/^players\/([A-Za-z0-9_]{1,16})\/(.+)$/.exec(rel);
      if(player&&r.type==='runtime'){
        service=register(r,path.join(r.dir,'players',player[1]));
        rel=player[2];
      }
      const parts=/^(client\/screenshots\/captures|reports|backups|client\/downloads)\/([^/]+)/.exec(rel);
      const area=parts?parts[1].split('/').at(-1):'archive';
      const name=parts?parts[2]:i.id;
      put.run(i.id,service,area,name,i.kind,i.run,r.volume,i.bytes,i.reserved,i.created,i.finished);
    }
    const delta=db.prepare('SELECT (SELECT coalesce(sum(bytes+reserved),0) FROM items)-(SELECT coalesce(sum(bytes+reserved),0) FROM objects) n').get();
    if(delta.n!==0)throw Error('Historical storage totals differ');
  };
}

// An upstream lab or standalone 0.8 installation may already have its own
// index. Import only the exact binding on first use, leaving that file intact.
export function importLabService(db,ctx,DatabaseSync){
  const source=new DatabaseSync(ctx.previous,{readOnly:true});
  try{
    source.exec('PRAGMA trusted_schema=OFF; BEGIN');
    if(source.prepare('PRAGMA user_version').get().user_version!==0||
       source.prepare('SELECT version FROM lab_meta').get()?.version!==1)throw Error('Unsupported per-directory storage index');
    const old=source.prepare('SELECT * FROM services WHERE runtime=?').get(ctx.runtime);
    if(!old)return;
    if(old.owner!==ctx.owner||old.dirs!==JSON.stringify(ctx.dirs))throw Error('Per-directory storage ownership mismatch');
    const put=db.prepare(`INSERT INTO objects(id,service,area,name,kind,run,volume,retention,state,bytes,reserved,created,finished)
      VALUES(?,?,?,?,?,?,?,'keep','imported',?,?,?,?) ON CONFLICT(service,area,name) DO UPDATE SET
      bytes=max(bytes,excluded.bytes),reserved=max(reserved,excluded.reserved)`);
    for(const r of source.prepare("SELECT * FROM objects WHERE service=? AND state!='legacy'").iterate(old.service)){
      if(!Object.hasOwn(ctx.dirs,r.area)||!r.name||r.name==='.'||r.name==='..'||/[\\/:]/.test(r.name)||
        !Number.isSafeInteger(r.bytes)||r.bytes<0||!Number.isSafeInteger(r.reserved)||r.reserved<0)
        throw Error('Invalid historical storage entry');
      put.run(r.id,ctx.service,r.area,r.name,r.kind,r.run,r.volume,r.bytes,r.reserved,r.created,r.finished);
    }
  }finally{source.close();}
}

function upgradeLab(db,serviceKey){
  if(db.prepare('SELECT version FROM lab_meta').get()?.version!==1)throw Error('Unsupported lab storage schema');
  db.exec('ALTER TABLE services ADD COLUMN binding TEXT; ALTER TABLE services ADD COLUMN server TEXT; ALTER TABLE services ADD COLUMN environment TEXT; DELETE FROM plans; PRAGMA defer_foreign_keys=ON');
  for(const {runtime,service} of db.prepare('SELECT runtime,service FROM services').all()){
    const id=serviceKey(runtime);
    db.prepare('UPDATE services SET service=?,binding=? WHERE service=?').run(id,service,service);
    for(const table of ['objects','physical','launching','audit'])
      db.prepare('UPDATE '+table+' SET service=? WHERE service=?').run(id,service);
  }
}

// Back up only when changing an existing schema. Recheck the version under
// the write lock so concurrent clients can never import the same rows twice.
export function migrate(db,file,schema,options){
  const version=()=>db.prepare('PRAGMA user_version').get().user_version;
  const has=name=>db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
  const initial=version();
  if(initial===1||initial===2||initial===0&&has('lab_meta'))
    db.prepare('VACUUM INTO ?').run(file+'.v'+initial+'-'+randomUUID()+'.bak');
  db.exec('BEGIN IMMEDIATE');
  const v=version();
  if(v===3)return;
  let transfer;
  if(v===1||v===2)transfer=importRoots(db,v,options);
  else if(v===0&&has('lab_meta'))upgradeLab(db,options.serviceKey);
  else if(v!==0||db.prepare("SELECT 1 FROM sqlite_master WHERE type='table'").get())throw Error('Unexpected storage index version or schema');
  db.exec(schema);
  db.exec('CREATE TABLE IF NOT EXISTS meta(node TEXT NOT NULL)');
  if(!db.prepare('SELECT node FROM meta').get())db.prepare('INSERT INTO meta VALUES(?)').run(randomUUID());
  transfer?.();
  if(db.prepare('PRAGMA foreign_key_check').get())throw Error('Storage reference check failed');
  db.exec('COMMIT; BEGIN IMMEDIATE');
}

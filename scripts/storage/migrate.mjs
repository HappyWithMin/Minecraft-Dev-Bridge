import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';

// Keep the old rows and their refs intact. A frame-by-frame inventory becomes
// one protected batch in the new ledger. Never reuse old deletion tickets.
function importRoots(db,version,{serviceKey,detectProject}){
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
  const add=db.prepare("INSERT INTO services(service,project,owner,runtime,dirs,binding,server,environment,legacyRoot) VALUES(?,?,?,?,'{}',?,?,?,?)");
  const services=new Map();
  function register(r,runtime){
    const id=serviceKey(runtime);
    if(!services.has(id)){
      add.run(id,r.project,runtime,runtime,r.service,r.server,r.environment,r.id);
      services.set(id,r.project);
    }else if(services.get(id)!==r.project)throw Error('Conflicting historical player ownership');
    return id;
  }
  for(const r of roots.values())register(r,r.dir);
  const pinned=new Set(db.prepare('SELECT DISTINCT item FROM refs').all().map(r=>r.item));
  const put=db.prepare("INSERT INTO objects(id,service,area,name,kind,run,volume,retention,state,bytes,reserved,created,finished,released,signature,meta) "+
    "VALUES(?,?,?,?,?,?,?,?,'imported',?,?,?,?,?,?,?) ON CONFLICT(service,area,name) DO UPDATE SET bytes=bytes+excluded.bytes,reserved=reserved+excluded.reserved,retention='keep',signature=NULL,meta=NULL");
  for(const i of db.prepare('SELECT * FROM items').iterate()){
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
    // A v2 temporary batch must also pass the original signature check on explicit refresh.
    const temp=r.type==='runtime'&&i.provider==='capture'&&i.retention==='temp'&&i.state==='ready'&&
      !pinned.has(i.id)&&i.id===name&&rel==='client/screenshots/captures/'+name&&
      i.finished!=null&&!i.reserved&&/^[a-f0-9]{64}$/.test(i.signature);
    put.run(i.id,service,area,name,i.kind,i.run,r.volume,temp?'temp':'keep',i.bytes,i.reserved,i.created,i.finished,
      i.released??null,temp?i.signature:null,temp?'v2':null);
  }
  const delta=db.prepare('SELECT (SELECT coalesce(sum(bytes+reserved),0) FROM items)-(SELECT coalesce(sum(bytes+reserved),0) FROM objects) n').get();
  if(delta.n!==0)throw Error('Historical storage totals differ');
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

function copyHistory(db){
  // Only immutable history is copied. No old cleanup plan or launch lock is valid in a new session.
  db.exec(`CREATE TABLE roots AS SELECT * FROM previous.roots;
    CREATE TABLE items AS SELECT * FROM previous.items;
    CREATE TABLE refs AS SELECT * FROM previous.refs;
    CREATE UNIQUE INDEX history_roots ON roots(id);
    CREATE UNIQUE INDEX history_items ON items(id);
    CREATE INDEX history_refs ON refs(item);`);
}

function copyUnified(db,version,serviceKey){
  if(db.prepare('SELECT version FROM previous.lab_meta').get()?.version!==1)throw Error('Unsupported lab storage schema');
  if(version===3){
    db.exec(`INSERT INTO services(service,project,owner,runtime,dirs,lastScan,binding,server,environment)
      SELECT service,project,owner,runtime,dirs,lastScan,binding,server,environment FROM previous.services;
      INSERT INTO shared_files SELECT * FROM previous.shared_files;`);
    if(db.prepare("SELECT 1 FROM previous.sqlite_master WHERE type='table' AND name='roots'").get()){
      copyHistory(db);
      db.exec("UPDATE services SET legacyRoot=(SELECT id FROM roots WHERE dir=services.runtime)");
    }
  }else{
    db.exec(`INSERT INTO services(service,project,owner,runtime,dirs,lastScan,binding)
      SELECT service,project,owner,runtime,dirs,lastScan,service FROM previous.services`);
  }
  db.exec(`INSERT INTO objects SELECT * FROM previous.objects;
    INSERT INTO physical SELECT * FROM previous.physical;
    INSERT INTO audit SELECT * FROM previous.audit;`);
  if(version===0){
    db.exec('PRAGMA defer_foreign_keys=ON');
    for(const {runtime,service} of db.prepare('SELECT runtime,service FROM services').all()){
      const id=serviceKey(runtime);
      for(const table of ['services','objects','physical','audit'])
        db.prepare('UPDATE '+table+' SET service=? WHERE service=?').run(id,service);
    }
  }
}

// Bootstrap a separate index in one transaction. Only the first writer imports.
// The original remains usable for rollback, even when the import fails partway.
export function migrate(db,source,schema,options){
  db.exec('BEGIN IMMEDIATE');
  const active=db.prepare('PRAGMA user_version').get().user_version;
  if(active===3)return;
  if(active!==0||db.prepare("SELECT 1 FROM sqlite_master WHERE type='table'").get())throw Error('Unexpected storage index version or schema');
  db.exec(schema);
  let node;
  if(options.stat(source)){
    for(const suffix of ['','-wal','-shm','-journal'])if(options.stat(source+suffix))options.regular(source+suffix);
    db.prepare('ATTACH DATABASE ? AS previous').run(pathToFileURL(source).href+'?mode=ro');
    const version=db.prepare('PRAGMA previous.user_version').get().user_version;
    const has=name=>db.prepare("SELECT 1 FROM previous.sqlite_master WHERE type='table' AND name=?").get(name);
    if(version===1||version===2){
      copyHistory(db);
      importRoots(db,version,options);
    }else if((version===3||version===0)&&has('lab_meta')){
      copyUnified(db,version,options.serviceKey);
    }else if(version!==0||db.prepare("SELECT 1 FROM previous.sqlite_master WHERE type='table'").get()){
      throw Error('Unexpected previous storage index version or schema');
    }
    if(has('meta'))node=db.prepare('SELECT node FROM previous.meta').get()?.node;
  }
  db.exec('CREATE TABLE meta(node TEXT NOT NULL)');
  db.prepare('INSERT INTO meta VALUES(?)').run(node??randomUUID());
  if(db.prepare('PRAGMA main.foreign_key_check').get())throw Error('Storage reference check failed');
  db.exec('COMMIT');
  if(db.prepare('PRAGMA database_list').all().some(row=>row.name==='previous'))db.exec('DETACH DATABASE previous');
  db.exec('BEGIN IMMEDIATE');
}

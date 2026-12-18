import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {admin} from './storage/admin.mjs';
export {admin,discover,merge} from './storage/admin.mjs';
export {accountSummary as snapshot} from './storage/catalog.mjs';
import {labHome,labInstance,projectKey} from './testlab.mjs';
import {readJson} from './local-path.mjs';
import {layout,assertDir,stat,regular,storageHome} from './storage/db.mjs';
import {refresh,overall,accountSummary} from './storage/catalog.mjs';
import {syncShared} from './storage/shared.mjs';
import {planCleanup,executeCleanup} from './storage/cleanup.mjs';
import {reconcile} from './storage/ledger.mjs';

function main(argv){
  const [action,...args]=argv;
  if(!['init','sync','summary','prune'].includes(action))return console.log(JSON.stringify(admin(argv)));
  let project=null,days=0,apply=false,detail=false;
  for(let i=0;i<args.length;i++){
    if(args[i]==='--project'&&args[i+1])project=projectKey(path.resolve(args[++i]));
    else if(args[i]==='--apply'&&action==='prune')apply=true;
    else if(args[i]==='--days'&&args[i+1])days=Number(args[++i]);
    else if(args[i]==='--detail')detail=true;
    else throw Error('Unknown storage option: '+args[i]);
  }
  if(!Number.isFinite(days)||days<0)throw Error('Invalid retention days');
  const home=labHome(),storage=storageHome();
  if(action==='init'){
    assertDir(storage,true);
    const file=path.join(storage,'policy.json');
    if(!stat(file))fs.writeFileSync(file,'{"version":1}\n',{flag:'wx'});
  }
  if(!project&&(action==='summary'||!home&&action==='init')){
    console.log(JSON.stringify({action,...accountSummary(detail)}));
    return;
  }
  if(!home)throw Error('Shared lab not configured');
  assertDir(home);assertDir(path.join(home,'instances'));assertDir(path.join(home,'evidence'));
  if(!regular(path.join(home,'lab.json'))||readJson(path.join(home,'lab.json')).schema!==1)throw Error('Invalid lab');
  const result={action,services:0,skipped:0,files:0,rehashed:0,expired:0,removed:0,bytes:0};
  const rows=[];
  if(action==='init'||action==='sync')result.sharedFiles=syncShared(home);
  let first;
  for(const d of fs.readdirSync(path.join(home,'instances'),{withFileTypes:true})){
    if(!d.isDirectory())continue;
    const base=path.join(home,'instances',d.name),owner=path.join(base,'instance.json');
    try{
      if(!stat(owner)){result.skipped++;continue;}
      regular(owner);
      const r=readJson(owner);
      if(project&&projectKey(r.project)!==project)continue;
      const inst=labInstance(r.project);
      if(inst.dir!==base||!inst.record)throw Error('Unverified ownership');
      const binding=path.join(inst.bridge,'config.json');
      if(!stat(inst.bridge)||!stat(binding)){result.skipped++;continue;}
      assertDir(inst.bridge);regular(binding);
      const c=readJson(binding);
      if(c.runtimeDir!==inst.bridge||c.captureDir!==inst.evidence||c.serverDir!==inst.server||projectKey(c.projectRoot)!==projectKey(r.project))
        throw Error('Binding mismatch');
      const ctx=layout(c);
      if(!ctx.shared)throw Error('Unexpected storage root');
      if(action==='sync'||action==='init'){
        const scan=refresh(ctx);result.files+=scan.files;result.rehashed+=scan.rehashed;
        if(scan.skipped)result.skippedFiles=(result.skippedFiles||0)+scan.skipped;
        if(detail)rows.push({name:d.name,project:ctx.project,service:ctx.service,...scan});
      }else if(action==='prune'){
        if(!fs.existsSync(r.project)) {result.skipped++;continue;}
        const plan=planCleanup(c,{limit:200,minAgeMs:days*86400000,previewOnly:!apply});
        result.expired+=plan.entries.length;
        if(apply&&plan.planId){
          const done=executeCleanup(c,plan.planId);
          result.removed+=done.deleted;result.bytes+=done.deletedBytes;
        }else result.bytes+=plan.estimatedBytes;
      }else {
        reconcile(ctx);
        if(detail)rows.push({name:d.name,project:ctx.project,service:ctx.service});
      }
      first??=ctx;result.services++;
    }catch(e){
      (result.errors??=[]).push({name:d.name,reason:e.bridgeCode??e.code??e.message.slice(0,160)});
    }
  }
  if(first)result.totals=overall(first,!!project);
  else if(project&&!result.errors)throw Error('Project has no registered bridge binding');
  if(detail)result.rows=rows;
  if(result.errors?.length)process.exitCode=1;
  console.log(JSON.stringify(result));
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)
try{main(process.argv.slice(2));}catch(e){console.error(e.message);process.exitCode=1;}

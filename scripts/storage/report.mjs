import fs from 'node:fs';
import path from 'node:path';
import {layout,regular,identity,stat,stamp,store} from './db.mjs';
import {reserve,abandon,budget} from './ledger.mjs';
import {diagnostic} from '../diagnostics.mjs';

const minimum=64*1024;

// Results (e.g. chat, logs, movement traces) are variable length. Reserve a
// bounded receipt before any action and extend the reservation atomically.
function extend(ctx,ticket,bytes){
  if(bytes<=ticket.reserved)return true;
  return store(ctx,db=>{
    if(bytes-ticket.reserved>budget(db,ctx,ctx.dirs.reports,'bridge').available)return false;
    const result=db.prepare("UPDATE objects SET reserved=? WHERE id=? AND state='pending' AND reserved=?")
      .run(bytes,ticket.id,ticket.reserved);
    if(!result.changes)throw Error('Report reservation lost');
    return true;
  });
}

function receipt(report){
  const {name,tool,passed,startedAt,finishedAt,failedStep,failure,ticks}=report;
  return JSON.stringify({name,tool,passed,startedAt,finishedAt,failedStep,ticks,
    reportTruncated:true,reportWarning:'STORAGE_LIMIT',
    failure:failure&&{code:String(failure.code).slice(0,100),message:String(failure.message).slice(0,512)},
    steps:report.steps?.map(({step,elapsedMs,player})=>({tool:step.tool??(step.assert?'assert':step.waitFor?'waitFor':'waitMs'),elapsedMs,player})),
    captures:report.captures?.map(c=>({id:c.id,savedFrames:c.savedFrames}))});
}

export async function withReport(c,file,kind,run){
  const ctx=layout(c),name=path.basename(file);
  if(path.join(ctx.dirs.reports,name)!==file)throw Error('Storage path mismatch');
  const ticket=reserve(ctx,'reports',name,kind,minimum);
  let fd,created,report;
  try{
    // Test writability and claim the exact name before dispatch. No DB lock spans the action.
    fd=fs.openSync(file,'wx');
    created=identity(fs.fstatSync(fd,{bigint:true}));
    report=await run();
    let data=JSON.stringify(report,null,kind==='scenario'?2:0);
    if(!extend(ctx,ticket,Buffer.byteLength(data))){
      data=receipt(report);
      if(Buffer.byteLength(data)>minimum)throw Error('Report receipt too large');
      report={...report,reportTruncated:true,reportWarning:'STORAGE_LIMIT'};
    }
    fs.writeFileSync(fd,data);
    fs.closeSync(fd);fd=undefined;
    const s=regular(file);
    if(identity(s)!==created||Number(s.size)!==Buffer.byteLength(data))throw Error('Report changed during save');
    store(ctx,db=>{
      const result=db.prepare("UPDATE objects SET state='ready',reserved=0,bytes=?,finished=?,signature=? WHERE id=? AND state='pending'")
        .run(Number(s.size),Date.now(),stamp(s),ticket.id);
      if(!result.changes)throw Error('Report reservation lost');
    });
    return {...report,reportPath:file};
  }catch(e){
    if(fd!==undefined)try{fs.closeSync(fd);}catch{}
    try{
      if(created){
        const s=stat(file);
        if(s&&identity(s)===created&&s.size===0n)fs.unlinkSync(file);
        abandon(ctx,ticket);
      }else store(ctx,db=>db.prepare("DELETE FROM objects WHERE id=? AND state='pending'").run(ticket.id));
    }catch{/* Preserve an uncertain reservation for reconciliation. */}
    if(!report)throw e;
    // A failed filesystem write after dispatch must not mask the command result.
    return {...report,reportPath:undefined,reportError:diagnostic(e),reportWarning:'REPORT_WRITE_FAILED'};
  }
}

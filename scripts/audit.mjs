import fs from 'node:fs';
import path from 'node:path';
import {gunzipSync} from 'node:zlib';
import {commandIssue} from './commands.mjs';
import {logGroup} from './diagnostics.mjs';

// Read only this binding. Skip links, partial files and oversized records, and expose coverage limits.
export function audit(c,days,now=Date.now()) {
  const since=now-days*86400000;
  const logs={files:0,groups:{},affected:{},devices:{},backends:{}}, reports={scenarios:0,movements:0,failed:0,failures:{},commands:0,rejections:0,passedDespiteRejection:0,examples:[]};
  const captures={count:0,states:{},missedRenderSlots:0,backpressureDrops:0,writeFailures:0};
  const coverage={skipped:0,limited:0,bytes:0};
  const inc=(obj,key,n=1)=>{obj[key]=(obj[key]??0)+n;};
  function read(dir,pattern,max,visit,manifest=false) {
    if(!fs.existsSync(dir))return;
    if(fs.realpathSync(dir)!==path.resolve(dir)){coverage.skipped++;return;}
    const files=[];
    for(const entry of fs.readdirSync(dir,{withFileTypes:true})) {
      if(!pattern.test(entry.name))continue;
      if(entry.isSymbolicLink()){coverage.skipped++;continue;}
      if(manifest?!entry.isDirectory():!entry.isFile())continue;
      try {
        const f=path.join(dir,entry.name,...(manifest?['manifest.json']:[])),s=fs.lstatSync(f);
        if(s.mtimeMs<since||s.mtimeMs>now)continue;
        if(!s.isFile()||s.nlink!==1||s.size>2*1024**2){coverage.skipped++;continue;}
        files.push({f,mtime:s.mtimeMs,name:entry.name,size:s.size});
      } catch {coverage.skipped++;}
    }
    coverage.limited+=Math.max(0,files.length-max);
    for(const {f,name,size} of files.sort((a,b)=>b.mtime-a.mtime).slice(0,max)) {
      if(coverage.bytes+size>32*1024**2){coverage.limited++;continue;}
      try {
        const bytes=fs.readFileSync(f);
        const raw=f.endsWith('.gz')?gunzipSync(bytes,{maxOutputLength:4*1024**2}):bytes;
        coverage.bytes+=raw.length;
        visit(raw.toString('utf8'),name);
      } catch {coverage.skipped++;}
    }
  }
  read(path.join(c.runtimeDir,'client','logs'),/^(?:latest\.log|\d{4}-\d{2}-\d{2}-\d+\.log\.gz)$/,80,text=>{
    const seen=new Set();
    for(const line of text.split(/\r?\n/)) {
      if(line.includes('[CHAT]')) {
        if(logGroup(line)==='command'){inc(logs.groups,'command');seen.add('command');}
        continue;
      }
      // Inventory lists can mention both adapters. Only the selected device line is evidence.
      if(!seen.has('device')&&/\]: Using graphics device: /.test(line)){
        inc(logs.devices,/\bRTX\s*\d/i.test(line)?'rtx':/Intel/i.test(line)?'intel':/NVIDIA/i.test(line)?'nvidia':/AMD|Radeon/i.test(line)?'amd':'other');
        seen.add('device');
      }
      if(!seen.has('backend')&&/\]: Using graphics backend /.test(line)){
        inc(logs.backends,/\bVulkan\b/i.test(line)?'vulkan':/OpenGL/i.test(line)?'opengl':'other');
        seen.add('backend');
      }
      const key=logGroup(line);
      if(key==='other')continue;
      inc(logs.groups,key);seen.add(key);
    }
    for(const key of seen)if(key!=='device'&&key!=='backend')inc(logs.affected,key);
    logs.files++;
  });
  read(c.reportDir??path.join(c.runtimeDir,'reports'),/^\d{8}-\d{6}-(scenario|motion)-.*\.json$/,256,(text,name)=>{
    const r=JSON.parse(text);
    if(typeof r.passed!=='boolean')throw Error('Invalid report');
    const movement=name.slice(16).startsWith('motion-');
    if(movement)reports.movements++;else reports.scenarios++;
    const failure=r.failure?.code??(r.stopError?'CLEANUP':r.captureError?'CAPTURE':/RCON timeout/.test(r.error)?'RCON_TIMEOUT':'OTHER');
    if(!r.passed) {
      reports.failed++;
      inc(reports.failures,/^[A-Z_]{1,48}$/.test(failure)?failure:'OTHER');
    }
    let suspect=false;
    if(['mc_server_command','mc_client_command'].includes(r.failedStepInput?.tool)){
      reports.commands++;
      if(['COMMAND_RESOURCE','COMMAND_SYNTAX','COMMAND_PERMISSION'].includes(failure))reports.rejections++;
    }
    for(const {step,result} of r.steps??[]) {
      if(!['mc_server_command','mc_client_command'].includes(step?.tool))continue;
      reports.commands++;
      if(typeof result?.output==='string'&&commandIssue(result.output)){
        reports.rejections++;
        if(!step.args?.allowError)suspect=true;
      }
    }
    if(suspect&&r.passed){
      reports.passedDespiteRejection++;
      if(reports.examples.length<5)reports.examples.push(name);
    }
  });
  read(path.join(c.captureDir??path.join(c.runtimeDir,'client','screenshots'),'captures'),/^[a-zA-Z0-9_-]+$/,512,text=>{
    const r=JSON.parse(text);
    captures.count++;inc(captures.states,/^[a-z]+$/.test(r.state)?r.state:'other');
    for(const key of ['missedRenderSlots','backpressureDrops','writeFailures'])
      if(Number.isSafeInteger(r[key])&&r[key]>0)captures[key]+=r[key];
  },true);
  return {since:new Date(since).toISOString(),until:new Date(now).toISOString(),logs,reports,captures,coverage};
}

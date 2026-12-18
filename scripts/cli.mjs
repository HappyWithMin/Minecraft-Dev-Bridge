import fs from 'node:fs';
import { execute } from './tools.mjs';
import {diagnostic,fault} from './diagnostics.mjs';
const [name,json='{}',...extra]=process.argv.slice(2);
try {
  if(extra.length)throw fault('INVALID_JSON','Unexpected arguments after JSON','PowerShell 请使用 @文件 或 - 从标准输入读取 JSON。');
  let source=json;
  if(json==='-'||json.startsWith('@')) {
    const buffer=fs.readFileSync(json==='-'?0:json.slice(1));
    if(buffer.length>1024*1024)throw fault('INVALID_JSON','Maximum input size 1 MiB');
    source=buffer.toString(buffer[0]===255&&buffer[1]===254?'utf16le':'utf8');
  }
  let args;
  try { args=JSON.parse(source.replace(/^\uFEFF/,'')); }
  catch(e) {throw fault('INVALID_JSON','JSON parse error '+(e.message.match(/at position \d+(?: \(line \d+ column \d+\))?/)?.[0]??''),'使用 UTF-8 JSON 文件或标准输入，Windows 路径可用正斜杠。');}
  const result=await execute(name,args);console.log(JSON.stringify(result,null,2));
  if(result.passed===false)process.exitCode=1;
}catch(e){console.error(JSON.stringify({ok:false,error:diagnostic(e)}));process.exitCode=1;}

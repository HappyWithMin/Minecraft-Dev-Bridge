import {setTimeout as delay} from 'node:timers/promises';
import {fault,redact} from './diagnostics.mjs';

export function normalizeCommand(raw,client=false) {
  // Remove exactly one optional command prefix. Preserve WorldEdit's second slash.
  const command=raw.trim().replace(/^\//,'');
  const max=client?2048:4096;
  if(!command.trim()||/^\s|[\r\n\0]/.test(command)||/[\r\n\0]/.test(raw)||!command.isWellFormed()||command.length>max)
    throw fault('INVALID_ARGUMENT','A single nonempty command up to '+max+' characters is required','只传一行命令，去掉多余的斜杠和空格。');
  return command;
}

export function commandIssue(value) {
  const text=value.replace(/§[0-9a-fk-or]/gi,'').replace(/\x1b\[[0-9;]*m/g,'').trim();
  if(/<--\[(?:HERE|此处)\]|^(?:Unknown or incomplete command|Unknown command[.: ]|Incorrect argument for command|未知或不完整的命令|未知的命令|命令参数不正确|Expected .+ at position \d+|Incomplete \(expected \d+ coordinates\))/im.test(text))
    return 'COMMAND_SYNTAX';
  if(/^(?:Unknown (?:data pack|function|item|block|entity type|resource|scoreboard objective|objective|registry key)\b|No such function\b|未知的?(?:数据包|函数|物品|方块|实体类型)|找不到(?:函数|数据包))/im.test(text))
    return 'COMMAND_RESOURCE';
  if(/^(?:You do not have permission|You don't have permission|I'm sorry, but you do not have permission|你没有(?:执行|使用).{0,20}权限)/im.test(text))
    return 'COMMAND_PERMISSION';
  return null;
}
export function checkOutput(output,{expect,allowError=false}={}) {
  const issue=commandIssue(output);
  const preview=redact(output).slice(0,600);
  if(issue&&!allowError)throw fault(issue,'Command rejected: '+preview,
    '核对语法、权限或资源注册。测试预期拒绝时用 allowError 和 expect。',{output:preview});
  if(expect!==undefined&&!output.includes(expect))throw fault('COMMAND_EXPECTATION','Command output did not contain the expected text',
    '核对回执语言与期望文本，未命中不代表命令未执行。',{output:preview});
  return {output:redact(output),outcome:issue?'rejected':expect!==undefined?'matched':output.trim()?'response':'empty',...(issue?{issue}:{})};
}

// Only messages after send, from the same client session. System feedback is not an RPC receipt.
export async function clientCommand(call,args,cancelled) {
  const {command,expect,allowError,timeoutMs=expect?2500:350}=args;
  const sent=await call('command',{command});
  if(timeoutMs===0||!Number.isInteger(sent.cursor)) {
    if(expect!==undefined)throw fault('FEEDBACK_UNAVAILABLE','Missing client feedback cursor','重新启动新版桥接客户端，不要重复发送已执行的操作。');
    return {...sent,outcome:'sent'};
  }
  const end=Date.now()+timeoutMs;
  let output='',cursor=sent.cursor;
  do {
    if(cancelled())throw fault('CANCELLED','Command feedback cancelled');
    await delay(Math.min(65,Math.max(1,Math.floor((end-Date.now())/2))));
    if(cancelled())throw fault('CANCELLED','Command feedback cancelled');
    const left=end-Date.now();
    if(left<=0)break;
    let state;
    try{state=await call('feedback',{cursor,session:sent.session},left);}
    catch(e){if(e.name==='TimeoutError'||e.bridgeCode==='TIMEOUT')break;throw e;}
    if(cancelled())throw fault('CANCELLED','Command feedback cancelled');
    if(Date.now()>=end)break;
    if(state.lost)throw fault('FEEDBACK_LOST','Too many messages to verify command outcome');
    cursor=state.cursor;
    if(state.messages.length) {
      output=(output+state.messages.join('\n')+'\n').slice(-8192);
      if((commandIssue(output)&&!allowError)||(expect!==undefined&&output.includes(expect)))break;
    }
  }while(Date.now()<end);
  return {ok:true,tick:sent.tick,...checkOutput(output.trimEnd(),args),...(!output?{outcome:'sent'}:{})};
}

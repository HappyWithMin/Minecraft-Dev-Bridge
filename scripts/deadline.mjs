import {AsyncLocalStorage} from 'node:async_hooks';
import {fault} from './diagnostics.mjs';

// Concurrent scenarios and standalone tools must never inherit one another's deadlines.
const deadlines=new AsyncLocalStorage();
export const withDeadline=(end,work)=>deadlines.run(end,work);
export function remaining(timeout=Infinity){
  const end=deadlines.getStore();
  if(end===undefined)return timeout;
  const left=end-Date.now();
  if(left<=0)throw fault('SCENARIO_TIMEOUT','Scenario deadline reached','检查已执行步骤及实际状态，避免重复发送命令。');
  return Math.min(left,timeout);
}

import path from 'node:path';

// Children inherit the disposable ledger, including concurrent writers.
export function isolateStorage(t,root){
  const old=process.env.MCBRIDGE_STORAGE_DIR;
  process.env.MCBRIDGE_STORAGE_DIR=path.join(root,'storage');
  t.after(()=>{
    if(old===undefined)delete process.env.MCBRIDGE_STORAGE_DIR;
    else process.env.MCBRIDGE_STORAGE_DIR=old;
  });
}

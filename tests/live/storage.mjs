import fs from 'node:fs';
import {check, t, sleep, status} from './harness.mjs';

export default async function storage() {
  const before=await status();
  const shot=await t('mc_screenshot',{width:800,height:450,retention:'temp'});
  check('single image is booked as a temporary capture',shot.storage?.state==='ready'&&shot.storage.bytes>0&&shot.storage.retention==='temp',JSON.stringify(shot.storage));
  const kept=await t('mc_capture_retain',{id:shot.captureId,action:'keep'});
  check('screenshot can be pinned',kept.retention==='keep');
  const session=await t('mc_capture_start',{width:800,height:450,fps:6,durationMs:1200,retention:'temp'});
  let last;
  for(let i=0;i<100;i++){
    last=await t('mc_capture_status',{id:session.id});
    if(last.terminal)break;
    await sleep(150);
  }
  check('live batch settled and preview available',last.storage?.state==='ready'&&last.savedFrames>0&&fs.existsSync(last.viewerPath),last.error);
  const released=await t('mc_capture_retain',{id:session.id,action:'release'});
  check('release retains the files through grace period',released.eligibleAt>=Date.now()&&fs.existsSync(last.manifestPath));
  const usage=await t('mc_storage_status',{rootId:shot.storage.rootId,refresh:true});
  check('sizes accounted without any outstanding reservation',usage.totals.reservedBytes===0&&usage.totals.protectedBytes>=shot.storage.bytes&&usage.totals.temporaryBytes>=last.storage.bytes);
  const after=await status();
  check('game is still hidden and connected after captures',before.hidden&&after.hidden&&after.connected&&!after.focused);
  await t('mc_stop');
}

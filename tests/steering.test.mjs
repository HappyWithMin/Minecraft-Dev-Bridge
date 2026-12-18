import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import {spawnSync} from 'node:child_process';
import {config} from '../scripts/paths.mjs';
import {removeTree} from '../scripts/copy-tree.mjs';
import {evidenceStamp,evidenceZone} from '../scripts/testlab.mjs';

test('steering predicts jump phases, resolves local keys, brakes and coasts on the measured route',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'bridge-steer-'));
  const run=(cmd,...args)=>{
    const p=spawnSync(path.join(config().javaHome,'bin',cmd),args,{encoding:'utf8',windowsHide:true});
    assert.equal(p.status,0,p.stderr);
  };
  try {
    run('javac','-encoding','UTF-8','-d',dir,'src/main/java/local/mcbridge/Steering.java','tests/SteeringTest.java');
    run('java','-cp',dir,'local.mcbridge.SteeringTest');
  }finally{assert.equal(path.dirname(dir),os.tmpdir());removeTree(dir);}
});
test('lab report timestamp and Java screenshot convention agree across midnight',()=>{
  const stamp=evidenceStamp(new Date('2026-12-13T17:23:38.056Z'));
  assert.match(stamp,/^\d{8}-\d{6}$/);
  if(evidenceZone==='Asia/Shanghai')assert.equal(stamp,'20261214-012338');
});

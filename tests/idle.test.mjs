import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {config,root} from '../scripts/paths.mjs';
import {removeTree} from '../scripts/copy-tree.mjs';

test('idle timeout respects recent activity, active capture and disabled mode',()=>{
  const c=config(), dir=fs.mkdtempSync(path.join(os.tmpdir(),'mcbridge-idle-test-'));
  const run=(name,args)=>{const p=spawnSync(path.join(c.javaHome,'bin',name+'.exe'),args,{encoding:'utf8',windowsHide:true});assert.equal(p.status,0,p.stderr||p.stdout);};
  try {
    run('javac',['-encoding','UTF-8','-d',dir,path.join(root,'src/main/java/local/mcbridge/IdleDeadline.java'),path.join(root,'tests/IdleDeadlineTest.java')]);
    run('java',['-cp',dir,'local.mcbridge.IdleDeadlineTest']);
  } finally {
    assert.equal(path.dirname(dir),os.tmpdir());assert.ok(path.basename(dir).startsWith('mcbridge-idle-test-'));removeTree(dir);
  }
});

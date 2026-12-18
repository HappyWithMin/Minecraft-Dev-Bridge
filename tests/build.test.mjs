import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {migrationTarget,bridgeArtifact} from '../scripts/versions.mjs';
import {config,root} from '../scripts/paths.mjs';
import {removeTree} from '../scripts/copy-tree.mjs';

test('a failed bridge build removes its own intermediates and preserves the last jar', () => {
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'mcbridge-build-test-'));
  const jar=bridgeArtifact(migrationTarget);
  const hash=()=>fs.existsSync(jar) ? crypto.createHash('sha256').update(fs.readFileSync(jar)).digest('hex') : null;
  const previous=hash();
  try {
    const c={...config(),javaHome:path.join(temp,'missing-java'),tempDir:temp};
    const file=path.join(temp,'config.json');fs.writeFileSync(file,JSON.stringify(c));
    const result=spawnSync(process.execPath,[path.join(root,'scripts','build.mjs')],{
      cwd:root,env:{...process.env,MCBRIDGE_CONFIG:file},encoding:'utf8',windowsHide:true});
    assert.notEqual(result.status,0);
    assert.match(result.stderr,/javac failed/);
    assert.equal(hash(),previous);
    assert.equal(fs.readdirSync(temp).filter(name=>name.startsWith('bridge-build-')).length,0);
  } finally {
    assert.equal(path.dirname(temp),os.tmpdir());assert.ok(path.basename(temp).startsWith('mcbridge-build-test-'));
    removeTree(temp);
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {copyTree,removeTree} from '../scripts/copy-tree.mjs';

test('copies nested files through Chinese paths without recursive cpSync', () => {
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'mcbridge-copy-test-'));
  try {
    const source=path.join(temp,'中文源','素材');
    const output=path.join(temp,'中文目标');
    fs.mkdirSync(source,{recursive:true});
    fs.writeFileSync(path.join(source,'内容.txt'),'验证 UTF-8');
    copyTree(path.dirname(source),output);
    assert.equal(fs.readFileSync(path.join(output,'素材','内容.txt'),'utf8'),'验证 UTF-8');
  } finally {
    assert.equal(path.dirname(temp),os.tmpdir());assert.ok(path.basename(temp).startsWith('mcbridge-copy-test-'));
    removeTree(temp);
    assert.equal(fs.existsSync(temp),false);
  }
});

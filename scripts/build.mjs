import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { config, root, libraries } from './paths.mjs';
import crypto from 'node:crypto';
import { chooseProfile, sourceHash, bridgeArtifact } from './versions.mjs';
import { copyTree, removeTree } from './copy-tree.mjs';
const stdin = process.argv.includes('--config-stdin');
const c = stdin ? JSON.parse(fs.readFileSync(0,'utf8')) : config();
const requested=process.argv.slice(2);
const profiles=stdin?[c.version]:requested.length?requested:[undefined];
for(const profile of profiles)await build(profile);

async function build(profile){
  const selected = chooseProfile(c, undefined, profile);
  const { jars } = libraries({...c,version:selected.name});
  const artifact = bridgeArtifact(selected.game);
  const fingerprint = sourceHash();
  const tempRoot = c.tempDir ?? (c.projectRoot ? path.join(c.projectRoot, '.tmp', 'minecraft-validation') : path.join(root, '.tmp'));
  fs.mkdirSync(tempRoot, {recursive:true});
  const work = fs.mkdtempSync(path.join(fs.realpathSync(tempRoot), 'bridge-build-'));
  async function publish(source,target) {
    for(let attempt=0;;attempt++){
      try {fs.renameSync(source,target);return;}
      catch(e){
        if(process.platform!=='win32'||!['EPERM','EBUSY','EACCES'].includes(e.code)||attempt>=5)throw e;
        await delay(60*2**attempt);
      }
    }
  }
  function run(exe,args) {
    const javaArgs=process.platform==='win32'?['-J-Dstdout.encoding=UTF-8','-J-Dstderr.encoding=UTF-8',...args]:args;
    const p=spawnSync(path.join(c.javaHome,'bin',exe+'.exe'),javaArgs,{stdio:'inherit',windowsHide:true});
    if(p.status!==0) throw Error(`${exe} failed (status=${p.status}, signal=${p.signal}, error=${p.error?.message ?? 'none'})`);
  }
  try {
    const classes = path.join(work, 'classes');
    fs.mkdirSync(classes);
    const source = path.join(root, 'src', 'main', 'java', 'local', 'mcbridge');
    const inputCompat = path.join(root,'src','main','compat',/^26\.3(?:\.|$)/.test(selected.game)?'26.3':'26.4','InputCompat.java');
    const args = ['-encoding','UTF-8','-proc:none','--release','25','-cp',jars.join(path.delimiter),'-d',classes,inputCompat,...fs.readdirSync(source,{recursive:true}).filter(f=>f.endsWith('.java')).map(f=>path.join(source,f))];
    run('javac', args);
    copyTree(path.join(root,'src','main','resources'),classes);
    const metadata = path.join(classes,'fabric.mod.json');
    const mod = JSON.parse(fs.readFileSync(metadata,'utf8'));
    mod.depends.minecraft = selected.game;
    fs.writeFileSync(metadata,JSON.stringify(mod,null,2));
    const staged = path.join(work,path.basename(artifact));
    run('jar',['--create','--file',staged,'-C',classes,'.']);
    fs.mkdirSync(path.join(root,'dist'),{recursive:true});
    const jar = crypto.createHash('sha256').update(fs.readFileSync(staged)).digest('hex');
    const stamp=path.join(work,'stamp.json');
    fs.writeFileSync(stamp,JSON.stringify({game:selected.game,source:fingerprint,jar})+'\n');
    await publish(staged,artifact);
    await publish(stamp,artifact+'.json');
    console.log('Built '+artifact);
  } finally {
    // This exact uniquely-created directory contains only this build's intermediates.
    removeTree(work);
  }
}

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {migrationTarget} from '../scripts/versions.mjs';
import {removeTree} from '../scripts/copy-tree.mjs';

test('project bindings reuse one installation while isolating worlds, clients and tool routing', () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'mcbridge-project-test-'));
  try {
    const mc = path.join(temp, 'minecraft'), version = 'lab-client';
    const versionDir = path.join(mc, 'versions', version);
    fs.mkdirSync(versionDir, {recursive:true});
    const libDir=path.join(mc,'libraries','net','fabricmc','fabric-loader','0.20.1');
    fs.mkdirSync(libDir,{recursive:true});fs.writeFileSync(path.join(libDir,'fabric-loader-0.20.1.jar'),'test');
    fs.mkdirSync(path.join(mc,'assets','indexes'),{recursive:true});fs.writeFileSync(path.join(mc,'assets','indexes','test.json'),'{}');
    fs.writeFileSync(path.join(versionDir, version+'.json'), JSON.stringify({clientVersion:migrationTarget,assetIndex:{id:'test'},mainClass:'net.fabricmc.loader.impl.launch.knot.KnotClient',libraries:[{name:'net.fabricmc:fabric-loader:0.20.1'}]}));
    fs.writeFileSync(path.join(versionDir, version+'.jar'), 'test');
    const defaults = path.join(temp, 'defaults.json');
    fs.writeFileSync(defaults, JSON.stringify({minecraftRoot:mc, version, javaHome:path.join(temp,'java')}));
    const env = {...process.env, MCBRIDGE_STORAGE_DIR:path.join(temp,'storage'), MCBRIDGE_CONFIG:defaults, MCTESTLAB_HOME:'off'};
    const invoke = (...args) => spawnSync(process.execPath, ['scripts/project.mjs', ...args], {cwd:process.cwd(), env, encoding:'utf8'});
    const projects = ['one','two'].map((name,i) => {
      const root=path.join(temp,name), server=path.join(root,'.dev','run');
      fs.mkdirSync(path.join(server,'logs'), {recursive:true});
      fs.writeFileSync(path.join(server,'server.properties'), `online-mode=false\nserver-port=${25001+i}\n`);
      fs.writeFileSync(path.join(server,'logs','latest.log'), `log-${name}`);
      fs.writeFileSync(path.join(server,'world-marker'), name);
      return root;
    });
    const first=projects.map(p => {const r=invoke('prepare',p); assert.equal(r.status,0,r.stderr); return JSON.parse(r.stdout);});
    assert.ok(first.every(x=>x.created));
    assert.equal(first[0].config.minecraftRoot,first[1].config.minecraftRoot);
    assert.notEqual(first[0].config.runtimeDir,first[1].config.runtimeDir);
    assert.notEqual(first[0].config.clientPort,first[1].config.clientPort);
    const repeat=invoke('prepare',projects[0]); assert.equal(repeat.status,0,repeat.stderr); assert.equal(JSON.parse(repeat.stdout).created,false);
    assert.equal(first[0].config.captureDir,path.join(projects[0],'.tmp','minecraft-validation','screenshots'));
    assert.equal(fs.readFileSync(path.join(projects[0],'.dev','run','world-marker'),'utf8'),'one');
    const routed=spawnSync(process.execPath, ['scripts/cli.mjs','mc_logs',JSON.stringify({project:projects[1],target:'server'})], {cwd:process.cwd(),env,encoding:'utf8'});
    assert.equal(routed.status,0,routed.stderr); assert.match(JSON.parse(routed.stdout).text,/log-two/);
    const changed=invoke('prepare',projects[0],'--client-port','41111'); assert.notEqual(changed.status,0);
    const legacy=path.join(temp,'legacy'), legacyServer=path.join(legacy,'.plugdev','run');
    fs.mkdirSync(legacyServer,{recursive:true});
    fs.writeFileSync(path.join(legacyServer,'server.properties'),'online-mode=false\nserver-port=25003\n');
    const legacyResult=invoke('prepare',legacy); assert.equal(legacyResult.status,0,legacyResult.stderr);
    assert.equal(JSON.parse(legacyResult.stdout).config.runtimeDir,path.join(legacy,'.plugdev','minecraft-validation'));
    assert.equal(fs.existsSync(path.join(legacy,'.dev')),false);
    const binding=first[0].path, stale=JSON.parse(fs.readFileSync(binding));
    fs.writeFileSync(binding, JSON.stringify({...stale,version:'removed-26.3-profile'}));
    const migrated=invoke('prepare',projects[0]); assert.equal(migrated.status,0,migrated.stderr);
    assert.equal(JSON.parse(migrated.stdout).updated,true); assert.equal(JSON.parse(migrated.stdout).config.clientPort,stale.clientPort);
    const unsafe=JSON.parse(fs.readFileSync(binding)); unsafe.serverDir=path.join(projects[1],'.dev','run');
    fs.writeFileSync(binding,JSON.stringify(unsafe)); assert.notEqual(invoke('show',projects[0]).status,0);
  } finally {
    assert.equal(path.dirname(temp),os.tmpdir()); assert.ok(path.basename(temp).startsWith('mcbridge-project-test-'));
    removeTree(temp);
  }
});

test('lab bindings live in the shared instance and keep raw evidence outside the project', () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'mcbridge-lab-test-'));
  try {
    const mc = path.join(temp, 'minecraft'), version = 'lab-client';
    const versionDir = path.join(mc, 'versions', version);
    fs.mkdirSync(versionDir, {recursive:true});
    const libDir=path.join(mc,'libraries','net','fabricmc','fabric-loader','0.20.1');
    fs.mkdirSync(libDir,{recursive:true});fs.writeFileSync(path.join(libDir,'fabric-loader-0.20.1.jar'),'test');
    fs.mkdirSync(path.join(mc,'assets','indexes'),{recursive:true});fs.writeFileSync(path.join(mc,'assets','indexes','test.json'),'{}');
    fs.writeFileSync(path.join(versionDir, version+'.json'), JSON.stringify({clientVersion:migrationTarget,assetIndex:{id:'test'},mainClass:'net.fabricmc.loader.impl.launch.knot.KnotClient',libraries:[{name:'net.fabricmc:fabric-loader:0.20.1'}]}));
    fs.writeFileSync(path.join(versionDir, version+'.jar'), 'test');
    const defaults = path.join(temp, 'defaults.json');
    fs.writeFileSync(defaults, JSON.stringify({minecraftRoot:mc, version, javaHome:path.join(temp,'java')}));
    const lab = path.join(temp, 'lab'), project = path.join(temp, 'work', 'GTDemo');
    fs.mkdirSync(path.join(project, '.dev'), {recursive:true});
    const env = {...process.env, MCBRIDGE_STORAGE_DIR:path.join(temp,'storage'), MCBRIDGE_CONFIG:defaults, MCTESTLAB_HOME:lab};
    const invoke = (...args) => spawnSync(process.execPath, ['scripts/project.mjs', ...args], {cwd:process.cwd(), env, encoding:'utf8'});
    assert.notEqual(invoke('prepare', project).status, 0, 'no instance yet: plugdev must start it first');
    const instance = path.join(lab, 'instances', 'GTDemo'), server = path.join(instance, 'server');
    fs.mkdirSync(path.join(server, 'logs'), {recursive:true});
    fs.writeFileSync(path.join(instance, 'instance.json'), JSON.stringify({project:fs.realpathSync(project), serverPort:25600, clientPort:45600}));
    fs.writeFileSync(path.join(server, 'server.properties'), 'online-mode=false\nserver-port=25600\n');
    fs.writeFileSync(path.join(server, 'logs', 'latest.log'), 'lab-log');
    const conflict=invoke('prepare',project,'--client-port','45601');
    assert.notEqual(conflict.status,0);
    const made = invoke('prepare', project); assert.equal(made.status, 0, made.stderr);
    const c = JSON.parse(made.stdout).config;
    assert.equal(c.serverDir, server);
    assert.equal(c.runtimeDir, path.join(instance, 'bridge'));
    assert.equal(c.clientPort, 45600);
    assert.equal(c.captureDir, path.join(lab, 'evidence', 'GTDemo'));
    assert.equal(c.reportDir, path.join(lab, 'evidence', 'GTDemo', 'reports'));
    assert.equal(fs.existsSync(path.join(project, '.dev', 'minecraft-validation')), false);
    const routed = spawnSync(process.execPath, ['scripts/cli.mjs','mc_logs',JSON.stringify({project,target:'server'})], {cwd:process.cwd(),env,encoding:'utf8'});
    assert.equal(routed.status, 0, routed.stderr); assert.match(JSON.parse(routed.stdout).text, /lab-log/);
    fs.writeFileSync(path.join(instance,'instance.json'),JSON.stringify({project:fs.realpathSync(project),serverPort:25600,clientPort:45601}));
    assert.notEqual(invoke('show',project).status,0);
  } finally {
    assert.equal(path.dirname(temp),os.tmpdir()); assert.ok(path.basename(temp).startsWith('mcbridge-lab-test-'));
    removeTree(temp);
  }
});

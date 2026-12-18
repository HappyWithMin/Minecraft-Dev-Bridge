import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config as defaultConfig, libraries } from './paths.mjs';
import { chooseProfile, migrationTarget } from './versions.mjs';
import { properties } from './client.mjs';
import { labInstance } from './testlab.mjs';
import {processStateSync} from './windows.mjs';
import {checkPath,readJson} from './local-path.mjs';

function verifyPorts(p,serverPort,clientPort){
  if(p.lab&&(p.lab.record.serverPort!==serverPort||p.lab.record.clientPort!==clientPort))
    throw Object.assign(Error('Project binding conflicts with registered server/client ports'),{bridgeCode:'PROJECT_BINDING'});
}

function projectPaths(project) {
  checkPath(project,'project');
  const root = fs.realpathSync(project);
  if (!fs.statSync(root).isDirectory()) throw Error('Project must be a directory');
  const lab = labInstance(root);
  if (lab) {
    // Shared lab: <lab>/instances/<name>/{server,bridge}, raw output in <lab>/evidence/<name>.
    const server = lab.server, runtime = lab.bridge, file = path.join(runtime, 'config.json'), temp = lab.evidence;
    if (!lab.record || !fs.existsSync(path.join(server, 'server.properties')))
      throw Error(`Start this project with plugdev-gt first: ${server}/server.properties is missing`);
    for (const dir of [lab.dir, server, path.join(server,'server.properties'), runtime, file, path.join(runtime,'client'), temp, path.join(temp,'reports'), path.join(temp,'captures')])
      if (fs.existsSync(dir) && fs.realpathSync(dir) !== dir) throw Error(`Lab path must not be a link: ${dir}`);
    return {root, server, runtime, file, temp, modern:true, lab, captureDir:temp, reportDir:path.join(temp,'reports')};
  }
  const modern = path.join(root, '.dev'), legacy = path.join(root, '.plugdev');
  const state = fs.existsSync(modern) || !fs.existsSync(legacy) ? modern : legacy;
  const server = path.join(state, 'run');
  const runtime = path.join(state, 'minecraft-validation');
  const file = path.join(runtime, 'config.json');
  const temp = path.join(root, '.tmp', 'minecraft-validation');
  if (!fs.existsSync(path.join(server, 'server.properties'))) throw Error(`Start or prepare this project with plugdev-gt first: ${server}/server.properties is missing`);
  if (fs.realpathSync(server) !== server) throw Error('Project test server must not be a symlink outside its project');
  if (fs.existsSync(runtime) && fs.realpathSync(runtime) !== runtime) throw Error('Project client directory must not be a symlink');
  if (fs.existsSync(file) && fs.realpathSync(file) !== file) throw Error('Project binding must not be a symlink');
  for (const dir of [path.join(root, '.tmp'),temp,path.join(temp,'screenshots'),path.join(temp,'reports')])
    if (fs.existsSync(dir) && fs.realpathSync(dir) !== dir) throw Error('Project temporary directory must not be a symlink');
  return {root, server, runtime, file, temp, modern:state===modern, lab:null,
    captureDir:path.join(temp,'screenshots'), reportDir:path.join(temp,'reports')};
}

export function projectConfig(project) {
  const p = projectPaths(project);
  if (!fs.existsSync(p.file)) throw Error(`Project is not bound to minecraft-validation: ${p.file}`);
  const c=readJson(p.file);
  for(const k of ['minecraftRoot','runtimeDir','serverDir','javaHome','captureDir','reportDir','tempDir'])if(c[k])checkPath(c[k],k);
  if (c.projectRoot !== p.root || c.serverDir !== p.server || c.runtimeDir !== p.runtime || c.serverHost !== '127.0.0.1')
    throw Error('Project binding does not match its project and isolated test directories');
  if (p.modern && (c.captureDir !== p.captureDir || c.reportDir !== p.reportDir))
    throw Error('Project artifact paths do not match its evidence directory');
  verifyPorts(p,c.serverPort,c.clientPort);
  if (!Number.isInteger(c.clientPort) || c.clientPort < 1024 || c.clientPort > 65535 || c.clientPort === c.serverPort)
    throw Error('Invalid project client port');
  const props = properties(path.join(p.server, 'server.properties'));
  if (props['online-mode'] !== 'false' || Number(props['server-port']) !== c.serverPort)
    throw Error('Project test server settings changed; inspect the project binding before use');
  return p.modern ? {...c, captureDir:p.captureDir, reportDir:p.reportDir} : c;
}

export function prepareProject(project, options = {}) {
  const p = projectPaths(project);
  if (fs.existsSync(p.file)) {
    const c = projectConfig(p.root);
    if (options.clientPort != null && options.clientPort !== c.clientPort)
      throw Error('Project binding already exists with a different client port');
    const pin=options.version === 'auto' ? undefined : options.version ?? (c.profilePinned ? c.version : undefined);
    const version=chooseProfile(c,migrationTarget,pin).name;
    const profilePinned=Boolean(pin);
    if (version === c.version && profilePinned === Boolean(c.profilePinned)) return {created:false,path:p.file,config:c};
    const stateFile=path.join(p.runtime,'client','launch-state.json');
    if (fs.existsSync(stateFile)) {
      const state=JSON.parse(fs.readFileSync(stateFile,'utf8'));
      if(!['gone','reused'].includes(processStateSync(state)))throw Error('Stop the running test client before changing its profile');
    }
    const tmp=p.file+'.'+crypto.randomUUID()+'.tmp';
    try {
      fs.writeFileSync(tmp,JSON.stringify({...c,version,profilePinned},null,2)+'\n',{flag:'wx'});
      fs.renameSync(tmp,p.file);
    } finally {fs.rmSync(tmp,{force:true});}
    return {created:false,updated:true,path:p.file,config:projectConfig(p.root)};
  }
  const base = defaultConfig();
  if (!base.minecraftRoot || !base.version) throw Error('尚未配置 Minecraft/Fabric；运行 install-agents.cmd 并指定 --minecraft-root 和 --profile');
  const props = properties(path.join(p.server, 'server.properties'));
  if (props['online-mode'] !== 'false') throw Error('Project test server must already be offline-mode; its settings will not be changed');
  const serverPort = Number(props['server-port']);
  if (!Number.isInteger(serverPort) || serverPort < 1 || serverPort > 65535) throw Error('Invalid project server port');
  const pin=options.version === 'auto' ? undefined : options.version;
  const version = chooseProfile(base,migrationTarget,pin).name;
  const digest = crypto.createHash('sha256').update(p.root.toLowerCase()).digest();
  // Lab instances carry a collision-free port (server + 20000); legacy projects derive one.
  const clientPort = options.clientPort ?? p.lab?.record?.clientPort ?? (30000 + digest.readUInt16BE(0) % 30000);
  verifyPorts(p,serverPort,clientPort);
  if (!Number.isInteger(clientPort) || clientPort < 1024 || clientPort > 65535 || clientPort === serverPort) throw Error('Invalid client port');
  const c = {projectRoot:p.root, minecraftRoot:base.minecraftRoot, version, profilePinned:Boolean(pin), javaHome:base.javaHome,
    serverDir:p.server, runtimeDir:p.runtime, clientPort, serverHost:'127.0.0.1', serverPort, username:'Probe'+digest.toString('hex').slice(0, 8)};
  if (p.modern) { c.captureDir=p.captureDir; c.reportDir=p.reportDir; }
  const {profile} = libraries(c);
  if (!/fabric/i.test(profile.mainClass || '')) throw Error('Select an installed resolved Fabric profile');
  fs.mkdirSync(p.runtime, {recursive:true});
  fs.writeFileSync(p.file, JSON.stringify(c, null, 2)+'\n', {flag:'wx'});
  return {created:true, path:p.file, config:projectConfig(p.root)};
}

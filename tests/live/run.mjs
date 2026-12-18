// Live suite: requires an idle throwaway server from setup-server.mjs, launches the hidden
// test client, checks the selected suites against server events and shuts down both ends.
// Usage: node tests/live/run.mjs <bridge-config.json written by setup-server.mjs> [suite ...]
// Default suites: actions, screens, session, storage, motion. Explicit: named (sequential) or multiplayer (two clients).
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import {checkControlPort} from '../../scripts/windows.mjs';

const [configFile,...only]=process.argv.slice(2);
if(!configFile||!fs.existsSync(configFile))throw Error('Usage: node tests/live/run.mjs <bridge-config.json> [suite ...]');
// Never run against the main configuration: the suite clears inventories, kicks the test player and rewrites the world.
const c=JSON.parse(fs.readFileSync(configFile,'utf8'));
if(!fs.existsSync(path.join(c.serverDir,'plugins','BridgeProbeEvents.jar')))throw Error('The configured server has no probe plugin; prepare it with tests/live/setup-server.mjs');
if(c.environment!=='selftest'||c.serverDir!==path.dirname(path.resolve(configFile))||c.runtimeDir!==path.join(c.serverDir,'runtime')||c.username!=='BridgeProbe'||c.serverHost!=='127.0.0.1')
  throw Error('Only a disposable bridge selftest is accepted');
process.env.MCBRIDGE_CONFIG=path.resolve(configFile);
const {properties}=await import('../../scripts/client.mjs');
const props=properties(path.join(c.serverDir,'server.properties'));
if(props['server-ip']!=='127.0.0.1'||Number(props['server-port'])!==c.serverPort)throw Error('Invalid test server binding');
for(const port of [c.serverPort,c.clientPort,Number(props['rcon.port'])])await checkControlPort(port);
const h=await import('./harness.mjs');
if(h.c.serverDir!==c.serverDir||h.c.runtimeDir!==c.runtimeDir)throw Error('Test configuration did not take effect');

const started=Date.now();
const log=fs.openSync(path.join(c.serverDir,'server-run.log'),'w');
const server=spawn(path.join(c.javaHome,'bin','java.exe'),['-Xms512M','-Xmx1536M','-DbundlerRepoDir='+c.repo,'-jar',c.jar,'nogui'],
  {cwd:c.serverDir,stdio:['pipe',log,log],windowsHide:true});
fs.closeSync(log);
const exited=new Promise(resolve=>{server.once('exit',resolve);server.once('error',resolve);});
try {
  await h.t('mc_server_command',{command:'list',waitReadyMs:90000});
  if(server.exitCode!==null)throw Error('The test server failed to start');
  await h.cmd('whitelist off');
  await h.cmd(`op ${h.NAME}`);
  const s=await h.ready();
  console.log(`Minecraft ${s.version} test client connected to ${c.serverDir}\n`);
  h.check('the client starts hidden, unfocused and without a grabbed mouse',s.hidden===true&&s.focused===false&&s.mouseGrabbed===false,JSON.stringify({hidden:s.hidden,focused:s.focused,mouseGrabbed:s.mouseGrabbed}));
  for(const name of ['actions','screens','session','storage','motion','multiplayer','named']) {
    if(!only.length&&['multiplayer','named'].includes(name))continue;
    if(only.length&&!only.includes(name))continue;
    console.log(`== ${name}`);
    await (await import(`./${name}.mjs`)).default();
  }
}finally {
  try {await h.t('mc_shutdown',{all:true});}catch {}
  if(server.exitCode===null){
    server.stdin.on('error',()=>{});
    server.stdin.end('stop\n');
    const watchdog=setTimeout(()=>{if(server.exitCode===null)server.kill();},45000);
    await exited;
    clearTimeout(watchdog);
  }
}
const {passed,failed}=h.results;
console.log(`\n${passed} passed, ${failed.length} failed in ${Math.round((Date.now()-started)/1000)} s${failed.length?':\n  '+failed.join('\n  '):''}`);
process.exitCode=failed.length?1:0;

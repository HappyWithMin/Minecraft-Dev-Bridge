// Live suite: starts the throwaway server from setup-server.mjs (unless it is already running), launches the hidden
// test client, runs every check against the events the server fires, then shuts the clients and the server down.
// Usage: node tests/live/run.mjs <bridge-config.json written by setup-server.mjs> [suite ...]
// Suites: actions, screens, session, storage, multiplayer (the last closes all clients).
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const [configFile,...only]=process.argv.slice(2);
if(!configFile||!fs.existsSync(configFile))throw Error('Usage: node tests/live/run.mjs <bridge-config.json> [suite ...]');
// Never run against the main configuration: the suite clears inventories, kicks the test player and rewrites the world.
const c=JSON.parse(fs.readFileSync(configFile,'utf8'));
if(!fs.existsSync(path.join(c.serverDir,'plugins','BridgeProbeEvents.jar')))throw Error('The configured server has no probe plugin; prepare it with tests/live/setup-server.mjs');
process.env.MCBRIDGE_CONFIG=path.resolve(configFile);
const h=await import('./harness.mjs');

let server=null;
try {await h.cmd('list');}catch {
  const log=fs.openSync(path.join(c.serverDir,'server-run.log'),'w');
  server=spawn(path.join(c.javaHome,'bin','java.exe'),['-Xms1G','-Xmx1G','-jar','paper.jar','nogui'],{cwd:c.serverDir,stdio:['ignore',log,log],windowsHide:true});
  let up=false;
  for(let i=0;i<180&&!up;i++) {await h.sleep(1000);try {await h.cmd('list');up=true;}catch {}}
  if(!up)throw Error('The test server did not start; see server-run.log in '+c.serverDir);
}
const started=Date.now();
try {
  await h.cmd('whitelist off');
  await h.cmd(`op ${h.NAME}`);
  const s=await h.ready();
  console.log(`Minecraft ${s.version} test client connected to ${c.serverDir}\n`);
  h.check('the client starts hidden, unfocused and without a grabbed mouse',s.hidden===true&&s.focused===false&&s.mouseGrabbed===false,JSON.stringify({hidden:s.hidden,focused:s.focused,mouseGrabbed:s.mouseGrabbed}));
  for(const name of ['actions','screens','session','storage','multiplayer']) {
    if(only.length&&!only.includes(name))continue;
    console.log(`== ${name}`);
    await (await import(`./${name}.mjs`)).default();
  }
}finally {
  try {await h.t('mc_shutdown',{all:true});}catch {}
  if(server) {try {await h.cmd('stop');}catch {server.kill();}}
}
const {passed,failed}=h.results;
console.log(`\n${passed} passed, ${failed.length} failed in ${Math.round((Date.now()-started)/1000)} s${failed.length?':\n  '+failed.join('\n  '):''}`);
process.exitCode=failed.length?1:0;

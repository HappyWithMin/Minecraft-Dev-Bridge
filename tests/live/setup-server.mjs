// Prepares a throwaway local Paper test server for the live suite and a bridge configuration that uses it.
// Usage: node tests/live/setup-server.mjs <minecraft version> "<Fabric launcher profile>" [directory]
// Choose a fresh disposable directory. Reuse a verified shared Paper build.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { config, libraries } from '../../scripts/paths.mjs';
import { fabricInfo } from '../../scripts/versions.mjs';
import { labHome } from '../../scripts/testlab.mjs';
import { removeTree } from '../../scripts/copy-tree.mjs';
import { checkControlPort } from '../../scripts/windows.mjs';

const here=path.dirname(fileURLToPath(import.meta.url));
const [version,profileName,dirArg]=process.argv.slice(2);
if(!version||!profileName)throw Error('Usage: node tests/live/setup-server.mjs <minecraft version> "<Fabric launcher profile>" [directory]');
const main=config();
// The client profile must exist and be the same Minecraft version as the server.
const clientVersion=fabricInfo(libraries({...main,version:profileName}).profile)?.game;
if(clientVersion!==version)throw Error(`Profile "${profileName}" is Minecraft ${clientVersion}, not ${version}`);
const lab=labHome();
const scratch=lab?path.join(lab,'scratch'):path.join(os.homedir(),'.minecraft-dev-bridge','selftest');
const dir=path.resolve(dirArg??path.join(scratch,'bridge-'+version+'-'+Date.now()));
if(fs.existsSync(dir))throw Error('Supply a new disposable directory');
if(lab&&path.dirname(dir)!==scratch)throw Error('Shared test runs belong in '+scratch);
const storageConfig={serverDir:dir,runtimeDir:path.join(dir,'runtime'),username:'BridgeProbe',environment:'selftest'};
const java=exe=>path.join(main.javaHome,'bin',exe+'.exe');
const run=(exe,args,cwd=dir)=>{const r=spawnSync(java(exe),args,{cwd,encoding:'utf8',windowsHide:true});if(r.status!==0)throw Error(`${exe} failed:\n${(r.stderr||r.stdout).slice(-3000)}`);return r.stdout;};

const serverRoot=lab?path.join(lab,'servers','paper-'+version):process.env.PAPER_REPO;
if(!serverRoot)throw Error('Set MCTESTLAB_HOME or PAPER_REPO to a prepared Paper build directory');
const meta=JSON.parse(fs.readFileSync(path.join(serverRoot,'meta.json'),'utf8').replace(/^\uFEFF/,''));
if(meta.project!=='paper'||meta.mcVersion!==version||meta.jarName!=='paper-'+version+'-'+meta.buildId+'.jar')
  throw Error('Unexpected Paper distribution');
const jar=path.join(serverRoot,meta.jarName),repo=jar.slice(0,-4);
if(!fs.existsSync(path.join(repo,'.ready'))||crypto.createHash('sha256').update(fs.readFileSync(jar)).digest('hex')!==meta.sha256)
  throw Error('Paper build is missing or stale');
if(lab)(await import('../../scripts/storage/shared.mjs')).admitShared(lab,jar);
let ports;
for(let n=25690;n<=25699;n++){
  const options=[n,n+10000,n+20000];
  try{for(const port of options)await checkControlPort(port);ports=options;break;}catch{}
}
if(!ports)throw Error('No free scratch port set');
fs.mkdirSync(path.dirname(dir),{recursive:true});
fs.mkdirSync(dir);
fs.mkdirSync(path.join(dir,'plugins'));
const propsFile=path.join(dir,'server.properties');
const password=crypto.randomBytes(16).toString('hex');
fs.writeFileSync(propsFile,[`online-mode=false`,`server-port=${ports[0]}`,`server-ip=127.0.0.1`,`enable-rcon=true`,`rcon.port=${ports[1]}`,`rcon.password=${password}`,
  'level-type=minecraft\\:flat','generator-settings='+JSON.stringify({biome:'minecraft:plains',layers:[
    {block:'minecraft:bedrock',height:1},{block:'minecraft:dirt',height:2},{block:'minecraft:grass_block',height:1}]}),
  'generate-structures=false','spawn-protection=0','gamemode=survival','difficulty=peaceful','max-players=6','view-distance=6','simulation-distance=4',
  `motd=bridge live suite ${version}`,'enforce-secure-profile=false','white-list=false','allow-flight=true',''].join('\n'));
fs.writeFileSync(path.join(dir,'eula.txt'),'eula=true\n');

const jars=fs.readdirSync(path.join(repo,'libraries'),{recursive:true}).filter(f=>f.endsWith('.jar')).map(f=>path.join(repo,'libraries',f));
const api=jars.filter(f=>/paper-api/.test(f));
if(!api.length)throw Error('Paper did not unpack its API; run it once by hand and retry');
const classes=fs.mkdtempSync(path.join(os.tmpdir(),'bridge-probe-'));
try {
  run('javac',['-proc:none','-nowarn','-encoding','UTF-8','--release','25','-cp',jars.join(path.delimiter),'-d',classes,path.join(here,'probe','src','probe','Probe.java')]);
  fs.copyFileSync(path.join(here,'probe','plugin.yml'),path.join(classes,'plugin.yml'));
  run('jar',['--create','--file',path.join(dir,'plugins','BridgeProbeEvents.jar'),'-C',classes,'.']);
}finally {removeTree(classes);}

// 4. A configuration of its own: same game installation, this server, separate client runtime and test identity.
const configFile=path.join(dir,'bridge-config.json');
fs.writeFileSync(configFile,JSON.stringify({...storageConfig,jar,repo,profilePinned:true,minecraftRoot:main.minecraftRoot,version:profileName,javaHome:main.javaHome,
  clientPort:ports[2],serverHost:'127.0.0.1',serverPort:ports[0]},null,2));
console.log(`Server ready in ${dir}\nRun the suite with: node tests/live/run.mjs "${configFile}"`);

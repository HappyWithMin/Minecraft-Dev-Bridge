// Prepares a throwaway local Paper test server for the live suite and a bridge configuration that uses it.
// Usage: node tests/live/setup-server.mjs <minecraft version> "<Fabric launcher profile>" [directory]
// Defaults to %USERPROFILE%\.minecraft-dev-bridge\selftest\paper-<version>. Storage is indexed
// with other services. The separate game configuration is selected with MCBRIDGE_CONFIG.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { config, libraries, minecraftVersion } from '../../scripts/paths.mjs';
import {register,replaceProtected} from '../../scripts/storage.mjs';

const here=path.dirname(fileURLToPath(import.meta.url));
const [version,profileName,dirArg]=process.argv.slice(2);
if(!version||!profileName)throw Error('Usage: node tests/live/setup-server.mjs <minecraft version> "<Fabric launcher profile>" [directory]');
const main=config();
// The client profile must exist and be the same Minecraft version as the server.
const clientVersion=minecraftVersion(libraries({...main,version:profileName}).profile);
if(clientVersion!==version)throw Error(`Profile "${profileName}" is Minecraft ${clientVersion}, not ${version}`);
const dir=path.resolve(dirArg??path.join(os.homedir(),'.minecraft-dev-bridge','selftest',`paper-${version}`));
fs.mkdirSync(path.join(dir,'plugins'),{recursive:true});
const storageConfig={serverDir:dir,runtimeDir:path.join(dir,'runtime'),username:'BridgeProbe',environment:'selftest'};
const {service:serviceId,project:projectId}=register(storageConfig);
const java=exe=>path.join(main.javaHome,'bin',exe+'.exe');
const run=(exe,args,cwd=dir)=>{const r=spawnSync(java(exe),args,{cwd,encoding:'utf8',windowsHide:true});if(r.status!==0)throw Error(`${exe} failed:\n${(r.stderr||r.stdout).slice(-3000)}`);return r.stdout;};

// 1. Newest Paper build for this version, checked against the published SHA-256.
const jar=path.join(dir,'paper.jar');
const builds=await (await fetch(`https://fill.papermc.io/v3/projects/paper/versions/${version}/builds`)).json();
if(!Array.isArray(builds)||!builds.length)throw Error(`Paper has no builds for ${version}`);
const latest=builds.reduce((a,b)=>b.id>a.id?b:a), download=latest.downloads['server:default'];
const have=fs.existsSync(jar)?crypto.createHash('sha256').update(fs.readFileSync(jar)).digest('hex'):null;
if(have!==download.checksums.sha256) {
  const data=Buffer.from(await (await fetch(download.url)).arrayBuffer());
  if(crypto.createHash('sha256').update(data).digest('hex')!==download.checksums.sha256)throw Error('Paper download failed its SHA-256 check');
  replaceProtected(storageConfig,jar,'dependency',data);
}
console.log(`Paper ${version} build ${latest.id} (${latest.channel})`);

// 2. Local, offline, flat, peaceful; ports chosen so they do not collide with a running server.
const ports={'26.3':[25570,25576,25583],'26.4':[25571,25577,25584]}[version]??[25572,25578,25585];
const propsFile=path.join(dir,'server.properties');
const password=fs.existsSync(propsFile)?(fs.readFileSync(propsFile,'utf8').match(/^rcon\.password=(.+)$/m)?.[1]):null;
fs.writeFileSync(propsFile,[`online-mode=false`,`server-port=${ports[0]}`,`server-ip=127.0.0.1`,`enable-rcon=true`,`rcon.port=${ports[1]}`,`rcon.password=${password??crypto.randomBytes(12).toString('hex')}`,
  'level-type=minecraft\\:flat','generate-structures=false','spawn-protection=0','gamemode=survival','difficulty=peaceful','max-players=6','view-distance=6','simulation-distance=4',
  `motd=bridge live suite ${version}`,'enforce-secure-profile=false','white-list=false','allow-flight=true',''].join('\n'));
fs.writeFileSync(path.join(dir,'eula.txt'),'eula=true\n');

// 3. Let Paperclip unpack its libraries once (it exits after printing the server options), then build the probe against them.
if(!fs.existsSync(path.join(dir,'libraries')))spawnSync(java('java'),['-jar','paper.jar','--help'],{cwd:dir,stdio:'ignore',windowsHide:true});
const jars=fs.readdirSync(path.join(dir,'libraries'),{recursive:true}).filter(f=>f.endsWith('.jar')).map(f=>path.join(dir,'libraries',f));
const api=jars.filter(f=>/paper-api/.test(f));
if(!api.length)throw Error('Paper did not unpack its API; run it once by hand and retry');
const classes=fs.mkdtempSync(path.join(os.tmpdir(),'bridge-probe-'));
try {
  run('javac',['-proc:none','-nowarn','-encoding','UTF-8','--release','21','-cp',jars.join(path.delimiter),'-d',classes,path.join(here,'probe','src','probe','Probe.java')]);
  fs.copyFileSync(path.join(here,'probe','plugin.yml'),path.join(classes,'plugin.yml'));
  run('jar',['--create','--file',path.join(dir,'plugins','BridgeProbeEvents.jar'),'-C',classes,'.']);
}finally {fs.rmSync(classes,{recursive:true,force:true});}

// 4. A configuration of its own: same game installation, this server, separate client runtime and test identity.
const configFile=path.join(dir,'bridge-config.json');
fs.writeFileSync(configFile,JSON.stringify({...storageConfig,serviceId,projectId,minecraftRoot:main.minecraftRoot,version:profileName,javaHome:main.javaHome,
  clientPort:ports[2],serverHost:'127.0.0.1',serverPort:ports[0]},null,2));
console.log(`Server ready in ${dir}\nRun the suite with: node tests/live/run.mjs "${configFile}"`);

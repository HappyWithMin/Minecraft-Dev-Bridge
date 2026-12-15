import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { libraries, minecraftVersion, bridgeJar } from './paths.mjs';

export function properties(file) {
  return Object.fromEntries(fs.readFileSync(file,'utf8').split(/\r?\n/).filter(l=>l.trim()&&!/^\s*[#!]/.test(l)).map(l=>{const i=l.indexOf('=');return [l.slice(0,i).trim(),l.slice(i+1).trim()];}));
}
export async function rpc(c,op,args={}) {
  if(!c.clientPort)throw Error(`Test player ${c.username} has not been launched; call mc_launch with player "${c.username}"`);
  const token=fs.readFileSync(path.join(c.runtimeDir,'client','bridge-token.txt'),'utf8').trim();
  const response=await fetch(`http://127.0.0.1:${c.clientPort}/rpc`,{method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify({...args,op}),signal:AbortSignal.timeout(18000)});
  const data=await response.json();
  if(!response.ok||!data.ok)throw Error(data.error||`Bridge HTTP ${response.status}`);
  return data;
}
const PLAYER_NAME=/^[A-Za-z0-9_]{1,16}$/;
/**
 * Settings for one test player. Without a name (or with the configured username) this is the configured default
 * player, unchanged. Any other name gets its own game directory under runtimeDir/players/<name>; its endpoint port is
 * chosen at launch and kept in that directory's launch state.
 */
export function playerConfig(c,name) {
  const base=c.base??c;
  if(name===undefined||name===null||name===base.username)return base;
  if(typeof name!=='string'||!PLAYER_NAME.test(name))throw Error('player must be 1-16 letters, digits or underscores');
  if(name.toLowerCase()===base.username.toLowerCase())throw Error(`player "${name}" differs from the default player "${base.username}" only by case; the server treats them as the same name`);
  const runtimeDir=path.join(base.runtimeDir,'players',name);
  let state=null;
  try {state=JSON.parse(fs.readFileSync(path.join(runtimeDir,'client','launch-state.json'),'utf8'));}catch {}
  return {...base,base,player:name,username:name,runtimeDir,clientPort:state?.port};
}
function processAlive(pid) {
  if(!Number.isInteger(pid))return false;
  try {process.kill(pid,0);return true;}catch {return false;}
}
/** Every test player that has a game directory: the default one plus those launched by name, with their live state. */
export async function listPlayers(c) {
  const base=c.base??c;
  const names=[base.username];
  const dir=path.join(base.runtimeDir,'players');
  if(fs.existsSync(dir))for(const name of fs.readdirSync(dir).sort())
    if(PLAYER_NAME.test(name)&&name!==base.username&&fs.existsSync(path.join(dir,name,'client','launch-state.json')))names.push(name);
  const players=[];
  for(const name of names) {
    const p=playerConfig(base,name), gameDir=path.join(p.runtimeDir,'client');
    let state=null;
    try {state=JSON.parse(fs.readFileSync(path.join(gameDir,'launch-state.json'),'utf8'));}catch {}
    const entry={player:name,default:name===base.username,running:processAlive(state?.pid),connected:false,port:p.clientPort??null,gameDir};
    if(entry.running)try {
      const s=await rpc(p,'status');
      Object.assign(entry,{connected:s.connected,hidden:s.hidden,focused:s.focused,screen:s.screen});
    }catch(e) {entry.endpoint=String(e.message).slice(0,200);}
    players.push(entry);
  }
  return players;
}
function freePort() {
  return new Promise((resolve,reject)=>{
    const server=net.createServer();
    server.once('error',reject);
    server.listen(0,'127.0.0.1',()=>{const {port}=server.address();server.close(()=>resolve(port));});
  });
}
/** Values of the mc_options settings in a fresh test client: the launch seed below plus vanilla defaults. */
export const optionDefaults={language:'zh_cn',viewDistance:6,chatVisibility:'FULL',chatColors:true,mainHand:'RIGHT',skinParts:{cape:true,jacket:true,leftSleeve:true,rightSleeve:true,leftPantsLeg:true,rightPantsLeg:true,hat:true},allowServerListing:true,particles:'ALL',simulationDistance:5,guiScale:2,fov:70,gamma:0.5,autoJump:false,bobView:true,hideGui:false,debugOverlay:false,advancedItemTooltips:false};
export async function launch(c) {
  const gameDir=path.join(c.runtimeDir,'client');
  if(c.clientPort)try {const status=await rpc(c,'status');return {alreadyRunning:true,player:c.username,...status};}catch(e) {
    if(!/ENOENT|fetch failed|ECONNREFUSED/.test(String(e)))throw Error(`Existing endpoint could not be verified: ${e.message}`);
  }
  const statePath=path.join(gameDir,'launch-state.json');
  if(fs.existsSync(statePath)) {
    const old=JSON.parse(fs.readFileSync(statePath));let alive=false;
    try {process.kill(old.pid,0);alive=true;}catch{}
    if(alive)throw Error('The previous client process is still running or starting. Check its log before launching again.');
  }
  if(!['127.0.0.1','localhost','::1'].includes(c.serverHost))throw Error('Dedicated offline test client is restricted to your local development server');
  const props=properties(path.join(c.serverDir,'server.properties'));
  if(props['online-mode']!=='false')throw Error('This launcher uses a separate offline test identity and requires an existing local offline-mode test server. It does not change online-mode.');
  if(Number(props['server-port'])!==c.serverPort)throw Error('Configured server port does not match server.properties');
  const {jars,profile}=libraries(c);
  if(!/fabric/.test(profile.mainClass))throw Error('Select a Fabric loader profile');
  const mc=minecraftVersion(profile,c), modJar=bridgeJar(mc);
  if(!fs.existsSync(modJar))throw Error(`The bridge mod has not been built for Minecraft ${mc}; run node scripts/build.mjs "${c.version}"`);
  const username=c.username;
  if(!PLAYER_NAME.test(username))throw Error('Invalid test player name');
  // Every client costs about 2 GB of memory and its own rendering, so the number running at once is capped.
  const others=(await listPlayers(c)).filter(p=>p.running&&p.player!==username);
  const max=c.maxPlayers??4;
  if(others.length>=max)throw Error(`${others.length} test clients are already running (${others.map(p=>p.player).join(', ')}); the limit is ${max} (maxPlayers in the configuration). Shut one down first.`);
  // The default player keeps its configured port; any other player gets a free one for this run.
  if(c.player)c={...c,clientPort:await freePort()};
  fs.mkdirSync(path.join(gameDir,'mods'),{recursive:true});
  fs.copyFileSync(modJar,path.join(gameDir,'mods','minecraft-dev-bridge.jar'));
  fs.writeFileSync(path.join(gameDir,'bridge-token.txt'),crypto.randomBytes(32).toString('hex'),{mode:0o600});
  const options=path.join(gameDir,'options.txt');
  if(!fs.existsSync(options))fs.writeFileSync(options,'fullscreen:false\noverrideWidth:960\noverrideHeight:600\nguiScale:2\nrenderDistance:6\nsimulationDistance:5\nmaxFps:30\nenableVsync:false\npauseOnLostFocus:false\ninactivityFpsLimit:minimized\nonboardAccessibility:false\nskipMultiplayerWarning:true\njoinedFirstServer:true\ntutorialStep:none\nlang:zh_cn\nsoundCategory_master:0.0\n');
  const uuid=crypto.createHash('md5').update('OfflinePlayer:'+username).digest();uuid[6]=(uuid[6]&15)|48;uuid[8]=(uuid[8]&63)|128;
  const args=['-Xms256M','-Xmx2G','-XX:StackShadowPages=32','--enable-native-access=ALL-UNNAMED','--add-exports','java.base/jdk.internal.misc=ALL-UNNAMED','-Dmcbridge.dedicated=true',`-Dmcbridge.port=${c.clientPort}`,'-cp',jars.join(path.delimiter),profile.mainClass,'--username',username,'--version',mc,'--gameDir',gameDir,'--assetsDir',path.join(c.minecraftRoot,'assets'),'--assetIndex',profile.assetIndex.id,'--uuid',uuid.toString('hex'),'--accessToken','0','--versionType','release','--width','960','--height','600','--quickPlayMultiplayer',`${c.serverHost}:${c.serverPort}`];
  const log=fs.openSync(path.join(gameDir,'launch.log'),'w');
  const child=spawn(path.join(c.javaHome,'bin','javaw.exe'),args,{cwd:gameDir,detached:true,windowsHide:true,stdio:['ignore',log,log]});
  try {await new Promise((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject);});}finally{fs.closeSync(log);}
  child.unref();
  const state={pid:child.pid,runId:crypto.randomUUID(),username,minecraftVersion:mc,port:c.clientPort,startedAt:new Date().toISOString(),gameDir};
  fs.writeFileSync(statePath,JSON.stringify(state,null,2));
  return {...state,player:username,message:`Starting hidden client; wait for mc_status${c.player?` with player "${username}"`:''} to report connected=true and inspect mc_logs if it does not.`};
}
export function readLog(file,lines=100) {
  if(!Number.isInteger(lines)||lines<1||lines>1000)throw Error('lines must be 1..1000');
  const fd=fs.openSync(file,'r');try {
    const stat=fs.fstatSync(fd), size=Math.min(stat.size,256*1024), buf=Buffer.alloc(size);
    fs.readSync(fd,buf,0,size,stat.size-size);
    return buf.toString('utf8').split(/\r?\n/).slice(-lines).join('\n').replace(/(accessToken[=\s]+)\S+/gi,'$1[REDACTED]');
  }finally{fs.closeSync(fd);}
}

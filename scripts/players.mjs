import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import {fault} from './diagnostics.mjs';
import {checkPid,launchState,processState} from './windows.mjs';
import {rpc} from './client.mjs';

export const playerArg={type:'string',pattern:'^[A-Za-z0-9_]{1,16}$',description:'测试玩家名，省略时使用默认身份。具名客户端独立存放。'};
export function checkPlayer(name){
  if(typeof name!=='string'||!/^[A-Za-z0-9_]{1,16}$/.test(name)||/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(name))
    throw Error('Invalid player: use 1-16 letters, digits or underscores, excluding device names');
}
function plain(file,dir=true){
  let s;
  try{s=fs.lstatSync(file);}catch(e){if(e.code==='ENOENT')return false;throw e;}
  if(s.isSymbolicLink() || (dir?!s.isDirectory():!s.isFile()||s.nlink!==1))
    throw fault('PROJECT_BINDING','Unexpected player path or link: '+path.basename(file));
  return true;
}
function playerDir(parent,name){
  const root=path.join(parent,'players');
  if(plain(root)){
    if(fs.readdirSync(root).some(n=>n!==name&&n.toLowerCase()===name.toLowerCase()))throw Error('Duplicate player differing only by case');
    plain(path.join(root,name));
  }
  return path.join(root,name);
}
export function playerConfig(c,name){
  if(name===undefined)return c;
  checkPlayer(name);
  const base=c.base??c;
  if(name===base.username)return base;
  if(name.toLowerCase()===base.username?.toLowerCase())throw Error('Player differs from the default only by case');
  const runtimeDir=playerDir(base.runtimeDir,name),gameDir=path.join(runtimeDir,'client');
  const file=path.join(gameDir,'launch-state.json');
  let port;
  if(plain(gameDir)){
    for(const d of ['mods','downloads','screenshots'])plain(path.join(gameDir,d));
    for(const f of ['bridge-token.txt','launch.log','options.txt','mods/minecraft-dev-bridge.jar'])plain(path.join(gameDir,f),false);
    if(plain(file,false)){
      const s=JSON.parse(fs.readFileSync(file,'utf8'));
      if(s.username!==name||s.gameDir!==gameDir||!Number.isInteger(s.port)||s.port<1024||s.port>65535||[base.clientPort,base.serverPort].includes(s.port))
        throw fault('PROJECT_BINDING','Invalid player launch record');
      port=s.port;
    }
  }
  const captureDir=base.captureDir?playerDir(base.captureDir,name):path.join(gameDir,'screenshots');
  const reportDir=base.captureDir?path.join(captureDir,'reports'):path.join(runtimeDir,'reports');
  for(const d of [captureDir,reportDir,path.join(captureDir,'captures')])plain(d);
  return {...base,base,player:name,username:name,runtimeDir,captureDir,reportDir,clientPort:port};
}
export function playerConfigs(c){
  const base=c.base??c,dir=path.join(base.runtimeDir,'players');
  const configs=[base];
  if(plain(dir))for(const name of fs.readdirSync(dir).sort()){
    const cfg=playerConfig(base,name);
    if(cfg!==base&&cfg.clientPort)configs.push(cfg);
  }
  return configs;
}
export async function listPlayers(c){
  return Promise.all(playerConfigs(c).map(async p=>{
    const state=launchState(p),running=!!state&&checkPid(state.pid)!=='gone';
    const entry={player:p.username,default:!p.base,running,connected:false,pid:state?.pid,port:p.clientPort??null,gameDir:path.join(p.runtimeDir,'client')};
    if(running)try{
      const s=await rpc(p,'status',{fields:['pid','connected','hidden','focused','screen']},1800);
      if(s.pid!==state.pid)throw Error('Client PID changed');
      Object.assign(entry,{connected:s.connected,hidden:s.hidden,focused:s.focused,screen:s.screen});
    }catch(e){
      const owner=await processState(state);
      entry.running=owner!=='gone'&&owner!=='reused';
      entry.endpoint=String(e.message).slice(0,180);
    }
    return entry;
  }));
}
function freePort() {
  return new Promise((resolve,reject)=>{
    const server=net.createServer();
    server.once('error',reject);
    server.listen(0,'127.0.0.1',()=>{const {port}=server.address();server.close(()=>resolve(port));});
  });
}
export async function prepareLaunch(c){
  const max=c.maxPlayers??4;
  if(!Number.isInteger(max)||max<1)throw Error('Invalid maxPlayers');
  const others=playerConfigs(c).filter(p=>p.username!==c.username);
  const active=others.filter(p=>{const state=launchState(p);return state&&checkPid(state.pid)!=='gone';});
  if(active.length>=max)throw fault('CLIENT_BUSY',active.length+' test clients are already running ('+active.map(p=>p.username).join(', ')+'); the limit is '+max);
  if(c.base && !c.clientPort){
    for(let i=0;i<8;i++){
      const port=await freePort();
      if(port!==c.serverPort&&!others.some(p=>p.clientPort===port)){c.clientPort=port;return;}
    }
    throw fault('PORT_OCCUPIED','No free loopback port');
  }
}
export const optionDefaults={language:'zh_cn',viewDistance:6,chatVisibility:'FULL',chatColors:true,mainHand:'RIGHT',skinParts:{cape:true,jacket:true,leftSleeve:true,rightSleeve:true,leftPantsLeg:true,rightPantsLeg:true,hat:true},allowServerListing:true,particles:'ALL',simulationDistance:5,guiScale:2,fov:70,gamma:0.5,autoJump:false,bobView:true,hideGui:false,debugOverlay:false,advancedItemTooltips:false};

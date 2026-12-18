import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { labHome, labInstance } from './testlab.mjs';
import { config, libraries, root } from './paths.mjs';
import {readJson} from './local-path.mjs';

const shared=path.join(root,'..','minecraft-versions.json');
const bundled=readJson(path.join(root,'minecraft-versions.json'));
export const {migrationTarget}=fs.existsSync(shared)?readJson(shared):bundled;
export const supportedVersions=bundled.supported;
const release = /^\d+(?:\.\d+)+$/;
const numeric = new Intl.Collator('en', {numeric:true});

export function fabricInfo(profile) {
  if (!profile.mainClass?.startsWith('net.fabricmc.') || profile.inheritsFrom) return null;
  const game = profile.clientVersion ?? profile.patches?.find(p => p.id === 'game' || p.id === 'minecraft')?.version;
  const loader = profile.libraries?.find(l => l.name.startsWith('net.fabricmc:fabric-loader:'))?.name.split(':')[2];
  return release.test(game ?? '') && loader ? {game, loader} : null;
}

export const pinnedProfile=c=>(c.profilePinned??(!c.projectRoot&&!!c.version))?c.version:undefined;

export function chooseProfile(c, target = migrationTarget, pin) {
  const versions = path.join(c.minecraftRoot, 'versions');
  if (pin && (path.basename(pin) !== pin || ['.', '..'].includes(pin))) throw Error('Invalid Fabric profile');
  const names = pin ? [pin] : fs.readdirSync(versions, {withFileTypes:true}).filter(d => d.isDirectory()).map(d => d.name);
  const candidates = [];
  for (const name of names) {
    try {
      const profile = JSON.parse(fs.readFileSync(path.join(versions, name, name+'.json'), 'utf8'));
      const info = fabricInfo(profile);
      if (info && (pin || info.game === target)) candidates.push({name, ...info});
    } catch (e) { if (pin) throw e; }
  }
  candidates.sort((a,b) => numeric.compare(b.loader,a.loader) || Number(b.name === c.version)-Number(a.name === c.version) || a.name.localeCompare(b.name));
  const missing = [];
  for (const candidate of candidates) {
    try {
      const {profile} = libraries({...c,version:candidate.name});
      if (!profile.assetIndex?.id || !fs.existsSync(path.join(c.minecraftRoot,'assets','indexes',profile.assetIndex.id+'.json'))) throw Error('missing asset index');
      return candidate;
    } catch (error) { missing.push(candidate.name + ': ' + error.message); }
  }
  throw Error('No complete local Fabric profile for '+(pin || target)+(missing.length ? ' ('+missing.join(', ')+')' : ''));
}

export function bridgeArtifact(game) {
  if (!release.test(game)) throw Error('Invalid Minecraft release: '+game);
  if(!supportedVersions.includes(game))throw Error('Unsupported bridge version '+game+'; supported: '+supportedVersions.join(', '));
  return path.join(root,'dist','minecraft-dev-bridge-'+game+'.jar');
}

export function sourceHash() {
  const src = path.join(root,'src','main');
  const files = fs.readdirSync(src,{recursive:true,withFileTypes:true})
    .filter(d => d.isFile()).map(d => path.relative(root,path.join(d.parentPath ?? d.path,d.name)).replaceAll('\\','/'));
  files.push('scripts/build.mjs');
  const hash=crypto.createHash('sha256');
  for (const file of files.sort()) {
    const bytes=fs.readFileSync(path.join(root,file));
    hash.update(file+'\0').update(/\.(java|json|mjs)$/.test(file)?bytes.toString('utf8').replaceAll('\r\n','\n'):bytes).update('\0');
  }
  return hash.digest('hex');
}

export function artifactReady(game) {
  const jar=bridgeArtifact(game);
  try {
    const stamp=JSON.parse(fs.readFileSync(jar+'.json','utf8'));
    return stamp.source === sourceHash() && stamp.jar === crypto.createHash('sha256').update(fs.readFileSync(jar)).digest('hex');
  } catch { return false; }
}

async function get(url) {
  const response=await fetch(url,{headers:{'User-Agent':'GT-Plugin-Lab/1.0 (local Minecraft development)'},signal:AbortSignal.timeout(10000)});
  if (!response.ok) throw Error('HTTP '+response.status);
  return response.json();
}

export function serverHeader(serverDir) {
  const file=path.join(serverDir,'logs','latest.log');
  if (!fs.existsSync(file)) return '';
  const fd=fs.openSync(file,'r');
  try {
    const header=Buffer.alloc(40000);
    const size=fs.readSync(fd,header,0,header.length,0);
    return header.toString('utf8',0,size);
  } finally {fs.closeSync(fd);}
}

export async function checkVersions(target=migrationTarget, c, read=get, project=process.cwd()) {
  if (!release.test(target)) throw Error('Invalid game version '+target);
  const sources={
    minecraft:'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json',
    paper:'https://fill.papermc.io/v3/projects/paper/versions/'+target+'/builds',
    fabric:'https://meta.fabricmc.net/v2/versions/loader/'+target
  };
  const resolve={
    minecraft: v => { if (!v.latest?.release) throw Error('Missing release'); return {latestRelease:v.latest.release,newerReleaseAvailable:numeric.compare(v.latest.release,target)>0}; },
    paper: v => {
      const builds=v.filter(x=>Number.isInteger(x.id) && (x.downloads?.['server:default'] || x.downloads?.['server:mojang'])).sort((a,b)=>b.id-a.id);
      if (!builds.length) throw Error('No downloadable builds');
      return {latestBuild:builds[0].id,channel:builds[0].channel,latestStable:builds.find(b=>b.channel==='STABLE')?.id ?? null};
    },
    fabric: v => { const stable=v.find(x=>x.loader?.stable)?.loader.version; if (!stable) throw Error('No stable Loader'); return {latestStableLoader:stable}; }
  };
  const entries=await Promise.all(Object.entries(sources).map(async ([name,url])=>{
    try { return [name,{...resolve[name](await read(url)),url}]; }
    catch (e) {return [name,{error:e.message,url}];}
  }));
  const result={checkedAt:new Date().toISOString(),target,...Object.fromEntries(entries)};
  try {
    c ??= config();
    const local=chooseProfile(c,target,pinnedProfile(c));
    result.bridge={configuredProfile:c.version,profile:local.name,loader:local.loader,game:local.game,artifactCurrent:artifactReady(local.game),
      loaderUpdateAvailable:result.fabric.latestStableLoader ? numeric.compare(local.loader,result.fabric.latestStableLoader)<0 : null};
  } catch(e) { result.bridge={error:e.message}; }
  try {
    const lab=labHome();
    if (!lab) throw Error('No shared lab');
    const dir=path.join(lab,'servers','paper-'+target);
    const prefix='paper-'+target+'-';
    const ids=(fs.existsSync(dir)?fs.readdirSync(dir):[]).filter(f=>f.startsWith(prefix) && /^\d+\.jar$/.test(f.slice(prefix.length)))
      .map(f=>Number(f.slice(prefix.length,-4)));
    result.paper.cachedBuild=ids.length ? Math.max(...ids) : null;
    result.paper.updateAvailable=result.paper.latestBuild ? !ids.includes(result.paper.latestBuild) : null;
  } catch { result.paper.cachedBuild=null; result.paper.updateAvailable=null; }
  const instance=labInstance(project);
  if (instance?.record) {
    const report={name:instance.name};
    try {
      const header=serverHeader(instance.server);
      const match=/running Paper version ([\d.]+)-(\d+)-/i.exec(header);
      if (match) {
        report.lastServer={game:match[1],build:Number(match[2])};
        report.serverUpdateAvailable=match[1]===target && result.paper.latestBuild ? Number(match[2])<result.paper.latestBuild : null;
        report.serverTargetMismatch=match[1]!==target;
      }
      const file=path.join(instance.bridge,'config.json');
      if (fs.existsSync(file)) {
        const binding=JSON.parse(fs.readFileSync(file,'utf8'));
        Object.assign(report,{boundProfile:binding.version,profilePinned:!!binding.profilePinned});
      }
    } catch(e) {report.inspectionError=e.message;}
    result.project=report;
  }
  return result;
}

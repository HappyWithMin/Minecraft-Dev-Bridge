import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const configPath = process.env.MCBRIDGE_CONFIG || path.join(os.homedir(), '.minecraft-dev-bridge', 'config.json');
export function config() {
  if (!fs.existsSync(configPath)) throw Error(`Run setup first; missing ${configPath}. Setup: node "${path.join(root, 'scripts', 'setup.mjs')}" <minecraftRoot> <resolved Fabric 26.3 or 26.4 profile> <serverDir> <javaHome>`);
  return {...JSON.parse(fs.readFileSync(configPath, 'utf8')),configDir:path.dirname(path.resolve(configPath))};
}
/** Minecraft versions the bridge mod is built for, with the source directory of each version's compatibility layer. */
export const supportedVersions = {'26.3':'v26_3','26.4':'v26_4'};
export const bridgeJar = mc => path.join(root, 'dist', `minecraft-dev-bridge-${mc}.jar`);
/** The Minecraft version of a resolved launcher profile: PCL records it as clientVersion; minecraftVersion in the configuration overrides. */
export function minecraftVersion(profile, c = {}) {
  const mc = c.minecraftVersion ?? profile.clientVersion;
  if (!mc) throw Error(`Cannot tell which Minecraft version the profile "${profile.id}" is; add "minecraftVersion" (for example "26.4") to the configuration`);
  if (!supportedVersions[mc]) throw Error(`Minecraft ${mc} is not supported; supported versions: ${Object.keys(supportedVersions).join(', ')}`);
  return mc;
}
export function libraries(c) {
  const dir = path.join(c.minecraftRoot, 'versions', c.version);
  const profile = JSON.parse(fs.readFileSync(path.join(dir, c.version + '.json'), 'utf8'));
  if (profile.inheritsFrom) throw Error('Use a resolved launcher profile (inheritsFrom is not supported).');
  const jars = [];
  for (const lib of profile.libraries) {
    let allowed = !lib.rules;
    for (const rule of lib.rules || []) {
      const match = !rule.features && (!rule.os || ((!rule.os.name || rule.os.name === 'windows') && (!rule.os.arch || ['amd64','x86_64'].includes(rule.os.arch))));
      if (match) allowed = rule.action === 'allow';
    }
    if (!allowed) continue;
    const [g,n,v,cl] = lib.name.split(':');
    const rel = lib.downloads?.artifact?.path || (!lib.downloads ? `${g.replaceAll('.','/')}/${n}/${v}/${n}-${v}${cl ? '-'+cl : ''}.jar` : null);
    if (rel) jars.push(path.join(c.minecraftRoot, 'libraries', rel));
  }
  jars.push(path.join(dir, c.version + '.jar'));
  for (const jar of jars) if (!fs.existsSync(jar)) throw Error(`Installed library missing: ${jar}`);
  return { jars, profile };
}

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import {checkPath,readJson} from './local-path.mjs';

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const unifiedConfig = path.join(root, '..', '运行数据', 'minecraft-dev-bridge', 'config.json');
export const configPath = process.env.MCBRIDGE_CONFIG || (fs.existsSync(unifiedConfig) ? unifiedConfig : path.join(os.homedir(), '.minecraft-dev-bridge', 'config.json'));
export function config() {
  const file = process.env.MCBRIDGE_CONFIG || configPath;
  if (!fs.existsSync(file)) throw Error(`Run setup first; missing ${file}`);
  const c=readJson(checkPath(file,'configuration'));
  for(const k of ['minecraftRoot','runtimeDir','serverDir','javaHome','captureDir','reportDir','tempDir'])if(c[k])checkPath(c[k],k);
  return c;
}
export function libraries(c) {
  if(!c.version||path.basename(c.version)!==c.version||['.','..'].includes(c.version))throw Error('Invalid Fabric profile');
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

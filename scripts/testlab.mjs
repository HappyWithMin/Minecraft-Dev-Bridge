import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { root } from './paths.mjs';
import {labPath,readJson,checkPath} from './local-path.mjs';

// Shared test lab (servers + per-project instances). Same rules as plugdev-gt src/lab.ts and
// codex/testlab.py: MCTESTLAB_HOME wins ("off" disables), otherwise 提示词/.dev/testlab.json.
export const LAB_POINTER = path.join(root, '..', '..', '.dev', 'testlab.json');

export function labHome(env = process.env) {
  if (Object.hasOwn(env, 'MCTESTLAB_HOME')) {
    const value = String(env.MCTESTLAB_HOME).trim();
    return !value || /^(off|0|false|none)$/i.test(value) ? null : labPath(value);
  }
  if(!fs.existsSync(LAB_POINTER))return null;
  return labPath(readJson(LAB_POINTER).home);
}

const real = p => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
export function projectKey(project) {
  checkPath(project,'project');
  const r = real(project).replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? r.replaceAll('/', '\\').toLowerCase() : r;
}
export function safeInstanceName(project) {
  return path.basename(real(project)).replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '') || 'project';
}
function readRecord(dir) {
  const file=path.join(dir,'instance.json');
  if(!fs.existsSync(file))return null;
  if([dir,file].some(p=>fs.lstatSync(p).isSymbolicLink()))throw Error('Lab path must not be a link: '+dir);
  const v=readJson(file);
  if(typeof v?.project!=='string'||!path.isAbsolute(v.project))throw Error('Invalid instance ownership: '+file);
  return v;
}

/** The project's lab instance, or null without a lab. Never creates anything. */
export function labInstance(project, env = process.env) {
  const home = labHome(env);
  if (!home) return null;
  const key = projectKey(project), base = safeInstanceName(project);
  const hashed = `${base}-${crypto.createHash('sha256').update(key, 'utf8').digest('hex').slice(0, 6)}`;
  let name = hashed, record = null;
  for (const candidate of [base, hashed]) {
    const found = readRecord(path.join(home, 'instances', candidate));
    if (found && projectKey(found.project) === key) { name = candidate; record = found; break; }
  }
  if (!record && !fs.existsSync(path.join(home, 'instances', base))) name = base;
  const dir = path.join(home, 'instances', name);
  return {home, name, dir, server:path.join(dir,'server'), bridge:path.join(dir,'bridge'), evidence:path.join(home,'evidence',name), record};
}

// Node hosts can inherit a different TZ than javaw on the same Windows desktop.
export const evidenceZone=process.env.MCBRIDGE_EVIDENCE_TZ || (fs.existsSync(LAB_POINTER)?'Asia/Shanghai':Intl.DateTimeFormat().resolvedOptions().timeZone);
const formatter=new Intl.DateTimeFormat('en-GB',{timeZone:evidenceZone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
export function evidenceStamp(date = new Date()) {
  const t=Object.fromEntries(formatter.formatToParts(date).map(p=>[p.type,p.value]));
  return t.year+t.month+t.day+'-'+t.hour+t.minute+t.second;
}
export function evidenceLabel(value, fallback = 'run') {
  return String(value ?? '').replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || fallback;
}

import fs from 'node:fs';
import path from 'node:path';

/** Copy regular files/directories without Node's recursive cpSync on Windows. */
export function copyTree(from,to) {
  const stat=fs.lstatSync(from);
  if (stat.isFile()) { fs.copyFileSync(from,to); return; }
  if (!stat.isDirectory()) throw Error(`Unsupported copy entry: ${from}`);
  fs.mkdirSync(to,{recursive:true});
  for (const name of fs.readdirSync(from)) copyTree(path.join(from,name),path.join(to,name));
}

/** Remove a caller-owned temporary tree without recursive rmSync on Windows. */
export function removeTree(target) {
  let stat;
  try { stat=fs.lstatSync(target); } catch (error) { if (error.code==='ENOENT') return; throw error; }
  if (!stat.isDirectory() || stat.isSymbolicLink()) { fs.unlinkSync(target); return; }
  for (const name of fs.readdirSync(target)) removeTree(path.join(target,name));
  fs.rmdirSync(target);
}

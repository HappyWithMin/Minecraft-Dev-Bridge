// Builds the bridge mod for each Minecraft version given by launcher profile name (default: the configured profile).
// Usage: node scripts/build.mjs ["<Fabric profile name>" ...]
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { config, root, libraries, minecraftVersion, supportedVersions, bridgeJar } from './paths.mjs';
const c = config();
const names = process.argv.slice(2).length ? process.argv.slice(2) : [c.version];
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
function run(exe, args) { const p = spawnSync(path.join(c.javaHome, 'bin', exe + '.exe'), args, {stdio:'inherit', windowsHide:true}); if (p.status !== 0) process.exit(p.status || 1); }
const javaFiles = dir => fs.readdirSync(dir, {recursive:true}).filter(f => f.endsWith('.java')).map(f => path.join(dir, f));
for (const name of names) {
  const { jars, profile } = libraries({...c, version: name});
  const mc = minecraftVersion(profile, c);
  // Shared sources plus the small per-version layer (Compat) for this Minecraft version.
  const versionDir = path.join(root, 'src', supportedVersions[mc], 'java');
  const sources = [...javaFiles(path.join(root, 'src', 'main', 'java')), ...javaFiles(versionDir)];
  const classes = path.join(root, 'build', `classes-${mc}-${Date.now()}`);
  fs.mkdirSync(classes, {recursive:true});
  run('javac', ['-encoding','UTF-8','-proc:none','--release','25','-cp',jars.join(path.delimiter),'-d',classes,...sources]);
  fs.cpSync(path.join(root, 'src', 'main', 'resources'), classes, {recursive:true});
  // Mixins that only exist for this version (their targets are missing elsewhere) join the shared list.
  const mixinDir = path.join(versionDir, 'local', 'mcbridge', 'mixin');
  if (fs.existsSync(mixinDir)) {
    const mixinFile = path.join(classes, 'mcbridge.mixins.json'), mixins = JSON.parse(fs.readFileSync(mixinFile, 'utf8'));
    mixins.client.push(...fs.readdirSync(mixinDir).filter(f => f.endsWith('.java')).map(f => path.basename(f, '.java')));
    fs.writeFileSync(mixinFile, JSON.stringify(mixins, null, 2));
  }
  const modFile = path.join(classes, 'fabric.mod.json'), mod = JSON.parse(fs.readFileSync(modFile, 'utf8'));
  mod.version = pkg.version; mod.depends.minecraft = mc;
  fs.writeFileSync(modFile, JSON.stringify(mod, null, 2));
  fs.mkdirSync(path.join(root, 'dist'), {recursive:true});
  const out = bridgeJar(mc);
  fs.rmSync(out, {force:true});
  run('jar', ['--create','--file',out,'-C',classes,'.']);
  console.log(`Built ${path.relative(root, out)} for Minecraft ${mc} from profile "${name}"`);
}

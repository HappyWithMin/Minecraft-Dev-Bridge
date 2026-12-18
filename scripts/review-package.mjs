import fs from 'node:fs';
import path from 'node:path';
import {root} from './paths.mjs';
import {artifactReady,bridgeArtifact,supportedVersions} from './versions.mjs';
import {checkPath} from './local-path.mjs';
import {publicFiles} from './package-files.mjs';

// Prepare a new, inspectable directory. Never stage in-place, copy operator config or touch a Git index.
const target=process.argv[2];
checkPath(target,'output');
if(!path.isAbsolute(target)||fs.existsSync(target)||!fs.statSync(path.dirname(target)).isDirectory())
  throw Error('Use a new absolute output directory under an existing parent');
const files=new Map();
function include(file,name=file) {
  const src=path.join(root,file);
  if(!fs.lstatSync(src).isFile())throw Error('Unexpected release entry: '+file);
  files.set(name,fs.readFileSync(src));
}
for(const dir of ['src','scripts','tests']){
  for(const item of fs.readdirSync(path.join(root,dir),{recursive:true,withFileTypes:true})){
    if(item.isSymbolicLink())throw Error('Link in release sources: '+item.name);
    if(!item.isFile())continue;
    const file=path.relative(root,path.join(item.parentPath,item.name)).replaceAll('\\','/');
    if((!/\.(mjs|java|json)$/.test(file)&&file!=='tests/live/probe/plugin.yml')||/(?:^|\/)(?:\.|node_modules|build\/|config\.json|.*token\.json)/i.test(file))
      throw Error('Review unexpected file: '+file);
    include(file);
  }
}
for(const file of [...publicFiles,'.gitattributes','.gitignore'])include(file);
files.set('.mcp.json',JSON.stringify({mcpServers:{minecraft_dev_bridge:{command:'node',args:['./scripts/mcp.mjs'],cwd:'.',startup_timeout_sec:15,tool_timeout_sec:180}}},null,2)+'\n');
for(const game of supportedVersions){
  if(!artifactReady(game))throw Error('Missing or stale JAR: '+game);
  const jar=path.relative(root,bridgeArtifact(game));include(jar);include(jar+'.json');
}
for(const [name,value] of files){
  if(name.endsWith('.jar'))continue;
  const text=value.toString();
  if(/(?:[A-Z]:[\\/]+Users[\\/]+[^/\\\s]+|[A-Z]:[\\/]+nodejs[\\/]|[A-Z]:[\\/]+我的世界[\\/]|[\uFFFD]|Co-Authored-By\s*:)/i.test(text))
    throw Error('Machine-local or invalid text in '+name);
}
fs.mkdirSync(target);
for(const [name,value] of files){
  const file=path.join(target,name);
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(file,value,{flag:'wx'});
}
console.log(JSON.stringify({target,files:files.size,versions:supportedVersions}));

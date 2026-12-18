import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {pathToFileURL} from 'node:url';
import {root} from './paths.mjs';
import {copyTree,removeTree} from './copy-tree.mjs';
import {publicFiles} from './package-files.mjs';

// Replace just the distribution's entries. An overlay would leave Java sources
// removed upstream in src/main, invalidating both versioned artifact hashes.
export function prepareSource(target){
  fs.mkdirSync(target,{recursive:true});
  if(fs.realpathSync(root)===fs.realpathSync(target))return;
  if(fs.lstatSync(target).isSymbolicLink())throw Error('Installation is linked to another checkout');
  const base=fs.realpathSync.native(target);
  const stage=fs.mkdtempSync(path.join(base,'.bridge-stage-'));
  const entries=['dist','scripts','src','tests',...publicFiles,'.gitignore','.gitattributes','.mcp.json'];
  const saved=[],placed=[];
  let backup;
  try{
    for(const name of entries){
      const dest=path.join(stage,name);
      fs.mkdirSync(path.dirname(dest),{recursive:true});
      if(name==='.mcp.json'){
        const mcp={mcpServers:{minecraft_dev_bridge:{command:process.execPath,args:[path.join(base,'scripts','mcp.mjs')],startup_timeout_sec:15,tool_timeout_sec:180}}};
        fs.writeFileSync(dest,JSON.stringify(mcp,null,2));
      }else copyTree(path.join(root,name),dest);
    }
    for(const name of entries){
      const dest=path.join(base,name);
      for(let dir=path.dirname(dest);dir!==base;dir=path.dirname(dir))
        if(fs.lstatSync(dir,{throwIfNoEntry:false})?.isSymbolicLink())throw Error('Linked installation directory: '+dir);
      fs.mkdirSync(path.dirname(dest),{recursive:true});
      const current=fs.lstatSync(dest,{throwIfNoEntry:false});
      if(current){
        if(current.isSymbolicLink())throw Error('Linked installation entry: '+name);
        backup??=fs.mkdtempSync(path.join(path.dirname(base),'.bridge-previous-'));
        const previous=path.join(backup,name);
        fs.mkdirSync(path.dirname(previous),{recursive:true});
        fs.renameSync(dest,previous);
        saved.push([previous,dest]);
      }
      fs.renameSync(path.join(stage,name),dest);
      placed.push([dest,path.join(stage,name)]);
    }
    return backup;
  }catch(e){
    for(const [from,to] of [...saved,...placed].reverse())fs.renameSync(from,to);
    throw e;
  }finally{
    if(path.dirname(stage)===base&&fs.realpathSync.native(stage)===stage)removeTree(stage);
  }
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const target=path.join(os.homedir(),'plugins','minecraft-dev-bridge');
  const backup=prepareSource(target);
  if(backup)console.log('Previous distribution saved at '+backup);
  console.log('Personal plugin source prepared at '+target);
}

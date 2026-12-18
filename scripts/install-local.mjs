import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { root } from './paths.mjs';
import { copyTree } from './copy-tree.mjs';
import { publicFiles } from './package-files.mjs';
const target=path.join(os.homedir(),'plugins','minecraft-dev-bridge');
fs.mkdirSync(target,{recursive:true});
const sameInstallation=fs.realpathSync(root)===fs.realpathSync(target);
if(!sameInstallation&&fs.lstatSync(target).isSymbolicLink())
  throw Error('Installation is already linked to another checkout; update that checkout instead.');
if (!sameInstallation) for(const name of ['dist','scripts','src','tests',...publicFiles,'.gitignore','.gitattributes']) {
  const from=path.join(root,name),to=path.join(target,name);
  fs.mkdirSync(path.dirname(to),{recursive:true});
  copyTree(from,to);
}
// Absolute paths intentionally bind this personal installation to this machine.
const mcp={mcpServers:{minecraft_dev_bridge:{command:process.execPath,args:[path.join(fs.realpathSync(target),'scripts','mcp.mjs')],startup_timeout_sec:15,tool_timeout_sec:180}}};
if(!sameInstallation)fs.writeFileSync(path.join(target,'.mcp.json'),JSON.stringify(mcp,null,2));
console.log(`Personal plugin source prepared at ${target}`);

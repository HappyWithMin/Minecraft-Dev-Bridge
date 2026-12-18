import { prepareProject, projectConfig } from './project-config.mjs';
const [command, project, ...rest] = process.argv.slice(2);
try {
  if (!project || !['prepare','show'].includes(command)) throw Error('Usage: node scripts/project.mjs prepare|show <project> [--version <Fabric profile|auto>] [--client-port <port>]');
  const options = {};
  for (let i=0;i<rest.length;i+=2) {
    if (!rest[i+1] || !['--version','--client-port'].includes(rest[i])) throw Error('Invalid project option');
    if (rest[i] === '--version') options.version = rest[i+1];
    else options.clientPort = Number(rest[i+1]);
  }
  if (command === 'show' && rest.length) throw Error('show does not accept options');
  console.log(JSON.stringify(command === 'show' ? projectConfig(project) : prepareProject(project, options), null, 2));
} catch(e) { console.error(e.message); process.exitCode=1; }

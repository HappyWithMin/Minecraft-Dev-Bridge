import {checkVersions} from './versions.mjs';
const report=await checkVersions(process.argv[2]);
console.log(JSON.stringify(report,null,2));
if ([report.minecraft,report.paper,report.fabric,report.bridge].some(s=>s.error)) process.exitCode=1;

// Offline comparison of committed sources only. No sudo, network, service or installation writes.
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {protectedPaths,routineUpgrade} from '../backend/src/server/update-readiness.ts';
import {isUpgrade} from '../backend/src/server/server-update-policy.ts';

const cwd=fileURLToPath(new URL('..',import.meta.url));
const git=args=>execFileSync('git',args,{cwd,encoding:'utf8',stdio:['ignore','pipe','ignore']});
function resolve(ref){
  if(!/^(?:HEAD|[a-f0-9]{7,40})$/.test(ref))throw Error();
  return git(['rev-parse','--verify',ref+'^{commit}']).trim();
}
try{
  const base=resolve(process.argv[2]);
  const target=resolve(process.argv[3]||'HEAD');
  const version=sha=>git(['show',sha+':VERSION']).trim();
  const changes=git(['diff','--name-only','--no-renames','-z',base,target,'--',...protectedPaths]).split('\0').filter(Boolean);
  const routine=routineUpgrade(git,base,target);
  const higher=isUpgrade(version(base),version(target));
  console.log(JSON.stringify({base,target,from:version(base),to:version(target),higher,protectedChanges:changes,
    status:!routine?'HOLD_MAINTENANCE':!higher?'HOLD_VERSION':'SOURCE_COMPARISON_ONLY',
    releaseApproved:false},null,2));
  if(!routine||!higher)process.exitCode=2;
}catch{
  console.error('حدّد بصمة النسخة المثبتة وبصمة المرشح من سجل Git المتاح. تعذر إثبات التوافق.');
  process.exitCode=1;
}

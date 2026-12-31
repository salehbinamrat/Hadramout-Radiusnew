// Installed beside dell42-maintenance-permit.mjs in the root-owned supervisor.
import {readFileSync,lstatSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {join,dirname} from 'node:path';
import {verifyMaintenancePermit,BILLING44,DELL42_BASE,DELL42_MIGRATION} from './dell42-maintenance-permit.mjs';
import {readPermitState} from './dell42-permit-state.mjs';
const lib=dirname(fileURLToPath(import.meta.url));
const sha=x=>/^[a-f0-9]{40}$/.test(x||'');
const git=args=>execFileSync('git',['--no-replace-objects','-c','core.hooksPath=/dev/null',...args],{encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:15000}).trimEnd();
function protectedFile(path,max,privateFile=true) {
  const s=lstatSync(path);
  if(!s.isFile()||s.uid!==0||(s.mode&(privateFile?0o077:0o022))||s.size<1||s.size>max)throw Error();
  return readFileSync(path);
}
const knownBase=base=>base===DELL42_BASE||base===BILLING44.baseline;
const billingManifest='58992d8053161e232424c988edce0a91ed6fd0a5c766b1ae1581bcf34dc581c9';
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const billingName='20261231000100_starlink_billing';
function billingTransition(base,target) {
  git(['merge-base','--is-ancestor',base,target]);
  if(git(['rev-parse',base+'^{tree}'])!=='96bfc831261cef0e13e5794b924b4687d581bba0'||
     git(['show',base+':VERSION'])!==BILLING44.fromVersion||git(['show',target+':VERSION'])!==BILLING44.version||
     git(['rev-parse',target+':backend/prisma'])!=='aaf12706fb7bc0a91299d9149a7294fe3b33103f'||
     git(['rev-parse',target+':backend/src/server/services/network'])!=='68dcde76705ef2300fac111b7eeeae844d258f75')throw Error();
  const path='backend/prisma/migrations/'+billingName+'/migration.sql';
  if(git(['diff','--no-renames','--name-status',base,target,'--','backend/prisma/migrations'])!=='A	'+path)throw Error();
  for(const [file,hash,mode='100644'] of [
    [path,BILLING44.migrationSha256],
    ['frontend/vps-install/safe-update/worker.sh','6e819af7ba66adcc933cdf8495e367b5c64f14673a2b054ffcf2a32fc40988fa','100755'],
    ['frontend/vps-install/safe-update/db-backup-verify.sh','64ab4defdc43e3ec79eff319de299eba5f7c81cceed487e50d3752b3d4ca2216','100755'],
    ['deploy/migrations-v24.json',billingManifest],
    ['deploy/check-migration-history.mjs','abd8e4b778d48b34651e51be19a7a6928d1b20305a7bdb1dd3e890a111f70bcc'],
  ]) {
    if(!git(['ls-tree',target,'--',file]).startsWith(mode+' blob ')||
      digest(execFileSync('git',['--no-replace-objects','cat-file','blob',target+':'+file]))!==hash)throw Error();
  }
  // No exception for NAS, gateways, RADIUS, ordinary update policy or the app's signing rules.
  git(['diff','--quiet','--no-renames',base,target,'--','frontend/prisma','deploy','frontend/vps-install',
    'backend/freeradius-config','backend/src/app/api/radius','backend/src/server/services/radius',
    'backend/src/server/services/mikrotik','backend/src/server/services/voucher-access.ts',
    'scripts/mobile-local-tls.py','scripts/install-mobile-local-tls.sh',
    'backend/src/server/server-update-policy.ts','backend/src/server/update-readiness.ts',
    ':(exclude)deploy/check-migration-history.mjs',':(exclude)deploy/migrations-v24.json',
    ':(exclude)frontend/vps-install/safe-update/worker.sh',':(exclude)frontend/vps-install/safe-update/db-backup-verify.sh']);
}
try {
  const [mode,...args]=process.argv.slice(2);
  if(mode==='committed') {
    // This root-only record is published only after successful verification.
    // It authorizes idempotent completion, never a new deployment.
    if(process.getuid()!==0||args.length!==2||!sha(args[0])||!/^[a-f0-9]{64}$/.test(args[1]))throw Error();
    const j=protectedFile('/var/lib/hadramout-update/private/swap.journal',1024).toString().trimEnd().split('\n');
    if(j.length!==6||!knownBase(j[0])||j[3]!=='COMMITTED'||j[4]!==args[0]||j[5]!==args[1]||
       !new RegExp('^/var/www/\\.hadramout-stage-'+args[0]+'-[0-9]+$').test(j[1])||
       !new RegExp('^/var/www/\\.hadramout-previous-'+j[0]+'-[0-9]+$').test(j[2]))throw Error();
  } else if(mode==='permit'||mode==='recovery-permit') {
    if(process.getuid()!==0||args.length!==2||!sha(args[0])||!/^[a-f0-9]{64}$/.test(args[1]))throw Error();
    const root='/var/lib/hadramout-update/private/';
    const {permit:value,signature}=readPermitState(root+'dell42-maintenance.json');
    const pem=protectedFile('/etc/hadramout-update/publisher.pem',4096,false);
    // Expiry gates new execution. A durable journal permits only recovery of an
    // already-started transaction after expiry, never starting another update.
    if(mode==='recovery-permit') {
      const journal=protectedFile(root+'swap.journal',1024).toString().trimEnd().split('\n');
      if(journal.length!==3||journal[0]!==value.baseline)throw Error();
    }
    if(!verifyMaintenancePermit(value,signature,pem,{
      installedCommit:value.baseline,target:args[0],archiveSha256:args[1],tree:value.tree,
      archiveSize:value.archiveSize,publisherSha256:createHash('sha256').update(pem).digest('hex'),
    },mode==='permit'?Date.now():value.expiresAt-1))throw Error();
    console.log([value.tree,value.archiveSize,value.fromVersion,value.version,value.baseline===BILLING44.baseline?'billing44-maintenance':'dell42-maintenance','-'].join(' '));
  } else if(mode==='transition') {
    const [base,target]=args;
    if(args.length!==2||!knownBase(base)||!sha(target))throw Error();
    if(base===BILLING44.baseline) {
      billingTransition(base,target);
      process.exit(0);
    }
    const reference='c621478b1ba36ce35abaf984ef11f196ac76a4ca';
    git(['merge-base','--is-ancestor',reference,target]);
    if(git(['diff','--name-status',base,target,'--','backend/prisma/migrations'])!==
       'A\tbackend/prisma/migrations/20261230000100_antenna_starlink/migration.sql')throw Error();
    const migration=git(['show',target+':backend/prisma/migrations/20261230000100_antenna_starlink/migration.sql'])+'\n';
    if(createHash('sha256').update(migration).digest('hex')!==DELL42_MIGRATION)throw Error();
    // The only RADIUS exception is the owner's exact accounting ACK change.
    const sites=['available','enabled'].map(name=>'backend/freeradius-config/sites-'+name+'/default');
    if(git(['diff','--no-renames','--name-status',reference,target,'--','backend/freeradius-config'])!==
       sites.map(path=>'M\t'+path).join('\n'))throw Error();
    for(const path of sites) {
      if(!git(['ls-tree',target,'--',path]).startsWith('100644 blob '))throw Error();
      for(const [rev,expected] of [
        [base,'47738f04473ae00767a685a98ca8c9ddff62ff9b4c1227acca06fa01bac6666a'],
        [target,'a197d47dbc6f0c23f3519dd3c963693203ccfec56cdb57dd3231026e77ad2283'],
      ]) {
        const bytes=execFileSync('git',['--no-replace-objects','cat-file','blob',rev+':'+path],{maxBuffer:65536});
        if(createHash('sha256').update(bytes).digest('hex')!==expected)throw Error();
      }
    }
    git(['diff','--quiet',reference,target,'--','backend/prisma','deploy/freeradius',
      'backend/src/app/api/radius','backend/src/server/services/radius','backend/src/server/services/network',
      'backend/src/server/services/mikrotik','deploy/migrations-v24.json','deploy/check-migration-history.mjs',
      'frontend/vps-install/hr_gateway.py','frontend/vps-install/hadramout-nas-sync.py',
      'scripts/mobile-local-tls.py','backend/src/server/server-update-policy.ts']);
  } else if(mode==='history') {
    const [source,count]=args;
    if(args.length!==2)throw Error();
    const base=git(['-C',source,'rev-parse','HEAD']);
    if(!knownBase(base))throw Error();
    const billing=base===BILLING44.baseline;
    const before=billing?43:42;
    if(![String(before),String(before+1)].includes(count))throw Error();
    git(['-C',source,'-c','core.fileMode=false','diff','--quiet','HEAD','--']);
    const manifest=JSON.parse(readFileSync(join(lib,'migrations-v24.json'),'utf8'));
    const names=Object.keys(manifest);
    if(billing&&(digest(readFileSync(join(lib,'migrations-v24.json')))!==billingManifest||
       manifest[billingName]!==BILLING44.migrationSha256))throw Error();
    if(names.length!==before+1||manifest['20261230000100_antenna_starlink']!==DELL42_MIGRATION)throw Error();
    for(const name of names.slice(0,before)) {
      if(!/^[a-z0-9_]+$/.test(name))throw Error();
      if(createHash('sha256').update(readFileSync(join(source,'backend/prisma/migrations',name,'migration.sql'))).digest('hex')!==manifest[name])throw Error();
    }
    const {checkMigrationHistory}=await import('./check-migration-history.mjs');
    checkMigrationHistory(readFileSync(0,'utf8'),Number(count)===before?(billing?'beforeStarlinkBilling':'beforeDevices'):'complete');
  } else throw Error();
} catch {
  console.error('DELL42_MAINTENANCE_HOLD');
  process.exitCode=1;
}

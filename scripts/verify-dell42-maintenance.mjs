// Installed beside dell42-maintenance-permit.mjs in the root-owned supervisor.
import {readFileSync,lstatSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {join,dirname} from 'node:path';
import {verifyMaintenancePermit,PRESENCE44,DELL42_BASE,DELL42_MIGRATION} from './dell42-maintenance-permit.mjs';
import {readPermitState} from './dell42-permit-state.mjs';
const lib=dirname(fileURLToPath(import.meta.url));
const sha=x=>/^[a-f0-9]{40}$/.test(x||'');
const git=args=>execFileSync('git',['--no-replace-objects','-c','core.hooksPath=/dev/null',...args],{encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:15000}).trimEnd();
function protectedFile(path,max,privateFile=true) {
  const s=lstatSync(path);
  if(!s.isFile()||s.uid!==0||(s.mode&(privateFile?0o077:0o022))||s.size<1||s.size>max)throw Error();
  return readFileSync(path);
}
const knownBase=base=>base===DELL42_BASE||base===PRESENCE44.baseline;
const presenceManifest='b629f7fc61cdd2b4b3926fb489483fa405fb1d66d5c157811466493dce6aaf62';
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const presenceName='20270101000100_central_presence';
function presenceTransition(base,target) {
  git(['merge-base','--is-ancestor',base,target]);
  if(git(['rev-parse',base+'^{tree}'])!=='96bfc831261cef0e13e5794b924b4687d581bba0'||
     git(['show',base+':VERSION'])!==PRESENCE44.fromVersion||git(['show',target+':VERSION'])!==PRESENCE44.version||
     git(['rev-parse',target+':backend/prisma'])!=='fc99e091ccc4626b392249fdff2a61be282bfd42'||
     git(['rev-parse',target+':backend/src/server/services/network'])!=='6ca74a97f3d967535dd851e63bf47dd0675f42ec')throw Error();
  const path='backend/prisma/migrations/'+presenceName+'/migration.sql';
  if(git(['diff','--no-renames','--name-status',base,target,'--','backend/prisma/migrations'])!=='A	'+path)throw Error();
  for(const [file,hash,mode='100644'] of [
    [path,PRESENCE44.migrationSha256],
    ['frontend/vps-install/safe-update/worker.sh','98faf76707c6694a30471ffddb456c92815e681229f306f8c373c095ab6c3138','100755'],
    ['frontend/vps-install/safe-update/db-backup-verify.sh','374c50ded10904cc819a3627d631cf86ee1da841376623b12eb4e6c16ab28a07','100755'],
    ['deploy/migrations-v24.json',presenceManifest],
    ['deploy/check-migration-history.mjs','38e63275ee92eb5194b8cbea98aa7443ec0ccfc164baa403acd781d276ed7373'],
  ]) {
    if(!git(['ls-tree',target,'--',file]).startsWith(mode+' blob ')||
      digest(execFileSync('git',['--no-replace-objects','cat-file','blob',target+':'+file]))!==hash)throw Error();
  }
  // Reviewed protected trees include all paths, modes and contents. No wildcard
  // exception for a module, site, gateway helper or privileged worker.
  const protectedTrees = {
    'backend/freeradius-config':'e04f6da0c9115618344eac23abc0ba2cd34c74c6',
    'backend/src/app/api/radius':'f03f355a7df2cb2da53cd5aafc4888d8c571938d',
    'backend/src/server/services/radius':'feaf4dc874870dee94a8546dab31e6613ed401cc',
    'backend/src/server/services/mikrotik':'0ca2bd9033daa757c5b2e0704ddcc8380350328d',
    'deploy':'a9862f3c92a9c63578f940b2a2eeb46db7872eb4',
    'frontend/vps-install':'a74772dd15af1c257b641b40879d1ab6ef625cc9',
  };
  for (const [dir,oid] of Object.entries(protectedTrees)) {
    if(git(['rev-parse',target+':'+dir])!==oid)throw Error();
  }
  git(['diff','--quiet','--no-renames',base,target,'--','frontend/prisma',
    'backend/src/server/services/voucher-access.ts','scripts/mobile-local-tls.py',
    'scripts/install-mobile-local-tls.sh','backend/src/server/server-update-policy.ts',
    'backend/src/server/update-readiness.ts']);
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
    console.log([value.tree,value.archiveSize,value.fromVersion,value.version,value.baseline===PRESENCE44.baseline?'presence44-maintenance':'dell42-maintenance','-'].join(' '));
  } else if(mode==='transition') {
    const [base,target]=args;
    if(args.length!==2||!knownBase(base)||!sha(target))throw Error();
    if(base===PRESENCE44.baseline) {
      presenceTransition(base,target);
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
    const presence=base===PRESENCE44.baseline;
    const before=presence?43:42;
    if(![String(before),String(before+1)].includes(count))throw Error();
    git(['-C',source,'-c','core.fileMode=false','diff','--quiet','HEAD','--']);
    const manifest=JSON.parse(readFileSync(join(lib,'migrations-v24.json'),'utf8'));
    const names=Object.keys(manifest);
    if(presence&&(digest(readFileSync(join(lib,'migrations-v24.json')))!==presenceManifest||
       manifest[presenceName]!==PRESENCE44.migrationSha256))throw Error();
    if(names.length!==before+1||manifest['20261230000100_antenna_starlink']!==DELL42_MIGRATION)throw Error();
    for(const name of names.slice(0,before)) {
      if(!/^[a-z0-9_]+$/.test(name))throw Error();
      if(createHash('sha256').update(readFileSync(join(source,'backend/prisma/migrations',name,'migration.sql'))).digest('hex')!==manifest[name])throw Error();
    }
    const {checkMigrationHistory}=await import('./check-migration-history.mjs');
    checkMigrationHistory(readFileSync(0,'utf8'),Number(count)===before?(presence?'beforePresence':'beforeDevices'):'complete');
  } else throw Error();
} catch {
  console.error('DELL42_MAINTENANCE_HOLD');
  process.exitCode=1;
}

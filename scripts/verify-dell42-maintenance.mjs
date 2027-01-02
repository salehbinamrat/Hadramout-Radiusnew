// Installed beside dell42-maintenance-permit.mjs in the root-owned supervisor.
import {readFileSync,lstatSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {join,dirname} from 'node:path';
import {verifyMaintenancePermit,PLANS50,UNIFIED45,DELL42_BASE,DELL42_MIGRATION} from './dell42-maintenance-permit.mjs';
import {readPermitState} from './dell42-permit-state.mjs';
const lib=dirname(fileURLToPath(import.meta.url));
const sha=x=>/^[a-f0-9]{40}$/.test(x||'');
const git=args=>execFileSync('git',['--no-replace-objects','-c','core.hooksPath=/dev/null',...args],{encoding:'utf8',stdio:['ignore','pipe','pipe'],timeout:15000}).trimEnd();
function protectedFile(path,max,privateFile=true) {
  const s=lstatSync(path);
  if(!s.isFile()||s.uid!==0||(s.mode&(privateFile?0o077:0o022))||s.size<1||s.size>max)throw Error();
  return readFileSync(path);
}
const knownBase=base=>base===DELL42_BASE||base===UNIFIED45.baseline;
const presenceManifest='47045c74faeebca95b5d07302dee1eec649376d6e5eab33592d63756ff8254d3';
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const billingName='20261231000100_starlink_billing';
const presenceName='20270101000100_central_presence';
function presenceTransition(base,target) {
  git(['merge-base','--is-ancestor',base,target]);
  if(git(['rev-parse',base+'^{tree}'])!=='96bfc831261cef0e13e5794b924b4687d581bba0'||
     git(['show',base+':VERSION'])!==UNIFIED45.fromVersion||git(['show',target+':VERSION'])!==UNIFIED45.version||
     git(['rev-parse',target+':backend/prisma'])!=='31b5163f3f8cdce954bbbdff92365ed5f1b7a91d'||
     git(['rev-parse',target+':backend/src/server/services/network'])!=='5b7238d3210802880efca84117b9e2b103c0eeec')throw Error();
  const additions=[billingName,presenceName].map(name=>'backend/prisma/migrations/'+name+'/migration.sql');
  const diff=git(['diff','--no-renames','--name-status',base,target,'--','backend/prisma/migrations']);
  if(diff!==additions.map(path=>'A\t'+path).join('\n'))throw Error();
  for(const [file,hash,mode='100644'] of [
    [additions[0],UNIFIED45.billingMigrationSha256],
    [additions[1],UNIFIED45.migrationSha256],
    ['frontend/vps-install/safe-update/worker.sh','eb4e3807a03fe8bb010952ae87bfab37b8ceb537317b0c1d514c72aa686ce62f','100755'],
    ['frontend/vps-install/safe-update/db-backup-verify.sh','cb7276c2ef0ae7c746d0c9496899da38481627408859097181a8477eb5c771eb','100755'],
    ['deploy/migrations-v24.json',presenceManifest],
    ['deploy/check-migration-history.mjs','4e669c58be209a3f9edd72f11f64435a7d45b3874a024f9cdf3daba3b2b78046'],
  ]) {
    if(!git(['ls-tree',target,'--',file]).startsWith(mode+' blob ')||
      digest(execFileSync('git',['--no-replace-objects','cat-file','blob',target+':'+file]))!==hash)throw Error();
  }
  // Reviewed protected trees include all paths, modes and contents. No wildcard
  // exception for a module, site, gateway helper or privileged worker.
  const protectedTrees = {
    'backend/freeradius-config':'e04f6da0c9115618344eac23abc0ba2cd34c74c6',
    'backend/src/app/api/radius':'70b57d809f4d839b106ef453a60cfb41e78f85a3',
    'backend/src/server/services/radius':'f128794a118cd274b9c00b88bf19c066b34487a2',
    'backend/src/server/services/mikrotik':'9d066c0d40812d7baab006cd19ebd4d56f0f8535',
    'deploy':'c576ebeae7d6147d68d819cc95b7bdd93ee5168e',
    'frontend/vps-install':'bbbdb7ba5aa814cb47ad24dc46395d79e9f565f0',
    'backend/src/app/api/network':'6d630b33bb4586fa3c70c65286c68c794738973b',
    'backend/src/server/managed-links.ts':'6f2650b0a17dd0ce6ee552a1454d6bc2576b60ef',
  };
  for (const [dir,oid] of Object.entries(protectedTrees)) {
    if(git(['rev-parse',target+':'+dir])!==oid)throw Error();
  }
  git(['diff','--quiet','--no-renames',base,target,'--','frontend/prisma',
    'backend/src/server/services/voucher-access.ts','scripts/mobile-local-tls.py',
    'scripts/install-mobile-local-tls.sh','backend/src/server/server-update-policy.ts',
    'backend/src/server/update-readiness.ts']);
}
// This route is selected only by a verified plans-50 permit. The default
// transition continues to reject a schema-50 target under a schema-45 permit.
function plansTransition(base,target) {
  const reviewed='ea72cd49dad3d2d29ca41896d0140b787bcaa75c';
  if(base!==PLANS50.baseline || target===reviewed ||
     git(['rev-parse',base+'^{tree}'])!=='96bfc831261cef0e13e5794b924b4687d581bba0' ||
     git(['rev-parse',reviewed+'^{tree}'])!=='c153d9da1d901d1828c33bc11bac205e9975927c' ||
     git(['show',base+':VERSION'])!==PLANS50.fromVersion ||
     git(['show',target+':VERSION'])!==PLANS50.version)throw Error();
  git(['merge-base','--is-ancestor',base,reviewed]);
  git(['merge-base','--is-ancestor',reviewed,target]);
  const bytes=file=>execFileSync('git',['--no-replace-objects','cat-file','blob',target+':'+file]);
  const raw=bytes('deploy/migrations-v24.json');
  if(digest(raw)!==PLANS50.manifestSha256)throw Error();
  const entries=Object.entries(JSON.parse(raw)).slice(43);
  const paths=entries.map(([name,hash])=>{
    const file='backend/prisma/migrations/'+name+'/migration.sql';
    if(digest(bytes(file))!==hash)throw Error();
    return 'A\t'+file;
  });
  if(paths.length!==7 || git(['diff','--no-renames','--name-status',base,target,'--','backend/prisma/migrations'])!==paths.join('\n'))throw Error();
  // Pin the complete application, RADIUS, deployment, packages and installer
  // trees to the reviewed integration except for these two exact helpers.
  const helpers={
    'frontend/vps-install/safe-update/db-backup-verify.sh':'b9ef31861b9d8a384b58eab44d833bc04a39791dde834d972ff0c1cb0eb6e1be',
    'frontend/vps-install/safe-update/worker.sh':'8c5bfa63c0f5f1f09594c31effae80e71e9cc6935db96f6530fb441de777640b',
  };
  const changed=git(['diff','--no-renames','--name-status',reviewed,target,'--',
    'backend','frontend','mobile','deploy','packages','VERSION','package.json','pnpm-lock.yaml',
    'pnpm-workspace.yaml','scripts/mobile-local-tls.py','scripts/install-mobile-local-tls.sh',
    'scripts/dell42-radius-site.py','scripts/dell42-supervisor-exchange.py','scripts/dell42-permit-state.mjs']);
  if(changed!==Object.keys(helpers).map(name=>'M\t'+name).join('\n'))throw Error();
  for(const [file,hash] of Object.entries(helpers)){
    if(!git(['ls-tree',target,'--',file]).startsWith('100755 blob ')||digest(bytes(file))!==hash)throw Error();
  }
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
    console.log([value.tree,value.archiveSize,value.fromVersion,value.version,value.format===PLANS50.format?'plans50-maintenance':value.baseline===UNIFIED45.baseline?'unified45-maintenance':'dell42-maintenance','-'].join(' '));
  } else if(mode==='transition50') {
    if(args.length!==2||!sha(args[1]))throw Error();
    plansTransition(...args);
  } else if(mode==='transition') {
    const [base,target]=args;
    if(args.length!==2||!knownBase(base)||!sha(target))throw Error();
    if(base===UNIFIED45.baseline) {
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
  } else if(mode==='history'||mode==='history50') {
    const [source,count]=args;
    if(args.length!==2)throw Error();
    const base=git(['-C',source,'rev-parse','HEAD']);
    if(!knownBase(base))throw Error();
    const presence=base===UNIFIED45.baseline;
    const before=presence?43:42;
    const plans=mode==='history50';
    if(plans&&!presence)throw Error();
    const after=plans?50:presence?UNIFIED45.toMigrations:43;
    if(![String(before),String(after)].includes(count))throw Error();
    git(['-C',source,'-c','core.fileMode=false','diff','--quiet','HEAD','--']);
    const manifest=JSON.parse(readFileSync(join(lib,'migrations-v24.json'),'utf8'));
    const names=Object.keys(manifest);
    if(presence&&(digest(readFileSync(join(lib,'migrations-v24.json')))!==(plans?PLANS50.manifestSha256:presenceManifest)||
       names[43]!==billingName||names[44]!==presenceName||manifest[billingName]!==UNIFIED45.billingMigrationSha256||
       manifest[presenceName]!==UNIFIED45.migrationSha256))throw Error();
    if(names.length!==after||manifest['20261230000100_antenna_starlink']!==DELL42_MIGRATION)throw Error();
    for(const name of names.slice(0,before)) {
      if(!/^[a-z0-9_]+$/.test(name))throw Error();
      if(createHash('sha256').update(readFileSync(join(source,'backend/prisma/migrations',name,'migration.sql'))).digest('hex')!==manifest[name])throw Error();
    }
    const {checkMigrationHistory}=await import('./check-migration-history.mjs');
    checkMigrationHistory(readFileSync(0,'utf8'),Number(count)===before?(presence?'beforeUnified':'beforeDevices'):'complete');
  } else throw Error();
} catch {
  console.error('DELL42_MAINTENANCE_HOLD');
  process.exitCode=1;
}

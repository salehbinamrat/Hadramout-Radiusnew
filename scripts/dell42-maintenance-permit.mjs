// Domain-separated, offline permission for an exact one-time maintenance package.
// No private keys, network requests, file writes or production operations here.
import {createHash,createPublicKey,verify} from 'node:crypto';
export const DELL42_BASE='903835eb662146e8b6b328b6c2bd9bce95645dda';
export const DELL42_MIGRATION='f7b554280b8331331c4c74e5668be05b08e448841ca7172646e93943c627bfd2';
// Distinct signature domain. A 42 permit can never authorize presence, or vice versa.
export const UNIFIED45=Object.freeze({
  format:'hadramout-unified-45/v1',baseline:'9be538d8c438f72fcfedd1dd7bf0deed3dbee0c7',
  fromVersion:'24.0.12',version:'24.0.15',fromMigrations:43,toMigrations:45,
  billingMigrationSha256:'fda165a34658eb2a76cc9e777fdf30a1d054a21104850d969ab6d8d86b750730',
  migrationSha256:'2cc427eb61a9fde4366f1cb8d1b5b63377e27748422e97c88f289fc5e5f5d166',
});
// Distinct domain. Bind the entire ordered manifest, including every
// historical digest, rather than signing only the seventh new migration.
export const PLANS50=Object.freeze({
  format:'hadramout-plans-50/v1',baseline:UNIFIED45.baseline,
  fromVersion:'24.0.12',version:'24.0.15',fromMigrations:43,toMigrations:50,
  manifestSha256:'5738c2623317789c2842ddfd750bcc0320b7db3909ac65b99a617e840dbc1d03',
  migrationSha256:'9740970169c2411fa5353e1063537b8b1540d728a8de2fe0e656ac1045da9dab',
});
export function checkPlansWorker(value,target) {
  if(value.candidate!==target||!Array.isArray(value.candidateChecks)||
     !['valid-signature-wrong-migrations-denied','signed-43-to-50','legacy-radius-after-schema50',
       'immutable-trigger-after-recovery','duplicate-stop-preserved','retirement-blocks-rollback'].every(x=>value.candidateChecks.includes(x)))
    throw Error('missing signed 50 worker proof');
}
const keys=['format','repository','baseline','target','tree','archiveSha256','archiveSize','fromVersion','version',
  'migrationSha256','fromMigrations','toMigrations','publisherSha256','expiresAt'];
const hex=(x,n)=>typeof x==='string'&&new RegExp('^[a-f0-9]{'+n+'}$').test(x);
export function maintenanceMessage(value) {
  const presence=value?.format===UNIFIED45.format;
  const plans=value?.format===PLANS50.format;
  const route=plans?PLANS50:presence?UNIFIED45:{
    format:'hadramout-dell42-maintenance/v1',baseline:DELL42_BASE,fromVersion:'24.0.9',
    migrationSha256:DELL42_MIGRATION,fromMigrations:42,toMigrations:43,
  };
  const fields=plans?[...keys,'manifestSha256']:presence?[...keys,'billingMigrationSha256']:keys;
  if(!value||Array.isArray(value)||Object.keys(value).length!==fields.length||
     !fields.every(k=>Object.hasOwn(value,k))||!Object.entries(route).every(([k,v])=>value[k]===v)||
     value.repository!=='salehbinamrat/Hadramout-Radiusnew'||
     !hex(value.target,40)||value.target===route.baseline||!hex(value.tree,40)||
     !hex(value.archiveSha256,64)||!Number.isSafeInteger(value.archiveSize)||
     value.archiveSize<1||value.archiveSize>256*1024*1024||
     !/^24\.0\.(?:1[1-9]|[2-9][0-9])$/.test(value.version)||
     !hex(value.publisherSha256,64)||!Number.isSafeInteger(value.expiresAt)) throw Error('Invalid maintenance permit');
  return fields.map(k=>String(value[k])).join('\n')+'\n';
}
export function verifyMaintenancePermit(value,signature,publicPem,expected,now=Date.now()) {
  try {
    const message=maintenanceMessage(value);
    const pin=createHash('sha256').update(publicPem).digest('hex');
    const key=createPublicKey(publicPem);
    if(key.asymmetricKeyType!=='ed25519'||!key.export({type:'spki',format:'pem'}).toString().endsWith('\n')||
       key.export({type:'spki',format:'pem'}).toString()!==publicPem.toString()||
       !Number.isSafeInteger(now)||value.expiresAt<=now||value.expiresAt>now+7*86400000||
       pin!==value.publisherSha256||pin!==expected.publisherSha256||
       value.baseline!==expected.installedCommit||value.target!==expected.target||
       value.tree!==expected.tree||value.archiveSha256!==expected.archiveSha256||
       value.archiveSize!==expected.archiveSize||!Buffer.isBuffer(signature)||signature.length!==64) return false;
    return verify(null,Buffer.from(message),key,signature);
  } catch { return false; }
}

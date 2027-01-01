// Domain-separated, offline permission for an exact one-time maintenance package.
// No private keys, network requests, file writes or production operations here.
import {createHash,createPublicKey,verify} from 'node:crypto';
export const DELL42_BASE='903835eb662146e8b6b328b6c2bd9bce95645dda';
export const DELL42_MIGRATION='f7b554280b8331331c4c74e5668be05b08e448841ca7172646e93943c627bfd2';
// Distinct signature domain. A 42 permit can never authorize presence, or vice versa.
export const PRESENCE44=Object.freeze({
  format:'hadramout-central-presence-44/v1',baseline:'9be538d8c438f72fcfedd1dd7bf0deed3dbee0c7',
  fromVersion:'24.0.12',version:'24.0.14',fromMigrations:43,toMigrations:44,
  migrationSha256:'2cc427eb61a9fde4366f1cb8d1b5b63377e27748422e97c88f289fc5e5f5d166',
});
const keys=['format','repository','baseline','target','tree','archiveSha256','archiveSize','fromVersion','version',
  'migrationSha256','fromMigrations','toMigrations','publisherSha256','expiresAt'];
const hex=(x,n)=>typeof x==='string'&&new RegExp('^[a-f0-9]{'+n+'}$').test(x);
export function maintenanceMessage(value) {
  const presence=value?.format===PRESENCE44.format;
  const route=presence?PRESENCE44:{
    format:'hadramout-dell42-maintenance/v1',baseline:DELL42_BASE,fromVersion:'24.0.9',
    migrationSha256:DELL42_MIGRATION,fromMigrations:42,toMigrations:43,
  };
  if(!value||Array.isArray(value)||Object.keys(value).length!==keys.length||
     !keys.every(k=>Object.hasOwn(value,k))||!Object.entries(route).every(([k,v])=>value[k]===v)||
     value.repository!=='salehbinamrat/Hadramout-Radiusnew'||
     !hex(value.target,40)||value.target===route.baseline||!hex(value.tree,40)||
     !hex(value.archiveSha256,64)||!Number.isSafeInteger(value.archiveSize)||
     value.archiveSize<1||value.archiveSize>256*1024*1024||
     !/^24\.0\.(?:1[1-9]|[2-9][0-9])$/.test(value.version)||
     !hex(value.publisherSha256,64)||!Number.isSafeInteger(value.expiresAt)) throw Error('Invalid maintenance permit');
  return keys.map(k=>String(value[k])).join('\n')+'\n';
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

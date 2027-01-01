// Server-side update policy only. No real APK, signing key or installer.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
test('R23 reject changed equal builds, downgrades, foreign package and conflicting signer metadata',t=>{
  assert.equal(process.env.V24_DISPOSABLE_DB,'yes');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'manager-release-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  process.env.SALFANET_APK_DIR=path.join(dir,'meta');
  const fixtures=new Map();
  for(const [file,exports] of [
    ['../src/server/app-version.ts',{getAppDir:()=>dir}],
    ['../src/server/services/apk-meta.ts',{readApkMeta:data=>fixtures.get(data.toString('hex'))??null}],
  ]){
    const filename=require.resolve(file);
    require.cache[filename]={filename,id:filename,loaded:true,exports};
  }
  const {saveApkRelease,downloadsDir,APK_RELEASES}=require('../src/server/services/apk-release.service.ts');
  assert.equal(downloadsDir(),path.join(dir,'frontend','public','downloads'));
  assert.equal(Object.keys(APK_RELEASES).length,5);
  const pkg='id.my.salfa.collector_app';
  const offer=(versionCode,packageName=pkg,signerSha256='lab-a')=>{
    const data=Buffer.from([0x50,0x4b,3,4,fixtures.size]);
    fixtures.set(data.toString('hex'),{packageName,versionCode,signerSha256});
    return saveApkRelease('collector',data);
  };
  assert.equal(offer(46).versionCode,46);
  const file=path.join(downloadsDir(),APK_RELEASES.collector.file);
  const before=fs.readFileSync(file);
  assert.throws(()=>offer(46),/رقم البناء مطابق/);
  assert.throws(()=>offer(45),/أقدم/);
  assert.throws(()=>offer(47,pkg+'.preview'),/معرّف حزمة/);
  assert.throws(()=>offer(47,pkg,'lab-b'),/مفتاح مختلف/);
  assert.deepEqual(fs.readFileSync(file),before);
  assert.equal(offer(47).versionCode,47);
  console.log('PASS R23 metadata-only server test: kept 46 for equal, lower, preview or foreign signer, accepted higher synthetic metadata');
});

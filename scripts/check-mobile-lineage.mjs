// This is a source-lineage check only. An APK and its signing chain must still
// be verified separately before an upgrade can be approved.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
const reference='9be538d8c438f72fcfedd1dd7bf0deed3dbee0c7';
const git=(...args)=>execFileSync('git',['--no-replace-objects',...args],{encoding:'utf8'}).trim();
const head=git('rev-parse','HEAD');
const paths=ref=>git('ls-tree','-r','--name-only',ref,'mobile').split('\n')
  .filter(file=>/^mobile\/[^/]+_app\/android\/app\/build\.gradle(\.kts)?$/.test(file));
const identity=(ref,file)=>{
  const gradle=git('show',ref+':'+file);
  const app=[...gradle.matchAll(/^\s*applicationId\s*=\s*"([\w.]+)"/gm)];
  assert.equal(app.length,1);
  assert.equal((gradle.match(/applicationIdSuffix/g)??[]).length,1);
  assert.ok(gradle.includes('applicationIdSuffix = ".preview"') && gradle.includes('PREVIEW_APK'));
  return app[0][1];
};
const apps=paths(reference);
assert.equal(apps.length,5);
assert.deepEqual(paths(head),apps);
const ids=new Set();
for(const file of apps) {
  // Includes the conditional .preview suffix and release signing configuration.
  assert.equal(git('rev-parse',head+':'+file),git('rev-parse',reference+':'+file));
  const id=identity(head,file);
  assert.equal(id,identity(reference,file));
  ids.add(id);
  console.log('PASS F06',file.split('/')[1],id);
}
assert.equal(ids.size,5);

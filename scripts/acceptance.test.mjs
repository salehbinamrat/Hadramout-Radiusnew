import assert from 'node:assert/strict';
import test from 'node:test';
import {manifest, record, summary, verify, validateManifest, parseTap} from './acceptance.mjs';
const sha='a'.repeat(40);
const body='TAP version 13\nok 1 - fixture\n1..1\n# tests 1\n# pass 1\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n';
const report=summary(manifest,sha,manifest.map(r=>record(r,sha,body)));
test('complete fixture verifies but supplies no field evidence',()=>{
  assert.equal(verify(manifest,report,sha,()=>body),8);
  assert.ok(manifest.every(r=>r.field.state==='BLOCKED'));
});
test('missing or modified artifacts and missing test results fail',()=>{
  assert.throws(()=>verify(manifest,report,sha,()=>undefined));
  assert.throws(()=>verify(manifest,report,sha,()=>body+'edited'));
  assert.throws(()=>verify(manifest,{...report,results:[]},sha,()=>body));
});
test('duplicate identifiers, missing phases and unregistered sources fail',()=>{
  const rows=structuredClone(manifest);
  rows[1].id=rows[0].id;
  assert.throws(()=>validateManifest(rows),/duplicate/);
  assert.throws(()=>validateManifest(manifest.slice(1)));
  assert.throws(()=>validateManifest(manifest.map(r=>({...r,references:['X99']}))));
});
test('foreign checkout and stale result SHA fail',()=>{
  assert.throws(()=>verify(manifest,report,'b'.repeat(40),()=>body));
  const stale=structuredClone(report);
  stale.results[1].sha='c'.repeat(40);
  assert.throws(()=>verify(manifest,stale,sha,()=>body));
});
test('skips, empty suites, manual PASS flags and missing test rows fail',()=>{
  for(const invalid of ['PASS',body.replace('skipped 0','skipped 1'),body.replace('tests 1','tests 0'),body.replace('ok 1','not ok 1')])
    assert.throws(()=>parseTap(invalid));
});

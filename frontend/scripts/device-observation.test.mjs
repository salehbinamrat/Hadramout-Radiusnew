import test from 'node:test';
import assert from 'node:assert/strict';
import {ageLabel, compareMetric, measuredTraffic} from '../src/lib/device-observation.ts';

test('live panel labels unknown, future and stale timestamps without inferring an outage',()=>{
  const now = Date.parse('2026-02-03T04:00:00Z');
  assert.match(ageLabel('bad',now),/غير متاح/);
  assert.match(ageLabel(now+61000,now),/متقدم/);
  assert.match(ageLabel(now-899999,now),/خلال/);
  assert.match(ageLabel(now-900000,now),/قديمة/);
});
test('no fabricated zero or partial total when sorting unsupported radio measurements',()=>{
  assert.equal(measuredTraffic({txMbps:100,rxMbps:null}),null);
  assert.equal(measuredTraffic({txMbps:0,rxMbps:0}),0);
  assert.equal(measuredTraffic({txMbps:Infinity,rxMbps:0}),null);
  assert.equal(measuredTraffic({txMbps:Number.MAX_VALUE,rxMbps:Number.MAX_VALUE}),null);
  assert.deepEqual([null,-42,0,-88].sort((a,b)=>compareMetric(a,b)),[-88,-42,0,null]);
  assert.deepEqual([null,0,3].sort((a,b)=>compareMetric(a,b,true)),[3,0,null]);
});

import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {quotaBytes,exactQuota,units} from '../src/lib/quota-units.ts';
test('M25 M27 exact decimal and IEC quotas and lossless edits',()=>{
  assert.equal(quotaBytes('3000','MB'),'3000000000');
  assert.equal(quotaBytes('٣٠٠٠','MiB'),'3145728000');
  assert.equal(quotaBytes('٠٫٥','GiB'),'536870912');
  assert.deepEqual(exactQuota('536870912','GiB'),{value:'0.5',unit:'GiB'});
  assert.throws(()=>exactQuota(Number.MAX_SAFE_INTEGER+1));
  for(const unit of Object.keys(units)){
    const b=quotaBytes('12345',unit);
    assert.deepEqual(exactQuota(b,unit),{value:'12345',unit});
  }
  assert.equal(quotaBytes('9223372036854775807','B'),'9223372036854775807');
  for(const bad of ['9223372036854775808','0','-1','0.1','NaN','','1e4'])assert.equal(quotaBytes(bad,'B'),null);
});

test('C07 M25 store and network manager use identical paid edition quotas',()=>{
  const fixture=new URL('../../mobile/collector_app/test/fixtures/store-rights.json',import.meta.url);
  for(const offer of JSON.parse(readFileSync(fixture,'utf8'))){
    assert.deepEqual(exactQuota(offer.quota,offer.unit),{value:'3000',unit:offer.unit});
    assert.equal(quotaBytes('3000',offer.unit),offer.quota);
  }
});

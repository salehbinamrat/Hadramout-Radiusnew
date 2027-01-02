import assert from 'node:assert/strict';
import test from 'node:test';
import {retryVoucherTransaction} from '../src/server/services/voucher-transaction.ts';

test('a rolled-back voucher transaction restarts on structured lock conflicts', async () => {
  for (const error of [
    {code:'P2034'},
    {code:'P2010',meta:{code:'1205'}},
    {code:'P2010',meta:{driverAdapterError:{cause:{originalCode:1213}}}},
    {name:'DriverAdapterError',cause:{originalCode:'1020'}},
  ]) {
    let calls = 0;
    const receipt = await retryVoucherTransaction(async () => {
      if (++calls === 1) throw error;
      return 'same-voucher';
    });
    assert.equal(receipt,'same-voucher');
    assert.equal(calls,2);
  }
});

test('stop after the fourth failed attempt and preserve the original failure', async () => {
  const conflict = Object.assign(new Error(),{code:'P2034'});
  let calls = 0;
  await assert.rejects(retryVoucherTransaction(async () => {
    calls++;
    throw conflict;
  }),error => error === conflict);
  assert.equal(calls,4);
});

test('cash sales never retry permission, receipt collision, stale price or unknown result', async () => {
  for (const error of [
    {status:403},{status:409},{code:'P2002'},{code:'P2028'},new Error('1020'),
    {code:'P2010',meta:{code:'1062'}},{cause:{originalCode:'1020'}},
  ]) {
    let calls = 0;
    await assert.rejects(retryVoucherTransaction(async () => {
      calls++;
      throw error;
    }),caught => caught === error);
    assert.equal(calls,1);
  }
});

test('measure conflict retries without disclosing failed SQL or request data', async()=>{
  const events=[];
  const counter=(await import('node:diagnostics_channel')).channel('hadramout.voucher.transaction.retry');
  const record=event=>events.push(event);
  counter.subscribe(record);
  try{
    let first=true;
    await retryVoucherTransaction(async()=>{
      if(first){first=false;throw {code:'P2010',meta:{code:1020,query:'test-only'}};}
    });
    await assert.rejects(retryVoucherTransaction(async()=>{throw Error('permission');}));
    assert.deepEqual(events,[{attempt:1}]);
  }finally{counter.unsubscribe(record);}
});

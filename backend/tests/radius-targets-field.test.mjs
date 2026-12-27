import test from 'node:test';
import assert from 'node:assert/strict';
import { radiusTargetsForScope } from '../src/server/services/radius/access-policy.ts';

test('NAS aliases shared with other sites are excluded even with one router selected', async () => {
  const a = { id:'a', authMode:'radius', isActive:true, nasname:'192.0.2.1', ipAddress:'192.0.2.2', coaPort:1700 };
  const b = { ...a, id:'b', nasname:'192.0.2.3', ipAddress:a.nasname };
  let directory = [a,b];
  const db = {router:{findMany:async ({select})=>{
    assert.equal(select.secret,undefined);
    return directory;
  }}};
  for (const extra of [{},{isActive:false},{authMode:'local'}]) {
    directory=[a,{...b,...extra}];
    const targets=await radiusTargetsForScope(db,[a]);
    assert.deepEqual([...targets.keys()],[a.ipAddress]);
    assert.equal(targets.get(a.ipAddress),a);
  }
  directory=[{...a,nasname:'192.0.2.8'}];
  assert.equal((await radiusTargetsForScope(db,[a])).size,0);
  directory=[a];
  assert.deepEqual([...await radiusTargetsForScope(db,[a])],[[a.nasname,a],[a.ipAddress,a]]);
});

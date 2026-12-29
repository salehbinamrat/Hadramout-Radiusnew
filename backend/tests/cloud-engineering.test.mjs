import test from 'node:test';
import assert from 'node:assert/strict';
import {prefixIssue,transferAddress} from '../src/server/services/network/site-prefix.ts';
import {suggestNextSlot,gatewayBootstrap} from '../src/server/services/network/remote-site-planner.ts';

function gateway(index){
  return {id:'gw_'+String(index).padStart(24,'0'),hub:'10.90.'+index+'.1',dell:'10.90.'+index+'.2'};
}
function binding(slot,g,ip){
  return {kind:'v7',slot,onboardingMode:g.id,tunnelIp:ip,nasSourceIp:ip,hubTunnelIp:g.hub,
    dellTunnelIp:g.dell,lanPrefix:'192.168.7.0/24'};
}
test('overlapping customer LANs require a pair of managed isolated host identities',()=>{
  const a=binding(3,gateway(1),'10.90.1.3'), b=binding(4,gateway(2),'10.90.2.4');
  assert.equal(prefixIssue(a,[b]),null);
  for(const extra of [{kind:'relay'},{onboardingMode:'management_only'},{nasSourceIp:'192.168.7.1'},{lanPrefix:'10.90.1.0/24'}]){
    assert.ok(prefixIssue(a,[{...b,...extra}]));
    assert.ok(prefixIssue({...b,...extra},[a]));
  }
});
for(const count of [10,50,100,500])test('managed site allocation across isolated pools '+count,()=>{
  const rows=[];
  for(let n=0;n<count;n++){
    const g=gateway(Math.floor(n/252)+1), slot=suggestNextSlot(rows.map(s=>s.slot),true);
    const site=binding(slot,g,'');
    const ip=transferAddress(site,g,rows);
    assert.equal(ip,'10.90.'+(Math.floor(n/252)+1)+'.'+(3+n%252));
    rows.push(binding(slot,g,ip));
  }
  assert.equal(new Set(rows.map(r=>r.tunnelIp)).size,count);
  if(count===500){
    assert.equal(suggestNextSlot(rows.map(s=>s.slot)),null);
    assert.equal(transferAddress(rows.at(-1),gateway(1),rows),null);
    const script=gatewayBootstrap({...rows.at(-1),hubPublicIp:'8.8.8.8',wgPort:51820,apiPort:8729,existingPeer:false},Buffer.alloc(32,17).toString('base64'));
    assert.match(script,/hr-site-502/);
    assert.doesNotMatch(script,/0\.0\.0\.0\/0|::\/0|masquerade|mangle|\/ip\/route\/add.*dst-address=0|\/ip\/dhcp|\/ip\/dns/i);
  }
});


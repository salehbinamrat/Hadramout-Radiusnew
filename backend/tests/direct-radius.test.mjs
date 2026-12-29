import test from 'node:test';
import assert from 'node:assert/strict';
import {directConnection, pathIssue, safeNasKey} from '../src/server/services/network/direct-radius.ts';
const hosts=[{dev:'eth0',address:'192.168.40.9',mask:'255.255.255.0'}];
const plan=directConnection.parse({method:'LAN_DIRECT',serverIp:hosts[0].address,service:'hotspot'});
const check=(target, config={}, route=async dst=>({dst,dev:'eth0'})) =>
  pathIssue({...plan,...config},'192.168.40.1',target,3799,hosts,route);
test('direct and private routed paths without AWS, VPN or API',async()=>{
  assert.equal(await check('192.168.40.8'),null);
  const routed=async dst=>({dst,dev:'eth0',gateway:'192.168.40.254'});
  assert.ok(await check('172.18.2.1',{},routed));
  assert.equal(await check('172.18.2.1',{method:'PRIVATE_ROUTED'},routed),null);
});
test('source, port, device, routes and server must be coherent',async()=>{
  for(const invalid of ['127.0.0.1','192.168.40.9','192.168.40.255','192.168.40.0','8.8.8.8','bad'])
    assert.ok(await check(invalid));
  for(const invalid of [{serverIp:'192.168.40.22'},{accountingPort:1812},{backupIp:'192.168.40.3'}])
    assert.ok(await check('192.168.40.8',invalid));
  assert.ok(await check('192.168.40.8',{},async()=>{throw Error()}));
  assert.equal(safeNasKey('enc:v1:untrusted-input'),false);
  assert.equal(safeNasKey('a'.repeat(97)),false);
});

import {prefixIssue} from '../src/server/services/network/site-prefix.ts';
test('cloud prefixes reject containment and reserved addresses, permit non-overlap',()=>{
 const a={lanPrefix:'172.19.0.0/20',tunnelIp:'10.1.0.3',nasSourceIp:'10.1.0.3',hubTunnelIp:'10.1.0.1',dellTunnelIp:'10.1.0.1'};
 const b={...a,tunnelIp:'10.1.0.4',nasSourceIp:'10.1.0.4'};
 for(const lanPrefix of ['172.19.15.0/24','172.19.0.0/16','10.1.0.0/24','192.168.0.4/24','0.0.0.0/0'])
  assert.ok(prefixIssue({...b,lanPrefix},[a]));
 assert.equal(prefixIssue({...b,lanPrefix:'172.19.16.0/24'},[a]),null);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {localServers,directConnection, pathIssue, safeNasKey} from '../src/server/services/network/direct-radius.ts';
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
test('filter unsuitable addresses, keep valid point-to-point links and distinguish tunnels',async()=>{
  const row=(address,netmask='255.255.255.0')=>({address,netmask,internal:false});
  const items=localServers({eth1:[row('10.2.1.0'),row('10.2.1.255'),row('10.2.1.1'),row('10.3.0.0','255.255.255.254')],
    wg0:[row('192.168.40.9')],docker0:[row('10.9.1.1')],eth2:[row('172.16.1.1','255.0.255.0')]});
  assert.deepEqual(items.map(i=>i.address),['10.2.1.1','10.3.0.0','192.168.40.9']);
  assert.ok(await pathIssue(plan,'192.168.40.1','192.168.40.1',3799,items,async dst=>({dst,dev:'wg0'})));
  assert.ok(await check('192.168.40.255',{method:'PRIVATE_ROUTED'}));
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

import {pinnedPath} from '../src/server/services/network/standalone-path.ts';
test('AWS_ONLY manual admission needs exact peer ownership, a bound service address, recent handshake and all return paths',()=>{
 const targets=['10.2.3.9','192.168.60.1'],hub='10.2.3.1';
 const live={interfaceUp:true,localIp:hub,peerMatched:true,siteHandshakeAgeSec:45};
 const sites=Object.fromEntries(targets.map(ip=>[ip,{returnRouteReady:true,inAllowedIps:true}]));
 const check=patch=>pinnedPath({ok:true,live:{...live,...patch},sites},hub,targets);
 assert.equal(check({}),true);
 for(const patch of [{peerMatched:false},{peerMatched:undefined},{localIp:'10.2.3.4'},{siteHandshakeAgeSec:181},{siteHandshakeAgeSec:-1}])
   assert.equal(check(patch),false);
 sites[targets[1]].returnRouteReady=false;
 assert.equal(check({}),false);
});
import {nasSecretInUse} from '../src/server/services/network/nas-secret.ts';
import {encryptSecret} from '../src/server/crypto/secret-vault.ts';
import {randomUUID} from 'node:crypto';
test('unique NAS key across legacy and sealed rows, pagination and own rotation',async t=>{
  const env=process.env;
  const old=env.SECRETS_ENCRYPTION_KEY;
  t.after(()=>{if(old===undefined)delete env.SECRETS_ENCRYPTION_KEY;else env.SECRETS_ENCRYPTION_KEY=old});
  env.SECRETS_ENCRYPTION_KEY=randomUUID();
  const key=randomUUID();
  const rows=Array.from({length:129},(_,i)=>({id:String(i+100),secret:i===128?encryptSecret(key):randomUUID()}));
  const tx={router:{findMany:({where:{id:{gt,not}},take})=>rows.filter(x=>x.id>gt&&x.id!==not).slice(0,take)}};
  assert.equal(await nasSecretInUse(tx,key),true);
  assert.equal(await nasSecretInUse(tx,key,'228'),false);
  assert.equal(await nasSecretInUse(tx,rows[4].secret),true);
  assert.equal(await nasSecretInUse(tx,randomUUID()),false);
});

test('match the kernel private prefix and link mask on multi-address routed networks',async()=>{
  const routed={...plan,method:'PRIVATE_ROUTED'};
  const paths=(prefix,target='10.45.0.255',interfaces=hosts)=>pathIssue(routed,target,target,3799,interfaces,
    async dst=>({dst,dev:'eth0',prefix}));
  assert.equal(await paths('10.45.0.0/23'),null);
  assert.equal(await paths('10.45.0.254/31'),null);
  assert.equal(await paths('10.45.0.255'),null);
  for(const prefix of ['10.45.0.0/24','10.0.0.0/7','10.3.0.0/16','10.45.0.0/33','default','10.45.0.0/23/1'])
    assert.ok(await paths(prefix));
  assert.ok(await paths('10.45.0.0/23','10.45.0.255',[...hosts,{...hosts[0],dev:'other'}]));
  assert.ok(await paths('172.16.0.0/11','172.17.0.1'));
  assert.ok(await paths('192.168.0.0/15','192.168.2.1'));
});

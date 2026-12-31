import assert from 'node:assert/strict';
import test from 'node:test';
import { pppBootstrap, pppMatches, disabledBootstrap } from '../src/server/managed-links.ts';
import { gatewayBootstrap } from '../src/server/services/network/remote-site-planner.ts';

const g={hub:'10.91.20.1',dell:'10.91.20.2',iface:'hrwg',port:51820,host:'8.8.8.8'};
const s={kind:'v6_l2tp',slot:9,tunnelIp:'10.91.20.9',nasSourceIp:'10.91.20.9',apiPort:8729,
  routerOsVersion:'6.49.20',wgPort:g.port,hubPublicIp:g.host,dellTunnelIp:g.dell,
  hubTunnelIp:g.hub,wgInterface:g.iface,coaPort:3799,existingPeer:false};

test('a v6 binding never claims a WireGuard peer or a different NAS',()=>{
  assert.ok(pppMatches(g,s));
  for(const bad of [{kind:'v7'},{existingPeer:true},{wgPublicKey:'x'},{routerOsVersion:'v6-l2tp'},
    {routerOsVersion:'7.15.1'},{nasSourceIp:'10.91.20.10'},{hubPublicIp:'8.8.8.9'},
    {apiPort:48962},{slot:1},{wgInterface:'other'},{coaPort:1701}]){
    assert.equal(pppMatches(g,{...s,...bad}),false);
  }
});

test('v6 bootstrap gates board and version, creates only disabled resources',()=>{
  const script=pppBootstrap(g,s,'RB Lab');
  assert.match(script,/board-name.*RB Lab/);
  assert.match(script,/6\.49\.20/);
  assert.match(script,/use-ipsec=yes allow=mschap2 add-default-route=no use-peer-dns=no disabled=yes/);
  assert.match(script,/dst-address=10\.91\.20\.2\/32 gateway=hr-ppp-9 disabled=yes/);
  assert.doesNotMatch(script,/password|secret|pptp|hotspot|pppoe|\/ip firewall|\/radius|0\.0\.0\.0\/0/i);
  assert.equal(pppBootstrap(g,s,'x"; :put "unexpected'),'');
});

test('v7 manual and enrollment scripts preserve key generation but defer activation',()=>{
  const pub=Buffer.alloc(32,7).toString('base64');
  for(const enrollment of [undefined,{origin:'https://join.example.test',site:'c'+'b'.repeat(24),request:'3'.repeat(48),resend:false}]){
    const script=disabledBootstrap(gatewayBootstrap({...s,kind:'v7'},pub,enrollment));
    assert.match(script,/wireguard\/add .*disabled=yes/);
    assert.doesNotMatch(script,/wireguard\/enable/);
    assert.match(script,/allowed-address=10\.91\.20\.2\/32/);
  }
  assert.throws(()=>disabledBootstrap('/interface/wireguard/add disabled=yes\n /interface/wireguard/enable 0'));
});

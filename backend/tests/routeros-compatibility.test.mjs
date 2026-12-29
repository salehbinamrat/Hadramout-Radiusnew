import test from 'node:test';
import assert from 'node:assert/strict';
import { routerOsVersion } from '../src/lib/routeros-version.ts';
import { generateRemoteSiteSnippets, resolveRouterProfile, validateRemoteSitePlan } from '../src/server/services/network/remote-site-planner.ts';

const viaRelay = {
  name: 'تريم', slot: 3, kind: 'relay', hubPublicIp: '1.1.1.1', wgInterface: 'hrwg',
  hubTunnelIp: '10.71.0.1', dellTunnelIp: '10.71.0.2', tunnelIp: '10.71.0.3',
  nasSourceIp: '192.168.16.1', wgPort: 51820, apiPort: 8728, coaPort: 1700, radiusEnabled: false,
};

test('RouterOS inventory accepts multiple release families, future versions and unknown via relay', () => {
  for (const [label, version] of [
    ['RouterOS v2.9.51', '2.9.51'], ['3.30', '3.30'], ['4.17', '4.17'], ['5.26', '5.26'],
    ['6.42.12 (bugfix)', '6.42.12'], ['6.49.17 (long-term)', '6.49.17'],
    ['v7.14.3', '7.14.3'], ['7.15.3 (stable)', '7.15.3'], ['7.20rc4 (testing)', '7.20rc4'],
    ['7.21beta2 (development)', '7.21beta2'], ['8.0', '8.0'], ['10.4.22', '10.4.22'],
  ]) {
    assert.equal(routerOsVersion(label), version);
    assert.equal(resolveRouterProfile('relay', label), version);
    const site = { ...viaRelay, routerOsVersion: label };
    assert.deepEqual(validateRemoteSitePlan(site, []), []);
    const plan = generateRemoteSiteSnippets(site);
    assert.equal(plan.optionalRadiusSteps, null);
    assert.match(plan.awsHubSteps, /-d 192\.168\.16\.1\/32 -p tcp --dport 8728/);
    assert.doesNotMatch(plan.awsHubSteps, /-d 10\.71\.0\.3\/32 -p tcp/);
    assert.doesNotMatch(plan.remoteDeviceSteps, /\/interface[ /]wireguard|\/interface l2tp-client|\/radius add/);
  }
  assert.equal(resolveRouterProfile('relay'), 'any-relay');
  for (const value of ['any-relay', 'v6-relay']) assert.equal(resolveRouterProfile('relay', value), value);
  for (const value of [null, '', '0.1', '7.18\n/quit', '7.1.0; /quit', 'v7.12 (private)', '12345678901234567']) {
    assert.equal(routerOsVersion(value), null);
  }
});

test('incompatible direct modes fail before any command, preserving saved working profiles', () => {
  for (const [kind, label] of [['v7', '6.49.17'], ['v7', 'any-relay'], ['v6_l2tp', '5.26'], ['relay', 'v7.15+']]) {
    const plan = { ...viaRelay, kind, routerOsVersion: label, radiusEnabled: true };
    assert.equal(resolveRouterProfile(kind, label), null);
    assert.ok(validateRemoteSitePlan(plan, []).length);
    assert.doesNotMatch(generateRemoteSiteSnippets(plan).remoteDeviceSteps, /\//);
    assert.equal(generateRemoteSiteSnippets(plan).optionalRadiusSteps, null);
  }
  for (const version of ['v7', 'v7.15+', 'v7.0-7.14', '7.9', '7.18.2']) {
    const plan = { ...viaRelay, kind: 'v7', nasSourceIp: viaRelay.tunnelIp, routerOsVersion: version, radiusEnabled: true };
    assert.deepEqual(validateRemoteSitePlan(plan, []), []);
    assert.match(generateRemoteSiteSnippets(plan).remoteDeviceSteps, /\/interface\/wireguard\/add/);
  }
  assert.equal(resolveRouterProfile('v6_l2tp', 'v6-l2tp'), 'v6-l2tp');
  const relay = generateRemoteSiteSnippets({ ...viaRelay, radiusEnabled: true });
  assert.match(relay.optionalRadiusSteps, /incoming set accept=yes port=1700/);
  assert.doesNotMatch(relay.optionalRadiusSteps, /require-message-auth=no/);
});

test('crossed relay and NAS aliases, reserved endpoints and multiline labels are refused', () => {
  for (const [field, value] of [['nasSourceIp', viaRelay.hubTunnelIp], ['nasSourceIp', viaRelay.dellTunnelIp],
    ['nasSourceIp', viaRelay.tunnelIp], ['name', 'router\nsecond line']]) {
    assert.ok(validateRemoteSitePlan({ ...viaRelay, [field]: value }, []).length);
  }
  for (const peer of [{tunnelIp:viaRelay.nasSourceIp}, {nasSourceIp:viaRelay.tunnelIp}]) {
    assert.ok(validateRemoteSitePlan(viaRelay, [peer]).length);
  }
});

test('a standalone site needs a single service address and never returns a private RADIUS credential',()=>{
  for(const kind of ['relay','v7','v6_l2tp']){
    const input={...viaRelay,kind,awsOnly:true,dellTunnelIp:viaRelay.hubTunnelIp,
      nasSourceIp:kind==='relay'?viaRelay.nasSourceIp:viaRelay.tunnelIp,radiusEnabled:true,radiusSecretPlaceholder:'must-stay-server-side'};
    assert.deepEqual(validateRemoteSitePlan(input,[]),[]);
    const plan=generateRemoteSiteSnippets(input);
    assert.doesNotMatch(Object.values(plan).join(" "),/must-stay-server-side|Dell|FORWARD|0\.0\.0\.0\/0|ip_forward|10\.71\.0\.1\/32, ?10\.71\.0\.1/i);
    assert.match(plan.optionalRadiusSteps,/address=10\.71\.0\.1 secret="<UNIQUE_RADIUS_SECRET>"/);
    assert.ok(validateRemoteSitePlan({...input,awsOnly:false},[]).length);
    assert.ok(validateRemoteSitePlan({...input,dellTunnelIp:'10.71.0.5'},[]).length);
  }
});
test('hybrid templates also ignore credentials supplied to legacy planner calls',()=>{
  const plan=generateRemoteSiteSnippets({...viaRelay,radiusEnabled:true,radiusSecretPlaceholder:'must-stay-server-side'});
  assert.doesNotMatch(JSON.stringify(plan),/must-stay-server-side/);
  assert.match(plan.awsHubSteps,/FORWARD/);
});

test('v6 and v7 plans are scoped, fail before mutation without local credentials, and leave activation manual',()=>{
  for(const awsOnly of [true,false]){
    const common={...viaRelay,awsOnly,managementRequested:false,nasSourceIp:viaRelay.tunnelIp,
      dellTunnelIp:awsOnly?viaRelay.hubTunnelIp:viaRelay.dellTunnelIp};
    for(const [kind,routerOsVersion] of [['v6_l2tp','RouterOS v6.49.17 (long-term)'],['v6_l2tp','7.17'],['v7','RouterOS v7.18.2 (stable)']]){
      const plan={...common,kind,routerOsVersion};
      assert.deepEqual(validateRemoteSitePlan(plan,[]),[]);
      const {remoteDeviceSteps:steps,awsHubSteps}=generateRemoteSiteSnippets(plan);
      const active=steps.split('\n').filter(line=>!line.startsWith('#')).join('\n');
      assert.doesNotMatch(active,/firewall|0\.0\.0\.0\/0|enable |disabled=no|\/radius|private-key|\/ppp aaa/);
      assert.doesNotMatch(awsHubSteps,/--dport 8728/);
      assert.match(active,/disabled=yes/);
      assert.ok(active.includes('dst-address='+plan.dellTunnelIp+'/32'));
      assert.match(active,/Review existing.+[\s\S]+disabled=yes/);
      if(kind==='v6_l2tp'){
        assert.match(active,/Set L2TP credentials[\s\S]+l2tp-client add/);
        assert.match(active,/use-ipsec=yes ipsec-secret=\$hrPsk allow=mschap2 add-default-route=no use-peer-dns=no/);
        assert.doesNotMatch(active,/wireguard|<SITE|<HUB/i);
        for(const stale of [{wgPublicKey:'stale'},{existingPeer:true}])
          assert.ok(validateRemoteSitePlan({...plan,...stale},[]).length);
      }else{
        assert.match(active,/Set hub public key locally[\s\S]+wireguard\/add/);
        assert.match(active,/persistent-keepalive=25s/);
        const allowed=awsOnly?'10.71.0.1/32':'10.71.0.1/32,10.71.0.2/32';
        assert.ok(active.includes('allowed-address='+allowed+' '));
      }
    }
  }
});
test('existing peers are read only, and an unprivileged Linux relay never opens RouterOS API',()=>{
  for(const kind of ['relay','v7']){
    const {remoteDeviceSteps}=generateRemoteSiteSnippets({...viaRelay,kind,existingPeer:true});
    assert.doesNotMatch(remoteDeviceSteps,/\/add| add |PrivateKey|firewall/);
  }
  const {remoteDeviceSteps}=generateRemoteSiteSnippets({...viaRelay,managementRequested:false});
  assert.match(remoteDeviceSteps,/Review existing service route[\s\S]+gateway=\$relayIp/);
  assert.doesNotMatch(remoteDeviceSteps,/firewall|8728/);
});

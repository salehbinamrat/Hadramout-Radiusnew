import test from 'node:test';
import assert from 'node:assert/strict';
import {
  sanitizeWgLabel,
  findOverlappingCidr,
  generateWireGuardMikroTikScript,
  generateL2tpMikroTikScript,
} from '../src/lib/mikrotik-vpn-script.ts';

test('sanitizeWgLabel strips newlines and INI injection chars', () => {
  const malicious = 'Branch1\n[Peer]\nPublicKey=AAA=\nPostUp=id';
  const clean = sanitizeWgLabel(malicious);
  assert.ok(!clean.includes('\n'));
  assert.ok(!clean.includes('[Peer]'));
  assert.ok(!clean.includes('='));
  assert.ok(clean.startsWith('Branch1'));
});

test('findOverlappingCidr detects duplicate or overlapping LAN subnets', () => {
  const hit = findOverlappingCidr(['192.168.88.0/24'], ['10.200.0.2/32', '192.168.88.0/24']);
  assert.ok(hit !== null);
  assert.equal(hit.candidate, '192.168.88.0/24');

  const supersetHit = findOverlappingCidr(['192.168.88.128/25'], ['192.168.88.0/24']);
  assert.ok(supersetHit !== null);

  const ok = findOverlappingCidr(['192.168.89.0/24'], ['10.200.0.2/32', '192.168.88.0/24']);
  assert.equal(ok, null);
});

test('generateWireGuardMikroTikScript enforces strict Split-Tunnel and CGNAT resilience', () => {
  const script = generateWireGuardMikroTikScript({
    profile: 'v7_cgnat_dualwan',
    label: 'Starlink Branch 1',
    serverPublicIp: '203.0.113.10',
    serverPublicKey: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
    wgPort: 51820,
    gatewayIp: '10.200.0.1',
    vpnIp: '10.200.0.5',
    clientPrivateKey: 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB=',
    presharedKey: 'CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC=',
    radiusSecret: 'sec123',
    requireMessageAuth: true,
    coaPort: 3799,
  });

  assert.ok(!script.includes('0.0.0.0/0'), 'Must NEVER emit full-tunnel 0.0.0.0/0');
  assert.ok(script.includes('allowed-address=10.200.0.1/32'));
  assert.ok(script.includes('mtu=1380'));
  assert.ok(script.includes('new-mss=1340'));
  assert.ok(script.includes('persistent-keepalive=25s'));
  assert.ok(script.includes('preshared-key="CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC="'));
  assert.ok(script.includes('src-address=10.200.0.5'));
  assert.ok(script.includes('require-message-auth=yes-for-request-response'));
  assert.ok(script.includes('Hadramout-WG-Output-Pin'));
});

test('generateL2tpMikroTikScript enforces add-default-route=no and MTU 1400', () => {
  const script = generateL2tpMikroTikScript({
    label: 'Old Router v6',
    serverPublicIp: '203.0.113.10',
    username: 'nas-old-1234',
    password: 'StrongPassword99',
    ipsecPsk: 'MyPskSecret123',
    gatewayIp: '10.201.0.1',
    vpnIp: '10.201.0.10',
  });
  assert.ok(script.includes('add-default-route=no'));
  assert.ok(script.includes('use-ipsec=yes'));
  assert.ok(script.includes('max-mtu=1400 max-mru=1400'));
  assert.ok(script.includes('src-address=10.201.0.10'));
});

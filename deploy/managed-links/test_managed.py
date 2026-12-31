"""CPU-only contract checks. No network, real credentials or system files."""
from pathlib import Path
import os
import secrets
import sys
import tempfile
import unittest
from unittest.mock import patch

here = Path(__file__).resolve().parent
sys.path.insert(0, str(here))
import managed as m
import provision as p


class Contract(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        m.b = m.library(here.parents[1] / 'frontend/vps-install/hr_gateway.py')
        m.b.ROOT = Path(temp.name)
        m.b.WG_DIR = m.b.ROOT
        (m.b.WG_DIR/'wg0.conf').write_text('[Interface]\n')
        self.g = dict(hub='10.71.1.1', dell='10.71.1.2', iface='wg0', pin='a'*64,
                      public='A'*42+'E=', port=51820)
        self.s = dict(slot=8, id='c'+'a'*24, ip='10.71.1.8', nas='10.71.1.8',
                      api=8729, coa=3799, radius=False)
        self.row = dict(site=self.s, gateway=self.g, enabled=True, link=dict(index=25))

    def test_denied(self):
        for extra in [dict(radius=1), dict(key='key'), dict(slot=1), dict(api=48962),
                      dict(ip=self.g['hub']), dict(ip='10.71.2.8',nas='10.71.2.8'),
                      dict(nas='10.71.1.9'), dict(coa=1701), dict(id='../../x')]:
            with self.assertRaises(ValueError):
                m.validate(self.g, dict(self.s, **extra))
        for extra in [dict(slot=7), dict(api=8728), dict(id='c'+'b'*24)]:
            with self.assertRaises(ValueError):
                m.binding(self.g, dict(self.s, **extra), {self.s['id']: self.row})

    def test_guard(self):
        rules = m.rules(self.g, {'x': self.row})
        self.assertIn('iif 25 oifname "wg0" ip saddr 10.71.1.8 ip daddr 10.71.1.2 tcp sport 8729 ct state established', rules)
        self.assertIn('ipsec in reqid 24261 accept\n  udp dport 1701 drop', rules)
        self.assertIn('ipsec out reqid 24261 accept\n  udp sport 1701 drop', rules)
        self.assertIn('iifname "ppp*" drop', rules)
        self.assertNotRegex(rules, '1812|1813|3799|masquerade|snat|dnat')
        self.s['radius'] = True
        self.assertIn('udp dport { 1812, 1813 }', m.rules(self.g, {'x': self.row}))
        self.row['enabled'] = False
        self.assertNotIn(self.s['ip'], m.rules(self.g, {'x': self.row}))
        with patch.object(m, 'digest', return_value='foreign'), self.assertRaisesRegex(ValueError, 'GUARD_DRIFT'):
            m.guard(self.g, {}, True)

    def test_collision(self):
        with patch.object(m.b,'anchor',return_value=('hub',{'hub':[]})), \
             patch.object(m.b,'run',return_value='wg0'), patch.object(m,'json_run',side_effect=[[],[
                 {'dst':'10.71.0.0/16','table':122,'dev':'vlan9'}]]):
            with self.assertRaisesRegex(ValueError, 'ROUTE_CONFLICT'):
                m.inventory(self.g, self.s, False, None)
            (m.b.WG_DIR/'old.conf').write_text('[Peer]\nAllowedIPs=10.71.1.0/24\n')
            with self.assertRaisesRegex(ValueError, 'PERSISTENT_CONFLICT'):
                m.inventory(self.g, self.s, False, None)

    def test_no_replay_or_protocol_confusion(self):
        secret = secrets.token_hex(32)
        for name, obj in [('gateway', self.g), ('auth', {'secret': secret}), ('dell', 'peer')]:
            m.b.save(name, obj)
        msg = dict(protocol='hr-ppp-2', id=m.b.gateway(self.g), nonce='a'*32, at=100, op='apply',site=self.s)
        request = dict(msg, mac=m.b.signed(secret, msg))
        with patch.object(m.b,'anchor',return_value=('peer',{})),patch.object(m,'aws',return_value={}) as call:
            for extra in [dict(op='rollback'), dict(protocol='v1'), dict(nonce='b'*32),dict(action='apply')]:
                with self.assertRaises(ValueError):
                    m.receive(dict(request, **extra), 100)
            with self.assertRaisesRegex(ValueError,'STALE'):
                m.receive(request, 161)
            m.receive(request, 100)
            with self.assertRaisesRegex(ValueError,'REPLAY'):
                m.receive(request, 100)
            call.assert_called_once()
            m.b.save('auth',{'revoked':True})
            with self.assertRaisesRegex(ValueError,'NOT_PAIRED'):
                m.receive(request,100)

    def test_reservation_cannot_take_a_suspended_ppp_address(self):
        m.b.save(m.STATE, {'old': dict(self.row, enabled=False)})
        for field in [dict(ip='10.71.1.8', slot=9),dict(ip='10.71.1.9', slot=8)]:
            with self.assertRaisesRegex(ValueError,'PPP_RESERVED'):
                m.vacancy(self.g,field,True)

    def test_gateway_contraction_preserves_other_accounts(self):
        sibling = dict(self.s, slot=9, id='c'+'b'*24, nas='10.71.1.9',ip='10.71.1.9')
        peer = dict(self.row,site=sibling,password=secrets.token_hex(24))
        records = {self.s['id']:self.row,sibling['id']:peer}
        m.b.save(m.STATE,records)
        m.b.save('dual-firewall','stable')
        with patch.object(m, 'digest', return_value='stable'),patch.object(m, 'guard') as guard,patch.object(m,'PPP',m.b.ROOT):
            self.assertTrue(m.aws(self.g,'suspend',self.s)['committed'])
            self.assertFalse(m.b.read(m.STATE)[self.s['id']]['enabled'])
            self.assertTrue(m.aws(self.g,'rollback',self.s)['committed'])
            self.assertEqual(m.b.read(m.STATE), {sibling['id']:peer})
            self.assertEqual(guard.call_count,2)

    def test_permission_failure_never_opens_a_grant(self):
        m.b.save('dual-firewall','stable')
        with patch.object(m, 'digest', return_value='stable'),patch.object(m,'guard') as guard, \
             patch.object(m,'inventory',side_effect=ValueError('PEER_CONFLICT')):
            with self.assertRaisesRegex(ValueError,'PEER_CONFLICT'):
                m.aws(self.g,'apply',self.s)
            guard.assert_not_called()
            self.assertIsNone(m.b.read(m.STATE))

    def test_auth_files_and_boot_order(self):
        cfg = p.settings(self.g['hub'])
        self.assertNotIn('ip range', cfg['xl2tpd.conf'])
        self.assertIn('assign ip = no',cfg['xl2tpd.conf'])
        self.assertIn('require-mschap-v2',cfg['ppp/options'])
        for name in ('pap','chap','mschap','eap'):
            self.assertIn('refuse-'+name+'\n',cfg['ppp/options'])
        self.assertIn('nodefaultroute',cfg['ppp/options'])
        self.assertIn('reqid=24261', cfg['ipsec.conf'])
        self.assertIn('type=transport', cfg['ipsec.conf'])
        for key in ('hr-ike.service','hr-lns.service'):
            unit=p.units('gateway')[key]
            self.assertRegex(unit,r'Requires=.*hr-dual-guard.service')
            self.assertIn('BindReadOnlyPaths=',unit)
        with patch.object(m,'PPP',m.b.ROOT):
            self.row.update(password=secrets.token_hex(24))
            path=m.b.ROOT/'chap-secrets'
            m.chap({'x':self.row})
            self.assertEqual(os.stat(path).st_mode & 0o777, 0o600)
            self.assertTrue(path.read_text().endswith(' 10.71.1.8\n'))
            self.row.update(enabled=False)
            m.chap({'x':self.row})
            self.assertEqual(path.stat().st_size,0)


if __name__ == '__main__':
    unittest.main()

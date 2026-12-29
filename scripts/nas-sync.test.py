"""Run with python3 -B scripts/nas-sync.test.py, never contacts a real service."""
import importlib.util
import io
import json
import subprocess
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from contextlib import nullcontext, redirect_stdout

path = Path(__file__).resolve().parents[1] / 'frontend/vps-install/hadramout-nas-sync.py'
spec = importlib.util.spec_from_file_location('nas_sync', path)
sync = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sync)
spec = importlib.util.spec_from_file_location('nas_ufw', path.with_name('nas-ufw.py'))
fw = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fw)


def snapshot(address='192.0.2.3', secret='lab#1'):
    return dict(requireMessageAuthenticator='auto', limitProxyState='auto',
                clients=[dict(address=address, secret=secret)])


class NasSync(unittest.TestCase):
    def test_reject_malformed_and_ambiguous(self):
        for data in [snapshot('127.0.0.1'), snapshot('0.0.0.0/0'), snapshot('::1'),
                     snapshot(secret='abc\n}'), snapshot(secret='{ENV}'), snapshot(secret='bad"'),
                     dict(snapshot(), clients=snapshot()['clients'] * 2),
                     dict(snapshot(), limitProxyState='other')]:
            with self.assertRaises(ValueError):
                sync.render(data)

    def test_apply_remove_and_rollback(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(sync, 'POLICY', Path(tmp) / 'absent'), \
                patch.object(sync, 'as_radius', nullcontext), \
                patch.object(sync, 'validate_config') as check, patch.object(sync, 'restart') as restart:
            sync.BASE = Path(tmp)
            sync.MARKER = Path(tmp) / 'pending'
            sync.FILE = Path(tmp) / 'nas.conf'
            (sync.BASE / 'clients.conf').write_text('$INCLUDE clients.d/\n')
            sync.FILE.write_text(sync.HEADER + '\n')
            self.assertEqual(sync.apply(snapshot()), 'applied')
            before = sync.FILE.read_bytes()
            self.assertEqual(sync.apply(snapshot()), 'unchanged')
            restart.assert_called_once()
            check.side_effect = ValueError('bad config')
            with self.assertRaises(ValueError):
                sync.apply(snapshot('192.0.2.4'))
            self.assertEqual(sync.FILE.read_bytes(), before)
            restart.assert_called_once()
            check.side_effect = None
            restart.side_effect = [ValueError(), None, None]
            with self.assertRaises(ValueError):
                sync.apply(snapshot('192.0.2.4'))
            self.assertEqual(sync.FILE.read_bytes(), before)
            self.assertEqual(sync.apply(dict(snapshot(), clients=[])), 'applied')
            self.assertNotIn(b'client nas_', sync.FILE.read_bytes())
            self.assertEqual(sync.FILE.stat().st_mode & 0o777, 0o640)


class NasFirewall(unittest.TestCase):
    lan = fw.Rule('lan0', '10.22.3.1', '10.22.3.128')
    vpn = fw.Rule('wg0', '10.88.1.3', '10.88.1.1')
    paths = 'lan0 10.22.3.128 wg0 10.88.1.1'

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.policy = Path(self.tmp.name) / 'policy'
        self.policy.write_text(self.paths)
        self.rows = {self.lan.source: '-', self.vpn.source: self.vpn.dest}
        self.manual = ['ufw allow 443/tcp', 'ufw allow in on wg0 from 10.88.1.2 to any port 1812 proto udp']
        self.entries = self.manual.copy()
        self.writes = []
        self.status = 'Status: active\nDefault: deny (incoming), allow (outgoing)\n'
        self.fail = None
        self.missing = set()
        self.use_default = False
        self.clients = set(self.rows) | {'10.88.1.2'}  # derived alias, never registered
        for obj, key, val in [(fw, 'POLICY', self.policy), (fw, 'run', self.command)]:
            p = patch.object(obj, key, val)
            p.start()
            self.addCleanup(p.stop)

    def command(self, exe, *args):
        if exe == '/usr/bin/mariadb':
            self.assertIn('--protocol=socket', args)
            self.assertIn('--no-defaults', args)
            sql = args[-1]
            self.assertIn('TRANSACTION READ ONLY', sql)
            self.assertIn("n.isActive=1 AND n.authMode='radius'", sql)
            self.assertNotIn('secret', sql.lower())
            return ''.join(f'{s}\t{d}\n' for s, d in self.rows.items())
        if exe == '/usr/sbin/ip':
            if args[2] == 'address':
                return json.dumps([dict(ifname=r.dev, addr_info=[dict(
                    local=r.dest, family='inet', scope='global')]) for r in (self.lan, self.vpn)])
            source, _, dest = args[-3:]
            if source in self.missing:
                raise subprocess.CalledProcessError(2, exe)
            rule = self.lan if source.startswith('10.22.') else self.vpn
            prefix = 'default' if self.use_default else source + '/32'
            return json.dumps([{'dev': rule.dev, 'from': dest,
                                'dst': prefix if 'fibmatch' in args else source}])
        if exe == '/usr/sbin/iptables':
            self.assertEqual(args[:4], ('-w', '2', '-C', 'ufw-user-input'))
            self.assertIn(fw.PORTS, args)
            return ''
        self.assertEqual(exe, fw.UFW)
        if args == ('status', 'verbose'):
            return self.status
        if args == ('show', 'added'):
            return "Added user rules (see 'ufw status' for running firewall):\n" + '\n'.join(self.entries)
        self.writes.append(args)
        remove = args[0] == 'delete'
        words = args[1:] if remove else args
        self.assertEqual(words[:3], ('allow', 'in', 'on'))
        self.assertEqual(words[8:], ('port', '1812,1813', 'proto', 'udp', 'comment', fw.TAG))
        self.assertNotIn('any', args)
        text = 'ufw ' + ' '.join(words[:-1]) + " '" + words[-1] + "'"
        if remove:
            self.entries.remove(text)
        else:
            self.entries.append(text)
            if self.fail == words[5]:
                raise RuntimeError('simulated post-write error')
        return ''

    def test_mixed_add_unchanged_disable_delete(self):
        self.assertTrue(fw.prepare(self.clients).grant())
        self.assertEqual(fw.inventory()[0], {self.lan, self.vpn})
        self.assertFalse(fw.prepare(self.clients).grant())
        self.assertEqual(len(self.writes), 2)
        del self.rows[self.lan.source]
        self.assertTrue(fw.prepare({self.vpn.source}).grant())
        self.assertEqual(fw.inventory()[0], {self.vpn})
        self.rows.clear()
        self.assertTrue(fw.prepare(set()).grant())
        self.assertEqual(self.entries, self.manual)

    def test_root_setup_status_and_off(self):
        out = io.StringIO()
        with redirect_stdout(out):
            fw.configure(self.paths.split())
            self.assertFalse(self.writes)
            self.assertEqual(self.policy.stat().st_mode & 0o777, 0o600)
            fw.prepare(self.clients).grant()
            fw.configure(['status'])
            fw.configure(['off'])
        self.assertIn('MANAGED wg0', out.getvalue())
        self.assertFalse(self.policy.exists())
        self.assertEqual(self.entries, self.manual)

    def test_wrong_path_default_and_no_tunnel(self):
        self.policy.write_text('lan0 10.22.3.128')
        fw.prepare(self.clients).grant()
        self.assertEqual(fw.inventory()[0], {self.lan})
        self.policy.write_text(self.paths)
        self.missing.add(self.lan.source)
        fw.prepare(self.clients).grant()
        self.assertEqual(fw.inventory()[0], {self.vpn})
        self.use_default = True
        fw.prepare(self.clients).grant()
        self.assertEqual(self.entries, self.manual)

    def test_invalid_policy_and_untrusted_sources(self):
        for words in ['', 'lo 10.0.0.1', 'eth+ 10.0.0.1', 'wan0 203.0.113.2', 'a 10.0.0.1/8',
                      'bad;cmd 10.0.0.1', 'dev', self.paths + ' ' + self.paths]:
            with self.assertRaises(ValueError):
                fw.policy(words.split())
        self.rows = {s: '-' for s in ('0.0.0.0/0', '::', '127.0.0.1', '169.254.3.1', '203.0.113.1',
                                     '10.22.3.128', '10.22.3.0/24', '224.0.0.1', 'x;reboot')}
        self.rows[self.vpn.source] = '10.77.1.1'
        self.assertFalse(fw.prepare(set(self.rows)).grant())
        self.assertFalse(self.writes)

    def test_unmanaged_rule_and_modified_tag_are_never_replaced(self):
        for action, comment in [('deny', ''), ('allow', " comment 'manual'"),
                                ('reject', " comment '" + fw.TAG + "'")]:
            self.entries = [f'ufw {action} in on lan0 from 10.22.3.1/32 to 10.22.3.128 '
                            'port 1812,1813 proto udp' + comment]
            with self.assertRaises(ValueError):
                fw.prepare(self.clients).grant()
        self.assertFalse(self.writes)

    def test_db_race_and_inactive_firewall(self):
        with self.assertRaises(ValueError):
            fw.prepare({self.lan.source})
        plan = fw.prepare(self.clients)
        del self.rows[self.vpn.source]
        with self.assertRaises(ValueError):
            plan.grant()
        self.status = 'Status: inactive'
        with self.assertRaises(ValueError):
            fw.prepare(self.clients)
        self.assertFalse(self.writes)

    def test_partial_failure_rolls_back_additions(self):
        self.fail = self.vpn.source
        with self.assertRaises(RuntimeError):
            fw.prepare(self.clients).grant()
        self.assertEqual(self.entries, self.manual)

    def test_saved_rule_without_kernel_confirmation_is_an_error(self):
        with patch.object(fw.Rule, 'verify', side_effect=subprocess.CalledProcessError(1, 'iptables')):
            with self.assertRaises(subprocess.CalledProcessError):
                fw.prepare(self.clients).grant()
        self.assertEqual(self.entries, self.manual)

    def test_receipts_cannot_authorize_extra_sources_or_wrong_destinations(self):
        plan = fw.prepare(self.clients)
        plan.grant()
        with patch.object(sync, 'command') as active:
            self.assertEqual(sync.result({}, plan, 'unchanged'), 'unchanged')
            active.assert_not_called()
            path = dict(confirmPath=[self.lan.source, self.lan.dest])
            self.assertEqual(sync.result(path, plan, 'unchanged'), 'unchanged verified')
            self.assertEqual(sync.result(path, None, 'applied'), 'applied external')
            for pair in [['10.88.1.2', self.vpn.dest], [self.lan.source, self.vpn.dest]]:
                self.assertEqual(sync.result(dict(confirmPath=pair), plan, 'applied'), 'applied missing')
            active.assert_called_with('/usr/bin/systemctl', 'is-active', '--quiet', 'freeradius')
        self.assertEqual(len(self.writes), 2)

    def test_helper_fails_closed_on_policy_symlink(self):
        link = Path(self.tmp.name) / 'link'
        link.symlink_to(self.policy)
        with patch.object(sync, 'POLICY', link), self.assertRaises(ValueError):
            sync.firewall(snapshot())

    def test_failed_restart_then_unchanged_firewall_repair(self):
        folder = Path(self.tmp.name)
        file = folder / 'nas.conf'
        file.write_text(sync.HEADER + '\n')
        (folder / 'clients.conf').write_text('$INCLUDE clients.d/\n')
        payload = snapshot(self.lan.source)
        payload['clients'] += snapshot(self.vpn.source)['clients']
        with patch.multiple(sync, BASE=folder, FILE=file, MARKER=folder / 'pending',
                            as_radius=nullcontext, validate_config=lambda: None,
                            firewall=lambda data: fw.prepare({c['address'] for c in data['clients']})), \
                patch.object(sync, 'restart') as restart:
            restart.side_effect = [RuntimeError(), None, None]
            with self.assertRaises(RuntimeError):
                sync.apply(payload)
            self.assertEqual(self.entries, self.manual)
            self.assertEqual(sync.apply(payload), 'applied')
            self.entries = self.manual.copy()
            self.assertEqual(sync.apply(payload), 'applied')
            self.assertEqual(sync.apply(payload), 'unchanged')
            self.assertEqual(restart.call_count, 3)
            self.assertEqual(fw.inventory()[0], {self.lan, self.vpn})


if __name__ == '__main__':
    unittest.main()

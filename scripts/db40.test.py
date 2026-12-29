"""No systemd or running database required. Run with python3 -IB scripts/db40.test.py."""
from contextlib import redirect_stdout
from io import StringIO
import json
from pathlib import Path
import runpy
from types import SimpleNamespace
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
module = runpy.run_path(str(ROOT / 'scripts/db40.py'))['main'].__globals__
manifest = json.loads((ROOT / 'deploy/migrations-v24.json').read_bytes())


class TestRehearsal(unittest.TestCase):
    def test_pins_both_files_and_rejects_substituted_sql(self):
        with TemporaryDirectory() as name:
            dest = Path(name)
            module['package'](ROOT, dest)
            self.assertEqual(set(p.name for p in dest.iterdir()), {'0.sql', '1.sql', 'manifest', 'lab.py'})
            self.assertEqual([module['digest']((dest / f'{i}.sql').read_bytes()) for i in range(2)],
                             list(manifest.values())[40:])
            read = module['checked']
            with patch.dict(module, checked=lambda path, *args:
                            b'other' if path.name == 'migration.sql' else read(path, *args)):
                with self.assertRaises(ValueError):
                    module['package'](ROOT, dest)

    def test_invalid_folder_link_and_tampered_dump_never_reach_mariadb(self):
        with TemporaryDirectory() as name, patch('subprocess.run') as run:
            folder = Path(name)
            with self.assertRaises(ValueError):
                module['launch'](folder)
            (folder / 'database.sha256').symlink_to('other')
            with self.assertRaises(OSError):
                module['checked'](folder / 'database.sha256')
            with patch('os.geteuid', return_value=1000), patch('tempfile.TemporaryDirectory',
                    side_effect=lambda **opts: TemporaryDirectory(dir=folder)), patch('shutil.disk_usage',
                    return_value=SimpleNamespace(free=2**30)):
                (folder / 'bad').write_bytes(b'corrupt')
                with (folder / 'bad').open('rb') as data, self.assertRaises(ValueError):
                    module['isolated'](data, '0'*64, 171, 'x')
            run.assert_not_called()

    def test_only_pinned_completed_ledger_without_sessions_or_partial_ddl(self):
        rows = [f'{name}\t{sha}\t1\t202612290100{i:02}.123456\n' for i, (name, sha)
                in enumerate(list(manifest.items())[:40])]

        def verify(history, sessions=b'0\n', tables=b'0\n', column=b'0\n'):
            answers = iter([''.join(history).encode(), b'171\n', b'triggers', sessions, tables, column])
            module['verify_base'](lambda _: next(answers), manifest, 171, module['digest'](b'triggers'))

        verify(rows)
        for wrong in (rows[:-1], rows[1:] + [rows[1]], [rows[0].replace('\t1\t', '\t0\t')] + rows[1:],
                      [rows[0].replace('20261229', '20261230')] + rows[1:]):
            with self.assertRaises((ValueError, KeyError)):
                verify(wrong)
        for flag in ('sessions', 'tables', 'column'):
            with self.assertRaises(ValueError):
                verify(rows, **{flag: b'1\n'})

    def test_launch_uses_private_service_and_suppresses_unexpected_output(self):
        def launch():
            with TemporaryDirectory() as name, (ROOT / 'scripts/db40.py').open('rb') as data:
                return module['start_unit'](name, data, '0'*64, 171, '1'*64)

        output = StringIO()
        with patch('subprocess.run') as run, redirect_stdout(output):
            run.return_value = SimpleNamespace(returncode=0, stdout=b'REHEARSAL_OK\n')
            self.assertEqual(launch(), 0)
            cmd = run.call_args.args[0]
            for setting in ('DynamicUser=yes', 'PrivateTmp=yes', 'PrivateNetwork=yes', 'ProtectHome=yes',
                            'InaccessiblePaths=-/run/mysqld', 'ProtectSystem=strict', 'NoNewPrivileges=yes'):
                self.assertIn(setting, cmd)
            run.return_value = SimpleNamespace(returncode=1, stdout=b'HOLD=RESTORE\nfixture-private')
            with self.assertRaises(ValueError):
                launch()
            run.return_value = SimpleNamespace(returncode=1, stdout=b'HOLD=RESTORE\n')
            self.assertEqual(launch(), 1)
            self.assertEqual(output.getvalue(), 'REHEARSAL_OK\nHOLD=RESTORE\n')


if __name__ == '__main__':
    unittest.main()

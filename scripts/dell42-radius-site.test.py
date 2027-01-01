"""Exercise the installer transaction on real files without a host daemon."""
import contextlib
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('site_patch', Path(__file__).with_name('dell42-radius-site.py'))
site = importlib.util.module_from_spec(spec)
spec.loader.exec_module(site)
old = subprocess.check_output(['git', 'show', '903835eb662146e8b6b328b6c2bd9bce95645dda:backend/freeradius-config/sites-enabled/default'])
new = subprocess.check_output(['git', 'show', '9be538d8c438f72fcfedd1dd7bf0deed3dbee0c7:backend/freeradius-config/sites-enabled/default'])
candidate = Path('backend/freeradius-config/sites-enabled/default').read_bytes()


@contextlib.contextmanager
def open_fixture(path, uid):
    # The test sandbox, unlike the root-only installer, lives under /tmp.
    fd = os.open(path, os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        yield fd
    finally:
        os.close(fd)


class SiteTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name)
        self.files = [self.path / folder / 'default' for folder in site.SITES]
        for file in self.files:
            file.parent.mkdir()
            file.write_bytes(old)
            file.chmod(0o640)
        log = self.path / 'radius.log'
        log.touch()
        self.record = self.path / 'radius-state.json'
        create_temp = tempfile.TemporaryDirectory
        self.enterContext(patch.object(tempfile, 'TemporaryDirectory', lambda **kw: create_temp(dir=self.path)))
        self.enterContext(patch.multiple(site, BASE=self.path, LOG=log, directory=open_fixture))
        self.enterContext(patch.object(site, 'active_pid', return_value=42))
        self.enterContext(patch.object(site, 'validate'))
        self.reload = self.enterContext(patch.object(site, 'reload_site'))
        # Give each last-written site a distinct timestamp without real sleeps.
        def advance(seconds):
            for file in self.files:
                os.utime(file, (42, 42))
        self.enterContext(patch.object(site.time, 'sleep', side_effect=advance))

    def apply(self):
        site.transact(self.path, 'a' * 40, new, os.getuid(), os.getgid())

    def test_only_authorized_accounting_changes(self):
        before, _, after = old.partition(b'    accounting {')
        self.assertEqual(before, new.partition(b'    accounting {')[0])
        self.assertEqual(after.split(b'    post-auth {', 1)[1], new.split(b'    post-auth {', 1)[1])
        self.assertEqual(site.digest(old), site.OLD)
        self.assertEqual(site.digest(new), site.NEW)
        self.assertEqual(new, subprocess.check_output(['git','show','9be538d8c438f72fcfedd1dd7bf0deed3dbee0c7:backend/freeradius-config/sites-available/default']))

    def test_presence_transition_requires_qualified_baseline_and_unchanged_accounting(self):
        self.assertEqual(candidate, Path('backend/freeradius-config/sites-available/default').read_bytes())
        self.assertEqual(site.digest(candidate), site.PRESENCE)
        accounting = lambda data: data.split(b'    accounting {', 1)[1].split(b'    post-auth {', 1)[0]
        self.assertEqual(accounting(new), accounting(candidate))
        with patch.multiple(site, OLD=site.NEW, NEW=site.PRESENCE):
            run = lambda data: site.transact(self.path, 'a' * 40, data, os.getuid(), os.getgid())
            with self.assertRaises(ValueError):
                run(candidate)
            for path in self.files:
                path.write_bytes(new)
            with self.assertRaises(ValueError):
                run(candidate + b' ')
            run(candidate)
            run(candidate)
            self.reload.assert_called_once()
            self.assertEqual([p.read_bytes() for p in self.files], [candidate, candidate])
            self.assertEqual((self.path / 'radius-default.before').read_bytes(), new)


    def test_after_cut_between_files_resumes_once(self):
        replace = os.replace

        def cut(source, dest, **kwargs):
            replace(source, dest, **kwargs)
            if dest == 'default':
                raise SystemExit()

        with patch.object(os, 'replace', side_effect=cut), self.assertRaises(SystemExit):
            self.apply()
        self.assertEqual([p.read_bytes() for p in self.files], [new, old])
        self.apply()
        self.apply()
        self.reload.assert_called_once()
        self.assertEqual([p.read_bytes() for p in self.files], [new, new])
        self.assertEqual((self.path / 'radius-default.before').read_bytes(), old)

    def test_reload_failure_restores_and_holds(self):
        self.reload.side_effect = [RuntimeError(), None]
        with self.assertRaisesRegex(ValueError, 'restored'):
            self.apply()
        self.assertEqual(self.reload.call_count, 2)
        self.assertEqual([p.read_bytes() for p in self.files], [old, old])
        self.assertEqual(json.loads(self.record.read_text())['phase'], 'restored')

    def test_unknown_site_and_links_fail_before_writes(self):
        path = self.files[1]
        path.write_bytes(old + b'# custom')
        with self.assertRaises(ValueError):
            self.apply()
        path.unlink()
        path.symlink_to(self.files[0])
        with self.assertRaises(OSError):
            self.apply()
        path.unlink()
        path.hardlink_to(self.files[0])
        with self.assertRaises(ValueError):
            self.apply()
        self.assertFalse(self.record.exists())
        self.reload.assert_not_called()

    def test_interrupted_restore_retries_restore_only(self):
        self.reload.side_effect = [RuntimeError(), SystemExit(), None]
        with self.assertRaises(SystemExit):
            self.apply()
        self.assertEqual(json.loads(self.record.read_text())['phase'], 'restore')
        with self.assertRaisesRegex(ValueError, 'restored'):
            self.apply()
        self.assertEqual([p.read_bytes() for p in self.files], [old, old])


if __name__ == '__main__':
    unittest.main()

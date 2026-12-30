#!/usr/bin/env python3
"""Real filesystem exchanges, including a simulated process exit after rename."""
import importlib.util
import json
import os
from pathlib import Path
import tempfile
import unittest

spec = importlib.util.spec_from_file_location('exchange', Path(__file__).with_name('dell42-supervisor-exchange.py'))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


@unittest.skipUnless(os.geteuid() == 0, 'root ownership fixture requires an isolated root test runner')
class ExchangeTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.path = Path(self.temp.name)
        self.root, self.live, self.previous, self.backup = [self.path / x for x in ('source', 'live', 'previous', 'backup')]
        self.live.mkdir(mode=0o700)
        self.backup.mkdir(mode=0o700)
        (self.live / 'worker.sh').write_text('original supervisor\n')
        (self.live / 'worker.sh').chmod(0o755)
        (self.live / 'untouched').write_text('preserved\n')
        (self.live / 'untouched').chmod(0o644)
        for directory, names in [
            ('frontend/vps-install/safe-update', ['worker.sh', 'request.sh', 'db-backup-verify.sh', 'host-readiness.sh']),
            ('deploy', ['check-migration-history.mjs', 'migrations-v24.json']),
            ('scripts', ['dell42-maintenance-permit.mjs', 'dell42-permit-state.mjs', 'verify-dell42-maintenance.mjs']),
        ]:
            folder = self.root / directory
            folder.mkdir(parents=True)
            for name in names:
                (folder / name).write_text('qualified ' + name + '\n')
        self.before = module.inventory(self.live)
        self.target = 'a' * 40

    def tearDown(self):
        self.temp.cleanup()

    def apply(self):
        module.apply(self.root, self.target, self.live, self.previous, self.backup)

    def test_exchange_preserves_previous_and_repeating_is_noop(self):
        self.apply()
        self.assertEqual(module.inventory(self.previous), self.before)
        self.assertEqual((self.live / 'untouched').read_text(), 'preserved\n')
        after = module.inventory(self.live)
        self.apply()
        self.assertEqual(module.inventory(self.live), after)
        self.assertEqual(module.inventory(self.previous), self.before)

    def test_cut_immediately_after_atomic_exchange_resumes_without_swapping_back(self):
        original = module.exchange
        def cut(live, staged):
            original(live, staged)
            raise InterruptedError('simulated cut after rename before return')
        module.exchange = cut
        try:
            with self.assertRaises(InterruptedError):
                self.apply()
        finally:
            module.exchange = original
        self.assertEqual(module.inventory(self.previous), self.before)
        after = module.inventory(self.live)
        self.apply()
        self.assertEqual(module.inventory(self.live), after)

    def test_preparation_cut_can_be_repeated_before_exchange(self):
        self.previous.mkdir(mode=0o700)
        (self.previous / 'partial').write_text('incomplete staging\n')
        (self.previous / 'partial').chmod(0o644)
        self.apply()
        self.assertEqual(module.inventory(self.previous), self.before)
        self.assertFalse((self.live / 'partial').exists())

    def test_tampering_after_exchange_stops_instead_of_overwriting(self):
        self.apply()
        (self.live / 'worker.sh').write_text('unexpected change\n')
        with self.assertRaises(ValueError):
            self.apply()
        self.assertEqual((self.live / 'worker.sh').read_text(), 'unexpected change\n')

    def test_symlink_and_writable_library_rejected_before_exchange(self):
        (self.live / 'link').symlink_to(self.root)
        with self.assertRaises(ValueError):
            self.apply()
        (self.live / 'link').unlink()
        (self.live / 'worker.sh').chmod(0o775)
        with self.assertRaises(ValueError):
            self.apply()
        self.assertFalse((self.backup / 'exchange.json').exists())

    def test_different_target_does_not_reuse_journal(self):
        self.apply()
        self.target = 'b' * 40
        with self.assertRaises(ValueError):
            self.apply()


if __name__ == '__main__':
    unittest.main()

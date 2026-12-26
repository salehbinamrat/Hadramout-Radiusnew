#!/usr/bin/env python3
"""Unit tests for frontend/vps-install/hadramout-vpn-ctl.py (no root required)."""
import importlib.util
from pathlib import Path
import tempfile
import unittest

ROOT = Path(__file__).resolve().parent.parent
HELPER_PATH = ROOT / "frontend" / "vps-install" / "hadramout-vpn-ctl.py"

spec = importlib.util.spec_from_file_location("hadramout_vpn_ctl", HELPER_PATH)
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)


class VpnCtlHelperTests(unittest.TestCase):
    def test_validate_iface_rejects_shell_chars(self):
        self.assertEqual(mod.validate_iface("wg0"), "wg0")
        with self.assertRaises(ValueError):
            mod.validate_iface("wg0;rm -rf /")
        with self.assertRaises(ValueError):
            mod.validate_iface("../etc")

    def test_validate_subnet_requires_private_cidr(self):
        net = mod.validate_subnet_24("10.200.0.0/24")
        self.assertEqual(str(net), "10.200.0.0/24")
        with self.assertRaises(ValueError):
            mod.validate_subnet_24("8.8.8.0/24")
        with self.assertRaises(ValueError):
            mod.validate_subnet_24("10.200.0.0/32")

    def test_parse_wg_dump_online_threshold_180s(self):
        now = 1_700_000_200
        dump = (
            "priv\tpub\t51820\toff\n"
            f"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=\tPSK123=\t1.2.3.4:51820\t10.200.0.2/32\t{now - 45}\t1024\t2048\t25\n"
            f"BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB=\t(none)\t(none)\t10.200.0.3/32\t{now - 400}\t0\t0\toff\n"
        )
        peers = mod.parse_wg_dump(dump, now_ts=now)
        self.assertEqual(len(peers), 2)
        self.assertTrue(peers[0]["online"])
        self.assertTrue(peers[0]["hasPsk"])
        self.assertEqual(peers[0]["handshakeAgeSec"], 45)
        self.assertFalse(peers[1]["online"])
        self.assertFalse(peers[1]["hasPsk"])

    def test_chap_secrets_upsert_and_remove_zero_xl2tpd_restart(self):
        with tempfile.TemporaryDirectory() as td:
            chap = Path(td) / "chap-secrets"
            r1 = mod.upsert_chap_secret(chap, "nas-branch1-ab12", "Str0ngPass!99", "10.201.0.10")
            self.assertTrue(r1["added"])
            self.assertFalse(r1["restartedXl2tpd"])
            r2 = mod.upsert_chap_secret(chap, "nas-branch2-cd34", "An0therPass!88", "10.201.0.11")
            self.assertTrue(r2["added"])
            txt = chap.read_text(encoding="utf-8")
            self.assertIn('"nas-branch1-ab12" * "Str0ngPass!99" 10.201.0.10', txt)
            self.assertIn('"nas-branch2-cd34" * "An0therPass!88" 10.201.0.11', txt)

            r3 = mod.remove_chap_secret_and_disconnect_single(chap, "nas-branch1-ab12")
            self.assertTrue(r3["removed"])
            self.assertFalse(r3["restartedXl2tpd"])
            self.assertEqual(r3["vpnIp"], "10.201.0.10")
            txt_after = chap.read_text(encoding="utf-8")
            self.assertNotIn("nas-branch1-ab12", txt_after)
            self.assertIn("nas-branch2-cd34", txt_after)

    def test_dispatch_rejects_unknown_action(self):
        with self.assertRaises(ValueError):
            mod.dispatch({"action": "shell_exec"})


if __name__ == "__main__":
    unittest.main()

"""Isolated unit & integration tests for hadramout-remote-site.py.

Uses synthetic keys and RFC1918/TEST-NET lab addresses only.
Never touches live Dell, AWS, or MikroTik equipment.
"""
import fcntl
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

HELPER_PATH = Path(__file__).resolve().parents[1] / "frontend/vps-install/hadramout-remote-site.py"
spec = importlib.util.spec_from_file_location("remote_site_helper", HELPER_PATH)
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

# Synthetic 44-char base64 WireGuard public keys (last char in [AEIMQUYcgkosw048]=)
SYNTH_HUB_PUB = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="
SYNTH_SITE3_PUB = "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBE="
SYNTH_PRIVATE_SENTINEL = "SYNTHETIC_PRIVATE_KEY_NEVER_EXPORT_ME_12345="

BASE_WG_CONF = f"""# Synthetic lab Dell WireGuard config
[Interface]
Address = 10.250.99.2/32
PrivateKey = {SYNTH_PRIVATE_SENTINEL}

[Peer]
PublicKey = {SYNTH_HUB_PUB}
Endpoint = 198.51.100.10:51820
AllowedIPs = 10.250.99.1/32
PersistentKeepalive = 25
"""


class RemoteSiteHelperTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.wg_dir = self.root / "wireguard"
        self.wg_dir.mkdir(mode=0o700)
        self.backup_dir = self.root / "backups"
        self.lock_file = self.root / "remote-site.lock"
        self.conf_path = self.wg_dir / "hrwg.conf"
        self.conf_path.write_text(BASE_WG_CONF, encoding="utf-8")
        self.conf_path.chmod(0o600)

        patcher = patch.multiple(
            mod,
            WG_DIR=self.wg_dir,
            BACKUP_DIR=self.backup_dir,
            LOCK_FILE=self.lock_file,
        )
        patcher.start()
        self.addCleanup(patcher.stop)

        # Local sandbox is non-root; root ownership is verified on Debian hardware.
        trust_patch = patch.object(mod, "trusted")
        trust_patch.start()
        self.addCleanup(trust_patch.stop)

        self.calls = []
        self.routes = [
            {"dst": "default", "dev": "eth0"},
            {"dst": "192.168.88.0/24", "dev": "eth0", "table": "main"},
        ]
        self.live_allowed = ["10.250.99.1/32"]
        self.handshake_age_ts = 1777000000 - 45
        self.fail_verify_route = False

    def fake_run(self, *args, **kwargs):
        self.calls.append(args)
        if args[:4] == ("ip", "-j", "-4", "route") and args[4:7] == ("show", "table", "all"):
            return json.dumps(self.routes)
        if args[:5] == ("ip", "-j", "-4", "address", "show"):
            return json.dumps([{"ifname": "hrwg", "flags": ["UP"], "addr_info": [{"local": "10.250.99.2", "prefixlen": 32}]}])
        if args[:4] == ("wg", "show", "hrwg", "allowed-ips"):
            return f"{SYNTH_HUB_PUB}\t{' '.join(self.live_allowed)}"
        if args[:4] == ("wg", "show", "hrwg", "latest-handshakes"):
            return f"{SYNTH_HUB_PUB}\t{self.handshake_age_ts}"
        if args[:4] == ("wg", "show", "hrwg", "transfer"):
            return f"{SYNTH_HUB_PUB}\t1024\t2048"
        if args[:5] == ("ip", "-j", "-4", "route", "get"):
            if self.fail_verify_route:
                return json.dumps([{"dst": args[5], "dev": "eth0"}])
            return json.dumps([{"dst": args[5], "dev": "hrwg"}])
        if args[:2] == ("wg", "set") and "allowed-ips" in args:
            idx = args.index("allowed-ips")
            self.live_allowed = args[idx + 1].split(",")
            return ""
        return ""

    def test_preflight_discovers_topology_and_never_leaks_private_key(self):
        with patch.object(mod, "run", self.fake_run), patch.object(mod.time, "time", lambda: 1777000000):
            res = mod.dispatch({"action": "preflight", "iface": "hrwg"})
        self.assertTrue(res["ok"])
        self.assertEqual(res["discovered"]["dellTunnelIp"], "10.250.99.2")
        self.assertEqual(res["discovered"]["hubTunnelIp"], "10.250.99.1")
        self.assertEqual(res["discovered"]["hubEndpoint"], "198.51.100.10:51820")
        self.assertEqual(res["live"]["handshakeAgeSec"], 45)
        self.assertNotIn(SYNTH_PRIVATE_SENTINEL, json.dumps(res))

    def test_onboarding_management_only_preserves_existing_tunnel_and_persists_0600(self):
        with patch.object(mod, "run", self.fake_run), patch.object(mod.shutil, "which", return_value="/usr/sbin/ufw"):
            prev = mod.dispatch({
                "action": "preview",
                "iface": "hrwg",
                "tunnelIp": "10.250.99.3",
                "wgPublicKey": SYNTH_SITE3_PUB,
                "enableRadius": False,
            })
            self.assertTrue(prev["ok"])
            self.assertEqual(prev["proposedAllowedIps"], ["10.250.99.1/32", "10.250.99.3/32"])

            res = mod.dispatch({
                "action": "apply_site",
                "authorized": True,
                "iface": "hrwg",
                "tunnelIp": "10.250.99.3",
                "wgPublicKey": SYNTH_SITE3_PUB,
                "enableRadius": False,
            })
        self.assertTrue(res["ok"])
        self.assertTrue(res["verified"])
        self.assertEqual(self.conf_path.stat().st_mode & 0o777, 0o600)
        persisted = self.conf_path.read_text(encoding="utf-8")
        self.assertIn(SYNTH_PRIVATE_SENTINEL, persisted)
        self.assertIn("AllowedIPs = 10.250.99.1/32, 10.250.99.3/32", persisted)
        # No wg-quick down and no UFW RADIUS rules opened in management-only mode
        self.assertFalse(any("down" in c for c in self.calls))
        self.assertEqual(res["firewall"]["rules"], [])

    def test_optional_radius_opens_only_scoped_ufw_ports(self):
        with patch.object(mod, "run", self.fake_run), patch.object(mod.shutil, "which", return_value="/usr/sbin/ufw"):
            res = mod.dispatch({
                "action": "apply_site",
                "authorized": True,
                "iface": "hrwg",
                "tunnelIp": "10.250.99.4",
                "nasSourceIp": "10.250.99.4",
                "enableRadius": True,
            })
        self.assertTrue(res["ok"])
        rules = res["firewall"]["rules"]
        self.assertEqual(len(rules), 2)
        self.assertTrue(all("on hrwg from 10.250.99.4/32" in r for r in rules))

    def test_explicit_disable_only_removes_manager_rules_for_the_target(self):
        managed = "ufw allow in on hrwg from 10.23.0.9 to any port 1812 proto udp comment 'hr-remote-10.23.0.9-rad-auth'"
        other = managed.replace("10.23.0.9", "10.23.0.8")
        manual = managed.replace("hr-remote-10.23.0.9-rad-auth", "operator")
        with patch.object(mod.shutil, "which", return_value="/usr/sbin/ufw"), patch.object(
                mod, "run", side_effect=[managed+"\n"+other, "", other, manual]) as run:
            result = mod.apply_firewall_rules("10.23.0.9", "hrwg", False, remove=True)
            self.assertEqual(len(result["rules"]), 1)
            self.assertEqual(run.call_args_list[1].args, ("ufw", "delete", "allow", "in", "on", "hrwg", "from",
                                                         "10.23.0.9/32", "to", "any", "port", "1812", "proto", "udp"))
        with patch.object(mod.shutil, "which", return_value="/usr/sbin/ufw"), patch.object(
                mod, "run", return_value=managed.replace("hrwg", "eth0")):
            with self.assertRaises(RuntimeError):
                mod.apply_firewall_rules("10.23.0.9", "hrwg", False, remove=True)

    def test_unknown_routes_or_covering_network_block_application(self):
        payload = {"action": "apply_site", "authorized": True, "tunnelIp": "10.23.0.9"}
        with patch.object(mod, "run", side_effect=OSError()):
            self.assertFalse(mod.action_preview(payload)["ok"])
            with self.assertRaises(ValueError):
                mod.action_apply_site(payload)
        self.routes.append({"dev": "eth0", "dst": "10.23.0.0/16"})
        with patch.object(mod, "run", self.fake_run):
            with self.assertRaises(ValueError):
                mod.action_apply_site(payload)
        self.assertFalse(any("replace" in cmd for cmd in self.calls))

    def test_route_conflict_rejected_without_mutation(self):
        with patch.object(mod, "run", self.fake_run):
            prev = mod.dispatch({"action": "preview", "iface": "hrwg", "tunnelIp": "192.168.88.5"})
            self.assertFalse(prev["ok"])
            self.assertEqual(len(prev["routeConflicts"]), 1)
            with self.assertRaises(ValueError):
                mod.dispatch({"action": "apply_site", "authorized": True, "iface": "hrwg", "tunnelIp": "192.168.88.5"})
        self.assertEqual(self.conf_path.read_text(encoding="utf-8"), BASE_WG_CONF)

    def test_unauthorized_and_invalid_inputs_rejected(self):
        with patch.object(mod, "run", self.fake_run):
            with self.assertRaises(PermissionError):
                mod.dispatch({"action": "apply_site", "iface": "hrwg", "tunnelIp": "10.250.99.3"})
            with self.assertRaises(ValueError):
                mod.dispatch({"action": "shell", "cmd": "id"})
            with self.assertRaises(ValueError):
                mod.dispatch({"action": "preview", "iface": "../bad", "tunnelIp": "10.250.99.3"})
            with self.assertRaises(ValueError):
                mod.dispatch({"action": "preview", "iface": "hrwg", "tunnelIp": "10.250.99.3", "wgPublicKey": "not-a-valid-key"})

    def test_automatic_rollback_on_verification_failure_and_explicit_rollback(self):
        self.fail_verify_route = True
        with patch.object(mod, "run", self.fake_run), patch.object(mod.shutil, "which", return_value=None):
            with self.assertRaises(RuntimeError):
                mod.dispatch({
                    "action": "apply_site",
                    "authorized": True,
                    "iface": "hrwg",
                    "tunnelIp": "10.250.99.5",
                })
        # Config must be restored cleanly to original state
        self.assertEqual(self.conf_path.read_text(encoding="utf-8"), BASE_WG_CONF)
        self.assertEqual(self.live_allowed, ["10.250.99.1/32"])

        # Now apply successfully, then run explicit rollback
        self.fail_verify_route = False
        with patch.object(mod, "run", self.fake_run), patch.object(mod.shutil, "which", return_value=None):
            mod.dispatch({"action": "apply_site", "authorized": True, "iface": "hrwg", "tunnelIp": "10.250.99.5"})
            self.assertIn("10.250.99.5/32", self.conf_path.read_text(encoding="utf-8"))
            rb = mod.dispatch({"action": "rollback", "authorized": True, "iface": "hrwg"})
            self.assertTrue(rb["ok"])
            self.assertNotIn("10.250.99.5/32", self.conf_path.read_text(encoding="utf-8"))

    def test_safe_removal_preserves_hub_anchor_and_blocks_hub_deletion(self):
        with patch.object(mod, "run", self.fake_run), patch.object(mod.shutil, "which", return_value=None):
            mod.dispatch({"action": "apply_site", "authorized": True, "iface": "hrwg", "tunnelIp": "10.250.99.3"})
            mod.dispatch({"action": "apply_site", "authorized": True, "iface": "hrwg", "tunnelIp": "10.250.99.4"})
            rem = mod.dispatch({"action": "remove_site", "authorized": True, "iface": "hrwg", "tunnelIp": "10.250.99.3"})
            self.assertTrue(rem["ok"])
            content = self.conf_path.read_text(encoding="utf-8")
            self.assertIn("10.250.99.1/32", content)
            self.assertIn("10.250.99.4/32", content)
            self.assertNotIn("10.250.99.3/32", content)

            # Removing hub anchor must always be refused
            with self.assertRaises(ValueError):
                mod.dispatch({"action": "remove_site", "authorized": True, "iface": "hrwg", "tunnelIp": "10.250.99.1"})

    def test_disconnected_device_detection_and_cli_args_rejection(self):
        self.handshake_age_ts = 1777000000 - 900  # 15 minutes stale
        with patch.object(mod, "run", self.fake_run), patch.object(mod.time, "time", lambda: 1777000000):
            st = mod.dispatch({"action": "status", "iface": "hrwg", "siteIps": ["10.250.99.3"]})
        self.assertTrue(st["ok"])
        self.assertEqual(st["live"]["handshakeAgeSec"], 900)
        self.assertFalse(st["sites"]["10.250.99.3"]["inAllowedIps"])

        # CLI args must be rejected by main()
        proc = subprocess.run([sys.executable, "-I", str(HELPER_PATH), "extra-arg"], capture_output=True, text=True)
        self.assertNotEqual(proc.returncode, 0)
        self.assertIn("CLI arguments are forbidden", proc.stdout)

    def test_site_status_requires_one_peer_for_both_hosts(self):
        site = ["10.250.99.3", "10.24.8.1"]
        def multi(*args, **kwargs):
            if args[-1] == "latest-handshakes":
                return f"{SYNTH_HUB_PUB} 1776999100\n{SYNTH_SITE3_PUB} 1776999990"
            if args[-1] == "allowed-ips":
                return f"{SYNTH_HUB_PUB} {site[0]}/32\n{SYNTH_SITE3_PUB} {site[1]}/32"
            return self.fake_run(*args, **kwargs)
        with patch.object(mod, "run", multi), patch.object(mod.time, "time", lambda: 1777000000):
            def status(ips):
                return mod.dispatch({"action": "status", "iface": "hrwg", "siteIps": ips})["live"]
            self.assertEqual(status(site)["handshakeAgeSec"], 10)
            self.assertIsNone(status(site)["siteHandshakeAgeSec"])
            self.assertEqual(status(site[:1])["siteHandshakeAgeSec"], 900)
            self.assertNotIn(SYNTH_HUB_PUB, json.dumps(status(site)))
        self.live_allowed = [ip + "/32" for ip in site]
        with patch.object(mod, "run", self.fake_run), patch.object(mod.time, "time", lambda: 1777000000):
            self.assertEqual(status(site)["siteHandshakeAgeSec"], 45)

    def test_standalone_requires_exact_registered_peer_and_host_routes(self):
        request = {"action": "status", "iface": "hrwg", "siteIps": ["10.250.99.3"], "expectedPeer": SYNTH_HUB_PUB}
        self.live_allowed = ["10.250.99.3/32"]
        with patch.object(mod, "run", self.fake_run), patch.object(mod.time, "time", lambda: 1777000000):
            ok = mod.dispatch(request)["live"]
            self.assertNotIn(SYNTH_HUB_PUB, json.dumps(ok))
            self.assertTrue(ok["peerMatched"])
            self.assertEqual([ok["siteRxBytes"], ok["siteTxBytes"]], [1024, 2048])
            other = mod.dispatch(dict(request, expectedPeer=SYNTH_SITE3_PUB))["live"]
            self.assertFalse(other["peerMatched"])
            self.assertIsNone(other["siteHandshakeAgeSec"])
            self.live_allowed.append("0.0.0.0/0")
            self.assertFalse(mod.dispatch(request)["live"]["peerMatched"])

    def test_missing_nas_route_rolls_back_before_opening_radius(self):
        def broken(*args, **kwargs):
            if args[-1] == "10.24.8.1":
                return json.dumps([{"dev": "eth0"}])
            return self.fake_run(*args, **kwargs)
        old = self.conf_path.read_bytes()
        with patch.object(mod, "run", broken), patch.object(mod, "apply_firewall_rules") as firewall:
            with self.assertRaisesRegex(RuntimeError, "return route"):
                mod.dispatch({"action": "apply_site", "authorized": True, "iface": "hrwg",
                              "tunnelIp": "10.250.99.3", "nasSourceIp": "10.24.8.1", "enableRadius": True})
            firewall.assert_not_called()
        self.assertEqual(self.conf_path.read_bytes(), old)

    def test_standalone_ppp_requires_bound_up_point_to_point_and_direct_route(self):
        peer, local = "10.23.0.9", "10.23.0.1"
        route = {"dst": peer, "dev": "ppp1", "prefsrc": local}
        address = {"local": local, "peer": peer, "prefixlen": 32}
        link = {"ifname": "ppp1", "flags": ["UP", "POINTOPOINT"], "addr_info": [address]}
        payload = {"action": "status", "transport": "ppp", "siteIps": [peer], "localIp": local}
        def check(r, dev):
            with patch.object(mod, "run", side_effect=[json.dumps([r]), json.dumps([dev])]) as call:
                result = mod.dispatch(payload)
                self.assertTrue(all(args.args[0] == "ip" for args in call.call_args_list))
                return result["sites"][peer]["returnRouteReady"]
        self.assertTrue(check(route, link))
        for bad in [{"dev": "eth0"}, {"gateway": local}, {"prefsrc": peer}, {"dst": "default"}]:
            self.assertFalse(check({**route, **bad}, link))
        for bad in [{"flags": ["UP"]}, {"addr_info": []}, {"addr_info": [{**address, "peer": "10.23.0.7"}]}]:
            self.assertFalse(check(route, {**link, **bad}))

    def test_concurrent_lock_contention(self):
        with open(self.lock_file, "a+", encoding="utf-8") as fh:
            fcntl.flock(fh.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
            try:
                with patch.object(sys, "argv", [str(HELPER_PATH)]), patch.object(sys, "stdin") as mock_in:
                    mock_in.read.return_value = json.dumps({"action": "preflight"})
                    rc = mod.main()
                self.assertEqual(rc, 2)
            finally:
                fcntl.flock(fh.fileno(), fcntl.LOCK_UN)



    def test_saveconfig_table_off_and_cross_peer_duplicate_rejected(self):
        self.conf_path.write_text(
            BASE_WG_CONF.replace("Address = 10.250.99.2/32", "Address = 10.250.99.2/32\nSaveConfig = true\nTable = off")
            + "\n[Peer]\nPublicKey = CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCE=\nAllowedIPs = 10.250.99.9/32\n",
            encoding="utf-8",
        )
        with patch.object(mod, "run", self.fake_run), patch.object(mod.time, "time", lambda: 1777000000):
            pf = mod.dispatch({"action": "preflight", "iface": "hrwg"})
            self.assertTrue(pf["discovered"]["saveConfigEnabled"])
            self.assertTrue(pf["discovered"]["tableOff"])
            with self.assertRaises(ValueError):
                mod.dispatch({"action": "preview", "iface": "hrwg", "tunnelIp": "10.250.99.9"})


if __name__ == "__main__":
    unittest.main()

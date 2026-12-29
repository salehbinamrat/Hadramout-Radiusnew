#!/usr/bin/python3 -I
"""Narrowly privileged local Dell WireGuard & routing helper for Hadramout RadiusPlus.

Security boundaries:
- Reads JSON command from stdin only (no CLI arguments, no shell execution).
- Never exposes a general shell, never reads or outputs private keys, never alters default routes.
- Never disconnects or removes the active AWS-Dell hub peer.
- Enforces file locking, root-owned paths, atomic config writes (0600), backups, and automatic rollback.
"""
import fcntl
import ipaddress
import json
import os
from pathlib import Path
import re
import runpy
import shlex
import shutil
import stat
import subprocess
import sys
import tempfile
import time

BIN_PATH = "/usr/sbin:/usr/bin:/sbin:/bin"
WG_DIR = Path("/etc/wireguard")
BACKUP_DIR = Path("/var/backups/hadramout-remote-site")
LOCK_FILE = Path("/run/hadramout-remote-site.lock")
PRIVATE_NETS = [
    ipaddress.ip_network("10.0.0.0/8"),
    ipaddress.ip_network("172.16.0.0/12"),
    ipaddress.ip_network("192.168.0.0/16"),
]
IFACE_RE = re.compile(r"^[a-zA-Z][a-zA-Z0-9_-]{0,14}$")
WG_KEY_RE = re.compile(r"^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$")
ALLOWED_ACTIONS = {"preflight", "preview", "apply_site", "remove_site", "status", "rollback"}


def run(*args, timeout=15):
    return subprocess.run(
        args,
        check=True,
        timeout=timeout,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        env={"PATH": BIN_PATH, "LC_ALL": "C"},
    ).stdout.strip()


def trusted(path: Path):
    info = path.lstat()
    if (
        info.st_uid != 0
        or (info.st_mode & 0o022)
        or path.resolve() != path
        or not (stat.S_ISREG(info.st_mode) or stat.S_ISDIR(info.st_mode))
    ):
        raise ValueError(f"unsafe path: {path.name}")


def atomic_write(path: Path, content: str, mode: int = 0o600):
    trusted(path.parent)
    if path.exists() or path.is_symlink():
        trusted(path)
    fd, tmp_name = tempfile.mkstemp(dir=path.parent, prefix=".hr-wg-")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as stream:
            stream.write(content)
            stream.flush()
            os.fsync(stream.fileno())
            os.fchmod(stream.fileno(), mode)
        os.replace(tmp_name, path)
    finally:
        Path(tmp_name).unlink(missing_ok=True)


def validate_iface(iface: str) -> str:
    if not isinstance(iface, str) or not IFACE_RE.fullmatch(iface):
        raise ValueError("invalid interface name")
    return iface


def validate_private_ip(addr: str) -> str:
    if not isinstance(addr, str):
        raise ValueError("invalid IPv4 address")
    ip = ipaddress.IPv4Address(addr.strip())
    if not any(ip in block for block in PRIVATE_NETS):
        raise ValueError("address must be RFC1918 private IPv4")
    return str(ip)


def validate_wg_key(key: str) -> str:
    if not isinstance(key, str) or not WG_KEY_RE.fullmatch(key.strip()):
        raise ValueError("invalid WireGuard public key format")
    return key.strip()


def validate_port(port, default_val: int) -> int:
    if port is None:
        return default_val
    if isinstance(port, bool) or not isinstance(port, int) or not (1 <= port <= 65535):
        raise ValueError("invalid port")
    return port


def detect_active_wg_interface(preferred: str = "hrwg") -> str:
    if preferred:
        validate_iface(preferred)
        conf = WG_DIR / f"{preferred}.conf"
        if conf.exists():
            return preferred
    try:
        ifaces = run("wg", "show", "interfaces").split()
        if ifaces and IFACE_RE.fullmatch(ifaces[0]):
            return ifaces[0]
    except (OSError, subprocess.SubprocessError):
        pass
    return preferred or "hrwg"


def parse_wg_conf_redacted(conf_path: Path):
    """Parse WireGuard config metadata without ever returning PrivateKey."""
    if not conf_path.exists():
        raise FileNotFoundError("WireGuard config not found")
    trusted(conf_path)
    lines = conf_path.read_text(encoding="utf-8").splitlines()
    section = None
    local_ip = None
    save_config = False
    table_off = False
    peers = []
    current_peer = None

    for idx, raw in enumerate(lines):
        stripped = raw.strip()
        if not stripped or stripped.startswith("#"):
            continue
        if stripped.startswith("[") and stripped.endswith("]"):
            sec = stripped[1:-1].strip().lower()
            section = sec
            if sec == "peer":
                current_peer = {
                    "publicKey": None,
                    "endpoint": None,
                    "allowedIps": [],
                    "allowedLineIdx": None,
                }
                peers.append(current_peer)
            continue
        if "=" not in stripped:
            continue
        key, val = [part.strip() for part in stripped.split("=", 1)]
        k_low = key.lower()
        if section == "interface":
            if k_low == "address":
                first = val.split(",")[0].strip().split("/")[0]
                try:
                    local_ip = validate_private_ip(first)
                except ValueError:
                    pass
            elif k_low == "saveconfig" and val.lower() == "true":
                save_config = True
            elif k_low == "table" and val.lower() == "off":
                table_off = True
        elif section == "peer" and current_peer is not None:
            if k_low == "publickey":
                current_peer["publicKey"] = val
            elif k_low == "endpoint":
                current_peer["endpoint"] = val
            elif k_low == "allowedips":
                current_peer["allowedLineIdx"] = idx
                current_peer["allowedIps"] = [
                    item.strip() for item in val.split(",") if item.strip()
                ]

    return {
        "lines": lines,
        "localIp": local_ip,
        "saveConfig": save_config,
        "tableOff": table_off,
        "peers": peers,
    }


def route_conflicts_for_host(target_ip: str, iface: str) -> dict:
    """Check whether target_ip/32 conflicts with a non-tunnel route (ignoring default route)."""
    target_net = ipaddress.IPv4Network(f"{target_ip}/32", strict=True)
    conflicts = []
    try:
        routes = json.loads(run("ip", "-j", "-4", "route", "show", "table", "all"))
    except (OSError, subprocess.SubprocessError, json.JSONDecodeError):
        return {"checked": False, "conflicts": []}

    for route in routes:
        dst = route.get("dst", "")
        if not dst or dst in ("default", "0.0.0.0/0"):
            continue
        dev = route.get("dev", "")
        if dev == iface:
            continue
        try:
            net = ipaddress.IPv4Network(dst, strict=False)
        except ValueError:
            continue
        if target_net.subnet_of(net) and net.prefixlen > 0:
            conflicts.append({"dst": dst, "dev": dev, "table": route.get("table", "main")})

    return {"checked": True, "conflicts": conflicts}


def read_live_wg_status(iface: str, targets=(), expected=None) -> dict:
    """Read live WireGuard handshake & transfer status without exporting private keys."""
    result = {
        "interfaceUp": False,
        "localIp": None,
        "handshakeAgeSec": None,
        "siteHandshakeAgeSec": None,
        "rxBytes": 0,
        "txBytes": 0,
        "allowedCidrs": [],
    }
    try:
        devs = json.loads(run("ip", "-j", "-4", "address", "show", "dev", iface))
        if devs and "UP" in devs[0].get("flags", []):
            result["interfaceUp"] = True
            addr_info = devs[0].get("addr_info", [])
            if addr_info:
                result["localIp"] = addr_info[0].get("local")
    except (OSError, subprocess.SubprocessError, json.JSONDecodeError):
        return result

    now = int(time.time())
    try:
        allowed_raw = run("wg", "show", iface, "allowed-ips")
        hs_raw = run("wg", "show", iface, "latest-handshakes")
        tx_raw = run("wg", "show", iface, "transfer")
        # Do not let a healthy unrelated peer validate a stale or split route.
        # Peer identities stay inside the helper and never enter the report.
        owners = {f"{ip}/32": set() for ip in targets}
        for line in allowed_raw.splitlines():
            parts = line.split()
            if len(parts) >= 2:
                result["allowedCidrs"].extend(parts[1:])
                for cidr in owners.keys() & set(parts[1:]):
                    owners[cidr].add(parts[0])
        target_peers = set().union(*owners.values())
        unique_owner = len(target_peers) == 1 and all(owners.values())
        if expected:
            routes = {cidr for row in allowed_raw.splitlines() if row.split()[:1] == [expected]
                      for cidr in row.split()[1:]}
            unique_owner = unique_owner and target_peers == {expected} and routes == set(owners)
            result["peerMatched"] = unique_owner
        ages = []
        for line in hs_raw.splitlines():
            parts = line.split()
            if len(parts) == 2:
                ts = int(parts[1])
                if 0 < ts <= now:
                    ages.append(now - ts)
                    if unique_owner and parts[0] in target_peers:
                        result["siteHandshakeAgeSec"] = now - ts
        if ages:
            result["handshakeAgeSec"] = min(ages)
        for line in tx_raw.splitlines():
            parts = line.split()
            if len(parts) == 3:
                if expected and unique_owner and parts[0] == expected:
                    result["siteRxBytes"] = int(parts[1])
                    result["siteTxBytes"] = int(parts[2])
                result["rxBytes"] += int(parts[1])
                result["txBytes"] += int(parts[2])
    except (OSError, subprocess.SubprocessError, ValueError):
        pass
    return result


def check_return_route(target_ip: str, iface: str) -> bool:
    try:
        out = run("ip", "-j", "-4", "route", "get", target_ip)
        rows = json.loads(out)
        return bool(rows and rows[0].get("dev") == iface)
    except (OSError, subprocess.SubprocessError, json.JSONDecodeError):
        return False


def create_backup(conf_path: Path, iface: str) -> Path:
    BACKUP_DIR.mkdir(mode=0o700, parents=True, exist_ok=True)
    trusted(BACKUP_DIR)
    stamp = time.strftime("%Y%m%d-%H%M%S", time.gmtime()) + f"-{time.time_ns()}"
    backup_path = BACKUP_DIR / f"{iface}.{stamp}.conf.bak"
    atomic_write(backup_path, conf_path.read_text(encoding="utf-8"), mode=0o600)
    return backup_path


def build_updated_conf(parsed: dict, target_cidrs: list, mode: str) -> tuple:
    """Add or remove /32 host CIDRs on the hub peer without touching PrivateKey or other peers."""
    if not parsed["peers"]:
        raise ValueError("No hub peer found in WireGuard configuration")
    hub_peer = parsed["peers"][0]
    if hub_peer["allowedLineIdx"] is None or not hub_peer["publicKey"]:
        raise ValueError("Hub peer missing PublicKey or AllowedIPs")

    existing = list(hub_peer["allowedIps"])
    if not existing:
        raise ValueError("Hub peer AllowedIPs is empty")
    hub_anchor_cidr = existing[0]  # First /32 is the hub IP — never remove it.

    if mode == "add":
        # WireGuard silently steals overlapping AllowedIPs across peers; reject duplicates on other peers.
        other_peer_cidrs = set()
        for other_peer in parsed["peers"][1:]:
            other_peer_cidrs.update(other_peer.get("allowedIps", []))
        for cidr in target_cidrs:
            target = ipaddress.ip_network(cidr)
            if any(target.overlaps(ipaddress.ip_network(other, strict=False)) for other in other_peer_cidrs):
                raise ValueError(f"Duplicate AllowedIPs {cidr} already assigned to another peer")
        merged = list(existing)
        for cidr in target_cidrs:
            if cidr not in merged:
                merged.append(cidr)
    elif mode == "remove":
        for cidr in target_cidrs:
            if cidr == hub_anchor_cidr or cidr == "0.0.0.0/0":
                raise ValueError("Refusing to remove hub anchor or default route")
        merged = [c for c in existing if c not in target_cidrs]
        if hub_anchor_cidr not in merged:
            raise ValueError("Hub anchor must remain in AllowedIPs")
    else:
        raise ValueError("invalid update mode")

    new_lines = list(parsed["lines"])
    new_lines[hub_peer["allowedLineIdx"]] = f"AllowedIPs = {', '.join(merged)}"
    return "\n".join(new_lines) + "\n", hub_peer["publicKey"], merged, existing


def apply_firewall_rules(source_ip: str, iface: str, enable_radius: bool, remove: bool = False):
    """Apply or remove explicitly scoped UFW rules on the WG interface only (never public)."""
    if not shutil.which("ufw", path=BIN_PATH):
        return {"applied": False, "tool": "none", "note": "ufw not installed; review firewall manually"}

    rules = []
    if enable_radius or remove:
        rules.append(("1812", "udp", f"hr-remote-{source_ip}-rad-auth"))
        rules.append(("1813", "udp", f"hr-remote-{source_ip}-rad-acct"))

    executed = []
    # Never remove an equivalent operator-owned rule. Check the manager's
    # exact comment, interface, source, UDP port and direction before deletion.
    for port, proto, comment in rules:
        spec = ["allow", "in", "on", iface, "from", f"{source_ip}/32", "to", "any", "port", port, "proto", proto]
        if remove:
            entries = [shlex.split(line) for line in run("ufw", "show", "added").splitlines()
                       if line.startswith("ufw ") and comment in line]
            if not entries:
                continue
            expected = ["ufw", *spec, "comment", comment]
            proto_first = ["ufw", *spec[:4], *spec[-2:], *spec[4:-2], "comment", comment]
            actual = [source_ip + "/32" if tok == source_ip else tok for tok in entries[0]]
            if len(entries) != 1 or actual not in (expected, proto_first):
                raise RuntimeError("Ambiguous managed firewall rule; review required")
            cmd = ["ufw", "delete", *spec]
        else:
            cmd = ["ufw", *spec, "comment", comment]
        run(*cmd)
        executed.append(" ".join(cmd))
        if remove and comment in run("ufw", "show", "added"):
            raise RuntimeError("Firewall removal not confirmed")
    return {"applied": True, "tool": "ufw", "rules": executed}


def action_preflight(payload: dict) -> dict:
    iface = detect_active_wg_interface(payload.get("iface", "hrwg"))
    tools = {name: bool(shutil.which(name, path=BIN_PATH)) for name in ("wg", "wg-quick", "ip", "systemctl", "ufw", "nft")}
    conf_path = WG_DIR / f"{iface}.conf"
    discovered = {"iface": iface, "configExists": conf_path.exists(), "dellTunnelIp": None, "hubEndpoint": None, "hubTunnelIp": None, "existingAllowedCidrs": []}
    if conf_path.exists():
        try:
            parsed = parse_wg_conf_redacted(conf_path)
            discovered["dellTunnelIp"] = parsed["localIp"]
            discovered["saveConfigEnabled"] = parsed["saveConfig"]
            discovered["tableOff"] = parsed["tableOff"]
            if parsed["peers"]:
                hub = parsed["peers"][0]
                discovered["hubEndpoint"] = hub["endpoint"]
                discovered["existingAllowedCidrs"] = hub["allowedIps"]
                if hub["allowedIps"]:
                    discovered["hubTunnelIp"] = hub["allowedIps"][0].split("/")[0]
        except (OSError, ValueError):
            pass
    live = read_live_wg_status(iface)
    return {
        "ok": True,
        "action": "preflight",
        "tools": tools,
        "discovered": discovered,
        "live": live,
    }


def action_preview(payload: dict) -> dict:
    iface = validate_iface(payload.get("iface", "hrwg"))
    tunnel_ip = validate_private_ip(payload["tunnelIp"])
    nas_ip = validate_private_ip(payload.get("nasSourceIp") or tunnel_ip)
    enable_radius = bool(payload.get("enableRadius", False))
    if payload.get("wgPublicKey"):
        validate_wg_key(payload["wgPublicKey"])

    target_cidrs = [f"{tunnel_ip}/32"]
    if nas_ip != tunnel_ip:
        target_cidrs.append(f"{nas_ip}/32")

    conf_path = WG_DIR / f"{iface}.conf"
    conflicts = route_conflicts_for_host(tunnel_ip, iface)
    if nas_ip != tunnel_ip:
        nas_conflicts = route_conflicts_for_host(nas_ip, iface)
        conflicts["checked"] &= nas_conflicts["checked"]
        conflicts["conflicts"].extend(nas_conflicts["conflicts"])

    current_allowed = []
    proposed_allowed = list(target_cidrs)
    if conf_path.exists():
        parsed = parse_wg_conf_redacted(conf_path)
        _, _, proposed_allowed, current_allowed = build_updated_conf(parsed, target_cidrs, "add")

    return {
        "ok": conflicts["checked"] and len(conflicts["conflicts"]) == 0,
        "routesChecked": conflicts["checked"],
        "action": "preview",
        "iface": iface,
        "targetCidrs": target_cidrs,
        "currentAllowedIps": current_allowed,
        "proposedAllowedIps": proposed_allowed,
        "routeConflicts": conflicts["conflicts"],
        "firewallPreview": (
            [f"ufw allow in on {iface} from {nas_ip}/32 to any port 1812/udp",
             f"ufw allow in on {iface} from {nas_ip}/32 to any port 1813/udp"]
            if enable_radius else ["Management-only mode: no inbound RADIUS ports opened"]
        ),
        "defaultRouteUntouched": True,
        "hubTunnelPreserved": True,
    }


def action_apply_site(payload: dict) -> dict:
    if payload.get("authorized") is not True:
        raise PermissionError("Explicit authorization required (authorized: true)")

    iface = validate_iface(payload.get("iface", "hrwg"))
    tunnel_ip = validate_private_ip(payload["tunnelIp"])
    nas_ip = validate_private_ip(payload.get("nasSourceIp") or tunnel_ip)
    enable_radius = bool(payload.get("enableRadius", False))
    if payload.get("wgPublicKey"):
        validate_wg_key(payload["wgPublicKey"])

    target_cidrs = [f"{tunnel_ip}/32"]
    if nas_ip != tunnel_ip:
        target_cidrs.append(f"{nas_ip}/32")

    conflicts = route_conflicts_for_host(tunnel_ip, iface)
    if nas_ip != tunnel_ip:
        nas_conflicts = route_conflicts_for_host(nas_ip, iface)
        conflicts["checked"] &= nas_conflicts["checked"]
        conflicts["conflicts"].extend(nas_conflicts["conflicts"])
    if not conflicts["checked"]:
        raise ValueError("Route inventory unavailable; aborting apply")
    if conflicts["conflicts"]:
        raise ValueError("Route conflict detected; aborting apply")

    conf_path = WG_DIR / f"{iface}.conf"
    parsed = parse_wg_conf_redacted(conf_path)
    new_conf, hub_pubkey, merged_cidrs, old_cidrs = build_updated_conf(parsed, target_cidrs, "add")
    backup_path = create_backup(conf_path, iface)

    try:
        atomic_write(conf_path, new_conf, mode=0o600)
        run("wg", "set", iface, "peer", hub_pubkey, "allowed-ips", ",".join(merged_cidrs))
        for cidr in target_cidrs:
            run("ip", "-4", "route", "replace", cidr, "dev", iface)
        # Verify both the relay and its routed NAS before changing firewall rules.
        if not all(check_return_route(ip, iface) for ip in {tunnel_ip, nas_ip}):
            raise RuntimeError("Post-apply return route verification failed")
        revoke = payload.get("revokeRadius") is True and not enable_radius
        fw = apply_firewall_rules(nas_ip, iface, enable_radius, remove=revoke)
    except Exception as exc:
        # Automatic atomic rollback
        try:
            atomic_write(conf_path, backup_path.read_text(encoding="utf-8"), mode=0o600)
            run("wg", "set", iface, "peer", hub_pubkey, "allowed-ips", ",".join(old_cidrs))
            for cidr in target_cidrs:
                if cidr not in old_cidrs:
                    try:
                        run("ip", "-4", "route", "del", cidr, "dev", iface)
                    except subprocess.SubprocessError:
                        pass
        except Exception:
            pass
        raise RuntimeError(f"Apply failed; verify rollback and firewall: {exc}") from exc

    return {
        "ok": True,
        "action": "apply_site",
        "iface": iface,
        "appliedCidrs": target_cidrs,
        "backupPath": str(backup_path),
        "firewall": fw,
        "verified": True,
    }


def action_remove_site(payload: dict) -> dict:
    if payload.get("authorized") is not True:
        raise PermissionError("Explicit authorization required (authorized: true)")

    iface = validate_iface(payload.get("iface", "hrwg"))
    tunnel_ip = validate_private_ip(payload["tunnelIp"])
    nas_ip = validate_private_ip(payload.get("nasSourceIp") or tunnel_ip)
    target_cidrs = [f"{tunnel_ip}/32"]
    if nas_ip != tunnel_ip:
        target_cidrs.append(f"{nas_ip}/32")

    conf_path = WG_DIR / f"{iface}.conf"
    parsed = parse_wg_conf_redacted(conf_path)
    new_conf, hub_pubkey, merged_cidrs, _ = build_updated_conf(parsed, target_cidrs, "remove")
    backup_path = create_backup(conf_path, iface)

    atomic_write(conf_path, new_conf, mode=0o600)
    run("wg", "set", iface, "peer", hub_pubkey, "allowed-ips", ",".join(merged_cidrs))
    for cidr in target_cidrs:
        try:
            run("ip", "-4", "route", "del", cidr, "dev", iface)
        except subprocess.SubprocessError:
            pass
    fw = apply_firewall_rules(nas_ip, iface, enable_radius=True, remove=True)

    return {
        "ok": True,
        "action": "remove_site",
        "iface": iface,
        "removedCidrs": target_cidrs,
        "backupPath": str(backup_path),
        "firewall": fw,
    }


def ppp_peer_status(target: str, local: str) -> dict:
    """Prove the local PPP leg, never infer IPsec encryption from a route."""
    routes = json.loads(run("ip", "-j", "-4", "route", "get", target))
    route = routes[0] if len(routes) == 1 else {}
    dev = route.get("dev", "")
    if (not re.fullmatch(r"ppp[0-9]{1,10}", dev) or route.get("gateway")
            or route.get("dst") != target or route.get("prefsrc") != local):
        return {"pppPeerUp": False}
    links = json.loads(run("ip", "-j", "-4", "address", "show", "dev", dev))
    link = links[0] if len(links) == 1 else {}
    up = (link.get("ifname") == dev and {"UP", "POINTOPOINT"} <= set(link.get("flags", []))
          and any(row.get("local") == local and row.get("peer") == target
                  and row.get("prefixlen") == 32 for row in link.get("addr_info", [])))
    return {"pppPeerUp": up}


def action_status(payload: dict) -> dict:
    iface = validate_iface(payload.get("iface", "hrwg"))
    targets = [validate_private_ip(raw) for raw in payload.get("siteIps", [])]
    if payload.get("transport") == "ppp":
        if len(targets) != 1:
            raise ValueError("Expected one PPP peer")
        target = targets[0]
        live = ppp_peer_status(target, validate_private_ip(payload.get("localIp")))
        return {"ok": True, "action": "status", "live": live,
                "sites": {target: {"returnRouteReady": live["pppPeerUp"]}}}
    expected = validate_wg_key(payload["expectedPeer"]) if "expectedPeer" in payload else None
    live = read_live_wg_status(iface, targets, expected)
    site_checks = {}
    for ip in targets:
        site_checks[ip] = {
            "inAllowedIps": f"{ip}/32" in live["allowedCidrs"],
            "returnRouteReady": check_return_route(ip, iface),
        }
    return {
        "ok": True,
        "action": "status",
        "iface": iface,
        "live": live,
        "sites": site_checks,
    }


def action_rollback(payload: dict) -> dict:
    if payload.get("authorized") is not True:
        raise PermissionError("Explicit authorization required (authorized: true)")
    iface = validate_iface(payload.get("iface", "hrwg"))
    conf_path = WG_DIR / f"{iface}.conf"
    if not BACKUP_DIR.exists():
        raise FileNotFoundError("No backup directory found")
    trusted(BACKUP_DIR)
    backups = sorted(BACKUP_DIR.glob(f"{iface}.*.conf.bak"), reverse=True)
    if not backups:
        raise FileNotFoundError("No backup file found for interface")
    latest = backups[0]
    trusted(latest)
    content = latest.read_text(encoding="utf-8")
    atomic_write(conf_path, content, mode=0o600)
    parsed = parse_wg_conf_redacted(conf_path)
    if parsed["peers"] and parsed["peers"][0]["publicKey"]:
        hub = parsed["peers"][0]
        run("wg", "set", iface, "peer", hub["publicKey"], "allowed-ips", ",".join(hub["allowedIps"]))
    return {
        "ok": True,
        "action": "rollback",
        "iface": iface,
        "restoredFrom": str(latest),
    }


def dispatch(payload: dict) -> dict:
    if not isinstance(payload, dict):
        raise ValueError("Payload must be a JSON object")
    action = payload.get("action")
    if action == "gateway":
        module = Path("/usr/local/lib/hadramout-links/hr_gateway.py")
        root = Path("/var/lib/hadramout-links")
        trusted(module.parent)
        trusted(module)
        trusted(root)
        if root.stat().st_mode & 0o077:
            raise PermissionError("gateway storage permissions")
        gateway = runpy.run_path(str(module))
        if payload.get("op") == "preflight":
            if set(payload) != {"action", "op", "authorized"} or payload["authorized"] is not True:
                raise PermissionError("invalid local check")
            # Never discover a tunnel, load its configuration or call the gateway during setup.
            marker = root / "dell-host"
            host = marker.is_file() and not marker.is_symlink() and not os.path.lexists(root / "gateway")
            if host:
                trusted(marker)
            return {"ok": True, "action": "gateway-preflight", "dellVersion": gateway["VERSION"],
                    "host": host, "tools": {name: bool(shutil.which(name, path=BIN_PATH))
                                            for name in ("wg", "ip", "nft")}}
        try:
            with gateway["lock"]():
                return gateway["bridge"](payload)
        except Exception as exc:
            return {"ok": False, "code": gateway["error_code"](exc)}
    if action in {"rollback", "apply_site", "remove_site"}:
        # Legacy whole-interface restoration cannot prove ownership of managed overlays.
        for path in Path("/var/lib/hadramout-links").glob("gw_*"):
            cred = json.loads(path.read_text())
            if cred and cred["g"]["iface"] == payload.get("iface", "hrwg"):
                raise PermissionError("managed gateway interface")
    if action not in ALLOWED_ACTIONS:
        raise ValueError(f"Unsupported action: {action}")
    if action == "preflight":
        return action_preflight(payload)
    if action == "preview":
        return action_preview(payload)
    if action == "apply_site":
        return action_apply_site(payload)
    if action == "remove_site":
        return action_remove_site(payload)
    if action == "status":
        return action_status(payload)
    return action_rollback(payload)


def main() -> int:
    if len(sys.argv) != 1:
        print(json.dumps({"ok": False, "error": "CLI arguments are forbidden; pass JSON on stdin"}))
        return 1
    try:
        raw = sys.stdin.read(65536)
        payload = json.loads(raw)
        LOCK_FILE.parent.mkdir(parents=True, exist_ok=True)
        with open(LOCK_FILE, "a+", encoding="utf-8") as lock_fh:
            try:
                fcntl.flock(lock_fh.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                print(json.dumps({"ok": False, "error": "Another remote-site operation is in progress", "code": "LOCK_BUSY"}))
                return 2
            result = dispatch(payload)
            print(json.dumps(result, separators=(",", ":")))
            return 0
    except PermissionError as exc:
        print(json.dumps({"ok": False, "error": str(exc), "code": "UNAUTHORIZED"}))
        return 1
    except (ValueError, KeyError, FileNotFoundError, RuntimeError, subprocess.SubprocessError, json.JSONDecodeError) as exc:
        print(json.dumps({"ok": False, "error": str(exc), "code": "OPERATION_FAILED"}))
        return 1


if __name__ == "__main__":
    sys.exit(main())

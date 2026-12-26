#!/usr/bin/python3 -I
"""Restricted local VPN/VPS control-plane helper for Hadramout RadiusPlus.

Security invariants:
- Reads JSON payload exclusively from stdin (no secrets in argv/ps/env).
- Strict action allowlist and strict regex validation for all network inputs.
- Zero-downtime peer management:
  * WireGuard uses `wg syncconf` (never bounces wg0 on peer add/remove).
  * L2TP updates `/etc/ppp/chap-secrets` under flock and never restarts xl2tpd
    on peer add/remove; peer removal terminates only that peer's pppd PID.
- High-scale Linux kernel tuning for multi-router RADIUS/CoA over VPN.
"""
import base64
import fcntl
import ipaddress
import json
import os
from pathlib import Path
import re
import signal
import stat
import subprocess
import sys
import tempfile
import time

WG_IFACE_RE = re.compile(r"^[a-zA-Z0-9_-]{1,15}$")
WG_KEY_RE = re.compile(r"^[A-Za-z0-9+/]{42,43}=$")
SAFE_USER_RE = re.compile(r"^[a-zA-Z0-9_-]{1,64}$")
SAFE_PASS_RE = re.compile(r"^[A-Za-z0-9!@#%^&*()_+\-=.:]{8,128}$")

LOCK_PATH = Path("/run/hadramout-vpn-ctl.lock")
WG_DIR = Path("/etc/wireguard")
WG_KEYS_DIR = WG_DIR / "keys"
WG_INFO = WG_DIR / "wg-server-info.json"
L2TP_DIR = Path("/etc/salfanet/l2tp")
L2TP_INFO = L2TP_DIR / "l2tp-server-info.json"
CHAP_SECRETS = Path("/etc/ppp/chap-secrets")
SYSCTL_FILE = Path("/etc/sysctl.d/99-hadramout-vpn-tuning.conf")

SAFE_ENV = {"PATH": "/usr/sbin:/usr/bin:/sbin:/bin", "LC_ALL": "C"}

HIGH_SCALE_SYSCTL = """# Hadramout RadiusPlus — High-Scale Multi-Router VPN & RADIUS Kernel Tuning
net.ipv4.ip_forward = 1
net.core.rmem_max = 16777216
net.core.wmem_max = 16777216
net.core.rmem_default = 262144
net.core.wmem_default = 262144
net.core.netdev_max_backlog = 5000
net.core.netdev_budget = 600
net.core.default_qdisc = fq
net.ipv4.tcp_congestion_control = bbr
"""


def run(*args, stdin_data=None, timeout=30, check=True):
    return subprocess.run(
        args,
        input=stdin_data,
        check=check,
        timeout=timeout,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        env=SAFE_ENV,
    )


def validate_iface(iface: str) -> str:
    val = str(iface or "wg0").strip()
    if not WG_IFACE_RE.fullmatch(val):
        raise ValueError("Invalid WireGuard interface name")
    return val


def validate_ipv4(value: str) -> str:
    addr = ipaddress.IPv4Address(str(value or "").strip())
    return str(addr)


def validate_subnet_24(value: str) -> ipaddress.IPv4Network:
    net = ipaddress.IPv4Network(str(value or "").strip(), strict=False)
    if not net.is_private or net.prefixlen < 16 or net.prefixlen > 29:
        raise ValueError("Subnet must be a private IPv4 CIDR (/16-/29)")
    return net


def validate_port(value, default=51820) -> int:
    port = int(default if value is None else value)
    if port < 1024 or port > 65535:
        raise ValueError("Port must be between 1024 and 65535")
    return port


def atomic_write(path: Path, content: bytes, mode: int = 0o600):
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(dir=str(path.parent))
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(content)
            stream.flush()
            os.fsync(stream.fileno())
            os.fchmod(stream.fileno(), mode)
        os.replace(tmp_name, path)
    finally:
        Path(tmp_name).unlink(missing_ok=True)


def ensure_iptables(args, table=None):
    prefix = ["-t", table] if table else []
    check_res = run("/usr/sbin/iptables", *prefix, "-C", *args, check=False, timeout=10)
    if check_res.returncode != 0:
        run("/usr/sbin/iptables", *prefix, "-I", *args, check=False, timeout=10)


def ensure_ufw_udp(port: int, comment: str):
    if run("/usr/bin/which", "ufw", check=False).returncode == 0:
        st = run("/usr/sbin/ufw", "status", check=False, timeout=10)
        if b"Status: active" in st.stdout:
            run("/usr/sbin/ufw", "allow", f"{port}/udp", "comment", comment, check=False, timeout=10)


def apply_kernel_tuning(wg_iface="wg0"):
    atomic_write(SYSCTL_FILE, HIGH_SCALE_SYSCTL.encode("utf-8"), 0o644)
    run("/usr/sbin/sysctl", "-p", str(SYSCTL_FILE), check=False, timeout=15)
    # Clamp TCP MSS to PMTU on VPN interfaces to prevent Starlink/PPPoE stalls
    for iface in (wg_iface, "ppp+"):
        for direction in ("-i", "-o"):
            ensure_iptables([
                "FORWARD", direction, iface,
                "-p", "tcp", "--tcp-flags", "SYN,RST", "SYN",
                "-j", "TCPMSS", "--clamp-mss-to-pmtu",
            ], table="mangle")
    return {"tuned": True, "sysctlFile": str(SYSCTL_FILE)}


def parse_wg_dump(raw_output: str, now_ts: int | None = None):
    now = int(time.time()) if now_ts is None else int(now_ts)
    lines = [l for l in raw_output.splitlines() if l.strip()]
    peers = []
    for line in lines[1:]:
        parts = line.split("\t")
        if len(parts) < 7:
            continue
        pub, psk, endpoint, allowed, handshake, rx, tx = parts[:7]
        hs = int(handshake) if handshake.isdigit() else 0
        age = (now - hs) if hs > 0 and now >= hs else None
        peers.append({
            "publicKey": pub,
            "hasPsk": psk != "(none)" and bool(psk),
            "endpoint": None if endpoint == "(none)" else endpoint,
            "allowedIps": None if allowed == "(none)" else allowed,
            "lastHandshakeEpoch": hs,
            "handshakeAgeSec": age,
            "online": age is not None and age <= 180,
            "rxBytes": int(rx) if rx.isdigit() else 0,
            "txBytes": int(tx) if tx.isdigit() else 0,
        })
    return peers


def detect_public_ip() -> str:
    for url in ("https://api.ipify.org", "https://ifconfig.me/ip"):
        res = run(
            "/usr/bin/curl", "-4", "-fsSL", "--connect-timeout", "4", "--max-time", "6", url,
            check=False, timeout=8,
        )
        if res.returncode == 0:
            candidate = res.stdout.decode("utf-8", errors="ignore").strip()
            try:
                return str(ipaddress.IPv4Address(candidate))
            except ValueError:
                pass
    res = run("/usr/bin/hostname", "-I", check=False, timeout=5)
    if res.returncode == 0:
        for tok in res.stdout.decode("utf-8", errors="ignore").split():
            try:
                ip = ipaddress.IPv4Address(tok)
                if not ip.is_loopback:
                    return str(ip)
            except ValueError:
                continue
    return "unknown"


def wg_sync(iface: str):
    stripped = run("/usr/bin/wg-quick", "strip", iface, timeout=10).stdout
    fd, tmp_name = tempfile.mkstemp(prefix="wg-strip-")
    try:
        with os.fdopen(fd, "wb") as stream:
            stream.write(stripped)
            stream.flush()
            os.fchmod(stream.fileno(), 0o600)
        run("/usr/bin/wg", "syncconf", iface, tmp_name, timeout=10)
    finally:
        Path(tmp_name).unlink(missing_ok=True)
    return {"synced": True, "interface": iface}


def wg_genpsk():
    res = run("/usr/bin/wg", "genpsk", check=False, timeout=5)
    if res.returncode == 0 and res.stdout.strip():
        return {"presharedKey": res.stdout.decode("utf-8").strip()}
    return {"presharedKey": base64.b64encode(os.urandom(32)).decode("ascii")}


def wg_bootstrap(payload):
    iface = validate_iface(payload.get("interface", "wg0"))
    net = validate_subnet_24(payload.get("subnet", "10.200.0.0/24"))
    port = validate_port(payload.get("port", 51820))
    mtu = int(payload.get("mtu", 1420))
    if mtu < 1280 or mtu > 1500:
        raise ValueError("MTU must be between 1280 and 1500")

    # Install wireguard-tools if missing
    if run("/usr/bin/which", "wg", check=False).returncode != 0:
        run("/usr/bin/apt-get", "update", "-qq", timeout=90)
        run(
            "/usr/bin/apt-get", "install", "-y", "-qq",
            "wireguard", "wireguard-tools", "iproute2", "iptables",
            timeout=120,
        )

    WG_KEYS_DIR.mkdir(parents=True, exist_ok=True)
    os.chmod(WG_KEYS_DIR, 0o700)
    priv_file = WG_KEYS_DIR / "server.priv"
    pub_file = WG_KEYS_DIR / "server.pub"

    if not priv_file.exists():
        priv_bytes = run("/usr/bin/wg", "genkey", timeout=5).stdout.strip()
        atomic_write(priv_file, priv_bytes + b"\n", 0o600)
    else:
        priv_bytes = priv_file.read_bytes().strip()

    pub_bytes = run("/usr/bin/wg", "pubkey", stdin_data=priv_bytes + b"\n", timeout=5).stdout.strip()
    atomic_write(pub_file, pub_bytes + b"\n", 0o644)

    gateway_ip = str(net.network_address + 1)
    wg_conf = WG_DIR / f"{iface}.conf"
    if not wg_conf.exists():
        post_up = (
            f"iptables -I INPUT -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT; "
            f"iptables -I INPUT -i {iface} -p icmp -j ACCEPT; "
            f"iptables -I INPUT -p udp --dport {port} -j ACCEPT; "
            f"iptables -I FORWARD -i {iface} -j ACCEPT; "
            f"iptables -I FORWARD -o {iface} -j ACCEPT; "
            f"iptables -I INPUT -i {iface} -p udp -m multiport --dports 1812,1813,3799 -j ACCEPT"
        )
        post_down = (
            f"iptables -D INPUT -m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT; "
            f"iptables -D INPUT -i {iface} -p icmp -j ACCEPT; "
            f"iptables -D INPUT -p udp --dport {port} -j ACCEPT; "
            f"iptables -D FORWARD -i {iface} -j ACCEPT; "
            f"iptables -D FORWARD -o {iface} -j ACCEPT; "
            f"iptables -D INPUT -i {iface} -p udp -m multiport --dports 1812,1813,3799 -j ACCEPT"
        )
        conf_body = (
            "# WireGuard VPN Server — Hadramout RadiusPlus (Control Panel Managed)\n"
            "[Interface]\n"
            f"Address = {gateway_ip}/{net.prefixlen}\n"
            f"ListenPort = {port}\n"
            f"MTU = {mtu}\n"
            f"PrivateKey = {priv_bytes.decode('ascii')}\n"
            f"PostUp = {post_up}\n"
            f"PostDown = {post_down}\n"
        )
        atomic_write(wg_conf, conf_body.encode("utf-8"), 0o640)

    apply_kernel_tuning(iface)
    ensure_iptables(["INPUT", "-p", "udp", "--dport", str(port), "-j", "ACCEPT"])
    ensure_ufw_udp(port, "Hadramout WireGuard")
    ensure_iptables(["INPUT", "-i", iface, "-p", "udp", "-m", "multiport", "--dports", "1812,1813,3799", "-j", "ACCEPT"])

    run("/usr/bin/systemctl", "enable", f"wg-quick@{iface}", check=False, timeout=15)
    link_up = run("/usr/sbin/ip", "link", "show", iface, check=False, timeout=5).returncode == 0
    if link_up:
        wg_sync(iface)
    else:
        run("/usr/bin/systemctl", "start", f"wg-quick@{iface}", timeout=20)

    public_ip = str(payload.get("publicIp") or "").strip()
    if public_ip:
        public_ip = validate_ipv4(public_ip)
    else:
        public_ip = detect_public_ip()

    info = {
        "interface": iface,
        "listenPort": port,
        "subnet": str(net),
        "gatewayIp": gateway_ip,
        "poolStart": str(net.network_address + 2),
        "poolEnd": str(net.broadcast_address - 1),
        "mtu": mtu,
        "publicIp": public_ip,
        "publicKey": pub_bytes.decode("ascii"),
        "configFile": str(wg_conf),
        "installedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    }
    atomic_write(WG_INFO, (json.dumps(info, indent=2) + "\n").encode("utf-8"), 0o640)
    return {"installed": True, **info}


def l2tp_bootstrap(payload):
    net = validate_subnet_24(payload.get("subnet", "10.201.0.0/24"))
    psk = str(payload.get("ipsecPsk") or "").strip()
    if psk and not SAFE_PASS_RE.fullmatch(psk):
        raise ValueError("Invalid IPsec PSK format")

    if run("/usr/bin/which", "xl2tpd", check=False).returncode != 0 or run("/usr/sbin/ipsec", "--version", check=False).returncode != 0:
        run("/usr/bin/apt-get", "update", "-qq", timeout=90)
        run(
            "/usr/bin/apt-get", "install", "-y", "-qq",
            "strongswan", "strongswan-pki", "libcharon-extra-plugins",
            "xl2tpd", "ppp", "iptables",
            timeout=150,
        )

    L2TP_DIR.mkdir(parents=True, exist_ok=True)
    os.chmod(L2TP_DIR, 0o700)
    psk_file = L2TP_DIR / "ipsec.psk"
    if not psk:
        if psk_file.exists():
            psk = psk_file.read_text(encoding="utf-8").strip()
        else:
            psk = base64.urlsafe_b64encode(os.urandom(24)).decode("ascii").rstrip("=")[:24]
    atomic_write(psk_file, (psk + "\n").encode("utf-8"), 0o600)

    local_ip = str(net.network_address + 1)
    pool_start = str(net.network_address + 10)
    pool_end = str(net.broadcast_address - 1)

    ipsec_conf = """# Hadramout RadiusPlus — strongSwan L2TP/IPsec (RouterOS v6 compatibility)
config setup
  uniqueids=no

conn %default
  ikelifetime=60m
  keylife=20m
  rekeymargin=3m
  keyingtries=1
  authby=secret
  dpdaction=clear
  dpddelay=30s
  dpdtimeout=120s
  ike=aes256-sha256-modp2048,aes256-sha1-modp1024!
  esp=aes256-sha256,aes256-sha1!

conn L2TP-PSK
  keyexchange=ikev1
  left=%defaultroute
  leftprotoport=17/1701
  right=%any
  rightprotoport=17/%any
  type=transport
  auto=add
"""
    atomic_write(Path("/etc/ipsec.conf"), ipsec_conf.encode("utf-8"), 0o644)
    atomic_write(Path("/etc/ipsec.secrets"), f'%any %any : PSK "{psk}"\n'.encode("utf-8"), 0o600)

    xl2tpd_conf = f"""[global]
port = 1701
auth file = /etc/ppp/chap-secrets
access control = no

[lns default]
ip range = {pool_start}-{pool_end}
local ip = {local_ip}
require chap = yes
refuse pap = yes
require authentication = yes
pppoptfile = /etc/ppp/options.xl2tpd.server
length bit = yes
"""
    atomic_write(Path("/etc/xl2tpd/xl2tpd.conf"), xl2tpd_conf.encode("utf-8"), 0o644)

    ppp_opts = """# Hadramout RadiusPlus — PPP options for xl2tpd (MTU 1400 for stability)
ipcp-accept-local
ipcp-accept-remote
noccp
auth
mtu 1400
mru 1400
nodefaultroute
lock
connect-delay 5000
lcp-echo-interval 30
lcp-echo-failure 4
"""
    atomic_write(Path("/etc/ppp/options.xl2tpd.server"), ppp_opts.encode("utf-8"), 0o644)

    apply_kernel_tuning()
    for p in ("500", "4500"):
        ensure_iptables(["INPUT", "-p", "udp", "--dport", p, "-j", "ACCEPT"])
        ensure_ufw_udp(int(p), "Hadramout IPsec")
    # RFC 3193: Only allow L2TP UDP 1701 inside IPsec; drop unencrypted UDP 1701
    ensure_iptables(["INPUT", "-p", "udp", "--dport", "1701", "-m", "policy", "--dir", "in", "--pol", "none", "-j", "DROP"])
    ensure_iptables(["INPUT", "-p", "udp", "--dport", "1701", "-m", "policy", "--dir", "in", "--pol", "ipsec", "-j", "ACCEPT"])
    ensure_iptables(["INPUT", "-i", "ppp+", "-p", "udp", "-m", "multiport", "--dports", "1812,1813,3799", "-j", "ACCEPT"])

    for svc in ("strongswan-starter", "ipsec"):
        if run("/usr/bin/systemctl", "list-unit-files", f"{svc}.service", check=False).returncode == 0:
            run("/usr/bin/systemctl", "enable", svc, check=False, timeout=15)
            run("/usr/bin/systemctl", "restart", svc, check=False, timeout=20)
            break
    run("/usr/bin/systemctl", "enable", "xl2tpd", check=False, timeout=15)
    run("/usr/bin/systemctl", "restart", "xl2tpd", check=False, timeout=20)

    public_ip = str(payload.get("publicIp") or "").strip()
    public_ip = validate_ipv4(public_ip) if public_ip else detect_public_ip()
    info = {
        "type": "l2tp-ipsec",
        "localIp": local_ip,
        "gateway": local_ip,
        "subnet": str(net),
        "poolStart": pool_start,
        "poolEnd": pool_end,
        "ipsecPsk": psk,
        "publicIp": public_ip,
        "installedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    }
    atomic_write(L2TP_INFO, (json.dumps(info, indent=2) + "\n").encode("utf-8"), 0o640)
    return {"installed": True, **info}


def upsert_chap_secret(chap_path: Path, username: str, password: str, vpn_ip: str):
    if not SAFE_USER_RE.fullmatch(username):
        raise ValueError("Invalid L2TP username")
    if not SAFE_PASS_RE.fullmatch(password):
        raise ValueError("Invalid L2TP password")
    ip_str = validate_ipv4(vpn_ip)
    lines = []
    if chap_path.exists():
        for line in chap_path.read_text(encoding="utf-8").splitlines():
            stripped = line.strip()
            if stripped.startswith(f'"{username}"') or stripped.startswith(f"{username} "):
                continue
            lines.append(line)
    lines.append(f'"{username}" * "{password}" {ip_str}')
    atomic_write(chap_path, ("\n".join(lines).rstrip("\n") + "\n").encode("utf-8"), 0o600)
    return {"added": True, "username": username, "vpnIp": ip_str, "restartedXl2tpd": False}


def remove_chap_secret_and_disconnect_single(chap_path: Path, username: str, vpn_ip: str | None = None):
    if not SAFE_USER_RE.fullmatch(username):
        raise ValueError("Invalid L2TP username")
    discovered_ip = vpn_ip
    kept = []
    if chap_path.exists():
        for line in chap_path.read_text(encoding="utf-8").splitlines():
            stripped = line.strip()
            if stripped.startswith(f'"{username}"') or stripped.startswith(f"{username} "):
                parts = stripped.split()
                if not discovered_ip and len(parts) >= 4:
                    try:
                        discovered_ip = validate_ipv4(parts[3])
                    except ValueError:
                        pass
                continue
            kept.append(line)
    atomic_write(chap_path, ("\n".join(kept).rstrip("\n") + "\n").encode("utf-8"), 0o600)

    terminated_pid = None
    if discovered_ip:
        # Find ONLY the ppp interface carrying discovered_ip and send SIGTERM to its pppd PID
        res = run("/usr/sbin/ip", "-4", "-o", "addr", "show", check=False, timeout=5)
        if res.returncode == 0:
            for line in res.stdout.decode("utf-8", errors="ignore").splitlines():
                if f"peer {discovered_ip}/32" in line:
                    iface_name = line.split(":")[1].strip()
                    pid_file = Path(f"/var/run/{iface_name}.pid")
                    if pid_file.exists():
                        pid_txt = pid_file.read_text(encoding="utf-8").strip().splitlines()[0]
                        if pid_txt.isdigit():
                            pid = int(pid_txt)
                            try:
                                os.kill(pid, signal.SIGTERM)
                                terminated_pid = pid
                            except ProcessLookupError:
                                pass
    return {
        "removed": True,
        "username": username,
        "vpnIp": discovered_ip,
        "terminatedPid": terminated_pid,
        "restartedXl2tpd": False,
    }


def health_check(payload):
    vpn_ip = validate_ipv4(payload.get("vpnIp", ""))
    iface = validate_iface(payload.get("interface", "wg0"))
    pub_key = str(payload.get("publicKey") or "").strip()
    if pub_key and not WG_KEY_RE.fullmatch(pub_key):
        raise ValueError("Invalid WireGuard publicKey")

    ping_res = run("/usr/bin/ping", "-c", "2", "-W", "2", vpn_ip, check=False, timeout=6)
    ping_out = ping_res.stdout.decode("utf-8", errors="ignore")
    latency_ms = None
    m = re.search(r"rtt min/avg/max/mdev = [\d.]+/([\d.]+)/", ping_out)
    if m:
        latency_ms = round(float(m.group(1)), 2)

    wg_peer = None
    if pub_key:
        dump = run("/usr/bin/wg", "show", iface, "dump", check=False, timeout=5)
        if dump.returncode == 0:
            for p in parse_wg_dump(dump.stdout.decode("utf-8", errors="ignore")):
                if p["publicKey"] == pub_key:
                    wg_peer = p
                    break

    ss_res = run("/usr/sbin/ss", "-uln", check=False, timeout=5)
    ss_out = ss_res.stdout.decode("utf-8", errors="ignore")
    radius_listening = (":1812 " in ss_out or ":1812\n" in ss_out) and (":1813 " in ss_out or ":1813\n" in ss_out)

    return {
        "vpnIp": vpn_ip,
        "pingReachable": ping_res.returncode == 0,
        "latencyMs": latency_ms,
        "wgPeer": wg_peer,
        "radiusListening": radius_listening,
    }


def status(payload):
    iface = validate_iface(payload.get("interface", "wg0"))
    wg_dump = run("/usr/bin/wg", "show", iface, "dump", check=False, timeout=5)
    wg_up = wg_dump.returncode == 0
    wg_peers = parse_wg_dump(wg_dump.stdout.decode("utf-8", errors="ignore")) if wg_up else []

    xl2tpd_active = run("/usr/bin/systemctl", "is-active", "xl2tpd", check=False, timeout=5).returncode == 0
    ipsec_active = (
        run("/usr/bin/systemctl", "is-active", "strongswan-starter", check=False, timeout=5).returncode == 0
        or run("/usr/bin/systemctl", "is-active", "ipsec", check=False, timeout=5).returncode == 0
    )
    return {
        "wireguard": {
            "interface": iface,
            "active": wg_up,
            "installed": WG_INFO.exists(),
            "peerCount": len(wg_peers),
            "onlineCount": sum(1 for p in wg_peers if p["online"]),
            "peers": wg_peers,
        },
        "l2tp": {
            "installed": L2TP_INFO.exists(),
            "xl2tpdActive": xl2tpd_active,
            "ipsecActive": ipsec_active,
        },
        "kernelTuned": SYSCTL_FILE.exists(),
    }


def dispatch(payload: dict):
    action = str(payload.get("action") or "").strip()
    if action == "status":
        return status(payload)
    if action == "wg_bootstrap":
        return wg_bootstrap(payload)
    if action == "wg_sync":
        return wg_sync(validate_iface(payload.get("interface", "wg0")))
    if action == "wg_genpsk":
        return wg_genpsk()
    if action == "l2tp_bootstrap":
        return l2tp_bootstrap(payload)
    if action == "l2tp_add_peer":
        return upsert_chap_secret(
            CHAP_SECRETS,
            str(payload.get("username") or "").strip(),
            str(payload.get("password") or "").strip(),
            str(payload.get("vpnIp") or "").strip(),
        )
    if action == "l2tp_remove_peer":
        return remove_chap_secret_and_disconnect_single(
            CHAP_SECRETS,
            str(payload.get("username") or "").strip(),
            str(payload.get("vpnIp") or "").strip() or None,
        )
    if action == "apply_tuning":
        return apply_kernel_tuning(validate_iface(payload.get("interface", "wg0")))
    if action == "health_check":
        return health_check(payload)
    raise ValueError(f"Unsupported action: {action}")


def main():
    raw = sys.stdin.read(65536)
    if not raw.strip():
        print(json.dumps({"ok": False, "error": "Empty stdin payload"}))
        return 1
    payload = json.loads(raw)
    if not isinstance(payload, dict):
        print(json.dumps({"ok": False, "error": "Payload must be a JSON object"}))
        return 1

    LOCK_PATH.parent.mkdir(parents=True, exist_ok=True)
    with open(LOCK_PATH, "w", encoding="utf-8") as lock_file:
        fcntl.flock(lock_file, fcntl.LOCK_EX)
        result = dispatch(payload)
    print(json.dumps({"ok": True, "data": result}))
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:
        print(json.dumps({"ok": False, "error": str(exc)}))
        raise SystemExit(1)

#!/usr/bin/env python3
"""Read-only Linux diagnostics. No network probes, configuration reads or private keys."""
import argparse
import ipaddress
import json
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

BIN_PATH = "/usr/sbin:/usr/bin:/sbin:/bin"
PRIVATE = [ipaddress.ip_network(n) for n in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")]


def read(*args):
    return subprocess.run(args, env={"PATH": BIN_PATH, "LC_ALL": "C"}, timeout=5,
                          stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                          text=True, check=True).stdout.strip()


def forwarding():
    return Path("/proc/sys/net/ipv4/ip_forward").read_text().strip() == "1"


def private_host(addr):
    value = ipaddress.IPv4Address(addr)
    if not any(value in block for block in PRIVATE):
        raise ValueError()
    return str(value)


def peer_values(iface, field):
    # Join rows by public key in memory only. The order of wg output may change.
    values = {}
    for line in read("wg", "show", iface, field).splitlines():
        key, info = line.split(maxsplit=1)
        if key in values:
            raise ValueError()
        values[key] = info
    return values


def assignments(iface):
    result = {}
    for key, networks in peer_values(iface, "allowed-ips").items():
        ips = []
        for host in networks.replace(",", " ").split():
            addr, bits = host.split("/")
            if bits != "32":
                raise ValueError()
            ips.append(private_host(addr))
        if not ips:
            raise ValueError()
        result[key] = sorted(ips)
    return result


def interface_state(iface):
    devices = json.loads(read("ip", "-j", "-4", "address", "show", "dev", iface))
    device, = devices
    if device["ifname"] != iface or "UP" not in device["flags"]:
        raise ValueError()
    address, = device["addr_info"]
    local = private_host(address["local"])
    if address["prefixlen"] != 32:
        raise ValueError()
    port = int(read("wg", "show", iface, "listen-port"))
    if not 1 <= port <= 65535:
        raise ValueError()
    return local, port, forwarding()


def snapshot(iface):
    if not re.fullmatch(r"[a-zA-Z][a-zA-Z0-9_-]{0,14}", iface):
        raise ValueError()
    state = interface_state(iface)
    local, port, forward = state
    allowed = assignments(iface)
    activity = peer_values(iface, "latest-handshakes")
    transfer = peer_values(iface, "transfer")
    # A route can move between existing keys without changing the set of keys.
    # Reject a mixed sample instead of attributing traffic to the wrong site.
    if (allowed.keys() != activity.keys() or allowed.keys() != transfer.keys()
            or assignments(iface) != allowed or interface_state(iface) != state):
        raise ValueError()
    now = int(time.time())
    peers = {}
    for key, ips in allowed.items():
        stamp = int(activity[key])
        rx, tx = map(int, transfer[key].split())
        if min(stamp, rx, tx) < 0 or stamp > now:
            raise ValueError()
        peers[key] = {"allowed": ips, "age": now-stamp if stamp else None, "rx": rx > 0, "tx": tx > 0}
    addresses = [addr for ips in allowed.values() for addr in ips]
    if len(set(addresses)) != len(addresses) or local in addresses:
        raise ValueError()
    report = {"version": 1, "at": now, "local": local, "port": port,
              "forward": forward, "peers": list(peers.values())}
    return report, peers


def check(iface):
    return snapshot(iface)[0]


def wait_for_operator():
    if not sys.stdin.isatty():
        raise ValueError()
    print("حُفظت القراءة الأولى في الذاكرة. بعد التغيير المأذون واختبار الاتصال، اضغط إدخال لقراءة الحالة مجددًا.",
          file=sys.stderr, flush=True)
    input()


def revoked_routes(iface, allowed):
    """Check route assignments to this interface without returning the routing table."""
    targets = [ipaddress.IPv4Address(value) for value in allowed]
    result = "clear"
    try:
        routes = json.loads(read("ip", "-j", "-4", "route", "show", "table", "all"))
        if not isinstance(routes, list) or not routes:
            return "unknown"
        for route in routes:
            dst = route["dst"]
            if not isinstance(dst, str):
                return "unknown"
            network = ipaddress.IPv4Network("0.0.0.0/0" if dst == "default" else dst, strict=False)
            if not any(target in network for target in targets):
                continue
            # A prefix or default route can cover a removed /32. A route in
            # another table or one leg of a multipath route still matters.
            if route.get("type") in ("blackhole", "unreachable", "prohibit", "throw"):
                continue
            hops = route.get("nexthops", route.get("multipath", [route]))
            if not isinstance(hops, list) or not hops:
                return "unknown"
            for hop in hops:
                if not isinstance(hop, dict):
                    return "unknown"
                if hop.get("dev") == iface:
                    return "present"
                if not isinstance(hop.get("dev"), str) or not hop["dev"]:
                    # Unresolved next-hop identifiers cannot establish removal.
                    result = "unknown"
    except (KeyError, OSError, ValueError, TypeError, AttributeError, subprocess.SubprocessError):
        return "unknown"
    return result


def review(iface, mode, address, wait=wait_for_operator):
    """Compare peer assignments in two local reads. This tool never changes them."""
    address = private_host(address)
    before, original = snapshot(iface)
    old, = [key for key, row in original.items() if address in row["allowed"]]
    allowed = sorted(original[old]["allowed"])
    wait()
    routes = revoked_routes(iface, allowed) if mode == "revoke" else None
    after, current = snapshot(iface)
    if (old in current or mode not in ("rotate", "revoke") or
            any(before[k] != after[k] for k in ("local", "port", "forward")) or
            not 0 < after["at"]-before["at"] <= 3600):
        raise ValueError()
    for key, peer in original.items():
        if key == old:
            continue
        if key not in current or sorted(current[key]["allowed"]) != sorted(peer["allowed"]):
            raise ValueError()
    added = current.keys()-original.keys()
    if mode == "rotate":
        new, = added
        replacement = current[new]
        age = replacement["age"]
        if (sorted(replacement["allowed"]) != allowed or age is None or age > 180 or
                after["at"]-age <= before["at"] or not replacement["rx"] or not replacement["tx"]):
            raise ValueError()
    elif added:
        raise ValueError()
    change = {"mode": mode, "before": before["at"], "allowed": allowed}
    if mode == "revoke":
        return {**after, "version": 3, "change": {**change, "routeStatus": routes}}
    return {**after, "version": 2, "change": change}


def preflight():
    tools = {name: bool(shutil.which(name, path=BIN_PATH)) for name in ("wg", "wg-quick", "ip", "systemctl")}
    return {"tools": tools, "ipv4Forwarding": forwarding(),
            "rebootRequested": Path("/run/reboot-required").exists(),
            "freeRootMiB": shutil.disk_usage("/").free // (1024 * 1024)}



def route_check(subnet):
    """Check all IPv4 routing tables without exporting local network inventory."""
    target = ipaddress.IPv4Network(subnet, strict=True)
    if target.prefixlen != 24 or not any(target.subnet_of(block) for block in PRIVATE):
        raise ValueError()
    routes = json.loads(read("ip", "-j", "-4", "route", "show", "table", "all"))
    if not isinstance(routes, list):
        raise ValueError()
    overlaps = 0
    for route in routes:
        destination = route["dst"]
        if destination in ("default", "0.0.0.0/0"):
            continue
        network = ipaddress.IPv4Network(destination, strict=False)
        if target.overlaps(network):
            overlaps += 1
    return {"version": 1, "subnet": str(target), "overlapCount": overlaps,
            "clear": overlaps == 0}


def main():
    parser = argparse.ArgumentParser(description="فحص محلي للقراءة فقط دون اتصال بالخادم البعيد")
    commands = parser.add_subparsers(dest="mode", required=True)
    commands.add_parser("preflight")
    commands.add_parser("check").add_argument("iface")
    commands.add_parser("routes").add_argument("subnet")
    peer = commands.add_parser("review", help="مقارنة محلية قبل تبديل مفتاح نظير أو سحبه وبعده")
    peer.add_argument("iface")
    peer.add_argument("action", choices=("rotate", "revoke"))
    peer.add_argument("address")
    args = parser.parse_args()
    try:
        if args.mode == "preflight":
            result = preflight()
        elif args.mode == "routes":
            result = route_check(args.subnet)
        elif args.mode == "review":
            result = review(args.iface, args.action, args.address)
        else:
            result = check(args.iface)
        print(json.dumps(result, separators=(",", ":")))
    except (EOFError, OSError, KeyError, TypeError, ValueError, subprocess.SubprocessError):
        if args.mode == "review":
            print("لم يُثبت التغيير. راجع عنوان النظير وثبات بقية المسارات والمصافحة والعدادات بعد التبديل.",
                  file=sys.stderr)
            return 1
        print("تعذّر الفحص. تحقق من الأدوات والصلاحيات وواجهة WireGuard النشطة وعناوين IPv4 الخاصة /32 والساعة.",
              file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())

"""Optional Debian UFW integration for the local salfanet_radius installation.

Run under the NAS lock. Never turn on UFW, change defaults, accept a subnet,
or turn a client supplied to the sudo helper into a firewall grant by itself.
"""
import fcntl
import ipaddress
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
from typing import NamedTuple

POLICY = Path("/etc/hadramout-nas-ufw.conf")
UFW = "/usr/sbin/ufw"
TAG = "hadramout-nas-v1"
PORTS = "1812,1813"
PRIVATE = tuple(map(ipaddress.ip_network, ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")))
ENV = {"LC_ALL": "C", "PATH": "/usr/sbin:/usr/bin:/sbin:/bin", "HOME": "/root"}


def run(*cmd):
    return subprocess.run(cmd, check=True, env=ENV, stdin=subprocess.DEVNULL, cwd="/",
                          stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                          text=True, timeout=8).stdout


def private(address):
    try:
        ip = ipaddress.IPv4Address(address)
        return str(ip) == address and any(ip in subnet for subnet in PRIVATE)
    except ValueError:
        return False


def valid_device(dev):
    return dev != "lo" and re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]{0,14}", dev)


def policy(words):
    pairs = set(zip(words[::2], words[1::2]))
    if not pairs or len(pairs) * 2 != len(words) or len(pairs) > 32:
        raise ValueError("expected distinct interface/address pairs")
    for dev, dest in pairs:
        if not valid_device(dev) or not private(dest):
            raise ValueError("invalid private path")
    return pairs


def ip_info(*args):
    return json.loads(run("/usr/sbin/ip", "-j", "-4", *args))


def local_paths(pairs):
    # A site tunnel can terminate on this host while targeting its LAN IP.
    links = ip_info("address", "show", "up")
    devices = {link["ifname"] for link in links}
    local = {a["local"] for link in links for a in link.get("addr_info", [])
             if a["family"] == "inet" and a["scope"] == "global"}
    return {(dev, dest) for dev, dest in pairs if dev in devices and dest in local}, local


def route_to(source, dev, dest):
    def lookup(*extra):
        rows = ip_info("route", "get", *extra, source, "from", dest)
        if len(rows) == 1 and rows[0].get("dev") == dev and rows[0].get("type", "unicast") == "unicast":
            return rows[0]
        return {}

    try:
        route = lookup()
        if (route.get("dst") != source or route.get("from") != dest or
                ("gateway" in route and not private(route["gateway"]))):
            return False
        # A private address reachable only via the Internet default is not a site.
        network = ipaddress.IPv4Network(lookup("fibmatch").get("dst", "default"))
        ip = ipaddress.IPv4Address(source)
        return (any(network.subnet_of(n) for n in PRIVATE) and ip in network and
                (network.prefixlen >= 31 or ip not in (network.network_address, network.broadcast_address)))
    except (subprocess.CalledProcessError, ValueError):
        return False


def registered():
    # No URL, credentials or NAS secrets from the application. Fixed local socket.
    sql = """START TRANSACTION READ ONLY;
    SET STATEMENT max_statement_time=3 FOR
    SELECT n.nasname, COALESCE(c.serverIp,'-')
    FROM nas n LEFT JOIN router_connections c ON c.routerId=n.id
    WHERE n.isActive=1 AND n.authMode='radius' AND n.ports=1812
    AND (c.routerId IS NULL OR (c.source=n.nasname AND c.accountingPort=1813));
    ROLLBACK;"""
    output = run("/usr/bin/mariadb", "--no-defaults", "--protocol=socket",
                 "--socket=/run/mysqld/mysqld.sock", "--user=root", "--batch",
                 "--skip-column-names", "--database=salfanet_radius", "--execute=" + sql)
    rows = {}
    for line in output.splitlines():
        source, dest = line.split("\t")
        if source in rows:
            raise ValueError("ambiguous NAS")
        if private(source) and (dest == "-" or private(dest)):
            rows[source] = dest
    return rows


class Rule(NamedTuple):
    dev: str
    source: str
    dest: str

    def change(self, remove):
        # Include the comment even on deletion. UFW otherwise ignores ownership.
        run(UFW, *(["delete"] if remove else []), "allow", "in", "on", self.dev,
            "from", self.source, "to", self.dest, "port", PORTS, "proto", "udp",
            "comment", TAG)

    def verify(self):
        # "show added" describes disk state. Confirm the running rule as well.
        run("/usr/sbin/iptables", "-w", "2", "-C", "ufw-user-input",
            "-i", self.dev, "-p", "udp", "-m", "multiport", "--dports", PORTS,
            "-d", self.dest, "-s", self.source, "-j", "ACCEPT")


def targets(pairs, clients):
    paths, local = local_paths(pairs)
    rules, skipped = set(), set()
    for source, server in registered().items():
        # Never infer a gateway from another NAS, or use the management address.
        if clients is not None and source not in clients:
            raise ValueError("stale NAS snapshot")
        matches = {Rule(dev, source, dest) for dev, dest in paths
                   if source not in local and server in ("-", dest) and route_to(source, dev, dest)}
        if len(matches) == 1:
            rules.update(matches)
        else:
            skipped.add(source)
    return rules, skipped


# Canonical Debian 'ufw show added'. An equivalent manual deny/log rule would
# be replaced by an unguarded 'allow'. Do not adopt or rewrite such a rule.
ENTRY = re.compile(
    r"ufw (allow|deny|limit|reject) in on (\S+)(?: (log|log-all))? "
    r"from ([0-9.]+)(?:/32)? to ([0-9.]+)(?:/32)? port 1812,1813 proto udp(?: comment (.*))?"
)


def inventory():
    status = run(UFW, "status", "verbose")
    if not status.startswith("Status: active\n") or "\nDefault: deny (incoming)," not in status:
        raise ValueError("active UFW with inbound deny required")
    owned, manual = set(), set()
    saved = run(UFW, "show", "added").splitlines()
    if not saved or not saved[0].startswith("Added user rules ("):
        raise ValueError("unexpected UFW inventory")
    for line in saved[1:]:
        match = ENTRY.fullmatch(line)
        if not match:
            if TAG in line:
                raise ValueError("malformed managed rule")
            continue
        action, dev, log, source, dest, comment = match.groups()
        rule = Rule(dev, source, dest)
        if comment != "'" + TAG + "'":
            manual.add(rule)
            continue
        if (action != "allow" or log or not valid_device(dev) or not private(source)
                or not private(dest) or rule in owned):
            raise ValueError("invalid managed rule")
        owned.add(rule)
    if owned & manual:
        raise ValueError("conflicting owner")
    return owned, manual


def withdraw(wanted):
    owned, _ = inventory()
    for rule in sorted(owned - wanted):
        rule.change(True)
    if owned - wanted and inventory()[0] != (owned & wanted):
        raise RuntimeError("revocation unconfirmed")
    return bool(owned - wanted)


class Plan:
    def __init__(self, pairs, clients):
        self.pairs = pairs
        self.clients = clients
        self.wanted, self.skipped = targets(pairs, clients)
        self.removed = withdraw(self.wanted)

    def grant(self):
        owned, manual = inventory()
        if self.wanted & manual or owned - self.wanted:
            raise ValueError("manual rule conflict or concurrent edit")
        for rule in owned:
            rule.verify()
        missing = self.wanted - owned
        if not missing:
            return self.removed
        # Restart can take time. Re-read the authoritative rows before admission.
        if targets(self.pairs, self.clients)[0] != self.wanted:
            raise ValueError("NAS paths changed")
        attempted = set()
        try:
            for rule in sorted(missing):
                attempted.add(rule)
                rule.change(False)
                rule.verify()
            if inventory()[0] != self.wanted:
                raise RuntimeError("add unconfirmed")
        except Exception:
            for rule in sorted(inventory()[0] & attempted):
                rule.change(True)
            raise
        return True


def prepare(clients):
    return Plan(policy(POLICY.read_text().split()), clients)


def configure(args):
    if args == ["off"]:
        withdraw(set())
        POLICY.unlink(missing_ok=True)
        print("NAS_UFW_OFF")
        return
    check = args == ["status"]
    pairs = policy(POLICY.read_text().split() if check else args)
    if not check and local_paths(pairs)[0] != pairs:
        raise ValueError("interface or destination unavailable")
    wanted, skipped = targets(pairs, None)
    owned, manual = inventory()
    if manual & wanted:
        raise ValueError("operator rule conflict")
    if not check:
        # Policy setup may revoke a former path. Only a validated NAS sync adds.
        withdraw(wanted)
        with tempfile.NamedTemporaryFile(mode="w", dir=POLICY.parent, delete=False) as tmp:
            try:
                for dev, dest in sorted(pairs):
                    print(dev, dest, file=tmp)
                tmp.flush()
                os.fsync(tmp.fileno())
                os.replace(tmp.name, POLICY)
            finally:
                Path(tmp.name).unlink(missing_ok=True)
        print("NAS_UFW_READY")
    for rule in sorted(wanted):
        if rule in owned:
            rule.verify()
        print("MANAGED" if rule in owned else "SYNC_REQUIRED", *rule)
    for source in sorted(skipped):
        print("CHECK_SOURCE_OR_ROUTE", source)
    if check:
        for rule in sorted(owned - wanted):
            print("REVOKE_ON_SYNC", *rule)


if __name__ == "__main__":
    if os.getuid() != 0:
        sys.exit("Root required")
    os.umask(0o077)
    with open("/run/hadramout-nas.lock", "a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        try:
            configure(sys.argv[1:])
        except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as exc:
            sys.exit("NAS_UFW_HOLD " + (str(exc) if type(exc) is ValueError else type(exc).__name__))

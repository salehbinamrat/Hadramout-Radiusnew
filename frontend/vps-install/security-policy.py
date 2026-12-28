"""Inspect Debian UFW's live user chains. Never activate or rewrite a host firewall."""
import ipaddress
import json
import os
import re
import shlex
import subprocess
import sys


def read(*args):
    return subprocess.check_output(args, text=True, stderr=subprocess.DEVNULL, timeout=10,
                                   env=dict(os.environ, LC_ALL='C')).strip()


def address(value):
    ip = ipaddress.IPv4Address(value)
    if ip.is_unspecified or ip.is_loopback or ip.is_multicast or ip.is_reserved:
        raise ValueError()
    return str(ip)


def ssh_ports():
    configured = {int(line.split()[1]) for line in read('sshd', '-T').splitlines()
                  if line.startswith('port ')}
    listening = {int(line.split()[3].rsplit(':', 1)[1])
                 for line in read('ss', '-H', '-lntp').splitlines() if '"sshd"' in line}
    if not configured or configured != listening or not all(0 < port <= 65535 for port in configured):
        raise ValueError()
    return sorted(configured)


def check_rules(rules, required, protected):
    # Accept the explicit single-port rules created by UFW. Ambiguous ranges,
    # profiles, earlier denies and broad protocol grants require operator review.
    found = set()
    for line in rules.splitlines():
        row = shlex.split(line)
        if row[:1] == ['-N']:
            continue
        if row[:1] != ['-A'] or '--dport' not in row or '-p' not in row:
            raise ValueError()
        protocol = row[row.index('-p') + 1]
        port = int(row[row.index('--dport') + 1])
        if (protocol, port) not in protected:
            if '!' in row:
                raise ValueError()
            continue
        if '-s' not in row or '-i' not in row:
            raise ValueError()
        source, interface = row[row.index('-s')+1], row[row.index('-i')+1]
        if row[2:] != ['-s', source, '-i', interface, '-p', protocol, '-m', protocol,
                       '--dport', str(port), '-j', 'ACCEPT']:
            raise ValueError()
        found.add((source, interface, protocol, port))
    if found != required:
        raise ValueError()


def interface_addresses(interface):
    if not re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9_.-]{0,14}', interface) or interface == 'lo':
        raise ValueError()
    links = read('ip', '-o', '-4', 'addr', 'show', 'dev', interface, 'up', 'scope', 'global')
    local = {line.split()[3].split('/')[0] for line in links.splitlines()}
    if not local:
        raise ValueError()
    return local


def check_private_routes(interface, local, sources):
    # Query the kernel only. A route lookup sends no packet to the router and
    # does not prove that a tunnel or its remote peer is up.
    private = tuple(ipaddress.ip_network(cidr) for cidr in ('10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16'))
    radius = os.environ.get('RADIUS_SERVER_IP', '')
    if radius not in local or not sources:
        raise ValueError()
    for ip in [radius, *sources]:
        if not any(ipaddress.IPv4Address(ip) in network for network in private):
            raise ValueError()
    for ip in sources:
        routes = json.loads(read('ip', '-j', '-4', 'route', 'get', ip, 'from', radius))
        if not isinstance(routes, list) or len(routes) != 1 or not isinstance(routes[0], dict):
            raise ValueError()
        path = routes[0]
        if (path.get('dev') != interface or path.get('from') != radius or path.get('dst') != ip or
                path.get('type', 'unicast') != 'unicast'):
            raise ValueError()


def nas_sources():
    nas = os.environ['RADIUSPLUS_NAS_IPV4']
    sources = [] if nas == 'none' else [address(ip) for ip in nas.split(',')]
    if len(set(sources)) != len(sources):
        raise ValueError()
    return sources


def lab_routes():
    # Ordinary-user preflight, independent of sshd and UFW. A passing result
    # can never stand in for the installer's separate privileged firewall gate.
    report = {'schema': 'radiusnew-nas-routes/v1', 'release': 'HOLD',
              'status': 'REVIEW', 'checks': {'pair': False, 'interface': False, 'returnRoutes': False}}
    try:
        sources = nas_sources()
        if len(sources) != 2:
            return report
        report['checks']['pair'] = True
        interface = os.environ['RADIUSPLUS_NAS_INTERFACE']
        local = interface_addresses(interface)
        if local.intersection(sources) or os.environ.get('RADIUS_SERVER_IP') not in local:
            return report
        report['checks']['interface'] = True
        check_private_routes(interface, local, sources)
        report['checks']['returnRoutes'] = True
        report['status'] = 'PASS'
    except (KeyError, ValueError, IndexError, OSError, subprocess.SubprocessError):
        pass
    return report


def check_firewall(ports):
    interface = os.environ['RADIUSPLUS_INTERFACE']
    local = interface_addresses(interface)
    bindings = {line.split()[3] for line in read('ss', '-H', '-4', '-lntp').splitlines()
                if '"sshd"' in line}
    if any(not any(f'{ip}:{port}' in bindings for ip in local | {'0.0.0.0'}) for port in ports):
        raise ValueError()
    admin = address(os.environ['RADIUSPLUS_ADMIN_IPV4'])
    sources = nas_sources()
    nas_interface = os.environ.get('RADIUSPLUS_NAS_INTERFACE', interface)
    nas_local = local if nas_interface == interface else interface_addresses(nas_interface)
    if (local | nas_local).intersection([admin, *sources]):
        raise ValueError()
    # Legacy installations keep their original single-interface checks.
    if 'RADIUSPLUS_NAS_INTERFACE' in os.environ:
        check_private_routes(nas_interface, nas_local, sources)
    tcp = set(ports) | {80, 443}
    required = {(admin + '/32', interface, 'tcp', port) for port in tcp}
    required.update((ip + '/32', nas_interface, 'udp', port) for ip in sources for port in (1812, 1813))
    protected = {('tcp', port) for port in tcp | {3000, 3001, 3306, 6379, 7557, 8080}}
    protected.update(('udp', port) for port in (1812, 1813, 3799))
    status = read('ufw', 'status', 'verbose')
    if not status.startswith('Status: active\n') or '\nDefault: deny (incoming),' not in status:
        raise ValueError()
    for command, prefix in [('iptables', 'ufw'), ('ip6tables', 'ufw6')]:
        if prefix == 'ufw6' and not os.path.exists('/proc/net/if_inet6'):
            continue
        chain = read(command, '-S', 'INPUT').splitlines()
        # Direct INPUT rules can bypass or shadow the UFW user chain. Do not
        # change them. Only standard UFW jumps and Fail2ban jails are expected.
        for entry in chain[1:]:
            if entry.startswith(f'-A INPUT -j {prefix}-') or ' -j f2b-' in entry:
                continue
            raise ValueError()
        if chain[0] != '-P INPUT DROP' or f'-A INPUT -j {prefix}-before-input' not in chain:
            raise ValueError()
        if f'-A {prefix}-before-input -j {prefix}-user-input' not in read(
                command, '-S', prefix + '-before-input').splitlines():
            raise ValueError()
        check_rules(read(command, '-S', prefix + '-user-input'),
                    required if prefix == 'ufw' else set(), protected)


if __name__ == '__main__':
    if sys.argv[1:] == ['lab-routes']:
        result = lab_routes()
        print(json.dumps(result))
        sys.exit(0 if result['status'] == 'PASS' else 1)
    try:
        active = ssh_ports()
        if sys.argv[1:] == ['firewall']:
            check_firewall(active)
        elif sys.argv[1:] == ['ssh']:
            print(','.join(map(str, active)))
        else:
            sys.exit(2)
    except (KeyError, ValueError, IndexError, OSError, subprocess.SubprocessError):
        sys.exit(1)

#!/usr/bin/python3 -I
"""Hadramout gateway protocol 1. Enrolled WireGuard links only. No shell or provider API."""
import base64
import fcntl
import hashlib
import hmac
import http.client
import http.server
import ipaddress
import json
import os
import re
import secrets
import socket
import ssl
import subprocess
import sys
import tempfile
import time
from pathlib import Path

WG_DIR = Path('/etc/wireguard')
ROOT = Path('/var/lib/hadramout-links')
PORT = 48961
VERSION = '1.1.1'
ACTIONS = ('health', 'inspect', 'preview', 'apply', 'suspend', 'rollback', 'revoke', 'unpair')
NETWORKS = tuple(map(ipaddress.ip_network, ('10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16')))


def require(ok, code='INVALID'):
    if not ok:
        raise ValueError(code)


def match(pattern, value):
    require(isinstance(value, str) and re.fullmatch(pattern, value))
    return value


def key(value):
    match('[a-zA-Z0-9+/]{43}=', value)
    raw = base64.b64decode(value, validate=True)
    require(base64.b64encode(raw).decode() == value and any(raw))
    return value


def private(value):
    ip = ipaddress.IPv4Address(value)
    require(str(ip) == value and any(ip in net for net in NETWORKS))
    return value


def gateway(g):
    require(set(g) == {'hub', 'dell', 'iface', 'public', 'pin', 'port'})
    match('[a-zA-Z][a-zA-Z0-9_-]{0,14}', g['iface'])
    match('[0-9a-f]{64}', g['pin'])
    key(g['public'])
    require(type(g['port']) is int and 1024 <= g['port'] <= 65535)
    require(private(g['hub']) != private(g['dell']))
    return 'gw_' + g['pin'][:24]


def validate(g, s):
    require(set(s) == {'id', 'ip', 'nas', 'key', 'api', 'coa', 'radius', 'existing'})
    match('[a-zA-Z0-9_-]{1,50}', s['id'])
    require(key(s['key']) != g['public'])
    for field in ('api', 'coa'):
        require(type(s[field]) is int and 1024 <= s[field] <= 65535 and s[field] != PORT)
    for field in ('radius', 'existing'):
        require(type(s[field]) is bool)
    for ip in addresses(s):
        require(private(ip) not in (g['hub'], g['dell']))
    require(s['ip'].rsplit('.', 1)[0] == g['hub'].rsplit('.', 1)[0])
    require(3 <= int(s['ip'].split('.')[-1]) <= 254)


def addresses(site):
    return sorted({site['ip'], site['nas']})


def encode(data):
    return json.dumps(data, sort_keys=True, separators=(',', ':'), allow_nan=False).encode()


def read(name, default=None):
    path = ROOT / name
    return json.loads(path.read_bytes()) if path.exists() else default


def save(name, data):
    # ROOT is a root-owned mode 0700 directory. fsync the directory too.
    path = ROOT / name
    with tempfile.NamedTemporaryFile(dir=ROOT, delete=False) as temp:
        temp.write(encode(data))
        temp.flush()
        os.fsync(temp.fileno())
    os.replace(temp.name, path)
    fd = os.open(ROOT, os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def run(*argv, stdin=None):
    p = subprocess.run(argv, text=True, input=stdin or '', capture_output=True,
                       timeout=3, env={'PATH': '/usr/sbin:/usr/bin:/sbin:/bin', 'LC_ALL': 'C'})
    require(p.returncode == 0, 'TOOL_FAILED')
    return p.stdout.strip()


def peers(iface):
    result = {}
    for line in run('wg', 'show', iface, 'allowed-ips').splitlines():
        pub, nets = line.split(maxsplit=1)
        result[key(pub)] = [] if nets == '(none)' else [
            ipaddress.ip_network(n) for n in nets.replace(',', ' ').split()]
    return result


def route(ip, iface, source):
    rows = json.loads(run('ip', '-j', '-4', 'route', 'get', ip, 'from', source))
    return len(rows) == 1 and rows[0].get('dev') == iface and not rows[0].get('gateway')


def anchor(g, server):
    """Never select a peer by position or treat a default route as ownership."""
    gateway(g)
    iface = g['iface']
    local, remote = (g['hub'], g['dell']) if server else (g['dell'], g['hub'])
    rows = json.loads(run('ip', '-j', '-4', 'addr', 'show', 'dev', iface))
    require(any(a['local'] == local for r in rows for a in r['addr_info']), 'LOCAL_IDENTITY')
    known = peers(iface)
    owners = [k for k, nets in known.items() if ipaddress.ip_network(remote) in nets]
    require(len(owners) == 1 and route(remote, iface, local), 'ANCHOR_ROUTE')
    if server:
        require(run('wg', 'show', iface, 'public-key') == g['public'] and
                run('wg', 'show', iface, 'listen-port') == str(g['port']), 'GATEWAY_IDENTITY')
    else:
        require(owners[0] == g['public'], 'ANCHOR_KEY')
    return owners[0], known


def evidence(iface, pub):
    def lookup(field):
        return next((line.split()[1:] for line in run('wg', 'show', iface, field).splitlines()
                     if line.split()[0] == pub), [])
    when = int((lookup('latest-handshakes') or ['0'])[0])
    age = int(time.time()) - when
    rx, tx = map(int, lookup('transfer') or ('0', '0'))
    return {'age': age if when and age >= 0 else None, 'rx': rx, 'tx': tx}


def resources():
    """Best-effort counters only. Never forward proc text or host names."""
    try:
        mem = {row.split(':')[0]: int(row.split()[1]) for row in Path('/proc/meminfo').read_text().splitlines()
               if row.startswith(('MemTotal:', 'MemAvailable:'))}
        ticks = list(map(int, Path('/proc/stat').read_text().splitlines()[0].split()[1:9]))
        return {'ramUsed': (mem['MemTotal'] - mem['MemAvailable']) * 1024,
                'ramTotal': mem['MemTotal'] * 1024, 'totalTicks': sum(ticks),
                'busyTicks': sum(ticks) - ticks[3] - ticks[4],
                'uptime': int(float(Path('/proc/uptime').read_text().split()[0]))}
    except (IndexError, KeyError, ValueError, OSError):
        return {}


def table(s):
    return 'hr_' + hashlib.sha256(s['id'].encode()).hexdigest()[:20]


def firewall(g, s, server):
    """Separate owned table. No NAT, policy change, flush of another table or public access."""
    dev, dell, nas = g['iface'], g['dell'], s['nas']
    forward = f'iifname "{dev}" oifname "{dev}" ' if server else ''
    outbound = f'{forward}ip saddr {dell} ip daddr {nas} '
    inbound = f'{forward}ip saddr {nas} ip daddr {dell} '
    to_site = [f"{outbound}tcp dport {s['api']} accept"]
    to_dell = [f"{inbound}tcp sport {s['api']} ct state established accept"]
    if s['radius']:
        to_dell += [inbound + 'udp dport { 1812, 1813 } accept',
                    f"{inbound}udp sport {s['coa']} ct state established accept"]
        to_site += [outbound + 'udp sport { 1812, 1813 } ct state established accept',
                    f"{outbound}udp dport {s['coa']} accept"]
    ips = '{ ' + ', '.join(addresses(s)) + ' }'
    deny_in = f'iifname "{dev}" ip saddr {ips} drop'
    deny_out = f'oifname "{dev}" ip daddr {ips} drop'
    chains = {'forward': (to_site + to_dell if server else []) + [deny_in, deny_out],
              'input': ([] if server else [f'iifname "{dev}" ' + r for r in to_dell]) + [deny_in],
              'output': ([] if server else [f'oifname "{dev}" ' + r for r in to_site]) + [deny_out]}
    lines = ['table inet ' + table(s) + ' {']
    for hook, rules in chains.items():
        lines += [f' chain hr_{hook} {{', f'  type filter hook {hook} priority -10; policy accept;']
        lines += ['  ' + line for line in rules] + [' }']
    return '\n'.join(lines + ['}', ''])


def fingerprint(s):
    if 'table inet ' + table(s) not in run('nft', 'list', 'tables').splitlines():
        return None
    return hashlib.sha256(run('nft', '-n', 'list', 'table', 'inet', table(s)).encode()).hexdigest()


def exact_routes(ip):
    return json.loads(run('ip', '-j', '-4', 'route', 'show', 'table', 'main', 'exact', ip + '/32'))


def owned_route(row, iface):
    return row.get('dev') == iface and str(row.get('protocol')) == '242' and not row.get('gateway')


def plan(g, s, server, current):
    validate(g, s)
    anchor_key, known = anchor(g, server)
    iface = g['iface']
    target = s['key'] if server else anchor_key
    desired = [ipaddress.ip_network(ip) for ip in addresses(s)]
    require(s['key'] != anchor_key and s['key'] != run('wg', 'show', iface, 'public-key'), 'KEY_COLLISION')
    # Refuse unrelated runtime AND dormant persistent peers, including covering networks.
    path = WG_DIR / (iface + '.conf')
    require(path.is_file() and not path.is_symlink(), 'PERSISTENCE_UNKNOWN')
    config = path.read_text()
    require(not re.search(r'(?im)^\s*SaveConfig\s*=\s*true', config), 'SAVE_CONFIG')
    for chunk in re.split(r'(?im)^\s*\[Peer\]\s*(?:#.*)?$', config)[1:]:
        persistent = re.findall(r'(?im)^\s*PublicKey\s*=\s*(\S+)', chunk)
        require(len(persistent) == 1, 'PEER_CONFIG')
        for raw in re.findall(r'(?im)^\s*AllowedIPs\s*=\s*([^#\n]+)', chunk):
            for item in raw.split(','):
                if any(n.overlaps(ipaddress.ip_network(item.strip(), strict=False)) for n in desired):
                    require(s['existing'] and persistent[0] == target, 'PERSISTENT_CONFLICT')
        if server and not s['existing']:
            require(persistent[0] != target, 'PERSISTENT_KEY')
    for pub, nets in known.items():
        for net in nets:
            if any(net.overlaps(n) for n in desired):
                require(pub == target and net in desired and (current or s['existing']), 'PEER_CONFLICT')
    if server and target in known:
        require((current or s['existing']) and set(known[target]) == set(desired), 'PEER_CONFLICT')
    peer_ok = all(n in known.get(target, []) for n in desired)
    paths = []
    for ip in addresses(s):
        rows = exact_routes(ip)
        require(not rows or (len(rows) == 1 and ((current and owned_route(rows[0], iface))
                or (s['existing'] and rows[0].get('dev') == iface))), 'ROUTE_CONFLICT')
        if not rows and not s['existing']:
            for row in json.loads(run('ip', '-j', '-4', 'route', 'show', 'table', 'all', 'match', ip + '/32')):
                require(row.get('dst') == 'default' or (row.get('dev') == iface and
                        row.get('type', 'unicast') == 'unicast' and not row.get('gateway')), 'ROUTE_OVERLAP')
        paths.append((bool(rows) or s['existing']) and route(ip, iface, g['hub'] if server else g['dell']))
    if s['existing']:
        require(peer_ok and all(paths), 'ADOPTION_MISMATCH')
    actual = fingerprint(s)
    require(not actual or (current and actual == current['digest']), 'FIREWALL_DRIFT')
    return {'peer': peer_ok, 'routes': all(paths), 'firewall': bool(actual),
            **evidence(iface, target)}


def reconcile(g, s, server, before, active):
    """Apply one managed overlay only. The original wg-quick file is never rewritten."""
    iface = g['iface']
    desired = [ip + '/32' for ip in addresses(s)]
    target = s['key'] if server else g['public']
    present = fingerprint(s)
    if present:
        require(before and before['digest'] == present, 'FIREWALL_DRIFT')
    remove = 'delete table inet ' + table(s) + '\n' if present else ''
    if active:
        run('nft', '-f', '-', stdin=remove + firewall(g, s, server))
        digest = fingerprint(s)
        require(digest, 'FIREWALL_MISSING')
        save(table(s) + '.pending', {'g': g, 's': s, 'digest': digest, 'active': True})
    if not s['existing']:
        known = peers(iface)
        if server:
            if active:
                run('wg', 'set', iface, 'peer', target, 'allowed-ips', ','.join(desired))
            elif target in known:
                run('wg', 'set', iface, 'peer', target, 'remove')
        else:
            ips = [str(n) for n in known[target] if str(n) not in desired]
            if active:
                ips.extend(desired)
            run('wg', 'set', iface, 'peer', target, 'allowed-ips', ','.join(ips))
        for ip in addresses(s):
            rows = exact_routes(ip)
            if active and not rows:
                run('ip', '-4', 'route', 'add', ip + '/32', 'dev', iface, 'proto', '242')
            if not active and len(rows) == 1 and owned_route(rows[0], iface):
                run('ip', '-4', 'route', 'del', ip + '/32', 'dev', iface, 'proto', '242')
    if active:
        state = {'g': g, 's': s, 'digest': digest}
        check = plan(g, s, server, state)
        require(check['peer'] and check['routes'] and check['firewall'], 'NOT_APPLIED')
        return state
    if remove:
        run('nft', '-f', '-', stdin=remove)
    require(not fingerprint(s), 'REMOVE_FAILED')
    if not s['existing']:
        nets = peers(iface).get(target, [])
        require(not any(str(n) in desired for n in nets) and
                all(not exact_routes(ip) for ip in addresses(s)), 'REMOVE_FAILED')
    return None


def states():
    for path in ROOT.glob('hr_*.json'):
        state = read(path.name)
        if state:
            yield state


def recovery_count(g):
    ident = gateway(g)
    unresolved = {path.stem for path in ROOT.glob('hr_*.recovery') if read(path.name) == ident}
    unresolved.update(path.stem for path in ROOT.glob('hr_*.pending')
                      if (read(path.name) or {}).get('g') == g)
    return len(unresolved)


def settled(name, active):
    if read(name + '.recovery') is not None:
        save(name + '.recovery', None)
    return {'applied': active}


def change(g, s, server, action):
    validate(g, s)
    name = table(s)
    state = read(name + '.json')
    pending = read(name + '.pending')
    for old in (state, pending):
        if old:
            require(old['g'] == g and {**old['s'], 'radius': s['radius']} == s, 'OWNER_CHANGED')
    for path in ROOT.glob('hr_*.pending'):
        other = read(path.name)
        if other and other['s']['id'] != s['id']:
            require(other['s']['key'] != s['key'] and
                    not set(addresses(other['s'])).intersection(addresses(s)), 'RECOVERY_REQUIRED')
    for old in states():
        if old['s']['id'] != s['id']:
            require(old['s']['key'] != s['key'] and
                    not set(addresses(old['s'])).intersection(addresses(s)), 'SITE_CONFLICT')
    # An intent is a lock, never proof that an existing peer, filter or route belongs to us.
    owned = pending if pending and pending.get('digest') else state
    closing = action in ('suspend', 'revoke', 'rollback')
    require(not (action == 'apply' and pending and pending.get('active') is False), 'RECOVERY_REQUIRED')
    # Persist the deny intent before any mutation, including when the interface
    # is temporarily absent. It conveys no additional ownership of live rules.
    if closing and owned and not s['existing']:
        save(name + '.pending', {'g': g, 's': s, 'active': False, 'action': action,
                                 'digest': owned.get('digest')})
    actual = plan(g, s, server, owned)
    if action in ('preview', 'inspect'):
        require(not pending or action == 'preview', 'RECOVERY_REQUIRED')
        return {**actual, 'managed': bool(state and state['s'] == s),
                'adopted': s['existing'], 'pending': bool(pending)}
    require(not s['existing'], 'READ_ONLY_ADOPTION')
    require(action in ('apply', 'suspend', 'rollback', 'revoke'))
    active = action == 'apply'
    if not active and not owned:
        # plan() above rejected any conflicting live or persistent resources.
        if pending:
            save(name + '.pending', None)
        return settled(name, False)
    if active and not pending and state and state['s'] == s and all(actual[k] for k in ('peer', 'routes', 'firewall')):
        return settled(name, True)
    save(name + '.backup', state)
    if active:
        save(name + '.pending', {'g': g, 's': s, 'active': True, 'digest': (owned or {}).get('digest')})
    try:
        following = reconcile(g, s, server, owned, active)
    except Exception:
        # A removal must never be compensated by reopening access.
        if closing:
            save(name + '.recovery', gateway(g))
            raise
        # If recovery itself fails the journal survives. Never restore a whole interface.
        # Another operator may have changed a table, route or peer after preview.
        # Recheck ownership against the last recorded write before undoing it.
        journal = read(name + '.pending')
        last = journal if journal and journal.get('digest') else state
        previous_site = state['s'] if state else s
        plan(g, previous_site, server, last)
        previous = reconcile(g, previous_site, server, last, bool(state)) if last else None
        save(name + '.json', previous)
        save(name + '.pending', None)
        raise
    save(name + '.json', following)
    save(name + '.pending', None)
    return settled(name, active)


def restore(server):
    # Resolve incomplete transactions first, once per site. A missing interface
    # or an externally edited table must not block unrelated sites at startup.
    pending = sorted(path.stem for path in ROOT.glob('hr_*.pending') if read(path.name))
    names = dict.fromkeys(pending + sorted(path.stem for path in ROOT.glob('hr_*.json')))
    failures = 0
    for name in names:
        committed = read(name + '.json')
        journal = read(name + '.pending')
        # Also honour pre-1.1 removal journals, which only carry active=false.
        closing = journal and journal.get('active') is False
        item = journal if closing else committed or journal
        if not item:
            continue
        require(name == table(item['s']), 'STATE_IDENTITY')
        ident = gateway(item['g'])
        try:
            if closing:
                action = journal.get('action', 'suspend')
                require(action in ('suspend', 'rollback', 'revoke'), 'STATE_IDENTITY')
            else:
                action = 'apply' if committed else 'rollback'
            change(item['g'], item['s'], server, action)
        except (ValueError, OSError, subprocess.TimeoutExpired):
            # Preserve the journal and the original config. Only a count goes over the wire.
            save(name + '.recovery', ident)
            failures += 1
    return failures


def report(g, action, site):
    pub, _ = anchor(g, True)
    require(read('dell') == pub, 'DELL_IDENTITY')
    if action == 'unpair':
        require(not list(states()) and not any(read(p.name) for p in ROOT.glob('hr_*.pending')), 'SITES_REMAIN')
        save('auth', {'revoked': True})
        return {'revoked': True}
    if action == 'health':
        return {'version': VERSION, 'sites': len(list(states())), 'recovery': recovery_count(g),
                **resources(), **evidence(g['iface'], pub)}
    require(Path('/proc/sys/net/ipv4/ip_forward').read_text().strip() == '1', 'FORWARD_DISABLED')
    return change(g, site, True, action)


def signed(secret, body):
    return hmac.new(bytes.fromhex(secret), encode(body), 'sha256').hexdigest()


def receive(msg, now):
    g = read('gateway')
    require(msg['id'] == gateway(g) and read('dell') == anchor(g, True)[0], 'IDENTITY')
    auth = read('auth')
    if auth.get('revoked'):
        # Only retrieve the immutable result of the exact previously signed
        # envelope. No command dispatch, secret, or new grant after revocation.
        require(msg.get('action') == 'unpair_confirm' and auth.get('receipt') and
                hmac.compare_digest(auth['request'], hashlib.sha256(encode(msg)).hexdigest()), 'REVOKED')
        return {'revoked': True, 'receipt': auth['receipt']}
    if 'token' in auth:
        require(0 <= auth['until'] - now <= 600, 'EXPIRED')
        if msg['action'] == 'challenge':
            return {'token': auth['token']}
        require(msg['action'] == 'enroll' and hmac.compare_digest(msg['token'], auth['token']))
        secret = match('[0-9a-f]{64}', msg['secret'])
        save('auth', {'secret': secret, 'seen': {}})
        return {'paired': True}
    request = hashlib.sha256(encode(msg)).hexdigest()
    msg = msg.copy()
    mac = msg.pop('mac', '')
    require(hmac.compare_digest(signed(auth['secret'], msg), mac), 'DENIED')
    require(set(msg) == {'id', 'action', 'site', 'at', 'nonce'} and msg['action'] in ACTIONS + ('unpair_confirm',))
    nonce = match('[0-9a-f]{32}', msg['nonce'])
    require(type(msg['at']) is int and abs(msg['at'] - now) <= 60, 'STALE')
    auth['seen'] = {n: t for n, t in auth['seen'].items() if t >= now - 60}
    require(nonce not in auth['seen'] and len(auth['seen']) < 1024, 'REPLAY')
    if msg['action'] == 'unpair_confirm':
        require(msg['site'] is None)
        require(not list(states()) and not any(read(p.name) for p in ROOT.glob('hr_*.pending')), 'SITES_REMAIN')
        receipt = signed(auth['secret'], {'revoked': request})
        # One atomic replacement both destroys the grant and commits its receipt.
        save('auth', {'revoked': True, 'request': request, 'receipt': receipt})
        return {'revoked': True, 'receipt': receipt}
    auth['seen'][nonce] = msg['at']
    save('auth', auth)
    return report(g, msg['action'], msg['site'])


class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        result = {'ok': False, 'code': 'DENIED'}
        try:
            require(self.path == '/' and self.client_address[0] == read('gateway')['dell'])
            length = int(self.headers['Content-Length'])
            require(0 < length <= 4096 and not self.headers.get('Transfer-Encoding'))
            data = json.loads(self.rfile.read(length))
            with lock():
                result = {'ok': True, **receive(data, int(time.time()))}
        except Exception as err:
            result['code'] = error_code(err)
        body = encode(result)
        self.send_response(200)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def error_code(err):
    return str(err) if isinstance(err, ValueError) and re.fullmatch('[A-Z_]{2,40}', str(err)) else 'GATEWAY_UNAVAILABLE'


def bind(sock, g):
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_BINDTODEVICE, g['iface'].encode() + b'\0')


def serve(g):
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.minimum_version = ssl.TLSVersion.TLSv1_3
    ctx.load_cert_chain(ROOT / 'cert.pem', ROOT / 'key.pem')

    class PrivateServer(http.server.HTTPServer):
        def get_request(self):
            conn, addr = super().get_request()
            conn.settimeout(4)
            try:
                require(addr[0] == g['dell'])
                return ctx.wrap_socket(conn, server_side=True), addr
            except Exception:
                conn.close()
                raise OSError('denied') from None

        def handle_error(self, *args):
            pass

    with PrivateServer((g['hub'], PORT), Handler, bind_and_activate=False) as server:
        bind(server.socket, g)
        server.server_bind()
        server.server_activate()
        server.serve_forever()


def rpc(g, data):
    # The full DER SHA-256 pin came out of band. Check BEFORE sending any HTTP data.
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    ctx.minimum_version = ssl.TLSVersion.TLSv1_3
    ctx.check_hostname = False
    ctx.verify_mode = ssl.CERT_NONE
    with socket.socket(socket.AF_INET) as sock:
        sock.settimeout(4)
        bind(sock, g)
        sock.bind((g['dell'], 0))
        sock.connect((g['hub'], PORT))
        with ctx.wrap_socket(sock, server_hostname=g['hub']) as tls:
            require(hmac.compare_digest(hashlib.sha256(tls.getpeercert(True)).hexdigest(), g['pin']), 'PIN_MISMATCH')
            body = encode(data)
            tls.sendall(b'POST / HTTP/1.0\r\nContent-Length: %d\r\n\r\n' % len(body) + body)
            with http.client.HTTPResponse(tls) as res:
                res.begin()
                require(res.status == 200 and 0 < res.length <= 4096)
                result = json.loads(res.read())
                require(result['ok'], result.get('code', 'DENIED'))
                return result


def call(g, action, site=None):
    ident = gateway(g)
    cred = read(ident)
    require(cred and cred['g'] == g and 'secret' in cred and not cred.get('closing'), 'NOT_PAIRED')
    msg = {'id': ident, 'action': action, 'at': int(time.time()), 'nonce': secrets.token_hex(16), 'site': site}
    return rpc(g, {**msg, 'mac': signed(cred['secret'], msg)})


def unpair(g):
    ident = gateway(g)
    cred = read(ident)
    require(cred and cred['g'] == g, 'NOT_PAIRED')
    require(not any(item['g'] == g for item in states()) and
            not any((read(p.name) or {}).get('g') == g for p in ROOT.glob('hr_*.pending')), 'SITES_REMAIN')
    if not cred.get('revoked'):
        msg = cred.get('closing')
        if not msg:
            msg = {'id': ident, 'action': 'unpair_confirm', 'at': int(time.time()),
                   'nonce': secrets.token_hex(16), 'site': None}
            msg['mac'] = signed(cred['secret'], msg)
            save(ident, {**cred, 'closing': msg})
        request = hashlib.sha256(encode(msg)).hexdigest()
        expected = signed(cred['secret'], {'revoked': request})
        try:
            result = rpc(g, msg)
        except ValueError as error:
            # A definite authenticated refusal did not revoke anything. Keep
            # the exact request on ambiguous failures, even beyond its TTL.
            if error_code(error) in ('STALE', 'SITES_REMAIN', 'INVALID'):
                save(ident, {'g': g, 'secret': cred['secret']})
            raise
        require(result.get('revoked') is True and
                hmac.compare_digest(expected, result.get('receipt', '')), 'RECEIPT_REQUIRED')
        # A crash before the registry deletion can now finish locally.
        save(ident, {'g': g, 'revoked': True, 'receipt': expected})
    return {'ok': True, 'revoked': True, 'confirmed': True}


def close_link(g, s, op):
    # Closing does not depend on a successful remote preview. Local removal
    # cuts off the NAS even when the VPS is unreachable. Each end rechecks
    # its own ownership, persistence and exact kernel state.
    validate(g, s)
    require(not s['existing'], 'READ_ONLY_ADOPTION')
    action = 'suspend' if op == 'isolate' else op
    failures = []
    try:
        local = change(g, s, False, action).get('applied') is False
    except (ValueError, OSError, subprocess.TimeoutExpired) as error:
        failures.append(error)
        local = False
    try:
        anchor(g, False)
        remote = call(g, action, s).get('applied') is False
    except (ValueError, OSError, subprocess.TimeoutExpired, http.client.HTTPException) as error:
        failures.append(error)
        remote = False
    if op == 'isolate':
        return {'ok': True, 'dellClosed': local, 'gatewayClosed': remote}
    if failures:
        raise failures[0]
    require(local and remote, 'REMOVE_FAILED')
    return {'ok': True, 'applied': False}


def bridge(payload):
    require(payload.get('authorized') is True)
    op = payload['op']
    g = payload['gateway']
    ident = gateway(g)
    if op in ('suspend', 'rollback', 'revoke', 'isolate'):
        return close_link(g, payload['site'], op)
    anchor(g, False)
    if op in ('unpair', 'unpair_confirm'):
        return unpair(g)
    if op == 'pair':
        cred = read(ident)
        if not cred or (cred.get('revoked') and cred['g'] == g):
            save(ident, {'g': g, 'secret': secrets.token_hex(32)})
        else:
            require(cred['g'] == g, 'IDENTITY')
        try:
            token = rpc(g, {'id': ident, 'action': 'challenge'})['token']
            rpc(g, {'id': ident, 'action': 'enroll', 'token': token, 'secret': read(ident)['secret']})
        except ValueError as exc:
            if error_code(exc) != 'DENIED':
                raise
        op = 'health'
    require(op in ACTIONS)
    if op == 'health':
        result = call(g, op)
        info = {k: result[k] for k in ('ok', 'version', 'age', 'sites', 'rx', 'tx', 'recovery',
                                               'uptime', 'ramUsed', 'ramTotal', 'busyTicks', 'totalTicks') if k in result}
        return {**info, 'dellAge': evidence(g['iface'], g['public'])['age'], 'dellVersion': VERSION, 'dellRecovery': recovery_count(g)}
    s = payload['site']
    validate(g, s)
    local = change(g, s, False, 'preview' if op != 'inspect' else 'inspect')
    other = call(g, 'inspect' if op == 'inspect' else 'preview', s)
    if op in ('preview', 'inspect'):
        both = (local, other)
        return {'ok': True, 'ready': all(r['managed'] and r['peer'] and r['routes'] and r['firewall'] and
                                        type(r['age']) is int and 0 <= r['age'] <= 180 for r in both),
                'routes': all(r['routes'] for r in both), 'firewall': all(r['firewall'] for r in both),
                'age': other['age'], 'dellAge': local['age'], 'rx': other['rx'], 'tx': other['tx'],
                'adopted': s['existing'], 'pending': any(r['pending'] for r in both)}
    require(not s['existing'], 'READ_ONLY_ADOPTION')
    old = read(table(s) + '.json')
    require(op == 'apply')
    change(g, s, False, op)
    try:
        call(g, op, s)
    except Exception:
        change(g, old['s'] if old else s, False, 'apply' if old else 'rollback')
        raise
    return {'ok': True, 'applied': True}


def lock():
    fp = open(ROOT / 'lock', 'a')
    fcntl.flock(fp.fileno(), fcntl.LOCK_EX)
    return fp


def main(args):
    os.umask(0o077)
    require(os.geteuid() == 0 and not ROOT.is_symlink() and ROOT.stat().st_uid == 0 and ROOT.stat().st_mode & 0o077 == 0)
    with lock():
        if args == ['restore']:
            require(not restore(False), 'RESTORE_INCOMPLETE')
            return
        if len(args) == 4 and args[0] == 'init':
            _, iface, hub, dell = args
            match('[a-zA-Z][a-zA-Z0-9_-]{0,14}', iface)
            der = ssl.PEM_cert_to_DER_cert((ROOT / 'cert.pem').read_text())
            g = {'hub': hub, 'dell': dell, 'iface': iface, 'pin': hashlib.sha256(der).hexdigest(),
                 'public': run('wg', 'show', iface, 'public-key'), 'port': int(run('wg', 'show', iface, 'listen-port'))}
            pub, _ = anchor(g, True)
            require(read('gateway', g) == g and read('dell', pub) == pub, 'IDENTITY')
            save('gateway', g)
            save('dell', pub)
            if 'secret' not in read('auth', {}):
                save('auth', {'token': secrets.token_hex(32), 'until': int(time.time()) + 600})
            print(base64.urlsafe_b64encode(encode(g)).decode())
            return
        require(args == ['serve'])
        g = read('gateway')
        require(anchor(g, True)[0] == read('dell'), 'DELL_IDENTITY')
        # Keep the authenticated channel available to inspect and recover individual sites.
        if restore(True):
            print('RESTORE_INCOMPLETE', file=sys.stderr, flush=True)
    serve(g)


if __name__ == '__main__':
    main(sys.argv[1:])

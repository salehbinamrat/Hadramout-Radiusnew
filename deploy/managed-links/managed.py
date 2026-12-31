#!/usr/bin/python3 -IB
"""Optional v2 endpoint. No authority over a WG peer other than Dell's existing hub."""
import hashlib
import hmac
import importlib.util
import ipaddress
import json
import os
from pathlib import Path
import re
import secrets
import sys
import tempfile
import time

LIB = Path('/usr/local/lib/hadramout-links/hr_gateway.py')
DIGEST = '88d00fc3a6825729694c06a6af7c062b5f24187186fdcd7b2f3bc68c81762adf'
PORT = 48962
REQID = 24261
TABLE = 'hr_l2tp'
OPS = {'vacancy', 'preview', 'inspect', 'apply', 'rollback', 'suspend'}
STATE = 'dual-ppp'
BOOT = Path('/proc/sys/kernel/random/boot_id')
PPP = Path('/var/lib/hadramout-links/dual/ppp')


def check(value, code='INVALID'):
    if not value:
        raise ValueError(code)


def library(path):
    check(hashlib.sha256(path.read_bytes()).hexdigest() == DIGEST, 'LIBRARY_VERSION')
    spec = importlib.util.spec_from_file_location('transport_v2', path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    # A private module instance in a separate process. Reuse only the pinned
    # transport (bind-to-device, TLS 1.3, framing, lock, pin before send).
    module.PORT = PORT
    module.receive = receive
    return module


def validate(g, s):
    b.gateway(g)
    check(set(s) == {'id', 'ip', 'nas', 'slot', 'api', 'coa', 'radius'})
    b.match('c[a-z0-9]{24}', s['id'])
    check(type(s['radius']) is bool and type(s['slot']) is int and 3 <= s['slot'] <= 999999)
    check(type(s['api']) is int and s['api'] in (8728, 8729))
    check(type(s['coa']) is int and s['coa'] in (1700, 3799))
    ip = b.private(s['ip'])
    check(s['nas'] == ip and ip not in (g['hub'], g['dell']))
    check(ip.rsplit('.', 1)[0] == g['hub'].rsplit('.', 1)[0] and 3 <= int(ip.split('.')[-1]) <= 254)


def binding(g, s, records):
    validate(g, s)
    for key, item in records.items():
        old = item['site']
        if key == s['id']:
            check(item['gateway'] == g and dict(old, radius=s['radius']) == s, 'OWNERSHIP')
        else:
            check(s['ip'] != old['ip'] and s['slot'] != old['slot'], 'COLLISION')
    for item in b.states():
        check(item['s']['id'] != s['id'] and s['ip'] not in b.addresses(item['s']), 'WG_SITE')


def json_run(*args):
    return json.loads(b.run(*args))


def covers(ip, selector):
    return ipaddress.ip_address(ip) in ipaddress.ip_network(selector, strict=False)


def inventory(g, s, server, old):
    target = s['ip']
    iface = g['iface']
    peer, known = b.anchor(g, server)
    if server:
        check(b.read('dell') == peer, 'WRONG_DELL')
    link = live(old) if server and old else None
    for name in b.run('wg', 'show', 'interfaces').split():
        for key, nets in (known if name == iface else b.peers(name)).items():
            for net in nets:
                if covers(target, net):
                    check(not server and old and name == iface and key == peer and
                          str(net) == target+'/32', 'PEER_CONFLICT')
    check((b.WG_DIR / (iface + '.conf')).is_file(), 'PERSISTENCE_UNKNOWN')
    for path in b.WG_DIR.glob('*.conf'):
        check(not path.is_symlink(), 'PERSISTENCE_UNKNOWN')
        config = path.read_text()
        check(not re.search(r'(?im)^\s*SaveConfig\s*=\s*true', config), 'SAVE_CONFIG')
        for raw in re.findall(r'(?im)^\s*(?:AllowedIPs|Address)\s*=\s*([^#\n]+)', config):
            for prefix in raw.split(','):
                check(not covers(target, prefix.strip()), 'PERSISTENT_CONFLICT')
    for row in json_run('ip', '-j', '-4', 'addr', 'show'):
        for addr in row['addr_info']:
            check(addr['local'] != target, 'LOCAL_CONFLICT')
            if addr.get('peer', addr.get('address', '')).split('/')[0] == target:
                check(link and row['ifname'] == link['name'], 'PPP_CONFLICT')
    paths = json_run('ip', '-j', '-4', 'route', 'show', 'table', 'all')
    for r in paths:
        dst = r.get('dst', 'default')
        if dst == 'default' or not covers(target, dst):
            continue
        check(dst in (target, target+'/32') and r.get('table', 'main') in ('main', 254) and
              ((server and link and r.get('dev') == link['name'] and not r.get('gateway')) or
               (not server and old and b.owned_route(r, iface))), 'ROUTE_CONFLICT')
    # Inspect policies only. Never retrieve SA key material.
    for line in b.run('ip', '-4', 'xfrm', 'policy', 'list').splitlines():
        m = re.match(r'^src (\S+) dst (\S+)', line)
        if m:
            check(not any(covers(target, n) for n in m.groups()), 'XFRM_CONFLICT')
    return known[peer]


def rules(g, records):
    """Default deny PPP (including IPv6). An interface name alone grants nothing."""
    dell, wg = g['dell'], g['iface']
    chains = {
        'input': [f'iifname "{wg}" ip saddr {dell} ip daddr {g["hub"]} tcp dport {PORT} accept',
                  f'tcp dport {PORT} drop', 'iifname "ppp*" drop',
                  f'udp dport 1701 ipsec in reqid {REQID} accept', 'udp dport 1701 drop'],
        'output': ['oifname "ppp*" drop', f'udp sport 1701 ipsec out reqid {REQID} accept',
                   'udp sport 1701 drop'],
        'forward': []
    }
    for item in records.values():
        link, site = item.get('link'), item['site']
        if not link or not item['enabled']:
            continue
        idx, ip = link['index'], site['ip']
        inbound = f'iif {idx} oifname "{wg}" ip saddr {ip} ip daddr {dell} '
        outbound = f'iifname "{wg}" oif {idx} ip saddr {dell} ip daddr {ip} '
        allow = [outbound + f'tcp dport {site["api"]} accept',
                 inbound + f'tcp sport {site["api"]} ct state established accept']
        if site['radius']:
            allow += [inbound + 'udp dport { 1812, 1813 } accept',
                      outbound + 'udp sport { 1812, 1813 } ct state established accept',
                      outbound + f'udp dport {site["coa"]} accept',
                      inbound + f'udp sport {site["coa"]} ct state established accept']
        chains['forward'].extend(allow)
    chains['forward'] += ['iifname "ppp*" drop', 'oifname "ppp*" drop']
    lines = [f'table inet {TABLE} {{']
    for name, entries in chains.items():
        lines += [f' chain hr_{name} {{', f'  type filter hook {name} priority -15; policy accept;']
        lines.extend('  ' + line for line in entries)
        lines.append(' }')
    return '\n'.join(lines + ['}', ''])


def digest():
    if 'table inet ' + TABLE not in b.run('nft', 'list', 'tables').splitlines():
        return None
    return hashlib.sha256(b.run('nft', '-n', 'list', 'table', 'inet', TABLE).encode()).hexdigest()


def guard(g, records, boot=False):
    before = digest()
    check((boot and not before) or (before and b.read('dual-firewall') == before), 'GUARD_DRIFT')
    script = ('delete table inet '+TABLE+'\n' if before else '') + rules(g, records)
    b.run('nft', '-c', '-f', '-', stdin=script)
    b.run('nft', '-f', '-', stdin=script)
    after = digest()
    check(after, 'GUARD_MISSING')
    b.save('dual-firewall', after)


def live(item):
    link = item.get('link')
    if not link or not item['enabled'] or link['boot'] != BOOT.read_text().strip():
        return None
    for row in json_run('ip', '-j', '-4', 'addr', 'show'):
        if row['ifname'] != link['name'] or row['ifindex'] != link['index'] or 'UP' not in row['flags']:
            continue
        for a in row['addr_info']:
            if a.get('peer', a.get('address', '')).split('/')[0] == item['site']['ip'] and a['local'] == item['gateway']['hub']:
                return link
    return None


def chap(records):
    rows = []
    for item in records.values():
        site = item['site']
        if item['enabled']:
            rows.append(f'hr-{site["slot"]} hr-lns {item["password"]} {site["ip"]}\n')
    with tempfile.NamedTemporaryFile(dir=PPP, mode='w', delete=False) as f:
        f.writelines(rows)
        f.flush()
        os.fsync(f.fileno())
    os.replace(f.name, PPP / 'chap-secrets')


def hook(g, up, args):
    dev, _, _, local, remote, *_ = args
    b.match('ppp[0-9]{1,6}', dev)
    records = b.read(STATE, {})
    matches = [item for item in records.values() if item['site']['ip'] == remote]
    check(len(matches) == 1 and local == g['hub'], 'PPP_IDENTITY')
    item = matches[0]
    if up:
        check(item['enabled'] and os.environ.get('PEERNAME') == 'hr-'+str(item['site']['slot'])
              and not live(item), 'PPP_IDENTITY')
        item['link'] = {'name': dev, 'index': int((Path('/sys/class/net') / dev / 'ifindex').read_text()),
                        'boot': BOOT.read_text().strip()}
        check(live(item), 'PPP_ADDRESS')
        inventory(g, item['site'], True, item)
    elif (item.get('link') or {}).get('name') == dev:
        item['link'] = None
    guard(g, records)
    b.save(STATE, records)


def forwarded(source, dest, ingress, egress):
    rows = json_run('ip', '-j', '-4', 'route', 'get', dest, 'from', source, 'iif', ingress)
    return len(rows) == 1 and rows[0].get('dev') == egress and not rows[0].get('gateway')


def vacancy(g, site, server):
    # WG private keys and proposed peer keys never enter this protocol.
    check(set(site) == {'ip', 'slot'} and type(site['slot']) is int and 3 <= site['slot'] <= 999999)
    ip = b.private(site['ip'])
    check(ip.rsplit('.', 1)[0] == g['hub'].rsplit('.', 1)[0] and ip not in (g['hub'], g['dell']))
    for record in b.read(STATE, {}).values():
        check(site['slot'] != record['site']['slot'] and ip != record['site']['ip'], 'PPP_RESERVED')
    for record in b.states():
        check(ip not in b.addresses(record['s']), 'WG_RESERVED')
    inventory(g, site, server, None)


def aws(g, op, site):
    if op == 'vacancy':
        vacancy(g, site, True)
        return {'checked': True}
    records = b.read(STATE, {})
    binding(g, site, records)
    old = records.get(site['id'])
    check(digest() and digest() == b.read('dual-firewall'), 'GUARD_DRIFT')
    if op not in ('suspend', 'rollback'):
        inventory(g, site, True, old)
        check(Path('/proc/sys/net/ipv4/ip_forward').read_text().strip() == '1', 'FORWARD_DISABLED')
        for svc in ('hr-ike', 'hr-lns'):
            check(b.run('systemctl', 'is-active', svc) == 'active', 'SERVICE_DOWN')
    if op == 'inspect':
        link = old and old['site'] == site and live(old)
        route = bool(link and forwarded(g['dell'], site['ip'], g['iface'], link['name']) and
                     forwarded(site['ip'], g['dell'], link['name'], g['iface']))
        return {'ppp': bool(link), 'routes': route, 'firewall': True}
    if op == 'preview':
        return {'checked': True}
    if op == 'apply':
        check(not site['radius'] or (old and live(old)), 'MANAGEMENT_FIRST')
        item = old or {'gateway': g, 'password': secrets.token_hex(24), 'link': None}
        if not live(item):
            item['link'] = None
        records[site['id']] = dict(item, site=site, enabled=True)
    elif old:
        # No process signalling: close the grant and deny the next login.
        old.update(enabled=False, link=None)
        if op == 'rollback':
            del records[site['id']]
    # Install restrictive changes before updating the authentication database.
    guard(g, records)
    b.save(STATE, records)
    chap(records)
    return {'committed': True}


def receive(request, now):
    g, auth = b.read('gateway'), b.read('auth')
    check(auth and not auth.get('revoked') and 'secret' in auth, 'NOT_PAIRED')
    msg = dict(request)
    mac = msg.pop('mac', None)
    check(set(msg) == {'protocol', 'id', 'nonce', 'at', 'op', 'site'} and
          msg['protocol'] == 'hr-ppp-2' and msg['op'] in OPS and msg['id'] == b.gateway(g))
    check(isinstance(mac, str) and hmac.compare_digest(b.signed(auth['secret'], msg), mac), 'DENIED')
    check(type(msg['at']) is int and abs(msg['at'] - now) <= 60, 'STALE')
    nonce = b.match('[a-f0-9]{32}', msg['nonce'])
    seen = {n: t for n, t in b.read('dual-seen', {}).items() if t >= now-60}
    check(nonce not in seen and len(seen) < 1024, 'REPLAY')
    seen[nonce] = msg['at']
    b.save('dual-seen', seen)
    check(b.read('dell') == b.anchor(g, True)[0], 'ANCHOR_KEY')
    return aws(g, msg['op'], msg['site'])


def rpc(g, op, s):
    name = b.gateway(g)
    cred = b.read(name)
    check(cred and cred['g'] == g and not cred.get('closing') and 'secret' in cred, 'NOT_PAIRED')
    msg = {'protocol': 'hr-ppp-2', 'id': name, 'op': op, 'site': s,
           'at': int(time.time()), 'nonce': secrets.token_hex(16)}
    return b.rpc(g, dict(msg, mac=b.signed(cred['secret'], msg)))


def overlay(g, s, records, active):
    ident, dev = s['id'], g['iface']
    binding(g, s, records)
    old = records.get(ident)
    ips = inventory(g, s, False, old)
    current = b.fingerprint(s)
    check(not current or (old and old['digest'] == current), 'FIREWALL_DRIFT')
    entry = {'gateway': g, 'site': s, 'enabled': active, 'digest': current, 'pending': True}
    records[ident] = entry
    b.save(STATE, records)
    remove = 'delete table inet ' + b.table(s) + '\n' if current else ''
    if active:
        b.run('nft', '-f', '-', stdin=remove + b.firewall(g, s, False))
        entry['digest'] = b.fingerprint(s)
        check(entry['digest'], 'FIREWALL_MISSING')
        b.save(STATE, records)
    net = ipaddress.ip_network(s['ip'])
    wanted = [ip for ip in ips if ip != net]
    if active:
        wanted.append(net)
    # Keep the shared gateway lock through read/check/write. Never replace a
    # peer, edit a config file or restore an interface snapshot.
    check(b.peers(dev)[g['public']] == ips, 'PEER_DRIFT')
    if set(wanted) != set(ips):
        b.run('wg', 'set', dev, 'peer', g['public'], 'allowed-ips', ','.join(map(str, wanted)))
    check(set(b.peers(dev)[g['public']]) == set(wanted), 'PEER_DRIFT')
    rows = b.exact_routes(s['ip'])
    if active and not rows:
        b.run('ip', '-4', 'route', 'add', str(net), 'dev', dev, 'proto', '242')
    if not active and rows:
        check(len(rows) == 1 and b.owned_route(rows[0], dev), 'ROUTE_CONFLICT')
        b.run('ip', '-4', 'route', 'del', str(net), 'dev', dev, 'proto', '242')
    if active:
        check(b.route(s['ip'], dev, g['dell']), 'RETURN_ROUTE')
        entry['pending'] = False
    else:
        if remove:
            b.run('nft', '-f', '-', stdin=remove)
        del records[ident]
    b.save(STATE, records)


def dell(request):
    check(set(request) == {'gateway', 'op', 'site'} and request['op'] in OPS)
    g, op, site = request['gateway'], request['op'], request['site']
    if op == 'vacancy':
        vacancy(g, site, False)
        check(rpc(g, op, site).get('checked') is True)
        return {'checked': True}
    records = b.read(STATE, {})
    binding(g, site, records)
    old = records.get(site['id'])
    ips = inventory(g, site, False, old)
    fw = b.fingerprint(site)
    check(not fw or (old and old['digest'] == fw), 'FIREWALL_DRIFT')
    if op == 'preview':
        check(rpc(g, op, site).get('checked') is True)
        return {'checked': True}
    if op == 'inspect':
        remote = rpc(g, op, site)
        age = b.evidence(g['iface'], g['public'])['age']
        path = bool(old and old['enabled'] and not old['pending'] and old['site'] == site and
                    ipaddress.ip_network(site['ip']) in ips and b.route(site['ip'], g['iface'], g['dell'])
                    and remote['routes'])
        return {'ppp': remote['ppp'], 'routes': path, 'dellAge': age, 'firewall': bool(fw and remote['firewall'])}
    if op == 'apply':
        check(rpc(g, 'preview', site).get('checked') is True)
        # For expansion the remote end is still closed. For contraction
        # the local filter closes first. A lost reply leaves a retryable hold.
        overlay(g, site, records, True)
        check(rpc(g, op, site).get('committed') is True)
    else:
        if old:
            overlay(g, site, records, False)
        check(rpc(g, op, site).get('committed') is True)
    return {'committed': True}


def restore():
    failures = 0
    records = b.read(STATE, {})
    for old in list(records.values()):
        try:
            g = old['gateway']
            cred = b.read(b.gateway(g))
            check(cred and cred['g'] == g and not cred.get('closing'), 'NOT_PAIRED')
            overlay(g, old['site'], records, old['enabled'] and not old['pending'])
        except Exception:
            failures += 1
    check(not failures, 'RECOVERY_REQUIRED')


def main(args):
    check(os.geteuid() == 0)
    server = (b.ROOT / 'gateway').is_file()
    check(server != (b.ROOT / 'dell-host').is_file(), 'ROLE')
    if not server:
        with b.lock():
            if args == ['restore']:
                restore()
                return
            check(not args)
            raw = sys.stdin.buffer.read(4097)
            check(0 < len(raw) <= 4096)
            print(json.dumps(dict(dell(json.loads(raw)), ok=True)))
        return
    g = b.read('gateway')
    b.gateway(g)
    if args == ['serve']:
        b.serve(g)
        return
    with b.lock():
        if args == ['guard']:
            check(b.read('dell') == b.anchor(g, True)[0], 'ANCHOR_KEY')
            check(not any(re.fullmatch('ppp[0-9]+', p.name) for p in Path('/sys/class/net').iterdir()), 'PPP_BUSY')
            records = b.read(STATE, {})
            for item in records.values():
                item['link'] = None
            guard(g, records, boot=True)
            b.save(STATE, records)
            chap(records)
        elif args and args[0] in ('up', 'down'):
            hook(g, args[0] == 'up', args[1:])
        else:
            raise ValueError('INVALID')


if __name__ == '__main__':
    os.umask(0o077)
    try:
        check(LIB.is_file() and not LIB.is_symlink() and LIB.stat().st_uid == 0 and not LIB.stat().st_mode & 0o022)
        b = library(LIB)
        main(sys.argv[1:])
    except Exception:
        # No tool stderr, input bytes, addresses or secrets in sudo/journald.
        print('{"ok":false}')
        sys.exit(1)

"""Read-only checks for a direct, single-address AWS lab. No AWS credentials required."""
from http.client import HTTPConnection, HTTPException
import hashlib
import ipaddress
import json
import os
from pathlib import Path
import re
import socket
import ssl
import subprocess
import sys
import time

PRIVATE = tuple(ipaddress.ip_network(net) for net in ('10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16'))
DOMAIN = re.compile(r'(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}')
LIVE = Path('/etc/letsencrypt/live')
CA = Path('/etc/ssl/certs/ca-certificates.crt')


def command(*args):
    return subprocess.run(args, check=True, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL, text=True, timeout=6,
                          env={'PATH': '/usr/sbin:/usr/bin:/sbin:/bin', 'LC_ALL': 'C'}).stdout


def public_dns(host, address):
    # A direct Lightsail deployment uses a single static IPv4. Multi-address
    # domains and external TLS terminators require a separate topology review.
    return {row[4][0] for row in socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)} == {address}


def bound(address):
    links = json.loads(command('ip', '-j', '-4', 'addr', 'show', 'up', 'scope', 'global'))
    return any(not re.match(r'^(lo$|docker|br-|veth|virbr)', link['ifname']) and
               any(row['local'] == address and row['family'] == 'inet' for row in link.get('addr_info', []))
               for link in links)


def certificate(host):
    folder = LIVE / host
    chain, key = folder / 'fullchain.pem', folder / 'privkey.pem'
    if not chain.is_file() or not key.is_file() or key.stat().st_mode & 0o077:
        return False
    # load_cert_chain checks the leaf/key pair without printing either.
    ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER).load_cert_chain(chain, key, password=lambda: b'')
    command('openssl', 'verify', '-CAfile', str(CA), '-no-CApath', '-no-CAstore',
            '-purpose', 'sslserver', '-verify_hostname', host, '-untrusted', str(chain), str(chain))
    return True


def inspect(env):
    host, web, radius = (env.get(k, '') for k in ('VPS_DOMAIN', 'VPS_IP', 'RADIUS_SERVER_IP'))
    valid = bool(len(host) <= 253 and DOMAIN.fullmatch(host)
                 and host.split('.')[-1] not in ('localhost', 'local', 'internal', 'home', 'lan',
                                                  'invalid', 'test', 'example'))
    checks = {'mode': env.get('RADIUSPLUS_DEPLOYMENT_MODE') in ('aws', 'AWS_ONLY'),
              'domain': valid, 'staticIPv4': False, 'privateRadius': False,
              'bound': False, 'dns': False, 'tlsFiles': False}
    try:
        address = ipaddress.IPv4Address(web)
        checks['staticIPv4'] = address.is_global and not address.is_multicast and not address.is_reserved
    except ValueError:
        pass
    try:
        checks['privateRadius'] = any(ipaddress.IPv4Address(radius) in net for net in PRIVATE)
    except ValueError:
        pass
    for name, enabled, probe in (
        ('bound', checks['privateRadius'], lambda: bound(radius)),
        ('dns', valid and checks['staticIPv4'], lambda: public_dns(host, web)),
        ('tlsFiles', valid, lambda: certificate(host)),
    ):
        if enabled:
            try:
                checks[name] = probe()
            except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError):
                pass
    return {'schema': 'radiusnew-aws/v1', 'checks': checks, 'status': 'PASS' if all(checks.values())
            else 'REVIEW', 'release': 'HOLD'}


def request(port, path, domain=None):
    # Loopback only. No browser input, redirects, system proxies, tokens or cookies.
    conn = HTTPConnection('127.0.0.1', port, timeout=4)
    try:
        conn.connect()
        if port == 443:
            context = ssl.create_default_context(cafile=str(CA))
            conn.sock = context.wrap_socket(conn.sock, server_hostname=domain)
        conn.request('GET', path, headers={'Host': domain or '127.0.0.1'})
        response = conn.getresponse()
        if port == 80:
            return response.status in (301, 308) and response.getheader('Location') == f'https://{domain}{path}'
        if response.status != 200 or response.headers.get_content_type() != 'application/json':
            return {}
        payload = response.read(16385)
        obj = json.loads(payload) if len(payload) <= 16384 else None
        return obj if isinstance(obj, dict) else {}
    finally:
        conn.close()


def boot_evidence():
    # Same kernel signal as phase5a. Never save the host's raw boot UUID.
    try:
        value = Path('/proc/sys/kernel/random/boot_id').read_text(encoding='ascii').strip().lower()
    except (OSError, UnicodeError):
        return None
    if not re.fullmatch(r'[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}', value):
        return None
    fingerprint = hashlib.sha256(('radiusnew-aws-boot:' + value).encode('ascii')).hexdigest()
    return {'fingerprint': fingerprint, 'sampledAt': int(time.time())}


def runtime(env, sha):
    report = inspect(env)
    report['revision'] = sha
    report['boot'] = boot_evidence()
    checks = report['checks']

    def healthy(port, host=None):
        data = request(port, '/api/health', host)
        return data.get('commit') == sha and data.get('dbReady') is True and data.get('status') == 'ok'

    domain = env.get('VPS_DOMAIN')
    for name, read in [
        ('webCommit', lambda: request(3000, '/api/hadramout-health').get('commit') == sha),
        ('apiAndDb', lambda: healthy(3001)),
        ('httpsApiAndDb', lambda: checks['domain'] and healthy(443, domain)),
        ('redirect', lambda: checks['domain'] and request(80, '/admin/login', domain)),
        *[(unit, lambda name=unit: command('systemctl', 'is-active', name).strip() == 'active')
          for unit in ('nginx', 'mariadb', 'freeradius', 'pm2-salfanet')],
    ]:
        try:
            checks[name] = read()
        except (HTTPException, OSError, ValueError, subprocess.SubprocessError):
            checks[name] = False
    report['status'] = 'PASS' if all(checks.values()) else 'REVIEW'
    return report


if __name__ == '__main__':
    if len(sys.argv) == 1:
        report = inspect(os.environ)
    elif (len(sys.argv) == 3 and sys.argv[1] == '--runtime'
          and re.fullmatch('[0-9a-f]{40}', sys.argv[2]) and sys.argv[2] != '0' * 40):
        report = runtime(os.environ, sys.argv[2])
    else:
        sys.exit('Usage: /usr/bin/python3 -I -B aws-readiness.py [--runtime EXPECTED_SHA]')
    print(json.dumps(report))
    sys.exit(0 if report['status'] == 'PASS' else 1)

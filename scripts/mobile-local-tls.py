"""Opt-in LAN certificates for the stock Debian Nginx IP listener."""
import base64
import fcntl
import hashlib
import ipaddress
import json
import os
from pathlib import Path
import stat
import struct
import re
import http.client
import uuid
from contextlib import contextmanager, ExitStack
import socket
import ssl
import subprocess
import sys
import tempfile
import time

STATE = Path('/etc/hadramout-mobile')
CERT = Path('/etc/ssl/certs/nginx-selfsigned.crt')
KEY = Path('/etc/ssl/private/nginx-selfsigned.key')
NETWORKS = tuple(map(ipaddress.ip_network, ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16']))


def run(*args, cwd=None):
    return subprocess.run(args, cwd=cwd, check=True, timeout=20, stdout=subprocess.PIPE,
                          stderr=subprocess.PIPE, stdin=subprocess.DEVNULL).stdout


def validate(address):
    if not isinstance(address, str):
        raise ValueError('IPv4')
    ip = ipaddress.IPv4Address(address)
    if not any(ip in net for net in NETWORKS):
        raise ValueError('يلزم عنوان خاص بالشبكة المحلية.')
    return str(ip)


def generate(folder, address):
    address = validate(address)

    def openssl(*args):
        return run('openssl', *args, cwd=folder)

    def request(name, cn, *args):
        openssl('req', '-new', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256',
                '-nodes', '-keyout', name+'.key', '-out', name, '-subj', '/CN='+cn, *args)

    request('ca', 'Hadramout LAN', '-x509', '-days', '400',
            '-addext', 'basicConstraints=critical,CA:TRUE,pathlen:0',
            '-addext', 'keyUsage=critical,keyCertSign,cRLSign')
    request('leaf', address)
    (folder/'extensions').write_text('basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\n'
                                     'extendedKeyUsage=serverAuth\nsubjectAltName=IP:'+address+'\n')
    openssl('x509', '-req', '-in', 'leaf', '-CA', 'ca', '-CAkey', 'ca.key', '-CAcreateserial',
            '-days', '365', '-extfile', 'extensions', '-out', 'leaf.crt')
    (folder/'ca.key').unlink()
    openssl('verify', '-purpose', 'sslserver', '-verify_ip', address, '-CAfile', 'ca', 'leaf.crt')
    der = openssl('x509', '-in', 'ca', '-outform', 'DER')
    return {'origin': 'https://'+address, 'localCa': base64.b64encode(der).decode('ascii')}


def pin(pairing):
    return hashlib.sha256((pairing['origin']+'\n'+pairing['localCa']).encode()).hexdigest()[:16].upper()


def write(path, data, mode):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as f:
        temp = Path(f.name)
        try:
            f.write(data)
            f.flush()
            os.fchmod(f.fileno(), mode)
            os.fsync(f.fileno())
            os.replace(temp, path)
            sync_parent(path)
        finally:
            temp.unlink(missing_ok=True)


ROLES = ('admin', 'agent', 'customer', 'collector', 'technician')
MUTATE = ('install', 'renew', 'rotate', 'rollback')
READ = ('status', 'preflight', 'verify', 'pin')
WORKER = Path('/var/lib/hadramout-update/private/worker.lock')
PROVISION = Path('/run/radiusplus-provision.lock')
PORT = 443


class Failure(ValueError):
    """Only fixed codes may cross the socket."""


def ensure(ok, code):
    if not ok:
        raise Failure(code)


def sync_parent(path):
    fd = os.open(path.parent, os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def safe(path, directory=False, private=False):
    # No user-writable ancestors, including for files that do not yet exist.
    for parent in path.parents:
        if parent == Path('/tmp') and os.geteuid() != 0:  # unprivileged fixture
            break
        info = parent.lstat()
        ensure(stat.S_ISDIR(info.st_mode) and info.st_uid in (0, os.geteuid()) and
               not info.st_mode & 0o022, 'PERMISSIONS')
    if not path.exists() and not path.is_symlink():
        return False
    info = path.lstat()
    ensure(info.st_uid == os.geteuid() and not info.st_mode & (0o077 if private else 0o022)
           and (stat.S_ISDIR(info.st_mode) if directory else
                stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_size <= 131072), 'PERMISSIONS')
    return True


def load(name, default=None):
    file = STATE/name
    return json.loads(file.read_bytes()) if safe(file, private=name != 'pairing.json') else default


def save(name, value):
    file = STATE/name
    safe(file, private=name != 'pairing.json')
    if value is None:
        file.unlink(missing_ok=True)
        sync_parent(file)
    else:
        write(file, json.dumps(value, sort_keys=True).encode(), 0o644 if name == 'pairing.json' else 0o600)


def addresses():
    result = set()
    for dev in json.loads(run('ip', '-j', '-4', 'addr', 'show', 'up')):
        if dev.get('operstate') not in ('UP', 'UNKNOWN') or 'UP' not in dev.get('flags', []):
            continue
        if re.match(r'^(lo$|docker|veth|br-[a-f0-9]{8}|virbr|cni|flannel|podman|tailscale|wg|tun|tap|zt|kube|mgmt|oob)', dev['ifname']):
            continue
        for item in dev.get('addr_info', []):
            if item.get('scope') != 'global' or any(item.get(k) for k in ('tentative', 'deprecated', 'dadfailed')):
                continue
            try:
                ip = validate(item['local'])
                net = ipaddress.ip_interface(ip+'/'+str(item['prefixlen'])).network
                if net.prefixlen >= 31 or ipaddress.ip_address(ip) not in (net.network_address, net.broadcast_address):
                    result.add(ip)
            except ValueError:
                continue
    return sorted(result)


def nginx_guard():
    # Refuse to modify a fallback pair also referenced by a named domain.
    try:
        config = run('nginx', '-T').decode()
    except (OSError, subprocess.SubprocessError):
        raise Failure('NGINX') from None
    lines = re.sub(r'(?m)#.*$', '', config)
    for directive, file in (('ssl_certificate', CERT), ('ssl_certificate_key', KEY)):
        matches = re.findall(r'(?m)^\s*'+directive+r'\s+([^;]+);', lines)
        ensure([p.strip(' "\'') for p in matches].count(str(file)) == 1, 'CUSTOM')
    owner = [section for section in re.split(r'\bserver\s*\{', lines) if str(CERT)+';' in section]
    ensure(len(owner) == 1 and str(KEY)+';' in owner[0] and
           re.search(r'listen\s+443\s+ssl\s+default_server\s*;', owner[0]) and
           re.search(r'server_name\s+_(?:\s+[0-9.]+)?\s*;', owner[0]), 'CUSTOM')


def stamp():
    return int(time.time())


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True).encode()).hexdigest()


def snapshot():
    ensure(safe(CERT) and safe(KEY, private=True), 'FILES')
    return {'crt': CERT.read_text(), 'key': KEY.read_text(), 'pair': load('pairing.json')}


def ip_for(pair):
    if pair is None:
        return None
    ensure(set(pair) == {'origin', 'localCa'} and len(pair['localCa']) <= 1400, 'PAIR')
    ip = validate(pair['origin'].removeprefix('https://'))
    ensure(pair['origin'] == 'https://'+ip, 'PAIR')
    return ip


def metadata(cert):
    dates = run('openssl', 'x509', '-in', cert, '-noout', '-dates').decode().splitlines()
    start, end = [int(ssl.cert_time_to_seconds(s.split('=', 1)[1])) for s in dates]
    return dict(starts=start, expires=end, days=max(0, (end-stamp()+86399)//86400))


def check_files(files, valid=True):
    with tempfile.TemporaryDirectory(dir=STATE) as d:
        temp = Path(d)
        crt, key, ca = temp/'crt', temp/'key', temp/'ca'
        write(crt, files['crt'].encode(), 0o600)
        write(key, files['key'].encode(), 0o600)
        try:
            ensure(run('openssl', 'pkey', '-in', key, '-pubout') ==
                   run('openssl', 'x509', '-in', crt, '-pubkey', '-noout'), 'KEY')
            meta = metadata(crt)
            if valid:
                ensure(meta['starts'] <= stamp(), 'CLOCK')
                ensure(meta['expires'] > stamp(), 'EXPIRED')
            ip = ip_for(files['pair'])
            if ip:
                raw = base64.b64decode(files['pair']['localCa'], validate=True)
                ca.write_text(ssl.DER_cert_to_PEM_cert(raw))
                ensure(run('openssl', 'x509', '-in', ca, '-outform', 'DER') == raw, 'PAIR')
                # An expired managed pair still has to prove origin and ownership.
                # Only historical inventory uses issuance time. Never use it for a listener.
                at = [] if valid else ['-attime', str(meta['starts'])]
                run('openssl', 'verify', *at, '-purpose', 'sslserver', '-verify_ip', ip,
                    '-CAfile', ca, '-no-CApath', '-no-CAstore', crt)
            else:
                values = run('openssl', 'x509', '-in', crt, '-noout', '-subject', '-issuer',
                             '-nameopt', 'RFC2253').splitlines()
                ensure(values[0].removeprefix(b'subject=') == values[1].removeprefix(b'issuer=') and
                       re.fullmatch(rb'subject=C=ID,O=SalfaNet,CN=[A-Za-z0-9.-]+', values[0]), 'CUSTOM')
                if valid:
                    run('openssl', 'verify', '-check_ss_sig', '-CAfile', crt, crt)
            return meta
        except subprocess.SubprocessError:
            raise Failure('CHAIN') from None


def inventory(current):
    vault = load('vault.json')
    if vault:
        ensure(vault['current'] == digest(current), 'CUSTOM')
        return vault
    # Existing installations from the original CLI saved the issued pair here.
    old = STATE/'original'
    if current['pair'] is not None:
        ensure(safe(old, directory=True, private=True), 'CUSTOM')
        for name in ('key', 'crt'):
            ensure(safe(old/name, private=True) and safe(old/('new.'+name), private=True) and
                   (old/('new.'+name)).read_text() == current[name], 'CUSTOM')
        initial = dict(crt=(old/'crt').read_text(), key=(old/'key').read_text(), pair=None)
        check_files(initial, False)
        check_files(current, False)
        return dict(original=initial, previous=initial, current=digest(current))
    ensure(not safe(old, directory=True), 'CUSTOM')
    check_files(current, True)
    return dict(original=current, previous=None, current=digest(current))


def live(address, files, probe=False):
    """Check the actual default listener, even when DNS resolves elsewhere."""
    pair = files['pair']
    if not pair:
        # The stock certificate has no IP SAN. Pin the exact verified self-signed
        # leaf for rollback only. It never becomes an app trust anchor.
        pem = run('openssl', 's_client', '-connect', address+':'+str(PORT), '-noservername',
                  '-verify_return_error', '-CAfile', CERT, '-no-CApath', '-no-CAstore', '-showcerts')
        leaf = re.search(rb'-----BEGIN CERTIFICATE-----.*?-----END CERTIFICATE-----', pem, re.S)
        ensure(leaf and ssl.PEM_cert_to_DER_cert(leaf[0].decode()) ==
               ssl.PEM_cert_to_DER_cert(files['crt']), 'MISMATCH')
        return None
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    context.load_verify_locations(cadata=base64.b64decode(pair['localCa'], validate=True))
    with socket.create_connection((address, PORT), timeout=4) as sock:
        with context.wrap_socket(sock, server_hostname=ip_for(pair)) as peer:
            ensure(peer.getpeercert(True) == ssl.PEM_cert_to_DER_cert(files['crt']), 'MISMATCH')
            if not probe:
                return None
            request = ('GET /api/public/mobile-connection?role=admin&readiness=all HTTP/1.1\r\n'
                       'Host: '+address+'\r\nConnection: close\r\nCache-Control: no-cache\r\n\r\n')
            peer.sendall(request.encode())
            response = http.client.HTTPResponse(peer)
            response.begin()
            ensure(response.status == 200 and response.getheader('Content-Type', '').startswith('application/json'),
                   'API_LIMIT' if response.status == 429 else 'API')
            result = json.loads(response.read(32769))
            ensure(result.get('success') is True and result.get('databaseReady') is True and
                   result.get('product') == 'hadramout-radius' and result.get('apiVersion') == 1 and
                   result.get('role') == 'admin' and result.get('loginVerified') is False, 'API')
            roles = result.get('roles', {})
            ensure(set(roles) == set(ROLES) and all(type(x) is bool for x in roles.values()), 'ROLES')
            return roles


def verify_listener(address, files, probe=False, attempts=1):
    for attempt in range(attempts):
        try:
            return live(address, files, probe)
        except Failure as ex:
            if str(ex) != 'MISMATCH' or attempt+1 == attempts:
                raise
        except (OSError, ValueError, http.client.HTTPException, subprocess.SubprocessError) as ex:
            if attempt+1 == attempts:
                raise Failure('MISMATCH' if isinstance(ex, ssl.SSLError) else 'HTTPS') from None
        time.sleep(.45)


def error_code(error):
    return str(error) if isinstance(error, Failure) else 'CHECK_FAILED'


def display(files=None):
    # Independent physical channel, dedicated virtual console. No console on VPS.
    try:
        fd = os.open('/dev/tty8', os.O_WRONLY | os.O_NOCTTY | os.O_NOFOLLOW | os.O_NONBLOCK)
        try:
            info = os.fstat(fd)
            if stat.S_ISCHR(info.st_mode) and info.st_rdev == os.makedev(4, 8):
                text = 'Hadramout Radius - mobile TLS unavailable'
                if files and files['pair']:
                    text = 'Hadramout Radius\r\nhttps://'+ip_for(files['pair'])+'\r\nPIN '+pin(files['pair'])
                os.write(fd, ('\033[2J\033[H'+text+'\r\n').encode('ascii'))
                return True
        finally:
            os.close(fd)
    except OSError:
        pass
    return False


def can_restore(vault, available, current_ip):
    prev = vault.get('previous')
    if not prev:
        return False
    try:
        check_files(prev)
        return (ip_for(prev['pair']) or current_ip) in available
    except (ValueError, OSError, KeyError):
        return False


def checked(address, files, probe=False, attempts=1):
    roles = verify_listener(address, files, probe, attempts)
    if roles:
        save('checked.json', dict(at=stamp(), revision=digest(files), roles=roles))
    return roles


def status(action='status', address=None):
    data = dict(state='UNKNOWN', addresses=[], rollback=False, https=False, checks=[],
                operation=load('operation.json'))
    try:
        available = addresses()
        data['addresses'] = available
        if action == 'preflight' and address:
            ensure(validate(address) in available, 'ADDRESS')
        if load('pending.json'):
            raise Failure('RECOVERY')
        current = snapshot()
        revision = digest(current)
        ip = ip_for(current['pair'])
        data.update(revision=revision, ip=ip)
        data.update(metadata(CERT))
        vault = inventory(current)
        data['checks'].append('FILES')
        nginx_guard()
        data['checks'].append('NGINX')
        data['rollback'] = can_restore(vault, available, ip)
        if data['rollback']:
            data['previousIp'] = ip_for(vault['previous']['pair'])
        if ip and ip not in available:
            check_files(current, False)
            raise Failure('IP_CHANGED')
        check_files(current)
        data['checks'].append('KEY')
        if not ip:
            if action == 'preflight' and address:
                verify_listener(address, current)
                data['checks'].append('STOCK')
            ensure(available, 'ADDRESS')
            data['state'] = 'UNCONFIGURED'
            return data
        data['checks'].extend(['CHAIN', 'SAN', 'TIME'])
        checked(ip, current, action == 'verify')
        data['https'] = True
        data['checks'].append('LIVE')
        recent = load('checked.json', {})
        if revision == recent.get('revision'):
            ensure(recent['at'] <= stamp()+60, 'CLOCK')
            data.update(lastCheck=recent['at'])
            if stamp()-recent['at'] <= 3600:
                data.update(roles=recent['roles'])
        data.update(state='EXPIRING' if data['days'] <= 30 else 'VALID')
        if action == 'pin':
            data['fingerprint'] = pin(current['pair'])
        if action in ('preflight', 'verify'):
            data['console'] = display(current)
    except Exception as error:
        data.update(state=error_code(error), https=False)
        if action == 'verify':
            save('checked.json', None)
        display()
    return data


def apply_files(files):
    safe(KEY, private=True)
    safe(CERT)
    write(KEY, files['key'].encode(), 0o600)
    write(CERT, files['crt'].encode(), 0o644)
    save('pairing.json', files['pair'])
    ensure(snapshot() == files, 'CUSTOM')
    try:
        run('nginx', '-t')
    except (OSError, subprocess.SubprocessError):
        raise Failure('NGINX') from None


def reload_nginx():
    try:
        run('systemctl', 'reload', 'nginx')
    except (OSError, subprocess.SubprocessError):
        raise Failure('RELOAD') from None


def finish(op, state, code=None):
    result = dict(op, state=state, code=code, finished=stamp())
    save('operation.json', result)
    return result


def recover(boot=False, reason='INTERRUPTED'):
    journal = load('pending.json')
    if not journal:
        op = load('operation.json', {})
        if op.get('state') == 'RUNNING':
            finish(op, 'FAILED', reason)
        return
    op, old, target = journal['op'], journal['old'], journal['target']
    try:
        # A concurrent external change is never overwritten, even during recovery.
        actual = snapshot()
        for field in actual:
            ensure(actual[field] in (old[field], target[field]), 'CUSTOM')
        # Verify the journal's original identity even for an expired managed leaf.
        # A broken staged pair may itself prevent nginx -T from running.
        ensure(journal['vault']['current'] == digest(old), 'CUSTOM')
        prior = check_files(old, False)
        apply_files(old)
        save('vault.json', journal['vault'])
        save('checked.json', None)
        if boot:
            return  # keep journal until a live check after Nginx starts
        nginx_guard()
        reload_nginx()
        ensure(snapshot() == old, 'CUSTOM')
        ip = ip_for(old['pair']) or journal['address']
        local = addresses()
        # A restored file set need not be a usable trust anchor. Close only
        # a verified file rollback, never report restored TLS or publish a PIN
        # for an expired identity or a retired listener address.
        if old['pair'] and prior['expires'] <= stamp():
            display()
            finish(op, 'FAILED', 'EXPIRED')
        elif old['pair'] and ip not in local and journal['address'] in local:
            check_files(old)
            # live() connects to the new local address, verifying the original
            # IP SAN, CA and exact leaf. No trust is granted to the new address.
            verify_listener(journal['address'], old, attempts=5)
            display()
            finish(op, 'FAILED', 'IP_CHANGED')
        else:
            check_files(old)
            ensure(ip in local, 'IP_CHANGED')
            verify_listener(ip, old, attempts=5)
            display(old)
            finish(op, 'RESTORED', reason)
        save('pending.json', None)
    except Exception as error:
        finish(op, 'CRITICAL', error_code(error))
        display()
        raise Failure('RECOVERY') from None


def change(action, address, revision, identity):
    ensure(not load('pending.json'), 'RECOVERY')
    current = snapshot()
    vault = inventory(current)
    ensure(digest(current) == revision, 'STALE')
    available = addresses()
    nginx_guard()
    old_ip = ip_for(current['pair'])
    if action == 'rollback':
        ensure(can_restore(vault, available, old_ip), 'NO_BACKUP')
        target = vault['previous']
        address = ip_for(target['pair']) or old_ip
    else:
        ensure((action == 'install') == (old_ip is None), 'STATE')
        if action == 'renew':
            ensure(address == old_ip, 'IP_CHANGED')
        if action == 'rotate':
            ensure(address != old_ip, 'ADDRESS')
        target = None
    ensure(address in available, 'ADDRESS')
    before = check_files(current, False)
    last = load('checked.json', {})
    ensure(last.get('at', 0) <= stamp()+60, 'CLOCK')
    ensure(before['starts'] <= stamp(), 'CLOCK')
    if before['expires'] > stamp():
        check_files(current)
        verify_listener(old_ip if old_ip in available else address, current)
    else:
        ensure(old_ip and vault['current'] == revision, 'EXPIRED')
    # Create transient CA material in a private tmpfs. Never persist the issuer key.
    if target is None:
        with tempfile.TemporaryDirectory(dir='/run' if os.geteuid() == 0 else STATE) as temp:
            folder = Path(temp)
            pair = generate(folder, address)
            target = dict(crt=(folder/'leaf.crt').read_text(), key=(folder/'leaf.key').read_text(), pair=pair)
    check_files(target)
    ensure(address in addresses() and snapshot() == current, 'STALE')
    op = dict(id=identity, action=action, started=stamp(), state='RUNNING')
    new_vault = dict(current=digest(target), original=vault['original'], previous=current)
    # Durable write-ahead record precedes every replacement, including manual rollback.
    save('pending.json', dict(old=current, target=target, address=address, vault=vault, op=op))
    display()
    try:
        save('checked.json', None)
        apply_files(target)
        reload_nginx()
        checked(address, target, bool(target['pair']), 5)
        ensure(snapshot() == target and address in addresses(), 'STALE')
        save('vault.json', new_vault)
        finish(op, 'SUCCESS')
        save('pending.json', None)
        display(target)
    except Exception as error:
        recover(reason=error_code(error))
        raise


@contextmanager
def exclusive(changing):
    with ExitStack() as stack:
        files = [STATE/'lock']
        if changing:
            files.append(PROVISION)
            if WORKER.parent.is_dir():
                files.append(WORKER)
        for path in files:
            safe(path)
            lock = stack.enter_context(os.fdopen(os.open(path, os.O_CREAT | os.O_RDONLY |
                                                         os.O_NOFOLLOW, 0o600), 'rb'))
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                raise Failure('BUSY') from None
        yield


def execute(request, respond=None, local=False):
    ensure(isinstance(request, dict) and set(request) <= {'action', 'address', 'revision', 'id'}, 'INPUT')
    action, address = request['action'], request.get('address')
    ensure(action in READ+MUTATE or local and action in ('recovery', 'boot', 'console'), 'INPUT')
    if address is not None:
        validate(address)
    # At startup check the same writer locks even when there is no work to recover.
    with exclusive(action in MUTATE or action in ('recovery', 'boot')):
        if action in ('recovery', 'boot'):
            if load('pending.json') or load('operation.json', {}).get('state') == 'RUNNING':
                recover(action == 'boot')
            return {'state': 'OK'}
        if action == 'console':
            info = status('preflight')
            return {'state': info['state']}
        if action in READ:
            ensure(set(request) <= ({'action', 'address'} if action == 'preflight' else {'action'}), 'INPUT')
            return status(action, address)
        identity = request.get('id')
        revision = request.get('revision')
        ensure(isinstance(identity, str) and str(uuid.UUID(identity, version=4)) == identity and
               isinstance(revision, str) and re.fullmatch('[0-9a-f]{64}', revision), 'INPUT')
        ensure((action == 'rollback') == (address is None), 'INPUT')
        ensure(not load('pending.json'), 'RECOVERY')
        recent = load('requests.json', [])
        ensure(identity not in recent and revision == digest(snapshot()), 'STALE')
        save('requests.json', (recent+[identity])[-128:])
        op = dict(id=identity, action=action, started=stamp(), state='RUNNING')
        save('operation.json', op)
        if respond:
            respond({'state': 'BUSY', 'operation': op})
        try:
            change(action, address, revision, identity)
        except Exception as ex:
            if load('operation.json')['state'] == 'RUNNING':
                finish(op, 'FAILED', error_code(ex))
            raise
        return {'operation': load('operation.json'), 'state': 'SUCCESS'}


def switch(action, address=None):
    # Compatible emergency CLI. The socket never accepts paths, flags or shell input.
    req = {'action': action}
    if address is not None:
        req['address'] = address
    if action in MUTATE:
        req.update(id=str(uuid.uuid4()), revision=digest(snapshot()))
        if action == 'renew' and not address:
            req['address'] = ip_for(snapshot()['pair'])
    return execute(req, local=True)


def serve(conn, uid):
    _pid, peer, _gid = struct.unpack('3i', conn.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
    ensure(uid > 0 and peer == uid, 'DENIED')
    conn.settimeout(3)
    sent = False

    def reply(data):
        nonlocal sent
        if not sent:
            sent = True
            try:
                conn.sendall(json.dumps(data).encode()+b'\n')
            except OSError:
                pass  # the operation must complete if the caller disconnects
    try:
        with conn.makefile('rb') as stream:
            line = stream.readline(1025)
            ensure(len(line) <= 1024 and line.endswith(b'\n'), 'INPUT')
            reply(execute(json.loads(line), reply))
    except Exception as error:
        reply({'state': error_code(error)})


def main(args):
    ensure(not os.geteuid(), 'DENIED')
    os.environ.clear()
    os.environ['PATH'] = '/usr/sbin:/usr/bin:/sbin:/bin'
    os.umask(0o077)
    if not safe(STATE, directory=True):
        STATE.mkdir()
    if stat.S_IMODE(STATE.stat().st_mode) != 0o755:
        STATE.chmod(0o755)
    if len(args) == 2 and args[0] == 'socket':
        with socket.socket(fileno=0) as conn:
            serve(conn, int(args[1]))
        return
    structured = args[:1] == ['--json']
    if structured:
        args = args[1:]
    ensure(len(args) in (1, 2), 'INPUT')
    result = switch(*args)
    if not structured and args[0] in ('pin', 'install', 'renew', 'rotate'):
        info = status('pin')
        ensure('fingerprint' in info, 'HTTPS')
        print('https://'+info['ip'], info['fingerprint'])
    elif not structured and args == ['rollback']:
        print('تمت استعادة الشهادة السابقة.')
    else:
        print(json.dumps(result))


if __name__ == '__main__':
    try:
        main(sys.argv[1:])
    except Exception as error:
        if sys.argv[1:2] in (['recovery'], ['boot'], ['console'], ['socket']):
            # Only a fixed code, source line numbers and errno. Never log inputs or paths.
            trace = error.__traceback__
            lines = []
            while trace:
                if trace.tb_frame.f_code.co_filename == __file__:
                    lines.append(str(trace.tb_lineno))
                trace = trace.tb_next
            print('MOBILE_TLS_' + error_code(error) + '_' + '_'.join(lines[-4:]) +
                  '_' + str(getattr(error, 'errno', 0) or 0), file=sys.stderr)
        else:
            print(json.dumps({'state': error_code(error)}))
        sys.exit(1)

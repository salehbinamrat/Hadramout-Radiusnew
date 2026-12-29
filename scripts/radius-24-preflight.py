#!/usr/bin/python3
"""Read-only local diagnostics for the standard Debian installation of 24.0.9.
Run with python3 -I. Never load code or settings as commands from the installation.
"""
from contextlib import ExitStack
import hashlib
import ipaddress
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
from urllib.parse import parse_qsl, urlsplit

APP = Path('/var/www/salfanet-radius')
FR = Path('/etc/freeradius/3.0')
BASE = 'ac22c2d4978f88701c34fdebd6c5bf59f0dc26ec'
MANIFEST = 'd18ebdde7bf5b536896d30c8c82effed7bcdd1a380ce0cc9b14a1eb95467bf96'
REST = 'd20bd6d903edae6b13870007e3e090e78eb6c9c104ced9050017bf4276eb696a'
SITE = 'a5bebd6a8190ca735b3b77045fc28ef40b03d9ff06ce8dde45a2ae7fa95785f9'
ENV = {'PATH': '/usr/sbin:/usr/bin:/sbin:/bin', 'LC_ALL': 'C', 'HOME': '/nonexistent'}


def read(path, limit=1024 * 1024, *, dir_fd=None):
    # Never block on a pipe or read arbitrary symlink targets from the checkout.
    fd = os.open(path, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW, dir_fd=dir_fd)
    with os.fdopen(fd, 'rb') as f:
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            raise ValueError()
        data = f.read(limit + 1)
    if len(data) > limit:
        raise ValueError()
    return data


def enabled(group, name):
    link = FR / (group + '-enabled') / name
    if link.is_symlink():
        path = FR / (group + '-available') / name
        if link.resolve(strict=True) != path:
            raise ValueError()
        return read(path)
    return read(link)


def version(revision=BASE):
    git = APP / '.git'
    ref = read(git / 'HEAD', 256).strip()
    if ref == revision.encode():
        return True
    if ref != b'ref: refs/heads/main':
        return False
    try:
        return read(git / 'refs/heads/main', 256).strip() == revision.encode()
    except FileNotFoundError:
        return (revision + ' refs/heads/main').encode() in read(git / 'packed-refs').splitlines()


def router_environment():
    # Pin real directories. Never open a symlink, even the one installed by install-app.sh.
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    with ExitStack() as stack:
        app = os.open(APP, flags)
        stack.callback(os.close, app)
        backend = os.open('backend', flags, dir_fd=app)
        stack.callback(os.close, backend)
        config = read('.env', dir_fd=app)
        entry = os.stat('.env', dir_fd=backend, follow_symlinks=False)
        if stat.S_ISLNK(entry.st_mode):
            target = os.readlink('.env', dir_fd=backend)
            if target not in (str(APP / '.env'), '../.env'):
                raise ValueError()
        elif not stat.S_ISREG(entry.st_mode) or read('.env', dir_fd=backend) != config:
            raise ValueError()
        return config


def database(config=None):
    # Only a single local URL is supported. Never execute .env or pass its credentials to a process.
    if config is None:
        config = read(APP / '.env')
    values = re.findall(r'(?m)^\s*DATABASE_URL\s*=\s*([^\r\n]+)', config.decode())
    if len(values) != 1:
        raise ValueError()
    url = urlsplit(values[0].strip().strip('"\''))
    if (url.scheme != 'mysql' or url.hostname not in ('localhost', '127.0.0.1')
            or url.port not in (None, 3306) or url.fragment
            or any(k.lower() not in ('connection_limit', 'pool_timeout', 'connect_timeout', 'socket_timeout', 'timezone')
                   for k, _ in parse_qsl(url.query, keep_blank_values=True, max_num_fields=16))
            or not re.fullmatch(r'/[a-zA-Z0-9_]{1,64}', url.path)):
        raise ValueError()
    return url.path[1:]


def command(args, timeout=6):
    return subprocess.run(args, capture_output=True, env=ENV, timeout=timeout, check=True,
                          stdin=subprocess.DEVNULL, cwd='/').stdout.decode()


def query(db, statement):
    if not re.fullmatch(r'[a-zA-Z0-9_]{1,64}', db) or not statement.startswith('SELECT ') or ';' in statement:
        raise ValueError()
    sql = 'START TRANSACTION READ ONLY; SET STATEMENT max_statement_time=3 FOR ' + statement + '; ROLLBACK;'
    raw = command(['/usr/bin/mariadb', '--no-defaults', '--protocol=socket',
                   '--socket=/run/mysqld/mysqld.sock', '--user=root', '--skip-column-names',
                   '--batch', '--database=' + db, '--execute=' + sql])
    return [line.split('\t') for line in raw.splitlines()]


def history(db, digest_pin=MANIFEST, count=36):
    manifest = read(APP / 'deploy/migrations-v24.json')
    if hashlib.sha256(manifest).hexdigest() != digest_pin:
        return False
    expected = json.loads(manifest)
    actual = query(db, "SELECT migration_name,checksum,IF(finished_at IS NULL,0,1),"
                   "DATE_FORMAT(started_at,'%Y%m%d%H%i%s.%f') FROM _prisma_migrations "
                   f"WHERE rolled_back_at IS NULL ORDER BY started_at LIMIT {count+1}")
    if len(actual) != count or len(expected) != count:
        return False
    times = {}
    for name, digest, done, started in actual:
        if (expected.get(name) != digest or name in times or done != '1' or
                not re.fullmatch(r'\d{14}\.\d{6}', started)):
            return False
        times[name] = started
    return [times[k] for k in expected] == sorted(times.values())


# Both revisions report 24.0.9. Refuse to infer a history from the version string.
ROUTER_BASES = {
    '1355fbb9225bd9e80f819eb46d9179b3ce993da4':
        (40, 'd9fe277fb8cbb2ade529979e8dc91997f1e8ae3f8a92e1a260618086c3477cd5'),
    '903835eb662146e8b6b328b6c2bd9bce95645dda':
        (42, 'e0d7f798c9c31b85d278d90d7c953b12742f3884b945ee19244db91e47b10b6a'),
}


def router_database():
    # No NAS, daemon or publisher credential is required for the initial maintenance check.
    stage = 'BASE'
    try:
        matches = [key for key in ROUTER_BASES if version(key)]
        if len(matches) != 1:
            raise ValueError()
        count, pin = ROUTER_BASES[matches[0]]
        stage = 'LOCAL_DATABASE'
        db = database(router_environment())
        stage = 'HISTORY'
        if not history(db, pin, count):
            raise ValueError()
        stage = 'ROUTER_TABLES'
        expected = ['1', '2', '1', '1'] if count == 42 else ['1', '0', '0', '0']
        columns = query(db, """SELECT (SELECT COUNT(*) FROM information_schema.TABLES
                WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='remote_sites' AND TABLE_TYPE='BASE TABLE'),
            (SELECT COUNT(*) FROM information_schema.TABLES
                WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN ('router_connections','router_provisions')),
            COUNT(*), COALESCE(SUM(IS_NULLABLE='YES' AND COLUMN_TYPE='varchar(18)'),0)
            FROM information_schema.COLUMNS
            WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='remote_sites' AND COLUMN_NAME='lanPrefix'""")
        if columns != [expected]:
            raise ValueError()
        stage = 'SESSIONS'
        active = query(db, 'SELECT EXISTS(SELECT 1 FROM radacct WHERE acctstoptime IS NULL)')
        if active not in ([['0']], [['1']]):
            raise ValueError()
        print('BASE=' + matches[0], 'MIGRATIONS=' + str(count), 'OPEN_SESSIONS=' + active[0][0])
        if active == [['1']]:
            print('HOLD=SESSIONS')
            return 1
        print('READ_ONLY_CHECK=PASS')
        return 0
    except (OSError, RuntimeError, ValueError, KeyError, subprocess.SubprocessError):
        print('HOLD=' + stage)
        return 1


def sql_target(db):
    config = enabled('mods', 'sql').decode()
    def value(key):
        matches = re.findall(r'(?m)^\s*' + key + r'\s*=\s*"?([a-zA-Z0-9_.]+)"?\s*$', config)
        return matches[0] if len(matches) == 1 else None
    return (value('radius_db') == db and value('server') in ('localhost', '127.0.0.1')
            and value('port') == '3306' and value('read_clients') == 'no')


def source_ip(value):
    ip = ipaddress.IPv4Address(value)
    if ip.is_loopback or ip.is_unspecified or ip.is_multicast or ip.is_reserved or ip.is_link_local:
        raise ValueError()
    return str(ip)


def database_client(db, address):
    # All aliases count, including inactive routers and aliases belonging to a different operator.
    ip = source_ip(address)
    rows = query(db, "SELECT nasname,isActive,authMode,"
                 "CASE WHEN secret='' OR secret LIKE 'enc:v1:%' THEN '-' ELSE SHA2(secret,256) END "
                 f"FROM nas WHERE nasname='{ip}' OR ipAddress='{ip}' LIMIT 2")
    if len(rows) != 1 or len(rows[0]) != 4 or rows[0][:3] != [ip, '1', 'radius']:
        raise ValueError()
    return rows[0][3]


def file_client(address):
    if not re.search(rb'(?m)^\s*\$INCLUDE\s+clients\.d/\s*$', read(FR / 'clients.conf')):
        raise ValueError()
    data = read(FR / 'clients.d/nas-from-db.conf', 4 * 1024 * 1024)
    blocks = re.findall(rb'(?ms)^client\s+([\w-]+)\s*\{(.*?)^\}', data)
    items = [(name, body) for name, body in blocks
             if address.encode() in re.findall(rb'(?m)^\s*ipaddr\s*=\s*(\S+)', body)]
    if len(items) != 1 or not items[0][0].startswith(b'nas_'):
        raise ValueError()
    body = items[0][1]
    for key in (b'ipaddr', b'secret'):
        if len(re.findall(rb'(?m)^[ \t]*' + key + rb'[ \t]*=', body)) != 1:
            raise ValueError()
    secret = re.findall(rb'(?m)^\s*secret\s*=\s*([a-zA-Z0-9_@.+!%:,/=-]+)[ \t]*$', body)
    if len(secret) != 1:
        raise ValueError()
    return hashlib.sha256(secret[0]).hexdigest()


def boot_marker():
    marker = Path('/run/hadramout-update-verified.pem')
    st = marker.lstat()
    return (st.st_uid == 0 and not st.st_mode & 0o022 and 0 < st.st_size <= 4096
            and read(marker, 4096) == read(Path('/etc/hadramout-update/publisher.pem'), 4096))


def review(address):
    address = source_ip(address)
    results = []
    def check(name, title, test):
        try:
            ok = bool(test())
        except (OSError, RuntimeError, ValueError, KeyError, subprocess.SubprocessError):
            ok = False
        results.append(ok)
        print(('مطابق' if ok else 'راجع') + ' | ' + name + ' | ' + title)
    print('فحص محلي للقراءة فقط · حضرموت 24.0.9 · لا يتصل بالراوتر')
    check('REVISION', 'بصمة النسخة المثبتة ac22c2d', version)
    check('HISTORY', 'اكتمال تسلسل الترحيلات الـ36 وتطابق البصمات', lambda: history(database()))
    check('REST', 'قالب ربط التطبيق في FreeRADIUS', lambda: hashlib.sha256(enabled('mods', 'rest')).hexdigest() == REST)
    check('SITE', 'قالب المصادقة والمحاسبة', lambda: hashlib.sha256(enabled('sites', 'default')).hexdigest() == SITE)
    check('SQL', 'اتفاق قاعدة التطبيق مع إعداد المحاسبة المحلي', lambda: sql_target(database()))
    check('RADIUS', 'نشاط خدمة FreeRADIUS', lambda: command(['/usr/bin/systemctl', 'is-active', 'freeradius']).strip() == 'active')
    check('NAS', 'مصدر واحد مطابق لراوتر RADIUS نشط', lambda: database_client(database(), address))
    check('CLIENT', 'المصدر موجود في ملف العملاء الذي يضمّه الخادم', lambda: file_client(address))
    check('LOCAL_KEY', 'تطابق المفتاح في قاعدة البيانات وملف العملاء المحلي', lambda:
          database_client(database(), address) == file_client(address))
    check('DRAIN', 'عدم وجود جلسات مفتوحة وقت الفحص', lambda:
          query(database(), 'SELECT EXISTS(SELECT 1 FROM radacct WHERE acctstoptime IS NULL)') == [['0']])
    check('SUPERVISOR', 'وجود أمر المشرف وإعداد حساب الخدمة', lambda:
          os.access('/usr/local/sbin/hadramout-update-request', os.X_OK) and Path('/etc/hadramout-update/app-user').is_file())
    check('PUBLISHER', 'وجود ملف مفتاح الناشر العام', lambda:
          0 < len(read(Path('/etc/hadramout-update/publisher.pem'), 4096)) <= 4096)
    check('POSTBOOT', 'مطابقة علامة فحص الاستعادة بعد الإقلاع', boot_marker)
    print('«راجع» تعني اختلافًا أو تعذّر الإثبات. لا تفصل المشتركين لإكمال الفحص.')
    print('لا يختبر هذا الفحص مفتاح الراوتر أو وصول الحزم أو صلاحية التوقيع ولا يمنح اعتماد ترقية.')
    return 0 if all(results) else 1


if __name__ == '__main__':
    if sys.argv[1:] == ['--router-db']:
        sys.exit(router_database())
    try:
        selected = source_ip(sys.argv[1]) if len(sys.argv) == 2 else None
    except ValueError:
        selected = None
    if not selected:
        print('أدخل عنوان مصدر حزم الراوتر. مثال للاستخدام المحلي فقط')
        print('sudo /usr/bin/python3 -I radius-24-preflight.py 192.168.220.1')
        sys.exit(2)
    sys.exit(review(selected))

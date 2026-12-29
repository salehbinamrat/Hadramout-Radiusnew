#!/usr/bin/python3
"""Rehearse only the two router DDLs from 903835e on a verified offline dump.
The launcher never opens a DB connection. Its child has a private network and
a private temporary directory. No SQL from the dump is run as OS root.
"""
import hashlib
import json
import os
from pathlib import Path
import pwd
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import time

PIN = 'e0d7f798c9c31b85d278d90d7c953b12742f3884b945ee19244db91e47b10b6a'
STEP = 'INPUT'
ENV = {'PATH': '/usr/sbin:/usr/bin:/sbin:/bin', 'LC_ALL': 'C', 'HOME': '/nonexistent'}
CHECK = ('nas', 'hotspot_vouchers', 'voucher_radius_grants', 'invoices', 'payments',
         'transactions', 'agents', 'agent_sales', 'agent_deposits', 'pppoe_users',
         'radacct', 'radcheck', 'radreply', '_prisma_migrations')
TRIGGERS = ('SELECT TRIGGER_NAME,EVENT_MANIPULATION,EVENT_OBJECT_TABLE,ACTION_TIMING '
            'FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA=DATABASE() ORDER BY TRIGGER_NAME')


def require(value):
    if not value:
        raise ValueError()


def digest(data):
    return hashlib.sha256(data).hexdigest()


def checked(path, limit=16384):
    # Small metadata files only. Do not follow links or open a terminal/FIFO.
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, 'rb') as f:
        require(stat.S_ISREG(os.fstat(fd).st_mode))
        data = f.read(limit + 1)
        require(len(data) <= limit)
        return data


def package(root, dest):
    raw = checked(root / 'deploy/migrations-v24.json')
    require(digest(raw) == PIN)
    history = json.loads(raw)
    require(len(history) == 42)
    files = {'manifest': raw, 'lab.py': checked(root / 'scripts/db40.py', 65536)}
    for n, name in enumerate(list(history)[40:]):
        sql = checked(root / 'backend/prisma/migrations' / name / 'migration.sql')
        require(digest(sql) == history[name])
        files[f'{n}.sql'] = sql
    # Only the public program and pinned SQL are made readable to the transient user.
    for name, data in files.items():
        (dest / name).write_bytes(data)
        (dest / name).chmod(0o444)
    dest.chmod(0o711)


def launch(folder):
    global STEP
    require(os.geteuid() == 0 and re.fullmatch(r'/root/db40\.[A-Za-z0-9]{6}', str(folder)))
    st = folder.lstat()
    require(stat.S_ISDIR(st.st_mode) and st.st_uid == 0 and stat.S_IMODE(st.st_mode) == 0o700)
    STEP = 'BACKUP'
    match = re.fullmatch(rb'([0-9a-f]{64})  database\.sql\n', checked(folder / 'database.sha256'))
    require(match)
    tables = int(checked(folder / 'database-restored-tables'))
    require(tables > 0)
    triggers = checked(folder / 'triggers.source', 1048576)
    require(triggers == checked(folder / 'triggers.restored', 1048576))
    fd = os.open(folder / 'database.sql', os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, 'rb') as dump, tempfile.TemporaryDirectory(dir='/run', prefix='hr-db40-') as work:
        st = os.fstat(fd)
        require(stat.S_ISREG(st.st_mode) and st.st_uid == 0 and st.st_size > 0 and not st.st_mode & 0o077)
        require(re.search(rb'(?m)^-- Host: [^\r\n]+ +Database: salfanet_radius\r?$', os.pread(fd, 1024, 0)))
        return start_unit(work, dump, match[1].decode(), tables, digest(triggers))


def start_unit(work, dump, sha, tables, trigger_sha):
    global STEP
    STEP = 'PACKAGE'
    package(Path(__file__).resolve().parents[1], Path(work))
    STEP = 'ISOLATION'
    cmd = ['/usr/bin/systemd-run', '--pipe', '--wait', '--collect', '--quiet',
           '-p', 'DynamicUser=yes', '-p', 'User=' + Path(work).name.replace('_', '-'),
           '-p', 'PrivateDevices=yes', '-p', 'PrivateNetwork=yes', '-p', 'PrivateTmp=yes',
           '-p', 'ProtectHome=yes', '-p', 'ProtectSystem=strict', '-p', 'InaccessiblePaths=-/run/mysqld',
           '-p', 'NoNewPrivileges=yes', '-p', 'UMask=0077', '-p', 'LimitCORE=0', '-p', 'RuntimeMaxSec=600',
           '/usr/bin/python3', '-IB', work + '/lab.py', '--isolated', sha,
           str(tables), trigger_sha]
    result = subprocess.run(cmd, stdin=dump, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                            cwd='/', env=ENV, timeout=630)
    if result.returncode and re.fullmatch(rb'HOLD=[A-Z_]+\n', result.stdout):
        print(result.stdout.decode().strip())
        return 1
    require(result.returncode == 0 and result.stdout == b'REHEARSAL_OK\n')
    print('REHEARSAL_OK')
    return 0


def execute(args, **opts):
    return subprocess.run(args, check=True, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                          timeout=120, **opts).stdout


def verify_base(sql, history, tables, triggers):
    actual = sql("SELECT migration_name,checksum,IF(finished_at IS NULL,0,1),"
                 "DATE_FORMAT(started_at,'%Y%m%d%H%i%s.%f') FROM _prisma_migrations "
                 "WHERE rolled_back_at IS NULL ORDER BY started_at LIMIT 41").decode().splitlines()
    require(len(actual) == 40)
    times = {}
    for row in actual:
        name, value, done, started = row.split('\t')
        require(name in history and history[name] == value and done == '1' and
                re.fullmatch(r'\d{14}\.\d{6}', started))
        times[name] = started
    require([times[name] for name in list(history)[:40]] == sorted(times.values()))
    require(int(sql("SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() "
                    "AND TABLE_TYPE='BASE TABLE'")) == tables)
    require(digest(sql(TRIGGERS)) == triggers)
    require(sql('SELECT EXISTS(SELECT 1 FROM radacct WHERE acctstoptime IS NULL)') == b'0\n')
    require(sql("SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() "
                "AND TABLE_NAME IN ('router_connections','router_provisions')") == b'0\n')
    require(sql("SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() "
                "AND TABLE_NAME='remote_sites' AND COLUMN_NAME='lanPrefix'") == b'0\n')


def snapshot(sql, expanded=False):
    rows = sql('CHECKSUM TABLE ' + ','.join('`' + name + '`' for name in CHECK) + ' EXTENDED').splitlines()
    require(len(rows) == len(CHECK) and all(row.split(b'\t')[-1].isdigit() for row in rows))
    sites = sql('SELECT * FROM remote_sites ORDER BY id').splitlines()
    if expanded:
        require(all(row.endswith(b'\tNULL') for row in sites))
        sites = [row[:-5] for row in sites]
    return [row.split(b'\t')[-1] for row in rows], digest(b'\n'.join(sites)), digest(sql(TRIGGERS))


def rehearse(tmp, bundle, backup, tables, triggers):
    global STEP
    require(os.geteuid() != 0)
    raw = checked(bundle / 'manifest')
    require(digest(raw) == PIN)
    history = json.loads(raw)
    STEP = 'INIT'
    user = pwd.getpwuid(os.getuid()).pw_name
    data = '--datadir=' + str(tmp / 'data')
    sock = '--socket=' + str(tmp / 'm.sock')
    execute(['mariadb-install-db', '--no-defaults', data, '--auth-root-authentication-method=socket',
             '--auth-root-socket-user=' + user, '--skip-test-db'], stdin=subprocess.DEVNULL)
    server = subprocess.Popen(['mariadbd', '--no-defaults', data, sock, '--skip-networking',
                               '--event-scheduler=OFF', '--local-infile=0', '--secure-file-priv=' + str(tmp),
                               '--innodb-buffer-pool-size=64M', '--pid-file=' + str(tmp / 'pid')],
                              stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    client = ['mariadb', '--no-defaults', '--protocol=socket', sock, '--user=' + user,
              '--skip-reconnect', '--batch', '--skip-column-names', '--binary-mode']
    try:
        STEP = 'SOCKET'
        for _ in range(120):
            require(server.poll() is None)
            if (tmp / 'm.sock').is_socket():
                try:
                    probe = execute(client + ['-e', 'SELECT @@socket,@@skip_networking'], stdin=subprocess.DEVNULL)
                    require(probe == (str(tmp / 'm.sock') + '\t1\n').encode())
                    break
                except subprocess.CalledProcessError:
                    pass
            time.sleep(0.25)
        else:
            raise ValueError()

        def restore(name):
            execute(client + ['-e', 'CREATE DATABASE ' + name], stdin=subprocess.DEVNULL)
            with backup.open('rb') as source:
                execute(client + [name], stdin=source)
            return lambda statement: execute(client + [name, '-e', statement], stdin=subprocess.DEVNULL)

        STEP = 'RESTORE'
        sql = restore('salfanet_radius')
        STEP = 'HISTORY'
        verify_base(sql, history, tables, triggers)
        STEP = 'RECORDS'
        before = snapshot(sql)
        STEP = 'ROUTER_DDL'
        for n, name in enumerate(list(history)[40:]):
            ddl = checked(bundle / f'{n}.sql')
            require(digest(ddl) == history[name])
            execute(client + ['salfanet_radius'], input=ddl)
        require(sql('SELECT COUNT(*) FROM router_connections UNION ALL SELECT COUNT(*) FROM router_provisions')
                == b'0\n0\n')
        require(sql("SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() "
                    "AND TABLE_NAME='remote_sites' AND COLUMN_NAME='lanPrefix' AND IS_NULLABLE='YES' "
                    "AND COLUMN_TYPE='varchar(18)'") == b'1\n')
        STEP = 'PRESERVATION'
        require(snapshot(sql, expanded=True) == before)
        # Rebuild the old state in a second empty database. Never issue reverse DDL.
        STEP = 'LAB_ROLLBACK'
        previous = restore('hr40_recovery')
        verify_base(previous, history, tables, triggers)
        require(snapshot(previous) == before)
    finally:
        if server.poll() is None:
            server.terminate()
            try:
                server.wait(timeout=30)
            except subprocess.TimeoutExpired:
                server.kill()
                server.wait()


def isolated(stream, sha, tables, triggers):
    global STEP
    require(os.geteuid() != 0)
    STEP = 'BACKUP'
    with tempfile.TemporaryDirectory(dir='/var/tmp', prefix='hr40-') as name:
        tmp = Path(name)
        backup = tmp / 'dump'
        require(shutil.disk_usage(tmp).free > 268435456 + 6 * os.fstat(stream.fileno()).st_size)
        with backup.open('xb') as out:
            shutil.copyfileobj(stream, out)
        with backup.open('rb') as data:
            require(hashlib.file_digest(data, 'sha256').hexdigest() == sha)
        rehearse(tmp, Path(__file__).parent, backup, tables, triggers)
    print('REHEARSAL_OK')
    return 0


def main():
    os.umask(0o077)
    try:
        if len(sys.argv) == 2:
            return launch(Path(sys.argv[1]))
        if len(sys.argv) == 5 and sys.argv[1] == '--isolated':
            require(Path(__file__).name == 'lab.py' and os.environ.get('INVOCATION_ID'))
            return isolated(sys.stdin.buffer, sys.argv[2], int(sys.argv[3]), sys.argv[4])
        raise ValueError()
    except (ValueError, KeyError, OSError, RuntimeError, subprocess.SubprocessError):
        print('HOLD=' + STEP)
        return 1


if __name__ == '__main__':
    sys.exit(main())

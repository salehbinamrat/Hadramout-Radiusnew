"""Rehearse the exact Phase 52 upgrade, a partial failure and an independent restore.
CI uses Prisma in the disposable Debian runtime. Local SQL mode never certifies Prisma.
"""
import importlib.util
import json
import os
from pathlib import Path
import pwd
import re
import secrets
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[2]
BASE = 'ac22c2d4978f88701c34fdebd6c5bf59f0dc26ec'
BROKEN = '20261227000100_radius_evidence'
PENDING = [BROKEN, '20261227000200_map_defaults', '20261227000300_preserve_radacct_closure', '20261227000400_radacct_receipt', '20261229000100_router_connections', '20261229000200_site_prefix']
MARK = 'hr_lab_interrupted'
SPEC = importlib.util.spec_from_file_location('restore', Path(__file__).with_name('database-restore.py'))
db = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(db)
require = db.require


def git(*args):
    return subprocess.check_output(['git', *args], cwd=ROOT, text=True).strip()


def guard(local, sha):
    require(Path.cwd() == ROOT, 'run from repository root')
    if local:
        # Never accept a TCP endpoint, server credentials, a shared directory or an existing DB name.
        sock = Path(sys.argv[2]).resolve(strict=True)
        uid = os.geteuid()
        require(uid != 0 and sock.is_socket() and sock.is_relative_to('/tmp') and
                sock.stat().st_uid == sock.parent.stat().st_uid == uid and
                sock.parent.stat().st_mode & 0o077 == 0, 'private local lab required')
        db.CLIENT[:] = ['--no-defaults', '--protocol=socket', '--socket=' + str(sock),
                        '--user=' + pwd.getpwuid(uid).pw_name, '--default-character-set=utf8mb4']
        require(db.query('information_schema', 'SELECT @@skip_networking,@@datadir') ==
                ['1\t' + str(sock.parent) + '/'], 'not a disposable socket-only instance')
    else:
        require(os.geteuid() == 0 and os.getenv('GITHUB_ACTIONS') == 'true' and
                os.getenv('GITHUB_REPOSITORY') == 'salehbinamrat/Hadramout-Radiusnew' and
                os.getenv('GITHUB_SHA') == sha and Path(os.environ['GITHUB_WORKSPACE']).resolve() == ROOT and
                Path('/etc/debian_version').exists() and not Path('/var/www/salfanet-radius').exists() and
                Path('/proc/1/comm').read_text().strip() != 'systemd' and
                os.getenv('DATABASE_URL') == 'mysql://fixture:fixture@127.0.0.1:3306/hadramout_runtime',
                'hosted Debian runtime required')
        db.CLIENT.append('--socket=/run/mysqld/mysqld.sock')


def prisma(database, *args, expected=None):
    env = dict(os.environ, DATABASE_URL='mysql://fixture:fixture@127.0.0.1:3306/' + database)
    run = subprocess.run(['pnpm','--filter','@salfanet/backend','exec','prisma',*args],
                         env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=120)
    if expected:
        require(run.returncode and expected in run.stdout, 'expected Prisma failure missing')
    else:
        require(run.returncode == 0, 'Prisma failed: ' + ' '.join(args[:2]))


def history(database, mode):
    rows = db.query(database, """
        SELECT migration_name,checksum,IF(finished_at IS NULL,0,1),DATE_FORMAT(started_at,'%Y%m%d%H%i%s.%f')
        FROM _prisma_migrations WHERE rolled_back_at IS NULL ORDER BY started_at
    """)
    db.execute(['node','deploy/check-migration-history.mjs',mode], '\n'.join(rows).encode())


def apply(database, folder, local, names, broken=False):
    if not local:
        prisma(database, 'migrate', 'deploy', '--schema', str(folder/'schema.prisma'),
               expected=b'P3018' if broken else None)
        if broken:
            require(db.query(database, f"""SELECT COUNT(*) FROM _prisma_migrations
                WHERE migration_name='{BROKEN}' AND finished_at IS NULL AND rolled_back_at IS NULL
                AND logs LIKE '%{MARK}%'""") == ['1'], 'wrong failed migration')
            prisma(database, 'migrate', 'deploy', expected=b'P3009')
        else:
            history(database, '24.0.9' if len(names)==36 else 'complete')
        return
    for name in names:
        sql = (folder/'migrations'/name/'migration.sql').read_bytes()
        result = subprocess.run(['mariadb',*db.CLIENT,database], input=sql, capture_output=True)
        if broken and name == BROKEN:
            require(result.returncode and MARK.encode() in result.stderr, 'injection did not fire')
            return
        require(result.returncode == 0, 'SQL migration failed: ' + name)


def business_rows(database):
    rows = db.execute(['mariadb-dump',*db.CLIENT,'--no-create-info','--compact','--skip-triggers',
                       '--skip-extended-insert','--skip-no-autocommit','--single-transaction','--hex-blob',
                       '--ignore-table='+database+'._prisma_migrations',database])
    require(rows.count(b'INSERT INTO ')>=16,'fixture export incomplete')
    # Migration 40 appends one nullable field. Compare every original field
    # byte for byte and require no invented receipt on historical rows.
    if db.query(database, "SHOW COLUMNS FROM radacct LIKE 'receivedAt'"):
        require(db.query(database, 'SELECT COUNT(*) FROM radacct WHERE receivedAt IS NOT NULL') == ['0'],
                'invented accounting receipt')
        rows = re.sub(rb'^(INSERT INTO `radacct` VALUES .*),NULL\);$', rb'\1);', rows, flags=re.M)
    return sorted(rows.splitlines())


def rehearse(tmp, local):
    sha = git('rev-parse','HEAD')
    guard(local,sha)
    inputs = ['scripts/phase5a','backend/prisma/schema.prisma','backend/prisma/migrations',
              'deploy/check-migration-history.mjs','deploy/migrations-v24.json']
    require(not git('status','--porcelain','--untracked-files=normal','--',*inputs),'modified lab inputs')
    subprocess.run(['git','merge-base','--is-ancestor',BASE,sha],check=True)
    db.execute(['node','deploy/check-migration-history.mjs','files'])
    current = ROOT/'backend/prisma'
    old = tmp/'base/backend/prisma'
    (tmp/'base').mkdir()
    archive = db.execute(['git','archive',BASE,'backend/prisma/schema.prisma','backend/prisma/migrations'])
    db.execute(['tar','-xf','-','-C',str(tmp/'base')],archive)
    files = sorted((old/'migrations').glob('*/migration.sql'))
    names = [f.parent.name for f in files]
    require(len(files)==36 and all(f.read_bytes()==(current/f.relative_to(old)).read_bytes() for f in files),
            'historical migrations changed')
    require(sorted(f.parent.name for f in (current/'migrations').glob('*/migration.sql')) ==
            names+PENDING, 'unreviewed migration chain')
    fail_dir = tmp/'interruption'
    shutil.copytree(current/'migrations',fail_dir/'migrations')
    shutil.copyfile(current/'schema.prisma',fail_dir/'schema.prisma')
    with (fail_dir/'migrations'/BROKEN/'migration.sql').open('a') as file:
        file.write(f"\nSIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='{MARK}';\n")
    # Allocate new databases. No drops, overwrites, migration resolutions or imported user data.
    prefix = 'phase_upgrade_' + secrets.token_hex(4) + '_'
    seed,failed,restored = [prefix+key for key in ('seed','failed','restored')]
    for name in (seed,failed,restored):
        db.query('information_schema', f'CREATE DATABASE {name} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci')
        if not local:
            db.query('information_schema',f"GRANT ALL ON {name}.* TO 'fixture'@'127.0.0.1'")
    apply(seed,old,local,names)
    db.query(seed,Path(__file__).with_name('database-fixtures.sql').read_text())
    db.query(seed,"INSERT INTO map_settings(id,defaultLat,defaultLon,updatedAt) VALUES ('saved',0,0,NOW(3))")
    sample = db.sample(seed)
    require(sample == ['4000','P5-001\tPAID\t3000\t3000\t3000','P5-002\tPENDING\t1200\t0\t0',
                       'P5-TEST-A\tWAITING\t125\t150','P5-TEST-B\tEXPIRED\t125\t150',
                       '1\t3600\tp5-lab\t4294967303\t8589934599'], 'invalid baseline balances')
    before,structure = business_rows(seed),db.structure(seed)
    backup = db.execute(['mariadb-dump',*db.CLIENT,'--single-transaction','--triggers',
                         '--skip-add-drop-table','--hex-blob',seed])
    require(backup and not re.search(rb'^(USE |(DROP|CREATE|ALTER) DATABASE )',backup,re.M|re.I),
            'unexpected backup target')
    def recover(target):
        db.execute(['mariadb',*db.CLIENT,target],backup)
        require(db.structure(target)==structure and business_rows(target)==before,'baseline restore mismatch')
        if not local:
            history(target,'24.0.9')
    recover(failed)
    apply(failed,fail_dir,local,PENDING,True)
    require(db.query(failed,"SHOW TABLES LIKE 'radius_attempts'")==['radius_attempts'] and
            business_rows(failed)==before,'partial DDL or business rows not as expected')
    recover(restored)
    for target in (seed,restored):
        apply(target,current,local,PENDING)
        if not local:
            prisma(target,'migrate','status')
            prisma(target,'migrate','diff','--from-schema-datasource','prisma/schema.prisma',
                   '--to-schema-datamodel','prisma/schema.prisma','--exit-code')
        require(db.sample(target)==sample and business_rows(target)==before,'balance or row drift')
        db.query(target, """
            UPDATE radacct SET acctupdatetime=acctstoptime+INTERVAL 2 SECOND,
              acctinterval=5,acctterminatecause='Late-Stop' WHERE acctuniqueid='p5-unique'
        """)
        require(business_rows(target)==before,'late packet altered closed accounting evidence')
        require(db.query(target,"SELECT COUNT(*) FROM map_settings WHERE id='saved' AND defaultLat=0 AND defaultLon=0")==['1'],
                'overwritten coordinates')
        db.query(target,"INSERT INTO map_settings(id,updatedAt) VALUES ('fresh',NOW(3))")
        require(db.query(target,"SELECT COUNT(*) FROM map_settings WHERE id='fresh' AND defaultLat=14.5425 AND defaultLon=49.1242")==['1'],
                'incorrect defaults')
    require(db.structure(restored)==db.structure(seed),'recovered structure differs')
    print(json.dumps({
        'base': BASE, 'sha': sha, 'mode': 'sql-only' if local else 'prisma', 'migrations': [36, 42],
        'preserved': True, 'partialFailureVerified': True, 'prismaRetryBlocked': None if local else True,
        'restored': True, 'fixtureRows': sum(line.startswith(b'INSERT INTO ') for line in before),
    }))


if __name__=='__main__':
    if sys.argv[1:]!=['--hosted'] and not (len(sys.argv)==3 and sys.argv[1]=='--local-sql'):
        raise SystemExit('Use --hosted or --local-sql /tmp/.../lab.sock')
    os.umask(0o077)
    with tempfile.TemporaryDirectory(prefix='hr-upgrade-') as directory:
        rehearse(Path(directory),sys.argv[1]=='--local-sql')

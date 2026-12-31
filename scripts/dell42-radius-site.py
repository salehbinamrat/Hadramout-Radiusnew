"""Apply only the two observed, identical Dell site files under the signed installer."""
from contextlib import ExitStack, contextmanager
import fcntl
import hashlib
import json
import os
from pathlib import Path
import pwd
import signal
import stat
import subprocess
import sys
import tempfile
import time

OLD = '47738f04473ae00767a685a98ca8c9ddff62ff9b4c1227acca06fa01bac6666a'
NEW = 'a197d47dbc6f0c23f3519dd3c963693203ccfec56cdb57dd3231026e77ad2283'
SITES = ('sites-available', 'sites-enabled')
BASE = Path('/etc/freeradius/3.0')
PRIVATE = Path('/var/lib/hadramout-update/private')
LOG = Path('/var/log/freeradius/radius.log')


def digest(data):
    return hashlib.sha256(data).hexdigest()


def require(condition, code):
    if not condition:
        raise ValueError(code)


@contextmanager
def directory(path, uid):
    # Walk every component without following symlinks, even in daemon-owned directories.
    fd = os.open('/', os.O_DIRECTORY)
    try:
        for name in path.parts[1:]:
            parent = fd
            fd = os.open(name, os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent)
            os.close(parent)
            info = os.fstat(fd)
            require(info.st_uid in (0, uid) and not info.st_mode & 0o022, 'directory')
        yield fd
    finally:
        os.close(fd)


def read_site(folder, uid, gid):
    fd = os.open('default', os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=folder)
    with os.fdopen(fd, 'rb') as stream:
        info = os.fstat(fd)
        require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and
                (info.st_uid, info.st_gid, stat.S_IMODE(info.st_mode)) == (uid, gid, 0o640), 'metadata')
        data = stream.read(65537)
        require(digest(data) in (OLD, NEW), 'unknown-site')
        require(os.path.samestat(info, os.stat('default', dir_fd=folder, follow_symlinks=False)), 'identity')
        return data, info


def persist(path, data):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
        tmp.write(data)
        tmp.flush()
        os.fsync(tmp.fileno())
    os.replace(tmp.name, path)
    with directory(path.parent, 0) as fd:
        os.fsync(fd)


def active_pid():
    pid = int(subprocess.check_output(['/usr/bin/systemctl', 'show', '-p', 'MainPID',
                                       '--value', 'freeradius.service'], timeout=10))
    require(pid > 1 and os.path.samefile(f'/proc/{pid}/exe', '/usr/sbin/freeradius'), 'service')
    subprocess.run(['/usr/bin/systemctl', 'is-active', '--quiet', 'freeradius.service'], check=True, timeout=10)
    return pid


def validate(uid, gid):
    subprocess.run(['/usr/sbin/freeradius', '-XC'], user=uid, group=gid,
                   extra_groups=os.getgrouplist('freerad', gid), cwd='/', check=True, timeout=25,
                   stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def reload_site(uid, gid):
    validate(uid, gid)
    pid = active_pid()
    # Debian's reload sends HUP. Bind it to this process, with no shell or
    # arbitrary unit, and require fresh evidence from the running daemon.
    with ExitStack() as stack:
        handle = os.pidfd_open(pid)
        stack.callback(os.close, handle)
        require(active_pid() == pid, 'service')
        with directory(LOG.parent, uid) as directory_fd:
            fd = os.open(LOG.name, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW, dir_fd=directory_fd)
        log = stack.enter_context(os.fdopen(fd, 'rb'))
        require(stat.S_ISREG(os.fstat(fd).st_mode), 'log')
        log.seek(0, os.SEEK_END)
        signal.pidfd_send_signal(handle, signal.SIGHUP)
        limit = time.monotonic() + 15
        buffer = b''
        while time.monotonic() < limit:
            buffer = (buffer + log.read(65536))[-131072:]
            if b'HUP - Re-reading configuration files' in buffer:
                after = buffer.split(b'HUP - Re-reading configuration files', 1)[1]
                if b'Loaded virtual server default\n' in after:
                    require(active_pid() == pid, 'service')
                    return
            time.sleep(0.25)
        raise ValueError('reload-unverified')


def transact(backup, target, candidate, uid, gid, check_only=False):
    require(digest(candidate) == NEW, 'candidate')
    record = backup / 'radius-state.json'
    original = backup / 'radius-default.before'
    with ExitStack() as stack:
        folders = [stack.enter_context(directory(BASE / name, uid)) for name in SITES]

        def snapshot():
            results = []
            for folder, name in zip(folders, SITES):
                with directory(BASE / name, uid) as current:
                    require(os.path.samestat(os.fstat(folder), os.fstat(current)), 'directory-changed')
                results.append(read_site(folder, uid, gid))
            return results

        def save(phase):
            persist(record, json.dumps({'target': target, 'phase': phase, 'old': OLD, 'new': NEW}).encode())

        def deploy(data, order):
            # Wait out the daemon's HUP debounce, and create fresh second-level mtimes.
            time.sleep(3.1)
            with tempfile.TemporaryDirectory(dir='/etc', prefix='.hadramout-site-') as staging:
                with directory(Path(staging), 0) as temp:
                    for index in order:
                        folder = folders[index]
                        _, before = snapshot()[index]
                        fd = os.open('site', os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600, dir_fd=temp)
                        with os.fdopen(fd, 'wb') as stream:
                            stream.write(data)
                            stream.flush()
                            os.fchown(fd, uid, gid)
                            os.fchmod(fd, 0o640)
                            require(int(os.fstat(fd).st_mtime) != int(before.st_mtime), 'mtime')
                            os.fsync(fd)
                        require(os.path.samestat(snapshot()[index][1], before), 'site-changed')
                        os.replace('site', 'default', src_dir_fd=temp, dst_dir_fd=folder)
                        os.fsync(folder)
                        os.fsync(temp)
            require(all(value == data for value, _ in snapshot()), 'installed')
            reload_site(uid, gid)
            require(all(value == data for value, _ in snapshot()), 'changed-after-reload')

        current = snapshot()
        phase = None
        if record.exists():
            state = json.loads(record.read_bytes())
            phase = state['phase']
            require(phase in ('apply', 'restore', 'done', 'restored') and
                    state == {'target': target, 'phase': phase, 'old': OLD, 'new': NEW}, 'journal')
            require(digest(original.read_bytes()) == OLD, 'backup')
        if phase in (None, 'restored'):
            require(all(digest(data) == OLD for data, _ in current), 'unexpected-initial')
        if phase == 'done':
            require(all(digest(data) == NEW for data, _ in current), 'unexpected-final')
        if phase not in ('restore', 'apply'):
            active_pid()
            validate(uid, gid)
            with directory(LOG.parent, uid) as folder:
                require(stat.S_ISREG(os.stat(LOG.name, dir_fd=folder, follow_symlinks=False).st_mode), 'log')
        if check_only or phase == 'done':
            return
        if phase is None:
            persist(original, current[0][0])
        old = original.read_bytes()
        require(digest(old) == OLD, 'backup')
        if phase != 'restore':
            save('apply')
            try:
                deploy(candidate, (0, 1))
                save('done')
                return
            except Exception:
                save('restore')
        # The next invocation also resumes a cut while restoring. Never start
        # the application switch in the same invocation as a recovery.
        deploy(old, (1, 0))
        save('restored')
        raise ValueError('restored')


def main():
    require(os.geteuid() == 0 and len(sys.argv) == 3 and sys.argv[1] in ('check', 'apply', 'verify-current'), 'arguments')
    target = sys.argv[2]
    require(len(target) == 40 and all(c in '0123456789abcdef' for c in target), 'target')
    os.umask(0o077)
    account = pwd.getpwnam('freerad')
    backup = PRIVATE / ('dell42-install-' + target)
    site = Path(__file__).resolve().parents[1] / 'backend/freeradius-config/sites-enabled/default'
    with directory(backup, 0) as fd:
        require(stat.S_IMODE(os.fstat(fd).st_mode) == 0o700, 'private')
    if sys.argv[1] == 'apply':
        require((PRIVATE / 'dell42-install.pending').read_text() == target + '\n', 'pending')
    lock = os.open('/run/hadramout-nas.lock', os.O_WRONLY | os.O_CREAT | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600)
    with os.fdopen(lock, 'wb') as stream:
        require(stat.S_ISREG(os.fstat(stream.fileno()).st_mode) and os.fstat(lock).st_uid == 0, 'lock')
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        require(not Path('/run/hadramout-nas.pending').exists(), 'nas-pending')
        if sys.argv[1] == 'verify-current':
            require(digest(site.read_bytes()) == NEW, 'source')
            for name in SITES:
                with directory(BASE / name, account.pw_uid) as folder:
                    data, _ = read_site(folder, account.pw_uid, account.pw_gid)
                    require(digest(data) == NEW, 'current')
            validate(account.pw_uid, account.pw_gid)
            active_pid()
            return
        transact(backup, target, site.read_bytes(), account.pw_uid, account.pw_gid, sys.argv[1] == 'check')


if __name__ == '__main__':
    try:
        main()
    except Exception as exc:
        # Do not emit parser output, credentials, log contents or input paths.
        reason = str(exc) if type(exc) is ValueError and str(exc).replace('-', '').isalpha() else type(exc).__name__
        print('MAINTENANCE_RADIUS_HOLD=' + reason, file=sys.stderr)
        sys.exit(1)
    print('MAINTENANCE_RADIUS_OK')

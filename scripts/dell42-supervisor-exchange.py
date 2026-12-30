#!/usr/bin/env python3
"""Root-only filesystem transaction, invoked by the signed maintenance installer.

The two inventories distinguish interruption before and after renameat2. No app,
SQL, certificate, network or service operation is performed here.
"""
import ctypes
import hashlib
import json
import os
from pathlib import Path
import shutil
import stat
import sys


def inventory(folder):
    folder_stat = folder.lstat()
    if not stat.S_ISDIR(folder_stat.st_mode) or folder_stat.st_uid != 0 or folder_stat.st_mode & 0o022:
        raise ValueError('unsafe directory')
    result = {}
    for path in sorted(folder.rglob('*')):
        st = path.lstat()
        if st.st_uid != 0 or st.st_gid != 0 or st.st_mode & 0o022:
            raise ValueError('unsafe ownership')
        relative = str(path.relative_to(folder))
        if stat.S_ISDIR(st.st_mode):
            result[relative] = ['dir', stat.S_IMODE(st.st_mode)]
        elif stat.S_ISREG(st.st_mode) and st.st_nlink == 1:
            result[relative] = ['file', stat.S_IMODE(st.st_mode), hashlib.sha256(path.read_bytes()).hexdigest()]
        else:
            raise ValueError('unsafe entry')
    return result


def persist(path, value):
    temporary = path.with_name(path.name + '.tmp')
    # This directory is root-private and the only writer holds the worker lock.
    if temporary.is_symlink():
        raise ValueError('unsafe temporary file')
    with open(temporary, 'w', encoding='utf8') as stream:
        os.chmod(temporary, 0o600)
        json.dump(value, stream, sort_keys=True)
        stream.flush()
        os.fsync(stream.fileno())
    os.replace(temporary, path)
    fd = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def exchange(live, staged):
    libc = ctypes.CDLL(None, use_errno=True)
    rename = libc.renameat2
    rename.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
    rename.restype = ctypes.c_int
    if rename(-100, os.fsencode(live), -100, os.fsencode(staged), 2):
        raise OSError(ctypes.get_errno(), 'atomic exchange unavailable')
    fd = os.open(live.parent, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def apply(root, target, live, previous, backup):
    """Idempotent even if the process ends immediately after directory exchange."""
    journal = backup / 'exchange.json'
    if not journal.exists():
        # A crash during preparation leaves only a root-private staging directory;
        # the live library is untouched until the durable inventories exist.
        before = inventory(live)
        if previous.exists():
            inventory(previous)
            shutil.rmtree(previous)
        shutil.copytree(live, previous)
        updates = [(root / 'frontend/vps-install/safe-update' / name, 0o755)
                   for name in ('worker.sh', 'request.sh', 'db-backup-verify.sh', 'host-readiness.sh')]
        updates += [(root / 'deploy' / name, 0o644)
                    for name in ('check-migration-history.mjs', 'migrations-v24.json')]
        updates += [(root / 'scripts' / name, 0o644)
                    for name in ('dell42-maintenance-permit.mjs', 'dell42-permit-state.mjs', 'verify-dell42-maintenance.mjs')]
        for source, mode in updates:
            destination = previous / source.name
            if destination.is_symlink():
                raise ValueError('unsafe destination')
            destination.write_bytes(source.read_bytes())
            os.chmod(destination, mode)
        after = inventory(previous)
        if before == after:
            raise ValueError('no transition')
        os.sync()
        persist(journal, {'target': target, 'before': before, 'after': after})
    st = journal.lstat()
    if not stat.S_ISREG(st.st_mode) or st.st_uid != 0 or stat.S_IMODE(st.st_mode) != 0o600:
        raise ValueError('unsafe journal')
    state = json.loads(journal.read_text())
    if set(state) != {'target', 'before', 'after'} or state['target'] != target:
        raise ValueError('wrong journal')
    current, other = inventory(live), inventory(previous)
    if current == state['before'] and other == state['after']:
        exchange(live, previous)
    elif current != state['after'] or other != state['before']:
        raise ValueError('unexpected library contents')
    if inventory(live) != state['after'] or inventory(previous) != state['before']:
        raise ValueError('exchange verification failed')


if __name__ == '__main__':
    try:
        if os.geteuid() != 0 or len(sys.argv) != 3:
            raise ValueError('root entry point only')
        root, target = Path(sys.argv[1]), sys.argv[2]
        if len(target) != 40 or any(c not in '0123456789abcdef' for c in target):
            raise ValueError('invalid target')
        apply(root, target, Path('/usr/local/lib/hadramout-update'),
              Path('/usr/local/lib/.hadramout-update-before-' + target),
              Path('/var/lib/hadramout-update/private/dell42-install-' + target))
        print('MAINTENANCE_SUPERVISOR_READY')
    except Exception:
        print('MAINTENANCE_SUPERVISOR_HOLD', file=sys.stderr)
        sys.exit(1)

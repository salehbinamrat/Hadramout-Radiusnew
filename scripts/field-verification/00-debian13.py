#!/usr/bin/python3
"""Offline inventory for the Debian 13 lab. Run as an ordinary user with -I -B.

No installer, checkout, environment file, database, router or network input.
A clean inventory never authorizes installation, upgrade or release.
"""
import json
import os
from pathlib import Path
import platform
import shutil
import subprocess
import sys

TOOLS = ('git', 'openssl', 'sudo', 'ip', 'ss', 'sshd', 'ufw', 'iptables', 'ip6tables')
SYSTEM_PATH = '/usr/sbin:/usr/bin:/sbin:/bin'
MARKERS = (
    '/var/www/salfanet-radius', '/var/data/salfanet', '/etc/hadramout-update',
    '/var/lib/hadramout-update', '/etc/systemd/system/pm2-salfanet.service',
    '/var/lib/mysql', '/etc/freeradius',
)


def installation_state(paths):
    """A dangling link, partial install or unreadable parent is not an empty host."""
    state = 'no-known-markers'
    for path in paths:
        try:
            Path(path).lstat()
        except FileNotFoundError:
            continue
        except OSError:
            state = 'unknown'
        else:
            return 'existing-or-partial'
    return state


def clock_state():
    # Local D-Bus only. Do not inherit a caller's bus address or emit diagnostics.
    try:
        result = subprocess.run(
            ['/usr/bin/timedatectl', 'show', '--property=NTPSynchronized', '--value'],
            env={'PATH': SYSTEM_PATH, 'LC_ALL': 'C'}, timeout=5, check=True,
            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
        )
    except (OSError, subprocess.SubprocessError):
        return 'unknown'
    return {b'yes': 'synced', b'no': 'unsynced'}.get(result.stdout.strip(), 'unknown')


def inventory(os_info, systemd, clock, layout, missing, machine, free):
    issues = []
    debian13 = os_info.get('ID') == 'debian' and os_info.get('VERSION_ID') == '13'
    if not debian13:
        issues.append('check-debian13')
    if not systemd:
        issues.append('check-systemd')
    if clock != 'synced':
        issues.append('check-clock')
    if layout != 'no-known-markers':
        issues.append('review-existing-host')
    if missing:
        issues.append('check-tools')
    if free is None or free <= 0:
        issues.append('check-space')
    # The capacity needed depends on the data, backups and build. No invented minimum.
    return {
        'schema': 'radiusnew-debian13-lab/v1', 'release': 'HOLD',
        'status': 'REVIEW' if issues else 'INVENTORY_ONLY',
        'debian13': debian13, 'systemd': systemd, 'clock': clock, 'layout': layout,
        'architecture': machine if machine in ('x86_64', 'aarch64', 'armv7l', 'i686') else 'other',
        'varFreeMiB': free, 'missingTools': missing, 'issues': issues,
    }


def collect():
    try:
        info = platform.freedesktop_os_release()
    except (OSError, ValueError, AttributeError):
        info = {}
    try:
        systemd = (Path('/proc/1/comm').read_bytes().strip() == b'systemd'
                   and Path('/run/systemd/system').is_dir())
    except OSError:
        systemd = False
    try:
        free = shutil.disk_usage('/var').free // (1024 ** 2)
    except OSError:
        free = None
    missing = [name for name in TOOLS if not shutil.which(name, path=SYSTEM_PATH)]
    return inventory(info, systemd, clock_state() if systemd else 'unknown',
                     installation_state(MARKERS), missing, os.uname().machine, free)


if __name__ == '__main__':
    if len(sys.argv) != 1:
        sys.exit('Usage: /usr/bin/python3 -I -B 00-debian13.py')
    report = collect()
    print(json.dumps(report, indent=2))
    sys.exit(1 if report['issues'] else 0)

#!/usr/bin/python3 -IB
"""Run only from an independently verified root-owned bundle. No auto-install."""
import fcntl
import hashlib
import hmac
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import subprocess
import sys

STATE = Path('/var/lib/hadramout-links')
PRIVATE = STATE / 'dual'
UNIT = Path('/etc/systemd/system')
EXEC = Path('/usr/local/sbin/hadramout-managed-link')
POLICY = Path('/etc/sudoers.d/hadramout-managed-link')
LIB = Path('/usr/local/lib/hadramout-links/hr_gateway.py')
SOURCE = Path(__file__).with_name('managed.py')
HOST_FILES = ('/etc/ipsec.conf', '/etc/ipsec.secrets', '/etc/xl2tpd/xl2tpd.conf', '/etc/ppp/chap-secrets')
LIB_SHA = '88d00fc3a6825729694c06a6af7c062b5f24187186fdcd7b2f3bc68c81762adf'


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def run(*args, **kw):
    result = subprocess.run(args, capture_output=True, text=True, timeout=30, **kw)
    require(result.returncode == 0, 'TOOL')
    return result.stdout.strip()


def trusted(path, secret=False):
    st = path.stat()
    require(not path.is_symlink() and path.is_file() and st.st_nlink == 1 and st.st_uid == 0
            and not st.st_mode & (0o077 if secret else 0o022), 'FILE_METADATA')
    return hashlib.sha256(path.read_bytes()).hexdigest()


def inspect(role):
    require(role in ('gateway', 'dell-host'), 'ROLE')
    require(STATE.is_dir() and not STATE.is_symlink() and STATE.stat().st_uid == 0
            and not STATE.stat().st_mode & 0o077, 'STATE')
    other = 'dell-host' if role == 'gateway' else 'gateway'
    require(not os.path.lexists(STATE / other), 'ROLE')
    require(trusted(LIB) == LIB_SHA, 'LIBRARY')
    facts = {'role': role, 'marker': trusted(STATE/role, True), 'agent': trusted(SOURCE),
             'installer': trusted(Path(__file__))}
    for tool in ('ip', 'wg', 'python3', 'nft', 'systemctl', 'systemd-analyze'):
        require(shutil.which(tool), 'TOOLS')
    if role == 'gateway':
        for tool in ('ipsec', 'xl2tpd', 'pppd'):
            require(shutil.which(tool), 'STARTER_STACK_REQUIRED')
        for name in HOST_FILES:
            facts[name] = trusted(Path(name), name.endswith('secrets'))
        for svc in ('strongswan', 'strongswan-starter', 'xl2tpd'):
            status = run('systemctl', 'show', svc, '-p', 'ActiveState', '-p', 'UnitFileState', '-p', 'LoadState')
            facts[svc] = status
            require('ActiveState=inactive' in status and ('LoadState=not-found' in status or
                    'UnitFileState=disabled' in status or 'UnitFileState=masked' in status), 'COMPETING_UNIT')
        require(not any(re.fullmatch(r'ppp\d+', p.name) for p in Path('/sys/class/net').iterdir()), 'PPP_BUSY')
        require(not run('ip', 'xfrm', 'policy', 'list'), 'EXISTING_XFRM')
        require(not run('ss', '-Hlun', 'sport = :500 or sport = :4500 or sport = :1701 or sport = :48962'), 'PORT_BUSY')
        require('table inet hr_l2tp' not in run('nft', 'list', 'tables'), 'TABLE_BUSY')
        facts['firewall'] = hashlib.sha256(run('nft', '-s', 'list', 'ruleset').encode()).hexdigest()
        require(run('systemctl', 'is-active', 'hadramout-gateway') == 'active', 'ANCHOR')
        require(Path('/proc/sys/net/ipv4/ip_forward').read_text().strip() == '1', 'FORWARD_DISABLED')
    else:
        run('id', '-u', 'salfanet')
        run('visudo', '-cf', '/etc/sudoers')
    for path in [EXEC, POLICY, PRIVATE, STATE/'dual-ppp', STATE/'dual-firewall', STATE/'dual-seen']:
        require(not os.path.lexists(path), 'PREVIOUS_INSTALL')
    for name in units(role):
        require('LoadState=not-found' in run('systemctl', 'show', name, '-p', 'LoadState'), 'UNIT_EXISTS')
    # Never print host file contents, standalone hashes of secrets or rulesets.
    return hashlib.sha256(json.dumps(facts, sort_keys=True).encode()).hexdigest()


def units(role):
    def service(after, command, extra='', once=False):
        return f"""[Unit]
Description=Hadramout managed PPP transport
After=network-online.target nftables.service {after}
Requires={after}
Wants=network-online.target
[Service]
Type={'oneshot' if once else 'simple'}
RemainAfterExit={'yes' if once else 'no'}
UMask=0077
LimitCORE=0
ProtectHome=yes
PrivateTmp=yes
StandardOutput=null
StandardError=null
ExecStart={command}
{extra}
[Install]
WantedBy=multi-user.target
"""
    if role == 'dell-host':
        return {'hr-dual-restore.service': service('hadramout-links.service', f'{EXEC} restore', once=True)}
    return {
        'hr-dual-guard.service': service('hadramout-gateway.service', f'{EXEC} guard', once=True),
        'hr-ike.service': service('hr-dual-guard.service', f'{shutil.which("ipsec")} start --nofork',
            f'BindReadOnlyPaths={PRIVATE}/ipsec.conf:/etc/ipsec.conf {PRIVATE}/ipsec.secrets:/etc/ipsec.secrets'),
        'hr-lns.service': service('hr-ike.service hr-dual-guard.service',
            f'{shutil.which("xl2tpd")} -D -c {PRIVATE}/xl2tpd.conf -C /run/hr-lns/control -p /run/hr-lns/pid',
            f'RuntimeDirectory=hr-lns\nBindReadOnlyPaths={PRIVATE}/ppp:/etc/ppp'),
        'hr-dual-agent.service': service('hr-lns.service hr-dual-guard.service', f'{EXEC} serve',
            f'ProtectSystem=strict\nReadWritePaths={STATE}\nNoNewPrivileges=yes\nRestart=on-failure'),
    }


def settings(hub):
    return {
        'ipsec.conf': """config setup
    uniqueids=no
    charondebug="ike -1, knl -1, cfg -1, net -1, enc -1"
conn hr-l2tp
    type=transport
    keyexchange=ikev1
    authby=secret
    reqid=24261
    ike=aes256-sha256-modp2048,aes128-sha256-modp2048!
    esp=aes256-sha256,aes128-sha256!
    left=%defaultroute
    leftprotoport=17/1701
    right=%any
    rightprotoport=17/%any
    dpdaction=clear
    dpddelay=30s
    auto=add
""",
        'ipsec.secrets': '%any : PSK "'+secrets.token_hex(32)+'"\n',
        'xl2tpd.conf': f"""[global]
port = 1701
[lns default]
assign ip = no
local ip = {hub}
require authentication = yes
refuse pap = yes
name = hr-lns
pppoptfile = /etc/ppp/options
ppp debug = no
""",
        'ppp/options': """name hr-lns
auth
require-mschap-v2
refuse-eap
refuse-pap
refuse-chap
refuse-mschap
nodefaultroute
noipv6
noccp
nolog
mtu 1360
mru 1360
lcp-echo-interval 15
lcp-echo-failure 4
""",
        'ppp/chap-secrets': '',
        **{'ppp/ip-'+op: f'#!/bin/sh\nexec {EXEC} {op} "$@"\n' for op in ('up','down')}
    }


def create(path, content, mode=0o600):
    with open(path, 'xb') as out:
        out.write(content)
        out.flush()
        os.fsync(out.fileno())
        os.fchmod(out.fileno(), mode)


def stage(role, approved):
    # Never restart/start services or modify stock files or existing units.
    require(hmac.compare_digest(inspect(role), approved), 'PREVIEW_CHANGED')
    files = units(role)
    PRIVATE.mkdir(mode=0o700)
    create(EXEC, SOURCE.read_bytes(), 0o755)
    if role == 'gateway':
        import ipaddress
        hub = str(ipaddress.IPv4Address(json.loads((STATE / 'gateway').read_bytes())['hub']))
        (PRIVATE/'ppp').mkdir(mode=0o700)
        for name, value in settings(hub).items():
            create(PRIVATE/name, value.encode(), 0o700 if name.startswith('ppp/ip-') else 0o600)
    else:
        policy = ('salfanet ALL=(root) NOPASSWD: '+str(EXEC)+' ""\n').encode()
        create(PRIVATE/'sudoers', policy, 0o440)
        run('visudo', '-cf', str(PRIVATE/'sudoers'))
        create(POLICY, policy, 0o440)
    for name, content in files.items():
        create(UNIT/name, content.encode(), 0o644)
    run('systemd-analyze', 'verify', *(str(UNIT/name) for name in files))
    print('STAGED_INACTIVE')


if __name__ == '__main__':
    os.umask(0o077)
    os.environ.clear()
    os.environ.update(PATH='/usr/sbin:/usr/bin:/sbin:/bin', LC_ALL='C')
    try:
        require(os.geteuid() == 0 and len(sys.argv) in (3, 4), 'USAGE')
        with open('/run/hadramout-links-install.lock', 'a') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            mode, role = sys.argv[1:3]
            if mode == 'preview':
                print(role, 'REVIEW', inspect(role))
            else:
                require(mode == 'stage' and len(sys.argv)==4, 'USAGE')
                stage(role, sys.argv[3])
    except Exception as exc:
        print('HOLD', str(exc) if type(exc) is ValueError and re.fullmatch('[A-Z_]+', str(exc)) else 'INSPECT')
        sys.exit(1)

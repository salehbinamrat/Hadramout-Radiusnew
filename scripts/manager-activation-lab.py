"""One isolated run of the network-manager HTTPS lab. No production defaults."""
import argparse
import os
from pathlib import Path
import pwd
import signal
import subprocess
import tempfile

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('--hold', action='store_true', help='Keep the two disposable accounts available on loopback for up to one hour')
args = parser.parse_args()
if os.geteuid() == 0 or os.getenv('V24_DISPOSABLE_DB') != 'yes' or os.getenv('DATABASE_URL'):
    parser.error('Unprivileged disposable lab with no database URL required')
base = Path(__file__).resolve().parent.parent
keys = ('PATH', 'HOME', 'LANG', 'LAB_ROOT', 'FR_TEMPLATE', 'CHROMIUM_PATH',
        'V24_DISPOSABLE_DB', 'MANAGER_LAB_EVIDENCE', 'TSX_DISABLE_CACHE')
env = {k: os.environ[k] for k in keys if k in os.environ}
# mariadb-install-db uses USER for the second socket-only administration account.
env['USER'] = env['LOGNAME'] = pwd.getpwuid(os.geteuid()).pw_name
if not env.get('FR_TEMPLATE') or not env.get('CHROMIUM_PATH'):
    parser.error('Supply a lab FreeRADIUS template and installed Chromium')
os.umask(0o077)
with tempfile.TemporaryDirectory(dir=os.environ.get('LAB_TMPDIR'), prefix='hr-manager-') as root:
    env.update(LAB_SCENARIO='manager-activation', LAB_TMPDIR=root, TMPDIR=root,
               MANAGER_LAB_HOLD='yes' if args.hold else 'no')
    # Keep temporary keys, DB and browser profile outside the worktree.
    with subprocess.Popen(['bash', 'scripts/central-failover.lab.sh'], cwd=base,
                          env=env, start_new_session=True, text=True,
                          stdout=subprocess.PIPE, stderr=subprocess.STDOUT) as child:
        def stop(*_):
            raise KeyboardInterrupt

        signal.signal(signal.SIGTERM, stop)
        signal.signal(signal.SIGALRM, stop)
        signal.alarm(3900 if args.hold else 300)
        try:
            for line in child.stdout:
                if line.startswith(('PASS ', 'FAIL ', 'ACTIVE ', 'migrated', 'configured')):
                    print(line.rstrip(), flush=True)
            result = child.wait()
        except KeyboardInterrupt:
            # Terminate only this run, including the private database and browser.
            if child.poll() is None:
                os.killpg(child.pid, signal.SIGTERM)
                try:
                    child.wait(timeout=15)
                except subprocess.TimeoutExpired:
                    os.killpg(child.pid, signal.SIGKILL)
            result = 130
        finally:
            signal.alarm(0)
        if result:
            raise SystemExit(f'Isolated activation stopped ({result}). Verify lab prerequisites and test assertions.')

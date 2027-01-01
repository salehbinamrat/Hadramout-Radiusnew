"""Additional project database suites, preserving each suite's exact loopback guards.
Run from repository root in the same unprivileged disposable lab as central-failover.
No changes to the repository's installer, database names or production services.
"""
import os
from pathlib import Path
import subprocess
import sys
import tempfile

suites = {
    'admin-assignment': 'phase_radsql',
    'invoice-retention': 'phase1_inv',
    'audit-finance': 'phase4_reconcile',
    'import-stock': 'phase_voucher_import',
    'antenna-access': 'phase_antenna_access',
    'antenna-retention': 'phase_antenna_retention',
    'voucher-pdf': 'phase2_print',
    'voucher-access': 'phase2_print',
    'payment-receipts': 'phase5b_b02',
    'dashboard-financials': 'phase4_m23',
    'laporan': 'phase3_reports',
    'session-scope': 'phase5b_b09',
    'pppoe-session-sync': 'phase3_sessions',
    'voucher-export': 'phase3_export',
    'collector-selection': 'phase2_collect',
    'collector-receipt-mariadb': 'phase1_receipts',
    'collector-retirement': 'phase_retirement',
    'agent-stock': 'phase4_stock',
}
if os.environ.get('V24_DISPOSABLE_DB') != 'yes' or os.geteuid() == 0 or os.environ.get('DATABASE_URL'):
    sys.exit('Local disposable lab required')
name, = sys.argv[1:]
schema = suites[name]
source = Path('scripts/central-failover.lab.sh').read_text()
marker = '  devices) "${runNode[@]}" --test tests/antenna-starlink.lab.cjs; exit ;;'
if source.count(marker) != 1:
    sys.exit('Check current lab entry point')
# Keep socket, random password, empty-port preflight and process ownership checks.
source = source.replace('phase_radsql', schema).replace('33953', '3306')
suffix = ".lab.ts" if name in ("collector-receipt-mariadb","invoice-retention") else ".lab.cjs"
source = source.replace(marker, '  extra) export TEST_DATABASE_URL="$DATABASE_URL"; "${runNode[@]}" --test tests/'+name+suffix+'; exit ;;')
with tempfile.TemporaryDirectory(dir=os.environ['LAB_TMPDIR'], prefix='isolated-') as temp:
    result = subprocess.run(['bash', '-c', source], env={**os.environ, 'LAB_SCENARIO':'extra', 'LAB_TMPDIR':temp})
    sys.exit(result.returncode)

#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PASS=0
FAIL=0

pass() { echo "[PASS] $1"; PASS=$((PASS+1)); }
fail() { echo "[FAIL] $1"; FAIL=$((FAIL+1)); }

# 1. Zero child_process shell exec() across the 8 hardened backend files
EXEC_TARGETS=(
  "backend/src/lib/olt/snmp.ts"
  "backend/src/lib/olt/telnet.ts"
  "backend/src/app/api/freeradius/start/route.ts"
  "backend/src/app/api/freeradius/stop/route.ts"
  "backend/src/app/api/freeradius/status/route.ts"
  "backend/src/app/api/cron/route.ts"
  "backend/src/app/api/dashboard/stats/route.ts"
  "backend/src/app/api/admin/apk/trigger/route.ts"
)
BAD_EXEC=0
for rel in "${EXEC_TARGETS[@]}"; do
  if grep -qE "import[^;]*\bexec\b[^F]" "$ROOT_DIR/$rel" || grep -q "execAsync(" "$ROOT_DIR/$rel"; then
    fail "$rel still uses shell exec()"
    BAD_EXEC=$((BAD_EXEC+1))
  fi
done
if [ "$BAD_EXEC" -eq 0 ]; then
  pass "All 8 backend files converted from shell exec() to argv-only execFile()"
fi

# 2. OLT SNMP validates host/OID/community before invoking snmpget/snmpwalk
if grep -q "validateSnmpInputs" "$ROOT_DIR/backend/src/lib/olt/snmp.ts" && grep -q "execFileAsync" "$ROOT_DIR/backend/src/lib/olt/snmp.ts"; then
  pass "OLT SNMP validates host/OID/community and uses execFileAsync"
else
  fail "OLT SNMP missing validation or execFileAsync"
fi

# 3. OLT Telnet escapes credentials, validates host, writes 0o600 temp script, runs expect via execFileAsync
if grep -q "assertSafeTelnetTarget" "$ROOT_DIR/backend/src/lib/olt/telnet.ts" && grep -q "mode: 0o600" "$ROOT_DIR/backend/src/lib/olt/telnet.ts" && grep -q "execFileAsync('expect'" "$ROOT_DIR/backend/src/lib/olt/telnet.ts"; then
  pass "OLT Telnet hardened (escaped creds, 0o600 script, argv-only expect)"
else
  fail "OLT Telnet hardening incomplete"
fi

# 4. Zero catch (x: any) across all 488 backend API routes
CATCH_ANY_COUNT=$(python3 - "$ROOT_DIR" <<'PY'
import glob, os, re, sys
root = sys.argv[1]
hits = 0
for p in glob.glob(os.path.join(root, "backend/src/app/api/**/route.ts"), recursive=True):
    with open(p, "r", encoding="utf-8", errors="ignore") as f:
        if re.search(r"catch\s*\(\s*\w+\s*:\s*any\s*\)", f.read()):
            hits += 1
print(hits)
PY
)
if [ "$CATCH_ANY_COUNT" -eq 0 ]; then
  pass "Zero catch (x: any) across all backend API routes"
else
  fail "Found $CATCH_ANY_COUNT API routes still using catch (x: any)"
fi

# 5. Zero legacy Indonesian strings in frontend/src/app
INDO_COUNT=$(python3 - "$ROOT_DIR" <<'PY'
import os, re, sys
root = sys.argv[1]
hits = 0
for dp, _, fns in os.walk(os.path.join(root, "frontend/src/app")):
    for fn in fns:
        if fn.endswith((".tsx", ".ts")):
            with open(os.path.join(dp, fn), "r", encoding="utf-8", errors="ignore") as f:
                if re.search(r"\b(Berhasil|Gagal|Pelanggan|Tagihan|Keuangan|Pembayaran|Pengaturan)\b", f.read()):
                    hits += 1
print(hits)
PY
)
if [ "$INDO_COUNT" -eq 0 ]; then
  pass "Zero legacy Indonesian strings remaining in frontend/src/app"
else
  fail "Found $INDO_COUNT frontend files with legacy Indonesian strings"
fi

# 6. Legacy Indonesian payment routes remain disabled (410 Gone)
if grep -q "status: 410" "$ROOT_DIR/backend/src/app/api/payment/duitku-methods/route.ts" && grep -q "status: 410" "$ROOT_DIR/backend/src/app/api/payment-gateway/qris-mandiri/route.ts"; then
  pass "Legacy Indonesian payment gateways (Duitku, QRIS Mandiri) remain disabled (410 Gone)"
else
  fail "Legacy Indonesian payment routes not returning 410 Gone"
fi

echo "=== Phase 52 Gate Summary: PASS=$PASS FAIL=$FAIL ==="
[ "$FAIL" -eq 0 ]

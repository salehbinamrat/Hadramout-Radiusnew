#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

echo "=== Phase 40: FreeRADIUS & NAS Routers Hardening Gate ==="

# 1. Verify mods-enabled/sql & mods-enabled/rest match mods-available 100%
diff -q backend/freeradius-config/mods-available/sql backend/freeradius-config/mods-enabled/sql >/dev/null \
  || { echo "[FAIL] mods-enabled/sql drifted from mods-available/sql"; exit 1; }
diff -q backend/freeradius-config/mods-available/rest backend/freeradius-config/mods-enabled/rest >/dev/null \
  || { echo "[FAIL] mods-enabled/rest drifted from mods-available/rest"; exit 1; }
echo "[PASS] mods-enabled/{sql,rest} 100% synchronized with mods-available"

# 2. Verify 64-bit Gigawords, uniqueSessionId, timeouts, and urlquote in rest module
for f in backend/freeradius-config/mods-available/rest backend/freeradius-config/mods-enabled/rest; do
  grep -q 'inputGigawords' "$f" || { echo "[FAIL] Missing inputGigawords in $f"; exit 1; }
  grep -q 'outputGigawords' "$f" || { echo "[FAIL] Missing outputGigawords in $f"; exit 1; }
  grep -q 'uniqueSessionId' "$f" || { echo "[FAIL] Missing uniqueSessionId in $f"; exit 1; }
  grep -q 'connect_timeout = 4' "$f" || { echo "[FAIL] Missing connect_timeout in $f"; exit 1; }
  [[ $(grep -c '^[[:space:]]*data = ' "$f") == 3 ]]
  [[ $(grep -F '%{urlquote:%{User-Name}}' "$f" | grep -c 'traceVersion') == 3 ]] || {
    echo "[FAIL] Each v1 hook must encode the username in $f"; exit 1;
  }
  for hook in authorize post-auth accounting; do
    grep -Fq 'decodeURIComponent(body.username)' "backend/src/app/api/radius/$hook/route.ts" || exit 1
  done
done
echo "[PASS] FreeRADIUS rest module has 64-bit Gigawords, timeouts, and urlquote escaping"

# 3. Verify internal-only.ts opt-in timing-safe RADIUS_REST_SECRET
grep -q 'timingSafeEqual' backend/src/server/middleware/internal-only.ts \
  || { echo "[FAIL] internal-only.ts missing timingSafeEqual"; exit 1; }
grep -q 'RADIUS_REST_SECRET' backend/src/server/middleware/internal-only.ts \
  || { echo "[FAIL] internal-only.ts missing RADIUS_REST_SECRET support"; exit 1; }
echo "[PASS] internal-only.ts supports timing-safe opt-in RADIUS_REST_SECRET"

# 4. Verify config/save & config/read path hardening and external tmpdir rollback backup
grep -q 'os.tmpdir()' backend/src/app/api/freeradius/config/save/route.ts \
  || { echo "[FAIL] config/save/route.ts must store rollback backup in os.tmpdir()"; exit 1; }
grep -q 'execFile' backend/src/app/api/freeradius/config/save/route.ts \
  || { echo "[FAIL] config/save/route.ts must use execFile for freeradius -C"; exit 1; }
grep -q 'realpath' backend/src/app/api/freeradius/config/save/route.ts \
  || { echo "[FAIL] config/save/route.ts missing realpath containment check"; exit 1; }
grep -q 'realpath' backend/src/app/api/freeradius/config/read/route.ts \
  || { echo "[FAIL] config/read/route.ts missing realpath containment check"; exit 1; }
grep -q 'no-store' backend/src/app/api/freeradius/config/read/route.ts \
  || { echo "[FAIL] config/read/route.ts missing Cache-Control: no-store"; exit 1; }
echo "[PASS] config/save & config/read hardened against traversal and .bak pollution"

# 5. Verify test-gateway uses execFile + isIPv4 (no shell exec)
grep -q 'execFile' backend/src/app/api/network/routers/test-gateway/route.ts \
  || { echo "[FAIL] test-gateway/route.ts must use execFile"; exit 1; }
grep -q 'isIPv4' backend/src/app/api/network/routers/test-gateway/route.ts \
  || { echo "[FAIL] test-gateway/route.ts must validate with net.isIPv4"; exit 1; }
! grep -q "execAsync" backend/src/app/api/network/routers/test-gateway/route.ts \
  || { echo "[FAIL] test-gateway/route.ts must not use shell execAsync"; exit 1; }
echo "[PASS] test-gateway/route.ts uses execFile + net.isIPv4"

# 6. Verify connection-status Mojibake fix & CoA bounded concurrency
! grep -q $'\xef\xbf\xbd' backend/src/app/api/radius/connection-status/route.ts \
  || { echo "[FAIL] Mojibake replacement character still present in connection-status/route.ts"; exit 1; }
grep -q 'COA_SYNC_CONCURRENCY' backend/src/app/api/radius/coa/route.ts \
  || { echo "[FAIL] coa/route.ts missing bounded concurrency for sync-profile"; exit 1; }
echo "[PASS] connection-status UTF-8 clean & CoA sync-profile bounded concurrency verified"

echo "[PASS] Phase 40 FreeRADIUS & NAS Routers Hardening Gate PASSED"

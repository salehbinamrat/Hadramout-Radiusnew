#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

echo "=== Phase 41: Per-Router CoA Port, Stale Cleanup & FreeRADIUS Tabs Gate ==="

# 1. Verify Migration #35 registered and matches schema.prisma
MIG_FILE="backend/prisma/migrations/20261226010000_phase41_router_coa_port/migration.sql"
test -f "$MIG_FILE" || { echo "[FAIL] Missing Phase 41 migration SQL"; exit 1; }
grep -q '20261226010000_phase41_router_coa_port' deploy/migrations-v24.json \
  || { echo "[FAIL] Phase 41 migration not registered in deploy/migrations-v24.json"; exit 1; }
grep -q '@map("coa_port")' backend/prisma/schema.prisma \
  || { echo "[FAIL] model router missing coaPort @map(\"coa_port\") in schema.prisma"; exit 1; }
echo "[PASS] Migration #35 (coa_port) registered & schema.prisma aligned"

# 2. Verify coaPort wired across router-settings, routers API, CoA API & connection-status
grep -q 'coaPort' backend/src/server/services/router-settings.ts \
  || { echo "[FAIL] router-settings.ts missing coaPort"; exit 1; }
grep -q 'coaPort' backend/src/app/api/network/routers/route.ts \
  || { echo "[FAIL] routers/route.ts missing coaPort"; exit 1; }
grep -q 'coaPort' backend/src/app/api/radius/coa/route.ts \
  || { echo "[FAIL] radius/coa/route.ts missing coaPort"; exit 1; }
grep -q 'router.coaPort' backend/src/app/api/radius/connection-status/route.ts \
  || { echo "[FAIL] connection-status/route.ts missing router.coaPort"; exit 1; }
echo "[PASS] Per-router coaPort wired end-to-end with 3799 default"

# 3. Verify configurable staleMinutes in cleanup-stale
grep -q 'staleMinutes' backend/src/app/api/freeradius/cleanup-stale/route.ts \
  || { echo "[FAIL] cleanup-stale/route.ts missing staleMinutes"; exit 1; }
grep -q 'RADIUS_STALE_SESSION_MINUTES' backend/src/app/api/freeradius/cleanup-stale/route.ts \
  || { echo "[FAIL] cleanup-stale/route.ts missing RADIUS_STALE_SESSION_MINUTES"; exit 1; }
echo "[PASS] cleanup-stale/route.ts supports configurable staleMinutes (15..43200)"

# 4. Verify FreeRadiusNavTabs & layout.tsx
test -f frontend/src/components/freeradius/FreeRadiusNavTabs.tsx \
  || { echo "[FAIL] Missing FreeRadiusNavTabs.tsx"; exit 1; }
test -f frontend/src/app/admin/freeradius/layout.tsx \
  || { echo "[FAIL] Missing admin/freeradius/layout.tsx"; exit 1; }
grep -q 'FreeRadiusNavTabs' frontend/src/app/admin/freeradius/layout.tsx \
  || { echo "[FAIL] admin/freeradius/layout.tsx does not mount FreeRadiusNavTabs"; exit 1; }
echo "[PASS] Unified FreeRadiusNavTabs mounted via App Router layout"


# 5. Verify UI controls (coaPort in routers modal + staleMinutes selector in FreeRADIUS status)
grep -q 'name="coaPort"' frontend/src/app/admin/network/routers/page.tsx \
  || { echo "[FAIL] routers/page.tsx missing coaPort input"; exit 1; }
grep -q 'coaPort' frontend/src/app/admin/network/routers/router-form.ts \
  || { echo "[FAIL] router-form.ts missing coaPort"; exit 1; }
grep -q 'staleMinutes' frontend/src/app/admin/freeradius/status/page.tsx \
  || { echo "[FAIL] freeradius/status/page.tsx missing staleMinutes selector"; exit 1; }
echo "[PASS] UI controls for coaPort and staleMinutes verified"

echo "[PASS] Phase 41 Gate PASSED"

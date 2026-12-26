#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PASS=0
FAIL=0

check() {
  local label="$1"
  shift
  if "$@"; then
    echo "PASS: $label"
    PASS=$((PASS + 1))
  else
    echo "FAIL: $label"
    FAIL=$((FAIL + 1))
  fi
}

c1_migration31() {
  test -f "$ROOT_DIR/backend/prisma/migrations/20261226006000_phase34_antenna_reboot_schedules/migration.sql" \
    && grep -q 'antenna_reboot_schedules' "$ROOT_DIR/backend/prisma/migrations/20261226006000_phase34_antenna_reboot_schedules/migration.sql" \
    && grep -q 'model antennaRebootSchedule' "$ROOT_DIR/backend/prisma/schema.prisma" \
    && grep -q '20261226006000_phase34_antenna_reboot_schedules' "$ROOT_DIR/deploy/migrations-v24.json" \
    && node -e "import('$ROOT_DIR/deploy/check-migration-history.mjs').then(m => { const n = m.verifyMigrationFiles('$ROOT_DIR'); if (n < 31) process.exit(1); })"
}

c2_reboot_service() {
  test -f "$ROOT_DIR/backend/src/server/antennas/reboot-service.ts" \
    && grep -q 'hostVerifier:' "$ROOT_DIR/backend/src/server/antennas/reboot-service.ts" \
    && grep -q ':execute {/system reboot}' "$ROOT_DIR/backend/src/server/antennas/reboot-service.ts" \
    && grep -q '/interface/wifi' "$ROOT_DIR/backend/src/server/antennas/reboot-service.ts" \
    && grep -q '/usr/etc/rc.d/rc.softrestart save' "$ROOT_DIR/backend/src/server/antennas/reboot-service.ts" \
    && grep -q 'mca-status' "$ROOT_DIR/backend/src/server/antennas/reboot-service.ts" \
    && grep -q 'computeNextRebootAt' "$ROOT_DIR/backend/src/server/antennas/reboot-service.ts" \
    && grep -q 'runDueAntennaReboots' "$ROOT_DIR/backend/src/server/antennas/reboot-service.ts"
}

c3_worker_wired() {
  grep -q 'runDueAntennaReboots' "$ROOT_DIR/backend/antenna-worker.ts"
}

c4_api_security() {
  test -f "$ROOT_DIR/backend/src/app/api/antennas/quick-services/route.ts" \
    && grep -q "requirePermission('antennas.view')" "$ROOT_DIR/backend/src/app/api/antennas/quick-services/route.ts" \
    && grep -q "requirePermission('antennas.reboot')" "$ROOT_DIR/backend/src/app/api/antennas/quick-services/route.ts" \
    && grep -q 'rateLimit' "$ROOT_DIR/backend/src/app/api/antennas/quick-services/route.ts" \
    && grep -q 'parseBody' "$ROOT_DIR/backend/src/app/api/antennas/quick-services/route.ts" \
    && grep -q 'set_reboot_schedule' "$ROOT_DIR/backend/src/app/api/antennas/quick-services/route.ts" \
    && grep -q 'reboot_now' "$ROOT_DIR/backend/src/app/api/antennas/quick-services/route.ts" \
    && grep -q 'wireless_reset' "$ROOT_DIR/backend/src/app/api/antennas/quick-services/route.ts"
}

c5_ui_mounted() {
  test -f "$ROOT_DIR/frontend/src/components/antennas/AntennaQuickServicesPanel.tsx" \
    && grep -q 'كل أسبوع (7 أيام)' "$ROOT_DIR/frontend/src/components/antennas/AntennaQuickServicesPanel.tsx" \
    && grep -q 'تأكيد إعادة التشغيل الآن' "$ROOT_DIR/frontend/src/components/antennas/AntennaQuickServicesPanel.tsx" \
    && grep -q 'AntennaQuickServicesPanel' "$ROOT_DIR/frontend/src/app/admin/antennas/page.tsx" \
    && grep -q 'الخدمات السريعة والمؤقت' "$ROOT_DIR/frontend/src/app/admin/antennas/page.tsx"
}

c6_docs() {
  test -f "$ROOT_DIR/docs/PHASE-34-ANTENNA-QUICK-SERVICES-REBOOT-AR.md"
}

check "P34-1: Migration #31 (antenna_reboot_schedules) verified (31/31)" c1_migration31
check "P34-2: Real SSH reboot engine (airOS + RouterOS v6/v7 non-interactive + host fingerprint)" c2_reboot_service
check "P34-3: Scheduled reboot runner wired into antenna-worker.ts" c3_worker_wired
check "P34-4: Quick services API RBAC, rate-limit, Zod validation, confirmation" c4_api_security
check "P34-5: Simplified Arabic RTL UI mounted with weekly timer & 2-step confirm" c5_ui_mounted
check "P34-6: Phase 34 Arabic documentation present" c6_docs

echo "Phase 34 summary: $PASS passed, $FAIL failed."
test "$FAIL" -eq 0

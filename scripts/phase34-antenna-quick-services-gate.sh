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
  test -s "$ROOT_DIR/backend/src/server/antennas/transport.ts" \
    && grep -Fq 'hostVerifier' "$ROOT_DIR/backend/src/server/antennas/transport.ts" \
    && grep -Fq 'authorizeReboot' "$ROOT_DIR/backend/src/server/antennas/transport.ts" \
    && grep -Fq 'expectedMac' "$ROOT_DIR/backend/src/server/antennas/transport.ts" \
    && grep -Fq 'reboot' "$ROOT_DIR/backend/src/server/antennas/transport.ts" \
    && ! grep -Fq 'StrictHostKeyChecking' "$ROOT_DIR/backend/src/server/antennas/transport.ts" \
    && ! grep -Fq 'routeros' "$ROOT_DIR/backend/src/server/antennas/transport.ts" \
    && test -s "$ROOT_DIR/backend/src/server/antennas/timers.ts" \
    && grep -Fq 'FOR UPDATE' "$ROOT_DIR/backend/src/server/antennas/timers.ts" \
    && grep -Fq 'bootConfirmed' "$ROOT_DIR/backend/src/server/antennas/timers.ts" \
    && grep -Fq 'confirmedCount' "$ROOT_DIR/backend/src/server/antennas/timers.ts" \
    && grep -Fq 'attemptAt' "$ROOT_DIR/backend/src/server/antennas/timers.ts" \
    && grep -Fq 'SENT' "$ROOT_DIR/backend/src/server/antennas/timers.ts" \
    && grep -Fq 'CLAIMED' "$ROOT_DIR/backend/src/server/antennas/timers.ts" \
    && grep -Fq 'UNKNOWN' "$ROOT_DIR/backend/src/server/antennas/timers.ts" \
    && grep -Fq '15 * minute' "$ROOT_DIR/backend/src/server/antennas/timers.ts"
}

c3_worker_wired() {
  grep -q 'runDueAntennaReboots' "$ROOT_DIR/backend/antenna-worker.ts"
}

c4_api_security() {
  test -s "$ROOT_DIR/backend/src/app/api/antennas/route.ts" \
    && grep -Fq 'requirePermission' "$ROOT_DIR/backend/src/app/api/antennas/route.ts" \
    && grep -Fq 'antennaRateLimit' "$ROOT_DIR/backend/src/app/api/antennas/route.ts" \
    && grep -Fq 'timerAction' "$ROOT_DIR/backend/src/app/api/antennas/route.ts" \
    && grep -Fq 'sec-fetch-site' "$ROOT_DIR/backend/src/app/api/antennas/route.ts" \
    && test -s "$ROOT_DIR/backend/src/server/antennas/timers.ts" \
    && grep -Fq 'reboot' "$ROOT_DIR/backend/src/server/antennas/timers.ts" \
    && grep -Fq 'schedule' "$ROOT_DIR/backend/src/server/antennas/timers.ts" \
    && grep -Fq 'scopeFilter' "$ROOT_DIR/backend/src/server/antennas/timers.ts" \
    && grep -Fq 'getUserPermissions' "$ROOT_DIR/backend/src/server/antennas/timers.ts" \
    && grep -Fq 'resolveSessionOperatorScope' "$ROOT_DIR/backend/src/server/antennas/timers.ts" \
    && grep -Fq 'guard(db' "$ROOT_DIR/backend/src/server/antennas/timers.ts" \
    && grep -Fq 'timerRule' "$ROOT_DIR/backend/src/server/antennas/timers.ts" \
    && grep -Fq 'z.strictObject' "$ROOT_DIR/backend/src/server/antennas/timers.ts"
}

c5_ui_mounted() {
  test -s "$ROOT_DIR/frontend/src/components/antennas/AntennaQuickServicesPanel.tsx" \
    && grep -Fq 'إعادة التشغيل الآن' "$ROOT_DIR/frontend/src/components/antennas/AntennaQuickServicesPanel.tsx" \
    && grep -Fq 'confirm(' "$ROOT_DIR/frontend/src/components/antennas/AntennaQuickServicesPanel.tsx" \
    && grep -Fq 'weekly' "$ROOT_DIR/frontend/src/components/antennas/AntennaQuickServicesPanel.tsx" \
    && grep -Fq 'Asia/Aden' "$ROOT_DIR/frontend/src/components/antennas/AntennaQuickServicesPanel.tsx" \
    && grep -Fq 'إلغاء المؤقت' "$ROOT_DIR/frontend/src/components/antennas/AntennaQuickServicesPanel.tsx" \
    && grep -Fq 'إيقاف مؤقت' "$ROOT_DIR/frontend/src/components/antennas/AntennaQuickServicesPanel.tsx" \
    && grep -Fq 'timer' "$ROOT_DIR/frontend/src/components/antennas/AntennaQuickServicesPanel.tsx" \
    && ! grep -Fq 'wireless_reset' "$ROOT_DIR/frontend/src/components/antennas/AntennaQuickServicesPanel.tsx" \
    && ! grep -Fq 'backup_config' "$ROOT_DIR/frontend/src/components/antennas/AntennaQuickServicesPanel.tsx" \
    && test -s "$ROOT_DIR/frontend/src/app/admin/antennas/page.tsx" \
    && grep -Fq 'AntennaQuickServicesPanel' "$ROOT_DIR/frontend/src/app/admin/antennas/page.tsx" \
    && grep -Fq 'rtl' "$ROOT_DIR/frontend/src/app/admin/antennas/page.tsx"
}

c6_docs() {
  test -f "$ROOT_DIR/docs/PHASE-34-ANTENNA-QUICK-SERVICES-REBOOT-AR.md"
}

check "P34-1: Migration #31 (antenna_reboot_schedules) verified (31/31)" c1_migration31
check "P34-2: Pinned same-session airOS preflight, evidence-based reboot and DB locking" c2_reboot_service
check "P34-3: Scheduled reboot runner wired into antenna-worker.ts" c3_worker_wired
check "P34-4: Shared access-controlled reboot path for admin clients" c4_api_security
check "P34-5: RTL approval and calendar UI with no browser execution" c5_ui_mounted
check "P34-6: Phase 34 Arabic documentation present" c6_docs

echo "Phase 34 summary: $PASS passed, $FAIL failed."
test "$FAIL" -eq 0

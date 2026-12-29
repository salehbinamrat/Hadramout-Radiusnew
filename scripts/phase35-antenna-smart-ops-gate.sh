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

c1_migration32() {
  test -f "$ROOT_DIR/backend/prisma/migrations/20261226007000_phase35_antenna_watchdog/migration.sql" \
    && grep -q 'watchdog_enabled' "$ROOT_DIR/backend/prisma/migrations/20261226007000_phase35_antenna_watchdog/migration.sql" \
    && grep -q 'last_watchdog_reboot_at' "$ROOT_DIR/backend/prisma/migrations/20261226007000_phase35_antenna_watchdog/migration.sql" \
    && grep -q 'watchdogEnabled' "$ROOT_DIR/backend/prisma/schema.prisma" \
    && grep -q '20261226007000_phase35_antenna_watchdog' "$ROOT_DIR/deploy/migrations-v24.json" \
    && node -e "import('$ROOT_DIR/deploy/check-migration-history.mjs').then(m => { const n = m.verifyMigrationFiles('$ROOT_DIR'); if (n < 32) process.exit(1); })"
}

c2_smart_engine() {
  test -s "$ROOT_DIR/backend/src/server/antennas/cards.ts" \
    && grep -Fq 'guard(' "$ROOT_DIR/backend/src/server/antennas/cards.ts" \
    && grep -Fq 'observeKey' "$ROOT_DIR/backend/src/server/antennas/cards.ts" \
    && grep -Fq 'FINGERPRINT' "$ROOT_DIR/backend/src/server/antennas/cards.ts" \
    && grep -Fq 'evidence' "$ROOT_DIR/backend/src/server/antennas/cards.ts" \
    && grep -Fq 'pingOnly' "$ROOT_DIR/backend/src/server/antennas/cards.ts" \
    && grep -Fq 'last.associated' "$ROOT_DIR/backend/src/server/antennas/cards.ts" \
    && grep -Fq 'snmpSignal' "$ROOT_DIR/backend/src/server/antennas/cards.ts" \
    && ! grep -Fq 'Math.random' "$ROOT_DIR/backend/src/server/antennas/cards.ts" \
    && test -s "$ROOT_DIR/backend/src/server/antennas/policy.ts" \
    && grep -Fq 'ANTENNA_MANAGEMENT_NETWORKS' "$ROOT_DIR/backend/src/server/antennas/policy.ts" \
    && grep -Fq 'isLocalAddress' "$ROOT_DIR/backend/src/server/antennas/policy.ts"
}

c3_worker_watchdog() {
  test -s "$ROOT_DIR/backend/antenna-worker.ts" \
    && grep -Fq 'runDueAntennaReboots' "$ROOT_DIR/backend/antenna-worker.ts" \
    && ! grep -Fq 'runAntennaWatchdogReboots' "$ROOT_DIR/backend/antenna-worker.ts" \
    && test -s "$ROOT_DIR/backend/src/server/antennas/reboot-service.ts" \
    && ! grep -Fq 'client.exec' "$ROOT_DIR/backend/src/server/antennas/reboot-service.ts" \
    && ! grep -Fq 'runAntennaWatchdogReboots' "$ROOT_DIR/backend/src/server/antennas/reboot-service.ts" \
    && ! grep -Fq 'resolveAntennaCommand' "$ROOT_DIR/backend/src/server/antennas/reboot-service.ts" \
    && test -s "$ROOT_DIR/backend/src/server/antennas/timers.ts" \
    && grep -Fq 'watchdogEnabled: false' "$ROOT_DIR/backend/src/server/antennas/timers.ts" \
    && ! grep -Fq 'wireless_reset' "$ROOT_DIR/backend/src/server/antennas/timers.ts" \
    && ! grep -Fq 'RouterOS' "$ROOT_DIR/backend/src/server/antennas/timers.ts"
}

c4_api_actions() {
  test -s "$ROOT_DIR/backend/src/app/api/antennas/route.ts" \
    && grep -Fq 'enroll' "$ROOT_DIR/backend/src/app/api/antennas/route.ts" \
    && grep -Fq 'cards' "$ROOT_DIR/backend/src/app/api/antennas/route.ts" \
    && grep -Fq 'ensure(' "$ROOT_DIR/backend/src/app/api/antennas/route.ts" \
    && grep -Fq 'getUserPermissions' "$ROOT_DIR/backend/src/app/api/antennas/route.ts" \
    && test -s "$ROOT_DIR/backend/src/app/api/technician/antennas/quick-services/route.ts" \
    && grep -Fq 'verifyTechnician' "$ROOT_DIR/backend/src/app/api/technician/antennas/quick-services/route.ts" \
    && grep -Fq 'evidence' "$ROOT_DIR/backend/src/app/api/technician/antennas/quick-services/route.ts" \
    && ! grep -Fq 'executeAntennaSshAction' "$ROOT_DIR/backend/src/app/api/technician/antennas/quick-services/route.ts" \
    && ! grep -Fq 'client.exec' "$ROOT_DIR/backend/src/app/api/technician/antennas/quick-services/route.ts" \
    && ! grep -Fq 'reboot_now' "$ROOT_DIR/backend/src/app/api/technician/antennas/quick-services/route.ts"
}

c5_ui_features() {
  test -s "$ROOT_DIR/frontend/src/components/antennas/AntennaQuickServicesPanel.tsx" \
    && grep -Fq 'اختبار الاتصال وإضافة الانتينا' "$ROOT_DIR/frontend/src/components/antennas/AntennaQuickServicesPanel.tsx" \
    && grep -Fq 'name="area"' "$ROOT_DIR/frontend/src/components/antennas/AntennaQuickServicesPanel.tsx" \
    && grep -Fq 'name="address"' "$ROOT_DIR/frontend/src/components/antennas/AntennaQuickServicesPanel.tsx" \
    && ! grep -Fq 'latitude' "$ROOT_DIR/frontend/src/components/antennas/AntennaQuickServicesPanel.tsx" \
    && ! grep -Fq 'longitude' "$ROOT_DIR/frontend/src/components/antennas/AntennaQuickServicesPanel.tsx" \
    && ! grep -Fq 'name="fingerprint"' "$ROOT_DIR/frontend/src/components/antennas/AntennaQuickServicesPanel.tsx" \
    && ! grep -Fq 'watchdogEnabled' "$ROOT_DIR/frontend/src/components/antennas/AntennaQuickServicesPanel.tsx" \
    && ! grep -Fq 'CCQ' "$ROOT_DIR/frontend/src/components/antennas/AntennaQuickServicesPanel.tsx" \
    && ! grep -Fq 'تم تنفيذ أمر إعادة التشغيل بنجاح' "$ROOT_DIR/frontend/src/components/antennas/AntennaQuickServicesPanel.tsx"
}

c6_docs() {
  test -f "$ROOT_DIR/docs/PHASE-35-ANTENNA-SMART-OPS-AR.md"
}

check "P35-1: Migration #32 (antenna watchdog columns) verified (32/32)" c1_migration32
check "P35-2: Approved management scope and genuine observations only" c2_smart_engine
check "P35-3: No automatic watchdog actions or competing reboot path" c3_worker_watchdog
check "P35-4: No unpinned quick actions or technician privilege escalation" c4_api_actions
check "P35-5: Five-field enrollment, no advanced management clutter" c5_ui_features
check "P35-6: Phase 35 Arabic documentation present" c6_docs

echo "Phase 35 summary: $PASS passed, $FAIL failed."
test "$FAIL" -eq 0

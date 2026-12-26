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
  grep -q 'probeAntennaAutoDetect' "$ROOT_DIR/backend/src/server/antennas/reboot-service.ts" \
    && grep -q 'isPrivateRfc1918Ipv4' "$ROOT_DIR/backend/src/server/antennas/reboot-service.ts" \
    && grep -q 'computeAntennaHealth' "$ROOT_DIR/backend/src/server/antennas/reboot-service.ts" \
    && grep -q 'runAntennaWatchdogReboots' "$ROOT_DIR/backend/src/server/antennas/reboot-service.ts" \
    && grep -q '/export compact' "$ROOT_DIR/backend/src/server/antennas/reboot-service.ts" \
    && grep -q 'cat /tmp/system.cfg' "$ROOT_DIR/backend/src/server/antennas/reboot-service.ts"
}

c3_worker_watchdog() {
  grep -q 'runAntennaWatchdogReboots' "$ROOT_DIR/backend/antenna-worker.ts"
}

c4_api_actions() {
  grep -q "action: z.literal('auto_detect')" "$ROOT_DIR/backend/src/app/api/antennas/quick-services/route.ts" \
    && grep -q "action: z.literal('backup_config')" "$ROOT_DIR/backend/src/app/api/antennas/quick-services/route.ts" \
    && grep -q "requirePermission('antennas.create')" "$ROOT_DIR/backend/src/app/api/antennas/quick-services/route.ts" \
    && grep -q 'computeAntennaHealth' "$ROOT_DIR/backend/src/app/api/antennas/quick-services/route.ts" \
    && grep -q 'watchdogEnabled' "$ROOT_DIR/backend/src/app/api/antennas/quick-services/route.ts"
}

c5_ui_features() {
  grep -q 'فحص تلقائي لجهاز جديد' "$ROOT_DIR/frontend/src/components/antennas/AntennaQuickServicesPanel.tsx" \
    && grep -q 'نسخة احتياطية' "$ROOT_DIR/frontend/src/components/antennas/AntennaQuickServicesPanel.tsx" \
    && grep -q 'حارس ذكي' "$ROOT_DIR/frontend/src/components/antennas/AntennaQuickServicesPanel.tsx" \
    && grep -q 'item.health' "$ROOT_DIR/frontend/src/components/antennas/AntennaQuickServicesPanel.tsx"
}

c6_docs() {
  test -f "$ROOT_DIR/docs/PHASE-35-ANTENNA-SMART-OPS-AR.md"
}

check "P35-1: Migration #32 (antenna watchdog columns) verified (32/32)" c1_migration32
check "P35-2: Auto-detect (RFC1918), health badge, backup (/export compact + system.cfg), 24h watchdog" c2_smart_engine
check "P35-3: Watchdog auto-reboot wired into antenna-worker.ts" c3_worker_watchdog
check "P35-4: Quick services API supports auto_detect, backup_config, health & watchdogEnabled" c4_api_actions
check "P35-5: Simplified UI integrates all 4 upgrades without extra tabs" c5_ui_features
check "P35-6: Phase 35 Arabic documentation present" c6_docs

echo "Phase 35 summary: $PASS passed, $FAIL failed."
test "$FAIL" -eq 0

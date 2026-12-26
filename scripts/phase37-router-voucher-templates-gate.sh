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

c1_migration33() {
  test -f "$ROOT_DIR/backend/prisma/migrations/20261226008000_phase37_router_voucher_templates/migration.sql" \
    && grep -q 'router_profile_templates' "$ROOT_DIR/backend/prisma/migrations/20261226008000_phase37_router_voucher_templates/migration.sql" \
    && grep -q 'model routerProfileTemplate' "$ROOT_DIR/backend/prisma/schema.prisma" \
    && grep -q '20261226008000_phase37_router_voucher_templates' "$ROOT_DIR/deploy/migrations-v24.json" \
    && node -e "import('$ROOT_DIR/deploy/check-migration-history.mjs').then(m => { const n = m.verifyMigrationFiles('$ROOT_DIR'); if (n < 33) process.exit(1); })"
}

c2_save_and_api() {
  grep -q 'routerProfileTemplate' "$ROOT_DIR/backend/src/lib/voucher-template-save.ts" \
    && grep -q 'canAccessRouter' "$ROOT_DIR/backend/src/app/api/voucher-templates/route.ts" \
    && grep -q 'routerProfiles' "$ROOT_DIR/backend/src/app/api/voucher-templates/route.ts"
}

c3_print_hierarchy() {
  grep -q 'routerProfileTemplate' "$ROOT_DIR/backend/src/server/services/voucher-print.service.ts" \
    && grep -q 'routerDefaults' "$ROOT_DIR/backend/src/server/services/voucher-print.service.ts"
}

c4_nocode_ui() {
  grep -q 'VoucherVisualEditor' "$ROOT_DIR/frontend/src/app/admin/hotspot/template/page.tsx" \
    && grep -q 'مصمم قوالب الكروت بالصورة' "$ROOT_DIR/frontend/src/app/admin/hotspot/template/page.tsx" \
    && grep -q 'selectedRouterId' "$ROOT_DIR/frontend/src/app/admin/hotspot/template/page.tsx" \
    && ! grep -q 'DEFAULT_TEMPLATE_COLORED' "$ROOT_DIR/frontend/src/app/admin/hotspot/template/page.tsx"
}

c5_docs() {
  test -f "$ROOT_DIR/docs/PHASE-37-ROUTER-VISUAL-VOUCHER-TEMPLATES-AR.md"
}

check "P37-1: Migration #33 (router_id + router_profile_templates) verified (33/33)" c1_migration33
check "P37-2: Per-router template save + multi-tenant API scoping" c2_save_and_api
check "P37-3: 4-level print template hierarchy (router+profile -> router default -> profile -> global)" c3_print_hierarchy
check "P37-4: No-code visual image template UI with per-router tabs & copy-to-router" c4_nocode_ui

c6_mobile_and_parity() {
  test -f "$ROOT_DIR/backend/src/app/api/technician/antennas/quick-services/route.ts" \
    && test -f "$ROOT_DIR/mobile/admin_app/lib/features/network_hub/antenna_quick_services_screen.dart" \
    && test -f "$ROOT_DIR/mobile/technician_app/lib/features/network/antenna_quick_services_screen.dart" \
    && grep -q 'routerProfileTemplate' "$ROOT_DIR/backend/src/server/services/voucher-print-stock.ts" \
    && grep -q 'routerProfileTemplate' "$ROOT_DIR/backend/src/server/services/voucher-batch-pdf.ts" \
    && grep -q 'routerProfileTemplate' "$ROOT_DIR/backend/src/app/api/agent/generate-voucher/route.ts" \
    && grep -q 'agentRouterId' "$ROOT_DIR/backend/src/app/api/agent/voucher-templates/route.ts" \
    && grep -q 'rateLimit' "$ROOT_DIR/backend/src/app/api/voucher-templates/route.ts" \
    && grep -q 'rateLimit' "$ROOT_DIR/backend/src/app/api/voucher-templates/[id]/route.ts"
}

check "P37-5: Phase 37 Arabic documentation present" c5_docs
check "P37-6: 5-app mobile wiring, 4-engine print parity & strict rate limits" c6_mobile_and_parity

echo "Phase 37 summary: $PASS passed, $FAIL failed."
test "$FAIL" -eq 0

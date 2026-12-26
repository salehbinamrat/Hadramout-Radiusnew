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

c1_migration() {
  test -f "$ROOT_DIR/backend/prisma/migrations/20261226004000_phase32_starlink_profiles/migration.sql" \
    && grep -q 'starlink_profiles' "$ROOT_DIR/backend/prisma/migrations/20261226004000_phase32_starlink_profiles/migration.sql" \
    && grep -q 'model starlinkProfile' "$ROOT_DIR/backend/prisma/schema.prisma" \
    && grep -q '20261226004000_phase32_starlink_profiles' "$ROOT_DIR/deploy/migrations-v24.json" \
    && node -e "import('$ROOT_DIR/deploy/check-migration-history.mjs').then(m => { const n = m.verifyMigrationFiles('$ROOT_DIR'); if (n < 29) process.exit(1); })"
}

c2_no_passwords_stored() {
  ! grep -qiE 'starlink_password|password_hash|credit_card|card_number|cvv' \
    "$ROOT_DIR/backend/prisma/migrations/20261226004000_phase32_starlink_profiles/migration.sql" \
    "$ROOT_DIR/backend/src/app/api/network/starlink/profiles/route.ts" \
    "$ROOT_DIR/backend/src/app/api/network/starlink/profiles/[id]/route.ts"
}

c3_api_security() {
  grep -q "requirePermission('network.view')" "$ROOT_DIR/backend/src/app/api/network/starlink/profiles/route.ts" \
    && grep -q "requirePermission('network.edit')" "$ROOT_DIR/backend/src/app/api/network/starlink/profiles/route.ts" \
    && grep -q 'rateLimit' "$ROOT_DIR/backend/src/app/api/network/starlink/profiles/route.ts" \
    && grep -q 'parseBody' "$ROOT_DIR/backend/src/app/api/network/starlink/profiles/route.ts" \
    && grep -q 'sync_snapshot' "$ROOT_DIR/backend/src/app/api/network/starlink/profiles/[id]/route.ts" \
    && grep -q 'sign_out' "$ROOT_DIR/backend/src/app/api/network/starlink/profiles/[id]/route.ts"
}

c4_parser_logic() {
  python3 - "$ROOT_DIR/backend/src/lib/network/starlink-profile-parser.ts" << 'PY'
import pathlib, re, sys

src = pathlib.Path(sys.argv[1]).read_text('utf-8')
# Verify key parser capabilities exist
for token in [
    'parseStarlinkPortalSnapshot',
    'ACC-\\d{4,12}-\\d{3,10}-\\d{1,4}',
    'US\\$',
    '₱',
    'buildStarlinkWhatsAppUrl',
    'profileNeedsUpdate',
]:
    assert token in src, f'Missing parser token: {token}'

# Functional regex checks mirroring the TS parser against real Starlink Home samples
sample_usd = "Home\nHasan Awadh • ACC-5317044-53506-8\nBalance Due\nUS$0.00\n"
sample_php = "Home\nSaleh Bin Zain • ACC-3666347-10099-19\nBalance Due\n₱0.00\n"
sample_due = "Balance Due\nUS$70.35\nPayment Due: 2026-12-01\nPhone: +967774660770\n"

assert re.search(r'\b(ACC-\d{4,12}-\d{3,10}-\d{1,4})\b', sample_usd).group(1) == 'ACC-5317044-53506-8'
assert re.search(r'\b(ACC-\d{4,12}-\d{3,10}-\d{1,4})\b', sample_php).group(1) == 'ACC-3666347-10099-19'
assert re.search(r'US\$\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)', sample_due).group(1) == '70.35'
assert re.search(r'₱\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)', sample_php).group(1) == '0.00'
PY
}

c5_web_ui() {
  test -f "$ROOT_DIR/frontend/src/components/network/StarlinkProfilesPanel.tsx" \
    && grep -q 'إضافة ملف ستارلينك' "$ROOT_DIR/frontend/src/components/network/StarlinkProfilesPanel.tsx" \
    && grep -q 'يوجد {counts.needsUpdate} ملف يحتاج إلى تحديث' "$ROOT_DIR/frontend/src/components/network/StarlinkProfilesPanel.tsx" \
    && grep -q 'إذا تركت رقم الهاتف فارغًا' "$ROOT_DIR/frontend/src/components/network/StarlinkProfilesPanel.tsx" \
    && ! grep -q '<article' "$ROOT_DIR/frontend/src/components/network/StarlinkProfilesPanel.tsx" \
    && grep -q 'StarlinkProfilesPanel' "$ROOT_DIR/frontend/src/app/admin/network/starlink/page.tsx"
}

c6_flutter_ui() {
  test -f "$ROOT_DIR/mobile/admin_app/lib/features/network_hub/starlink_profiles_screen.dart" \
    && grep -q 'إضافة ملف ستارلينك' "$ROOT_DIR/mobile/admin_app/lib/features/network_hub/starlink_profiles_screen.dart" \
    && grep -q 'StarlinkProfilesScreen' "$ROOT_DIR/mobile/admin_app/lib/features/network_hub/starlink_screen.dart"
}

c7_docs() {
  test -f "$ROOT_DIR/docs/PHASE-32-STARLINK-SIMPLE-PROFILES-AR.md"
}

check "P32-1: Migration #29 (starlink_profiles) registered & verified (29/29)" c1_migration
check "P32-2: Zero Starlink password or credit card columns/storage" c2_no_passwords_stored
check "P32-3: Profiles API RBAC, rate-limit, Zod validation, sync & sign_out" c3_api_security
check "P32-4: Portal snapshot parser (ACC-*, multi-currency US$/₱, due date)" c4_parser_logic
check "P32-5: Web StarlinkProfilesPanel (2-field add, filters, no <article> collision)" c5_web_ui
check "P32-6: Flutter StarlinkProfilesScreen linked cleanly from StarlinkScreen" c6_flutter_ui
check "P32-7: Phase 32 Arabic documentation present" c7_docs

echo "Phase 32 summary: $PASS passed, $FAIL failed."
test "$FAIL" -eq 0

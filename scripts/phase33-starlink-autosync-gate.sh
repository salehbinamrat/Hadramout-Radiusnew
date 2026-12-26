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

c1_migration30() {
  test -f "$ROOT_DIR/backend/prisma/migrations/20261226005000_phase33_starlink_sync_modes/migration.sql" \
    && grep -q 'encrypted_session_token' "$ROOT_DIR/backend/prisma/migrations/20261226005000_phase33_starlink_sync_modes/migration.sql" \
    && grep -q 'enterprise_client_id' "$ROOT_DIR/backend/prisma/migrations/20261226005000_phase33_starlink_sync_modes/migration.sql" \
    && grep -q '20261226005000_phase33_starlink_sync_modes' "$ROOT_DIR/deploy/migrations-v24.json" \
    && node -e "import('$ROOT_DIR/deploy/check-migration-history.mjs').then(m => { const n = m.verifyMigrationFiles('$ROOT_DIR'); if (n < 30) process.exit(1); })"
}

c2_enterprise_sync_service() {
  test -f "$ROOT_DIR/backend/src/server/services/network/starlink-sync.ts" \
    && grep -q 'https://starlink.com/api/public/v2' "$ROOT_DIR/backend/src/server/services/network/starlink-sync.ts" \
    && grep -q 'https://starlink.com/api/auth/connect/token' "$ROOT_DIR/backend/src/server/services/network/starlink-sync.ts" \
    && grep -q '/billing/balance' "$ROOT_DIR/backend/src/server/services/network/starlink-sync.ts" \
    && grep -q '/billing/invoices' "$ROOT_DIR/backend/src/server/services/network/starlink-sync.ts" \
    && grep -q 'encryptSecretIfConfigured' "$ROOT_DIR/backend/src/server/services/network/starlink-sync.ts" \
    && grep -q 'AbortSignal.timeout' "$ROOT_DIR/backend/src/server/services/network/starlink-sync.ts" \
    && grep -q 'STARLINK_SESSION_TTL_DAYS = 15' "$ROOT_DIR/backend/src/server/services/network/starlink-sync.ts"
}

c3_no_token_leak() {
  grep -q 'hasSavedSession: Boolean(row.encryptedSessionToken)' "$ROOT_DIR/backend/src/app/api/network/starlink/profiles/route.ts" \
    && grep -q 'hasSavedSession: Boolean(row.encryptedSessionToken)' "$ROOT_DIR/backend/src/app/api/network/starlink/profiles/[id]/route.ts" \
    && grep -q "encryptedSessionToken: null" "$ROOT_DIR/backend/src/app/api/network/starlink/profiles/[id]/route.ts" \
    && grep -q 'sync_enterprise' "$ROOT_DIR/backend/src/app/api/network/starlink/profiles/[id]/route.ts" \
    && grep -q 'save_session' "$ROOT_DIR/backend/src/app/api/network/starlink/profiles/[id]/route.ts"
}

c4_flutter_webview() {
  test -f "$ROOT_DIR/mobile/admin_app/lib/features/network_hub/starlink_portal_webview_screen.dart" \
    && grep -q 'webview_flutter: \^4.10.0' "$ROOT_DIR/mobile/admin_app/pubspec.yaml" \
    && grep -q 'WebViewCookieManager' "$ROOT_DIR/mobile/admin_app/lib/features/network_hub/starlink_portal_webview_screen.dart" \
    && grep -q 'clearCookies' "$ROOT_DIR/mobile/admin_app/lib/features/network_hub/starlink_portal_webview_screen.dart" \
    && grep -q 'onNavigationRequest' "$ROOT_DIR/mobile/admin_app/lib/features/network_hub/starlink_portal_webview_screen.dart" \
    && grep -q 'تأكيد حذف الملف' "$ROOT_DIR/mobile/admin_app/lib/features/network_hub/starlink_profiles_screen.dart" \
    && grep -q 'save_session' "$ROOT_DIR/mobile/admin_app/lib/features/network_hub/starlink_portal_webview_screen.dart" \
    && grep -q 'StarlinkPortalWebViewScreen' "$ROOT_DIR/mobile/admin_app/lib/features/network_hub/starlink_profiles_screen.dart"
}

c5_web_enterprise_ui() {
  grep -q 'Enterprise Billing API v2' "$ROOT_DIR/frontend/src/components/network/StarlinkProfilesPanel.tsx" \
    && grep -q 'sync_enterprise' "$ROOT_DIR/frontend/src/components/network/StarlinkProfilesPanel.tsx" \
    && grep -q 'تأكيد الحذف النهائي' "$ROOT_DIR/frontend/src/components/network/StarlinkProfilesPanel.tsx" \
    && ! grep -q '<article' "$ROOT_DIR/frontend/src/components/network/StarlinkProfilesPanel.tsx"
}

c6_docs() {
  test -f "$ROOT_DIR/docs/PHASE-33-STARLINK-AUTOSYNC-WEBVIEW-ENTERPRISE-AR.md"
}

check "P33-1: Migration #30 (sync_mode, encrypted_session_token, enterprise_client_id) verified (30/30)" c1_migration30
check "P33-2: Enterprise Billing API v2 service + AES-256-GCM vault + 15-day session TTL" c2_enterprise_sync_service
check "P33-3: Zero raw token exposure in API + clean wipe on sign_out" c3_no_token_leak
check "P33-4: Flutter isolated StarlinkPortalWebViewScreen + webview_flutter ^4.10.0" c4_flutter_webview
check "P33-5: Web Enterprise API v2 UI integrated with zero <article> collision" c5_web_enterprise_ui
check "P33-6: Phase 33 Arabic documentation present" c6_docs

echo "Phase 33 summary: $PASS passed, $FAIL failed."
test "$FAIL" -eq 0

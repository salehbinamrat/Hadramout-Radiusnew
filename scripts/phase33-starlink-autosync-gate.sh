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
  test -s "$ROOT_DIR/backend/src/server/services/network/starlink-sync.ts" \
    && grep -Fq 'https://starlink.com/api/public/v2' "$ROOT_DIR/backend/src/server/services/network/starlink-sync.ts" \
    && grep -Fq 'https://starlink.com/api/auth/connect/token' "$ROOT_DIR/backend/src/server/services/network/starlink-sync.ts" \
    && grep -Fq '/billing/balance' "$ROOT_DIR/backend/src/server/services/network/starlink-sync.ts" \
    && grep -Fq '/billing/invoices' "$ROOT_DIR/backend/src/server/services/network/starlink-sync.ts" \
    && grep -Fq 'isEncryptedSecret' "$ROOT_DIR/backend/src/server/services/network/starlink-sync.ts" \
    && grep -Fq 'decryptSecret' "$ROOT_DIR/backend/src/server/services/network/starlink-sync.ts" \
    && grep -Fq 'AbortSignal.timeout' "$ROOT_DIR/backend/src/server/services/network/starlink-sync.ts" \
    && grep -Fq 'accountNumber' "$ROOT_DIR/backend/src/server/services/network/starlink-sync.ts" \
    && grep -Fq 'verifiedBilling' "$ROOT_DIR/backend/src/server/services/network/starlink-sync.ts"
}

c3_no_token_leak() {
  test -s "$ROOT_DIR/backend/src/app/api/network/starlink/profiles/directory.ts" \
    && grep -Fq 'operatorId' "$ROOT_DIR/backend/src/app/api/network/starlink/profiles/directory.ts" \
    && grep -Fq 'installation' "$ROOT_DIR/backend/src/app/api/network/starlink/profiles/directory.ts" \
    && grep -Fq 'accountId_operatorId_installation' "$ROOT_DIR/backend/src/app/api/network/starlink/profiles/directory.ts" \
    && grep -Fq 'starlinkBrowser.delete' "$ROOT_DIR/backend/src/app/api/network/starlink/profiles/directory.ts" \
    && ! grep -Fq 'sessionCookie' "$ROOT_DIR/backend/src/app/api/network/starlink/profiles/directory.ts" \
    && ! grep -Fq 'rawText' "$ROOT_DIR/backend/src/app/api/network/starlink/profiles/directory.ts" \
    && ! grep -Fq 'save_session' "$ROOT_DIR/backend/src/app/api/network/starlink/profiles/directory.ts" \
    && ! grep -Fq 'portalPassword' "$ROOT_DIR/backend/src/app/api/network/starlink/profiles/directory.ts"
}

c4_flutter_webview() {
  test -s "$ROOT_DIR/mobile/admin_app/android/app/src/main/kotlin/com/salfanet/admin_app/StarlinkPortal.kt" \
    && grep -Fq 'MULTI_PROFILE' "$ROOT_DIR/mobile/admin_app/android/app/src/main/kotlin/com/salfanet/admin_app/StarlinkPortal.kt" \
    && grep -Fq 'WebViewCompat.setProfile' "$ROOT_DIR/mobile/admin_app/android/app/src/main/kotlin/com/salfanet/admin_app/StarlinkPortal.kt" \
    && grep -Fq 'ProfileStore.getInstance().deleteProfile' "$ROOT_DIR/mobile/admin_app/android/app/src/main/kotlin/com/salfanet/admin_app/StarlinkPortal.kt" \
    && ! grep -Fq 'CookieManager' "$ROOT_DIR/mobile/admin_app/android/app/src/main/kotlin/com/salfanet/admin_app/StarlinkPortal.kt" \
    && ! grep -Fq 'addJavascriptInterface' "$ROOT_DIR/mobile/admin_app/android/app/src/main/kotlin/com/salfanet/admin_app/StarlinkPortal.kt" \
    && test -s "$ROOT_DIR/mobile/admin_app/ios/Runner/AppDelegate.swift" \
    && grep -Fq 'WKWebsiteDataStore(forIdentifier:' "$ROOT_DIR/mobile/admin_app/ios/Runner/AppDelegate.swift" \
    && grep -Fq 'WKWebsiteDataStore.remove' "$ROOT_DIR/mobile/admin_app/ios/Runner/AppDelegate.swift" \
    && ! grep -Fq 'evaluateJavaScript' "$ROOT_DIR/mobile/admin_app/ios/Runner/AppDelegate.swift" \
    && test -s "$ROOT_DIR/mobile/admin_app/lib/features/network_hub/starlink_portal_webview_screen.dart" \
    && grep -Fq 'MethodChannel' "$ROOT_DIR/mobile/admin_app/lib/features/network_hub/starlink_portal_webview_screen.dart" \
    && grep -Fq 'installation' "$ROOT_DIR/mobile/admin_app/lib/features/network_hub/starlink_portal_webview_screen.dart" \
    && ! grep -Fq 'runJavaScript' "$ROOT_DIR/mobile/admin_app/lib/features/network_hub/starlink_portal_webview_screen.dart" \
    && ! grep -Fq 'clearCookies' "$ROOT_DIR/mobile/admin_app/lib/features/network_hub/starlink_portal_webview_screen.dart"
}

c5_web_enterprise_ui() {
  test -s "$ROOT_DIR/frontend/src/components/network/StarlinkProfilesPanel.tsx" \
    && grep -Fq 'sync_enterprise' "$ROOT_DIR/frontend/src/components/network/StarlinkProfilesPanel.tsx" \
    && grep -Fq 'تحديث يدوي' "$ROOT_DIR/frontend/src/components/network/StarlinkProfilesPanel.tsx" \
    && grep -Fq 'عزل الجلسات' "$ROOT_DIR/frontend/src/components/network/StarlinkProfilesPanel.tsx" \
    && ! grep -Fq 'window.open' "$ROOT_DIR/frontend/src/components/network/StarlinkProfilesPanel.tsx" \
    && ! grep -Fq 'iframe' "$ROOT_DIR/frontend/src/components/network/StarlinkProfilesPanel.tsx" \
    && ! grep -Fq 'sessionCookie' "$ROOT_DIR/frontend/src/components/network/StarlinkProfilesPanel.tsx"
}

c6_docs() {
  test -f "$ROOT_DIR/docs/PHASE-33-STARLINK-AUTOSYNC-WEBVIEW-ENTERPRISE-AR.md"
}

check "P33-1: Migration #30 (sync_mode, encrypted_session_token, enterprise_client_id) verified (30/30)" c1_migration30
check "P33-2: Strict official billing verification and encrypted Enterprise credentials" c2_enterprise_sync_service
check "P33-3: No raw browser credentials, targeted clearing, per-user installation" c3_no_token_leak
check "P33-4: Persistent native profiles without exporting cookies" c4_flutter_webview
check "P33-5: Web isolation warning, explicit ACC and safe refresh" c5_web_enterprise_ui
check "P33-6: Phase 33 Arabic documentation present" c6_docs

echo "Phase 33 summary: $PASS passed, $FAIL failed."
test "$FAIL" -eq 0

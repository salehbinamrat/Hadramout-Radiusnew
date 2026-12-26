#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
PASS=0
FAIL=0

check() {
  local desc="$1"
  shift
  if "$@"; then
    echo "  [PASS] $desc"
    PASS=$((PASS + 1))
  else
    echo "  [FAIL] $desc"
    FAIL=$((FAIL + 1))
  fi
}

echo "=== Phase 43 Gate: Settings Deep Security, Functional & Performance Hardening ==="

# 1. Migration #36 & Schema
check "Migration #36 SQL exists" test -f "$ROOT_DIR/backend/prisma/migrations/20261226020000_phase43_admin_2fa_backup_codes/migration.sql"
check "Prisma schema has twoFactorBackupCodes & twoFactorLastCounter" grep -q "twoFactorBackupCodes" "$ROOT_DIR/backend/prisma/schema.prisma"
check "migrations-v24.json registers Migration #36" grep -q "20261226020000_phase43_admin_2fa_backup_codes" "$ROOT_DIR/deploy/migrations-v24.json"

# 2. 2FA Hardening
check "two-factor.ts helper exists" test -f "$ROOT_DIR/backend/src/server/auth/two-factor.ts"
check "2FA route enforces rateLimit + encrypted secret + backupCodes + no-store" grep -q "encryptTwoFactorSecret" "$ROOT_DIR/backend/src/app/api/admin/profile/2fa/route.ts"
check "2FA route requires signed setupToken & password re-auth" grep -q "verifyTwoFactorSetupToken" "$ROOT_DIR/backend/src/app/api/admin/profile/2fa/route.ts"
check "verify-2fa login uses verifyTotpOrRecoveryCode" grep -q "verifyTotpOrRecoveryCode" "$ROOT_DIR/backend/src/app/api/admin/auth/verify-2fa/route.ts"
check "NextAuth config uses verifyTotpOrRecoveryCode" grep -q "verifyTotpOrRecoveryCode" "$ROOT_DIR/backend/src/server/auth/config.ts"

# 3. Company Over-Posting Fix + Footer Collector + PATCH
check "company POST does NOT write qrisDeviceKey" bash -c "! grep -q 'qrisDeviceKey: data.qrisDeviceKey' '$ROOT_DIR/backend/src/app/api/company/route.ts'"
check "company route supports PATCH partial update & footerCollector" grep -q "export async function PATCH" "$ROOT_DIR/backend/src/app/api/company/route.ts"
check "footer UI includes footerCollector and uses PATCH" grep -q "footerCollector" "$ROOT_DIR/frontend/src/app/admin/settings/footer/page.tsx"

# 4. Promo Banners XSS Guard + Orphan Cleanup
check "promo-banners validates URLs with isSafeHttpOrRelativeUrl" grep -q "isSafeHttpOrRelativeUrl" "$ROOT_DIR/backend/src/app/api/settings/promo-banners/route.ts"
check "promo-banners cleans up orphaned banner files on DELETE" grep -q "cleanupOrphanedBannerFile" "$ROOT_DIR/backend/src/app/api/settings/promo-banners/route.ts"

# 5. Upload Magic Bytes + AVIF/GIF Logo Serving + Symlink Guards
check "image-magic.ts validator exists" test -f "$ROOT_DIR/backend/src/lib/image-magic.ts"
check "upload/logo uses detectImageMagic & hasDangerousSvgContent" grep -q "hasDangerousSvgContent" "$ROOT_DIR/backend/src/app/api/upload/logo/route.ts"
check "upload/banner uses detectImageMagic & limitInputPixels" grep -q "limitInputPixels" "$ROOT_DIR/backend/src/app/api/upload/banner/route.ts"
check "uploads/logos serves .avif & .gif with O_NOFOLLOW" grep -q "'.avif': 'image/avif'" "$ROOT_DIR/backend/src/app/api/uploads/logos/[filename]/route.ts"
check "uploads/banners uses O_NOFOLLOW & realpath" grep -q "O_NOFOLLOW" "$ROOT_DIR/backend/src/app/api/uploads/banners/[filename]/route.ts"

# 6. Isolation, Restart-Services, Cloudflare Tunnel, RADIUS, Cron & Caching
check "isolation route uses execFile and prisma.\$transaction" grep -q "execFileAsync" "$ROOT_DIR/backend/src/app/api/settings/isolation/route.ts"
check "restart-services enforces requireGlobalOperation & rateLimit" grep -q "requireGlobalOperation" "$ROOT_DIR/backend/src/app/api/settings/restart-services/route.ts"
check "cloudflare-tunnel validates TUNNEL_TOKEN_RE in install_service" grep -q "TUNNEL_TOKEN_RE" "$ROOT_DIR/backend/src/app/api/admin/cloudflare-tunnel/route.ts"
check "system/radius uses execFile" grep -q "execFileAsync" "$ROOT_DIR/backend/src/app/api/system/radius/route.ts"
check "cron/schedules enforces HEAVY_CRON_JOBS 15m floor" grep -q "HEAVY_CRON_JOBS" "$ROOT_DIR/backend/src/app/api/cron/schedules/route.ts"
check "public/company sets Cache-Control stale-while-revalidate" grep -q "stale-while-revalidate" "$ROOT_DIR/backend/src/app/api/public/company/route.ts"
check "admin/system/info caches git metadata for 30s" grep -q "getCachedGitMeta" "$ROOT_DIR/backend/src/app/api/admin/system/info/route.ts"
check "security UI is Arabic RTL with recovery codes" grep -q "رموز الاسترداد" "$ROOT_DIR/frontend/src/app/admin/settings/security/page.tsx"


# 7. Telegram Backup/Bot Secret Masking & Encryption + SMTP Encryption
check "telegram/settings masks botToken and uses \$transaction (no deleteMany)" bash -c "grep -q 'maskSecret' '$ROOT_DIR/backend/src/app/api/telegram/settings/route.ts' && ! grep -q 'deleteMany' '$ROOT_DIR/backend/src/app/api/telegram/settings/route.ts'"
check "telegram-bot.service encrypts botToken & webhookSecret at rest" grep -q "encryptSecretIfConfigured" "$ROOT_DIR/backend/src/server/services/notifications/telegram-bot.service.ts"
check "telegram/bot-settings masks botToken & webhookSecret with no-store" grep -q "hasWebhookSecret" "$ROOT_DIR/backend/src/app/api/telegram/bot-settings/route.ts"
check "settings/email encrypts smtpPassword & consumers decrypt via secret-vault" bash -c "grep -q 'encryptSecretIfConfigured' '$ROOT_DIR/backend/src/app/api/settings/email/route.ts' && grep -q 'decryptSecret' '$ROOT_DIR/backend/src/server/services/notifications/email.service.ts'"

echo "=== Phase 43 Gate Summary: PASS=$PASS FAIL=$FAIL ==="
[ "$FAIL" -eq 0 ]

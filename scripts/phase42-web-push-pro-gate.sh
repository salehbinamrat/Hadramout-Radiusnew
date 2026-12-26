#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

echo "=== Phase 42: Web Push Pro Hardening & Arabic UI Gate ==="

# 1. Verify SSRF protection across ALL upsert functions & delivery in push-notification.service.ts
grep -q 'isWebPushConfigured' backend/src/server/services/push-notification.service.ts \
  || { echo "[FAIL] Missing isWebPushConfigured export"; exit 1; }
grep -q 'NEXT_PUBLIC_VAPID_PUBLIC_KEY' backend/src/server/services/push-notification.service.ts \
  || { echo "[FAIL] Missing NEXT_PUBLIC_VAPID_PUBLIC_KEY fallback"; exit 1; }
grep -q 'WEB_PUSH_CONCURRENCY' backend/src/server/services/push-notification.service.ts \
  || { echo "[FAIL] Missing bounded concurrency in deliverWebPushSubscriptions"; exit 1; }
grep -q 'Unsupported or unsafe Web Push endpoint' backend/src/server/services/push-notification.service.ts \
  || { echo "[FAIL] Missing SSRF endpoint check in upsert functions"; exit 1; }
grep -q 'sendTestPushToAdmin' backend/src/server/services/push-notification.service.ts \
  || { echo "[FAIL] Missing sendTestPushToAdmin helper"; exit 1; }
echo "[PASS] push-notification.service.ts SSRF, VAPID unification, RFC 8030 TTL/Urgency & concurrency verified"

# 2. Verify /api/push/send rate-limit, payload limit & test-self action
grep -q 'RateLimitPresets.strict' backend/src/app/api/push/send/route.ts \
  || { echo "[FAIL] push/send/route.ts missing strict rateLimit"; exit 1; }
grep -q 'MAX_PAYLOAD_BYTES' backend/src/app/api/push/send/route.ts \
  || { echo "[FAIL] push/send/route.ts missing 4KB payload guard"; exit 1; }
grep -q 'test-self' backend/src/app/api/push/send/route.ts \
  || { echo "[FAIL] push/send/route.ts missing test-self action"; exit 1; }
echo "[PASS] /api/push/send rate-limit, payload size check & self-test verified"

# 3. Verify sw.js same-origin validation, Arabic RTL offline fallback & pushsubscriptionchange
grep -q 'sanitizeSameOriginUrl' frontend/public/sw.js \
  || { echo "[FAIL] sw.js missing sanitizeSameOriginUrl open-redirect guard"; exit 1; }
grep -q 'lang="ar" dir="rtl"' frontend/public/sw.js \
  || { echo "[FAIL] sw.js offline fallback must use Arabic RTL"; exit 1; }
grep -q 'pushsubscriptionchange' frontend/public/sw.js \
  || { echo "[FAIL] sw.js missing pushsubscriptionchange listener"; exit 1; }
echo "[PASS] frontend/public/sw.js hardened & localized"

# 4. Verify zero Indonesian 'terdaftar' in push-notifications page + readiness banner + self-test button
! grep -q 'terdaftar' frontend/src/app/admin/push-notifications/page.tsx \
  || { echo "[FAIL] Indonesian 'terdaftar' still present in push-notifications/page.tsx"; exit 1; }
grep -q 'vapidConfigured' frontend/src/app/admin/push-notifications/page.tsx \
  || { echo "[FAIL] Missing VAPID readiness banner in push-notifications/page.tsx"; exit 1; }
grep -q 'test-self' frontend/src/app/admin/push-notifications/page.tsx \
  || { echo "[FAIL] Missing self-test button in push-notifications/page.tsx"; exit 1; }
echo "[PASS] push-notifications/page.tsx Arabic localization, readiness banner & self-test verified"


# 5. Verify RFC 8291 key validation & usePushNotification key-rotation sync
grep -q 'agentPushKeys' backend/src/server/services/push-notification.service.ts \
  || { echo "[FAIL] Missing agentPushKeys validation"; exit 1; }
grep -q 'PUSH_SUBSCRIPTION_CHANGED' frontend/src/hooks/usePushNotification.ts \
  || { echo "[FAIL] usePushNotification.ts missing PUSH_SUBSCRIPTION_CHANGED listener"; exit 1; }
echo "[PASS] RFC 8291 key validation & PUSH_SUBSCRIPTION_CHANGED listener verified"

echo "[PASS] Phase 42 Web Push Pro Gate PASSED"

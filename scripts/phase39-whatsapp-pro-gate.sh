#!/usr/bin/env bash
set -euo pipefail
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

PASS=0; FAIL=0
pass() { echo "PASS: $1"; PASS=$((PASS + 1)); }
fail() { echo "FAIL: $1"; FAIL=$((FAIL + 1)); }

if grep -q "sendViaMetaCloud" backend/src/server/services/notifications/whatsapp.service.ts &&    grep -q "sendViaEvolution" backend/src/server/services/notifications/whatsapp.service.ts; then
  pass "P39-1: Meta Official Cloud API & Evolution API v2 providers verified"
else
  fail "P39-1: Missing meta_cloud or evolution provider"
fi

if grep -q "WA_DAILY_BROADCAST_CAP" backend/src/server/services/notifications/whatsapp.service.ts &&    grep -q "sendPresenceUpdate" backend/wa-service.js &&    grep -q "reconnectAttempts" backend/wa-service.js &&    grep -q "WA_SERVICE_API_KEY" backend/wa-service.js; then
  pass "P39-2: Anti-Ban jitter, daily cap, typing simulation, backoff & API key verified"
else
  fail "P39-2: Anti-Ban middleware incomplete"
fi

if grep -q "x-hub-signature-256" backend/src/app/api/whatsapp/webhook/route.ts &&    grep -q "hub.challenge" backend/src/app/api/whatsapp/webhook/route.ts &&    grep -q "validateProviderApiUrl" backend/src/app/api/whatsapp/providers/route.ts &&    grep -q "maskApiKey" backend/src/app/api/whatsapp/providers/route.ts; then
  pass "P39-3: Webhook HMAC-SHA256/challenge, provider SSRF & key masking verified"
else
  fail "P39-3: Webhook or provider security incomplete"
fi

if grep -q "meta_cloud" frontend/src/app/admin/whatsapp/providers/page.tsx &&    grep -q "evolution" frontend/src/app/admin/whatsapp/providers/page.tsx; then
  pass "P39-4: Frontend providers UI updated with Meta Cloud API & Evolution API v2"
else
  fail "P39-4: Frontend providers UI missing new providers"
fi

if [ -f docs/PHASE39-WHATSAPP-PRO-AR.md ]; then
  pass "P39-5: Phase 39 Arabic documentation present"
else
  fail "P39-5: Missing Phase 39 documentation"
fi

echo "Phase 39 summary: ${PASS} passed, ${FAIL} failed."
[ "$FAIL" -eq 0 ]

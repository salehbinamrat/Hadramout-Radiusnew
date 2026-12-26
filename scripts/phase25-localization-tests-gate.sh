#!/usr/bin/env bash
# Phase 25 — Aden Timezone Unification & Localization Hygiene Gate
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

PASS=0
FAIL=0

ok()   { echo "[PASS] $1"; PASS=$((PASS + 1)); }
fail() { echo "[FAIL] $1" >&2; FAIL=$((FAIL + 1)); }

echo "=== Hadramout-RadiusPlus Phase 25 Localization & Identity Gate ==="

# 1. Canonical Aden exports exist in backend/src/lib/timezone.ts
TZ_FILE="backend/src/lib/timezone.ts"
if grep -q "export const ADEN_TIMEZONE = 'Asia/Aden'" "$TZ_FILE" \
   && grep -q "export function nowAden(" "$TZ_FILE" \
   && grep -q "export const nowWIB = nowAden" "$TZ_FILE"; then
  ok "backend/src/lib/timezone.ts exports canonical ADEN_TIMEZONE & nowAden() with backward-compatible nowWIB alias"
else
  fail "backend/src/lib/timezone.ts missing canonical Aden exports"
fi

# 2. Zero callers of nowWIB() left in backend/src outside timezone.ts
REMAINING_WIB=$((grep -rn "\bnowWIB\b" backend/src --exclude="timezone.ts" || true) | wc -l | tr -d ' ')
if [[ "$REMAINING_WIB" -eq 0 ]]; then
  ok "Zero legacy nowWIB() calls remaining in backend/src outside timezone.ts"
else
  fail "Found $REMAINING_WIB legacy nowWIB() references in backend/src"
fi

# 3. No Indonesian Bank BCA sample remnant in whatsapp templates preview
if ! grep -q "Bank BCA" frontend/src/app/admin/whatsapp/templates/page.tsx; then
  ok "Removed Indonesian Bank BCA sample remnant from WhatsApp templates preview"
else
  fail "Bank BCA remnant still present in frontend/src/app/admin/whatsapp/templates/page.tsx"
fi

echo "=== Summary: PASS=$PASS | FAIL=$FAIL ==="
[[ $FAIL -eq 0 ]]

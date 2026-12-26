#!/usr/bin/env bash
# Phase 28 — Enterprise UX Polish & Feature-Flag Alignment Gate
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

PASS=0
FAIL=0

ok()   { echo "[PASS] $1"; PASS=$((PASS + 1)); }
fail() { echo "[FAIL] $1" >&2; FAIL=$((FAIL + 1)); }

echo "=== Hadramout-RadiusPlus Phase 28 Enterprise Polish Gate ==="

# 1. GET /api/system/features exists and lists retired modules as false
FEAT_FILE="backend/src/app/api/system/features/route.ts"
if [[ -f "$FEAT_FILE" ]] \
   && grep -q "tickets: false" "$FEAT_FILE" \
   && grep -q "attendance: false" "$FEAT_FILE" \
   && grep -q "shifts: false" "$FEAT_FILE" \
   && grep -q "liveTracking: false" "$FEAT_FILE"; then
  ok "$FEAT_FILE exposes authoritative feature-flag state for Web & Flutter"
else
  fail "$FEAT_FILE missing or incomplete"
fi

# 2. DisabledModuleNotice shared component exists
if [[ -f "frontend/src/components/DisabledModuleNotice.tsx" ]] \
   && grep -q "export function DisabledModuleNotice" frontend/src/components/DisabledModuleNotice.tsx; then
  ok "Shared DisabledModuleNotice component present"
else
  fail "Missing frontend/src/components/DisabledModuleNotice.tsx"
fi

# 3. All 7 policy-disabled admin pages render DisabledModuleNotice (zero dead 410 calls)
PAGES=(
  "frontend/src/app/admin/tickets/page.tsx"
  "frontend/src/app/admin/tickets/[id]/page.tsx"
  "frontend/src/app/admin/tickets/categories/page.tsx"
  "frontend/src/app/admin/tickets/system-categories/page.tsx"
  "frontend/src/app/admin/kepegawaian/absensi/page.tsx"
  "frontend/src/app/admin/kepegawaian/shift/page.tsx"
  "frontend/src/app/admin/kepegawaian/pelacakan/page.tsx"
)
BAD=0
for pg in "${PAGES[@]}"; do
  if ! grep -q "DisabledModuleNotice" "$pg" || grep -q "fetch(" "$pg"; then
    echo "Page not cleanly aligned: $pg" >&2
    BAD=1
  fi
done
if [[ "$BAD" -eq 0 ]]; then
  ok "All 7 policy-disabled admin pages render DisabledModuleNotice with zero dead API fetches"
else
  fail "One or more policy-disabled admin pages still perform dead API fetches"
fi

echo "=== Summary: PASS=$PASS | FAIL=$FAIL ==="
[[ $FAIL -eq 0 ]]

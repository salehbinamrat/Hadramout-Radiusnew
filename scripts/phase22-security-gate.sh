#!/usr/bin/env bash
# Phase 22 — API Hardening, Auth & XSS Security Gate Verification
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

PASS=0
FAIL=0

ok()   { echo "[PASS] $1"; PASS=$((PASS + 1)); }
fail() { echo "[FAIL] $1" >&2; FAIL=$((FAIL + 1)); }

echo "=== Hadramout-RadiusPlus Phase 22 Security Gate ==="

# 1. /api/hotspot/vouchers/validate must enforce auth + rateLimit + Zod
V_FILE="backend/src/app/api/hotspot/vouchers/validate/route.ts"
if grep -q "requireAnyPermission" "$V_FILE" \
   && grep -q "timingSafeSecretEqual" "$V_FILE" \
   && grep -q "rateLimit(" "$V_FILE" \
   && grep -q "parseBody(" "$V_FILE" \
   && ! grep -q "console\." "$V_FILE"; then
  ok "$V_FILE enforces dual auth + rateLimit + Zod + Pino"
else
  fail "$V_FILE missing required Phase 22 security controls"
fi

# 2. Public mutating endpoints enforce strict rateLimit + Zod
for f in backend/src/app/api/evoucher/purchase/route.ts backend/src/app/api/registrations/route.ts; do
  if grep -q "RateLimitPresets.strict" "$f" && grep -q "parseBody(" "$f"; then
    ok "$f enforces RateLimitPresets.strict + Zod parseBody"
  else
    fail "$f missing strict rateLimit or Zod parseBody"
  fi
done

# 3. Admin auth verify & 2FA enforce rateLimit + Zod
for f in backend/src/app/api/admin/auth/verify/route.ts backend/src/app/api/admin/auth/verify-2fa/route.ts; do
  if grep -q "RateLimitPresets.auth" "$f" && grep -q "parseBody(" "$f"; then
    ok "$f enforces RateLimitPresets.auth + Zod parseBody"
  else
    fail "$f missing auth rateLimit or Zod parseBody"
  fi
done

# 4. 100% of dynamic dangerouslySetInnerHTML in frontend/src must use sanitizeHtml
python3 - << 'PY'
import re, sys
from pathlib import Path

unsafe = []
for f in sorted(Path("frontend/src").rglob("*.tsx")):
    txt = f.read_text(encoding="utf-8", errors="ignore")
    for m in re.finditer(r"dangerouslySetInnerHTML=\{\{\s*__html:\s*([^}]+)\}\}", txt):
        expr = m.group(1).strip()
        if str(f) == "frontend/src/app/layout.tsx" and expr in ("themeScript", "swScript"):
            continue
        if not expr.startswith("sanitizeHtml("):
            unsafe.append(f"{f}: {expr[:60]}")
if unsafe:
    print("Unsanitized dangerouslySetInnerHTML:", unsafe, file=sys.stderr)
    sys.exit(1)
print("XSS_SANITIZED_OK")
PY
if [[ $? -eq 0 ]]; then
  ok "All dynamic dangerouslySetInnerHTML usages in frontend/src are wrapped with sanitizeHtml()"
else
  fail "Found unsanitized dangerouslySetInnerHTML in frontend/src"
fi

# 5. Zero $queryRawUnsafe / $executeRawUnsafe in backend/src
if ! grep -rnE '\$(query|execute)RawUnsafe' backend/src >/dev/null 2>&1; then
  ok "Zero \$queryRawUnsafe / \$executeRawUnsafe occurrences in backend/src"
else
  fail "Found unsafe raw SQL call in backend/src"
fi

echo "=== Summary: PASS=$PASS | FAIL=$FAIL ==="
[[ $FAIL -eq 0 ]]

#!/usr/bin/env bash
# Phase 27 — Type Safety (catch unknown), Deposit Rate-Limiting & Mobile Unit Tests Gate
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

PASS=0
FAIL=0

ok()   { echo "[PASS] $1"; PASS=$((PASS + 1)); }
fail() { echo "[FAIL] $1" >&2; FAIL=$((FAIL + 1)); }

echo "=== Hadramout-RadiusPlus Phase 27 Debt Burndown Gate ==="

# 1. Agent deposit financial routes enforce RateLimitPresets.strict
for f in backend/src/app/api/agent/deposit/create/route.ts backend/src/app/api/agent/deposit/manual-request/route.ts; do
  if grep -q "RateLimitPresets.strict" "$f" && grep -q "rateLimit(" "$f"; then
    ok "$f enforces RateLimitPresets.strict"
  else
    fail "$f missing RateLimitPresets.strict"
  fi
done

# 2. catch (x: any) count in backend/src reduced below 20 (down from 219)
CATCH_ANY=$(python3 - << 'PY'
import re
from pathlib import Path
rx = re.compile(r"catch\s*\(\s*\w+\s*:\s*any\s*\)")
print(sum(len(rx.findall(f.read_text(encoding="utf-8", errors="ignore"))) for f in Path("backend/src").rglob("*.ts")))
PY
)
if [[ "$CATCH_ANY" -lt 20 ]]; then
  ok "Remaining catch (x: any) in backend/src reduced to $CATCH_ANY (down from 219)"
else
  fail "Too many catch (x: any) remaining in backend/src: $CATCH_ANY"
fi

# 3. Zero duplicate @/lib/error-utils imports in backend/src
DUP_ERR=$(python3 - << 'PY'
import re
from pathlib import Path
bad = [str(f) for f in Path("backend/src").rglob("*.ts") if len(re.findall(r"from\s+['\"]@/lib/error-utils['\"]", f.read_text(encoding="utf-8", errors="ignore"))) > 1]
print(len(bad))
PY
)
if [[ "$DUP_ERR" -eq 0 ]]; then
  ok "Zero duplicate @/lib/error-utils imports in backend/src"
else
  fail "Found $DUP_ERR files with duplicate @/lib/error-utils imports"
fi

# 4. New mobile unit test files present
if [[ -f "mobile/collector_app/test/paging_test.dart" ]] && [[ -f "mobile/technician_app/test/formatters_export_test.dart" ]]; then
  ok "New unit tests added for collector_app and technician_app"
else
  fail "Missing Phase 27 Flutter unit test files"
fi

echo "=== Summary: PASS=$PASS | FAIL=$FAIL ==="
[[ $FAIL -eq 0 ]]

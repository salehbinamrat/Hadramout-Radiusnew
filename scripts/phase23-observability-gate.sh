#!/usr/bin/env bash
# Phase 23 — Production Observability (Pino) & Provider Decoupling Gate
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

PASS=0
FAIL=0

ok()   { echo "[PASS] $1"; PASS=$((PASS + 1)); }
fail() { echo "[FAIL] $1" >&2; FAIL=$((FAIL + 1)); }

echo "=== Hadramout-RadiusPlus Phase 23 Observability Gate ==="

# 1. Zero code-level console.(log|info|warn|error|debug) calls in backend/src
python3 - << 'PY'
import re, sys
from pathlib import Path

rx = re.compile(r"\bconsole\.(log|info|warn|error|debug)\s*\(")

def code_mask(code: str):
    n = len(code)
    is_code = [True] * n
    i = 0
    while i < n:
        ch = code[i]
        nxt = code[i + 1] if i + 1 < n else ""
        if ch == "/" and nxt == "/":
            while i < n and code[i] != "\n":
                is_code[i] = False; i += 1
            continue
        if ch == "/" and nxt == "*":
            is_code[i] = is_code[i + 1] = False; i += 2
            while i < n:
                if code[i] == "*" and i + 1 < n and code[i + 1] == "/":
                    is_code[i] = is_code[i + 1] = False; i += 2; break
                is_code[i] = False; i += 1
            continue
        if ch in ("'", '"', "`"):
            q = ch; is_code[i] = False; i += 1
            while i < n:
                is_code[i] = False
                if code[i] == "\\" and i + 1 < n:
                    i += 1; is_code[i] = False
                elif code[i] == q or (q != "`" and code[i] == "\n"):
                    i += 1; break
                i += 1
            continue
        i += 1
    return is_code

leaks = []
dup_imports = []
for fp in sorted(Path("backend/src").rglob("*.ts")):
    if fp.as_posix().endswith("server/logger.ts"):
        continue
    code = fp.read_text(encoding="utf-8")
    if len(re.findall(r"from\s+['\"]@/server/logger['\"]", code)) > 1:
        dup_imports.append(str(fp))
    if rx.search(code):
        mask = code_mask(code)
        for m in rx.finditer(code):
            if mask[m.start()]:
                line = code[:m.start()].count("\n") + 1
                leaks.append(f"{fp}:{line}")

if leaks:
    print(f"Found {len(leaks)} console.* leaks: {leaks[:10]}", file=sys.stderr)
    sys.exit(1)
if dup_imports:
    print(f"Found duplicate @/server/logger imports: {dup_imports[:10]}", file=sys.stderr)
    sys.exit(1)
print("PINO_ZERO_LEAKS_OK")
PY
if [[ $? -eq 0 ]]; then
  ok "Zero code-level console.* leaks and zero duplicate @/server/logger imports in backend/src"
else
  fail "Found console.* leaks or duplicate logger imports in backend/src"
fi

# 2. Collision-safe alias check on auth verify routes
if grep -q "logError as pinoLogError" backend/src/app/api/admin/auth/verify/route.ts \
   && grep -q "logError as pinoLogError" backend/src/app/api/admin/auth/verify-2fa/route.ts; then
  ok "Collision-safe Pino alias verified on auth/verify and auth/verify-2fa"
else
  fail "Missing collision-safe Pino alias on auth verify routes"
fi

# 3. WhatsApp provider abstraction exists
if [[ -f "backend/src/server/services/notifications/whatsapp-provider.interface.ts" ]] \
   && grep -q "export interface WhatsAppProvider" backend/src/server/services/notifications/whatsapp-provider.interface.ts; then
  ok "WhatsAppProvider interface contract present"
else
  fail "WhatsAppProvider interface missing"
fi

echo "=== Summary: PASS=$PASS | FAIL=$FAIL ==="
[[ $FAIL -eq 0 ]]

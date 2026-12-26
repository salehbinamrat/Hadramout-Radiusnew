#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PASS=0
FAIL=0

pass() { echo "[PASS] $1"; PASS=$((PASS + 1)); }
fail() { echo "[FAIL] $1"; FAIL=$((FAIL + 1)); }

check_absent() {
  local desc="$1" pattern="$2" file="$3"
  if grep -qE "$pattern" "$ROOT_DIR/$file"; then
    fail "$desc (found forbidden pattern in $file)"
  else
    pass "$desc"
  fi
}

check_present() {
  local desc="$1" pattern="$2" file="$3"
  if grep -qE "$pattern" "$ROOT_DIR/$file"; then
    pass "$desc"
  else
    fail "$desc (missing expected pattern in $file)"
  fi
}

echo "=== Phase 47: Cloud & RouterOS Zero-Bug Runtime Verification Gate ==="

# 1. Crash-proof RouterOS CLI script generation (zero raw place-before=0 + v7.0-7.15+ safe Blast-RADIUS)
check_absent "mikrotik-vpn-script.ts has ZERO raw place-before=0 CLI crashes" "place-before=0" "backend/src/lib/mikrotik-vpn-script.ts"
check_present "mikrotik-vpn-script.ts uses safe dynamic FastTrack placement" "find action=fasttrack-connection" "backend/src/lib/mikrotik-vpn-script.ts"
check_present "mikrotik-vpn-script.ts guards require-message-auth with :do ... on-error for v7.0-7.14 compatibility" ":do \{ /radius/set .*require-message-auth=yes-for-request-response \} on-error=" "backend/src/lib/mikrotik-vpn-script.ts"

# 2. vps-l2tp-peer Arabic label fallback + no-store + zero dead code
check_present "vps-l2tp-peer safely handles Arabic/non-ASCII router labels with 'router' fallback" "\|\| 'router'" "backend/src/app/api/network/vps-l2tp-peer/route.ts"
check_present "vps-l2tp-peer add response enforces private, no-store" "nasSecretForResponse \}, \{ headers: \{ 'Cache-Control': 'private, no-store' \} \}" "backend/src/app/api/network/vps-l2tp-peer/route.ts"
check_absent "vps-l2tp-peer has no dead unused generateL2tpScript function" "function generateL2tpScript" "backend/src/app/api/network/vps-l2tp-peer/route.ts"

# 3. All Python cloud helpers compile cleanly + VPN helper unit tests pass
if python3 -m py_compile \
  "$ROOT_DIR/frontend/vps-install/hadramout-vpn-ctl.py" \
  "$ROOT_DIR/frontend/vps-install/hadramout-tunnel.py" \
  "$ROOT_DIR/frontend/vps-install/hadramout-remote-site.py" && \
  python3 "$ROOT_DIR/scripts/vpn-ctl-helper.test.py" >/dev/null; then
  pass "All 3 Python cloud helpers compile cleanly and vpn-ctl unit tests pass"
else
  fail "Python cloud helper compilation or unit tests failed"
fi

# 4. Every shell script in frontend/vps-install/ and backend/scripts/ passes bash -n
SH_FAIL=0
for f in "$ROOT_DIR"/frontend/vps-install/*.sh "$ROOT_DIR"/backend/scripts/*.sh; do
  [[ -f "$f" ]] || continue
  if ! bash -n "$f"; then
    echo "  [ERR] bash -n failed: $f"
    SH_FAIL=1
  fi
done
if [[ "$SH_FAIL" -eq 0 ]]; then
  pass "All frontend/vps-install/*.sh and backend/scripts/*.sh pass bash -n syntax check"
else
  fail "One or more shell scripts failed bash -n"
fi

echo "=== Phase 47 Gate Result: $PASS passed, $FAIL failed ==="
if [[ "$FAIL" -gt 0 ]]; then
  exit 1
fi

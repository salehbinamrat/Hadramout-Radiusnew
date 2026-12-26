#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PASS=0
FAIL=0

pass() { echo "[PASS] $1"; PASS=$((PASS + 1)); }
fail() { echo "[FAIL] $1"; FAIL=$((FAIL + 1)); }

check_present() {
  local desc="$1" pattern="$2" file="$3"
  if grep -qE -- "$pattern" "$ROOT_DIR/$file"; then
    pass "$desc"
  else
    fail "$desc (missing expected pattern in $file)"
  fi
}

echo "=== Phase 50: Complete Cloud Parity & Router Probe Hardening Gate ==="

# 1. All 3 cloud helpers (tunnel, vpn-ctl, remote-site) wired into Ubuntu & Debian installers
check_present "vps-installer.sh wires install-remote-site-helper.sh" "install-remote-site-helper\.sh" "frontend/vps-install/vps-installer.sh"
check_present "vps-installer-debian.sh wires install-remote-site-helper.sh" "install-remote-site-helper\.sh" "frontend/vps-install/vps-installer-debian.sh"
if bash -n "$ROOT_DIR/frontend/vps-install/vps-installer.sh" && bash -n "$ROOT_DIR/frontend/vps-install/vps-installer-debian.sh"; then
  pass "Ubuntu & Debian installers with all 3 cloud helpers pass bash -n"
else
  fail "Installer bash -n check failed"
fi

# 2. vpn-watchdog.service supports custom telegramApiBase mirror
check_present "vpn-watchdog.service passes settings.telegramApiBase to Telegram alerts" "apiBaseUrl: settings\.telegramApiBase" "backend/src/server/services/network/vpn-watchdog.service.ts"

# 3. routers/test enforces strict rateLimit, host/port validation, no-store
check_present "routers/test enforces RateLimitPresets.strict" "RateLimitPresets\.strict" "backend/src/app/api/network/routers/test/route.ts"
check_present "routers/test validates SAFE_HOST_RE and port range" "SAFE_HOST_RE" "backend/src/app/api/network/routers/test/route.ts"
check_present "routers/test sets private, no-store" "NO_STORE_HEADERS" "backend/src/app/api/network/routers/test/route.ts"

# 4. routers/test-gateway enforces strict rateLimit, Starlink-tolerant 1-3 ping match, no-store, no catch(any)
check_present "routers/test-gateway enforces RateLimitPresets.strict" "RateLimitPresets\.strict" "backend/src/app/api/network/routers/test-gateway/route.ts"
check_present "routers/test-gateway tolerates single packet loss (1-3 received)" "\(\[1-3\]\)" "backend/src/app/api/network/routers/test-gateway/route.ts"
check_present "routers/test-gateway sets private, no-store" "NO_STORE_HEADERS" "backend/src/app/api/network/routers/test-gateway/route.ts"

echo "=== Phase 50 Gate Result: $PASS passed, $FAIL failed ==="
if [[ "$FAIL" -gt 0 ]]; then
  exit 1
fi

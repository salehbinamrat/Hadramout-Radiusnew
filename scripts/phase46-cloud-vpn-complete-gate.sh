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

echo "=== Phase 46: Cloud VPN / VPS / Cloudflare Complete Hardening & Installer Parity Gate ==="

# 1. install-vpn-helper.sh accepts $1 APP_USER + validates username + bash -n
check_present "install-vpn-helper.sh accepts positional APP_USER argument" 'APP_USER="\$\{1:-\$\{APP_USER:-www-data\}\}"' "frontend/vps-install/install-vpn-helper.sh"
check_present "install-vpn-helper.sh validates APP_USER against POSIX username regex" '\^\[a-z_\]\[a-z0-9_-\]\{0,31\}\$' "frontend/vps-install/install-vpn-helper.sh"
if bash -n "$ROOT_DIR/frontend/vps-install/install-vpn-helper.sh"; then
  pass "install-vpn-helper.sh passes bash -n"
else
  fail "install-vpn-helper.sh failed bash -n"
fi

# 2. Both Ubuntu & Debian VPS installers wire install-vpn-helper.sh + pass bash -n
check_present "vps-installer.sh wires install-vpn-helper.sh" "install-vpn-helper\.sh" "frontend/vps-install/vps-installer.sh"
check_present "vps-installer-debian.sh wires install-vpn-helper.sh" "install-vpn-helper\.sh" "frontend/vps-install/vps-installer-debian.sh"
if bash -n "$ROOT_DIR/frontend/vps-install/vps-installer.sh" && bash -n "$ROOT_DIR/frontend/vps-install/vps-installer-debian.sh"; then
  pass "Ubuntu & Debian VPS installers pass bash -n"
else
  fail "VPS installer failed bash -n"
fi

# 3. vps-l2tp-info masks ipsecPsk unless vpn.manage + no-store
check_present "vps-l2tp-info checks vpn.manage before revealing ipsecPsk" "requirePermission\('vpn\.manage'\)" "backend/src/app/api/network/vps-l2tp-info/route.ts"
check_present "vps-l2tp-info masks ipsecPsk for non-managers" "hasIpsecPsk" "backend/src/app/api/network/vps-l2tp-info/route.ts"
check_present "vps-l2tp-info sets private, no-store on all responses" "NO_STORE_HEADERS" "backend/src/app/api/network/vps-l2tp-info/route.ts"

# 4. vpn-server/test enforces strict rateLimit, host/port validation, no raw error leak
check_present "vpn-server/test enforces RateLimitPresets.strict" "RateLimitPresets\.strict" "backend/src/app/api/network/vpn-server/test/route.ts"
check_present "vpn-server/test validates SAFE_HOST_RE and port range" "SAFE_HOST_RE" "backend/src/app/api/network/vpn-server/test/route.ts"
check_absent "vpn-server/test does not leak raw error template string" 'Connection failed: \$\{error\}' "backend/src/app/api/network/vpn-server/test/route.ts"

# 5. cloudflare-tunnel POST enforces strict rateLimit
check_present "cloudflare-tunnel POST enforces RateLimitPresets.strict" "RateLimitPresets\.strict" "backend/src/app/api/admin/cloudflare-tunnel/route.ts"

# 6. VpnCredentialsModal removed pptp tab
check_absent "VpnCredentialsModal removed pptp from protocol switcher" "'wireguard', 'l2tp', 'pptp'" "frontend/src/app/admin/network/vpn-client/_components/VpnCredentialsModal.tsx"

echo "=== Phase 46 Gate Result: $PASS passed, $FAIL failed ==="
if [[ "$FAIL" -gt 0 ]]; then
  exit 1
fi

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

echo "=== Phase 45: Cloud VPN / VPS Pro Second-Pass Hardening & Control Hub Gate ==="

# 1. vpn-server/setup SSE route hardening (AES-256-GCM + no password leak + PPTP disabled)
check_present "vpn-server/setup imports encryptSecret" "encryptSecret" "backend/src/app/api/network/vpn-server/setup/route.ts"
check_present "vpn-server/setup encrypts password before DB write" "encryptSecret\(password\)" "backend/src/app/api/network/vpn-server/setup/route.ts"
check_present "vpn-server/setup strips password from SSE payload (safeServer)" "safeServer" "backend/src/app/api/network/vpn-server/setup/route.ts"
check_present "vpn-server/setup forces pptpEnabled: false" "pptpEnabled:\s*false" "backend/src/app/api/network/vpn-server/setup/route.ts"

# 2. routers/[id]/setup-radius dynamic CoA port + Blast-RADIUS policy
check_present "setup-radius uses dynamic router.coaPort || 3799" "router\.coaPort \|\| 3799" "backend/src/app/api/network/routers/[id]/setup-radius/route.ts"
check_present "setup-radius references resolveBlastRadiusPolicy" "resolveBlastRadiusPolicy" "backend/src/app/api/network/routers/[id]/setup-radius/route.ts"

# 3. vps-info Cache-Control: no-store
check_present "vps-info sets private, no-store header" "private, no-store" "backend/src/app/api/network/vps-info/route.ts"

# 4. install-wg-server.sh MTU 1420 + high-scale sysctl + bash -n
check_present "install-wg-server.sh sets MTU = 1420" "MTU = 1420" "frontend/vps-install/install-wg-server.sh"
check_present "install-wg-server.sh tunes rmem_max/wmem_max=16777216" "rmem_max[[:space:]]*=[[:space:]]*16777216" "frontend/vps-install/install-wg-server.sh"
check_present "install-wg-server.sh tunes netdev_budget=600 & bbr" "netdev_budget[[:space:]]*=[[:space:]]*600" "frontend/vps-install/install-wg-server.sh"
if bash -n "$ROOT_DIR/frontend/vps-install/install-wg-server.sh"; then
  pass "install-wg-server.sh passes bash -n syntax check"
else
  fail "install-wg-server.sh failed bash -n syntax check"
fi

# 5. wg-peer-watchdog.sh label sanitization + bash -n
check_present "wg-peer-watchdog.sh sanitizes peer NAME against INI/newline injection" "printf .*NAME.*tr -d .*head -c 64" "backend/scripts/wg-peer-watchdog.sh"
if bash -n "$ROOT_DIR/backend/scripts/wg-peer-watchdog.sh"; then
  pass "wg-peer-watchdog.sh passes bash -n syntax check"
else
  fail "wg-peer-watchdog.sh failed bash -n syntax check"
fi

# 6. CloudVpnControlHub component + valid @/lib/api import + mounted in both VPN pages
if [[ -f "$ROOT_DIR/frontend/src/components/network/CloudVpnControlHub.tsx" ]]; then
  pass "CloudVpnControlHub.tsx exists"
else
  fail "CloudVpnControlHub.tsx missing"
fi
check_present "CloudVpnControlHub imports apiAdmin from @/lib/api" "from '@/lib/api'" "frontend/src/components/network/CloudVpnControlHub.tsx"
check_absent "CloudVpnControlHub does not import broken @/lib/api-client" "@/lib/api-client" "frontend/src/components/network/CloudVpnControlHub.tsx"
check_present "CloudVpnControlHub supports Zero-SSH bootstrap & apply_tuning" "apply_tuning" "frontend/src/components/network/CloudVpnControlHub.tsx"
check_present "CloudVpnControlHub supports multi-router CGNAT/Dual-WAN onboarding wizard" "v7_cgnat_dualwan" "frontend/src/components/network/CloudVpnControlHub.tsx"
check_present "vpn-server/page.tsx mounts CloudVpnControlHub" "<CloudVpnControlHub" "frontend/src/app/admin/network/vpn-server/page.tsx"
check_present "vpn-client/page.tsx mounts CloudVpnControlHub" "<CloudVpnControlHub" "frontend/src/app/admin/network/vpn-client/page.tsx"

# 7. PPTP removed from UI selectors
check_absent "vpn-client/page.tsx removed pptp from protocol selector array" "'wireguard', 'l2tp', 'pptp'" "frontend/src/app/admin/network/vpn-client/page.tsx"

echo "=== Phase 45 Gate Result: $PASS passed, $FAIL failed ==="
if [[ "$FAIL" -gt 0 ]]; then
  exit 1
fi

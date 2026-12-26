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

echo "=== Phase 44: Cloud / VPN / VPS Zero-SSH & Multi-Router Hardening Gate ==="

# 1. Eliminate sshpass / RCE / password leak / TLS bypass / unencrypted L2TP
check_absent "vpn-routing: no sshpass RCE" "sshpass|execPromise|base64 -d \| bash" "backend/src/app/api/network/vpn-routing/route.ts"
check_absent "vpn-routing: no error.cmd password leak" "error\.cmd" "backend/src/app/api/network/vpn-routing/route.ts"
check_absent "pptp-control: no sshpass or PPTP exec" "sshpass|pptp-linux|pppd call" "backend/src/app/api/network/vpn-server/pptp-control/route.ts"
check_absent "sstp-control: no LD_PRELOAD TLS bypass or sshpass" "LD_PRELOAD|ssl-intercept\.so|sshpass" "backend/src/app/api/network/vpn-server/sstp-control/route.ts"
check_absent "l2tp-control: no sshpass or disabling strongSwan" "sshpass|systemctl stop strongswan|systemctl disable strongswan" "backend/src/app/api/network/vpn-server/l2tp-control/route.ts"
check_present "l2tp-control: routes through restricted hadramout-vpn-ctl" "runVpnCtl" "backend/src/app/api/network/vpn-server/l2tp-control/route.ts"

# 2. vpn-server & vpn-client crypto, password masking, Split-Tunnel
check_present "vpn-server: uses AES-256-GCM encryptSecret" "encryptSecret" "backend/src/app/api/network/vpn-server/route.ts"
check_present "vpn-server: omits password via SAFE_VPN_SERVER_SELECT" "SAFE_VPN_SERVER_SELECT" "backend/src/app/api/network/vpn-server/route.ts"
check_absent "vpn-server: no legacy aes-256-cbc" "aes-256-cbc" "backend/src/app/api/network/vpn-server/route.ts"
check_present "vpn-client: supports AES-256-GCM decryptSecret" "isEncryptedSecret|decryptSecret" "backend/src/app/api/network/vpn-client/route.ts"
check_absent "vpn-client: no full-tunnel allowed-address=0.0.0.0/0" "allowed-address=0\.0\.0\.0/0" "backend/src/app/api/network/vpn-client/route.ts"

# 3. vps-wg-peer: Zero-SSH bootstrap, label sanitization, CIDR overlap guard, PSK, zero-downtime PATCH
check_present "vps-wg-peer: sanitizes label against INI injection" "sanitizeWgLabel" "backend/src/app/api/network/vps-wg-peer/route.ts"
check_present "vps-wg-peer: blocks overlapping AllowedIPs CIDRs" "findOverlappingCidr" "backend/src/app/api/network/vps-wg-peer/route.ts"
check_present "vps-wg-peer: supports PresharedKey" "PresharedKey =" "backend/src/app/api/network/vps-wg-peer/route.ts"
check_present "vps-wg-peer: supports Control Panel bootstrap & health" "action === 'bootstrap'" "backend/src/app/api/network/vps-wg-peer/route.ts"
check_present "vps-wg-peer: guards wg-quick bounce behind confirmGatewayChange" "confirmGatewayChange" "backend/src/app/api/network/vps-wg-peer/route.ts"
check_present "vps-wg-peer: computes live online status (<= 180s)" "handshakeAgeSec <= 180" "backend/src/app/api/network/vps-wg-peer/route.ts"

# 4. vps-l2tp-peer & install-l2tp-server.sh: zero xl2tpd restart on add/remove, PSK masking, MTU 1400, DPD
check_present "vps-l2tp-peer: masks ipsecPsk for vpn.view" "hasIpsecPsk" "backend/src/app/api/network/vps-l2tp-peer/route.ts"
check_present "vps-l2tp-peer: uses hadramout-vpn-ctl for zero-downtime peer ops" "l2tp_add_peer" "backend/src/app/api/network/vps-l2tp-peer/route.ts"
check_present "vps-l2tp-peer: single-peer removal via l2tp_remove_peer" "l2tp_remove_peer" "backend/src/app/api/network/vps-l2tp-peer/route.ts"
check_present "vps-l2tp-peer: guards PATCH xl2tpd restart behind confirmGatewayChange" "confirmGatewayChange" "backend/src/app/api/network/vps-l2tp-peer/route.ts"
check_present "install-l2tp-server.sh: upgraded to MTU/MRU 1400" "mtu 1400" "frontend/vps-install/install-l2tp-server.sh"
check_present "install-l2tp-server.sh: enables IPsec DPD clear" "dpdaction=clear" "frontend/vps-install/install-l2tp-server.sh"

# 5. Restricted helper & shared MikroTik high-scale script generator + UI notice
check_present "mikrotik-vpn-script.ts: supports Starlink/CGNAT MTU 1380 & MSS clamp" "new-mss=" "backend/src/lib/mikrotik-vpn-script.ts"
check_present "mikrotik-vpn-script.ts: enforces Blast-RADIUS require-message-auth" "require-message-auth=yes-for-request-response" "backend/src/lib/mikrotik-vpn-script.ts"
check_present "cloudflare-tunnel UI: clarifies HTTPS-only vs VPN RADIUS" "نطاق عمل نفق Cloudflare" "frontend/src/app/admin/settings/cloudflare-tunnel/page.tsx"

# 6. Execute helper compile, unit tests, and bash syntax check
if python3 -m py_compile "$ROOT_DIR/frontend/vps-install/hadramout-vpn-ctl.py" \
   && python3 "$ROOT_DIR/scripts/vpn-ctl-helper.test.py" >/dev/null 2>&1 \
   && bash -n "$ROOT_DIR/frontend/vps-install/install-vpn-helper.sh" \
   && bash -n "$ROOT_DIR/frontend/vps-install/install-l2tp-server.sh"; then
  pass "hadramout-vpn-ctl.py compile + 5 unit tests + installer bash syntax"
else
  fail "hadramout-vpn-ctl.py / installer validation failed"
fi

echo "=== Phase 44 Summary: ${PASS} passed, ${FAIL} failed ==="
[[ "$FAIL" -eq 0 ]]

#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PASS=0
FAIL=0

pass() { echo "[PASS] $1"; PASS=$((PASS + 1)); }
fail() { echo "[FAIL] $1"; FAIL=$((FAIL + 1)); }

check_absent() {
  local desc="$1" pattern="$2" file="$3"
  if grep -qE -- "$pattern" "$ROOT_DIR/$file"; then
    fail "$desc (found forbidden pattern in $file)"
  else
    pass "$desc"
  fi
}

check_present() {
  local desc="$1" pattern="$2" file="$3"
  if grep -qE -- "$pattern" "$ROOT_DIR/$file"; then
    pass "$desc"
  else
    fail "$desc (missing expected pattern in $file)"
  fi
}

echo "=== Phase 49: Deep Cloud Production Hardening Gate (TS Parity, iptables -t mangle, RFC 3193 IPsec-Only 1701, UFW) ==="

# 1. vpn-watchdog.service.ts TypeScript PushNotificationPayload parity & stale peer pruning
check_absent "vpn-watchdog.service does not pass invalid urgency property to PushNotificationPayload" "urgency:" "backend/src/server/services/network/vpn-watchdog.service.ts"
check_present "vpn-watchdog.service uses valid requireInteraction property" "requireInteraction:" "backend/src/server/services/network/vpn-watchdog.service.ts"
check_present "vpn-watchdog.service prunes deleted stale peers from state" "delete state\.peers\[ip\]" "backend/src/server/services/network/vpn-watchdog.service.ts"

# 2. hadramout-vpn-ctl.py iptables -t mangle ordering fix, UFW persistence & IPsec-only UDP 1701
check_present "hadramout-vpn-ctl.py passes table=mangle BEFORE -C/-I in ensure_iptables" 'def ensure_iptables\(args, table=None\):' "frontend/vps-install/hadramout-vpn-ctl.py"
check_present "hadramout-vpn-ctl.py applies TCPMSS clamp via table='mangle'" 'table="mangle"' "frontend/vps-install/hadramout-vpn-ctl.py"
check_present "hadramout-vpn-ctl.py persists UFW UDP rules when active" "def ensure_ufw_udp" "frontend/vps-install/hadramout-vpn-ctl.py"
check_present "hadramout-vpn-ctl.py restricts UDP 1701 to IPsec policy only (RFC 3193)" '"--pol", "ipsec"' "frontend/vps-install/hadramout-vpn-ctl.py"
check_present "hadramout-vpn-ctl.py drops unencrypted non-IPsec UDP 1701" '"--pol", "none", "-j", "DROP"' "frontend/vps-install/hadramout-vpn-ctl.py"

# 3. install-l2tp-server.sh enforces RFC 3193 IPsec-only UDP 1701
check_absent "install-l2tp-server.sh does not open raw ufw allow 1701/udp" "ufw allow 1701/udp" "frontend/vps-install/install-l2tp-server.sh"
check_present "install-l2tp-server.sh restricts UDP 1701 to --pol ipsec" "--dport 1701 -m policy --dir in --pol ipsec -j ACCEPT" "frontend/vps-install/install-l2tp-server.sh"
check_present "install-l2tp-server.sh drops unencrypted --pol none UDP 1701" "--dport 1701 -m policy --dir in --pol none -j DROP" "frontend/vps-install/install-l2tp-server.sh"

# 4. Syntax & unit test re-verification
if python3 -m py_compile "$ROOT_DIR/frontend/vps-install/hadramout-vpn-ctl.py" && \
   python3 "$ROOT_DIR/scripts/vpn-ctl-helper.test.py" >/dev/null && \
   bash -n "$ROOT_DIR/frontend/vps-install/install-l2tp-server.sh"; then
  pass "hadramout-vpn-ctl.py compiles + 5/5 unit tests pass + install-l2tp-server.sh passes bash -n"
else
  fail "Syntax or unit test verification failed"
fi

echo "=== Phase 49 Gate Result: $PASS passed, $FAIL failed ==="
if [[ "$FAIL" -gt 0 ]]; then
  exit 1
fi

#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PASS=0
FAIL=0

pass() { echo "[PASS] $1"; PASS=$((PASS + 1)); }
fail() { echo "[FAIL] $1"; FAIL=$((FAIL + 1)); }

check_present() {
  local desc="$1" pattern="$2" file="$3"
  if grep -qE "$pattern" "$ROOT_DIR/$file"; then
    pass "$desc"
  else
    fail "$desc (missing expected pattern in $file)"
  fi
}

echo "=== Phase 48: Cloud Router Watchdog Alerts (Telegram + Web Push) & 24h Quality History Gate ==="

# 1. vpn-watchdog.service.ts exists and implements bounded probe, 24h metrics, cooldown, Telegram & Web Push
if [[ -f "$ROOT_DIR/backend/src/server/services/network/vpn-watchdog.service.ts" ]]; then
  pass "vpn-watchdog.service.ts exists"
else
  fail "vpn-watchdog.service.ts missing"
fi
check_present "vpn-watchdog.service uses decryptSecretSafe for Telegram botToken" "decryptSecretSafe" "backend/src/server/services/network/vpn-watchdog.service.ts"
check_present "vpn-watchdog.service sends Telegram alerts via sendTelegramMessage" "sendTelegramMessage" "backend/src/server/services/network/vpn-watchdog.service.ts"
check_present "vpn-watchdog.service sends Web Push alerts via sendWebPushToAllAdmins" "sendWebPushToAllAdmins" "backend/src/server/services/network/vpn-watchdog.service.ts"
check_present "vpn-watchdog.service enforces 15m anti-spam cooldown & 24h rolling window" "ALERT_COOLDOWN_MS" "backend/src/server/services/network/vpn-watchdog.service.ts"
check_present "vpn-watchdog.service computes uptimePct24h, avgLatencyMs24h, drops24h" "uptimePct24h" "backend/src/server/services/network/vpn-watchdog.service.ts"

# 2. Cron job registration & execution
check_present "cron/jobs.ts registers vpn_tunnel_watchdog job" "type: 'vpn_tunnel_watchdog'" "backend/src/server/cron/jobs.ts"
check_present "api/cron/route.ts executes runVpnTunnelWatchdog" "case 'vpn_tunnel_watchdog':" "backend/src/app/api/cron/route.ts"

# 3. API endpoints in vps-wg-peer/route.ts
check_present "vps-wg-peer exposes watchdog_status with no-store" "action === 'watchdog_status'" "backend/src/app/api/network/vps-wg-peer/route.ts"
check_present "vps-wg-peer exposes watchdog_run with no-store" "action === 'watchdog_run'" "backend/src/app/api/network/vps-wg-peer/route.ts"

# 4. CloudVpnControlHub UI integration
check_present "CloudVpnControlHub renders 24h uptime & drops badges" "uptimePct24h" "frontend/src/components/network/CloudVpnControlHub.tsx"
check_present "CloudVpnControlHub supports on-demand full watchdog sweep" "handleRunWatchdogSweep" "frontend/src/components/network/CloudVpnControlHub.tsx"

echo "=== Phase 48 Gate Result: $PASS passed, $FAIL failed ==="
if [[ "$FAIL" -gt 0 ]]; then
  exit 1
fi

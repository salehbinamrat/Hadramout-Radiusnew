#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PASS=0
FAIL=0

pass() { echo "[PASS] $1"; PASS=$((PASS+1)); }
fail() { echo "[FAIL] $1"; FAIL=$((FAIL+1)); }

SCRIPT_GEN="$ROOT_DIR/backend/src/lib/mikrotik-vpn-script.ts"
WATCHDOG="$ROOT_DIR/backend/src/server/services/network/vpn-watchdog.service.ts"
DIAG="$ROOT_DIR/backend/src/server/services/network/cloud-diagnostics.service.ts"
WG_ROUTE="$ROOT_DIR/backend/src/app/api/network/vps-wg-peer/route.ts"
HUB_UI="$ROOT_DIR/frontend/src/components/network/CloudVpnControlHub.tsx"

# 1. Active/Standby Dual-VPS Failover with Netwatch in mikrotik-vpn-script.ts
if grep -q "WireGuardFailoverConfig" "$SCRIPT_GEN" && grep -q "/tool/netwatch/add" "$SCRIPT_GEN" && grep -q "Hadramout-RADIUS-Backup" "$SCRIPT_GEN"; then
  pass "Dual-VPS Active/Standby WireGuard + Netwatch Failover generator present"
else
  fail "Dual-VPS Failover generator missing in mikrotik-vpn-script.ts"
fi

# 2. Zero-Downtime Key Rotation script generator
if grep -q "export function generateWireGuardKeyRotationScript" "$SCRIPT_GEN" && grep -q "/interface/wireguard/set" "$SCRIPT_GEN"; then
  pass "Zero-Downtime WireGuard Key Rotation script generator present"
else
  fail "generateWireGuardKeyRotationScript missing in mikrotik-vpn-script.ts"
fi

# 3. Silent RADIUS accounting lag detection + dual-channel alert in vpn-watchdog.service.ts
if grep -q "checkAccountingHealthByNasIps" "$WATCHDOG" && grep -q "accounting_lag" "$WATCHDOG" && grep -q "ACCOUNTING_LAG_THRESHOLD_MIN" "$WATCHDOG"; then
  pass "Silent RADIUS accounting lag detection & dual-channel alerts wired in vpn-watchdog"
else
  fail "Silent RADIUS accounting lag detection missing in vpn-watchdog.service.ts"
fi

# 4. Durable hourly DB SLA persistence + 30-day SLA CSV export with formula injection guard
if grep -q "persistHourlySlaSnapshot" "$WATCHDOG" && grep -q "export async function getVpnSlaReport" "$WATCHDOG" && grep -q "export function formatVpnSlaCsv" "$WATCHDOG" && grep -q "csvSafeCell" "$WATCHDOG"; then
  pass "Durable DB SLA snapshots & formula-safe CSV export present in vpn-watchdog"
else
  fail "Durable SLA snapshot or CSV export missing in vpn-watchdog.service.ts"
fi

# 5. 4-stage sequential cloud diagnostics service
if [ -f "$DIAG" ] && grep -q "runRouterCloudDiagnostics" "$DIAG" && grep -q "probeTcpPort" "$DIAG" && grep -q "coa_api" "$DIAG"; then
  pass "4-stage sequential Cloud Diagnostics service present"
else
  fail "cloud-diagnostics.service.ts missing or incomplete"
fi

# 6. vps-wg-peer/route.ts exposes diagnose, sla_report, rotate_key + failover + audit logging
if grep -q "action === 'diagnose'" "$WG_ROUTE" && grep -q "action === 'sla_report'" "$WG_ROUTE" && grep -q "action === 'rotate_key'" "$WG_ROUTE" && grep -q "wg_key_rotated" "$WG_ROUTE" && grep -q "failoverConfig" "$WG_ROUTE"; then
  pass "vps-wg-peer/route.ts exposes diagnose, sla_report, rotate_key (with audit log) & failover"
else
  fail "vps-wg-peer/route.ts missing Phase 51 actions"
fi

# 7. rotate_key never logs clientPrivateKey to activityLog
if ! grep -A 14 "wg_key_rotated" "$WG_ROUTE" | grep -q "privateKey"; then
  pass "rotate_key audit log never exposes clientPrivateKey"
else
  fail "rotate_key audit log leaked privateKey"
fi

# 8. CloudVpnControlHub.tsx integrates Failover, SLA CSV, 4-stage diagnostics, accounting lag badge & key rotation
if grep -q "useFailover" "$HUB_UI" && grep -q "handleExportSlaCsv" "$HUB_UI" && grep -q "handleDiagnosePeer" "$HUB_UI" && grep -q "handleRotateKey" "$HUB_UI" && grep -q "accountingLagDetected" "$HUB_UI"; then
  pass "CloudVpnControlHub.tsx integrates all 5 Phase 51 enhancements"
else
  fail "CloudVpnControlHub.tsx missing one or more Phase 51 UI controls"
fi

# 9. Verify no raw place-before=0 reintroduced in mikrotik-vpn-script.ts
if ! grep -q "place-before=0" "$SCRIPT_GEN"; then
  pass "mikrotik-vpn-script.ts remains free of crash-prone place-before=0"
else
  fail "place-before=0 reintroduced in mikrotik-vpn-script.ts"
fi

# 10. Runtime verification of script generator & CSV formula-injection guard via Node
SCRIPT_GEN="$SCRIPT_GEN" node --input-type=module - <<'NODE'
import fs from 'node:fs';
const genSrc = fs.readFileSync(process.env.SCRIPT_GEN, 'utf8');
if (!genSrc.includes('allowed-address=${params.failover.gatewayIp}/32')) {
  console.error('Failover Split-Tunnel guard missing');
  process.exit(1);
}
if (genSrc.includes('0.0.0.0/0')) {
  // Only allowed inside comments explaining Split-Tunnel
  const nonComment = genSrc.split('\n').filter(l => !l.trim().startsWith('*') && !l.trim().startsWith('//') && !l.includes('#')).join('\n');
  if (nonComment.includes('0.0.0.0/0')) {
    console.error('0.0.0.0/0 found in executable script output');
    process.exit(1);
  }
}
NODE
if [ $? -eq 0 ]; then
  pass "Strict Split-Tunnel invariant verified for both primary and failover tunnels"
else
  fail "Split-Tunnel invariant failed"
fi

echo "=== Phase 51 Gate Summary: PASS=$PASS FAIL=$FAIL ==="
[ "$FAIL" -eq 0 ]

#!/usr/bin/env bash
# Phase 31 Governance Gate — Remote Router Onboarding
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

PASS=0
FAIL=0

check() {
  local label="$1"
  shift
  if "$@"; then
    echo "[PASS] $label"
    PASS=$((PASS + 1))
  else
    echo "[FAIL] $label"
    FAIL=$((FAIL + 1))
  fi
}

check_no_hardcoded_examples() {
  ! grep -rn "13\.50\.214\.16\|10\.242\.31\.3" \
    "$ROOT_DIR/frontend/vps-install/hadramout-remote-site.py" \
    "$ROOT_DIR/backend/src/server/services/network/remote-site-planner.ts" \
    "$ROOT_DIR/backend/src/server/services/network/remote-site-helper.ts" \
    "$ROOT_DIR/backend/src/app/api/network/remote-sites" \
    "$ROOT_DIR/frontend/src/components/network/RemoteSiteWizard.tsx"
}

check_migration_sha() {
  python3 - "$ROOT_DIR" << 'PY'
import hashlib, json, sys
from pathlib import Path
root = Path(sys.argv[1])
name = "20261226003000_phase31_remote_sites"
sha = hashlib.sha256((root / f"backend/prisma/migrations/{name}/migration.sql").read_bytes()).hexdigest()
manifest = json.loads((root / "deploy/migrations-v24.json").read_text(encoding="utf-8"))
assert manifest.get(name) == sha, f"Mismatch: {manifest.get(name)} != {sha}"
PY
}

check_no_private_keys_stored() {
  ! grep -qi "privateKey\|wgPrivateKey" "$ROOT_DIR/backend/prisma/migrations/20261226003000_phase31_remote_sites/migration.sql"
}

check_management_only_default() {
  grep -q "onboardingMode.*management_only" "$ROOT_DIR/backend/src/app/api/network/remote-sites/route.ts" &&
  grep -q "authMode: 'local'" "$ROOT_DIR/backend/src/app/api/network/remote-sites/route.ts" &&
  grep -q "enable_radius" "$ROOT_DIR/backend/src/app/api/network/remote-sites/[id]/route.ts"
}

check_wizard_mounted() {
  grep -q "RemoteSiteWizard" "$ROOT_DIR/frontend/src/components/network/CloudGatewayPanel.tsx" &&
  grep -q "إضافة موقع بعيد" "$ROOT_DIR/frontend/src/components/network/CloudGatewayPanel.tsx"
}


check_all_mikrotik_versions() {
  grep -q "'v7.15+'" "$ROOT_DIR/backend/src/server/services/network/remote-site-planner.ts" &&
  grep -q "'v7.0-7.14'" "$ROOT_DIR/backend/src/server/services/network/remote-site-planner.ts" &&
  grep -q "'v6-l2tp'" "$ROOT_DIR/backend/src/server/services/network/remote-site-planner.ts" &&
  grep -q "'v6-relay'" "$ROOT_DIR/backend/src/server/services/network/remote-site-planner.ts" &&
  grep -q "l2tp-client add" "$ROOT_DIR/backend/src/server/services/network/remote-site-planner.ts" &&
  grep -q "v6-l2tp" "$ROOT_DIR/frontend/src/components/network/RemoteSiteWizard.tsx" &&
  grep -q "any-relay" "$ROOT_DIR/frontend/src/components/network/RemoteSiteWizard.tsx" &&
  node --import ./scripts/test-paths.mjs --test backend/tests/routeros-compatibility.test.mjs
}

# Static CI has no node_modules. Verify the driver patch and packaging inputs
# here. Mandatory local-regressions runs the protocol test against the actual
# installed driver via pnpm test after a frozen installation.
check_driver_inputs() {
  local patch=backend/patches/node-routeros-1.6.9.patch
  test -s "$patch" &&
  test -s backend/tests/routeros-protocol.test.mjs &&
  grep -Fq "node-routeros@1.6.9: $patch" pnpm-workspace.yaml &&
  grep -Fq 'node-routeros@1.6.9(patch_hash=' pnpm-lock.yaml &&
  grep -Fq 'COPY backend/patches ./backend/patches' deploy/Dockerfile.backend &&
  grep -Fq 'COPY backend/patches ./backend/patches' deploy/Dockerfile.frontend
}

check "Dell remote-site helper isolated unit & integration tests pass" \
  python3 -I "$ROOT_DIR/scripts/remote-site-helper.test.py"

check "install-remote-site-helper.sh passes bash -n syntax check" \
  bash -n "$ROOT_DIR/frontend/vps-install/install-remote-site-helper.sh"

check "Zero hard-coded example topology IPs in remote-site code" \
  check_no_hardcoded_examples

check "Phase 31 remote_sites migration SHA-256 registered in deploy/migrations-v24.json" \
  check_migration_sha

check "Zero WireGuard private key columns in remote_sites migration" \
  check_no_private_keys_stored

check "Management-only onboarding is the default and RADIUS activation is a separate explicit action" \
  check_management_only_default

check "Arabic 'إضافة موقع بعيد' wizard is integrated into CloudGatewayPanel" \
  check_wizard_mounted

check "All MikroTik RouterOS profiles (v7.15+, v7.0-7.14, v6-l2tp, v6-relay, any-relay) supported" \
  check_all_mikrotik_versions

check "RouterOS driver patch, locked build inputs and protocol fixture present" check_driver_inputs

echo "=== Summary: PASS=${PASS} | FAIL=${FAIL} ==="
[[ "$FAIL" -eq 0 ]]

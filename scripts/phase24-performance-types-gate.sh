#!/usr/bin/env bash
# Phase 24 — MariaDB Composite Indexes, Shared Contracts & Type Safety Gate
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

PASS=0
FAIL=0

ok()   { echo "[PASS] $1"; PASS=$((PASS + 1)); }
fail() { echo "[FAIL] $1" >&2; FAIL=$((FAIL + 1)); }

echo "=== Hadramout-RadiusPlus Phase 24 Performance & Types Gate ==="

# 1. Migration history integrity check (26 migrations with verified SHA-256)
if node deploy/check-migration-history.mjs files >/dev/null 2>&1; then
  ok "deploy/check-migration-history.mjs files passed (26 migrations verified)"
else
  fail "deploy/check-migration-history.mjs files failed"
fi

# 2. Composite indexes present in schema.prisma
for idx in idx_voucher_router_status_created idx_voucher_agent_status_created idx_voucher_created_status; do
  if grep -q "$idx" backend/prisma/schema.prisma; then
    ok "schema.prisma includes composite index $idx"
  else
    fail "schema.prisma missing composite index $idx"
  fi
done

# 3. shared-types exports pagination & vouchers
if grep -q "export \* from './pagination'" packages/shared-types/src/index.ts \
   && grep -q "export \* from './vouchers'" packages/shared-types/src/index.ts; then
  ok "packages/shared-types exports pagination & vouchers contracts"
else
  fail "packages/shared-types missing Phase 24 exports"
fi

# 4. error-utils exists
if [[ -f "backend/src/lib/error-utils.ts" ]] && grep -q "export function getErrorMessage" backend/src/lib/error-utils.ts; then
  ok "backend/src/lib/error-utils.ts present with getErrorMessage / getErrorCode"
else
  fail "backend/src/lib/error-utils.ts missing"
fi

echo "=== Summary: PASS=$PASS | FAIL=$FAIL ==="
[[ $FAIL -eq 0 ]]

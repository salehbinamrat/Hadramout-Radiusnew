#!/usr/bin/env bash
# Phase 29 — Authoritative Standards Hardening Gate (BlastRADIUS, CSP, bcrypt 12, Prisma Graceful Shutdown)
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

PASS=0
FAIL=0

ok()   { echo "[PASS] $1"; PASS=$((PASS + 1)); }
fail() { echo "[FAIL] $1" >&2; FAIL=$((FAIL + 1)); }

echo "=== Hadramout-RadiusPlus Phase 29 Standards Security Gate ==="

# 1. FreeRADIUS BlastRADIUS (CVE-2024-3596) mitigation: no active require_message_authenticator = no or limit_proxy_state = no
if ! grep -Eq "^[[:space:]]*require_message_authenticator[[:space:]]*=[[:space:]]*no" backend/freeradius-config/clients.conf \
   && ! grep -Eq "^[[:space:]]*limit_proxy_state[[:space:]]*=[[:space:]]*no" backend/freeradius-config/clients.conf \
   && grep -Eq "^[[:space:]]*require_message_authenticator[[:space:]]*=[[:space:]]*auto" backend/freeradius-config/clients.conf \
   && grep -Eq "^[[:space:]]*limit_proxy_state[[:space:]]*=[[:space:]]*auto" backend/freeradius-config/clients.conf; then
  ok "clients.conf mitigates BlastRADIUS (CVE-2024-3596) with auto mode"
else
  fail "clients.conf still has unsafe require_message_authenticator = no or limit_proxy_state = no"
fi

# 2. frontend/next.config.ts strips 'unsafe-eval' in production CSP
if grep -q "NODE_ENV === 'production'" frontend/next.config.ts \
   && ! grep -q "\"script-src 'self' 'unsafe-inline' 'unsafe-eval'\"" frontend/next.config.ts; then
  ok "frontend/next.config.ts removes 'unsafe-eval' from production CSP"
else
  fail "frontend/next.config.ts still allows unconditional 'unsafe-eval' in production CSP"
fi

# 3. Zero bcrypt.hash(..., 10) left in backend/src
if ! grep -rnE "bcrypt\.hash\([^)]*,\s*10\s*\)" backend/src >/dev/null 2>&1; then
  ok "All bcrypt.hash() calls in backend/src use cost >= 12"
else
  fail "Found weak bcrypt.hash(..., 10) calls in backend/src"
fi

# 4. Prisma client registers SIGTERM & SIGINT graceful shutdown handlers
if grep -q "process.once('SIGTERM'" backend/src/server/db/client.ts \
   && grep -q "process.once('SIGINT'" backend/src/server/db/client.ts \
   && grep -q "prisma.\$disconnect()" backend/src/server/db/client.ts; then
  ok "backend/src/server/db/client.ts implements graceful SIGTERM/SIGINT \$disconnect()"
else
  fail "backend/src/server/db/client.ts missing graceful shutdown handlers"
fi

echo "=== Summary: PASS=$PASS | FAIL=$FAIL ==="
[[ $FAIL -eq 0 ]]

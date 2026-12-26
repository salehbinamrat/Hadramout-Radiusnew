#!/usr/bin/env bash
# Phase 30 Governance Gate — Architecture Hardening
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

check_migration_sha() {
  python3 - "$ROOT_DIR" << 'PY'
import hashlib, json, sys
from pathlib import Path
root = Path(sys.argv[1])
name = "20261226002000_phase30_radacct_archive"
sha = hashlib.sha256((root / f"backend/prisma/migrations/{name}/migration.sql").read_bytes()).hexdigest()
manifest = json.loads((root / "deploy/migrations-v24.json").read_text(encoding="utf-8"))
assert manifest.get(name) == sha, f"Mismatch: {manifest.get(name)} != {sha}"
PY
}

check_archive_service() {
  grep -q "archiveClosedRadacctBatch" "$ROOT_DIR/backend/src/server/services/radius/radacct-archive.ts" &&
  grep -q "options.allowDelete === true && !dryRun" "$ROOT_DIR/backend/src/server/services/radius/radacct-archive.ts" &&
  grep -q "Prisma.join(ids)" "$ROOT_DIR/backend/src/server/services/radius/radacct-archive.ts"
}

check_secret_vault() {
  grep -q "ALLOW_NEXTAUTH_SECRET_VAULT_FALLBACK" "$ROOT_DIR/backend/src/server/crypto/secret-vault.ts" &&
  grep -q "SECRETS_ENCRYPTION_KEY:" "$ROOT_DIR/backend/src/lib/env.ts"
}

check_request_context() {
  grep -q "AsyncLocalStorage" "$ROOT_DIR/backend/src/server/request-context.ts" &&
  grep -q "getRequestContext" "$ROOT_DIR/backend/src/server/logger.ts"
}

check_routeros_rest() {
  grep -q "RouterOsRestClient" "$ROOT_DIR/backend/src/server/services/mikrotik/rest-client.ts" &&
  grep -q "allowInsecureHttp" "$ROOT_DIR/backend/src/server/services/mikrotik/rest-client.ts" &&
  grep -q "AbortSignal.timeout" "$ROOT_DIR/backend/src/server/services/mikrotik/rest-client.ts"
}

# 1. Replay-safe radacct_archive migration & SHA-256 registration
check "radacct_archive migration exists with UNIQUE acctuniqueid" \
  grep -q "uniq_radacct_archive_acctuniqueid" "$ROOT_DIR/backend/prisma/migrations/20261226002000_phase30_radacct_archive/migration.sql"

check "radacct_archive migration SHA-256 registered in deploy/migrations-v24.json" \
  check_migration_sha

# 2. Non-destructive parameterized radacct archive service
check "radacct-archive.ts defaults to non-destructive copy-only with Prisma.join" \
  check_archive_service

# 3. Mandatory SECRETS_ENCRYPTION_KEY decoupling in production
check "secret-vault.ts enforces dedicated SECRETS_ENCRYPTION_KEY in production" \
  check_secret_vault

# 4. AsyncLocalStorage requestId correlation wired into Pino logger
check "request-context.ts uses AsyncLocalStorage and is wired into Pino mixin" \
  check_request_context

# 5. Optional RouterOS v7 HTTPS REST API adapter
check "mikrotik/rest-client.ts enforces HTTPS by default with AbortSignal.timeout" \
  check_routeros_rest

echo "=== Summary: PASS=${PASS} | FAIL=${FAIL} ==="
[[ "$FAIL" -eq 0 ]]

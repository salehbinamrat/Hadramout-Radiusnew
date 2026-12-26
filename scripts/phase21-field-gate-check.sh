#!/usr/bin/env bash
# Phase 21 — Production Gate Verification Script (Static + Optional Live Host Checks)
# Usage:
#   bash scripts/phase21-field-gate-check.sh          # Static repo & config checks
#   bash scripts/phase21-field-gate-check.sh --live   # Include live Docker / systemd / CoA checks

set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

MODE="static"
if [[ "${1:-}" == "--live" ]]; then
  MODE="live"
fi

PASS=0
FAIL=0

ok()   { echo "[PASS] $1"; PASS=$((PASS + 1)); }
fail() { echo "[FAIL] $1" >&2; FAIL=$((FAIL + 1)); }

echo "=== Hadramout-RadiusPlus Phase 21 Gate Verification ($MODE) ==="

# 1. .dockerignore exists
if [[ -f ".dockerignore" ]]; then
  ok ".dockerignore exists at repository root"
else
  fail ".dockerignore is missing"
fi

# 2. Dockerfiles use Node 22 + pnpm + frozen-lockfile + standalone + non-root USER node
for df in deploy/Dockerfile.backend deploy/Dockerfile.frontend; do
  if grep -q "^FROM node:22-alpine" "$df" \
     && grep -q "pnpm install --frozen-lockfile" "$df" \
     && grep -q "\.next/standalone" "$df" \
     && grep -q "^USER node$" "$df" \
     && ! grep -q "npm ci" "$df"; then
    ok "$df complies with Node 22 + pnpm + standalone + non-root"
  else
    fail "$df failed Node 22 / pnpm / standalone / non-root check"
  fi
done

# 3. docker-compose.prod.yml YAML & security checks
python3 - << 'PY'
import sys, yaml
with open("deploy/docker-compose.prod.yml", "r", encoding="utf-8") as f:
    doc = yaml.safe_load(f)
services = doc.get("services", {})
required = {"mariadb", "redis", "backend", "frontend", "cron", "wa-service", "freeradius"}
missing = required - set(services.keys())
if missing:
    print(f"Missing services: {sorted(missing)}", file=sys.stderr)
    sys.exit(1)
if services["mariadb"].get("image") != "mariadb:11.8":
    print("mariadb must use mariadb:11.8", file=sys.stderr)
    sys.exit(1)
for svc in ("mariadb", "redis", "cron", "wa-service"):
    if "ports" in services[svc]:
        print(f"Service {svc} must not expose host ports publicly", file=sys.stderr)
        sys.exit(1)
for port in services["freeradius"].get("ports", []):
    if "0.0.0.0" in str(port):
        print("freeradius must not bind 0.0.0.0 by default", file=sys.stderr)
        sys.exit(1)
print("YAML_OK")
PY
if [[ $? -eq 0 ]]; then
  ok "deploy/docker-compose.prod.yml parsed cleanly with required services and safe port bindings"
else
  fail "deploy/docker-compose.prod.yml validation failed"
fi

# 4. Prisma & @prisma/client version alignment
python3 - << 'PY'
import json, re, sys
pkg = json.load(open("backend/package.json", encoding="utf-8"))
client_v = pkg.get("dependencies", {}).get("@prisma/client")
prisma_v = pkg.get("devDependencies", {}).get("prisma") or pkg.get("dependencies", {}).get("prisma")
if client_v != prisma_v:
    print(f"Mismatch in backend/package.json: @prisma/client={client_v} vs prisma={prisma_v}", file=sys.stderr)
    sys.exit(1)
lock = open("pnpm-lock.yaml", encoding="utf-8").read()
if not re.search(r"prisma:\s*\n\s*specifier:\s*" + re.escape(prisma_v), lock):
    print("pnpm-lock.yaml prisma specifier does not match backend/package.json", file=sys.stderr)
    sys.exit(1)
print(f"PRISMA_ALIGNED={prisma_v}")
PY
if [[ $? -eq 0 ]]; then
  ok "prisma and @prisma/client versions are aligned in package.json and pnpm-lock.yaml"
else
  fail "prisma version alignment check failed"
fi

# 5. wa-service.js supports WA_SERVICE_HOST with 127.0.0.1 loopback default
if grep -q "process.env.WA_SERVICE_HOST || '127.0.0.1'" backend/wa-service.js; then
  ok "backend/wa-service.js supports WA_SERVICE_HOST with 127.0.0.1 loopback default"
else
  fail "backend/wa-service.js missing configurable WA_SERVICE_HOST"
fi

# 6. Shell script syntax checks across deploy/ and scripts/
SH_ERR=0
while IFS= read -r -d '' shf; do
  if ! bash -n "$shf"; then
    echo "Syntax error in $shf" >&2
    SH_ERR=1
  fi
done < <(find deploy scripts -type f -name '*.sh' -print0)
if [[ $SH_ERR -eq 0 ]]; then
  ok "All deploy/ and scripts/ shell scripts pass bash -n syntax check"
else
  fail "One or more shell scripts failed bash -n"
fi

# 7. Optional live host checks
if [[ "$MODE" == "live" ]]; then
  echo "--- Running LIVE Host Gate Checks ---"
  if command -v docker >/dev/null 2>&1; then
    docker compose -f deploy/docker-compose.prod.yml config -q && ok "docker compose config valid" || fail "docker compose config failed"
  else
    fail "docker binary not installed on this host"
  fi
  if [[ -d /run/systemd/system ]]; then
    ok "systemd detected as PID 1"
  else
    fail "systemd PID 1 not active (required for Debian bare-metal RP-01 gate)"
  fi
  if command -v radclient >/dev/null 2>&1; then
    ok "radclient installed for RouterOS CoA/Disconnect-Request verification"
  else
    fail "radclient not found (install freeradius-utils)"
  fi
fi

echo "=== Summary: PASS=$PASS | FAIL=$FAIL ==="
[[ $FAIL -eq 0 ]]

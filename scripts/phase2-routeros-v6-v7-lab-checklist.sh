#!/usr/bin/env bash
# Hadramout RADIUS — Phase 2 Lab Verification Harness (RouterOS v6/v7 & FreeRADIUS RFC 2865/2866/5176)
# Safe read-only / lab check script. Do NOT run against production credentials.
set -euo pipefail

RADIUS_HOST="${RADIUS_HOST:-127.0.0.1}"
RADIUS_AUTH_PORT="${RADIUS_AUTH_PORT:-1812}"
RADIUS_COA_PORT="${RADIUS_COA_PORT:-3799}"
RADIUS_SECRET="${RADIUS_SECRET:?Set RADIUS_SECRET for isolated lab}"
LAB_USER="${LAB_USER:?Set LAB_USER for isolated lab}"
LAB_PASS="${LAB_PASS:?Set LAB_PASS for isolated lab}"
NAS_IP="${NAS_IP:-}"

echo "=== [1/3] RFC 2865 Access-Request Check (radtest) ==="
if ! command -v radtest >/dev/null 2>&1; then
  echo "ERROR: radtest not installed (install freeradius-utils)" >&2
  exit 1
fi
radtest "${LAB_USER}" "${LAB_PASS}" "${RADIUS_HOST}:${RADIUS_AUTH_PORT}" 0 "${RADIUS_SECRET}"

echo "=== [2/3] FreeRADIUS Config Syntax Check (freeradius -XC) ==="
if command -v freeradius >/dev/null 2>&1; then
  freeradius -XC >/dev/null
  echo "OK: freeradius -XC passed"
else
  echo "SKIP: freeradius binary not present on this host"
fi

echo "=== [3/3] RFC 5176 Disconnect-Request Check (radclient) ==="
if [[ -n "${NAS_IP}" ]] && command -v radclient >/dev/null 2>&1; then
  printf 'User-Name = "%s"\n' "${LAB_USER}" \
    | radclient -x "${NAS_IP}:${RADIUS_COA_PORT}" disconnect "${RADIUS_SECRET}"
else
  echo "SKIP: Set NAS_IP and install radclient to test live CoA/Disconnect-ACK against RouterOS v6/v7 lab"
fi

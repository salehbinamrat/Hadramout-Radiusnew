#!/bin/bash
# Use an offline Debian guest kernel instead of assuming WireGuard support on a hosted runner.
# Build has no checkout context. The running VM has no NIC, host networking or Docker socket.
set -euo pipefail
python3 -I -B deploy/managed-links/test_managed.py
tag=hr-gateway-lab-$$
docker build --quiet -t "$tag" - <<'BUILD'
FROM debian:13-slim
RUN apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
    iproute2 wireguard-tools nftables freeradius freeradius-utils openssl python3 linux-image-amd64 qemu-system-x86 cpio kmod procps busybox-static
BUILD
log=$(mktemp)
trap 'unlink "$log"' EXIT
docker run --rm --network none --security-opt=no-new-privileges \
  -v "$PWD/deploy/managed-links/managed.py:/managed.py:ro" -v "$PWD/scripts/gateway-lab:/fixture:ro" -v "$PWD/frontend/vps-install/hr_gateway.py:/agent.py:ro" \
  "$tag" bash /fixture/boot.sh |tr -d '\r' |tee "$log"
if [[ $(grep -c '^PASS independent subscriber paths ' "$log") != 5 ]] ||
   ! grep -q '^PASS standby NAS verified via second gateway' "$log" ||
   ! grep -qx 'PASS FreeRADIUS on two WireGuard gateways, NAS identity, accounting and outage recovery' "$log" ||
   ! grep -qx 'PASS protected Linux PPP fixture, sibling WG and scoped rollback' "$log" ||
   ! grep -qx 'END OF GUEST' "$log" || ! grep -q '^PASS Debian 13 dual WireGuard' "$log"; then
  echo "::error::Debian gateway VM did not finish RADIUS, site isolation and scoped rollback."
  # GitHub limits annotations per step. Preserve the failure before progress.
  grep -E '^RADIUS denial (incomplete|fail) round [12] exit [0-9]+ packets [0-9]+ [0-9]+ [0-9]+$' "$log" |tail -2 |sed 's/^/::error::/' || true
  grep -E '^Host test failed at line [0-9]+$|^FAILED at [0-9]+$|^ValueError: [A-Z_]+$|^Expected [A-Za-z-]+ on the first send to test NAS [0-2] .client exit [0-9]+.$' "$log" |tail -5 |sed 's/^/::error::/' || true
  grep -E '^PASS [12] [a-z]+$' "$log" |tail -4 |sed 's/^/::notice::/' || true
  exit 1
fi

node --experimental-strip-types scripts/gateway-lab/results.mjs "$log"

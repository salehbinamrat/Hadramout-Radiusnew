#!/bin/bash
# Hosted CI only. Docker receives no host paths, sockets or production secrets.
# PID 1 and all services restart inside the disposable Debian container only.
set -Eeuo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_ENVIRONMENT:-} == github-hosted && ${GITHUB_REPOSITORY:-} == salehbinamrat/Hadramout-Radiusnew ]]
[[ $# == 1 && ( $1 == bookworm || $1 == trixie ) ]]
[[ $(pwd -P) == "$(realpath "${GITHUB_WORKSPACE:?}")" && $(git rev-parse HEAD) == "${GITHUB_SHA:?}" ]]
os=$1
lab=$(mktemp -d)
name="hadramout-dell42-${GITHUB_RUN_ID:?}-$os"
cleanup() { docker rm -f "$name" >/dev/null 2>&1 || true; rm -rf -- "$lab"; }
trap cleanup EXIT
trap 'echo "::error::Dell42 systemd container qualification failed at line $LINENO"; docker exec "$name" cat /var/lib/hadramout-update/status.json 2>/dev/null || true' ERR
cat >"$lab/Dockerfile" <<'DOCKER'
ARG DEBIAN_VERSION
FROM debian:${DEBIAN_VERSION}
ENV container=docker
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y systemd systemd-sysv dbus git ca-certificates curl xz-utils openssl sudo python3 build-essential mariadb-server mariadb-client nginx acl redis-server freeradius freeradius-utils freeradius-mysql freeradius-rest rsync procps iproute2 && rm -rf /var/lib/apt/lists/*
RUN cd /tmp && curl -fsSLO https://nodejs.org/dist/v22.24.0/node-v22.24.0-linux-x64.tar.xz && curl -fsSLO https://nodejs.org/dist/v22.24.0/SHASUMS256.txt && awk '$2=="node-v22.24.0-linux-x64.tar.xz"{print}' SHASUMS256.txt >node.sha256 && test "$(wc -l <node.sha256)" = 1 && sha256sum -c node.sha256 && tar --no-same-owner -xJf node-v22.24.0-linux-x64.tar.xz --strip-components=1 -C /usr/local && rm node-v22.24.0-linux-x64.tar.xz SHASUMS256.txt node.sha256 && npm install -g pnpm@11.21.0 pm2@6.0.8 --no-audit --no-fund
STOPSIGNAL SIGRTMIN+3
CMD ["/sbin/init"]
DOCKER
docker build --build-arg "DEBIAN_VERSION=$os" -t "$name" "$lab"
git bundle create "$lab/source.bundle" HEAD
git bundle verify "$lab/source.bundle"
printf '%s\n' "$GITHUB_SHA" >"$lab/target"
touch "$lab/isolated"
# Run the old positive control and the candidate in different guests.
# Each receives a fresh key, baseline installation and database.
for schema in 45 50; do
echo "::notice::Starting signed 43 to $schema on $os"
# Privilege is confined to a disposable hosted runner/container, with no shared
# host mounts. Private cgroup namespace supports systemd without a host cgroup bind.
docker run -d --name "$name" --hostname hadramout-dell42-lab --privileged --cgroupns=private --tmpfs /run --tmpfs /run/lock --memory=6g "$name"
docker cp "$lab/source.bundle" "$name:/opt/source.bundle"
docker cp "$lab/target" "$name:/opt/dell42-target"
docker cp "$lab/isolated" "$name:/opt/dell42-isolated"
docker cp scripts/dell42-worker-guest.sh "$name:/opt/guest.sh"
if [[ $schema == 50 ]]; then docker cp "$lab/isolated" "$name:/opt/plans50-isolated"; fi
docker exec "$name" bash /opt/guest.sh setup
docker exec "$name" bash /opt/guest.sh interrupt
docker exec "$name" test -f /opt/dell42-cut-ready
# Cut the entire guest, including the worker, instead of allowing ExecStopPost
# to clean up. Boot recovery must work with the persisted transaction journal.
docker kill --signal=KILL "$name"
docker start "$name"
docker exec "$name" bash /opt/guest.sh verify-recovery
docker exec "$name" bash /opt/guest.sh verify-success
mkdir -p artifacts/dell42-worker
docker cp "$name:/opt/dell42-result.json" "artifacts/dell42-worker/worker-$os-$schema.json"
if [[ $schema == 45 ]]; then docker rm -f "$name" >/dev/null; fi
done
cp "artifacts/dell42-worker/worker-$os-50.json" "artifacts/dell42-worker/worker-$os.json"

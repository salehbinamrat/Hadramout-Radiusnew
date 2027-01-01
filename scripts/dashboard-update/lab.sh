#!/bin/bash
# No customer credentials, no checkout token, no externally reachable services.
set -Eeuo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_ENVIRONMENT:-} == github-hosted &&
   ${GITHUB_REPOSITORY:-} == salehbinamrat/Hadramout-Radiusnew && $EUID != 0 &&
   $PWD == "${GITHUB_WORKSPACE:?}" && $(git rev-parse HEAD) == "${GITHUB_SHA:?}" ]] || exit 2
case ${1:-} in 12) suite=bookworm ;; 13) suite=trixie ;; *) exit 2 ;; esac
work=${RUNNER_TEMP:?}/update-lab
mkdir -m700 "$work"
trap 'echo "::error::Dashboard Debian $1 runner line $LINENO"' ERR
sudo apt-get -qq update
sudo apt-get -qq install -y --no-install-recommends systemd-container acl
node scripts/dashboard-update/access-lab.mjs
# Never inherit runner config, credentials, remotes or hooks.
git clone -q --no-local --no-checkout . "$work/source"
git -C "$work/source" switch -q -C main "$GITHUB_SHA"
git -C "$work/source" remote set-url origin https://github.com/salehbinamrat/Hadramout-Radiusnew.git
git -C "$work/source" update-ref refs/remotes/origin/main "$GITHUB_SHA"
# On this release boundary, boot the actual post-maintenance installation and
# exercise the reviewed target, including its original tree and archive.
base=$GITHUB_SHA
router_base=903835eb662146e8b6b328b6c2bd9bce95645dda
dell43=6dd1693fdd8b04c7c09eb29862b3311f089741d8
if [[ $(cat VERSION) == 24.0.15 ]]; then
  # Verify the protected boundary separately, then test ordinary signed panel
  # upgrades on the expanded schema using disposable future versions.
  node scripts/panel-switch-lab.mjs 9be538d8c438f72fcfedd1dd7bf0deed3dbee0c7
  echo "The expanded schema requires separate authorization. Dashboard tests start on the candidate."
elif [[ $(cat VERSION) == 24.0.12 ]]; then
  base=$dell43
  git merge-base --is-ancestor "$base" "$GITHUB_SHA"
  git merge-base --is-ancestor 132ec6a625fd5bd6914e47d759cbd352af4e644e "$GITHUB_SHA"
  node scripts/panel-switch-lab.mjs "$base"
elif [[ $(git rev-parse "$GITHUB_SHA^1") == "$router_base" && $(cat VERSION) == 24.0.10 ]]; then
  base=$router_base
  node scripts/panel-switch-lab.mjs "$base"
fi
# Signing is performed before guest creation. No private key or runner
# credentials go into the application or the disposable server.
(
  cd "$work/source"
  env -i PATH="$PATH" HOME="$work" node scripts/dashboard-update/release.mjs "$GITHUB_SHA" "$base"
  [[ $(git rev-parse HEAD) == "$base" ]]
  if [[ "$base" != "$GITHUB_SHA" ]]; then
    [[ $(node -p 'require("../healthy.json").commit') == "$GITHUB_SHA" ]]
    echo "Testing exact offline dashboard transition $base -> $GITHUB_SHA (disposable lab key only)"
  fi
  source frontend/vps-install/radiusplus-authorization.sh
  rp_verify_authorization "$work/authorization" "$(rp_public_pin "$work/authorization/publisher.pem")" "$PWD" "$base"
)
install -m755 "$(command -v node)" "$work/node"
npm install --prefix "$work/tools" --ignore-scripts --no-audit --no-fund pm2@6.0.8 pnpm@11.21.0
cd "$work"
name=dashboard-${GITHUB_RUN_ID:?}-$1
docker pull "debian:$suite-slim"
docker create --name "$name" "debian:$suite-slim" /bin/bash /opt/dashboard-prepare.sh "$base" >/dev/null
trap 'docker rm -f "$name" >/dev/null 2>&1 || true' EXIT
# Keep the test harness outside the pristine installed baseline.
docker cp "$GITHUB_WORKSPACE/scripts/dashboard-update/prepare.sh" "$name:/opt/dashboard-prepare.sh"
docker cp "$GITHUB_WORKSPACE/scripts/dashboard-update/guest.sh" "$name:/opt/dashboard-guest.sh"
docker cp source "$name:/opt/source"
docker cp node "$name:/usr/local/bin/node"
docker cp tools "$name:/opt/tools"
docker start -a "$name"
[[ $(docker inspect -f '{{.State.ExitCode}}' "$name") == 0 ]]
# docker export preserves the entries below /, not the runner's extraction
# directory. This directory becomes / inside nspawn and must belong to root.
sudo install -d -o root -g root -m 0755 root
docker export "$name" | sudo tar --numeric-owner --same-owner -xpf - -C root
docker rm "$name" >/dev/null
trap - EXIT
sudo cp -a authorization root/root/
sudo cp -a fixture.git negative.json healthy.json unhealthy.json healthy.version unhealthy.version root/opt/
sudo chown -R root:root root/root/authorization root/opt/source
for parent in root root/etc; do
  [[ ! -L "$parent" && -d "$parent" && $(stat -c %u "$parent") == 0 ]]
  (( (8#$(stat -c %a "$parent") & 022) == 0 ))
done
sudo rm -f root/.dockerenv root/etc/hosts root/etc/hostname root/etc/resolv.conf
echo hr-update-lab | sudo tee root/etc/hostname >/dev/null
printf '127.0.0.1 localhost hr-update-lab github.com api.github.com\n::1 localhost\n' | sudo tee root/etc/hosts >/dev/null
sudo touch root/etc/resolv.conf
for stage in install verify; do
  echo "$stage" | sudo tee root/etc/update-test >/dev/null
  rc=0
  sudo timeout 3000 systemd-nspawn --quiet --boot --settings=no --private-network --capability=CAP_IPC_LOCK --register=no \
    --link-journal=no --resolv-conf=off --console=pipe --machine=hr-update-lab -D "$work/root" >console 2>&1 || rc=$?
  if [[ $rc != 0 || ! -f root/opt/"$stage".passed ]]; then
    phase=$(sudo cat root/opt/result 2>/dev/null || echo boot)
    [[ "$phase" =~ ^[a-zA-Z0-9._:-]{1,180}$ ]] || phase=unknown
    echo "::error::Debian $1 stage $stage $phase exit $rc"
    exit 1
  fi
done
sudo cat root/opt/evidence >>"$GITHUB_STEP_SUMMARY"

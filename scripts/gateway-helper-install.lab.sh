#!/bin/bash
# Disposable Debian container only. The host never invokes either installer.
# Supply a local test image with python3, sudo, util-linux, openssl, iproute2, wireguard-tools and nftables.
set -euo pipefail
[[ $# == 1 && $1 =~ ^[a-zA-Z0-9][a-zA-Z0-9._/:@-]+$ ]]
dir=$(cd "$(dirname "$0")/../frontend/vps-install" && pwd)
mounts=()
for file in install-remote-site-helper.sh hadramout-remote-site.py hr_gateway.py install-gateway-agent.sh; do
  mounts+=(-v "$dir/$file:/fixture/$file:ro")
done
docker run --rm --pull=never --network none --hostname localhost --cap-drop=NET_RAW --entrypoint /bin/bash -i "${mounts[@]}" "$1" -seu <<'GUEST'
set -o pipefail
[[ -f /.dockerenv && ! -d /run/systemd/system ]]
cd /fixture
state=/var/lib/hadramout-links
helper=/usr/local/sbin/hadramout-remote-site
rule=/etc/sudoers.d/hadramout-remote-site
[[ ! -e $state && ! -e $helper && ! -e $rule ]]
id salfanet >/dev/null 2>&1 || useradd --system salfanet
mkdir -m 700 "$state"
echo 'synthetic gateway' >"$state/gateway"
if bash install-remote-site-helper.sh salfanet; then exit 1; fi
[[ ! -e $helper && ! -e $rule && ! -e $state/dell-host ]] || { echo 'FAIL role check after writes'; exit 1; }
grep -qx 'synthetic gateway' "$state/gateway"
mv "$state/gateway" /tmp/sentinel
ln -s /tmp/no-such-gateway "$state/gateway"
if bash install-remote-site-helper.sh salfanet; then exit 1; fi
[[ ! -e $helper && ! -e $rule ]]
unlink "$state/gateway"
(
  exec 8>/run/hadramout-links-install.lock
  flock -n 8
  if bash install-remote-site-helper.sh salfanet; then exit 1; fi
  [[ ! -e $helper && ! -e $rule ]]
)
mkdir -p /etc/wireguard
echo 'synthetic existing tunnel' > /etc/wireguard/hrwg.conf
echo 'synthetic pairing' > "$state/gw_test"
for attempt in 1 2; do
  bash install-remote-site-helper.sh salfanet
  visudo -cf "$rule"
  echo '{"action":"gateway","op":"preflight","authorized":true}' |
    runuser -u salfanet -- sudo -n -- "$helper" |
    python3 -Ic 'import json,sys
v=json.load(sys.stdin)
assert set(v)=={"ok","action","dellVersion","host","tools"} and v["ok"] and v["host"]
assert v["action"]=="gateway-preflight" and v["tools"]=={"ip":True,"wg":True,"nft":True}
print("PASS installed preflight",v["dellVersion"])'
  grep -qx 'synthetic existing tunnel' /etc/wireguard/hrwg.conf
  grep -qx 'synthetic pairing' "$state/gw_test"
done
if runuser -u salfanet -- sudo -n -- "$helper" extra </dev/null >/dev/null 2>&1; then exit 1; fi
# A gateway setup on the Dell role must stop before touching the module, keys or service unit.
printf '#!/bin/sh\nexit 77\n' >/tmp/systemctl
chmod 755 /tmp/systemctl
digest=$(sha256sum hr_gateway.py | cut -d' ' -f1)
before=$(stat -c '%i' /usr/local/lib/hadramout-links/hr_gateway.py)
if PATH="/tmp:$PATH" bash install-gateway-agent.sh hrwg 10.60.1.1 10.60.1.2 "$digest"; then exit 1; fi
[[ $before == "$(stat -c '%i' /usr/local/lib/hadramout-links/hr_gateway.py)" && ! -e $state/key.pem && ! -e $state/gateway ]]
echo "PASS Debian $(cat /etc/debian_version) host roles, limited sudo, repeat install and preservation"
GUEST

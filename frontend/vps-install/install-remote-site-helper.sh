#!/bin/bash
# Install the narrowly privileged local Dell remote-site helper.
# Run as root from a reviewed copy of the repository; never run via the web service account.
set -euo pipefail
user=${1:-salfanet}
[[ $EUID == 0 && $user =~ ^[a-z_][a-z0-9_-]*$ ]]
uid=$(id -u "$user")
[[ $uid != 0 ]]
command -v visudo >/dev/null
dir=$(dirname "$(realpath "$0")")
lib=/usr/local/lib/hadramout-links
state=/var/lib/hadramout-links
# Serialize both installers. Reject a conflicting role before writing the
# helper, its sudo policy, the shared module or any existing host state.
exec 9>/run/hadramout-links-install.lock
flock -n 9
for root in "$lib" "$state"; do
  [[ ! -L $root && ( ! -e $root || -d $root ) ]]
done
for marker in gateway cert.pem key.pem; do
  [[ ! -e $state/$marker && ! -L $state/$marker ]] || { echo "VPS role detected. Dell helper installation refused." >&2; exit 1; }
done
[[ ! -L $state/dell-host && -f $dir/hr_gateway.py && -f $dir/hadramout-remote-site.py ]]
target=/usr/local/sbin/hadramout-remote-site
temp=$(mktemp)
trap 'unlink "$temp"' EXIT
{
  printf 'Defaults!%s env_reset, secure_path="/usr/sbin:/usr/bin:/sbin:/bin"\n' "$target"
  printf '%s ALL=(root) NOPASSWD: %s ""\n' "$user" "$target"
} >"$temp"
visudo -cf "$temp"
install -o root -g root -m 0755 "$dir/hadramout-remote-site.py" "$target"
install -d -o root -g root -m 0700 /var/backups/hadramout-remote-site
install -d -m 0700 -o root -g root "$lib" "$state"
install -m 0600 /dev/null "$state/dell-host"
install -m 0700 -o root -g root "$dir/hr_gateway.py" "$lib/hr_gateway.py"
if [[ -d /run/systemd/system ]]; then
  cat >/etc/systemd/system/hadramout-links.service <<EOF
[Unit]
Description=Restore Hadramout managed site routes and access rules
After=network-online.target wg-quick.target nftables.service
Wants=network-online.target
[Service]
Type=oneshot
ExecStart=/usr/bin/python3 -I $lib/hr_gateway.py restore
UMask=0077
NoNewPrivileges=yes
ProtectSystem=strict
ReadWritePaths=$state
CapabilityBoundingSet=CAP_NET_ADMIN CAP_NET_RAW
[Install]
WantedBy=multi-user.target
EOF
  systemctl daemon-reload
  systemctl enable hadramout-links.service
fi
install -o root -g root -m 0440 "$temp" /etc/sudoers.d/hadramout-remote-site
echo "Installed $target and /etc/sudoers.d/hadramout-remote-site for user $user"

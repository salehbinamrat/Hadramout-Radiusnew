#!/bin/bash
# Authorised VPS bootstrap only, from a trusted release with its independently approved digest.
set -euo pipefail
umask 077
[[ $EUID == 0 && $# == 4 && $1 =~ ^[a-zA-Z][a-zA-Z0-9_-]{0,14}$ && $4 =~ ^[a-f0-9]{64}$ ]]
for tool in ip nft wg openssl python3 systemctl; do command -v "$tool" >/dev/null; done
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
[[ ! -e $state/dell-host && ! -L $state/dell-host ]] || { echo "Dell role detected. VPS agent installation refused." >&2; exit 1; }
install -d -m 700 "$lib" "$state"
install -m 700 "$dir/hr_gateway.py" "$lib/verified.tmp"
printf '%s  %s\n' "$4" "$lib/verified.tmp" | sha256sum -c - >&2
mv -f "$lib/verified.tmp" "$lib/hr_gateway.py"
if [[ ! -e $state/key.pem && ! -e $state/cert.pem ]]; then
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 365 \
    -subj /CN=hadramout-gateway -keyout "$state/key.pem" -out "$state/cert.pem"
fi
descriptor=$(/usr/bin/python3 -I "$lib/hr_gateway.py" init "$1" "$2" "$3")
cat >/etc/systemd/system/hadramout-gateway.service <<EOF
[Unit]
Description=Hadramout WireGuard gateway protocol v1
After=network-online.target wg-quick@$1.service nftables.service
Wants=network-online.target
[Service]
ExecStart=/usr/bin/python3 -I $lib/hr_gateway.py serve
Restart=on-failure
RestartSec=15
UMask=0077
NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=strict
ProtectHome=yes
ProtectKernelTunables=yes
ProtectKernelModules=yes
ReadWritePaths=$state
CapabilityBoundingSet=CAP_NET_ADMIN CAP_NET_RAW
RestrictAddressFamilies=AF_NETLINK AF_INET AF_UNIX
[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable hadramout-gateway.service >&2
systemctl restart hadramout-gateway.service
systemctl is-active --quiet hadramout-gateway.service
printf '%s\n' "$descriptor"

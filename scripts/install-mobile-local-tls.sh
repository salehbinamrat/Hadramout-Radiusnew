#!/bin/bash
# Run only from the trusted administrator's installer, never a writable app checkout.
set -euo pipefail
# Emit only a stage and a line number. Do not print command lines or process data.
stage=prerequisites
trap 'printf "MOBILE_CERTIFICATE_HOLD=%s.%d\n" "$stage" "$LINENO"' ERR
umask 077
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
user=${1:-salfanet}
[[ $EUID == 0 && $user =~ ^[a-z_][a-z0-9_-]*$ && $# -le 1 ]]
uid=$(id -u "$user")
[[ $uid -gt 0 ]]
for dep in python3 openssl nginx ip systemctl runuser flock; do
    stage="dependency-$dep"
    command -v "$dep" >/dev/null
done
stage=ownership
src=$(cd "$(dirname "$0")" && pwd -P)/mobile-local-tls.py
lib=/usr/local/lib/hadramout-mobile
state=/etc/hadramout-mobile
units=/etc/systemd/system
for path in "$src" "$lib" "$state" "$units"; do
    [[ ! -L $path ]]
    if [[ -e $path ]]; then
        [[ $(stat -c '%u' "$path") == 0 && $((8#$(stat -c '%a' "$path") & 022)) == 0 ]]
    fi
done
stage=provision-lock
exec 8>/run/radiusplus-provision.lock
flock -n 8
if [[ -d /var/lib/hadramout-update/private ]]; then
    exec 9>/var/lib/hadramout-update/private/worker.lock
    flock -n 9
fi
stage=state
install -d -o root -g root -m755 "$lib" "$state"
[[ ! -L $state/lock ]]
exec 7>>"$state/lock"
flock -n 7
stage=install
dir=$(mktemp -d /run/hadramout-tls.XXXXXXXX)
trap 'rm -rf -- "$dir"' EXIT
python3 -I -c 'import ast,sys;ast.parse(open(sys.argv[1]).read())' "$src"
install -o root -g root -m 0555 "$src" "$lib/helper.new"
mv -T "$lib/helper.new" "$lib/helper.py"
cat >"$dir/hadramout-mobile.socket" <<EOF
[Unit]
Description=Hadramout mobile certificate control socket
[Socket]
ListenStream=/run/hadramout-mobile.sock
Accept=yes
SocketUser=$user
SocketMode=0600
RemoveOnStop=yes
MaxConnections=8
[Install]
WantedBy=sockets.target
EOF
cat >"$dir/hadramout-mobile@.service" <<EOF
[Unit]
Description=Restricted Hadramout mobile certificate request
OnFailure=hadramout-mobile-recovery.service
After=hadramout-mobile-boot.service
[Service]
ExecStart=/usr/bin/python3 -I -B $lib/helper.py socket $uid
StandardInput=socket
StandardOutput=null
StandardError=journal
RuntimeMaxSec=100
EOF
cat >"$dir/hadramout-mobile-boot.service" <<EOF
[Unit]
Description=Restore interrupted mobile TLS changes before Nginx
After=local-fs.target
Before=nginx.service
Conflicts=shutdown.target
[Service]
Type=oneshot
ExecStart=/usr/bin/python3 -I -B $lib/helper.py boot
[Install]
WantedBy=multi-user.target
EOF
cat >"$dir/hadramout-mobile-recovery.service" <<EOF
[Unit]
Description=Verify restored listener and refresh the local pairing display
After=nginx.service network-online.target hadramout-update-recover.service
Wants=network-online.target
[Service]
Type=oneshot
ExecStart=/usr/bin/python3 -I -B $lib/helper.py recovery
ExecStart=/usr/bin/python3 -I -B $lib/helper.py console
Restart=on-failure
RestartSec=30s
[Install]
WantedBy=multi-user.target
EOF
for unit in "$dir"/*.service; do
    cat >>"$unit" <<'EOF'
[Service]
SyslogIdentifier=hadramout-mobile
UMask=0077
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=read-only
PrivateTmp=yes
ProtectKernelModules=yes
ProtectKernelTunables=yes
ProtectControlGroups=yes
RestrictSUIDSGID=yes
RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6 AF_NETLINK
ReadWritePaths=/etc/hadramout-mobile /etc/ssl/private /etc/ssl/certs /run -/var/log/nginx -/var/lib/nginx -/var/lib/hadramout-update/private
TimeoutStartSec=90
EOF
done
install -o root -g root -m644 "$dir"/hadramout-mobile* "$units/"
stage=systemd
systemctl daemon-reload
systemctl enable hadramout-mobile-boot.service hadramout-mobile-recovery.service hadramout-mobile.socket
systemctl restart hadramout-mobile.socket
flock -u 7
flock -u 8
if [[ -d /var/lib/hadramout-update/private ]]; then flock -u 9; fi
stage=recovery
systemctl start hadramout-mobile-recovery.service
stage=socket
runuser -u "$user" -- python3 -I - <<'PY'
import json,socket
with socket.socket(socket.AF_UNIX) as s:
    s.settimeout(15)
    s.connect('/run/hadramout-mobile.sock')
    s.sendall(b'{"action":"status"}\n')
    reply = json.loads(s.makefile().readline(8192))
    if 'checks' not in reply:
        if reply.get('state') in ('BUSY','INPUT','PERMISSIONS','CHECK_FAILED','DENIED'):
            print('MOBILE_CERTIFICATE_CHECK='+reply['state'])
        raise SystemExit('Mobile TLS control unavailable')
PY
echo 'MOBILE_CERTIFICATE_SERVICE=READY'

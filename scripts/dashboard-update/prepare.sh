#!/bin/bash
set -Eeuo pipefail
trap 'echo "::error::Guest preparation line $LINENO"' ERR
[[ -f /.dockerenv && $EUID == 0 && ! -e /var/www/salfanet-radius && -d /opt/source/.git ]]
export DEBIAN_FRONTEND=noninteractive
apt-get -o Acquire::Retries=4 -o APT::Update::Error-Mode=any update -qq
apt-get -o Acquire::Retries=4 install -qq -y --no-install-recommends \
  systemd-sysv mariadb-server mariadb-client git redis-server redis-tools nginx freeradius freeradius-utils \
  curl openssl ca-certificates python3 procps util-linux iproute2 sudo passwd hostname tzdata rsync \
  gcc g++ make chromium fonts-noto-core >/dev/null
# Use a supported synchronous I/O path in the private systemd namespace.
# No host syscall exemptions and no changes to production database defaults.
printf '[mariadbd]\ninnodb-use-native-aio=0\n' >/etc/mysql/mariadb.conf.d/99-lab.cnf
test -d /var/lib/mysql/mysql
# /run is a new tmpfs on each nspawn boot. Provision the socket directory
# as part of the Debian service, not in the image layer hidden by tmpfs.
mkdir -p /etc/systemd/system/mariadb.service.d
printf '[Service]\nRuntimeDirectory=mysqld\nRuntimeDirectoryMode=0755\n' >/etc/systemd/system/mariadb.service.d/socket.conf
: >/etc/machine-id
rm -f /var/lib/dbus/machine-id /usr/sbin/policy-rc.d
rm -rf /var/lib/apt/lists/*
ln -s /opt/tools/node_modules/.bin/pnpm /usr/local/bin/pnpm
ln -s /opt/tools/node_modules/.bin/pm2 /usr/local/bin/pm2
useradd -m -s /usr/sbin/nologin salfanet
app=/var/www/salfanet-radius
chown -R root:root /opt/source
cp -a /opt/source "$app"
chown -R salfanet:salfanet "$app"
cd "$app"
base=$(runuser -u salfanet -- git rev-parse HEAD)
[[ "$base" =~ ^[0-9a-f]{40}$ && $base == "$1" && $(git -C /opt/source rev-parse HEAD) == "$base" ]] ||
  { echo '::error::Guest build source mismatch'; exit 1; }
# Warm the unprivileged account only. All subsequent builds have loopback alone.
runuser -u salfanet -- env NEXT_PUBLIC_HADRAMOUT_BUILD_COMMIT="$base" \
  DATABASE_URL=mysql://build:build@127.0.0.1:1/build NEXT_TELEMETRY_DISABLED=1 NEXTAUTH_URL=http://127.0.0.1 \
  SERVER_API_URL=http://127.0.0.1:3001 NEXTAUTH_SECRET="$(openssl rand -hex 32)" CRON_SECRET="$(openssl rand -hex 32)" bash -e <<'BUILD'
trap 'echo "::error::Guest build line $LINENO"' ERR
pnpm install --frozen-lockfile
pnpm --filter @salfanet/shared-types build
pnpm --filter @salfanet/backend exec prisma generate
for part in backend frontend; do
  pnpm --filter "@salfanet/$part" build
  output="$part/.next/standalone/$part"
  if ! grep -rFl --include='*.js' "$NEXT_PUBLIC_HADRAMOUT_BUILD_COMMIT" "$output/.next/server" >/dev/null; then
    echo "::error::Missing $part build fingerprint"
    exit 1
  fi
  mkdir -p "$output/.next" "$output/public"
  cp -a "$part/.next/static" "$output/.next/"
  if [[ -d $part/public ]]; then cp -a "$part/public/." "$output/public/"; fi
  rm -rf "$part/.next/cache"
done
BUILD
cat > /etc/systemd/system/qualification.service <<'UNIT'
[Unit]
After=mariadb.service redis-server.service nginx.service freeradius.service pm2-salfanet.service
[Service]
Type=oneshot
ExecStart=/bin/bash /opt/source/scripts/dashboard-update/guest.sh
TimeoutStartSec=48min
[Install]
WantedBy=multi-user.target
UNIT
systemctl enable qualification mariadb redis-server nginx freeradius

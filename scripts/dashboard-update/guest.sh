#!/bin/bash
# Only for the disposable nspawn root built by lab.sh.
set -Eeuo pipefail
[[ $EUID == 0 && $(hostname) == hr-update-lab && $(ls /sys/class/net) == lo &&
   -f /etc/update-test && -f /run/systemd/container && $(cat /run/systemd/container) == systemd-nspawn ]] || exit 2
stage=$(cat /etc/update-test)
[[ $stage == install || $stage == verify ]] || exit 2
marker() { echo "$1" >/opt/result; }
part=begin
trap 'marker "$part.$LINENO"' ERR
trap 'systemctl poweroff --no-block' EXIT
export PATH=/usr/sbin:/usr/bin:/sbin:/bin:/usr/local/bin
app=/var/www/salfanet-radius
lab=/opt/source/scripts/dashboard-update
installer=/opt/source/frontend/vps-install/install-radiusplus-debian.sh
as_app() { runuser -u salfanet -- env HOME=/home/salfanet PATH="$PATH" "$@"; }
static_health() {
  local html ext url result
  html=$(curl --noproxy '*' -fsS -m 10 http://127.0.0.1:3000/admin/login)
  for ext in js css; do
    url=$(grep -oE "/_next/static/[A-Za-z0-9_./~-]+\\.$ext" <<< "$html" | sed -n '1p')
    [[ -n $url ]]
    result=$(curl --noproxy '*' -fsS -m 10 -o /dev/null -w '%{http_code} %{content_type}' "http://127.0.0.1$url")
    if [[ $ext == js ]]; then
      [[ $result == '200 application/javascript'* || $result == '200 text/javascript'* ]]
    else
      [[ $result == '200 text/css'* ]]
    fi
    cmp <(curl --noproxy '*' -fsS -m 10 "http://127.0.0.1$url") "$app/frontend/.next/${url#/_next/}"
  done
  for secret in .env frontend/.env ecosystem.config.js; do
    if runuser -u www-data -- test -r "$app/$secret"; then return 1; fi
  done
}
live() {
  for i in {1..45}; do
    if curl --noproxy '*' -m 5 -fsS http://127.0.0.1:3001/api/health | grep -q "$1" &&
       curl --noproxy '*' -m 5 -fsS http://127.0.0.1:3000/api/hadramout-health | grep -q "$1"; then return; fi
    sleep 2
  done
  local endpoint code
  for endpoint in 3000/api/hadramout-health 3001/api/health; do
    code=$(curl --noproxy '*' -s --max-time 4 -o /dev/null -w '%{http_code}' "http://127.0.0.1:$endpoint" || true)
    part="$part.${endpoint%%/*}.${code:-000}"
  done
  return 1
}
radius() {
  local kind
  radtest -t pap update-fixture offline-only 127.0.0.1 0 testing123 | grep 'Access-Accept' >/dev/null
  for kind in Start Interim-Update Stop; do
    printf 'User-Name = update-fixture\nNAS-IP-Address = 127.0.0.1\nAcct-Session-Id = "%s"\nAcct-Status-Type = %s\n' "$1" "$kind" |
      radclient 127.0.0.1 acct testing123 | grep 'Accounting-Response' >/dev/null
  done
  grep -rh "Acct-Session-Id = \"$1\"" /var/log/freeradius/radacct | wc -l | grep -qx 3
}
cd "$app"
base=$(as_app git rev-parse HEAD)
marker "$stage"
install -d -m755 -o mysql -g mysql /run/mysqld
for unit in mariadb redis-server nginx freeradius; do
  if ! systemctl start "$unit" || ! systemctl is-active --quiet "$unit"; then
    part="$unit.$(systemctl show "$unit" -p Result --value).$(systemctl show "$unit" -p ExecMainStatus --value)"
    if [[ $unit == mariadb && $stage == install ]]; then
      # Before creating any accounts. Export a bounded error class only.
      reason=$(journalctl -b -u mariadb -o cat --no-pager | grep -Ei 'error|failed' |
        grep -Eio "permission denied|cannot allocate memory|operation not permitted|no space left|innodb|unknown variable|unknown option|socket|aria engine|privilege tables|file not found|no such file|errno.?[0-9]+|address already in use|io_uring|cannot assign requested address|can't create|can't open|galera|wsrep|signal [0-9]+|read-only file system" |
        sort -u | tr -cd 'A-Za-z0-9_' | head -c100 || :)
      part="$part.$reason"
    fi
    false
  fi
done
part=socket
mariadb --no-defaults --protocol=socket -uroot -e 'SELECT 1'
if [[ $stage == install ]]; then
  part=database
  mkdir -p /etc/wireguard /etc/letsencrypt
  openssl rand -hex 32 >/etc/wireguard/synthetic.conf
  install -d -m700 /var/lib/hadramout-links
  openssl rand -hex 32 >/var/lib/hadramout-links/synthetic
  install -d -o salfanet -g salfanet logs /var/data/salfanet/{baileys_auth,uploads}
  cp deploy/ecosystem.config.js ecosystem.config.js
  # PM2 resurrects the saved per-process environment rather than re-reading
  # the unit's environment. Pass the fixture public CA at initial spawn too.
  printf '\nfor (const app of module.exports.apps) app.env.NODE_EXTRA_CA_CERTS = "/opt/tls.crt";\n' >> ecosystem.config.js
  secret=$(openssl rand -hex 24)
  mariadb --no-defaults --protocol=socket -uroot <<SQL
CREATE DATABASE update_lab CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER 'lab'@'127.0.0.1' IDENTIFIED BY '$secret';
GRANT ALL PRIVILEGES ON update_lab.* TO 'lab'@'127.0.0.1';
SQL
  install -m600 -o salfanet -g salfanet /dev/null .env
  cat >.env <<ENV
DATABASE_URL=mysql://lab:$secret@127.0.0.1:3306/update_lab
NEXTAUTH_SECRET=$(openssl rand -hex 32)
CRON_SECRET=$(openssl rand -hex 32)
AGENT_JWT_SECRET=$(openssl rand -hex 32)
NEXTAUTH_URL=http://127.0.0.1
SERVER_API_URL=http://127.0.0.1:3001
BACKEND_URL=http://127.0.0.1:3001
ALLOWED_ORIGINS=http://127.0.0.1
TRUSTED_PROXIES=127.0.0.1,::1
NEXT_TELEMETRY_DISABLED=1
TZ=Asia/Aden
UPLOAD_DIR=/var/data/salfanet/uploads
ENV
  for dir in backend frontend; do
    ln -s ../.env "$dir/.env"
    install -m600 -o salfanet -g salfanet .env "$dir/.next/standalone/$dir/.env"
  done
  (cd backend && as_app env CHECKPOINT_DISABLE=1 node node_modules/prisma/build/index.js migrate deploy)
  as_app node --env-file=.env "$lab/browser.mjs" seed
  part=proxy
  # Stock files from a legacy host. No production listener or system CA is modified.
  # Debian's ssl-cert group needs traversal for the FreeRADIUS test key.
  # Never change the owner or mode of the shared directory.
  test -d /etc/ssl/private
  ssl_dir=$(stat -c '%u:%g:%a' /etc/ssl/private)
  openssl req -x509 -newkey rsa:2048 -nodes -days 365 \
    -subj /CN=localhost/O=SalfaNet/C=ID -keyout /etc/ssl/private/nginx-selfsigned.key \
    -out /etc/ssl/certs/nginx-selfsigned.crt >/dev/null 2>&1
  cat >/etc/nginx/sites-enabled/default <<'NGINX'
server {
  listen 127.0.0.1:80 default_server;
  server_name 127.0.0.1;
  proxy_set_header Host $host;
  proxy_set_header X-Real-IP $remote_addr;
  proxy_set_header X-Forwarded-For $remote_addr;
  proxy_set_header X-Forwarded-Proto $scheme;
  location /api/auth/ { proxy_pass http://127.0.0.1:3000; }
  location = /api/hadramout-health { proxy_pass http://127.0.0.1:3000; }
  location /api/ { proxy_pass http://127.0.0.1:3001; }
  location /_next/static/ { alias /var/www/salfanet-radius/frontend/.next/static/; }
  location / { proxy_pass http://127.0.0.1:3000; }
}
NGINX
  printf '\nupdate-fixture Cleartext-Password := "offline-only"\n' >>/etc/freeradius/3.0/mods-config/files/authorize
  systemctl restart nginx freeradius
  part=publisher
  cd /opt/source
  source frontend/vps-install/radiusplus-authorization.sh
  test "$(git rev-parse HEAD)" = "$base"
  test "$(git symbolic-ref --short HEAD)" = main
  test "$(git rev-parse --is-shallow-repository)" = false
  git merge-base --is-ancestor "$base" refs/remotes/origin/main
  git diff --quiet --no-ext-diff HEAD --
  git diff --quiet --cached HEAD --
  pin=$(rp_public_pin /root/authorization/publisher.pem)
  rp_verify_authorization /root/authorization "$pin" "$PWD" "$base"
  part=fixture
  useradd -r -s /usr/sbin/nologin fixture
  chown -R fixture:fixture /opt/fixture.git
  openssl req -x509 -newkey rsa:2048 -nodes -keyout /opt/tls.key -out /opt/tls.crt -days 1 \
    -subj '/CN=offline-fixture' -addext 'subjectAltName=DNS:github.com,DNS:api.github.com'
  chown fixture:fixture /opt/tls.key
  install -m644 /opt/tls.crt /usr/local/share/ca-certificates/fixture.crt
  update-ca-certificates
  # Trust only in this isolated, no-NIC test machine. Keep TLS verification enabled.
  install -d /etc/systemd/system/{hadramout-update,pm2-salfanet}.service.d
  for service in hadramout-update pm2-salfanet; do
    printf '[Service]\nEnvironment=NODE_EXTRA_CA_CERTS=/opt/tls.crt\n' >"/etc/systemd/system/$service.service.d/fixture.conf"
  done
  part=pm2
  cd "$app"
  (
    export APP_DIR="$app" APP_USER=salfanet APP_GROUP=salfanet
    source /opt/source/frontend/vps-install/install-pm2.sh
    install_pm2
    start_pm2_app
  )
  as_app pm2 kill
  systemctl daemon-reload
  systemctl start pm2-salfanet
  live "$base"
  part=static-before
  # Reproduce Dell's old 0700 build and its existing, directory-only ACL fix.
  chmod 700 "$app" frontend frontend/.next
  path=$(find frontend/.next/static -name '*.js' -type f -print -quit)
  [[ -n $path && $(curl --noproxy '*' -sS -o /dev/null -w '%{http_code}' "http://127.0.0.1/_next/${path#frontend/.next/}") == 403 ]]
  setfacl -m u:www-data:--x "$app" frontend frontend/.next
  find frontend/.next/static -type d -exec setfacl -m u:www-data:--x {} +
  static_health
  part=pin
  if bash "$installer" --configure-updates /root/authorization "$(printf '%064d' 0)" >/opt/wrong-pin 2>&1; then
    false
  fi
  grep -q '^HOLD  تحقق من إذن التثبيت' /opt/wrong-pin
  test ! -e /etc/hadramout-update
  test ! -e /usr/local/lib/hadramout-update
  part=supervisor
  if ! bash "$installer" --configure-updates /root/authorization "$(sha256sum </root/authorization/publisher.pem | cut -d' ' -f1)" >/opt/provision; then
    if grep -qx INSTALL_AUTHORIZATION=PASS /opt/provision; then
      part=installed-host
      if ! as_app git diff --quiet HEAD; then part=installed-dirty; fi
      if as_app git ls-files --others --exclude-standard | grep -Ev '^(ecosystem.config.js|INSTALLATION_INFO.txt)$' | grep . >/dev/null; then part=installed-extra; fi
      if [[ -d /etc/hadramout-update ]]; then part=apply; fi
      if grep -qx SUPERVISOR=INSTALLED /opt/provision; then
        part=mobile-install
        hold=$(sed -nE 's/^MOBILE_CERTIFICATE_HOLD=([a-z0-9-]+[.][0-9]+)$/\1/p' /opt/provision | tail -1)
        check=$(sed -nE 's/^MOBILE_CERTIFICATE_CHECK=([A-Z_]{2,24})$/\1/p' /opt/provision | tail -1)
        part="$part.${hold:-unknown}.${check:-none}"
        if [[ $hold == recovery.* || $hold == socket.* ]]; then
          rc=$(systemctl show -p ExecMainStatus --value hadramout-mobile-recovery.service || :)
          diagnostic=$(journalctl -b -t hadramout-mobile -o cat --no-pager |
            grep -E '^MOBILE_TLS_[A-Z0-9_]{3,68}$' | tail -1 || :)
          tag=$(journalctl -b -u 'hadramout-mobile*' -o cat --no-pager |
            grep -Eo 'status=[0-9]+/[A-Z_]+|PERMISSIONS|CHECK_FAILED|BUSY|DENIED|RECOVERY|Permission denied|Connection reset|No such file|Read-only file system' |
            tail -1 | tr -cd 'A-Za-z0-9_' || :)
          part="$part.${rc:-0}.${diagnostic:-${tag:-other}}"
          if [[ ! $diagnostic ]]; then
            # Compare against a non-mutating CLI check inside the guest, same account and interpreter.
            result=$(/usr/bin/python3 -IB /usr/local/lib/hadramout-mobile/helper.py --json status 2>/dev/null |
              python3 -c 'import json,sys;print(json.load(sys.stdin)["state"])' 2>/dev/null || :)
            if [[ $result =~ ^[A-Z_]{2,24}$ ]]; then part="$part.$result"; fi
          fi
        fi
      fi
    fi
    false
  fi
  part=mobile-maintenance
  sha256sum /etc/ssl/certs/nginx-selfsigned.crt /etc/ssl/private/nginx-selfsigned.key \
    /etc/hadramout-update/publisher.pem /usr/local/lib/hadramout-update/worker.sh >/root/mobile-before
  if bash "$installer" --repair-mobile /root/authorization "$(printf '%064d' 0)" >/opt/mobile-refused 2>&1; then
    false
  fi
  # Rehearse missing service recovery after enrollment without replacing the app.
  systemctl stop hadramout-mobile.socket
  mv /usr/local/lib/hadramout-mobile/helper.py /root/previous-helper
  bash "$installer" --repair-mobile /root/authorization "$(sha256sum </root/authorization/publisher.pem | cut -d' ' -f1)" >/opt/mobile-repair
  grep -qx 'MOBILE_CERTIFICATE_SERVICE=READY' /opt/mobile-repair
  cmp -s /root/previous-helper /usr/local/lib/hadramout-mobile/helper.py
  test "$(stat -c '%u:%g:%a' /etc/ssl/private)" = "$ssl_dir"
  sha256sum --check --status /root/mobile-before
  sha256sum .env ecosystem.config.js /etc/wireguard/synthetic.conf /var/lib/hadramout-links/synthetic /etc/hadramout-update/publisher.pem >/root/snapshot
  printf 'Debian %s, Node %s, pnpm %s, systemd %s, %s, base %s\n' "$(cat /etc/debian_version)" \
    "$(node -v)" "$(pnpm -v)" "$(systemctl --version | head -1)" "$(mariadb --version)" "$base" >/opt/evidence
else
  part=mobile-tls
  systemctl is-enabled --quiet hadramout-mobile.socket
  systemctl is-active --quiet hadramout-mobile.socket
  [[ -S /run/hadramout-mobile.sock && ! -e /etc/hadramout-mobile/pairing.json ]]
  as_app python3 -I -c 'import json, socket
with socket.socket(socket.AF_UNIX) as s:
    s.settimeout(15)
    s.connect("/run/hadramout-mobile.sock")
    s.sendall(b"{\"action\":\"status\"}\n")
    if "checks" not in json.loads(s.makefile().readline(8192)): raise SystemExit(1)'
  part=readiness
  live "$base"
  test -f /run/hadramout-update-verified.pem
  # A live HTTP listener may precede the other two PM2 workers and the
  # oneshot verifier. Require two complete clean reads without mutations.
  passes=0
  for i in {1..12}; do
    if bash "$installer" --check-updates >/opt/report 2>/opt/pre-error; then
      passes=$((passes+1))
      if (( passes == 2 )); then break; fi
    else
      passes=0
    fi
    sleep 3
  done
  if (( passes != 2 )); then
    part="precheck.$(awk -F= '$2=="HOLD"{print $1;exit}' /opt/report)"
    if grep -q 'PM2' /opt/pre-error; then part="$part.pm2"; fi
    if grep -qi 'sudo' /opt/pre-error; then part="$part.sudo"; fi
    part="$part.$(awk -F= '$1=="POSTBOOT"{s=$2}END{print s}' /opt/report)"
    false
  fi
  grep -qx RESULT=PRECHECK_ONLY /opt/report
  test ! -e /var/lib/hadramout-update/status.json
  part=radius
  radius initial
  part=mirror
  systemd-run -p User=fixture -p AmbientCapabilities=CAP_NET_BIND_SERVICE -p WorkingDirectory=/opt \
    --unit=offline-fixture /usr/local/bin/node "$lab/origin.mjs"
  sleep 2
  for kind in healthy unhealthy; do
    cd /opt
    cp "$kind.json" release.json
    target=$(node -p 'require("./release.json").commit')
    runuser -u fixture -- git --git-dir=/opt/fixture.git update-ref refs/tags/server-approved "$target"
    runuser -u fixture -- git --git-dir=/opt/fixture.git update-ref refs/heads/main "$target"
    cd "$app"
    part="git.$kind"
    as_app git ls-remote --exit-code origin refs/tags/server-approved | grep "$target"
    part="signature.$kind"
    digest=$(node -p 'require("/opt/release.json").archiveSha256')
    NODE_EXTRA_CA_CERTS=/opt/tls.crt node /usr/local/lib/hadramout-update/verify-approval.mjs "$target" "$digest" >/dev/null
    if [[ $kind == healthy ]]; then
      part=rejections
      NODE_EXTRA_CA_CERTS=/opt/tls.crt node "$lab/rejections.mjs"
      state=/var/lib/hadramout-update
      test ! -e "$state/status.json"
      # Constrain only the unused backup filesystem in this disposable guest.
      # Do not fill the host disk or modify a real backup.
      part=capacity
      mount -t tmpfs -o size=16m,nosuid,nodev,noexec,mode=755 tmpfs "$state"
      install -d -m700 "$state/private"
      if ! as_app node --env-file=.env "$lab/browser.mjs" restricted; then
        part="$part.$(cat /home/salfanet/step || echo start)"
        false
      fi
      test ! -e "$state/status.json"
      umount "$state"
      test ! -e "$state/status.json"
      part=interruption
      if ! as_app node "$lab/browser.mjs" interrupted; then
        part="$part.$(cat /home/salfanet/step || echo start)"
        false
      fi
      # Wait until Next.js has actually started writing the new build, before swap.
      part=build
      for i in {1..180}; do
        if compgen -G "/var/www/.hadramout-stage-$target-*/backend/.next" >/dev/null; then break; fi
        sleep 1
      done
      compgen -G "/var/www/.hadramout-stage-$target-*/backend/.next" >/dev/null
      grep -q '"step":"stage"' "$state/status.json"
      grep -q "\"targetCommit\":\"$target\"" "$state/status.json"
      test ! -e "$state/private/swap.journal"
      # Target only the guest's verified supervisor while Next.js is building.
      # The full cgroup test remains in safe-update/systemd-request-test.sh.
      part=worker
      worker=$(systemctl show -p MainPID --value hadramout-update.service)
      [[ "$worker" =~ ^[1-9][0-9]*$ && "$worker" -gt 1 ]]
      mapfile -d '' -t args <"/proc/$worker/cmdline"
      [[ ${#args[@]} == 2 && ${args[0]} == /bin/bash && ${args[1]} == /usr/local/lib/hadramout-update/worker.sh ]]
      test "$(systemctl show -p MainPID --value hadramout-update.service)" = "$worker"
      part=stop
      kill -s KILL "$worker"
      for i in {1..45}; do
        if systemctl is-failed --quiet hadramout-update.service && grep -q '"errorCode":"interrupted"' "$state/status.json"; then break; fi
        sleep 1
      done
      systemctl is-failed --quiet hadramout-update.service
      test "$(systemctl show -p ExecMainStatus --value hadramout-update.service)" = 9
      test ! -e "/proc/$worker"
      grep -q '"phase":"error"' "$state/status.json"
      grep -q '"errorCode":"interrupted"' "$state/status.json"
      test ! -e "$state/private/swap.journal"
      test "$(find "$state/private" -name 'op-*.json' | wc -l)" -eq 1
      test "$(as_app git rev-parse HEAD)" = "$base"
      live "$base"
      sha256sum -c /root/snapshot
      radius interrupted
      echo "Rejected seven invalid manifests, revoked authority and low disk. Lost ACK, interrupted build and original system verified." >>/opt/evidence
    fi
    part="browser.$kind"
    if ! as_app node "$lab/browser.mjs" "$kind"; then
      part="$part.$(cat /home/salfanet/step || echo start)"
      false
    fi
    # Re-enter by path, the old cwd still points into the previous directory.
    cd / && cd "$app"
    if [[ $kind == healthy ]]; then expected=$target; fi
    part="integrity.$kind"
    [[ $(as_app git rev-parse HEAD) == "$expected" && $(cat VERSION) == "$(cat /opt/healthy.version)" ]]
    live "$expected"
    part="static.$kind"
    static_health
    applied_count=$(mariadb -BN update_lab -e 'SELECT COUNT(*) FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL')
    if [[ $(cat /opt/source/VERSION) == 24.0.15 ]]; then
      # Check every applied name, digest and completion against the lab source,
      # including after a rollback of the application on the expanded schema.
      mariadb -BN update_lab -e "SELECT migration_name,checksum,IF(finished_at IS NULL,0,1),
        DATE_FORMAT(started_at,'%Y%m%d%H%i%s.%f') FROM _prisma_migrations
        WHERE rolled_back_at IS NULL ORDER BY started_at" |
        as_app node /opt/source/deploy/check-migration-history.mjs complete
    else
      [[ $applied_count == 43 ]]
    fi
    part="snapshot.$kind"
    sha256sum -c /root/snapshot
    radius "$kind"
    [[ $(mariadb -BN update_lab -e "SELECT COUNT(*) FROM admin_users WHERE username='update-lab'") == 1 ]]
    test ! -e /var/lib/hadramout-update/private/swap.journal
    echo "Test $kind requested $target running $expected. Nginx JS/CSS, private config, $applied_count migrations, gateway sentinel and RADIUS passed." >>/opt/evidence
  done
fi
touch /opt/"$stage".passed

#!/bin/bash
# Disposable systemd container ONLY. Real worker, services and synthetic accounts.
set -Eeuo pipefail
umask 077
[[ $EUID == 0 && -e /.dockerenv && $(hostname) == hadramout-dell42-lab && $(ps -p 1 -o comm=) == systemd ]]
[[ -f /opt/dell42-isolated && -f /etc/debian_version ]]
root=/root/dell42-source
plans=false
expected_schema=45
if [[ -f /opt/plans50-isolated ]]; then plans=true; expected_schema=50; fi
app=/var/www/salfanet-radius
lib=/usr/local/lib/hadramout-update
state=/var/lib/hadramout-update
private=$state/private
base=9be538d8c438f72fcfedd1dd7bf0deed3dbee0c7
user=labapp
proof_dir="/etc/systemd/system/hadramout-update-verify@$user.service.d"
proof="$proof_dir/radiusplus.conf"
check_presence() {
  [[ $(sql "SELECT COUNT(*) FROM starlink_bills WHERE accountId='prior' AND review=1 AND origin='LEGACY'") == 1 ]]
  [[ $(sql "SELECT COUNT(*) FROM starlink_accounts WHERE id='prior' AND balances IS NULL AND verifiedAt IS NULL") == 1 ]]
  [[ $(sql "SELECT COUNT(*) FROM voucher_nas_access WHERE voucherId='prior' AND routerId='owner44'") == 1 ]]
  [[ $(sql "SELECT COUNT(*) FROM hotspot_vouchers WHERE id='prior' AND routerId='owner44' AND status='WAITING'") == 1 ]]
}
check_boot_proof() {
  cmp -s "$proof" /opt/dell42-proof.original &&
    [[ $(systemctl show "hadramout-update-verify@$user.service" -p Result --value) == success ]] &&
    cmp -s /etc/hadramout-update/publisher.pem /run/hadramout-update-verified.pem
}
expect_dropin_denial() {
  systemctl daemon-reload
  if bash "$root/scripts/install-dell42-maintenance.sh" /root/dell42-bundle >/opt/dell42-denied.log 2>&1; then
    echo '::error::Untrusted service override accepted'
    exit 1
  fi
  grep -qx MAINTENANCE_RECOVERY_DROPIN_HOLD /opt/dell42-denied.log
  sha256sum -c /opt/dell42-worker-before
  [[ ! -e $private/dell42-install.pending && ! -e $private/dell42-maintenance.json ]]
}
as_app() { runuser -u "$user" -- env -i HOME=/home/labapp USER=labapp LOGNAME=labapp PATH=/usr/sbin:/usr/bin:/sbin:/bin:/usr/local/bin LANG=C.UTF-8 COREPACK_ENABLE_DOWNLOAD_PROMPT=0 "$@"; }
sql() { mariadb --protocol=socket -uroot -BN dell42_lab -e "$1"; }
central_reply() {
  local expected=$1 result=$2 rc=$3
  # Same first-send checks as gateway-lab/radius.sh; r=2 avoids radclient's
  # known r=1 response-poll race, without permitting retries to count as success.
  if [[ $(grep -c '^Sent ' <<<"$result") != 1 ]] ||
     [[ $(grep -c "^Received $expected " <<<"$result") != 1 ]] ||
     ! grep -Eq '^[[:space:]]*Lost[[:space:]]*:[[:space:]]*0$' <<<"$result" ||
     { ((rc != 0)) && [[ $expected != Access-Reject ]]; }; then
    echo "::error::Central RADIUS fixture expected $expected on first send (exit $rc)"
    return 1
  fi
}
central_auth() {
  local expected=$1 answer rc=0
  answer=$(printf 'User-Name = "dell42-central"\nUser-Password = "lab-only-42"\nNAS-IP-Address = 127.0.0.1\nNAS-Port = 0\nMessage-Authenticator = 0x00\n' |
    radclient -S /opt/dell42-radius-secret -r 2 -t 6 -s 127.0.0.1 auth 2>&1) || rc=$?
  central_reply "$expected" "$answer" "$rc"
}
central_accounting() {
  local kind=$1 octets=$2 answer rc=0 high=1 seconds=120 output=500
  local session=${3:-dell42-maintenance-outage} policy=${4:-receipt}
  if [[ $kind == Start ]]; then high=0; seconds=0; output=0; fi
  answer=$(printf 'User-Name = "dell42-central"\nNAS-IP-Address = 127.0.0.1\nNAS-Port = 12\nMessage-Authenticator = 0x00\nAcct-Session-Id = "%s"\nAcct-Status-Type = %s\nAcct-Session-Time = %s\nAcct-Input-Octets = %s\nAcct-Input-Gigawords = %s\nAcct-Output-Octets = %s\nFramed-IP-Address = 192.0.2.10\nFramed-Protocol = PPP\n' "$session" "$kind" "$seconds" "$octets" "$high" "$output" |
    radclient -S /opt/dell42-radius-secret -r 2 -t 6 -s 127.0.0.1 acct 2>&1) || rc=$?
  if [[ $policy == deny ]]; then
    [[ $rc != 0 && $answer != *Received* && $(grep -c '^Sent Accounting-Request ' <<<"$answer") == 2 ]]
    [[ $(sql "SELECT COUNT(*) FROM radacct WHERE acctsessionid='$session'") == 0 ]]
    return
  fi
  if ! central_reply Accounting-Response "$answer" "$rc"; then
    # Keep the final acceptance gate FAILED, but collect SQL and independent
    # recovery evidence instead of abandoning the rest of the isolated test.
    touch /opt/dell42-accounting-ack-hold
  fi
  local expected=$((4294967296*high+octets)) closed=0
  if [[ $kind == Stop ]]; then closed=1; fi
  [[ $(sql "SELECT COUNT(*) FROM radacct WHERE acctsessionid='$session'") == 1 ]]
  [[ $(sql "SELECT COUNT(*) FROM radacct WHERE acctsessionid='$session' AND username='dell42-central' AND nasipaddress='127.0.0.1' AND COALESCE(acctinputoctets,0)=$expected AND (acctstoptime IS NOT NULL)=$closed") == 1 ]]
  # Repeated receipts belong in the log. GitHub caps step annotations,
  # so reserve notices for the two machine-readable reports.
  echo "Synthetic SQL receipt verified: stage=$kind rows=1 inputBytes=$expected closed=$closed"
}
check_plans() {
  [[ $(sql "SELECT COUNT(*) FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL") == 50 ]]
  [[ $(sql "SELECT COUNT(*) FROM information_schema.triggers WHERE trigger_schema=DATABASE() AND trigger_name IN ('immutable_plan_terms','keep_voucher_retired')") == 2 ]]
  [[ $(sql 'SELECT EXISTS(SELECT 1 FROM plan_editions) OR EXISTS(SELECT 1 FROM plan_destinations) OR EXISTS(SELECT 1 FROM plan_policies)') == 0 ]]
}
check_site() {
  for path in /etc/freeradius/3.0/sites-{enabled,available}/default; do
    [[ ! -L $path && $(stat -c '%U:%G:%a' "$path") == freerad:freerad:640 ]]
    cmp "$root/backend/freeradius-config/sites-enabled/default" "$path"
  done
}
test_sql_failure() {
  # An isolated, non-transactional counter survives the forced INSERT failure.
  # A timeout by itself would not prove the request actually reached SQL.
  local log=/var/log/nginx/dell42-accounting.log before
  before=$(wc -l <"$log")
  mariadb -uroot dell42_lab <<'SQL'
CREATE TABLE dell42_attempt (seen INT NOT NULL) ENGINE=MyISAM;
INSERT INTO dell42_attempt VALUES (0);
DELIMITER //
CREATE TRIGGER dell42_block BEFORE INSERT ON radacct FOR EACH ROW
BEGIN
  IF NEW.acctsessionid = 'dell42-denied' THEN
    UPDATE dell42_attempt SET seen=seen+1;
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'synthetic storage failure';
  END IF;
END//
DELIMITER ;
SQL
  central_accounting Start 0 dell42-denied deny
  [[ $(sql 'SELECT seen FROM dell42_attempt') -gt 0 ]]
  sql 'DROP TRIGGER dell42_block; DROP TABLE dell42_attempt;'
  central_accounting Failed 0 dell42-no-query deny
  [[ $(wc -l <"$log") == "$before" ]]
  central_accounting Start 0 dell42-denied
  central_accounting Stop 2000 dell42-denied
  [[ $(wc -l <"$log") == $((before+2)) ]]
  [[ $(tail -2 "$log" | grep -cx 'POST 204') == 2 ]]
  echo 'SQL failure and no-write packets denied. REST received successful Start and Stop after storage recovery.'
}
central_ledger() {
  [[ $(sql "SELECT COUNT(*) FROM radacct WHERE acctsessionid='dell42-maintenance-outage' AND username='dell42-central' AND nasipaddress='127.0.0.1' AND acctinputoctets=4294969296 AND acctstoptime IS NOT NULL") == 1 ]]
  [[ $(sql "SELECT COUNT(*) FROM radacct WHERE acctsessionid='dell42-maintenance-outage'") == 1 ]]
  [[ $(sql "SELECT COUNT(*) FROM radpostauth WHERE username='dell42-central' AND LENGTH(pass)>0") == 0 ]]
}
trap 'echo "::error::Dell42 systemd fixture failed at line $LINENO (${1:-unknown})"' ERR
case "${1:-}" in
setup)
  [[ ! -e $app && ! -e $root && ! -e $lib ]]
  [[ $(stat -c %u /usr/local/lib) == 0 ]]
  useradd -m -s /bin/bash "$user"
  install -d -m 755 /var/www "$lib" "$state" /etc/hadramout-update /opt/dell42-transport
  install -d -m 700 "$private"
  git clone --quiet /opt/source.bundle "$root"
  git -C "$root" checkout -B main
  git -C "$root" remote set-url origin https://github.com/salehbinamrat/Hadramout-Radiusnew.git
  git -C "$root" update-ref refs/remotes/origin/main HEAD
  chmod 700 "$root"
  # Exercise the exact candidate first as a negative control. No production
  # permit exists for 46. Keep the positive signed upgrade bound to its own tree.
  candidate=$(cat /opt/dell42-target)
  (cd "$root" && node scripts/delegation-boundary-lab.mjs "$candidate")
  mv /opt/dell42-target /opt/delegation-candidate
  git clone --quiet --no-hardlinks "$root" /root/delegation-source
  git -C /root/delegation-source remote set-url origin https://github.com/salehbinamrat/Hadramout-Radiusnew.git
  chmod 700 /root/delegation-source
  target=c45221113e0d653cb1bd027f7307bec41bd06634
  # The original plans50 permit cannot authorize a changed application.
  # Run the signed positive control against its own tree only. The new
  # candidate is tested for refusal above and must not receive that evidence.
  if $plans; then target=7fc99f05ede7aeb2f23cdc305352144afb9ed9a1; fi
  printf '%s\n' "$target" >/opt/dell42-target
  git -C "$root" checkout -B main "$target"
  git -C "$root" update-ref refs/remotes/origin/main "$target"
  git clone --bare --no-hardlinks --quiet "$root" /opt/dell42-transport/mirror.git
  git --git-dir=/opt/dell42-transport/mirror.git symbolic-ref HEAD refs/heads/main
  git config --file /opt/dell42-transport/transport.gitconfig --add safe.directory /opt/dell42-transport/mirror.git
  install -m 644 "$root/frontend/vps-install/safe-update/lab-git-transport.sh" /opt/dell42-transport/dispatch.sh
  chmod 444 /opt/dell42-transport/transport.gitconfig
  find /opt/dell42-transport/mirror.git -type f -exec chmod 444 {} +
  find /opt/dell42-transport/mirror.git -type d -exec chmod 555 {} +
  dpkg-divert --local --rename --divert /usr/bin/git.dell42-real --add /usr/bin/git
  cat >/usr/bin/git <<'GIT'
#!/bin/bash
set -euo pipefail
[[ -e /.dockerenv && -e /opt/dell42-isolated && $(hostname) == hadramout-dell42-lab ]]
source /opt/dell42-transport/dispatch.sh
lab_git_dispatch /usr/bin/git.dell42-real /opt/dell42-transport/mirror.git "$@"
GIT
  chmod 755 /usr/bin/git
  /usr/bin/git.dell42-real clone --no-hardlinks --quiet /opt/dell42-transport/mirror.git "$app"
  git -C "$app" checkout --detach "$base"
  git -C "$app" remote set-url origin https://github.com/salehbinamrat/Hadramout-Radiusnew.git
  systemctl enable --now mariadb redis-server nginx freeradius
  mariadb -uroot -e "CREATE DATABASE dell42_lab; CREATE USER 'fixture'@'127.0.0.1' IDENTIFIED BY 'fixture'; GRANT ALL ON dell42_lab.* TO 'fixture'@'127.0.0.1';"
  cat >"$app/.env" <<ENV
DATABASE_URL=mysql://fixture:fixture@127.0.0.1:3306/dell42_lab
NEXTAUTH_SECRET=$(openssl rand -hex 32)
CRON_SECRET=$(openssl rand -hex 32)
NEXTAUTH_URL=http://127.0.0.1
NEXT_PUBLIC_APP_URL=http://127.0.0.1
UPLOAD_DIR=/var/data/salfanet/uploads
ENV
  cp "$app/.env" "$app/backend/.env"
  cp "$app/.env" "$app/frontend/.env"
  cp "$app/deploy/ecosystem.config.js" "$app/ecosystem.config.js"
  mkdir -p "$app/logs" /var/data/salfanet/uploads /var/data/salfanet/baileys_auth
  chown -R "$user:$user" "$app" /var/data/salfanet
  as_app bash -ec 'cd "$1"; pnpm install --frozen-lockfile; pnpm --filter @salfanet/shared-types build; pnpm --filter @salfanet/backend exec prisma generate; pnpm --filter @salfanet/backend exec prisma migrate deploy; export NEXT_PUBLIC_HADRAMOUT_BUILD_COMMIT="$2" NEXT_TELEMETRY_DISABLED=1 DATABASE_URL=mysql://build:build@127.0.0.1:1/build; pnpm --filter @salfanet/backend build; pnpm --filter @salfanet/frontend build' bash "$app" "$base"
  for part in frontend backend; do
    out="$app/$part/.next/standalone/$part"
    mkdir -p "$out/.next" "$out/public"
    cp -a "$app/$part/.next/static" "$out/.next/"
    if [[ -d $app/$part/public ]]; then cp -a "$app/$part/public/." "$out/public/"; fi
    cp "$app/.env" "$out/.env"
  done
  chown -R "$user:$user" "$app"
  mariadb -uroot dell42_lab <"$root/scripts/phase5a/database-fixtures.sql"
  mariadb -uroot dell42_lab <"$root/scripts/billing44-fixture.sql"
  mariadb -uroot dell42_lab <"$root/scripts/presence44-fixture.sql"
  sql "SELECT COUNT(*) FROM _prisma_migrations WHERE finished_at IS NOT NULL" | grep -qx 43
  # The same standalone site files and mode observed on Dell. This container
  # has no published ports. Only loopback is a registered test NAS.
  mariadb -uroot -e "CREATE USER 'lab_radius'@'127.0.0.1' IDENTIFIED BY 'fixture-radius-db'; GRANT SELECT,INSERT,UPDATE,DELETE ON dell42_lab.* TO 'lab_radius'@'127.0.0.1';"
  as_app bash -ec 'cd "$1/backend"; node --env-file=.env -' bash "$app" <<'SEED'
const {PrismaClient}=require('@prisma/client');
const db=new PrismaClient();
(async()=>{
  await db.router.create({data:{id:'dell42-nas',name:'dell42-nas',shortname:'dell42-nas',nasname:'127.0.0.1',ipAddress:'127.0.0.1',secret:'fixture-only'}});
  await db.pppoeUser.create({data:{id:'dell42-central',routerId:'dell42-nas',username:'dell42-central',password:'lab-only-42',name:'fixture',phone:''}});
  await db.radcheck.create({data:{username:'dell42-central',attribute:'Cleartext-Password',op:':=',value:'lab-only-42',nas_identifier:'dell42-nas'}});
})().finally(()=>db.$disconnect()).catch(()=>{process.exitCode=1});
SEED
  git -C "$root" show "$base:backend/freeradius-config/mods-available/sql" |
    sed 's/localhost/127.0.0.1/g;s/salfanet_user/lab_radius/g;s/salfanet_radius/dell42_lab/g;s/DB_PASSWORD_PLACEHOLDER/fixture-radius-db/g' >/etc/freeradius/3.0/mods-available/sql
  # A loopback witness forwards only accounting and records method/status.
  # It also stops during the outage. Authentication always calls Backend directly.
  git -C "$root" show "$base:backend/freeradius-config/mods-available/rest" |
    sed 's|${..connect_uri}/api/radius/accounting|http://127.0.0.1:33162/api/radius/accounting|' >/etc/freeradius/3.0/mods-available/rest
  unlink /etc/freeradius/3.0/sites-enabled/default
  for folder in sites-available sites-enabled; do
    git -C "$root" show "$base:backend/freeradius-config/$folder/default" >"/etc/freeradius/3.0/$folder/default"
    chown freerad:freerad "/etc/freeradius/3.0/$folder/default"
    chmod 640 "/etc/freeradius/3.0/$folder/default"
  done
  ln -sf ../mods-available/sql /etc/freeradius/3.0/mods-enabled/sql
  ln -sf ../mods-available/rest /etc/freeradius/3.0/mods-enabled/rest
  openssl rand -hex 24 >/opt/dell42-radius-secret
  cat >/etc/freeradius/3.0/clients.conf <<CLIENT
client dell42_lab {
 ipaddr = 127.0.0.1
 secret = "$(cat /opt/dell42-radius-secret)"
 require_message_authenticator = yes
}
CLIENT
  chown root:freerad /etc/freeradius/3.0/clients.conf /etc/freeradius/3.0/mods-available/{sql,rest}
  chmod 640 /etc/freeradius/3.0/clients.conf /etc/freeradius/3.0/mods-available/{sql,rest} /etc/freeradius/3.0/sites-available/default
  freeradius -XC >/opt/dell42-radius-config.log 2>&1
  systemctl restart freeradius
  cat >/etc/nginx/sites-available/hadramout-lab <<'NGINX'
log_format receipt '$request_method $status';
server {
 listen 127.0.0.1:33162;
 access_log /var/log/nginx/dell42-accounting.log receipt;
 location = /api/radius/accounting { proxy_pass http://127.0.0.1:3001; }
 location / { return 404; }
}
server {
 listen 80 default_server;
 server_name _;
 location /api/auth/ { proxy_pass http://127.0.0.1:3000; }
 location /api/ { proxy_pass http://127.0.0.1:3001; }
 location / { proxy_pass http://127.0.0.1:3000; }
}
NGINX
  rm -f /etc/nginx/sites-enabled/default
  ln -s /etc/nginx/sites-available/hadramout-lab /etc/nginx/sites-enabled/hadramout-lab
  nginx -t
  systemctl restart nginx
  # Install the actual historical root supervisor as the starting fixture.
  for f in journal.mjs verify-deployment.sh worker.sh db-backup-verify.sh swap-dirs.sh verify-approval.mjs copy-install-config.sh check-install-tree.sh verify-recovery.sh check-origin.sh http-health.sh host-readiness.sh failure-recover.sh; do
    git -C "$root" show "$base:frontend/vps-install/safe-update/$f" >"$lib/$f"
    chmod 755 "$lib/$f"
  done
  for f in check-migration-history.mjs migrations-v24.json; do git -C "$root" show "$base:deploy/$f" >"$lib/$f"; chmod 644 "$lib/$f"; done
  git -C "$root" show "$base:backend/src/server/server-update-policy.ts" >"$lib/server-update-policy.ts"
  chmod 644 "$lib/server-update-policy.ts"
  for f in hadramout-update.service hadramout-update-recover.service hadramout-update-failure-recover.service hadramout-update-verify@.service; do
    git -C "$root" show "$base:frontend/vps-install/safe-update/$f" >"/etc/systemd/system/$f"
    chmod 644 "/etc/systemd/system/$f"
  done
  git -C "$root" show "$base:frontend/vps-install/safe-update/request.sh" >/usr/local/sbin/hadramout-update-request
  chmod 755 /usr/local/sbin/hadramout-update-request
  printf '%s\n' "$user" >/etc/hadramout-update/app-user
  as_app bash -ec 'cd "$1"; pm2 start ecosystem.config.js; pm2 save' bash "$app"
  env PATH="$PATH" pm2 startup systemd -u "$user" --hp /home/labapp
  mkdir -p /etc/systemd/system/pm2-labapp.service.d
  printf '[Unit]\nRequires=hadramout-update-recover.service\nAfter=hadramout-update-recover.service\nWants=hadramout-update-verify@labapp.service\n' >/etc/systemd/system/pm2-labapp.service.d/hadramout-update.conf
  chmod 644 /etc/systemd/system/pm2-labapp.service.d/hadramout-update.conf
  # Use the original panel installer's post-PM2 proof, including its exact
  # whitespace. A bare template does not reproduce the production setup.
  git -C "$root" show "$base:frontend/vps-install/radiusplus-supervisor.sh" |
    awk '/cat >"\$tmp\/verified" <</ {copy=1; next} /^UNIT$/ {copy=0} copy' >/opt/dell42-proof.original
  install -d -m 755 "$proof_dir"
  install -m 644 /opt/dell42-proof.original "$proof"
  systemctl daemon-reload
  systemctl enable pm2-labapp
  bash "$root/scripts/install-mobile-local-tls.sh" "$user"
  bash "$root/frontend/vps-install/install-nas-sync.sh" "$user"
  # Match the installed Dell bridge and require byte preservation.
  install -d -m 700 /root/dell42-base-tools
  for f in install-remote-site-helper.sh hadramout-remote-site.py hr_gateway.py; do
    git -C "$root" show "$base:frontend/vps-install/$f" >"/root/dell42-base-tools/$f"
  done
  bash /root/dell42-base-tools/install-remote-site-helper.sh "$user"
  # Inert cloud configuration fixtures. No live tunnel, peer, route or public key.
  install -d -m 700 /etc/wireguard /var/lib/hadramout-links
  printf '# synthetic cloud preservation fixture; no tunnel enabled\n' >/etc/wireguard/dell42.conf
  printf '{"synthetic":true,"sites":[]}\n' >/var/lib/hadramout-links/dell42.json
  sha256sum /etc/wireguard/dell42.conf /var/lib/hadramout-links/dell42.json /usr/local/lib/hadramout-links/hr_gateway.py /usr/local/sbin/hadramout-remote-site >/opt/dell42-cloud-before
  sha256sum /etc/freeradius/3.0/clients.conf /etc/freeradius/3.0/mods-available/{sql,rest} >/opt/dell42-radius-before
  install -d -m 700 /root/dell42-bundle /root/delegation-negative /root/plan-tree-negative
  cd "$root"
  node --input-type=module - <<'JS'
import {generateKeyPairSync,createHash,sign} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import * as permits from './scripts/dell42-maintenance-permit.mjs';
import {existsSync} from 'node:fs';
const {maintenanceMessage,UNIFIED45,PLANS50}=permits;
const plans=existsSync('/opt/plans50-isolated');
const pair=generateKeyPairSync('ed25519'),pem=pair.publicKey.export({type:'spki',format:'pem'});
const git=(...args)=>execFileSync('git',args).toString().trim();
const archive=execFileSync('git',['archive','--format=tar','HEAD'],{maxBuffer:256*1024*1024});
const value={...(plans?PLANS50:UNIFIED45),repository:'salehbinamrat/Hadramout-Radiusnew',
 target:git('rev-parse','HEAD'),tree:git('rev-parse','HEAD^{tree}'),archiveSha256:createHash('sha256').update(archive).digest('hex'),archiveSize:archive.length,
 publisherSha256:createHash('sha256').update(pem).digest('hex'),expiresAt:Date.now()+86400000};
const put=(p,x)=>writeFileSync(p,x,{mode:0o600});
put('/etc/hadramout-update/publisher.pem',pem);
// A valid ephemeral lab signature on the wrong migration chain must fail
// at transition validation, not due to a corrupt signature or archive.
const candidate=readFileSync('/opt/delegation-candidate','utf8').trim();
const trial=execFileSync('git',['archive','--format=tar',candidate],{maxBuffer:256*1024*1024});
const wrongChain={...UNIFIED45,repository:value.repository,publisherSha256:value.publisherSha256,expiresAt:value.expiresAt,
  target:candidate,tree:git('rev-parse',candidate+'^{tree}'),
  archiveSha256:createHash('sha256').update(trial).digest('hex'),archiveSize:trial.length};
if (plans) {
  // Keep the envelope only. Schema 45 has an extra billing digest which
  // would make the 50 permit invalid before testing the tree boundary.
  const {repository,publisherSha256,expiresAt,target,tree,archiveSha256,archiveSize}=wrongChain;
  const wrongTree={...PLANS50,repository,publisherSha256,expiresAt,target,tree,archiveSha256,archiveSize};
  put('/root/plan-tree-negative/maintenance.json',JSON.stringify(wrongTree));
  put('/root/plan-tree-negative/maintenance.sig',sign(null,Buffer.from(maintenanceMessage(wrongTree)),pair.privateKey));
}
put('/root/delegation-negative/maintenance.json',JSON.stringify(wrongChain));
put('/root/delegation-negative/maintenance.sig',sign(null,Buffer.from(maintenanceMessage(wrongChain)),pair.privateKey));
put('/root/dell42-bundle/maintenance.json',JSON.stringify(value));
put('/root/dell42-bundle/maintenance.sig',sign(null,Buffer.from(maintenanceMessage(value)),pair.privateKey));
put('/root/dell42-valid.json',JSON.stringify(value));
put('/root/dell42-valid.sig',readFileSync('/root/dell42-bundle/maintenance.sig'));
const expired={...value,expiresAt:Date.now()-1000};
put('/root/dell42-expired.json',JSON.stringify(expired));
put('/root/dell42-expired.sig',sign(null,Buffer.from(maintenanceMessage(expired)),pair.privateKey));
put('/root/dell42-wrong.sig',sign(null,Buffer.from(maintenanceMessage(value)),generateKeyPairSync('ed25519').privateKey));
JS
  source "$lib/http-health.sh"
  ready=false
  for i in $(seq 1 60); do if verify_proxy_health "$base" http://127.0.0.1; then ready=true; break; fi; sleep 2; done
  if ! $ready; then
    nginx -T 2>&1 | sed -n -E '/^[[:space:]]*(listen|server_name|location|proxy_pass)/s/^/::error::Fixture Nginx /p' || true
    for url in http://127.0.0.1/api/health http://127.0.0.1:3001/api/health http://127.0.0.1:3000/api/hadramout-health; do
      curl --noproxy '*' -sS --max-time 3 "$url" | node -e 'let s="";process.stdin.on("data",x=>s+=x);process.stdin.on("end",()=>{try{const x=JSON.parse(s);console.log("::error::Fixture health "+JSON.stringify({status:x.status,dbReady:x.dbReady,commit:x.commit}));}catch{console.log("::error::Fixture health is not JSON");}})' || true
    done
    printf '::error::Fixture login HTTP %s\n' "$(curl --noproxy '*' -s --max-time 3 -o /dev/null -w '%{http_code}' http://127.0.0.1/admin/login)"
    as_app pm2 jlist | node -e 'let s="";process.stdin.on("data",x=>s+=x);process.stdin.on("end",()=>{for(const p of JSON.parse(s))console.log("::error::Fixture PM2 "+JSON.stringify({name:p.name,status:p.pm2_env.status,restarts:p.pm2_env.restart_time,exit:p.pm2_env.exit_code}));})'
    node --input-type=module - "$app/logs" <<'DIAGNOSTIC'
import {readFileSync,readdirSync} from 'node:fs';
const root=process.argv[2];
for(const f of readdirSync(root).filter(x=>x.endsWith('.log'))) {
 const text=readFileSync(root+'/'+f,'utf8');
 const codes=[...new Set(text.match(/EACCES|ENOENT|EADDRINUSE|MODULE_NOT_FOUND|ERR_MODULE_NOT_FOUND|P100[0-9]|P101[0-9]|NEXTAUTH_SECRET is required|heap out of memory/g)||[])];
 console.log('::error::Fixture log error codes '+JSON.stringify({file:f,codes}));
}
DIAGNOSTIC
    exit 1
  fi
  central_auth Access-Accept
  # Reject signatures before installing a service or touching the live app.
  sha256sum "$lib/worker.sh" > /opt/dell42-worker-before
  if bash /root/delegation-source/scripts/install-dell42-maintenance.sh /root/delegation-negative >/opt/deny46.log 2>&1; then
    echo '::error::Schema 46 accepted with schema 45 maintenance permit'
    exit 1
  fi
  grep -qx DELL42_MAINTENANCE_HOLD /opt/deny46.log || { echo '::error::Did not reach the schema 46 transition denial'; exit 1; }
  if $plans; then
    if bash /root/delegation-source/scripts/install-dell42-maintenance.sh /root/plan-tree-negative >/opt/deny-plan-tree.log 2>&1; then
      echo '::error::A new application tree reused historical plans50 approval'
      exit 1
    fi
    grep -qx DELL42_MAINTENANCE_HOLD /opt/deny-plan-tree.log
  fi
  sha256sum -c /opt/dell42-worker-before
  [[ ! -e $private/dell42-install.pending && ! -e $private/dell42-maintenance.json ]]
  [[ $(sql 'SELECT COUNT(*) FROM _prisma_migrations WHERE finished_at IS NOT NULL') == 43 ]]
  central_auth Access-Accept
  cp /root/dell42-wrong.sig /root/dell42-bundle/maintenance.sig
  if bash "$root/scripts/install-dell42-maintenance.sh" /root/dell42-bundle >/opt/dell42-denied.log 2>&1; then exit 1; fi
  if ! grep -qx MAINTENANCE_SIGNATURE_HOLD /opt/dell42-denied.log; then
    sed -n '/^HOLD /s/^/::error::Fixture prerequisite /p' /opt/dell42-denied.log
    echo '::error::Fixture denial did not reach signature verification'
    exit 1
  fi
  sha256sum -c /opt/dell42-worker-before
  cp /root/dell42-expired.json /root/dell42-bundle/maintenance.json
  cp /root/dell42-expired.sig /root/dell42-bundle/maintenance.sig
  if bash "$root/scripts/install-dell42-maintenance.sh" /root/dell42-bundle >/opt/dell42-denied.log 2>&1; then exit 1; fi
  if ! grep -qx MAINTENANCE_SIGNATURE_HOLD /opt/dell42-denied.log; then
    sed -n '/^HOLD /s/^/::error::Fixture prerequisite /p' /opt/dell42-denied.log
    echo '::error::Fixture denial did not reach signature verification'
    exit 1
  fi
  sha256sum -c /opt/dell42-worker-before
  cp /root/dell42-valid.json /root/dell42-bundle/maintenance.json
  cp /root/dell42-valid.sig /root/dell42-bundle/maintenance.sig
  # All denials use the valid permit and must precede any supervisor switch.
  printf '# unexpected edit\n' >>"$proof"
  expect_dropin_denial
  install -m 664 /opt/dell42-proof.original "$proof"
  expect_dropin_denial
  install -m 644 /opt/dell42-proof.original "$proof"
  printf '[Service]\nTimeoutStartSec=600\n' >"$proof_dir/extra.conf"
  expect_dropin_denial
  rm "$proof_dir/extra.conf"
  systemctl daemon-reload
  [[ $(systemctl show "hadramout-update-verify@$user.service" -p DropInPaths --value) == "$proof" ]]
  # Exercise the new request barrier with the historical library still live.
  cp /usr/local/sbin/hadramout-update-request /opt/dell42-old-request
  install -m 755 "$root/frontend/vps-install/safe-update/request.sh" /usr/local/sbin/hadramout-update-request
  touch "$private/dell42-install.pending"
  before_status=$(sha256sum "$state/status.json" 2>/dev/null || true)
  digest=$(node -p 'require("/root/dell42-valid.json").archiveSha256')
  if /usr/local/sbin/hadramout-update-request "$target" "$digest"; then exit 1; fi
  [[ $(sha256sum "$state/status.json" 2>/dev/null || true) == "$before_status" ]]
  sha256sum -c /opt/dell42-worker-before
  rm "$private/dell42-install.pending"
  install -m 755 /opt/dell42-old-request /usr/local/sbin/hadramout-update-request
  radius_before=$(systemctl show freeradius -p MainPID --value)
  [[ $radius_before -gt 0 ]]
  if ! bash "$root/scripts/install-dell42-maintenance.sh" /root/dell42-bundle >/opt/dell42-install.log 2>&1; then
    sed -n -E '/^MAINTENANCE_[A-Z_]+=?(line\.[0-9]+|[A-Za-z-]+)?$/s/^/::error::Fixture /p; /^HOLD /s/^/::error::Fixture prerequisite /p' /opt/dell42-install.log
    exit 1
  fi
  cp "$private/dell42-maintenance.json" /opt/dell42-signed-state
  cmp "$proof" /opt/dell42-proof.original
  check_site
  cmp "$private/dell42-install-$target/radius-default.before" "$app/backend/freeradius-config/sites-enabled/default"
  [[ $(systemctl show freeradius -p MainPID --value) == "$radius_before" ]]
  sha256sum -c /opt/dell42-radius-before /opt/dell42-cloud-before
  ;;
interrupt)
  # Stop only the synthetic proxy after preflight, to hold the real worker at
  # post-swap health until the host cuts power to this disposable container.
  found=false
  for i in $(seq 1 2400); do
    if [[ -f $state/status.json ]] && grep -q '"step":"backup"' "$state/status.json"; then found=true; break; fi
    if [[ -f $state/status.json ]] && grep -q '"phase":"error"' "$state/status.json"; then cat "$state/status.json"; exit 1; fi
    sleep 1
  done
  $found
  systemctl stop nginx
  found=false
  for i in $(seq 1 600); do
    if grep -q '"step":"health"' "$state/status.json"; then found=true; break; fi
    if grep -q '"phase":"error"' "$state/status.json"; then cat "$state/status.json"; exit 1; fi
    sleep .2
  done
  $found
  # The real central policy must reject new authentication while Backend is
  # unavailable. SQL accounting still receives and deduplicates NAS packets.
  as_app pm2 stop salfanet-backend
  central_auth Access-Reject
  central_accounting Start 0
  central_accounting Interim-Update 1000
  central_accounting Interim-Update 1000
  central_accounting Stop 2000
  central_ledger
  sql "INSERT INTO radreply(username,attribute,op,value) VALUES ('dell42-post-switch','Reply-Message','=','retained'); UPDATE pppoe_users SET balance=4050 WHERE id='p5-user';"
  touch /opt/dell42-cut-ready
  ;;
verify-recovery)
  found=false
  for i in $(seq 1 180); do
    if [[ -f $state/status.json ]] && grep -q '"errorCode":"recovered"' "$state/status.json" &&
       [[ ! -e $private/swap.journal ]] && check_boot_proof; then found=true; break; fi
    sleep 2
  done
  $found
  [[ $(as_app git -C "$app" rev-parse HEAD) == "$base" ]]
  [[ $(sql "SELECT COUNT(*) FROM _prisma_migrations WHERE finished_at IS NOT NULL") == "$expected_schema" ]]
  if $plans; then check_plans; fi
  check_presence
  [[ $(sql "SELECT balance FROM pppoe_users WHERE id='p5-user'") == 4050 ]]
  [[ $(sql "SELECT value FROM radreply WHERE username='dell42-post-switch'") == retained ]]
  [[ $(sql "SELECT acctinputoctets FROM radacct WHERE acctuniqueid='p5-unique'") == 4294967303 ]]
  central_ledger
  central_auth Access-Accept
  check_site
  sha256sum -c /opt/dell42-cloud-before /opt/dell42-radius-before
  cmp -s "$root/frontend/vps-install/hr_gateway.py" /usr/local/lib/hadramout-links/hr_gateway.py
  if systemctl is-failed --quiet hadramout-update.service; then
    systemctl reset-failed hadramout-update.service
  fi
  systemctl start --no-block hadramout-update.service
  ;;
verify-success)
  found=false
  observed=false
  for i in $(seq 1 2400); do
    # A non-blocking start can briefly retain the preceding recovered status.
    # Success also waits for ExecStopPost and the final durable cleanup.
    if grep -q '"phase":"done"' "$state/status.json" && [[ $(systemctl show hadramout-update.service -p ActiveState --value) == inactive ]]; then found=true; break; fi
    if [[ -f $private/swap.journal ]]; then cp "$private/swap.journal" /opt/dell42-last-journal || true; fi
    if grep -q '"phase":"running"' "$state/status.json"; then observed=true; fi
    if grep -q '"phase":"error"' "$state/status.json"; then
      if $observed || ! grep -q '"errorCode":"recovered"' "$state/status.json" || systemctl is-failed --quiet hadramout-update.service; then cat "$state/status.json"; exit 1; fi
    fi
    sleep 1
  done
  $found
  [[ ! -e $private/dell42-maintenance.json && ! -e $private/swap.journal ]]
  [[ ! -e /etc/systemd/system/hadramout-update.service.d/dell42.conf ]]
  check_boot_proof
  check_presence
  [[ $(as_app git -C "$app" rev-parse HEAD) == "$(cat /opt/dell42-target)" ]]
  [[ $(sql "SELECT balance FROM pppoe_users WHERE id='p5-user'") == 4050 ]]
  [[ $(sql "SELECT value FROM radreply WHERE username='dell42-post-switch'") == retained ]]
  [[ $(sql "SELECT acctinputoctets FROM radacct WHERE acctuniqueid='p5-unique'") == 4294967303 ]]
  central_ledger
  central_auth Access-Accept
  sha256sum -c /opt/dell42-cloud-before /opt/dell42-radius-before
  cmp -s "$root/frontend/vps-install/hr_gateway.py" /usr/local/lib/hadramout-links/hr_gateway.py
  as_app pm2 jlist | node -e 'let s="";process.stdin.on("data",d=>s+=d);process.stdin.on("end",()=>{const p=JSON.parse(s);if(!["salfanet-frontend","salfanet-backend","salfanet-cron","salfanet-wa"].every(n=>p.some(x=>x.name===n&&x.pm2_env.status==="online")))process.exit(1)})'
  # Inject the two persisted completion-boundary states into this disposable
  # fixture, then run the real recovery entry point (no production test hooks).
  # This is state fault injection, not a second physical power-cut claim.
  target=$(cat /opt/dell42-target)
  digest=$(node -p 'require("/root/dell42-valid.json").archiveSha256')
  for permit_present in yes no; do
    head -n 3 /opt/dell42-last-journal >"$private/swap.journal"
    printf 'COMMITTED\n%s\n%s\n' "$target" "$digest" >>"$private/swap.journal"
    chmod 600 "$private/swap.journal"
    if [[ $permit_present == yes ]]; then
      install -m 600 /opt/dell42-signed-state "$private/dell42-maintenance.json"
      # A failed completion health check must retain the committed decision,
      # even after the visible status changes from done to error.
      as_app pm2 stop salfanet-backend
      if bash "$lib/worker.sh" --recover runtime; then exit 1; fi
      [[ -f $private/swap.journal && $(sed -n '4p' "$private/swap.journal") == COMMITTED ]]
      [[ $(as_app git -C "$app" rev-parse HEAD) == "$target" ]]
      as_app pm2 restart salfanet-backend
    fi
    bash "$lib/worker.sh" --recover runtime
    [[ ! -e $private/dell42-maintenance.json && ! -e $private/swap.journal ]]
    [[ $(as_app git -C "$app" rev-parse HEAD) == "$target" ]]
    grep -q '"phase":"done"' "$state/status.json"
    central_ledger
    central_auth Access-Accept
  done
  echo 'Independent signed switch, boot recovery and committed cleanup checks completed'
  check_site
  test_sql_failure
  central_ledger
  central_auth Access-Accept
  if [[ -e /opt/dell42-accounting-ack-hold ]]; then
    echo '::error::Qualification withheld: SQL receipts and recovery do not replace a missing Accounting-Response during Backend outage'
    exit 1
  fi
  # Only in the disposable guest, rehearse the additive DDL on the recovered
  # database. Keep the signed control active to prove rollback compatibility.
  candidate=$(cat /opt/delegation-candidate)
  [[ $(git -C /root/delegation-source rev-parse HEAD) == "$candidate" ]]
  if $plans; then
    check_plans
  else
  sqlfile=/root/delegation-source/backend/prisma/migrations/20270101000200_network_delegation/migration.sql
  echo "02375b1dc08c461f2dc5042724f0170d177ddd59e760060573b0049653010707  $sqlfile" | sha256sum -c -
  mariadb -uroot dell42_lab <"$sqlfile"
  sqlfile=/root/delegation-source/backend/prisma/migrations/20270101000300_radius_remediation/migration.sql
  echo "dfb3a70a4a280ecd36ad8f7aecebc12c9549328878cdeec0bb9b61e38414f90a  $sqlfile" | sha256sum -c -
  mariadb -uroot dell42_lab <"$sqlfile"
  sqlfile=/root/delegation-source/backend/prisma/migrations/20270101000400_router_custody/migration.sql
  echo "644f410992c03da4a43fb94dba9f104845b8dc04752054f50e2b111632593769  $sqlfile" | sha256sum -c -
  mariadb -uroot dell42_lab <"$sqlfile"
  sqlfile=/root/delegation-source/backend/prisma/migrations/20270101000500_voucher_retirement/migration.sql
  echo "866f256bc6bc70e05fa43093d0ecb4809afaa021c1c70aed0a07320f9a051060  $sqlfile" | sha256sum -c -
  mariadb -uroot dell42_lab <"$sqlfile"
  fi
  [[ $(sql "SELECT COUNT(*) FROM hotspot_vouchers WHERE retired_at IS NOT NULL") == 0 ]]
  [[ $(sql "SELECT COUNT(*) FROM voucher_transfer_rights") == 0 ]]
  [[ $(sql "SELECT COUNT(*) FROM radius_service_intervals") == 0 ]]
  [[ $(sql "SELECT COUNT(*) FROM management_memberships") == 0 ]]
  [[ $(sql "SELECT COUNT(*) FROM admin_users WHERE role='NETWORK_ADMIN'") == 0 ]]
  check_presence
  central_ledger
  central_auth Access-Accept
  central_accounting Start 0 delegation46
  central_accounting Interim-Update 150 delegation46
  central_accounting Stop 180 delegation46
  if $plans; then central_accounting Stop 180 delegation46; fi
  # Check the receipt flag again after the final replay, before reporting PASS.
  [[ ! -e /opt/dell42-accounting-ack-hold ]]
  central_ledger
  if $plans; then
    # Simulate a pending rollback with a new retirement. The old executable
    # must stay out of service and the durable recovery record must survive.
    for service in salfanet-frontend salfanet-backend salfanet-cron salfanet-wa; do as_app pm2 stop "$service"; done
    sql "UPDATE hotspot_vouchers SET pausedAt=NOW(3),retired_at=NOW(3) WHERE id='prior'"
    [[ $(sql "SELECT COUNT(*) FROM hotspot_vouchers WHERE id='prior' AND retired_at IS NOT NULL") == 1 ]]
    head -n 3 /opt/dell42-last-journal >"$private/swap.journal"
    chmod 600 "$private/swap.journal"
    install -m 600 /opt/dell42-signed-state "$private/dell42-maintenance.json"
    echo '{"phase":"running"}' >"$state/status.json"
    if bash "$lib/worker.sh" --recover boot; then
      echo '::error::Unexpected recovery to a pre-retirement binary'
      exit 1
    fi
    grep -q '"errorCode":"rollback"' "$state/status.json"
    [[ -s $private/swap.journal && $(as_app git -C "$app" rev-parse HEAD) == "$target" ]]
    central_ledger
  fi
  node --input-type=module - <<'JS'
import {readFileSync,writeFileSync} from 'node:fs';
const plans=readFileSync('/opt/dell42-target','utf8').trim()==='7fc99f05ede7aeb2f23cdc305352144afb9ed9a1';
writeFileSync('/opt/dell42-result.json',JSON.stringify({baseline:'9be538d8c438f72fcfedd1dd7bf0deed3dbee0c7',target:readFileSync('/opt/dell42-target','utf8').trim(),node:process.versions.node,
 candidate:readFileSync('/opt/delegation-candidate','utf8').trim(),
 candidateChecks:plans?['transition50-hold']:['transition45-hold','transition50-hold'],
 controlChecks:plans?['valid-signature-wrong-migrations-denied','signed-43-to-50','legacy-radius-after-schema50','immutable-trigger-after-recovery','duplicate-stop-preserved','retirement-blocks-rollback']:['valid-signature-wrong-migrations-denied','schema46-sql-after-signed-recovery','schema47-sql-after-signed-recovery','schema48-sql-after-signed-recovery','schema49-sql-after-signed-recovery','legacy-radius-after-schema49'],
 environment:'disposable-debian-systemd-container',data:'synthetic',fromMigrations:43,toMigrations:plans?50:45,releaseApproved:false,
 passed:['signed-maintenance-worker','four-pm2-services','interrupted-switch-recovery','systemd-boot-recovery','wrong-key-denied','expired-permit-denied','accounting-preserved','cloud-configuration-unchanged','central-rest-authentication','backend-outage-rejects','sql-accounting-during-backend-outage','legacy-request-barrier','committed-cleanup-recovery','radius-site-pinned','voucher-owner-preserved','legacy-billing-preserved','sql-failure-no-ack','rest-after-sql-recovery',
    'panel-boot-proof-preserved','unexpected-recovery-dropin-denied'],
 notVerified:['candidate-signed-upgrade','physical-kernel-reboot','production-radius-accounting-load','physical-cloud-path','production-signing-key','real-GitHub-release-transport']},null,2)+'\n');
console.log((plans?'::notice::HISTORICAL_PLAN50_CONTROL=':'::notice::DELEGATION46_WORKER_LAB=')+JSON.stringify(JSON.parse(readFileSync('/opt/dell42-result.json','utf8'))));
JS
  ;;
*) exit 2;;
esac

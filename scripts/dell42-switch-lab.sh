#!/bin/bash
# Exact installed Dell baseline; disposable CI container ONLY. Never a host updater.
set -Eeuo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${GITHUB_REPOSITORY:-} == salehbinamrat/Hadramout-Radiusnew ]]
[[ $EUID == 0 && -f /etc/debian_version && $(ps -p 1 -o comm=) != systemd ]]
[[ ! -e /var/www/salfanet-radius && $(pwd -P) == "$(realpath "${GITHUB_WORKSPACE:?}")" ]]
readonly base=9be538d8c438f72fcfedd1dd7bf0deed3dbee0c7
repo_git() { git -c "safe.directory=$GITHUB_WORKSPACE" --no-replace-objects "$@"; }
[[ $(repo_git rev-parse HEAD) == "${GITHUB_SHA:?}" ]]
[[ $(repo_git rev-parse "$base^{tree}") == 96bfc831261cef0e13e5794b924b4687d581bba0 ]]
repo_git merge-base --is-ancestor "$base" HEAD
[[ $(repo_git diff --name-status "$base" HEAD -- backend/prisma/migrations) == $'A\tbackend/prisma/migrations/20261231000100_starlink_billing/migration.sql\nA\tbackend/prisma/migrations/20270101000100_central_presence/migration.sql\nA\tbackend/prisma/migrations/20270101000200_network_delegation/migration.sql\nA\tbackend/prisma/migrations/20270101000300_radius_remediation/migration.sql\nA\tbackend/prisma/migrations/20270101000400_router_custody/migration.sql\nA\tbackend/prisma/migrations/20270101000500_voucher_retirement/migration.sql\nA\tbackend/prisma/migrations/20270101000600_plan_editions/migration.sql' ]]
echo 'fda165a34658eb2a76cc9e777fdf30a1d054a21104850d969ab6d8d86b750730  backend/prisma/migrations/20261231000100_starlink_billing/migration.sql' | sha256sum -c -
echo '2cc427eb61a9fde4366f1cb8d1b5b63377e27748422e97c88f289fc5e5f5d166  backend/prisma/migrations/20270101000100_central_presence/migration.sql' | sha256sum -c -

node scripts/delegation-boundary-lab.mjs "$GITHUB_SHA"
echo '02375b1dc08c461f2dc5042724f0170d177ddd59e760060573b0049653010707  backend/prisma/migrations/20270101000200_network_delegation/migration.sql' | sha256sum -c -
echo 'dfb3a70a4a280ecd36ad8f7aecebc12c9549328878cdeec0bb9b61e38414f90a  backend/prisma/migrations/20270101000300_radius_remediation/migration.sql' | sha256sum -c -
echo '644f410992c03da4a43fb94dba9f104845b8dc04752054f50e2b111632593769  backend/prisma/migrations/20270101000400_router_custody/migration.sql' | sha256sum -c -
echo '866f256bc6bc70e05fa43093d0ecb4809afaa021c1c70aed0a07320f9a051060  backend/prisma/migrations/20270101000500_voucher_retirement/migration.sql' | sha256sum -c -
echo '9740970169c2411fa5353e1063537b8b1540d728a8de2fe0e656ac1045da9dab  backend/prisma/migrations/20270101000600_plan_editions/migration.sql' | sha256sum -c -
if node scripts/verify-dell42-maintenance.mjs transition 903835eb662146e8b6b328b6c2bd9bce95645dda "$GITHUB_SHA" 2>/dev/null; then exit 1; fi

# Reuse the real candidate build, Nginx, DB, API and FreeRADIUS fixture.
source frontend/vps-install/safe-update/debian-runtime-test.sh independent-fresh
trap 'echo "::error::Dell42 lab failed at line $LINENO"' ERR
apps=(hadramout-fixture-backend hadramout-fixture-frontend)
pm2 delete "${apps[@]}"
app="$DIR/dell-app"
stage="$DIR/dell-stage"
previous="$DIR/dell-previous"
mkdir "$app" "$stage"
repo_git archive "$base" | tar -xf - -C "$app"
export DATABASE_URL=mysql://fixture:fixture@127.0.0.1:3306/hadramout_dell42_lab
mariadb -uroot -e "CREATE DATABASE hadramout_dell42_lab CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci; GRANT ALL ON hadramout_dell42_lab.* TO 'fixture'@'127.0.0.1';"
(
  cd "$app"
  pnpm install --frozen-lockfile
  pnpm --filter @salfanet/shared-types build
  pnpm --filter @salfanet/backend exec prisma generate
  pnpm --filter @salfanet/backend exec prisma migrate deploy
  export NEXT_PUBLIC_HADRAMOUT_BUILD_COMMIT="$base"
  export DATABASE_URL=mysql://build:build@127.0.0.1:1/build
  pnpm --filter @salfanet/backend build
  pnpm --filter @salfanet/frontend build
)
sql() { mariadb -uroot --batch --skip-column-names hadramout_dell42_lab -e "$1"; }
history() {
  sql "SELECT migration_name,checksum,IF(finished_at IS NULL,0,1),DATE_FORMAT(started_at,'%Y%m%d%H%i%s.%f') FROM _prisma_migrations WHERE rolled_back_at IS NULL ORDER BY started_at" |
    node "$ROOT/deploy/check-migration-history.mjs" "$1"
}
history beforeUnified
mariadb -uroot --default-character-set=utf8mb4 hadramout_dell42_lab < scripts/phase5a/database-fixtures.sql
mariadb -uroot hadramout_dell42_lab < scripts/billing44-fixture.sql
mariadb -uroot hadramout_dell42_lab < scripts/presence44-fixture.sql
sql "INSERT INTO radreply (username,attribute,op,value) VALUES ('dell42_lab','Reply-Message','=','before')"
for part in backend frontend; do
  out="$app/$part/.next/standalone/$part"
  test -f "$out/server.js"
  mkdir -p "$out/.next" "$out/public" "$stage/$part/.next"
  cp -a "$app/$part/.next/static" "$out/.next/"
  if [[ -d $app/$part/public ]]; then cp -a "$app/$part/public/." "$out/public/"; fi
  cp -a "$ROOT/$part/.next/standalone" "$stage/$part/.next/"
  port=3000
  if [[ $part == backend ]]; then port=3001; fi
  PORT=$port HOSTNAME=127.0.0.1 pm2 start "$out/server.js" --name "hadramout-fixture-$part" --cwd "$out"
done
verify_running() {
  local target=$1 values=$2 balance=$3
  if ! wait_healthy; then
    # Safe structured diagnostics: no environment dump, session or raw app logs.
    for url in http://127.0.0.1:3001/api/health http://127.0.0.1:3000/api/hadramout-health http://127.0.0.1:18080/api/health; do
      curl --noproxy '*' -sS --max-time 5 "$url" |
        node -e 'let s="";process.stdin.on("data",d=>s+=d);process.stdin.on("end",()=>{try{const x=JSON.parse(s);console.log("::error::Dell42 health "+JSON.stringify({status:x.status,dbReady:x.dbReady,commit:x.commit}));}catch{console.log("::error::Dell42 health response is not JSON");}})' || true
    done
    pm2 jlist | node -e 'let s="";process.stdin.on("data",d=>s+=d);process.stdin.on("end",()=>{for(const p of JSON.parse(s))console.log("::error::Dell42 process "+JSON.stringify({name:p.name,status:p.pm2_env.status,restarts:p.pm2_env.restart_time}));})'
    echo "::error::Dell42 expected build $target"
    return 1
  fi
  [[ $(sql "SELECT GROUP_CONCAT(value ORDER BY id) FROM radreply WHERE username='dell42_lab'") == "$values" ]]
  [[ $(sql "SELECT balance FROM pppoe_users WHERE id='p5-user'") == "$balance" ]]
  kill -0 "$radius_pid"
  local response
  response=$(timeout 5 radtest -t pap hadramout_ci fixture-radius-only 127.0.0.1 0 testing123 2>&1)
  grep -q Access-Accept <<<"$response"
}
verify_running "$base" before 4000
chmod 711 "$DIR"
mkdir -m 700 "$DIR/dell-backup"
install -m 600 backend/prisma/migrations/20261231000100_starlink_billing/migration.sql "$DIR/dell-backup/billing44.sql"
install -m 600 backend/prisma/migrations/20270101000100_central_presence/migration.sql "$DIR/dell-backup/presence45.sql"
bash "$tool/db-backup-verify.sh" hadramout_dell42_lab "$DIR/dell-backup" "$DIR/dell-restore"
(cd "$DIR/dell-backup" && sha256sum -c database.sha256)
pm2 stop "${apps[@]}"
# Compare every original column, including the protected voucher inventory. The only
# permitted original-row change is Prisma's new completed migration record.
sql "SELECT TABLE_NAME,COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA='hadramout_dell42_lab' AND TABLE_NAME<>'_prisma_migrations' ORDER BY TABLE_NAME,ORDINAL_POSITION" >"$DIR/columns.tsv"
python3 - "$DIR/columns.tsv" "$DIR/rows.sql" <<'PY'
from pathlib import Path
from collections import defaultdict
import sys
tables = defaultdict(list)
quote = lambda s: '`' + s.replace('`', '``') + '`'
for row in Path(sys.argv[1]).read_text().splitlines():
    table, column = row.split('\t')
    tables[table].append(quote(column))
Path(sys.argv[2]).write_text('\n'.join(
    'SELECT JSON_ARRAY(' + ','.join(columns) + ') FROM ' + quote(table) +
    ' ORDER BY BINARY JSON_ARRAY(' + ','.join(columns) + ');'
    for table, columns in tables.items()))
PY
mariadb -uroot -BN hadramout_dell42_lab <"$DIR/rows.sql" >"$DIR/rows.before"
pnpm --filter @salfanet/backend exec prisma migrate deploy
history complete
[[ $(sql "SELECT COUNT(*) FROM management_memberships") == 0 ]]
[[ $(sql "SELECT COUNT(*) FROM admin_users WHERE role='NETWORK_ADMIN'") == 0 ]]
[[ $(sql "SELECT COUNT(*) FROM information_schema.triggers WHERE trigger_schema='hadramout_dell42_lab' AND trigger_name IN ('management_completed_origin','management_invoice_origin','management_payment_origin')") == 3 ]]
[[ $(sql "SELECT COUNT(*) FROM starlink_bills WHERE accountId='prior' AND review=1 AND origin='LEGACY'") == 1 ]]
[[ $(sql "SELECT COUNT(*) FROM starlink_accounts WHERE id='prior' AND balances IS NULL AND verifiedAt IS NULL") == 1 ]]
[[ $(sql "SELECT COUNT(*) FROM voucher_nas_access WHERE voucherId='prior' AND routerId='owner44'") == 1 ]]
[[ $(sql "SELECT COUNT(*) FROM hotspot_vouchers WHERE id='prior' AND routerId='owner44' AND status='WAITING'") == 1 ]]
pnpm --filter @salfanet/backend exec prisma migrate diff --from-schema-datasource prisma/schema.prisma --to-schema-datamodel prisma/schema.prisma --exit-code
mariadb -uroot -BN hadramout_dell42_lab <"$DIR/rows.sql" >"$DIR/rows.after"
cmp "$DIR/rows.before" "$DIR/rows.after"
switch_build() {
  pm2 stop "${apps[@]}"
  bash "$tool/swap-dirs.sh" "$1" "$app" "$stage" "$previous"
  # These fixture processes were launched with explicit loopback HOSTNAME/PORT.
  # Preserve that saved environment; importing the container's HOSTNAME here
  # would move the listener away from the Nginx loopback upstream.
  pm2 restart "${apps[@]}"
  verify_running "$2" "$3" "$4"
}
switch_build apply "$GITHUB_SHA" before 4000
# A real failed readiness probe must initiate rollback, not report success.
sql "UPDATE pppoe_users SET balance=4050 WHERE id='p5-user'; INSERT INTO radreply (username,attribute,op,value) VALUES ('dell42_lab','Reply-Message','=','after')"
pm2 stop hadramout-fixture-backend
if verify_proxy_health "$GITHUB_SHA" "$origin"; then exit 1; fi
switch_build restore "$base" before,after 4050
history complete
[[ $(sql "SELECT COUNT(*) FROM management_memberships") == 0 ]]
[[ $(sql "SELECT COUNT(*) FROM admin_users WHERE role='NETWORK_ADMIN'") == 0 ]]
[[ $(sql "SELECT COUNT(*) FROM information_schema.triggers WHERE trigger_schema='hadramout_dell42_lab' AND trigger_name IN ('management_completed_origin','management_invoice_origin','management_payment_origin')") == 3 ]]
[[ $(sql "SELECT COUNT(*) FROM starlink_bills WHERE accountId='prior' AND review=1 AND origin='LEGACY'") == 1 ]]
[[ $(sql "SELECT COUNT(*) FROM starlink_accounts WHERE id='prior' AND balances IS NULL AND verifiedAt IS NULL") == 1 ]]
[[ $(sql "SELECT COUNT(*) FROM voucher_nas_access WHERE voucherId='prior' AND routerId='owner44'") == 1 ]]
[[ $(sql "SELECT COUNT(*) FROM hotspot_vouchers WHERE id='prior' AND routerId='owner44' AND status='WAITING'") == 1 ]]
switch_build apply "$GITHUB_SHA" before,after 4050
history complete
[[ $(sql "SELECT COUNT(*) FROM management_memberships") == 0 ]]
[[ $(sql "SELECT COUNT(*) FROM admin_users WHERE role='NETWORK_ADMIN'") == 0 ]]
[[ $(sql "SELECT COUNT(*) FROM information_schema.triggers WHERE trigger_schema='hadramout_dell42_lab' AND trigger_name IN ('management_completed_origin','management_invoice_origin','management_payment_origin')") == 3 ]]
[[ $(sql "SELECT COUNT(*) FROM starlink_bills WHERE accountId='prior' AND review=1 AND origin='LEGACY'") == 1 ]]
[[ $(sql "SELECT COUNT(*) FROM starlink_accounts WHERE id='prior' AND balances IS NULL AND verifiedAt IS NULL") == 1 ]]
[[ $(sql "SELECT COUNT(*) FROM voucher_nas_access WHERE voucherId='prior' AND routerId='owner44'") == 1 ]]
[[ $(sql "SELECT COUNT(*) FROM hotspot_vouchers WHERE id='prior' AND routerId='owner44' AND status='WAITING'") == 1 ]]
mkdir -p "$ROOT/artifacts/dell42"
completed=$(sql "SELECT COUNT(*) FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL")
[[ "$completed" == 50 ]]
COMPLETED="$completed" BASE="$base" TARGET="$GITHUB_SHA" node --input-type=module - <<'JS'
import {writeFileSync,readFileSync} from 'node:fs';
writeFileSync('artifacts/dell42/result.json', JSON.stringify({
  baseline:process.env.BASE,target:process.env.TARGET,fromMigrations:43,toMigrations:Number(process.env.COMPLETED),
  environment:'disposable-debian-container',node:process.versions.node,data:'synthetic',
  passed:['baseline-build','candidate-build','prisma-migrate-deploy','schema-parity',
    'original-columns-preserved','voucher-owner-preserved','legacy-billing-preserved','backup-restored','switch','failed-health',
    'rollback-retains-post-upgrade-writes','reapply','freeradius-pap-available'],
  notVerified:['signed-dashboard-worker','reboot-during-upgrade','physical-router',
    'cloud-path-on-Dell','production-accounting-load'],releaseApproved:false
},null,2)+'\n');
console.log('::notice::PLAN50_LAB_REPORT='+JSON.stringify(JSON.parse(readFileSync('artifacts/dell42/result.json','utf8'))));
JS
echo 'PASS: exact Dell 24.0.12 baseline, Prisma50, build switch, failed health, rollback and reapply. Not signed dashboard or reboot qualification.'

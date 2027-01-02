#!/usr/bin/env bash
# Disposable lab only. Supply an unpacked Debian FreeRADIUS 3 template and optional package root.
set -euo pipefail
umask 077
# Never include shell commands in diagnostics: fixture credentials are interpolated.
trap 'echo "LAB_STEP_FAILED $LINENO" >&2' ERR
[[ ${V24_DISPOSABLE_DB:-} == yes && $EUID != 0 && -z ${DATABASE_URL:-} ]] || exit 2
[[ -f backend/tests/central-failover.lab.cjs && -f ${FR_TEMPLATE:?}/radiusd.conf ]] || exit 2
P=${LAB_ROOT:-}
mkdir -p node_modules/.hr-check
T=$(mktemp -d "${LAB_TMPDIR:-$PWD/node_modules/.hr-check}/lab.XXXXXX")
[[ "$T$P" =~ ^[a-zA-Z0-9_./-]+$ ]] || exit 2
export NODE_ENV=test RADIUSPLUS_LAB_MARIADB=1
export LD_LIBRARY_PATH=$P/usr/lib/x86_64-linux-gnu:$P/usr/lib/freeradius
export PATH=$P/usr/bin:$P/usr/sbin:$PATH
export FR="$T/fr" DB="$T/db" LAB_DICTIONARY=$P/usr/share/freeradius LAB_SECRET_FILE=$T/secret
export NEXTAUTH_SECRET=$(openssl rand -hex 32)
export DATABASE_URL=mysql://fixture:$(openssl rand -hex 24)@127.0.0.1:33953/phase_radsql
export NODE_PATH="$PWD/backend/node_modules:$PWD/node_modules"
mkdir -p "$T/var/run/freeradius" "$T/log/radacct" "$DB"
node -e "for(const port of [33953,33153])require('net').createServer().listen(port,'127.0.0.1',function(){this.close()});for(const port of [38152,38153,38252,38253])require('dgram').createSocket('udp4').bind(port,'127.0.0.1',function(){this.close()})"
if [[ ! -d "$FR" ]];then
cp -a "$FR_TEMPLATE" "$FR"
for f in "$FR"/{clients.conf,sites-enabled/default,mods-enabled/sql,mods-enabled/rest,radiusd.conf}; do
  [[ ! -L "$f" && "$(realpath -m "$f")" == "$FR/"* ]] || exit 2
done
[[ $(ls -A "$FR/sites-enabled") == default ]] || exit 2
sed -i -E "s|^prefix = .*|prefix = $P/usr|;s|^libdir = .*|libdir = $P/usr/lib/freeradius|;s|^raddbdir = .*|raddbdir = $FR|;s|^logdir = .*|logdir = $T/log|;s|^localstatedir = .*|localstatedir = $T/var|" "$FR/radiusd.conf"
for i in 1 2 3; do openssl rand -hex 24 > "$T/secret$i"; done
openssl rand -hex 24 > "$T/dbkey"
fi
cat > "$FR/clients.conf" <<EOF
client localfixture {
 ipaddr = 127.0.0.1
 secret = "$(cat "$T/secret1")"
 require_message_authenticator = yes
}
client authorizedbranch {
 ipaddr = 127.0.0.2
 secret = "$(cat "$T/secret2")"
 require_message_authenticator = yes
}
client unassignedbranch {
 ipaddr = 127.0.0.3
 secret = "$(cat "$T/secret3")"
 require_message_authenticator = yes
}
EOF
C=backend/freeradius-config
sed -e 's/localhost/127.0.0.1/g;s/3306/33953/g;s/salfanet_user/lab_aaa/g;s/salfanet_radius/phase_radsql/g' -e "s/DB_PASSWORD_PLACEHOLDER/$(cat "$T/dbkey")/" "$C/mods-available/sql" > "$FR/mods-enabled/sql"
sed -e 's/localhost:3001/127.0.0.1:33153/g' "$C/mods-available/rest" > "$FR/mods-enabled/rest"
sed -e 's/ipaddr = \*/ipaddr = 127.0.0.1/;5s/port = 0/port = 38152/;11s/port = 0/port = 38153/' "$C/sites-enabled/default" > "$FR/sites-enabled/default"
if [[ ! -d "$DB/mysql" ]]; then
mariadb-install-db --no-defaults --basedir="$P/usr" --datadir="$DB" --auth-root-authentication-method=socket --auth-root-socket-user="$(id -un)" --skip-test-db >"$T/init.log" 2>&1
fi
function start_db {
mariadbd --no-defaults --basedir="$P/usr" --datadir="$DB" --socket="$DB/lab.sock" --pid-file="$DB/lab.pid" --bind-address=127.0.0.1 --port=33953 --innodb-buffer-pool-size=96M --log-error="$DB/error" &
dbpid=$!
}
start_db
cleanup(){
for pid in ${probe:-} ${pressurepid:-} ${frpid:-} ${apipid:-} ${dbpid:-}; do kill "$pid" 2>/dev/null || :; done
wait || :
}
trap cleanup EXIT
for i in {1..40};do [[ -S "$DB/lab.sock" ]] && break; sleep .25;done
test -S "$DB/lab.sock"
function local_sql { mariadb --no-defaults --user="$(id -un)" --socket="$DB/lab.sock" "$@"; }
local_sql -N -e 'SELECT @@version'
local_sql <<SQL

CREATE DATABASE phase_radsql DEFAULT CHARSET utf8mb4 COLLATE utf8mb4_unicode_ci;
CREATE USER 'fixture'@'127.0.0.1' IDENTIFIED BY '$(node -p "new URL(process.env.DATABASE_URL).password")';
GRANT ALL ON phase_radsql.* TO 'fixture'@'127.0.0.1';
CREATE USER IF NOT EXISTS 'lab_aaa'@'127.0.0.1' IDENTIFIED BY '$(cat "$T/dbkey")';
GRANT SELECT, INSERT, UPDATE, DELETE ON phase_radsql.* TO 'lab_aaa'@'127.0.0.1';
SQL
migrations=(backend/prisma/migrations/*/migration.sql)
step=0
for x in "${migrations[@]}"; do
  if [[ ${LAB_SCENARIO:-} == upgrade && $x == */20261231000100_starlink_billing/migration.sql ]]; then
    local_sql phase_radsql < scripts/billing44-fixture.sql
    (cd backend && node --conditions=react-server --import tsx tests/p0-upgrade.lab.cjs seed)
    mariadb-dump --no-defaults --socket="$DB/lab.sock" --user="$(id -un)" --single-transaction --triggers phase_radsql > "$T/p0-backup.sql"
    local_sql -e 'CREATE DATABASE phase_restore CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci'
    local_sql phase_restore < "$T/p0-backup.sql"
    audit='SELECT id,usageQuota,sellingPrice,costPrice,resellerFee FROM hotspot_profiles ORDER BY id; SELECT id,profileId,snapshot_selling_price,snapshot_cost_price,snapshot_reseller_fee FROM hotspot_vouchers ORDER BY id; SELECT acctuniqueid,receivedAt,acctinputoctets,acctoutputoctets,acctsessiontime FROM radacct ORDER BY radacctid; SELECT id,routerId,firstLoginAt,expiresAt,status FROM hotspot_vouchers ORDER BY id; SELECT * FROM voucher_radius_grants ORDER BY voucher_id,router_id;'
    local_sql -N phase_restore -e "$audit" > "$T/restored"
  fi
  local_sql phase_radsql < "$x"
  step=$((step+1))
  if [[ ${LAB_SCENARIO:-} == upgrade && ${V24_CHECKPOINTS:-} == yes && $step -ge 45 && $step -le 50 ]]; then
    # The socket belongs to this throw-away instance. Never restore a backup over
    # the source. The checked-in migration files and production ledger stay intact.
    mariadb-dump --no-defaults --socket="$DB/lab.sock" --user="$(id -un)" --single-transaction --triggers phase_radsql > "$T/step-$step.sql"
    schema="phase_checkpoint_$step"
    local_sql -e "CREATE DATABASE $schema CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci"
    local_sql "$schema" < "$T/step-$step.sql"
    if [[ $step == 48 ]]; then
      # Interrupt after the first committed DDL. Re-running it in place must
      # fail. Recovery starts with the intact checkpoint, in another schema.
      [[ ${migrations[48]} == */20270101000500_voucher_retirement/migration.sql ]]
      sed -n '1,/;$/p' "${migrations[48]}" | local_sql "$schema"
      if local_sql "$schema" < "${migrations[48]}" 2>"$T/partial.err"; then exit 1; fi
      grep -q 'ERROR 1060' "$T/partial.err"
      schema=phase_recover_48
      local_sql -e "CREATE DATABASE $schema CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci"
      local_sql "$schema" < "$T/step-$step.sql"
      echo 'PASS interrupted DDL 49, duplicate column detected, fresh restore of 48'
    fi
    if [[ "$step" == 49 ]]; then
      [[ ${migrations[49]} == */20270101000600_plan_editions/migration.sql ]]
      local_sql -NB "$schema" < scripts/plan-inventory-audit.sql > "$T/plan-before"
      # Interrupt after the first committed DDL, then resume on the same copy.
      sed '/^CREATE TABLE IF NOT EXISTS plan_destinations/,$d' "${migrations[49]}" | local_sql "$schema"
      [[ $(local_sql -N "$schema" -e "SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN ('plan_editions','plan_destinations','plan_policies')") == 1 ]]
    fi
    for ((i=step;i<${#migrations[@]};i++)); do local_sql "$schema" < "${migrations[i]}"; done
    if [[ "$step" == 49 ]]; then
      local_sql "$schema" < "${migrations[49]}"
      local_sql -NB "$schema" < scripts/plan-inventory-audit.sql > "$T/plan-after"
      cmp "$T/plan-before" "$T/plan-after"
      grep -Fxq $'inconsistent_snapshots_review\t3' "$T/plan-after"
      grep -Fxq $'incomplete_snapshots_review\t5' "$T/plan-after"
      [[ $(local_sql -N "$schema" -e "SELECT COUNT(*) FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA=DATABASE() AND TRIGGER_NAME='immutable_plan_terms'") == 1 ]]
      [[ $(local_sql -N "$schema" -e 'SELECT (SELECT COUNT(*) FROM plan_editions)+(SELECT COUNT(*) FROM plan_destinations)+(SELECT COUNT(*) FROM plan_policies)') == 0 ]]
      echo 'PASS DDL 50 partial creation, resume, second replay, same legacy inventory and accounting totals, no automatic owner assignments'
      cat "$T/plan-after"
    fi
    local_sql -N "$schema" -e "$audit" > "$T/at-$step"
    cmp "$T/restored" "$T/at-$step"
    [[ $(local_sql -N "$schema" -e "SELECT COUNT(*) FROM hotspot_vouchers WHERE retired_at IS NOT NULL") == 0 ]]
    echo "PASS restored checkpoint $step to ${#migrations[@]} without auto-retiring fixtures or changing usage, grants or inventory"
  fi
done
echo migrated
if [[ ${LAB_SCENARIO:-} == coa ]]; then
  # Disposable server only. Preserve the strict client configuration and
  # substitute only dictionary locations for a non-system FreeRADIUS install.
  cat > "$FR/sites-enabled/coa-lab" <<'SITE'
listen {
  type = coa
  ipaddr = 127.0.0.1
  port = 38353
  virtual_server = coa_lab
}
server coa_lab {
  recv-coa {
    if (&Acct-Session-Id != "fixture-accepted" || &Framed-IP-Address != 192.0.2.17 || &NAS-IP-Address != 127.0.0.1) {
      reject
    }
    ok
  }
  send-coa {
    ok
  }
}
SITE
  export LAB_RADCLIENT=$(command -v radclient)
  mkdir "$T/tools"
  cat > "$T/tools/radclient" <<'TOOL'
#!/bin/bash
set -eu
[[ $1 == -x && $2 == -d && $3 == /usr/share/freeradius ]] || exit 2
shift 3
exec "$LAB_RADCLIENT" -x -d "$FR" -D "$LAB_DICTIONARY" "$@"
TOOL
  chmod 700 "$T/tools/radclient"
  export PATH="$T/tools:$PATH"
fi
freeradius -C -l stdout -d "$FR" -D "$LAB_DICTIONARY" > "$T/config.log" 2>&1
echo configured
runNode=(node --conditions=react-server --import tsx)
cd backend
case "${LAB_SCENARIO:-failover}" in
  plans)
    "${runNode[@]}" tests/plan-editions.lab.cjs
    source ../scripts/tenant-restore.lab.sh
    verify_tenant_restore phase_radsql "$dbpid"
    exit ;;
  coa) "${runNode[@]}" tests/coa-loopback.lab.cjs; exit ;;
  devices) "${runNode[@]}" --test tests/antenna-starlink.lab.cjs; exit ;;
  direct) "${runNode[@]}" --test tests/direct-enrollment.lab.cjs; exit ;;
  gateways) "${runNode[@]}" --test tests/gateway-flow.lab.cjs; exit ;;
  upgrade)
    local_sql -N phase_radsql -e "$audit" > "$T/current"
    cmp "$T/restored" "$T/current"
    [[ $(local_sql -N phase_radsql -e "SELECT COUNT(*) FROM starlink_bills WHERE accountId='prior' AND origin='LEGACY' AND review=1") == 1 ]]
    [[ $(local_sql -N phase_radsql -e "SELECT COUNT(*) FROM starlink_accounts WHERE id='prior' AND balances IS NULL AND verifiedAt IS NULL") == 1 ]]
    echo 'PASS billing rows remain unverified through the 43 to 50 upgrade'
    echo 'PASS isolated restore and comparison of accounting, receipts, stock and grants'
    "${runNode[@]}" tests/p0-upgrade.lab.cjs verify
    exit ;;
  remediation)
    "${runNode[@]}" tests/remediation.lab.cjs
    # Compare all rows after a fresh restore, not just a successful dump exit.
    function dump_fixture {
      mariadb-dump --no-defaults --socket="$DB/lab.sock" --user="$(id -un)" --single-transaction         --triggers --skip-comments --order-by-primary --hex-blob "$1"
    }
    dump_fixture phase_radsql > "$T/fixture.sql"
    local_sql -e 'CREATE DATABASE phase_recovered CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci'
    local_sql phase_recovered < "$T/fixture.sql"
    for schema in phase_radsql phase_recovered; do
      local_sql -BN "$schema" -e 'SELECT voucherId,routerId FROM voucher_nas_access ORDER BY voucherId,routerId;
        SELECT kind,recordId,organizationId,routerId,areaId FROM management_origins ORDER BY kind,recordId;
        SELECT COUNT(*) FROM information_schema.triggers WHERE trigger_schema=DATABASE()' > "$T/$schema.rows"
      dump_fixture "$schema" | grep '^INSERT INTO' | sha256sum > "$T/$schema.sha"
    done
    cmp "$T/phase_radsql.rows" "$T/phase_recovered.rows"
    cmp "$T/phase_radsql.sha" "$T/phase_recovered.sha"
    echo 'PASS restored all synthetic rows, trigger count, NAS grants and receipt origins in separate schema'
    exit ;;
  manager-activation)
    # This branch exists only after the private DB and local-only guard above.
    export NETWORK_MANAGER_ENABLED=true REDIS_URL=redis://127.0.0.1:1
    export UPLOAD_DIR="$T/uploads" MANAGER_LAB_HOME="$T/manager"
    mkdir -m 700 "$UPLOAD_DIR" "$MANAGER_LAB_HOME"
    "${runNode[@]}" tests/manager-activation.lab.cjs
    exit ;;
  removal) NETWORK_MANAGER_ENABLED=true "${runNode[@]}" tests/voucher-removal.lab.cjs
    local_sql -B phase_radsql < ../scripts/voucher-archive-audit.sql
    exit ;;
  owners-ui) "${runNode[@]}" tests/p0-owners-ui.lab.cjs; exit ;;
  presence|scope|owners) "${runNode[@]}" "tests/p0-${LAB_SCENARIO}.lab.cjs"; exit ;;
  failover|cohort|starlink-pressure|outage|plan-pressure) ;;
  *) exit 2 ;;
esac
"${runNode[@]}" tests/central-handlers.lab.cjs > "$T/api.log" 2>&1 &
apipid=$!
for i in {1..90};do grep -q listening "$T/api.log" && break; sleep .25;done
grep -q listening "$T/api.log"
echo handlers_ready
if [[ ${LAB_SCENARIO:-} == cohort ]]; then "${runNode[@]}" tests/cloud-cohort.lab.cjs; exit; fi
cp -a "$T/fr" "$T/backup"
sed -i "s|$T/fr|$T/backup|g;s|^pidfile = .*|pidfile = $T/backup.pid|" "$T/backup/radiusd.conf"
sed -i 's/38152/38252/g;s/38153/38253/g' "$T/backup/sites-enabled/default"
export LAB_BACKUP="$T/backup"
if [[ ${LAB_SCENARIO:-} == starlink-pressure ]]; then
  "${runNode[@]}" tests/starlink-pressure.lab.cjs >"$T/pressure.log" 2>&1 &
  pressurepid=$!
  for i in {1..60}; do grep -q '^pressure_ready' "$T/pressure.log" && break; sleep .25; done
  grep -q '^pressure_ready' "$T/pressure.log"
fi
if [[ ${LAB_SCENARIO:-} == outage ]]; then
  # Only the child created by start_db, never an externally supplied PID.
  function wait_probe {
    for i in {1..1600}; do
      [[ -f "$T/$1" ]] && return 0
      kill -0 "$probe" || return 1
      sleep .1
    done
    return 1
  }
  PROBE_DIR="$T" "${runNode[@]}" tests/central-failover.lab.cjs &
  probe=$!
  wait_probe prepared
  kill -TERM "$dbpid"
  wait "$dbpid"
  unset dbpid
  touch "$T/unavailable"
  wait_probe retry
  start_db
  for i in {1..120}; do local_sql -e 'SELECT 1' >/dev/null 2>&1 && break; sleep .25; done
  local_sql -e 'SELECT 1' >/dev/null
  touch "$T/recovered"
  wait "$probe"
  unset probe
else
  time "${runNode[@]}" tests/central-failover.lab.cjs
fi
if [[ -n ${pressurepid:-} ]]; then
  kill -USR2 "$pressurepid"
  wait "$pressurepid"
  unset pressurepid
  grep '^{"cycles":' "$T/pressure.log"
fi

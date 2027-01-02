#!/bin/bash
# Local MariaDB only. Restore into a separate, network-disabled instance.
set -euo pipefail
umask 077
[ "$(id -u)" = 0 ] && [ "$#" = 3 ] || exit 2
db=$1
out=$2
scratch=$3
[[ "$db" =~ ^[A-Za-z0-9_]+$ ]] || exit 2
[ -d "$out" ] && [ ! -e "$out/database.sql" ] && [ ! -e "$scratch" ] || exit 2
[ "$(stat -c %u "$out")" = 0 ] || exit 2
main=(mariadb --no-defaults --protocol=socket --socket=/run/mysqld/mysqld.sock -uroot --batch --skip-column-names)
# All application base tables must support a transaction-consistent dump.
count=$("${main[@]}" --execute="SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='$db' AND table_type='BASE TABLE'")
nontransactional=$("${main[@]}" --execute="SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='$db' AND table_type='BASE TABLE' AND engine <> 'InnoDB'")
[[ "$count" =~ ^[0-9]+$ ]] && [ "$count" -gt 0 ] && [ "$nontransactional" = 0 ] || exit 1
mariadb-dump --no-defaults --protocol=socket --socket=/run/mysqld/mysqld.sock -uroot \
  --single-transaction --quick --skip-lock-tables --routines --events --triggers --hex-blob "$db" >"$out/database.sql"
[ -s "$out/database.sql" ] || exit 1
mkdir -m 700 "$scratch"
chown mysql:mysql "$scratch"
pid=
cleanup() {
  if [ -n "$pid" ]; then
    mariadb-admin --no-defaults --protocol=socket --socket="$scratch/mysql.sock" -uroot shutdown >/dev/null 2>&1 || kill "$pid" 2>/dev/null || true
    wait "$pid" 2>/dev/null || true
  fi
  # Only the newly created verification instance, never the backup or previous release.
  rm -rf -- "$scratch"
}
trap cleanup EXIT
mariadb-install-db --no-defaults --user=mysql --datadir="$scratch/data" --auth-root-authentication-method=normal --skip-test-db >/dev/null
mariadbd --no-defaults --user=mysql --datadir="$scratch/data" --socket="$scratch/mysql.sock" \
  --pid-file="$scratch/mysql.pid" --skip-networking --event-scheduler=OFF --local-infile=0 --log-error="$scratch/restore.log" >/dev/null 2>&1 &
pid=$!
restore=(mariadb --no-defaults --protocol=socket --socket="$scratch/mysql.sock" -uroot --batch --skip-column-names)
ready=false
for i in $(seq 1 60); do
  if "${restore[@]}" --execute='SELECT 1' >/dev/null 2>&1; then ready=true;break;fi
  kill -0 "$pid" 2>/dev/null || exit 1
  sleep 1
done
[ "$ready" = true ]
"${restore[@]}" --execute="CREATE DATABASE \`$db\`"
"${restore[@]}" "$db" <"$out/database.sql"
restored=$("${restore[@]}" --execute="SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='$db' AND table_type='BASE TABLE'")
[ "$restored" = "$count" ]
trigger_sql="SELECT TRIGGER_NAME,EVENT_MANIPULATION,EVENT_OBJECT_TABLE,ACTION_TIMING FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA='$db' ORDER BY TRIGGER_NAME"
"${main[@]}" --execute="$trigger_sql" >"$out/triggers.source"
"${restore[@]}" --execute="$trigger_sql" >"$out/triggers.restored"
cmp -s "$out/triggers.source" "$out/triggers.restored" || exit 1
# A schema-50 restore requires the entire 44..50 chain. No wildcard
# discovery or unverified directory entries are executed on the restore.
plans=false
if [[ -e $out/plans50 || -L $out/plans50 ]]; then
  plans=true
  [[ -d $out/plans50 && ! -L $out/plans50 && $(stat -c '%u:%a' "$out/plans50") == 0:700 ]]
  [[ -f $out/billing44.sql && -f $out/presence45.sql ]]
  scripts=(20270101000200_network_delegation.sql 20270101000300_radius_remediation.sql 20270101000400_router_custody.sql 20270101000500_voucher_retirement.sql 20270101000600_plan_editions.sql)
  [[ $(find "$out/plans50" -mindepth 1 -maxdepth 1 -printf . | wc -c) == 5 ]]
  for file in "${scripts[@]}"; do
    [[ -f $out/plans50/$file && ! -L $out/plans50/$file && $(stat -c '%u:%a:%h' "$out/plans50/$file") == 0:600:1 ]]
  done
  (cd "$out/plans50"; sha256sum --check --strict - >/dev/null <<'PLAN_DIGESTS'
02375b1dc08c461f2dc5042724f0170d177ddd59e760060573b0049653010707  20270101000200_network_delegation.sql
dfb3a70a4a280ecd36ad8f7aecebc12c9549328878cdeec0bb9b61e38414f90a  20270101000300_radius_remediation.sql
644f410992c03da4a43fb94dba9f104845b8dc04752054f50e2b111632593769  20270101000400_router_custody.sql
866f256bc6bc70e05fa43093d0ecb4809afaa021c1c70aed0a07320f9a051060  20270101000500_voucher_retirement.sql
9740970169c2411fa5353e1063537b8b1540d728a8de2fe0e656ac1045da9dab  20270101000600_plan_editions.sql
PLAN_DIGESTS
  )
fi
# Only the separately authorized Dell transition may supply this exact SQL.
# It is replayed against the network-disabled restore, never the live socket.
if [[ -e $out/billing44.sql || -L $out/billing44.sql || -e $out/presence45.sql || -L $out/presence45.sql ]]; then
  [[ ! -e $out/dell42.sql && ! -L $out/dell42.sql && ! -e $out/airmax.sql && ! -L $out/airmax.sql ]]
  # Validate BOTH scripts before running the first on the offline restore.
  for file in billing44.sql presence45.sql; do
    [[ ! -L $out/$file && -f $out/$file && $(stat -c '%u:%a:%h' "$out/$file") == 0:600:1 ]]
  done
  (cd "$out"; sha256sum --check - >/dev/null <<'SQL_DIGESTS'
fda165a34658eb2a76cc9e777fdf30a1d054a21104850d969ab6d8d86b750730  billing44.sql
2cc427eb61a9fde4366f1cb8d1b5b63377e27748422e97c88f289fc5e5f5d166  presence45.sql
SQL_DIGESTS
  )
  legacy=$("${restore[@]}" "$db" -e 'SELECT COUNT(*) FROM starlink_profiles p JOIN starlink_accounts a ON a.id=p.accountId AND a.tenant=p.tenant WHERE p.invoices IS NOT NULL')
  "${restore[@]}" "$db" <"$out/billing44.sql"
  expanded=$("${restore[@]}" --execute="SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='$db' AND table_type='BASE TABLE'")
  [[ $expanded == "$((count+5))" ]]
  [[ $("${restore[@]}" "$db" -e "SELECT COUNT(*) FROM starlink_bills WHERE origin='LEGACY' AND review=1") == "$legacy" ]]
  [[ $("${restore[@]}" "$db" -e 'SELECT COUNT(*) FROM starlink_accounts WHERE balances IS NOT NULL OR verifiedAt IS NOT NULL') == 0 ]]
  "${restore[@]}" --execute="$trigger_sql" >"$out/triggers.expanded"
  cmp -s "$out/triggers.source" "$out/triggers.expanded"
  legacy=$("${restore[@]}" "$db" -e 'SELECT COUNT(*) FROM hotspot_vouchers')
  "${restore[@]}" "$db" <"$out/presence45.sql"
  expanded=$("${restore[@]}" --execute="SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='$db' AND table_type='BASE TABLE'")
  [[ $expanded == "$((count+9))" ]]
  [[ $("${restore[@]}" "$db" -e 'SELECT COUNT(*) FROM hotspot_vouchers') == "$legacy" ]]
  [[ $("${restore[@]}" "$db" -e 'SELECT COUNT(*) FROM voucher_usage_bindings') == 0 ]]
  "${restore[@]}" "$db" -e 'SELECT 1 FROM voucher_nas_access LIMIT 0'
  "${restore[@]}" --execute="$trigger_sql" >"$out/triggers.expanded"
  [[ $(wc -l <"$out/triggers.expanded") == $((5+$(wc -l <"$out/triggers.source"))) ]]
  grep -vE '^hadramout_(nas_epoch|path_epoch|accounting_insert|accounting_update|receipt_progress)[[:space:]]' "$out/triggers.expanded" | cmp -s "$out/triggers.source" -
  if $plans; then
    for file in "${scripts[@]}"; do
      "${restore[@]}" "$db" <"$out/plans50/$file"
    done
    expanded=$("${restore[@]}" --execute="SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='$db' AND table_type='BASE TABLE'")
    [[ $expanded == "$((count+24))" ]]
    [[ $("${restore[@]}" "$db" -e 'SELECT COUNT(*) FROM hotspot_vouchers') == "$legacy" ]]
    [[ $("${restore[@]}" "$db" -e 'SELECT EXISTS(SELECT 1 FROM hotspot_vouchers WHERE retired_at IS NOT NULL)
       OR EXISTS(SELECT 1 FROM management_memberships) OR EXISTS(SELECT 1 FROM voucher_retirements)
       OR EXISTS(SELECT 1 FROM plan_editions) OR EXISTS(SELECT 1 FROM plan_destinations)
       OR EXISTS(SELECT 1 FROM plan_policies) OR EXISTS(SELECT 1 FROM admin_users WHERE role="NETWORK_ADMIN")') == 0 ]]
    "${restore[@]}" "$db" -e 'SELECT 1 FROM voucher_nas_access LIMIT 0'
    "${restore[@]}" --execute="$trigger_sql" >"$out/triggers.plans"
    [[ $(wc -l <"$out/triggers.plans") == $((9+$(wc -l <"$out/triggers.expanded"))) ]]
    grep -vE '^(management_invoice_origin|management_payment_origin|management_completed_origin|capture_invoice_area|capture_receipt_area|capture_settlement_area|capture_payment_origin|keep_voucher_retired|immutable_plan_terms)[[:space:]]' "$out/triggers.plans" | cmp -s "$out/triggers.expanded" -
  fi
  printf '%s\n' "$expanded" >"$out/database-expanded-tables"
elif [ -e "$out/dell42.sql" ]; then
  [ ! -e "$out/airmax.sql" ]
  [ -f "$out/dell42.sql" ] && [ ! -L "$out/dell42.sql" ] && [ "$(stat -c %u "$out/dell42.sql")" = 0 ]
  (cd "$out"; printf '%s  dell42.sql\n' f7b554280b8331331c4c74e5668be05b08e448841ca7172646e93943c627bfd2 | sha256sum -c - >/dev/null)
  "${restore[@]}" "$db" <"$out/dell42.sql"
  expanded=$("${restore[@]}" --execute="SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='$db' AND table_type='BASE TABLE'")
  [ "$expanded" -eq "$((count+2))" ]
  "${restore[@]}" --execute="$trigger_sql" >"$out/triggers.expanded"
  cmp -s "$out/triggers.source" "$out/triggers.expanded"
  printf '%s\n' "$expanded" >"$out/database-expanded-tables"
fi
# Rehearse the exact five additive tables only on the isolated restored copy.
if [ -e "$out/airmax.sql" ]; then
  [ -f "$out/airmax.sql" ] && [ ! -L "$out/airmax.sql" ] && [ "$(stat -c %u "$out/airmax.sql")" = 0 ] || exit 1
  (cd "$out"; printf '%s  airmax.sql\n' 16bda22a367aeb3830f4959836d9489ba04cdd74ea78a055215ce90363931c7f | sha256sum -c - >/dev/null)
  "${restore[@]}" "$db" <"$out/airmax.sql"
  expanded=$("${restore[@]}" --execute="SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='$db' AND table_type='BASE TABLE'")
  [ "$expanded" -eq "$((count+5))" ]
  "${restore[@]}" --execute="$trigger_sql" >"$out/triggers.expanded"
  cmp -s "$out/triggers.source" "$out/triggers.expanded"
  printf '%s\n' "$expanded" >"$out/database-expanded-tables"
fi
mariadb-check --no-defaults --protocol=socket --socket="$scratch/mysql.sock" -uroot --check "$db" >/dev/null
(cd "$out" && sha256sum database.sql > database.sha256 && sha256sum -c database.sha256 >/dev/null)
printf '%s\n' "$restored" >"$out/database-restored-tables"

#!/usr/bin/env bash
# CI-only, exact candidate; never connect to an operator database.
set -Eeuo pipefail
umask 077
[ "${GITHUB_ACTIONS:-}" = true ] && [ "${GITHUB_REPOSITORY:-}" = salehbinamrat/Hadramout-Radiusnew ] || exit 2
[ "${DATABASE_URL:-}" = mysql://fixture:fixture@127.0.0.1:3306/hadramout_schema_lab ] || exit 2
[[ "${SCHEMA_LAB_CONTAINER:-}" =~ ^[a-f0-9]{64}$ ]] || exit 2
[ "$(git rev-parse HEAD)" = "${GITHUB_SHA:?}" ] || exit 2
out="${RUNNER_TEMP:?}/radius2-schema-lab"
mkdir -p "$out"
printf '%s\n' "$GITHUB_SHA" >"$out/candidate-commit.txt"
trap 'rc=$?; if [ "$rc" -ne 0 ]; then echo "::error::Schema check failed at line $LINENO (status $rc)"; printf "FAILED: exit=%s, line=%s\n" "$rc" "$LINENO" >"$out/result.txt"; fi' ERR
sql() { docker exec -i "$SCHEMA_LAB_CONTAINER" mariadb --batch --skip-column-names -ufixture -pfixture hadramout_schema_lab "$@"; }
diff_schema() {
  local rc
  if pnpm --filter @salfanet/backend exec prisma migrate diff --from-schema-datasource prisma/schema.prisma --to-schema-datamodel prisma/schema.prisma --exit-code >"$RUNNER_TEMP/parity.log" 2>&1; then
    return 0
  else
    rc=$?
  fi
  # Annotate structural differences only, never the connection or row data.
  awk '/^(\[.\] |  \[.\] )/ && !/[:@]/ && ++n<=15 {print "::error::Schema parity " substr($0,1,160)}' "$RUNNER_TEMP/parity.log"
  return "$rc"
}
[ "$(sql -e "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE()")" = 0 ]
pnpm --filter @salfanet/backend exec prisma migrate diff --from-empty --to-schema-datamodel prisma/schema.prisma --script >"$out/0_init.candidate.sql"
test -s "$out/0_init.candidate.sql"
(cd "$out" && sha256sum 0_init.candidate.sql > SHA256SUMS)
# Reject destructive SQL in the generated fresh baseline before applying it.
if grep -Eiq '^[[:space:]]*(DROP|TRUNCATE|DELETE|UPDATE)[[:space:]]' "$out/0_init.candidate.sql"; then
  echo "::error::Generated baseline contains a destructive statement"
  exit 1
fi
# Test the actual checked-in migration chain from an empty database.
baseline=backend/prisma/migrations/0_init/migration.sql
test -s "$baseline"
echo "93a0d761b966b7ef0c40b0faedc1bd01edb8592908f5feccd3794a3afbb46b1c  $baseline" | sha256sum -c -
pnpm --filter @salfanet/backend exec prisma migrate deploy
pnpm --filter @salfanet/backend exec prisma migrate status
[ "$(sql -e "SELECT COUNT(*) FROM _prisma_migrations WHERE migration_name IN ('0_init','20261213_p0_central_radius_and_templates') AND finished_at IS NOT NULL AND rolled_back_at IS NULL")" = 2 ]
diff_schema
sql <<'SQL'
INSERT INTO map_settings (id,defaultLat,defaultLon,updatedAt) VALUES ('ci_saved',0,0,NOW(3));
INSERT INTO map_settings (id,updatedAt) VALUES ('ci_default',NOW(3));
INSERT INTO radcheck (username,attribute,op,value) VALUES ('ci_schema_preserve','Cleartext-Password',':=','fixture-only');
INSERT INTO radacct_archive (radacctid,acctsessionid,acctuniqueid,username,nasipaddress,
  acctinputoctets,acctoutputoctets,calledstationid,callingstationid,acctterminatecause,framedipaddress,acctstoptime)
VALUES (987654,'ci_session','ci_archive_unique','ci_schema_preserve','127.0.0.1',
  4294967296,2147483648,'fixture','fixture','User-Request','127.0.0.2',NOW(3));
INSERT INTO radacct_usage_archive (username,archived_input_bytes,archived_output_bytes,archived_total_bytes,updated_at)
VALUES ('ci_schema_preserve',4294967296,2147483648,6442450944,NOW(3));
SQL
assert_data() {
  [ "$(sql -e "SELECT COUNT(*) FROM map_settings WHERE (id='ci_saved' AND defaultLat=0 AND defaultLon=0) OR (id='ci_default' AND defaultLat=14.5425 AND defaultLon=49.1242)")" = 2 ]
  [ "$(sql -e "SELECT CONCAT(radacctid,':',acctinputoctets,':',acctoutputoctets) FROM radacct_archive WHERE acctuniqueid='ci_archive_unique'")" = 987654:4294967296:2147483648 ]
  [ "$(sql -e "SELECT COUNT(*) FROM radcheck WHERE username='ci_schema_preserve' AND value='fixture-only'")" = 1 ]
  [ "$(sql -e "SELECT CONCAT(archived_input_bytes,':',archived_output_bytes,':',archived_total_bytes) FROM radacct_usage_archive WHERE username='ci_schema_preserve'")" = 4294967296:2147483648:6442450944 ]
}
assert_data
for pass in 1 2; do
  sql < backend/prisma/migrations/20261227000200_map_defaults/migration.sql
  sql < backend/prisma/migrations/20261213_p0_central_radius_and_templates/migration.sql
  assert_data
  diff_schema
done
# Deploy again with live fixture data; no pending migrations may replay destructively.
pnpm --filter @salfanet/backend exec prisma migrate deploy
assert_data
diff_schema
# Exercise the actual installer schema command, without the destructive flag.
pnpm --filter @salfanet/backend exec prisma db push --skip-generate
assert_data
diff_schema
printf '%s\n' 'fresh migration deploy/status, repeat deploy, two additive replays, 64-bit accounting preservation, non-destructive db push and schema parity verified; not an upgrade or production approval' >"$out/result.txt"
# Publish the exact generated SQL as bounded, machine-readable log records so it can
# be reviewed and committed without transcribing or modifying generated SQL by hand.
base64 -w 1000 "$out/0_init.candidate.sql" | sed 's/^/SCHEMA_BASELINE_B64:/'
echo "SCHEMA_BASELINE_SHA256:$(cut -d ' ' -f1 "$out/SHA256SUMS")"
echo 'PASS: independent MariaDB fresh schema and additive replay; no production approval.'

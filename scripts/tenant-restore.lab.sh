# Source only in a private lab after the test worker disconnects. Its caller
# created an empty disposable datadir and owns local_sql and the child PID.
function verify_tenant_restore {
  local source=$1 child=$2 schema
  [[ ${V24_DISPOSABLE_DB:-} == yes && ${NODE_ENV:-} == test && $EUID != 0 ]] || return 2
  [[ $source == phase_radsql || $source == phase2_agent ]] || return 2
  [[ $DB == "$T/db" && -S "$DB/lab.sock" && ! -L "$DB" && "$(cat "$DB/lab.pid")" == "$child" ]] || return 2
  [[ "$(local_sql -BN -e 'SELECT @@datadir')" == "$(realpath "$DB")/" ]] || return 2
  [[ "$(local_sql -BN "$source" -e 'SELECT COUNT(*) FROM plan_editions')" -gt 0 ]] || return 2
  local -a fixture=(mariadb-dump --no-defaults --socket="$DB/lab.sock" --user="$(id -un)"
    --single-transaction --triggers --skip-comments --order-by-primary --hex-blob)
  # No replacement of an existing database or restore into the original.
  "${fixture[@]}" "$source" > "$T/after.sql"
  local_sql -e 'CREATE DATABASE phase_post_recovery CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci'
  local_sql phase_post_recovery < "$T/after.sql"
  for schema in "$source" phase_post_recovery; do
    local_sql -BN "$schema" -e 'SELECT TABLE_NAME,AUTO_INCREMENT FROM information_schema.TABLES
        WHERE TABLE_SCHEMA=DATABASE() AND AUTO_INCREMENT IS NOT NULL ORDER BY TABLE_NAME;
      SELECT TRIGGER_NAME,EVENT_OBJECT_TABLE,ACTION_TIMING,EVENT_MANIPULATION FROM information_schema.TRIGGERS
        WHERE TRIGGER_SCHEMA=DATABASE() ORDER BY TRIGGER_NAME;' > "$T/$schema.structure"
    "${fixture[@]}" "$schema" | grep '^INSERT INTO' | sha256sum > "$T/$schema.data"
  done
  cmp "$T/$source.data" "$T/phase_post_recovery.data"
  cmp "$T/$source.structure" "$T/phase_post_recovery.structure"
  echo "PASS E06 $source full post-event restore into empty sibling schema, ordered inserts, auto-increment counters and trigger inventory match"
}

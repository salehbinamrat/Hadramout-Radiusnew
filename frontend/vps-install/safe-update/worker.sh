#!/bin/bash
# Stable, root-owned supervisor. Never execute release code as root.
set -Eeuo pipefail
export PATH=/usr/sbin:/usr/bin:/sbin:/bin:/usr/local/bin
umask 077
exec >/dev/null 2>&1
STATE=/var/lib/hadramout-update
PRIVATE=$STATE/private
LIB=/usr/local/lib/hadramout-update
APP=/var/www/salfanet-radius
PARENT=/var/www
[ "$(id -u)" = 0 ] || exit 1
# An interrupted root installer must be resumed before any ordinary update.
if [ -e "$PRIVATE/dell42-install.pending" ] && [ "${1:-}" != --recover ]; then exit 1; fi
readonly PRESENCE_BASE=9be538d8c438f72fcfedd1dd7bf0deed3dbee0c7
readonly DEVICES_BASE=903835eb662146e8b6b328b6c2bd9bce95645dda
MAINTENANCE=false
PLANS=false
history_mode=history
transition_mode=transition
BASE_EXPANDED=false
permit_mode=permit
if [ "${1:-}" = --dell42-maintenance ]; then
  [ "$#" = 1 ] || exit 1
  MAINTENANCE=true
  shift
elif [ "${1:-}" = --recover ] && [ -f "$PRIVATE/swap.journal" ] &&
     [ "$(sed -n '4p' "$PRIVATE/swap.journal")" = COMMITTED ]; then
  MAINTENANCE=true
  permit_mode=committed
elif [ "${1:-}" = --recover ] && [ -f "$PRIVATE/dell42-maintenance.json" ] && [ -f "$PRIVATE/swap.journal" ]; then
  MAINTENANCE=true
  permit_mode=recovery-permit
elif [ -e "$PRIVATE/dell42-maintenance.json" ] && [ "${1:-}" != --recover ]; then
  # Never consume a maintenance authorization through an ordinary panel request.
  exit 1
fi
APP_USER=$(cat /etc/hadramout-update/app-user)
[[ "$APP_USER" =~ ^[a-z_][a-z0-9_-]*$ ]] && [ "$APP_USER" != root ] || exit 1
APP_HOME=$(getent passwd "$APP_USER" | cut -d: -f6)
[ -d "$APP_HOME" ] || exit 1
as_app() {
  runuser -u "$APP_USER" -- env -i HOME="$APP_HOME" USER="$APP_USER" LOGNAME="$APP_USER" \
    PATH="$PATH" LANG=C.UTF-8 COREPACK_ENABLE_DOWNLOAD_PROMPT=0 GIT_TERMINAL_PROMPT=0 \
    GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_ALLOW_PROTOCOL=https:file "$@"
}
# All process management targets the existing app user's daemon.
pm() { as_app pm2 "$@"; }
SERVICES=(salfanet-frontend salfanet-backend salfanet-cron salfanet-wa)
stop_services() { for name in "$@"; do pm stop "$name" || return 1; done; }
start_services() {
  for name in "$@"; do pm restart "$APP/ecosystem.config.js" --only "$name" --update-env || return 1; done
}
all_online() {
  pm jlist | node -e 'let s="";process.stdin.on("data",c=>s+=c);process.stdin.on("end",()=>{try{const p=JSON.parse(s);if(!process.argv.slice(1).every(n=>p.some(x=>x.name===n&&x.pm2_env?.status==="online")))process.exit(1)}catch{process.exit(1)}})' "$@"
}
# Avoid sourcing any environment file. Only the root-owned request is parsed.
if ! mapfile -t req <"$PRIVATE/request" 2>/dev/null; then
  [ ! -e "$PRIVATE/swap.journal" ] || exit 1
  exit 0
fi
TARGET=${req[0]:-}
DIGEST=${req[1]:-}
OP=${req[2]:-}
[[ -z "$OP" || "$OP" =~ ^[a-f0-9]{32}$ ]] || exit 1
source "$LIB/verify-deployment.sh"
[[ "$TARGET" =~ ^[a-f0-9]{40}$ && "$DIGEST" =~ ^[a-f0-9]{64}$ ]] || exit 1
if $MAINTENANCE; then
  [ -z "$OP" ] || exit 1
  verified=$(node "$LIB/verify-dell42-maintenance.mjs" "$permit_mode" "$TARGET" "$DIGEST")
  # The policy comes only from the root verifier after signature validation.
  # A committed journal can only finish cleanup. It cannot start expansion.
  if [[ $permit_mode != committed ]]; then
    read -r _ _ _ _ signed_policy _ <<<"$verified"
    if [[ $signed_policy == plans50-maintenance ]]; then
      PLANS=true
      history_mode=history50
      transition_mode=transition50
    fi
  fi
fi
exec 8>"$PRIVATE/worker.lock"
flock -n 8 || exit 1
[ ! -f "$PRIVATE/v24.journal" ] || exit 1
if [ "${1:-}" != --recover ] && [ -e "$PRIVATE/expansion.pending" ]; then exit 1; fi
STEP=preflight
LOCAL=
STARTED=$(date +%s)
status() {
  local phase=$1 step=$2 error=$3 new=$4 tmp
  tmp=$(mktemp "$STATE/.status.XXXXXX") || return 1
  printf '{"phase":"%s","step":"%s","targetCommit":"%s","localCommit":"%s","errorCode":"%s","newCommit":"%s","startedAt":%s,"finishedAt":%s}\n' \
    "$phase" "$step" "$TARGET" "$LOCAL" "$error" "$new" "$STARTED" "$(date +%s)" >"$tmp" || return 1
  if [ -n "$OP" ]; then sed -i 's/^{/{"operationId":"'"$OP"'",/' "$tmp" || return 1; fi
  chmod 644 "$tmp" || return 1
  mv -T "$tmp" "$STATE/status.json" || return 1
  if [ "$phase" != running ] && [ -n "$OP" ]; then
    node --experimental-strip-types --no-warnings "$LIB/journal.mjs" finish "$OP" || return 1
  fi
  sync -f "$STATE"
}
step() { STEP=$1;status running "$STEP" "" ""; }
read_database() {
  DB=$(as_app node -e 'const fs=require("node:fs"),u=require("node:util");const e=u.parseEnv(fs.readFileSync(process.argv[1],"utf8"));const d=new URL(e.DATABASE_URL);if(d.protocol!=="mysql:"||!["localhost","127.0.0.1"].includes(d.hostname)||!["","3306"].includes(d.port)||d.searchParams.has("socket")||!/^\/[A-Za-z0-9_]+$/.test(d.pathname))process.exit(1);if(e.UPLOAD_DIR&&e.UPLOAD_DIR!=="/var/data/salfanet/uploads")process.exit(1);process.stdout.write(d.pathname.slice(1))' "${1:-$APP}/.env") || return 1
  [[ "$DB" =~ ^[A-Za-z0-9_]+$ ]]
}
# Never retain a successful status on boot on the strength of HEAD alone.
schema_matches() {
  as_app bash -ec 'cd "$1/backend"; pnpm exec prisma migrate diff --from-schema-datasource prisma/schema.prisma --to-schema-datamodel prisma/schema.prisma --exit-code' bash "$1"
}
dell42_history() {
  mariadb --no-defaults --protocol=socket --socket=/run/mysqld/mysqld.sock -uroot -BN "$DB" \
    -e "SELECT migration_name,checksum,IF(finished_at IS NULL,0,1),DATE_FORMAT(started_at,'%Y%m%d%H%i%s.%f') FROM _prisma_migrations WHERE rolled_back_at IS NULL ORDER BY started_at" |
    as_app node "$LIB/verify-dell42-maintenance.mjs" "$history_mode" "${2:-$APP}" "$1" || return 1
  [ "$(mariadb --no-defaults --protocol=socket --socket=/run/mysqld/mysqld.sock -uroot -BN "$DB" \
    -e "SELECT COUNT(*) FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA=DATABASE() AND EVENT_OBJECT_TABLE='radacct'
        AND ACTION_TIMING='BEFORE' AND EVENT_MANIPULATION='UPDATE'
        AND TRIGGER_NAME IN ('hadramout_radacct_counters','hadramout_radacct_closed_start','hadramout_radacct_closed_evidence')")" = 3 ]
}
recovery_database() {
  read_database || return 1
  local before after
  if $MAINTENANCE &&
      [ "$(as_app git -C "$APP" rev-parse HEAD)" = "$LOCAL" ]; then
    case "$LOCAL" in
      "$PRESENCE_BASE") before=43; after=45; if $PLANS; then after=50; fi ;;
      "$DEVICES_BASE") before=42; after=43 ;;
      *) return 1 ;;
    esac
    if dell42_history "$before"; then schema_matches "$APP"; return $?; fi
    dell42_history "$after" || return 1
    [ "$(as_app git -C "$stage" rev-parse HEAD)" = "$TARGET" ] || return 1
    as_app bash "$LIB/check-install-tree.sh" "$stage" || return 1
    verify_history "$stage" && schema_matches "$stage"
  else
    verify_history "$APP"
  fi
}
source "$LIB/http-health.sh"
health() {
  local expected=$1
  for i in $(seq 1 45); do
    if [ "$(curl --noproxy '*' --silent --fail --max-time 3 --output /dev/null --write-out '%{http_code}' http://127.0.0.1:3000/admin/login)" = 200 ] &&
       curl --noproxy '*' --silent --fail --max-time 3 http://127.0.0.1:3001/api/health |
       node -e 'let s="";process.stdin.on("data",c=>s+=c);process.stdin.on("end",()=>{try{let v=JSON.parse(s);let e=process.argv[1];if(v.status!=="ok"||v.dbReady!==true||(e&&v.commit!==e))process.exit(1)}catch{process.exit(1)}})' "$expected" &&
       all_online "${SERVICES[@]}" &&
       systemctl is-active --quiet nginx &&
       nginx -t >/dev/null 2>&1 &&
       verify_proxy_health "$expected" http://127.0.0.1 &&
       systemctl is-active --quiet freeradius &&
       [ "$(timeout 3 redis-cli -h 127.0.0.1 ping)" = PONG ] &&
       mariadb --no-defaults --protocol=socket --socket=/run/mysqld/mysqld.sock -uroot --execute='SELECT 1' >/dev/null; then
      if [ -z "$expected" ] || curl --noproxy '*' --silent --fail --max-time 3 http://127.0.0.1:3000/api/hadramout-health |
        node -e 'let s="";process.stdin.on("data",c=>s+=c);process.stdin.on("end",()=>{try{if(JSON.parse(s).commit!==process.argv[1])process.exit(1)}catch{process.exit(1)}})' "$expected"; then
        freeradius -XC >/dev/null 2>&1 && return 0
      fi
    fi
    sleep 2
  done
  return 1
}
source "$LIB/verify-recovery.sh"
complete_maintenance() {
  # COMMITTED remains durable until the authorization is fully removed.
  # A cut at any point resumes completion, never application rollback.
  status done complete "" "$TARGET" || return 1
  rm -f "$PRIVATE/dell42-maintenance.json" || return 1
  sync -f "$PRIVATE" || return 1
  rm -f "$PRIVATE/swap.journal" || return 1
  sync -f "$PRIVATE"
}
recover() {
  local boot=$1
  case "$boot" in boot|runtime|verify-boot) ;; *) return 2;; esac
  if [ ! -f "$PRIVATE/swap.journal" ]; then
    if [ -f "$STATE/status.json" ] && grep -q '"phase":"running"' "$STATE/status.json"; then
      status error preflight interrupted ""
    fi
    return 0
  fi
  mapfile -t j <"$PRIVATE/swap.journal"
  LOCAL=${j[0]:-}
  stage=${j[1]:-}
  previous=${j[2]:-}
  [[ "$LOCAL" =~ ^[a-f0-9]{40}$ ]] &&
    [[ "$stage" =~ ^/var/www/\.hadramout-stage-[a-f0-9]{40}-[0-9]+$ ]] &&
    [[ "$previous" =~ ^/var/www/\.hadramout-previous-[a-f0-9]{40}-[0-9]+$ ]] || { status error rollback rollback "";return 1; }
  if [ "${j[3]:-}" = COMMITTED ]; then
    node "$LIB/verify-dell42-maintenance.mjs" committed "$TARGET" "$DIGEST" >/dev/null || return 1
    MAINTENANCE=true
    permit_mode=committed
  elif [ "${#j[@]}" != 3 ]; then
    return 1
  fi
  if $MAINTENANCE && [ "$permit_mode" = committed ]; then
    if [ "$boot" = boot ]; then return 0; fi
    if [ "$(as_app git -C "$APP" rev-parse HEAD)" != "$TARGET" ] ||
       ! health "$TARGET" || ! recovery_database || ! schema_matches "$APP"; then
      status error complete verification ""
      return 1
    fi
    complete_maintenance
    return $?
  fi
  if [ -f "$STATE/status.json" ] && grep -q '"phase":"done"' "$STATE/status.json" &&
     grep -q "\"newCommit\":\"$TARGET\"" "$STATE/status.json" &&
     [ "$(as_app git -C "$APP" rev-parse HEAD)" = "$TARGET" ]; then
    if [ "$boot" = boot ]; then return 0; fi
    if ! health "$TARGET" || ! recovery_database; then
      status error rollback rollback ""
      return 1
    fi
    rm -f "$PRIVATE/swap.journal";sync -f "$PRIVATE";return 0
  fi
  if [ "$boot" = verify-boot ]; then
    finish_recovery
    return $?
  fi
  status running rollback "" ""
  if [ "$boot" != boot ]; then
    if ! stop_services "${SERVICES[@]}"; then status error rollback rollback "";return 1;fi
  fi
  # A 43 binary cannot enforce a retirement, new edition or delegated
  # inventory. Fail closed before restoring files, including on boot.
  if $PLANS; then
    local incompatible probe original=$APP
    if [[ -d $previous && ! -L $previous ]]; then
      original=$previous
      read_database "$previous" || return 1
    else
      read_database || return 1
    fi
    # MariaDB and recovery may start concurrently after a power cut.
    for probe in {1..50}; do
      if mariadb --no-defaults --protocol=socket --socket=/run/mysqld/mysqld.sock -uroot "$DB" -e 'SELECT 1' >/dev/null; then break; fi
      sleep 1
    done
    # A backup failure before any DDL must still recover the original binary.
    if [[ ! -e $previous && ! -e $PRIVATE/expansion.pending ]] && dell42_history 43; then
      incompatible=0
    else
      [[ ! -e $PRIVATE/expansion.pending ]] || return 1
      dell42_history 50 "$original" || return 1
      incompatible=$(mariadb --no-defaults --protocol=socket --socket=/run/mysqld/mysqld.sock -uroot -BN "$DB" -e "
      SELECT EXISTS(SELECT 1 FROM hotspot_vouchers WHERE retired_at IS NOT NULL)
          OR EXISTS(SELECT 1 FROM voucher_retirements)
          OR EXISTS(SELECT 1 FROM voucher_transfer_rights)
          OR EXISTS(SELECT 1 FROM voucher_protection)
          OR EXISTS(SELECT 1 FROM plan_editions)
          OR EXISTS(SELECT 1 FROM plan_policies)
          OR EXISTS(SELECT 1 FROM management_memberships)
          OR EXISTS(SELECT 1 FROM management_resources)
          OR EXISTS(SELECT 1 FROM voucher_usage_bindings)") || return 1
    fi
    [[ $incompatible == 0 ]] || { status error rollback rollback ""; return 1; }
  fi
  if ! bash "$LIB/swap-dirs.sh" restore "$APP" "$stage" "$previous"; then status error rollback rollback "";return 1;fi
  if ! sync -f "$PARENT" || ! verify_restored_head; then status error rollback rollback "";return 1;fi
  if [ "$boot" = boot ]; then
    # PM2 is ordered after this unit. Keep the journal and wait for the post-PM2 verifier.
    return 0
  fi
  if ! start_services "${SERVICES[@]}"; then status error rollback rollback "";return 1;fi
  finish_recovery
}
if [ "$#" -gt 0 ]; then
  if [ "$1" = --recover ]; then recover "${2:-runtime}";exit $?;fi
  exit 2
fi
fail() {
  local rc=$?
  trap - ERR
  if [ "$BASHPID" != "$$" ]; then exit "$rc";fi
  if [ -f "$PRIVATE/swap.journal" ]; then recover runtime || true
  else status error "$STEP" "$STEP" "";fi
  exit "$rc"
}
trap fail ERR
step preflight
[ -d "$APP/.git" ] && [ ! -L "$APP" ] && [ "$(stat -c %U "$APP")" = "$APP_USER" ] && [ -f "$APP/ecosystem.config.js" ] && [ -f "$APP/.env" ] || false
[ "$(stat -c %u "$PARENT")" = 0 ]
if as_app test -w "$PARENT"; then false;fi
for cmd in git node pnpm pm2 mariadb mariadb-dump mariadb-install-db mariadbd mariadb-check curl rsync tar sha256sum freeradius nginx redis-cli timeout; do command -v "$cmd" >/dev/null;done
[ "$(node -p 'Number(process.versions.node.split(".")[0])')" -ge 22 ]
as_app bash "$LIB/check-install-tree.sh" "$APP"
LOCAL=$(as_app git -C "$APP" rev-parse HEAD)
[[ "$LOCAL" =~ ^[a-f0-9]{40}$ ]] && [ "$LOCAL" != "$TARGET" ] || false
if $MAINTENANCE; then [[ "$LOCAL" == "$DEVICES_BASE" || "$LOCAL" == "$PRESENCE_BASE" ]]; fi
as_app bash "$LIB/check-origin.sh" "$APP"
# Unsupported layouts fail closed. Preserve existing .env, ecosystem, and known persistent paths.
read_database
[[ "$DB" =~ ^[A-Za-z0-9_]+$ ]]
for part in backend frontend; do
  [ -f "$APP/$part/.env" ]
  as_app cmp -s "$APP/.env" "$APP/$part/.env"
done
# Updates with mutable local upload stores require a migration plan; only shared external stores are supported.
for path in frontend/public/uploads backend/public/uploads public/uploads data; do
  if [ -d "$APP/$path" ] && [ "$(as_app find "$APP/$path" -mindepth 1 -print -quit)" != "" ]; then false;fi
done
# Require the standard deployment, including all four PM2 processes.
all_online "${SERVICES[@]}"
systemctl is-active --quiet freeradius
health "$LOCAL"
db_kb=$(mariadb --no-defaults --protocol=socket --socket=/run/mysqld/mysqld.sock -uroot -N -B --execute="SELECT COALESCE(CEIL(SUM(data_length+index_length)/1024),0) FROM information_schema.tables WHERE table_schema='$DB'")
[[ "$db_kb" =~ ^[0-9]+$ ]]
app_kb=$(du -sk "$APP" | cut -f1)
data_kb=0
if [ -d /var/data/salfanet ]; then data_kb=$(du -sk /var/data/salfanet | cut -f1);fi
need=$((app_kb * 2 + data_kb * 3 + db_kb * 5 + 4194304))
free=$(df -Pk "$PARENT" | awk 'NR==2{print $4}')
backup_free=$(df -Pk "$STATE" | awk 'NR==2{print $4}')
[ "$free" -ge "$need" ] && [ "$backup_free" -ge "$need" ] || false
# Refuse untracked local custom source/config that is not explicitly preserved.
as_app git -C "$APP" ls-files --others --exclude-standard -z |
  node -e 'let s="";process.stdin.on("data",c=>s+=c);process.stdin.on("end",()=>{if(s.split("\0").filter(Boolean).some(p=>!(/^(ecosystem\.config\.js|INSTALLATION_INFO\.txt|VERSION|\.env)$/.test(p)||/^(backend|frontend|public)\/public\/uploads\//.test(p)||/^(public\/uploads|data|logs|backup|backups)\//.test(p))))process.exit(1)})'
step verify
check_published_target() {
  if $MAINTENANCE; then
    node "$LIB/verify-dell42-maintenance.mjs" permit "$TARGET" "$DIGEST" >/dev/null
    return $?
  fi
  local refs
  refs=$(as_app timeout 20 git -c http.followRedirects=false ls-remote --exit-code \
    https://github.com/salehbinamrat/Hadramout-Radiusnew.git refs/tags/server-approved 'refs/tags/server-approved^{}') || return 1
  printf '%s\n' "$refs" | awk -v target="$TARGET" '
    NF!=2 || length($1)!=40 || $1 !~ /^[a-f0-9]+$/ {bad=1}
    $2=="refs/tags/server-approved" {tag=$1;t++;next}
    $2=="refs/tags/server-approved^{}" {peeled=$1;p++;next}
    {bad=1}
    END {exit (bad || t!=1 || p>1 || (p ? peeled : tag)!=target)}'
}
check_published_target
approval() {
  if $MAINTENANCE; then node "$LIB/verify-dell42-maintenance.mjs" permit "$TARGET" "$DIGEST"
  else node --experimental-strip-types --no-warnings "$LIB/verify-approval.mjs" "$TARGET" "$DIGEST"; fi
}
approved=$(approval)
read -r tree bytes from_version to_version policy restore_source <<<"$approved"
case "$policy" in
  unchanged) verify_history "$APP" ;;
  airmax-24-to-25) [ "$restore_source" = "-" ] ;;
  dell42-maintenance|unified45-maintenance|plans50-maintenance)
    $MAINTENANCE || exit 1
    [ "$restore_source" = "-" ]
    [[ $policy == "$signed_policy" ]]
    if [[ $policy == plans50-maintenance ]]; then
      $PLANS && [[ $LOCAL == "$PRESENCE_BASE" ]] || exit 1
      before=43; after=50
    elif [[ $policy == unified45-maintenance ]]; then
      [[ $LOCAL == "$PRESENCE_BASE" ]]
      before=43; after=45
    else
      [[ $LOCAL == "$DEVICES_BASE" ]]
      before=42; after=43
    fi
    if ! dell42_history "$before"; then dell42_history "$after"; BASE_EXPANDED=true; fi
    ;;
  *) false ;;
esac
[[ "$bytes" =~ ^[1-9][0-9]{0,8}$ ]] || false
verify_identity "$APP" "$from_version"
[[ "$tree" =~ ^[a-f0-9]{40}$ ]]
stamp=$(date +%s)
STAGE="$PARENT/.hadramout-stage-$TARGET-$stamp"
PREVIOUS="$PARENT/.hadramout-previous-$LOCAL-$stamp"
BACKUP="$PRIVATE/backup-$LOCAL-$stamp"
[ ! -e "$STAGE" ] && [ ! -e "$PREVIOUS" ] && [ ! -e "$BACKUP" ] || false
mkdir "$STAGE"
chown "$APP_USER" "$STAGE"
step download
# Limit each downloaded pack and the duration of the isolated clone.
as_app timeout 600 bash -c 'ulimit -f 524288; exec git "$@"' bash -c http.followRedirects=false -c fetch.fsckObjects=true clone --no-checkout --single-branch --branch main https://github.com/salehbinamrat/Hadramout-Radiusnew.git "$STAGE"
as_app git -C "$STAGE" fsck --full --strict
as_app git -C "$STAGE" merge-base --is-ancestor "$TARGET" refs/remotes/origin/main
as_app git -C "$STAGE" merge-base --is-ancestor "$LOCAL" "$TARGET"
[ "$(as_app git -C "$STAGE" rev-parse "$TARGET^{tree}")" = "$tree" ]
as_app git -C "$STAGE" ls-tree -rz "$TARGET" | node --experimental-strip-types --no-warnings "$LIB/verify-approval.mjs" --tree
as_app git -C "$STAGE" archive --format=tar "$TARGET" |
  node -e 'let n=0;const hash=require("node:crypto").createHash("sha256");
  process.stdin.on("data",b=>{n+=b.length;if(n>Number(process.argv[1]))process.exit(1);hash.update(b)});
  process.stdin.on("end",()=>{if(n!==Number(process.argv[1])||hash.digest("hex")!==process.argv[2])process.exit(1)})' "$bytes" "$DIGEST"
# A separate signature policy admits only the pinned additive transition.
transition() {
  if $MAINTENANCE; then
    as_app bash -ec 'cd "$1"; exec node "$2" "$5" "$3" "$4"' bash "$STAGE" "$LIB/verify-dell42-maintenance.mjs" "$LOCAL" "$TARGET" "$transition_mode"
    return $?
  fi
  as_app bash -ec 'cd "$1"; shift; exec node --experimental-strip-types --no-warnings "$@"' bash \
    "$STAGE" "$LIB/verify-approval.mjs" --transition "$LOCAL" "$TARGET" "$policy" "$restore_source"
}
if [ "$policy" = airmax-24-to-25 ] || $MAINTENANCE; then
  transition
else
as_app git -C "$STAGE" diff --quiet "$LOCAL" "$TARGET" -- backend/prisma frontend/prisma deploy/freeradius backend/freeradius-config deploy/migrations-v24.json deploy/check-migration-history.mjs frontend/vps-install deploy/nginx deploy/nginx-salfanet.conf deploy/salfanet-subdomains.conf deploy/ecosystem.config.js deploy/deploy.sh deploy/fix-nginx-uploads.sh deploy/fix-pm2-limits.sh deploy/docker-compose.prod.yml frontend/vps-install/safe-update backend/src/server/server-update-policy.ts scripts/mobile-local-tls.py scripts/install-mobile-local-tls.sh
  if [ "$restore_source" != "-" ]; then transition; fi
fi
as_app git -C "$STAGE" -c core.hooksPath=/dev/null checkout --detach "$TARGET"
verify_identity "$STAGE" "$to_version"
# Detect an absent or stale privileged component before touching services.
# The staged file is only compared as the app user. Never execute it as root.
if as_app git -C "$STAGE" cat-file -e "$TARGET:scripts/install-mobile-local-tls.sh" 2>/dev/null; then
  helper=/usr/local/lib/hadramout-mobile/helper.py
  [[ -f "$helper" && ! -L "$helper" && $(stat -c '%u:%g:%a' "$helper") == 0:0:555 ]]
  as_app cmp -s "$STAGE/scripts/mobile-local-tls.py" "$helper"
  systemctl is-enabled --quiet hadramout-mobile.socket
  systemctl is-active --quiet hadramout-mobile.socket
  [[ -S /run/hadramout-mobile.sock ]]
fi
as_app bash "$LIB/copy-install-config.sh" prepare "$APP" "$STAGE"
step stage
as_app bash -c 'cd "$1" && pnpm install --frozen-lockfile && pnpm --filter @salfanet/shared-types build && pnpm --filter @salfanet/backend exec prisma generate' bash "$STAGE"
step migration
expand=0
if $MAINTENANCE; then
  if $BASE_EXPANDED; then
    dell42_history "$after"
    verify_history "$STAGE"
    schema_matches "$STAGE"
  else
    dell42_history "$before"
    schema_matches "$APP"
    expand=1
  fi
elif [ "$policy" = airmax-24-to-25 ]; then
  # After a failed switch, an intact expansion may already be present.
  # A partial migration must fail both checks. Never resolve or undo it here.
  if verify_history "$STAGE" login; then
    schema_matches "$APP"
    expand=1
  else
    verify_history "$STAGE"
    schema_matches "$STAGE"
  fi
else
  verify_history "$STAGE"
  schema_matches "$STAGE"
fi
step stage
as_app env NEXT_PUBLIC_HADRAMOUT_BUILD_COMMIT="$TARGET" NEXT_TELEMETRY_DISABLED=1 DATABASE_URL=mysql://build:build@127.0.0.1:1/build \
  bash -c 'cd "$1" && pnpm --filter @salfanet/backend build && pnpm --filter @salfanet/frontend build' bash "$STAGE"
for part in backend frontend; do
  [ -f "$STAGE/$part/.next/standalone/$part/server.js" ]
  as_app bash -e -c 'cd "$1"; out="$2/.next/standalone/$2"; if [ -d "$2/public" ]; then mkdir -p "$out/public";cp -a "$2/public/." "$out/public/";fi;mkdir -p "$out/.next";cp -a "$2/.next/static" "$out/.next/"' bash "$STAGE" "$part"
done
# Stop mutable application writers under a durable journal before the coordinated backup.
# FreeRADIUS SQL keeps accounting against the same schema; the rollback never restores a stale dump.
step backup
tmp=$(mktemp "$PRIVATE/journal.XXXXXX")
printf '%s\n%s\n%s\n' "$LOCAL" "$STAGE" "$PREVIOUS" >"$tmp"
mv -T "$tmp" "$PRIVATE/swap.journal"
sync -f "$PRIVATE"
stop_services "${SERVICES[@]}"
mkdir -m 700 "$BACKUP"
if [ "$expand" = 1 ]; then
  if [[ $policy == unified45-maintenance || $policy == plans50-maintenance ]] && $MAINTENANCE; then
    as_app cat "$STAGE/backend/prisma/migrations/20261231000100_starlink_billing/migration.sql" >"$BACKUP/billing44.sql"
    as_app cat "$STAGE/backend/prisma/migrations/20270101000100_central_presence/migration.sql" >"$BACKUP/presence45.sql"
    if $PLANS; then
      mkdir -m 700 "$BACKUP/plans50"
      for name in 20270101000200_network_delegation 20270101000300_radius_remediation 20270101000400_router_custody 20270101000500_voucher_retirement 20270101000600_plan_editions; do
        as_app cat "$STAGE/backend/prisma/migrations/$name/migration.sql" >"$BACKUP/plans50/$name.sql"
      done
    fi
  elif $MAINTENANCE; then
    as_app cat "$STAGE/backend/prisma/migrations/20261230000100_antenna_starlink/migration.sql" >"$BACKUP/dell42.sql"
  else
    as_app cat "$STAGE/backend/prisma/migrations/20261220013000_airmax_monitoring/migration.sql" >"$BACKUP/airmax.sql"
  fi
fi
bash "$LIB/db-backup-verify.sh" "$DB" "$BACKUP" "$STATE/restore-$stamp"
printf 'installed=%s\ntarget=%s\nversion=%s\noperation=%s\nbackup_completed_utc=%s\n' "$LOCAL" "$TARGET" "$from_version" "$OP" "$(date -u +%FT%TZ)" >"$BACKUP/recovery-point"
cp "$LIB/migrations-v24.json" "$BACKUP/"
# Preserve external service configuration and persistent data, not just the Git tree.
paths=(var/www/salfanet-radius/.env var/www/salfanet-radius/ecosystem.config.js)
for path in var/www/salfanet-radius/INSTALLATION_INFO.txt var/www/salfanet-radius/backend/.env var/www/salfanet-radius/frontend/.env \
  var/www/salfanet-radius/frontend/public/uploads var/www/salfanet-radius/backend/public/uploads \
  var/www/salfanet-radius/public/uploads var/www/salfanet-radius/data var/www/salfanet-radius/backup var/www/salfanet-radius/backups \
  var/data/salfanet etc/freeradius etc/nginx etc/salfanet etc/wireguard etc/vpn etc/letsencrypt var/lib/hadramout-links; do
  if [ -e "/$path" ]; then paths+=("$path");fi
done
# Capture the local helper state and WireGuard config together. Never restart
# a tunnel or automatically restore an earlier trust store or network state.
(
  exec 6>>/run/hadramout-remote-site.lock
  flock -w 10 6
  if [[ -d /var/lib/hadramout-links ]]; then
    [[ ! -L /var/lib/hadramout-links && ! -L /var/lib/hadramout-links/lock &&
       $(stat -c %u /var/lib/hadramout-links) == 0 ]]
    exec 7>>/var/lib/hadramout-links/lock
    flock -w 10 7
  fi
  tar -C / -cf "$BACKUP/files.tar" -- "${paths[@]}"
)
(cd "$BACKUP" && sha256sum files.tar > files.sha256 && sha256sum -c files.sha256 >/dev/null)
mkdir "$BACKUP/verify-files"
tar --same-owner -xpf "$BACKUP/files.tar" -C "$BACKUP/verify-files"
tar -C "$BACKUP/verify-files" -df "$BACKUP/files.tar"
(cd "$BACKUP"; sha256sum recovery-point migrations-v24.json >metadata.sha256; sha256sum -c metadata.sha256)
[ -s "$BACKUP/verify-files/var/www/salfanet-radius/.env" ]
rm -rf -- "$BACKUP/verify-files"
# Recheck approval and local state before switching; never accept a different target.
check_published_target
[ "$(approval)" = "$approved" ]
[ "$(as_app git -C "$APP" rev-parse HEAD)" = "$LOCAL" ]
as_app bash "$LIB/check-install-tree.sh" "$APP"
as_app bash "$LIB/copy-install-config.sh" verify "$APP" "$STAGE"
if [ "$expand" = 1 ]; then
  step migration
  transition
  as_app bash "$LIB/check-install-tree.sh" "$STAGE"
  if $MAINTENANCE; then dell42_history "$before"; else verify_history "$STAGE" login; fi
  schema_matches "$APP"
  # Only after a verified restore rehearsal. Keep MariaDB and RADIUS online.
  printf '%s\n' "$TARGET" >"$PRIVATE/expansion.pending"
  sync -f "$PRIVATE"
  as_app bash -ec 'cd "$1/backend"; pnpm exec prisma migrate deploy --schema prisma/schema.prisma' bash "$STAGE"
  verify_history "$STAGE"
  schema_matches "$STAGE"
  mv -T "$PRIVATE/expansion.pending" "$BACKUP/expansion.verified"
  sync -f "$PRIVATE"
  [ "$(approval)" = "$approved" ]
fi
step switch
verify_history "$STAGE"
verify_identity "$STAGE" "$to_version"
as_app bash "$LIB/check-install-tree.sh" "$STAGE"
# Preserve the installer record privately, and reject any config change since staging.
as_app bash "$LIB/copy-install-config.sh" finalize "$APP" "$STAGE"
# Copy known mutable local files after stopping writers; external data remains in place.
for path in frontend/public/uploads backend/public/uploads public/uploads data backup backups logs; do
  if [ -d "$APP/$path" ]; then as_app mkdir -p "$STAGE/$path";as_app rsync -a "$APP/$path/" "$STAGE/$path/";fi
done
for part in backend frontend; do
  if [ -d "$STAGE/$part/public/uploads" ]; then as_app mkdir -p "$STAGE/$part/.next/standalone/$part/public/uploads";as_app rsync -a "$STAGE/$part/public/uploads/" "$STAGE/$part/.next/standalone/$part/public/uploads/";fi
done
bash "$LIB/swap-dirs.sh" apply "$APP" "$STAGE" "$PREVIOUS"
sync -f "$PARENT"
start_services "${SERVICES[@]}"
step health
health "$TARGET"
# A signed application update must not install or run privileged release code.
# Verify the existing control socket in the unprivileged app account.
if [[ -d /usr/local/lib/hadramout-mobile ]]; then
  as_app python3 -I -c 'import json,socket
with socket.socket(socket.AF_UNIX) as s:
    s.settimeout(15)
    s.connect("/run/hadramout-mobile.sock")
    s.sendall(b"{\"action\":\"status\"}\n")
    if "checks" not in json.loads(s.makefile().readline(8192)): raise SystemExit(1)'
fi
verify_history "$APP"
verify_identity "$APP" "$to_version"
pm save
# Never restore an old database on failure. The additive tables are backward compatible.
# Keep previous directory and verified backups. Success is published only after health.
if $MAINTENANCE; then
  cp "$PRIVATE/dell42-maintenance.json" "$BACKUP/maintenance-permit.json"
  override=/etc/systemd/system/hadramout-update.service.d/dell42.conf
  if [ -e "$override" ]; then
    [ ! -L "$override" ] && [ "$(stat -c '%u:%g:%a' "$override")" = 0:0:644 ]
    printf '[Service]\nExecStart=\nExecStart=/bin/bash /usr/local/lib/hadramout-update/worker.sh --dell42-maintenance\n' | cmp -s - "$override"
    rm -- "$override"
    systemctl daemon-reload
    sync -f /etc/systemd/system
  fi
  sync -f "$BACKUP"
  tmp=$(mktemp "$PRIVATE/.committed.XXXXXXXX")
  printf '%s\n%s\n%s\nCOMMITTED\n%s\n%s\n' "$LOCAL" "$STAGE" "$PREVIOUS" "$TARGET" "$DIGEST" >"$tmp"
  mv -T "$tmp" "$PRIVATE/swap.journal"
  sync -f "$PRIVATE"
  complete_maintenance
else
  status done complete "" "$TARGET"
  rm -f "$PRIVATE/swap.journal"
  sync -f "$PRIVATE"
fi

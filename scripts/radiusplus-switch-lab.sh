#!/bin/bash
# Disposable hosted Debian container only. Exercise a real RadiusPlus build pair,
# never import a foreign history or claim a signed release or a full VM upgrade.
set -Eeuo pipefail
[ "${GITHUB_ACTIONS:-}" = true ] && [ "${GITHUB_REPOSITORY:-}" = salehbinamrat/Hadramout-Radiusnew ] || exit 2
[ "$(id -u)" = 0 ] && [ -f /etc/debian_version ] && [ "$(ps -p 1 -o comm=)" != systemd ] || exit 2
[ ! -e /var/www/salfanet-radius ] && [ "$(pwd -P)" = "$(realpath "${GITHUB_WORKSPACE:?}")" ] || exit 2
readonly phase53=e4dfa5e8396d1f0f69400fbc5e7a6ef0d88a0514
readonly baseline=bbcb8657d079368ee2523fc234d4c560623e2452
repo_git() { git -c "safe.directory=$GITHUB_WORKSPACE" -C "$GITHUB_WORKSPACE" "$@"; }
[ "$(repo_git rev-parse HEAD)" = "$GITHUB_SHA" ]
[ "$GITHUB_SHA" != "$baseline" ] && repo_git merge-base --is-ancestor "$baseline" "$GITHUB_SHA" || exit 1
[ "$(repo_git rev-parse "$phase53^{tree}")" = 84ef387742603e309f9f2fb6373298916c6b9c30 ]
repo_git merge-base --is-ancestor "$phase53" "$baseline"
# The pinned rollback build adds only the map defaults to phase 53.
[ "$(repo_git diff --name-status "$phase53" "$baseline" -- backend/prisma/migrations)" = $'A\tbackend/prisma/migrations/20261227000200_map_defaults/migration.sql' ]
[ "$(repo_git rev-parse "$baseline^{tree}")" = f823e290280777e550c51e7ac5aebf0efbd60c13 ]
# The old binary may ignore the nullable receipt column during rollback.
# Pin both additive migrations, the schema and manifest independently of the PR
# commit: a squash merge does not retain the individual branch commits.
readonly closure=backend/prisma/migrations/20261227000300_preserve_radacct_closure/migration.sql
readonly receipt=backend/prisma/migrations/20261227000400_radacct_receipt/migration.sql
changes=$(repo_git diff --no-renames --name-status "$baseline" "$GITHUB_SHA" -- \
  backend/prisma/migrations backend/prisma/schema.prisma deploy/migrations-v24.json)
if [[ "$changes" != $'A\t'"$closure"$'\nA\t'"$receipt"$'\nA\tbackend/prisma/migrations/20261229000100_router_connections/migration.sql\nA\tbackend/prisma/migrations/20261229000200_site_prefix/migration.sql\nA\tbackend/prisma/migrations/20261230000100_antenna_starlink/migration.sql\nA\tbackend/prisma/migrations/20261231000100_starlink_billing/migration.sql\nA\tbackend/prisma/migrations/20270101000100_central_presence/migration.sql\nA\tbackend/prisma/migrations/20270101000200_network_delegation/migration.sql\nA\tbackend/prisma/migrations/20270101000300_radius_remediation/migration.sql\nA\tbackend/prisma/migrations/20270101000400_router_custody/migration.sql\nA\tbackend/prisma/migrations/20270101000500_voucher_retirement/migration.sql\nA\tbackend/prisma/migrations/20270101000600_plan_editions/migration.sql\nM\tbackend/prisma/schema.prisma\nM\tdeploy/migrations-v24.json' ]]; then
  echo '::error::Unexpected schema or migration history for the 50-migration switch fixture'
  exit 1
fi
sha256sum --check - <<CHECKSUMS
32003a9bf8b3dfb29a503c7d17615b8404c2eb20bcfaa98903d9e47e3c95d14c  $closure
61fef7d907179605d1199e73f17c206064b44214899466a6ebd5b36cd925c756  $receipt
638746ea68a33f6a1d9a2dd66d7611e797cb37c5195dde94749c3d84fc84204f  backend/prisma/schema.prisma
5738c2623317789c2842ddfd750bcc0320b7db3909ac65b99a617e840dbc1d03  deploy/migrations-v24.json
fd357fc2a809da93a71e390ebb9d6c17782081adc496c5a7592c609ec9519085  backend/prisma/migrations/20261229000100_router_connections/migration.sql
0d1623a5a189ecb8613664092d0bb8875de8bf22172129d64a0f50259aa7d27c  backend/prisma/migrations/20261229000200_site_prefix/migration.sql
f7b554280b8331331c4c74e5668be05b08e448841ca7172646e93943c627bfd2  backend/prisma/migrations/20261230000100_antenna_starlink/migration.sql
fda165a34658eb2a76cc9e777fdf30a1d054a21104850d969ab6d8d86b750730  backend/prisma/migrations/20261231000100_starlink_billing/migration.sql
2cc427eb61a9fde4366f1cb8d1b5b63377e27748422e97c88f289fc5e5f5d166  backend/prisma/migrations/20270101000100_central_presence/migration.sql
02375b1dc08c461f2dc5042724f0170d177ddd59e760060573b0049653010707  backend/prisma/migrations/20270101000200_network_delegation/migration.sql
dfb3a70a4a280ecd36ad8f7aecebc12c9549328878cdeec0bb9b61e38414f90a  backend/prisma/migrations/20270101000300_radius_remediation/migration.sql
644f410992c03da4a43fb94dba9f104845b8dc04752054f50e2b111632593769  backend/prisma/migrations/20270101000400_router_custody/migration.sql
866f256bc6bc70e05fa43093d0ecb4809afaa021c1c70aed0a07320f9a051060  backend/prisma/migrations/20270101000500_voucher_retirement/migration.sql
9740970169c2411fa5353e1063537b8b1540d728a8de2fe0e656ac1045da9dab  backend/prisma/migrations/20270101000600_plan_editions/migration.sql
CHECKSUMS
node deploy/check-migration-history.mjs files
source frontend/vps-install/safe-update/debian-runtime-test.sh independent-fresh
[ "$target" = "$GITHUB_SHA" ] && [ "$schema_mode" = independent-fresh ] || exit 1

# Report the failing stage without including command text or connection variables.
trap 'echo "::error::Switch lab failed at line $LINENO in ${BASH_SOURCE[0]##*/}"' ERR

# Test the import's populated database upgrade separately from backward-compatible code rollback.
# This cannot run against the service database and never resolves a failed migration.
python3 -I -B scripts/phase5a/populated-upgrade.py --hosted

# Exercise the production voucher transaction in a second, migrated database.
mariadb -uroot <<'SQL'
CREATE DATABASE hadramout_import_lab;
GRANT ALL PRIVILEGES ON hadramout_import_lab.* TO 'fixture'@'127.0.0.1';
SQL
(
  export DATABASE_URL="${DATABASE_URL%/*}/hadramout_import_lab" V24_DISPOSABLE_DB=yes
  pnpm --filter @salfanet/backend exec prisma migrate deploy
  pnpm --filter @salfanet/backend exec node --conditions=react-server --import tsx tests/voucher-import-mariadb.lab.ts
  pnpm --filter @salfanet/backend exec tsx tests/payment-concurrency-db.test.ts
)

# Race two independent pending tickets against one synthetic recovery state.
mariadb -uroot -e "CREATE DATABASE phase_2fa_lab;
  GRANT ALL PRIVILEGES ON phase_2fa_lab.* TO 'fixture'@'127.0.0.1';"
(
  export DATABASE_URL="${DATABASE_URL%/*}/phase_2fa_lab" V24_DISPOSABLE_DB=yes
  pnpm --filter @salfanet/backend exec prisma migrate deploy
  pnpm --filter @salfanet/backend exec node --conditions=react-server --import tsx --test tests/two-factor-consumption.lab.cjs
)

# Restore both encrypted backup scopes using only synthetic data. Run the real
# service under an unprivileged OS account, with no inherited runner credentials.
(
  export DATABASE_URL="${DATABASE_URL%/*}/phase_audit_restore"
  mariadb -uroot -e "CREATE DATABASE phase_audit_restore CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
    GRANT ALL PRIVILEGES ON phase_audit_restore.* TO 'fixture'@'127.0.0.1';"
  pnpm --filter @salfanet/backend exec prisma migrate deploy
  # The minimal bookworm container can default to a latin1 client under LANG=C.
  mariadb -uroot --default-character-set=utf8mb4 phase_audit_restore < scripts/phase5a/database-fixtures.sql
  [ "$(mariadb -uroot --default-character-set=utf8mb4 -N -B phase_audit_restore \
    -e "SELECT COUNT(*) FROM pppoe_users WHERE id='p5-user' AND BINARY name=BINARY 'مشترك تجريبي'")" = 1 ] || exit 1
  pass=$(openssl rand -hex 24)
  mariadb -uroot <<SQL
CREATE USER 'backup_fixture'@'127.0.0.1' IDENTIFIED BY '$pass';
GRANT SELECT, SHOW VIEW, TRIGGER, EVENT, LOCK TABLES ON phase_audit_restore.* TO 'backup_fixture'@'127.0.0.1';
SQL
  lab=$(mktemp -d)
  trap 'rm -rf -- "$lab"' EXIT
  install -m 755 "$(command -v node)" "$lab/node"
  cp --parents backend/src/server/crypto/backup-{stream,crypto}.ts \
    backend/src/server/services/backup-mariadb.ts backend/tests/backup-recovery.lab.mjs "$lab"
  chmod -R a+rX "$lab"
  umask 077
  cd "$lab"
  # Keep secrets and SQL assertion payloads out of stdout, including on a failed dump.
  export DATABASE_URL="mysql://backup_fixture:$pass@127.0.0.1:3306/phase_audit_restore"
  if runuser -u nobody -- env -i \
    PATH=/usr/sbin:/usr/bin:/sbin:/bin LANG=C.UTF-8 V24_DISPOSABLE_DB=yes \
    DATABASE_URL="$DATABASE_URL" ./node --test --test-reporter=tap backend/tests/backup-recovery.lab.mjs \
    > "$lab/result.tap" 2>&1; then
    grep -qx '# pass 1' "$lab/result.tap" || exit 1
    echo 'Full, critical and offline restore verified on the disposable database'
  else
    python3 -I -B - "$lab/result.tap" <<'PYTHON'
import re, sys
from pathlib import Path
text = Path(sys.argv[1]).read_text(errors='replace')
frames = re.findall(r'(backup-(?:recovery\.lab\.mjs|mariadb\.ts|stream\.ts|crypto\.ts)):(\d+):\d+', text)
detail = ', '.join(dict.fromkeys(f'{name}:{line}' for name,line in frames)) or 'runner startup'
for pattern,label in [('لم يتطابق مخطط', 'schema mismatch'), ('إثبات عزل','database isolation'),
                      ('تشغيل فحص MariaDB','MariaDB command'), ('تصدير قاعدة البيانات','source dump'),
                      ('ERR_ASSERTION','fixture assertion'), ('EACCES','file permissions'),
                      ('ENOENT','missing file'), ('MODULE_NOT_FOUND','missing module')]:
    if pattern in text:
        detail += ' / ' + label
        break
print('::error::Encrypted backup verification failed at ' + detail)
PYTHON
    exit 1
  fi
)

# Validate the image PDF from real generated stock in an isolated print database.
mariadb -uroot -e "CREATE DATABASE phase2_print;
  GRANT ALL PRIVILEGES ON phase2_print.* TO 'fixture'@'127.0.0.1';"
(
  export DATABASE_URL="${DATABASE_URL%/*}/phase2_print" V24_DISPOSABLE_DB=yes
  export TEST_DATABASE_URL="$DATABASE_URL"
  pnpm --filter @salfanet/backend exec prisma migrate deploy
  pnpm --filter @salfanet/backend exec node --conditions=react-server --import tsx tests/voucher-pdf.lab.cjs
  pnpm --filter @salfanet/backend exec node --conditions=react-server --import tsx tests/voucher-access.lab.cjs
  pnpm --filter @salfanet/backend exec node --conditions=react-server --import tsx tests/profile-impact.lab.cjs
  pnpm --filter @salfanet/backend exec node --conditions=react-server --import tsx tests/print-stock.lab.cjs
)

# Queue claims and reconciliation must start without any existing subscribers.
mariadb -uroot -e "CREATE DATABASE phase5_radius;
  GRANT ALL PRIVILEGES ON phase5_radius.* TO 'fixture'@'127.0.0.1';"
(
  export DATABASE_URL="${DATABASE_URL%/*}/phase5_radius" V24_DISPOSABLE_DB=yes
  export TEST_DATABASE_URL="$DATABASE_URL"
  pnpm --filter @salfanet/backend exec prisma migrate deploy
  pnpm --filter @salfanet/backend exec node --conditions=react-server --import tsx tests/radius-retry.mariadb.lab.mjs
)

# Run each financial and subscriber scenario against a fresh, separate fixture.
for scenario in b01 b02 b03 b04 b05 b07 b08 b09 subscriber_payment; do
  name="phase5b_$scenario"
  if [[ $scenario == subscriber_payment ]]; then name=radiusplus_subscriber_payment_lab; fi
  mariadb -uroot -e "CREATE DATABASE ${name};
    GRANT ALL PRIVILEGES ON ${name}.* TO 'fixture'@'127.0.0.1';"
  (
    export DATABASE_URL="${DATABASE_URL%/*}/$name" V24_DISPOSABLE_DB=yes
    export TEST_DATABASE_URL="$DATABASE_URL"
    pnpm --filter @salfanet/backend exec prisma migrate deploy
    case "$scenario" in
      b0[1-5]) bash scripts/phase5b-finance-lab.sh "$scenario" ;;
      *) bash scripts/phase5b-subscribers-lab.sh "$scenario" ;;
    esac
  )
done

# A queue worker can claim any pending item. Isolate it from financial races
# and the live build-pair fixture, with a separate migrated database for each.
for name in radiusplus_settlement_lab phase1_qa; do
  mariadb -uroot -e "CREATE DATABASE ${name} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
    GRANT ALL PRIVILEGES ON ${name}.* TO 'fixture'@'127.0.0.1';"
  (
    export DATABASE_URL="${DATABASE_URL%/*}/$name" V24_DISPOSABLE_DB=yes
    export TEST_DATABASE_URL="$DATABASE_URL"
    pnpm --filter @salfanet/backend exec prisma migrate deploy
    cd backend
    case "$name" in
      radiusplus_settlement_lab)
        RADIUSPLUS_SETTLEMENT_LAB=1 node node_modules/vitest/vitest.mjs run --config tests/settlement.lab.config.ts ;;
      phase1_qa)
        node --conditions=react-server --import tsx --test tests/payment-worker-db.ts ;;
    esac
  )
done

# RP-02: repeat the real Debian interface lookup and fail-closed fixtures.
# The SSH fixture is loopback-only. The inspection tests do not use a database.
node --import ./scripts/test-paths.mjs --test backend/tests/antenna-{monitor,inspection,scheduling}.test.mjs

# All network adapters are simulated. No router endpoint is used in this lab.
(
  cd backend
  node --import tsx --test tests/realtime-sources.lab.cjs tests/starlink-inventory.test.mjs
  node node_modules/vitest/vitest.mjs run --config tests/router-settings.lab.config.ts
  node node_modules/vitest/vitest.mjs run --config tests/router-diagnostics.lab.config.ts
)
for scenario in observations network_inventory starlink_links map; do
  name="radiusplus_${scenario}_lab"
  mariadb -uroot -e "CREATE DATABASE ${name};
    GRANT ALL PRIVILEGES ON ${name}.* TO 'fixture'@'127.0.0.1';"
  (
    export DATABASE_URL="${DATABASE_URL%/*}/$name" V24_DISPOSABLE_DB=yes
    export TEST_DATABASE_URL="$DATABASE_URL"
    pnpm --filter @salfanet/backend exec prisma migrate deploy
    cd backend
    case "$scenario" in
      observations) node node_modules/vitest/vitest.mjs run --config tests/router-observations.lab.config.ts ;;
      starlink_links) node node_modules/vitest/vitest.mjs run --config tests/starlink-links.lab.config.ts ;;
      map) MAP_DISPOSABLE_DB=yes node node_modules/vitest/vitest.mjs run --config tests/map-pages.lab.config.ts ;;
      network_inventory) node node_modules/vitest/vitest.mjs run --config tests/network-inventory.lab.config.ts ;;
    esac
  )
done

# Build the immutable base outside the checkout. The two servers carry their own build identities.
app="$DIR/plus-app"
stage="$DIR/plus-stage"
previous="$DIR/plus-previous"
mkdir "$app" "$stage"
repo_git archive "$baseline" | tar -xf - -C "$app"
(
  cd "$app"
  pnpm install --frozen-lockfile
  pnpm --filter @salfanet/shared-types build
  pnpm --filter @salfanet/backend exec prisma generate
  export NEXT_PUBLIC_HADRAMOUT_BUILD_COMMIT="$baseline"
  export DATABASE_URL="${DATABASE_URL%/*}/unavailable_during_build"
  pnpm --filter @salfanet/backend build
  pnpm --filter @salfanet/frontend build
)
for part in backend frontend; do
  out="$app/$part/.next/standalone/$part"
  test -f "$out/server.js"
  mkdir -p "$out/.next" "$out/public" "$stage/$part/.next"
  cp -a "$app/$part/.next/static" "$out/.next/"
  if [ -d "$app/$part/public" ]; then cp -a "$app/$part/public/." "$out/public/"; fi
  cp -a "$ROOT/$part/.next/standalone" "$stage/$part/.next/"
done
sql() { mariadb -uroot --batch --skip-column-names hadramout_runtime -e "$1"; }
sql "INSERT INTO radreply (username,attribute,op,value) VALUES ('plus_lab','Reply-Message','=','before')"
chmod 711 "$DIR"
mkdir -m 700 "$DIR/backup"
bash "$tool/db-backup-verify.sh" hadramout_runtime "$DIR/backup" "$DIR/verify"
(cd "$DIR/backup" && sha256sum -c database.sha256)
apps=(hadramout-fixture-backend hadramout-fixture-frontend)
pm2 delete "${apps[@]}"
for part in backend frontend; do
  out="$app/$part/.next/standalone/$part"
  port=3000
  if [ "$part" = backend ]; then port=3001; fi
  PORT=$port HOSTNAME=127.0.0.1 pm2 start "$out/server.js" --name "hadramout-fixture-$part" --cwd "$out"
done
verify_running() {
  local expected=$1 stored=$2 target=$1
  # Local target scopes the existing frontend_commit check to this specific build.
  wait_healthy
  [ "$(sql "SELECT GROUP_CONCAT(value ORDER BY id) FROM radreply WHERE username='plus_lab'")" = "$stored" ]
  echo "PASS: both running builds $expected, RADIUS records $stored"
}
switch_build() {
  pm2 stop "${apps[@]}"
  bash "$tool/swap-dirs.sh" "$1" "$app" "$stage" "$previous"
  pm2 restart "${apps[@]}"
  verify_running "$2" "$3"
}
verify_running "$baseline" before
switch_build apply "$GITHUB_SHA" before
sql "INSERT INTO radreply (username,attribute,op,value) VALUES ('plus_lab','Reply-Message','=','after')"
switch_build restore "$baseline" before,after
switch_build apply "$GITHUB_SHA" before,after
kill -0 "$radius_pid"
echo 'PASS: RadiusPlus switch, rollback and reapply retained both writes. No signed upgrade or reboot claim.'

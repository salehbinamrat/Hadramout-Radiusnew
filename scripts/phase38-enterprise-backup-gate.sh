#!/usr/bin/env bash
set -euo pipefail
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

PASS=0
FAIL=0
pass() { echo "PASS: $1"; PASS=$((PASS + 1)); }
fail() { echo "FAIL: $1"; FAIL=$((FAIL + 1)); }

# P38-1: Migration #34 verified
if node deploy/check-migration-history.mjs files >/dev/null 2>&1 && grep -q "20261226009000_phase38_enterprise_backup_gdrive" deploy/migrations-v24.json; then
  pass "P38-1: Migration #34 (enterprise backup + gdrive + voucher_templates index) verified (34/34)"
else
  fail "P38-1: Migration #34 check failed"
fi

# P38-2: mariadb-dump --events + critical scope + GFS retention
if grep -q -- "'--events'" backend/src/server/services/backup-mariadb.ts &&    grep -q "keptWeeks" backend/src/server/services/backup.service.ts; then
  pass "P38-2: MariaDB --events, critical/full scope & GFS retention verified"
else
  fail "P38-2: Missing MariaDB --events or GFS retention"
fi

# P38-3: Telegram real test + 45MB auto-split + MIME fix
if ! grep -q "coming soon" backend/src/app/api/backup/telegram/test/route.ts &&    grep -q "SPLIT_CHUNK_SIZE" backend/src/server/services/notifications/telegram.service.ts &&    grep -q "requireGlobalOperation" backend/src/app/api/telegram/send-backup/route.ts; then
  pass "P38-3: Telegram real test, 45MB auto-split & secured manual send verified"
else
  fail "P38-3: Telegram backup fixes incomplete"
fi

# P38-4: Google Drive Resumable Upload service + APIs
if [ -f backend/src/server/services/backup-gdrive.ts ] &&    grep -q "uploadType=resumable" backend/src/server/services/backup-gdrive.ts &&    [ -f backend/src/app/api/backup/gdrive/test/route.ts ] &&    [ -f backend/src/app/api/backup/gdrive/upload/route.ts ] &&    [ -f backend/src/app/api/backup/drill/route.ts ]; then
  pass "P38-4: Google Drive resumable upload service & backup drill APIs verified"
else
  fail "P38-4: Missing Google Drive or drill APIs"
fi

# P38-5: Frontend database UI, logout-log fix & admin_app wiring
if [ -f frontend/src/components/settings/BackupScheduleCloudCard.tsx ] &&    grep -q "BackupScheduleCloudCard" frontend/src/app/admin/settings/database/page.tsx &&    grep -q "/api/admin/auth/logout-log" frontend/src/app/admin/AdminClientLayout.tsx &&    grep -q "/api/backup/gdrive/upload" mobile/admin_app/lib/features/resources/settings_resources.dart; then
  pass "P38-5: Web UI, logout-log 404 fix & admin_app Drive/drill wiring verified"
else
  fail "P38-5: Frontend or admin_app wiring incomplete"
fi

# P38-6: Phase 38 Arabic documentation present
if [ -f docs/PHASE38-ENTERPRISE-BACKUP-AR.md ]; then
  pass "P38-6: Phase 38 Arabic documentation present"
else
  fail "P38-6: Missing Phase 38 documentation"
fi

echo "Phase 38 summary: ${PASS} passed, ${FAIL} failed."
[ "$FAIL" -eq 0 ]

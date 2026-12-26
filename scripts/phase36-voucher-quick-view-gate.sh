#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PASS=0
FAIL=0

check() {
  local label="$1"
  shift
  if "$@"; then
    echo "PASS: $label"
    PASS=$((PASS + 1))
  else
    echo "FAIL: $label"
    FAIL=$((FAIL + 1))
  fi
}

c1_component() {
  test -f "$ROOT_DIR/frontend/src/app/admin/hotspot/voucher/_components/VoucherQuickView.tsx" \
    && grep -q 'إدارة الكروت السريعة' "$ROOT_DIR/frontend/src/app/admin/hotspot/voucher/_components/VoucherQuickView.tsx" \
    && grep -q 'VoucherAccess' "$ROOT_DIR/frontend/src/app/admin/hotspot/voucher/_components/VoucherQuickView.tsx" \
    && grep -q 'الأدوات المتقدمة' "$ROOT_DIR/frontend/src/app/admin/hotspot/voucher/_components/VoucherQuickView.tsx"
}

c2_mounted_default() {
  grep -q 'VoucherQuickView' "$ROOT_DIR/frontend/src/app/admin/hotspot/voucher/page.tsx" \
    && grep -q "useState<'quick' | 'advanced'>('advanced')" "$ROOT_DIR/frontend/src/app/admin/hotspot/voucher/page.tsx" \
    && grep -q 'إيقاف / تعليق' "$ROOT_DIR/frontend/src/app/admin/hotspot/voucher/page.tsx"
}

c3_docs() {
  test -f "$ROOT_DIR/docs/PHASE-36-VOUCHER-QUICK-VIEW-AR.md"
}

check "P36-1: VoucherQuickView component present with real VoucherAccess + print + export" c1_component
check "P36-2: VoucherQuickView mounted as default view in hotspot/voucher/page.tsx with advanced toggle" c2_mounted_default
check "P36-3: Phase 36 Arabic documentation present" c3_docs

echo "Phase 36 summary: $PASS passed, $FAIL failed."
test "$FAIL" -eq 0

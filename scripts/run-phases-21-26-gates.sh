#!/usr/bin/env bash
# Master Governance Gate Runner — Hadramout-RadiusPlus (Phases 21-26)
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

echo "================================================================"
echo " Hadramout-RadiusPlus — Master Governance Gates (Phases 21-26)"
echo "================================================================"

bash "$ROOT_DIR/scripts/phase21-field-gate-check.sh"
bash "$ROOT_DIR/scripts/phase22-security-gate.sh"
bash "$ROOT_DIR/scripts/phase23-observability-gate.sh"
bash "$ROOT_DIR/scripts/phase24-performance-types-gate.sh"
bash "$ROOT_DIR/scripts/phase25-localization-tests-gate.sh"
bash "$ROOT_DIR/scripts/phase27-debt-burndown-gate.sh"
bash "$ROOT_DIR/scripts/phase28-enterprise-polish-gate.sh"
bash "$ROOT_DIR/scripts/phase29-standards-security-gate.sh"
bash "$ROOT_DIR/scripts/phase30-architecture-hardening-gate.sh"
bash "$ROOT_DIR/scripts/phase31-remote-onboarding-gate.sh"
bash "$ROOT_DIR/scripts/phase32-starlink-profiles-gate.sh"
bash "$ROOT_DIR/scripts/phase33-starlink-autosync-gate.sh"
bash "$ROOT_DIR/scripts/phase34-antenna-quick-services-gate.sh"
bash "$ROOT_DIR/scripts/phase35-antenna-smart-ops-gate.sh"
bash "$ROOT_DIR/scripts/phase36-voucher-quick-view-gate.sh"
bash "$ROOT_DIR/scripts/phase37-router-voucher-templates-gate.sh"
bash "$ROOT_DIR/scripts/phase38-enterprise-backup-gate.sh"
bash "$ROOT_DIR/scripts/phase39-whatsapp-pro-gate.sh"
bash "$ROOT_DIR/scripts/phase40-radius-routers-hardening-gate.sh"
bash "$ROOT_DIR/scripts/phase41-radius-coa-port-ux-gate.sh"
bash "$ROOT_DIR/scripts/phase42-web-push-pro-gate.sh"
bash "$ROOT_DIR/scripts/phase43-settings-hardening-gate.sh"
bash "$ROOT_DIR/scripts/phase44-vpn-vps-hardening-gate.sh"
bash "$ROOT_DIR/scripts/phase45-cloud-vpn-pro-gate.sh"
bash "$ROOT_DIR/scripts/phase46-cloud-vpn-complete-gate.sh"
bash "$ROOT_DIR/scripts/phase47-cloud-runtime-zero-bug-gate.sh"
bash "$ROOT_DIR/scripts/phase48-vpn-watchdog-alerts-gate.sh"
bash "$ROOT_DIR/scripts/phase49-cloud-deep-production-gate.sh"
bash "$ROOT_DIR/scripts/phase50-cloud-final-audit-gate.sh"
bash "$ROOT_DIR/scripts/phase51-cloud-enhancements-gate.sh"
bash "$ROOT_DIR/scripts/phase52-system-hardening-gate.sh"

# Phase 26: Validate CI workflow YAML and least-privilege permissions
python3 - << 'PY'
import sys, yaml
wf_path = ".github/workflows/phase21-26-governance-gates.yml"
with open(wf_path, "r", encoding="utf-8") as f:
    doc = yaml.safe_load(f)
assert doc.get("permissions", {}).get("contents") == "read", "Workflow must use least-privilege contents: read"
jobs = doc.get("jobs", {})
assert "governance-static-gates" in jobs and "docker-production-build" in jobs, "Missing required CI jobs"
print("[PASS] .github/workflows/phase21-26-governance-gates.yml valid YAML with least-privilege permissions")
PY

echo "================================================================"
echo " ALL PHASES 21-26 GOVERNANCE GATES PASSED (0 FAILURES)"
echo "================================================================"

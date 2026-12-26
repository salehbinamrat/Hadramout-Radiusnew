#!/bin/bash
# Installs /usr/local/sbin/hadramout-vpn-ctl and narrow sudoers rule so the
# Hadramout RadiusPlus Admin Control Panel can manage WireGuard, L2TP/IPsec,
# high-scale kernel tuning, and live peer health without SSH or broad root sudo.
set -euo pipefail

if [[ $EUID -ne 0 ]]; then
  echo "[ERROR] Run as root (sudo bash install-vpn-helper.sh)" >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SRC="${SCRIPT_DIR}/hadramout-vpn-ctl.py"
DST="/usr/local/sbin/hadramout-vpn-ctl"
SUDOERS="/etc/sudoers.d/hadramout-vpn-ctl"
APP_USER="${1:-${APP_USER:-www-data}}"
if [[ ! "${APP_USER}" =~ ^[a-z_][a-z0-9_-]{0,31}$ ]]; then
  echo "[ERROR] Invalid APP_USER: ${APP_USER}" >&2
  exit 1
fi

if [[ ! -f "${SRC}" ]]; then
  echo "[ERROR] Missing ${SRC}" >&2
  exit 1
fi

install -o root -g root -m 0755 "${SRC}" "${DST}"

cat > "${SUDOERS}" << EOF
# Hadramout RadiusPlus — Restricted Control Panel VPN Helper
${APP_USER} ALL=(root) NOPASSWD: ${DST}
root ALL=(root) NOPASSWD: ${DST}
EOF
chmod 0440 "${SUDOERS}"
visudo -cf "${SUDOERS}"

echo "[OK] Installed ${DST} and validated ${SUDOERS} for user ${APP_USER}"

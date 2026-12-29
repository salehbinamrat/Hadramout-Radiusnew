#!/bin/bash
# Run from an administrator-owned copy, never via the web account.
set -euo pipefail
[[ $EUID == 0 ]]
dir=$(dirname "$(realpath "$0")")
target=/usr/local/sbin/hadramout-nas-sync
module=/usr/local/lib/hadramout-nas-ufw.py
install_helpers() {
    install -o root -g root -m 0644 "$dir/nas-ufw.py" "$module"
    install -o root -g root -m 0755 "$dir/hadramout-nas-sync.py" "$target"
}
# Explicit upgrade of an existing helper only. Never grant new sudo access here.
if [[ ${1:-} == --ufw ]]; then
    shift
    (( $# > 0 )) || exit 2
    [[ -f $target && ! -L $target && -f /etc/sudoers.d/hadramout-nas-sync ]]
    if [[ $1 != status && $1 != off ]]; then
        install_helpers
    fi
    exec /usr/bin/python3 -IB "$module" "$@"
fi
user=${1:-salfanet}
[[ $user =~ ^[a-z_][a-z0-9_-]*$ ]]
uid=$(id -u "$user")
[[ $uid != 0 ]]
id freerad >/dev/null
command -v visudo >/dev/null
temp=$(mktemp)
trap 'unlink "$temp"' EXIT
printf '%s ALL=(root) NOPASSWD: %s ""\n' "$user" "$target" >"$temp"
visudo -cf "$temp"
install_helpers
install -o root -g root -m 0440 "$temp" /etc/sudoers.d/hadramout-nas-sync

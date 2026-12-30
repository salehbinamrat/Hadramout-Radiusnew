#!/bin/bash
# Offline publisher operation. Never uploads the private key or starts maintenance.
set -euo pipefail
umask 077
[[ $# == 3 ]]
root=$(cd "$(dirname "$0")/.." && pwd -P)
keys=$1 evidence=$2 out=$3
[[ $keys = /* && $out = /* && ! -L $keys && ! -L $keys/publisher-private.pem ]]
[[ $(stat -c '%u:%a' "$keys") = "$EUID:700" && $(stat -c '%u:%a' "$keys/publisher-private.pem") = "$EUID:600" ]]
[[ $keys != "$root" && $keys != "$root/"* && $keys != /var/www/* ]]
[[ $out != "$keys" && $out != "$keys/"* ]]
grep -Fxq -- '-----BEGIN ENCRYPTED PRIVATE KEY-----' "$keys/publisher-private.pem"
source "$root/frontend/vps-install/radiusplus-authorization.sh"
pin=$(rp_public_pin "$keys/publisher.pem")
node "$root/scripts/prepare-dell42-maintenance.mjs" "$pin" "$evidence" "$out"
openssl pkeyutl -sign -inkey "$keys/publisher-private.pem" -rawin -in "$out/message" -out "$out/maintenance.sig"
openssl pkeyutl -verify -pubin -inkey "$keys/publisher.pem" -rawin -in "$out/message" -sigfile "$out/maintenance.sig"
[[ $(stat -c %s "$out/maintenance.sig") == 64 ]]
echo MAINTENANCE_PACKAGE_SIGNED

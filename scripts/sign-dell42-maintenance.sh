#!/bin/bash
# Publisher operation: fetch public qualification, then sign locally. No private key upload.
set -euo pipefail
umask 077
mode=()
if [[ $# == 4 && $4 == --unified45 ]]; then
  mode=(--unified45)
elif [[ $# == 4 && $4 == --plans50 ]]; then
  mode=(--plans50)
else
  [[ $# == 3 ]]
fi
root=$(cd "$(dirname "$0")/.." && pwd -P)
keys=$1 run_id=$2 out=$3
[[ $run_id =~ ^[0-9]{1,16}$ ]]
[[ $keys = /* && $out = /* && ! -L $keys && ! -L $keys/publisher-private.pem ]]
[[ $(stat -c '%u:%a' "$keys") = "$EUID:700" && $(stat -c '%u:%a' "$keys/publisher-private.pem") = "$EUID:600" ]]
[[ $keys != "$root" && $keys != "$root/"* && $keys != /var/www/* ]]
[[ $out != "$keys" && $out != "$keys/"* ]]
grep -Fxq -- '-----BEGIN ENCRYPTED PRIVATE KEY-----' "$keys/publisher-private.pem"
source "$root/frontend/vps-install/radiusplus-authorization.sh"
pin=$(rp_public_pin "$keys/publisher.pem")
# Do not accept caller-supplied reports at the signing entry point.
# fetch checks exact main SHA, successful jobs and each Debian job identity.
evidence="${out}.qualification"
node "$root/scripts/fetch-dell42-evidence.mjs" "$run_id" "$evidence" "${mode[@]}"
node "$root/scripts/prepare-dell42-maintenance.mjs" "$pin" "$evidence" "$out" "${mode[@]}"
openssl pkeyutl -sign -inkey "$keys/publisher-private.pem" -rawin -in "$out/message" -out "$out/maintenance.sig"
openssl pkeyutl -verify -pubin -inkey "$keys/publisher.pem" -rawin -in "$out/message" -sigfile "$out/maintenance.sig"
[[ $(stat -c %s "$out/maintenance.sig") == 64 ]]
echo MAINTENANCE_PACKAGE_SIGNED

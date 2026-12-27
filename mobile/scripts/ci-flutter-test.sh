#!/usr/bin/env bash
# Preserve flutter's failure status and expose only test/source coordinates.
set -euo pipefail
log=$(mktemp)
trap 'rm -f "$log"' EXIT
if flutter test --reporter expanded "$@" 2>&1 | tee "$log"; then exit 0; else result=$?; fi
grep -Eo '(test|lib)/[a-zA-Z0-9_./-]+\.dart:[0-9]+(:[0-9]+)?|test/[a-zA-Z0-9_./-]+\.dart: .{0,96}\[E\]|(overflowed by [0-9.]+ pixels)' "$log" |
  sort -u | awk 'NR<=18 {gsub(/%/,"%25");print "::error::" $0}' || :
exit "$result"

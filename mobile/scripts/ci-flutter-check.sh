#!/usr/bin/env bash
# Keep the original exit code. Only surface analyzer locations and public package
# metadata in annotations. Never upload local config, keys, or complete logs.
set -euo pipefail
log=$(mktemp)
trap 'rm -f "$log"' EXIT
case "${1:-}" in
  install) cmd=(flutter pub get --enforce-lockfile) ;;
  analyze) cmd=(flutter analyze --no-fatal-infos) ;;
  *) exit 2 ;;
esac
if "${cmd[@]}" 2>&1 | tee "$log"; then exit 0; else result=$?; fi
if [[ "$1" == install ]]; then
  # A resolver run in a scratch copy is diagnostic only. Never modify or
  # accept a different lockfile as part of this check.
  copy=$(mktemp -d)
  trap 'rm -rf "$copy"; rm -f "$log"' EXIT
  mkdir "$copy/app"
  cp pubspec.yaml pubspec.lock "$copy/app/"
  cp -r ../shared_ui "$copy/"
  if (cd "$copy/app" && flutter pub get) >>"$log" 2>&1; then
    diff -U7 pubspec.lock "$copy/app/pubspec.lock" >"$copy/changes" || :
    awk '/^   [[:alnum:]_]+:$/ || /^[+-]  [[:alnum:]_]+:$/ || /^[+-] +((sha256|version|dependency|sdk|dart|flutter):) [[:alnum:] ._"<>^+-]+$/ { if (++n<=26) print "::error::lockfile " $0 }' "$copy/changes"
  fi
fi
LC_ALL=C.UTF-8 awk '
/(warning|error) (•|-) |^Because |^So, because |^Resolving dependencies failed|^The current (Dart|Flutter)|^Unable to satisfy/ && !/https?:|[Tt]oken|[Ss]ecret|[Pp]assword/ {
  gsub(/%/,"%25"); if (++n <= 18) print "::error::" substr($0,1,300)
}' "$log"
exit "$result"

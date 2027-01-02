#!/usr/bin/env bash
# This entry point only runs in a fresh Debian service container on GitHub.
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_ENVIRONMENT:-} == github-hosted &&
   -f /.dockerenv && $EUID == 0 && -z ${DATABASE_URL:-} && -d node_modules ]] || exit 2
umask 077
useradd --create-home --shell /bin/bash planfixture
work=$(mktemp -d /tmp/planfixture.XXXXXXXX)
template=$work/template
cp -a /etc/freeradius/3.0 "$template"
# Preserve the package defaults outside this copy. Only the fixture's local
# clients, virtual server and SQL/REST modules will be written by the harness.
mv "$template/sites-enabled" "$work/sites"
mv "$template/mods-enabled" "$work/modules"
mkdir "$template/sites-enabled" "$template/mods-enabled"
for module in always attr_filter chap detail digest dynamic_clients echo exec expiration expr files linelog logintime mschap pap passwd preprocess radutmp realm replicate soh sradutmp unix unpack utf8; do
  ln -s "../mods-available/$module" "$template/mods-enabled/$module"
done
touch "$template/sites-enabled/default" "$template/mods-enabled/sql" "$template/mods-enabled/rest"
sed -i -E 's/^[[:space:]]*(user|group)[[:space:]]*=/#&/' "$template/radiusd.conf"
chown -R planfixture:planfixture "$work"
mkdir -p node_modules/.hr-check
for scenario in plans plan-pressure; do
  transcript="$work/$scenario.log"
  if ! runuser -u planfixture -- env -i USER=planfixture LOGNAME=planfixture HOME=/home/planfixture PATH="$PATH" FR_TEMPLATE="$template" \
      V24_DISPOSABLE_DB=yes LAB_TMPDIR="$work" V24_CONCURRENT=yes LAB_DELAYED_START=yes \
      LAB_SCENARIO="$scenario" bash scripts/central-failover.lab.sh >"$transcript" 2>&1; then
    grep -E '^(configured|handlers_ready|PASS |LAB_FAILED )' "$transcript" | tail -4 || :
    # Extract only static step numbers, assertion locations and known error classes.
    steps=$(grep -Eo '^LAB_STEP_FAILED [0-9]+' "$transcript" | tail -2 | paste -sd, || :)
    testloc=$(grep -Eo '(plan-editions|central-failover|plan-sustained)\.lab\.cjs:[0-9]+' "$transcript" | head -2 | paste -sd, || :)
    reason=$(grep -Eo 'EACCES|ENOENT|EADDRINUSE|ERR_[A-Z_]+|Permission denied|not found|P20[0-9]{2}|ERROR [0-9]{4}|MANAGEMENT_DENIED|configured|handlers_ready' "$transcript" | tail -3 | paste -sd, || :)
    echo "::error::Disposable $scenario failed. $steps $testloc $reason. Raw packet and SQL transcripts withheld."
    exit 1
  fi
  grep -E '^PASS ' "$transcript"
done

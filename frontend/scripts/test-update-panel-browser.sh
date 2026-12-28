#!/bin/bash
set -Eeuo pipefail
[ "${GITHUB_ACTIONS:-}" = true ] && [ "${RUNNER_ENVIRONMENT:-}" = github-hosted ] || exit 2
root=$(cd "$(dirname "$0")/../.." && pwd -P)
# Use the checked-out frontend's pinned React, Next, esbuild and Playwright.
# The fixture scripts still isolate all network calls from live services.
"$root/frontend/node_modules/.bin/playwright" install --with-deps chromium
for suite in update-panel voucher-editor tunnel starlink antennas portal-links gateway-manager; do
  echo "Testing $suite in Chromium"
  node "$root/frontend/scripts/$suite-browser.mjs" "$root"
done

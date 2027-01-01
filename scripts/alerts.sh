#!/bin/sh
# Checks out the Alerts plugin our tests borrow, at the commit pinned in dev/alerts.pin, into .alerts/ (git-ignored).
# setup.sh runs it; free-answer's browser test fails without it and says to run setup.sh.
set -eu
cd "$(dirname "$0")/.."
pin=$(cat dev/alerts.pin 2>/dev/null) || { echo "alerts.sh: dev/alerts.pin is missing" >&2; exit 1; }
[ -n "$pin" ] || { echo "alerts.sh: dev/alerts.pin is empty" >&2; exit 1; }
url=https://github.com/jluzny/pi-roam-alerts.git
rm -rf .alerts
git clone -q --no-checkout "$url" .alerts
git -C .alerts checkout -q "$pin"
rm -rf .alerts/.git

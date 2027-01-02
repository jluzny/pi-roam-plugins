#!/bin/sh
# Merges a borrowed plugin's upstream changes into its folder: `scripts/upstream.sh alerts|compaction|free-answer|openspec|tasks|web-tools`.
# Upstream is a monorepo, so its one folder is split out first; the split always gives the same commits.
set -eu
case "${1:-}" in
alerts) url=https://github.com/jan-bures/pi-roam-plugins from=alerts to=alerts ;;
tasks) url=https://github.com/shariqriazz/pi-roam-power-pack from=plugins/tasks to=tasks/plugin ;;
web-tools) url=https://github.com/irfansofyana/my-pi-roam from=plugins/web-tools to=web-tools/plugin ;;
compaction) url=https://github.com/jan-bures/pi-roam-plugins from=compaction to=compaction ;;
openspec) url=https://github.com/T3-Venture-Labs-Limited/pi-roam-plugins from=openspec-view to=plan-openspec/plugin ;;
free-answer) url=https://github.com/mirkobozzetto/pi-roam-setup from=free-answer to=free-answer/plugin ;;
*) echo "usage: $0 alerts|compaction|free-answer|openspec|tasks|web-tools" >&2; exit 2 ;;
esac
cd "$(dirname "$0")/.."
[ -z "$(git status --porcelain)" ] || { echo "commit or stash your changes first" >&2; exit 1; }
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
git clone -q "$url" "$work/repo"
git -C "$work/repo" subtree split -q --prefix="$from" -b split >/dev/null
git fetch -q "$work/repo" split
git subtree merge --prefix="$to" FETCH_HEAD -m "$to: merge upstream"

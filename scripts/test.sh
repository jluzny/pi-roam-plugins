#!/bin/sh
# Runs test files without typing the whole node command: `./scripts/test.sh <file>... [--name <pattern>]`, or
# `./scripts/test.sh --unit` for the pure tests with plain node (~1 s, no lock), or `./scripts/test.sh --browser`
# for every browser test file, one ./heavy.sh run each. Files go through ./heavy.sh: *.test.tsx with the page
# harness, other *.test.ts with the register harness. A browser.test.ts also sets PI_ROAM_BROWSER_TESTS=1 and
# PI_ROAM_SHOTS=$PWD/<plugin>/shots/ for its run. At most 3 test files run at once: heavy.sh caps a run at 3 GB, and
# a server test file peaks near 0.8 GB, a browser test file near 2 GB (so browser files never share a run).
# `--name` may be repeated; `--help` prints the usage.
set -eu
export PATH="$HOME/.local/share/pi/install/current/node/bin:$HOME/.local/bin:$PATH"
cd "$(dirname "$0")/.."

# Pure tests import no Pi Roam harness and run with plain node: add a new pure test here.
unit="compaction/test/policy.test.ts
maki-memory/test/memory.test.ts
mnemosyne/test/memory.test.ts
plan-openspec/plugin/test/plain.test.ts
plan-openspec/plugin/test/plan.test.ts
plan-openspec/plugin/test/working.test.ts
switcher/test/order.test.ts
web-tools/plugin/test/providers.test.ts"

usage() {
	cat <<'USAGE'
usage: scripts/test.sh <file>... [--name <pattern>]...
       scripts/test.sh --unit [--name <pattern>]...
       scripts/test.sh --browser [--name <pattern>]...
  <file>  a *.test.ts or *.test.tsx file, relative to the repository root
  --name  only run tests whose name matches <pattern>; may be repeated
  --unit  run the pure tests directly with node, without ./heavy.sh
  --browser  run every browser test file, one ./heavy.sh run each
  --help  print this
USAGE
}

unit_only=0
browser_only=0
help=0
names=
ts=
tsx=
browser=
while [ $# -gt 0 ]; do
	case $1 in
	--help) help=1 ;;
	--unit) unit_only=1 ;;
	--browser) browser_only=1 ;;
	--name)
		[ $# -ge 2 ] || { usage >&2; exit 2; }
		shift
		names="$names$1
"
		;;
	-*) echo "test.sh: unknown argument: $1" >&2; usage >&2; exit 2 ;;
	*.test.tsx) tsx="$tsx $1" ;;
	*.test.ts)
		case $1 in
		browser.test.ts | */browser.test.ts) browser="$browser $1" ;;
		*) ts="$ts $1" ;;
		esac
		;;
	*) echo "test.sh: unknown argument: $1" >&2; usage >&2; exit 2 ;;
	esac
	shift
done
[ "$help" = 0 ] || {
	usage
	exit 0
}

# Patterns may hold spaces, so split them on newlines only.
set -f
old_ifs=$IFS
IFS='
'
for n in $names; do set -- "$@" "--test-name-pattern=$n"; done
IFS=$old_ifs
set +f

# $1 import, $2 files, $3 plugin folder for browser shots (empty otherwise), rest: name patterns.
run() {
	import=$1 files=$2 shots=$3
	shift 3
	if [ -n "$shots" ]; then
		PI_ROAM_BROWSER_TESTS=1 PI_ROAM_SHOTS="$PWD/$shots/shots/" \
			./heavy.sh node --disable-warning=ExperimentalWarning --import "$import" --test --test-timeout=240000 \
			--test-concurrency=3 "$@" $files
	else
		./heavy.sh node --disable-warning=ExperimentalWarning --import "$import" --test --test-timeout=240000 \
			--test-concurrency=3 "$@" $files
	fi
}

[ "$unit_only$browser_only" != 11 ] || { usage >&2; exit 2; }
if [ "$unit_only" = 1 ]; then
	[ -z "$ts$tsx$browser" ] || { echo "test.sh: --unit takes no files" >&2; usage >&2; exit 2; }
	node --disable-warning=ExperimentalWarning --test --test-timeout=240000 "$@" $unit
	exit
fi
# free-answer's browser test needs the Alerts checkout setup.sh makes.
require_alerts() {
	[ -f .alerts/contract.ts ] || { echo "test.sh: .alerts is missing; run ./setup.sh first" >&2; exit 1; }
}
if [ "$browser_only" = 1 ]; then
	[ -z "$ts$tsx$browser" ] || { echo "test.sh: --browser takes no files" >&2; usage >&2; exit 2; }
	require_alerts
	for f in */test/browser.test.ts plan-openspec/plugin/test/browser.test.ts tasks/plugin/test/browser.test.ts tasks/plugin/test/auto-open/browser.test.ts web-tools/plugin/test/browser.test.ts; do
		[ -f "$f" ] || continue
		run @earendil-works/pi-roam/v1/testing/register "$f" "${f%%/*}" "$@"
	done
	exit
fi
[ -n "$ts$tsx$browser" ] || { usage >&2; exit 2; }

[ -z "$tsx" ] || run @earendil-works/pi-roam/v1/testing/page "$tsx" "" "$@"
[ -z "$ts" ] || run @earendil-works/pi-roam/v1/testing/register "$ts" "" "$@"
# Each browser test runs on its own (its own shots folder, and the 3 GB cap fits one browser file at a time).
case " $browser " in *" free-answer/test/browser.test.ts "*) require_alerts ;; esac
for f in $browser; do run @earendil-works/pi-roam/v1/testing/register "$f" "${f%%/*}" "$@"; done

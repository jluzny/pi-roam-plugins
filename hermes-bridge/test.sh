#!/usr/bin/env bash
# Runs test files in isolation: `./test.sh <files...>`. Uses Node 26.15.1 from `mise where node@26.15.1`, `env -i` with a
# fresh mode-700 HOME, TMPDIR and XDG tree, a slot of the repository's heavy.sh lock files, and
# the newest Chromium under ~/.cache/ms-playwright. The temporary folder is removed on every exit, a failing test too.
set -u
cd "$(dirname "$0")" || exit 2

if [ "$#" -eq 0 ]; then
	echo "usage: ./test.sh <test files...>" >&2
	exit 2
fi

# Component tests resolve their paths from this folder, `node_modules` included, which the repository keeps one level
# up: link it here for the run. The sandbox's copy has its own.
LINKED=""
if [ ! -e node_modules ] && [ -d ../node_modules ]; then
	ln -s ../node_modules node_modules && LINKED=1
fi

NODE_DIR="$(mise where node@26.15.1 2>/dev/null)" || true
if [ -z "$NODE_DIR" ] || [ ! -x "$NODE_DIR/bin/node" ]; then
	echo "test.sh: Node 26.15.1 not found (mise where node@26.15.1)" >&2
	exit 2
fi
NODE="$NODE_DIR/bin/node"

# The newest Playwright Chromium on this machine (its folder names carry the revision).
CHROMIUM=""
CHROMIUM_REV=0
for folder in "$HOME"/.cache/ms-playwright/chromium-*/; do
	[ -d "$folder" ] || continue
	dir="${folder%/}"
	name="${dir##*/}"
	rev="${name#chromium-}"
	case "$rev" in
	"" | *[!0-9]*) continue ;;
	esac
	if [ "$rev" -gt "$CHROMIUM_REV" ] && [ -x "$dir/chrome-linux64/chrome" ]; then
		CHROMIUM="$dir/chrome-linux64/chrome"
		CHROMIUM_REV="$rev"
	fi
done

T="$(mktemp -d /tmp/hermes-bridge-test.XXXXXX)" || exit 2
chmod 700 "$T"
cleanup() {
	rm -rf "$T"
	if [ -n "$LINKED" ]; then rm -f node_modules; fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP

# A component test (*.tsx) runs in a browser page and gets the longer limit the other plugins use.
TIMEOUT=120000
FORCE=""
for file in "$@"; do
	case "$file" in
	*.tsx)
		TIMEOUT=240000
		FORCE="--test-force-exit"
		;;
	esac
done

SHOTS="${PI_ROAM_SHOTS:-$T/shots}"
L=/tmp/pi-roam-plugins
while :; do
	for slot in "$L.lock" "$L.2.lock"; do
		flock -n -E 199 "$slot" nice -n 5 timeout "${HEAVY_TIMEOUT:-420}" \
			env -i \
			PATH="$NODE_DIR/bin:/usr/bin:/bin" \
			HOME="$T" \
			TMPDIR="$T" \
			XDG_RUNTIME_DIR="$T" \
			XDG_CONFIG_HOME="$T/c" \
			XDG_DATA_HOME="$T/d" \
			XDG_STATE_HOME="$T/s" \
			XDG_CACHE_HOME="$T/k" \
			CHROMIUM_BIN="$CHROMIUM" \
			PI_ROAM_BROWSER_TESTS=1 \
			PI_ROAM_SHOTS="$SHOTS" \
			"$NODE" --disable-warning=ExperimentalWarning \
			--import @earendil-works/pi-roam/v1/testing/register \
			--test --test-timeout="$TIMEOUT" $FORCE "$@"
		code=$?
		if [ "$code" != 199 ]; then
			exit "$code"
		fi
	done
	sleep 1
done

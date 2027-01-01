#!/bin/bash
# Runner for the sandbox checks: guard, sandbox, guard, then remove the temporary folders. Takes a slot of the
# repository's heavy.sh lock files, so heavy runs queue.
# The guard checks that a real Pi Roam server and real Hermes processes were left alone, so one of each must be running:
# without them the run fails.
set -u
WORK="$(cd "$(dirname "$0")/.." && pwd)"
HERMES_SRC="${HERMES_SRC:-/opt/hermes-agent}"
BWRAP="$(command -v bwrap || true)"

if [ -z "$BWRAP" ]; then
	echo "BWRAP MISSING: stop and report, no fallback"
	exit 2
fi
for script in box.sh inside.sh guard.sh; do
	if [ ! -x "$WORK/sandbox/$script" ]; then
		echo "sandbox/$script is not executable" >&2
		exit 2
	fi
done
NODE_DIR="$(mise where node@26.15.1 2>/dev/null || true)"
if [ -z "$NODE_DIR" ] || [ ! -x "$NODE_DIR/bin/node" ]; then
	echo "Node 26.15.1 not found (mise where node@26.15.1)" >&2
	exit 2
fi

# The temporary folder names must not contain "hermes": guard.sh's own snapshot process carries the output path in
# its arguments and would then be counted as a Hermes process (GUARD FAIL).
T="$(mktemp -d /tmp/pi-roam-bridge-sandbox.XXXXXX)" || exit 2
S="$(mktemp -d /tmp/pi-roam-bridge-guard.XXXXXX)" || exit 2
chmod 700 "$T" "$S"
cleanup() {
	rm -rf "$T" "$S"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP

run_all() {
	"$WORK/sandbox/guard.sh" snapshot "$S/before" || return 2
	timeout "${SANDBOX_TIMEOUT:-900}" "$WORK/sandbox/box.sh" "$T" "$HERMES_SRC" "$WORK"
	local box_rc=$?
	"$WORK/sandbox/guard.sh" snapshot "$S/after" || return 2
	"$WORK/sandbox/guard.sh" compare "$S/before" "$S/after"
	local guard_rc=$?
	echo "RUN SUMMARY box_exit=$box_rc guard_exit=$guard_rc"
	if [ "$guard_rc" != 0 ]; then
		echo "GUARD FAIL: a real service changed; stop and report (restart nothing)"
		return 1
	fi
	if [ "$box_rc" != 0 ]; then
		echo "checks failed inside the sandbox (box_exit=$box_rc)"
		return 1
	fi
	echo "GUARD OK: both guards agree"
	return 0
}

L=/tmp/pi-roam-plugins
while :; do
	for slot in "$L.lock" "$L.2.lock"; do
		exec 9>>"$slot" 2>/dev/null || continue
		if flock -n 9; then
			run_all
			exit $?
		fi
		exec 9>&-
	done
	sleep 1
done

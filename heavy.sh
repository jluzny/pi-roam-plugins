#!/bin/sh
# Runs a command in one of two slots shared by the plugin builders: `./heavy.sh node --test ...`.
# This machine is busy and short of memory, so every test server, browser or speech model run goes through here.
# The command runs in its own systemd user scope, MemoryMax=HEAVY_MEMORY (4G default) without swap, under "choom -n 1000":
# a runaway dies alone and is the first thing the kernel kills if the whole machine runs out of memory.
export PATH="$HOME/.local/share/pi/install/current/node/bin:$HOME/.local/bin:$PATH"
export CHROMIUM_BIN="$HOME/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome"
L=/tmp/pi-roam-plugins
runner='
if command -v systemd-run >/dev/null 2>&1 && systemd-run --user --scope -q --expand-environment=no true 2>/dev/null; then
	exec systemd-run --user --scope -q --expand-environment=no -p "MemoryMax=${HEAVY_MEMORY:-4G}" -p MemorySwapMax=0 -- choom -n 1000 -- nice -n 5 timeout "${HEAVY_TIMEOUT:-420}" "$@"
fi
echo "heavy.sh: no usable systemd user manager; running uncapped" >&2
exec nice -n 5 timeout "${HEAVY_TIMEOUT:-420}" "$@"
'
while :; do
	for slot in "$L.lock" "$L.2.lock"; do
		flock -n -E 199 "$slot" sh -c "$runner" sh "$@"
		code=$?
		[ "$code" = 199 ] || exit "$code"
	done
	sleep 1
done

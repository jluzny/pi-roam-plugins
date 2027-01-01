#!/bin/bash
# Everything inside the sandbox: throwaway Hermes profiles with the companion, the memory provider
# and its models when the host mounts them, the scripted model, its own gateway, then the hermes tests through test.sh.
set -u
umask 077

HERMES_SRC="${HERMES_SRC:-/opt/hermes-agent}"
PY="$HERMES_SRC/venv/bin/python"

fail() {
	echo "INSIDE FAIL: $*"
	exit 1
}

# 1. Check the walls.
[ -e /home ] && fail "/home exists inside the sandbox"
[ -n "$(ls -A /run 2>/dev/null)" ] && fail "/run is not empty inside the sandbox"
"$PY" - <<'PY' || fail "a Hermes process is visible inside the sandbox"
import os
me = os.getpid()
for pid in os.listdir("/proc"):
    if not pid.isdigit() or int(pid) == me:
        continue
    try:
        comm = open(f"/proc/{pid}/comm", encoding="utf-8", errors="replace").read().strip()
        raw = open(f"/proc/{pid}/cmdline", "rb").read()
    except Exception:
        continue
    if comm == "bwrap":
        continue  # the sandbox launcher itself (its argv names the bind mounts)
    toks = [t.decode("utf-8", "replace") for t in raw.split(b"\0") if t]
    if comm == "hermes" or comm.startswith("hermes"):
        raise SystemExit(f"hermes process visible: pid {pid} comm {comm}")
    if any(t == "/opt/hermes-agent" or t.startswith("/opt/hermes-agent/") for t in toks):
        raise SystemExit(f"hermes program visible: pid {pid} comm {comm}")
    if comm.startswith("python") and any("hermes" in t.lower() for t in toks):
        raise SystemExit(f"hermes python process visible: pid {pid} comm {comm}")
PY
[ -x /node/bin/node ] || fail "/node/bin/node missing"
[ -d /mods ] || fail "/mods missing"
echo "WALLS OK: /home absent, /run empty, no Hermes process visible"

# 2. A copy of the repository inside the sandbox with node_modules mounted read-only. box.sh builds a sandbox-visible
# node_modules under /proof (hard links and rewritten symlinks; Node resolves module real paths) when the repo's
# node_modules is the symlink folder of the installed Pi Roam's packages.
mkdir -p /proof/repo
tar -C /work --exclude=.git --exclude=node_modules -cf - . | tar -C /proof/repo -xf - || fail "could not copy the repository"
if [ -d /proof/prebuilt-node-modules ]; then
	mv /proof/prebuilt-node-modules /proof/repo/node_modules
else
	mkdir -p /proof/repo/node_modules/@earendil-works
	for entry in $(ls -A /mods); do
		if [ "$entry" = "@earendil-works" ]; then
			continue
		fi
		ln -s "/mods/$entry" "/proof/repo/node_modules/$entry"
	done
	for entry in $(ls -A /mods/@earendil-works); do
		ln -s "/mods/@earendil-works/$entry" "/proof/repo/node_modules/@earendil-works/$entry"
	done
fi
ln -s /proof/repo/node_modules /proof/node_modules

# 3. The hermes and mise commands on the sandbox PATH.
mkdir -p /proof/bin
printf '#!/bin/sh\nexec "%s/venv/bin/python" "%s/hermes" "$@"\n' "$HERMES_SRC" "$HERMES_SRC" > /proof/bin/hermes
printf '#!/bin/sh\necho /node\n' > /proof/bin/mise
chmod 755 /proof/bin/hermes /proof/bin/mise
printf '%s' "$HERMES_SRC" > /proof/hermes-src

# 4. The memory provider's program folders (read-only) and, when mounted, its model files (read-only).
MNEMO=0
if [ -d /prog/mnemosyne-plugin ] && [ -d /prog/mnemosyne-venv ]; then
	MNEMO=1
	mkdir -p /proof/mnemosyne-template
	cp /prog/mnemosyne-plugin/__init__.py /prog/mnemosyne-plugin/_mnemosyne_bootstrap.py \
		/prog/mnemosyne-plugin/cli.py /prog/mnemosyne-plugin/plugin.yaml /proof/mnemosyne-template/
	"$PY" - <<'PY' || fail "could not write the memory provider's wrapper manifest"
import glob, json
manifest = json.load(open("/prog/mnemosyne-plugin/mnemosyne-wrapper.json", encoding="utf-8"))
manifest["python"] = "/prog/mnemosyne-venv/bin/python"
sites = sorted(glob.glob("/prog/mnemosyne-venv/lib/python*/site-packages"))
if not sites:
    raise SystemExit("site-packages missing in the mounted provider environment")
manifest["site_packages"] = sites[0]
with open("/proof/mnemosyne-template/mnemosyne-wrapper.json", "w", encoding="utf-8") as f:
    json.dump(manifest, f)
PY
fi
MODELS=0
[ -d /prog/fastembed ] && MODELS=1
echo "PROVIDER READY: mnemosyne=$MNEMO models=$MODELS (fresh data folders under /proof, never bound from the host)"

# 5. Throwaway Hermes profiles with the companion (data folders are fresh under /proof).
write_profile_config() {
	local dest="$1"
	local provider="$2"
	{
		cat <<'EOF'
plugins:
  enabled: [pi-roam-bridge]
model:
  provider: custom
  base_url: http://127.0.0.1:18081/v1
  api_key: throwaway
  default: fake-model
  context_length: 128000
curator:
  enabled: false
auxiliary:
  background_review:
    enabled: false
  title_generation:
    enabled: false
EOF
		if [ "$provider" = "mnemosyne" ]; then
			printf 'memory:\n  provider: mnemosyne\n'
		fi
	} > "$dest"
}

setup_profile() {
	local dir="$1"
	local provider="$2"
	mkdir -p "$dir/plugins/pi-roam-bridge"
	cp /proof/repo/companion/pi-roam-bridge/plugin.yaml /proof/repo/companion/pi-roam-bridge/__init__.py "$dir/plugins/pi-roam-bridge/"
	write_profile_config "$dir/config.yaml" "$provider"
	if [ "$provider" = "mnemosyne" ] && [ "$MNEMO" = 1 ]; then
		mkdir -p "$dir/plugins/mnemosyne" "$dir/mnemosyne"
		cp /proof/mnemosyne-template/* "$dir/plugins/mnemosyne/"
		printf 'embeddings_off: true\n' > "$dir/mnemosyne/config.yaml"
	fi
}

DEFAULT_PROVIDER=""
[ "$MNEMO" = 1 ] && DEFAULT_PROVIDER="mnemosyne"
setup_profile /proof/.hermes "$DEFAULT_PROVIDER"
setup_profile /proof/.hermes/profiles/second ""

# 6. Start the fake model, then the gateway.
cp /proof/repo/sandbox/fake-model.py /proof/fake-model.py
"$PY" /proof/fake-model.py > /proof/fake-model.log 2>&1 &
FAKE_PID=$!
"$PY" - <<'PY' || fail "fake model did not answer /v1/models"
import time, urllib.request
for _ in range(50):
    try:
        urllib.request.urlopen("http://127.0.0.1:18081/v1/models", timeout=1).read()
        raise SystemExit(0)
    except SystemExit:
        raise
    except Exception:
        time.sleep(0.2)
raise SystemExit(1)
PY

API_KEY=$("$PY" -c "import secrets; print(secrets.token_hex(32))")
printf '%s' "$API_KEY" > /proof/api_key
chmod 600 /proof/api_key
API_SERVER_ENABLED=true API_SERVER_KEY="$API_KEY" "$PY" "$HERMES_SRC/hermes" gateway run -v > /proof/gateway.log 2>&1 &
GW_PID=$!
echo "$GW_PID" > /proof/gateway.pid
READY=0
for i in $(seq 1 60); do
	if "$PY" - <<'PY' >/dev/null 2>&1
import urllib.request
print(urllib.request.urlopen("http://127.0.0.1:8642/health", timeout=1).read().decode())
PY
	then
		READY=1
		echo "GATEWAY READY after ${i}s pid=$GW_PID"
		break
	fi
	if ! kill -0 "$GW_PID" 2>/dev/null; then
		break
	fi
	sleep 1
done
if [ "$READY" != 1 ]; then
	echo "--- gateway.log tail ---"
	tail -40 /proof/gateway.log 2>/dev/null
	kill -TERM "$GW_PID" 2>/dev/null
	kill -TERM "$FAKE_PID" 2>/dev/null
	fail "gateway did not become ready in 60 s"
fi

# 7. Run the hermes tests through test.sh, one file at a time.
CHECK_RC=0
for f in \
	test/whole-path.test.ts \
	test/hermes-scenarios.test.ts \
	test/hermes-gateway.test.ts \
	test/hermes-client.test.ts \
	test/hermes-profile.test.ts \
	test/hermes-provider.test.ts \
	test/hermes-learning.test.ts \
	test/hermes-record.test.ts; do
	echo "RUN $f"
	env HOME=/proof PATH="/proof/bin:/usr/bin:/bin" bash /proof/repo/test.sh "$f"
	rc=$?
	echo "TEST_EXIT $f rc=$rc"
	if [ "$rc" != 0 ]; then
		CHECK_RC=1
	fi
done
echo "CHECKS_EXIT=$CHECK_RC"

# 8. Stop the gateway with SIGTERM on the kept PID, then wait; after 60 s SIGKILL the same PID.
kill -TERM "$GW_PID" 2>/dev/null
STOPPED=0
for _ in $(seq 1 60); do
	if ! kill -0 "$GW_PID" 2>/dev/null; then
		STOPPED=1
		break
	fi
	sleep 1
done
KILLED_KILL=0
if [ "$STOPPED" != 1 ]; then
	echo "GATEWAY STOP: still alive after 60 s, sending SIGKILL to pid $GW_PID"
	kill -KILL "$GW_PID" 2>/dev/null
	KILLED_KILL=1
fi
wait "$GW_PID" 2>/dev/null
GW_EXIT=$?
echo "GATEWAY STOP exit=$GW_EXIT kill_kill=$KILLED_KILL"

kill -TERM "$FAKE_PID" 2>/dev/null
wait "$FAKE_PID" 2>/dev/null
echo "INSIDE DONE checks_exit=$CHECK_RC"
exit "$CHECK_RC"

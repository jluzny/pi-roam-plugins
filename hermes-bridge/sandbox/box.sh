#!/bin/bash
# The sandbox: its own process, network and mount namespaces. Only the memory provider's program
# folders and, when present, its model files are mounted read-only; never its data folder or the real Hermes home.
set -euo pipefail
T="${1:?T temp folder}"
HERMES_SRC="${2:?HERMES_SRC}"
WORK="${3:?WORK folder}"

NODE_DIR="$(mise where node@26.15.1 2>/dev/null || true)"
if [ -z "$NODE_DIR" ] || [ ! -x "$NODE_DIR/bin/node" ]; then
	echo "box.sh: Node 26.15.1 not found (mise where node@26.15.1)" >&2
	exit 2
fi
# The repository's `node_modules`, one level above this folder (or a folder's own).
NODE_MODS="$(readlink -f "$WORK/node_modules" 2>/dev/null || true)"
[ -d "$NODE_MODS" ] || NODE_MODS="$(readlink -f "$WORK/../node_modules" 2>/dev/null || true)"
if [ -z "$NODE_MODS" ] || [ ! -d "$NODE_MODS" ]; then
	echo "box.sh: no node_modules for $WORK: run ./setup.sh in the repository" >&2
	exit 2
fi

MNEMO_PLUGIN="${HOME}/.hermes/plugins/mnemosyne"
MNEMO_VENV="${HOME}/.hermes/.mnemosyne/venv-py314"
FASTEMBED="${HOME}/.hermes/cache/fastembed"
EXTRA=()
if [ -d "$MNEMO_PLUGIN" ] && [ -d "$MNEMO_VENV" ]; then
	# Program folders only, read-only. Never the provider's data folder (~/.hermes/mnemosyne).
	EXTRA+=(--ro-bind "$MNEMO_PLUGIN" /prog/mnemosyne-plugin --ro-bind "$MNEMO_VENV" /prog/mnemosyne-venv)
fi
if [ -d "$FASTEMBED" ]; then
	# Model files only, read-only (for the meaning-based recall check; no provider data).
	EXTRA+=(--ro-bind "$FASTEMBED" /prog/fastembed)
fi

# Pi Roam's install tree behind the repo's node_modules symlinks (node_modules is a real folder of symlinks; its
# @earendil-works/pi-roam is a copy, so the install root is found from a package's symlink). Node resolves module
# real paths, so host symlinks cannot be followed inside the sandbox: build a copy under $T with the symlinks
# rewritten to sandbox paths (/proof/install). Files are hard links (the tree is mounted read-only) and the repo's
# own package folders are symlinked or copied as they are.
PI_INSTALL=""
for candidate in "$NODE_MODS/@earendil-works/chord" "$NODE_MODS/@earendil-works/pi-ai"; do
	real="$(readlink -f "$candidate" 2>/dev/null || true)"
	[ -n "$real" ] || continue
	root="$(dirname "$(dirname "$real")")"
	if [ -d "$root/packages" ] && [ -d "$root/node_modules" ]; then
		PI_INSTALL="$root"
		break
	fi
done
PLUGINS_MODS=""
for entry in "$NODE_MODS"/*; do
	[ -L "$entry" ] || continue
	real="$(readlink -f "$entry" 2>/dev/null || true)"
	[ -n "$real" ] || continue
	if [ -n "$PI_INSTALL" ]; then
		case "$real" in
		"$PI_INSTALL"/*) continue ;;
		esac
	fi
	dir="$(dirname "$real")"
	if [ "$(basename "$dir")" = "node_modules" ]; then
		PLUGINS_MODS="$dir"
		break
	fi
done
map_path() {
	local real="$1" mapped=""
	if [ -n "$PI_INSTALL" ]; then
		case "$real" in
		"$PI_INSTALL"/*) mapped="/proof/install/${real#"$PI_INSTALL"/}" ;;
		esac
	fi
	if [ -z "$mapped" ] && [ -n "$PLUGINS_MODS" ]; then
		case "$real" in
		"$PLUGINS_MODS"/*) mapped="/proof/plugins-mods/${real#"$PLUGINS_MODS"/}" ;;
		esac
	fi
	printf '%s' "$mapped"
}
NODE_MODULES_ARGS=()
if [ -n "$PI_INSTALL" ]; then
	cp -al "$PI_INSTALL" "$T/install"
	while IFS= read -r -d '' link; do
		target="$(readlink "$link" || true)"
		mapped="$(map_path "$target")"
		if [ -z "$mapped" ] && [ "$target" = "$NODE_DIR" ]; then mapped="/node"; fi
		[ -n "$mapped" ] || continue
		rm -f "$link"
		ln -s "$mapped" "$link"
	done < <(find "$T/install" -type l -print0)
	mkdir -p "$T/prebuilt-node-modules/@earendil-works"
	for entry in "$NODE_MODS"/* "$NODE_MODS"/.[!.]*; do
		[ -e "$entry" ] || [ -L "$entry" ] || continue
		name="$(basename "$entry")"
		if [ "$name" = "@earendil-works" ]; then continue; fi
		if [ -L "$entry" ]; then
			real="$(readlink -f "$entry" 2>/dev/null || true)"
			mapped=""
			if [ -n "$real" ]; then mapped="$(map_path "$real")"; fi
			if [ -n "$mapped" ]; then
				ln -s "$mapped" "$T/prebuilt-node-modules/$name"
			else
				ln -s "$(readlink "$entry")" "$T/prebuilt-node-modules/$name"
			fi
		elif [ -d "$entry" ]; then
			ln -s "/mods/$name" "$T/prebuilt-node-modules/$name"
		fi
	done
	for entry in "$NODE_MODS/@earendil-works"/*; do
		[ -e "$entry" ] || [ -L "$entry" ] || continue
		name="$(basename "$entry")"
		if [ "$name" = "pi-roam" ] && [ -d "$T/install/apps/roam" ]; then
			ln -s "/proof/install/apps/roam" "$T/prebuilt-node-modules/@earendil-works/$name"
			continue
		fi
		real="$(readlink -f "$entry" 2>/dev/null || true)"
		mapped=""
		if [ -n "$real" ]; then mapped="$(map_path "$real")"; fi
		if [ -n "$mapped" ]; then
			ln -s "$mapped" "$T/prebuilt-node-modules/@earendil-works/$name"
		elif [ -L "$entry" ]; then
			ln -s "$(readlink "$entry")" "$T/prebuilt-node-modules/@earendil-works/$name"
		elif [ -d "$entry" ]; then
			ln -s "/mods/@earendil-works/$name" "$T/prebuilt-node-modules/@earendil-works/$name"
		fi
	done
	NODE_MODULES_ARGS+=(--ro-bind "$T/install" /proof/install)
fi
if [ -n "$PLUGINS_MODS" ]; then
	NODE_MODULES_ARGS+=(--ro-bind "$PLUGINS_MODS" /proof/plugins-mods)
fi

exec /usr/sbin/bwrap --unshare-all --die-with-parent --new-session --clearenv \
	--ro-bind /usr /usr --symlink usr/bin /bin --symlink usr/lib /lib --symlink usr/lib /lib64 --symlink usr/bin /sbin \
	--ro-bind /etc /etc --ro-bind "$HERMES_SRC" "$HERMES_SRC" --ro-bind "$WORK" /work \
	--ro-bind "$NODE_DIR" /node --ro-bind "$NODE_MODS" /mods \
	"${EXTRA[@]}" \
	--proc /proc --dev /dev --tmpfs /tmp --tmpfs /run --bind "$T" /proof \
	"${NODE_MODULES_ARGS[@]}" \
	--setenv HOME /proof --setenv HERMES_HOME /proof/.hermes --setenv PATH /usr/bin \
	--setenv PYTHONDONTWRITEBYTECODE 1 --setenv LANG C.UTF-8 --setenv TERM dumb \
	--setenv HERMES_SRC "$HERMES_SRC" --chdir /proof \
	/usr/bin/bash /work/sandbox/inside.sh

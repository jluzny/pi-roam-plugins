#!/bin/sh
# Fills node_modules: the tools of package.json, then a copy of the installed Pi Roam, so the tests run what the live Pi
# runs (its versions aren't all on npm), and checks out Alerts at dev/alerts.pin into .alerts/ for the tests that need
# it. Run it again after a Pi Roam update.
set -eu
cd "$(dirname "$0")"
install="${PI_ROAM_INSTALL:-$HOME/.local/share/pi/install/current}"
export PATH="$install/node/bin:$PATH"
rm -rf node_modules
npm install --ignore-scripts --no-audit --no-fund
cp -a "$install/node_modules/." node_modules/
# A Pi Roam installed as a global package links its own packages beside it (apps/, packages/), which points nowhere
# here: point each such link at the real folder.
for link in node_modules/@earendil-works/*; do
	[ -L "$link" ] && [ ! -f "$link/package.json" ] || continue
	ln -sfn "$(readlink -f "$install/node_modules/@earendil-works/$(basename "$link")")" "$link"
done
# The copy links its esbuild binary to a place that isn't there from here.
version=$(node -p 'require("./node_modules/esbuild/package.json").version')
rm -rf node_modules/@esbuild/linux-x64
work=$(mktemp -d)
(cd "$work" && npm pack --silent "@esbuild/linux-x64@$version" >/dev/null && tar xzf ./*.tgz)
mv "$work/package" node_modules/@esbuild/linux-x64
rm -rf "$work"
./scripts/alerts.sh

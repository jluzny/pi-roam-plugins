// This folder is also published on its own, as the root of jluzny/pi-roam-alerts: nothing in it may import outside
// it, its links stay inside it, its two manifests and CHANGELOG agree, and Jan Bureš's licence notice stays.
import assert from "node:assert/strict";
import { access, readdir, readFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";

const pluginDir = resolve(fileURLToPath(new URL("../plugin/", import.meta.url)));

async function filesIn(dir: string): Promise<string[]> {
	const out: string[] = [];
	for (const entry of await readdir(dir, { withFileTypes: true })) {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) out.push(...(await filesIn(path)));
		else out.push(path);
	}
	return out;
}

it("imports nothing from outside the plugin folder, apart from Pi Roam's own packages", async () => {
	// What Pi Roam gives every plugin's server, worker and page; anything else must be a file in this folder.
	const platform = /^@earendil-works\/pi-roam(?:\/|$)|^@earendil-works\/elanor-react(?:\/|$)|^react(?:\/|$)|^node:/;
	const outside: string[] = [];
	for (const path of await filesIn(pluginDir)) {
		if (!/\.(?:ts|tsx|css)$/.test(path)) continue;
		const text = await readFile(path, "utf8");
		for (const match of text.matchAll(
			/(?:^|\n)\s*(?:import|export)[^;\n]*?from\s+["']([^"']+)["']|\bimport\s*\(\s*["']([^"']+)["']/g,
		)) {
			const used = match[1] ?? match[2];
			if (used === undefined || platform.test(used)) continue;
			if (!used.startsWith(".")) {
				outside.push(`${relative(pluginDir, path)}: ${used}`);
				continue;
			}
			const target = resolve(dirname(path), used);
			if (relative(pluginDir, target).startsWith("..")) outside.push(`${relative(pluginDir, path)}: ${used}`);
		}
	}
	assert.deepEqual(outside, []);
});

it("links only to files inside the plugin folder from its README and docs", async () => {
	const outside: string[] = [];
	const missing: string[] = [];
	for (const path of await filesIn(pluginDir)) {
		if (!/\.md$/.test(path)) continue;
		const text = await readFile(path, "utf8");
		for (const [, target] of text.matchAll(/\]\(([^)\s]+)\)/g)) {
			if (target === undefined) continue;
			if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith("#")) continue;
			const withoutAnchor = target.split("#")[0] ?? "";
			const file = resolve(dirname(path), withoutAnchor);
			if (relative(pluginDir, file).startsWith("..")) outside.push(`${relative(pluginDir, path)}: ${target}`);
			else await access(file).catch(() => missing.push(`${relative(pluginDir, path)}: ${target}`));
		}
	}
	assert.deepEqual(outside, []);
	assert.deepEqual(missing, []);
});

it("agrees on one version and description in package.json, plugin.json and CHANGELOG.md", async () => {
	const pkg = JSON.parse(await readFile(join(pluginDir, "package.json"), "utf8")) as {
		readonly version: string;
		readonly description: string;
	};
	const manifest = JSON.parse(await readFile(join(pluginDir, "plugin.json"), "utf8")) as {
		readonly name: string;
		readonly version: string;
		readonly description: string;
	};
	assert.equal(pkg.version, manifest.version);
	assert.equal(pkg.description, manifest.description);
	assert.equal(manifest.name, "jluzny.alerts");
	const changelog = await readFile(join(pluginDir, "CHANGELOG.md"), "utf8");
	assert.match(changelog, new RegExp(`^## \\[${pkg.version.replace(/\./g, "\\.")}\\]`, "m"));
});

it("keeps Jan Bureš's licence notice", async () => {
	const license = await readFile(join(pluginDir, "LICENSE"), "utf8");
	assert.match(license, /^MIT License\n\nCopyright \(c\) 2026 Jan Bureš\n/);
});

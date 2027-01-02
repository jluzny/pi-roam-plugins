// This repository is the root of the plugin itself: nothing in the plugin imports outside it, its links stay inside
// it, its two manifests and CHANGELOG agree, Jan Bureš's licence notice stays, and the root package.json carries no
// npm settings or dependencies that Pi's install would look up.
import assert from "node:assert/strict";
import { access, readdir, readFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";

const pluginDir = resolve(fileURLToPath(new URL("../", import.meta.url)));
/** Folders of the repository that are not the plugin Pi loads. */
const notPlugin = new Set(["test", "dev", "scripts", "node_modules", ".git", ".alerts"]);

async function filesIn(dir: string): Promise<string[]> {
	const out: string[] = [];
	for (const entry of await readdir(dir, { withFileTypes: true })) {
		if (notPlugin.has(entry.name)) continue;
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

it("has no dependencies or npm settings in its root package.json", async () => {
	// Pi installs a plugin with `npm install --omit=dev`, and npm still looks every dev dependency up: tools live in
	// dev/package.json and are never in the plugin's root.
	const pkg = JSON.parse(await readFile(join(pluginDir, "package.json"), "utf8")) as Record<string, unknown>;
	for (const key of ["dependencies", "devDependencies", "workspaces"]) {
		assert.equal(key in pkg, false, key);
	}
	await assert.rejects(access(join(pluginDir, ".npmrc")));
	const files = pkg.files;
	assert.ok(Array.isArray(files) && files.length > 0, "files keeps tests and development out of the npm package");
	for (const entry of files) assert.doesNotMatch(String(entry), /^(?:test|dev|scripts)(?:\/|$)/);
});

it("ships its docs, changelog, licence and README with the release", async () => {
	const pkg = JSON.parse(await readFile(join(pluginDir, "package.json"), "utf8")) as { readonly files: string[] };
	for (const entry of ["docs", "README.md", "CHANGELOG.md", "LICENSE"]) assert.ok(pkg.files.includes(entry), entry);
});

it("keeps Jan Bureš's licence notice", async () => {
	const license = await readFile(join(pluginDir, "LICENSE"), "utf8");
	assert.match(license, /^MIT License\n\nCopyright \(c\) 2026 Jan Bureš\n/);
});

// This folder is also published on its own, as the root of jluzny/pi-roam-auto-resume: the copy it keeps of Alerts'
// notice must still be the same contract, nothing in it may import outside it, and its two manifests and CHANGELOG
// agree. Server test: the contracts are built as Pi builds them, so the fingerprints are the real ones.
import assert from "node:assert/strict";
import { access, readdir, readFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { ALERTS_PLUGIN_NAME as alertsName, Notice as alertsNotice } from "../../alerts/plugin/contract.server.ts";
import { ALERTS_PLUGIN_NAME, Notice } from "../plugin/alerts-notice.ts";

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

it("keeps its copy of Alerts' notice contract exactly as Alerts has it", () => {
	assert.equal(ALERTS_PLUGIN_NAME, "jluzny.alerts");
	assert.equal(ALERTS_PLUGIN_NAME, alertsName);
	assert.equal(Notice.name, alertsNotice.name);
	assert.equal(Notice.version, alertsNotice.version);
	// The fingerprint covers the shape and every limit of the contract and of SessionEvent inside it: a changed
	// copy no longer matches Alerts and its calls fail.
	assert.equal(Notice.fingerprint, alertsNotice.fingerprint);
});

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
		readonly version: string;
		readonly description: string;
	};
	assert.equal(pkg.version, manifest.version);
	assert.equal(pkg.description, manifest.description);
	const changelog = await readFile(join(pluginDir, "CHANGELOG.md"), "utf8");
	assert.match(changelog, new RegExp(`^## \\[${pkg.version.replace(/\./g, "\\.")}\\]`, "m"));
});

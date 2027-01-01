// What a full-page test and the demo load in place of the plugin: its page facet alone and the stand-in server.
//
// `webFacetFolder` copies `plugin/` into a fresh temporary folder without the real server facet (`plugin/server.ts` and
// `plugin/server/`); the stand-in (`test/web-standin`) serves the settings kind instead. The
// copy goes with `remove`.

import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

/** The plugin's folder. */
const PLUGIN = fileURLToPath(new URL("../plugin/", import.meta.url));

/** The stand-in server's folder. */
export const STANDIN = fileURLToPath(new URL("./web-standin/", import.meta.url));

/** A fresh copy of the plugin without its server facet, and the way to remove it. */
export async function webFacetFolder(): Promise<{ readonly dir: string; remove(): Promise<void> }> {
	const dir = await mkdtemp(join(tmpdir(), "hermes-bridge-web-"));
	await cp(PLUGIN, dir, {
		recursive: true,
		filter: (source) => {
			const path = relative(PLUGIN, source);
			return path !== "server.ts" && path !== "server" && !path.startsWith("server/");
		},
	});
	return { dir, remove: () => rm(dir, { recursive: true, force: true }) };
}

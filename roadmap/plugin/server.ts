// The project kind on the server: its root (a value per thing, given at make), its roadmap read from the project's
// files, a file's text under the root, and what a project is for one caller (the things layer admits; nothing here
// checks a caller). Nothing here writes to the project.
import { readFile } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { defineFacet, invalid, str } from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import { DEFAULT_ROOT, ProjectKind } from "./contract.ts";
import { readRoadmap } from "./lib/roadmap.ts";
import { roadmapPlugin } from "./plugin.ts";

/** A project's root: the folder it reads, `DEFAULT_ROOT` until a make names one. */
const Root = roadmapPlugin.thingValue(ProjectKind, "root", { version: 1, schema: str(), empty: DEFAULT_ROOT });

/** A refusal's words, as a server sends them. */
const OUTSIDE = { namespace: "jiri.roadmap", key: "outside", params: [] };

/**
 * `path` (relative to `root`, or absolute) when it is the project's `PLAN.md` or a file under its `openspec/`; refused
 * otherwise, so a file's text is never read from outside the two.
 */
function projectFile(root: string, path: string): string {
	const full = resolve(root, path);
	const rel = relative(root, full);
	const plan = rel === "PLAN.md";
	const spec = rel.startsWith(`openspec${sep}`);
	if (!plan && !spec) throw invalid("args", "project: not a file of PLAN.md or openspec/", { message: OUTSIDE });
	return full;
}

export default defineFacet((host) => {
	thingServer(host, ProjectKind, {
		values: [Root],
		implement: ({ thing, self }) => {
			const root = Root.at(self, thing);
			return {
				root: () => root.value,
				roadmap: () => readRoadmap(root.value.value),
				file: ({ path }) => readFile(projectFile(root.value.value, path), "utf8"),
			};
		},
		/** A new project's root: the folder named at make, which must be absolute; the default when none is named. */
		making: async ({ thing, input }, ctx) => {
			const root = input.root ?? DEFAULT_ROOT;
			if (!isAbsolute(root)) throw invalid("args", "project: the root must be an absolute path", {});
			await Root.start(thing, root, ctx);
		},
	});
});

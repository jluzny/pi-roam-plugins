// The project kind (`jiri.roadmap.project`): a read-only view of a project's roadmap and OpenSpec. A thing names the
// project folder it reads (its root, given at make; `DEFAULT_ROOT` until then); its one tick, Read, gives the root, the
// roadmap and a file's text. Nothing here writes to the project. Data only: every facet imports it.
import { editor, method, obj, opt, str, unsafe, viewer } from "@earendil-works/pi-roam/v1";
import type { Roadmap } from "./lib/roadmap.ts";
import { messages } from "./messages.ts";
import { roadmapPlugin } from "./plugin.ts";

/** The folder a new thing reads when it names none: a placeholder, set it to your own project. */
export const DEFAULT_ROOT = "/srv/project";

/** A project's one view (`jiri.roadmap.project`). */
export const ProjectView = roadmapPlugin.view("project");

/** A project to read: its root (state), its roadmap, and a file's text under the root (read-only). */
export const ProjectKind = roadmapPlugin.thing("project", {
	version: 1,
	make: { atLeast: editor },
	input: obj({ root: opt(str()) }),
	state: { root: str() },
	methods: {
		/** The project's roadmap and OpenSpec, read now. */
		roadmap: method(undefined, unsafe<Roadmap>({ type: "object" })),
		/** A file's text: a path under the root's `PLAN.md` or `openspec/`, relative to the root. */
		file: method(obj({ path: str() }), str()),
	},
	ticks: {
		read: { label: messages.message("tickRead"), gives: ["root", "roadmap", "file"], atLeast: viewer },
	},
});

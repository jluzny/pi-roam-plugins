// The plugin's public contract: the app id, and the two remote objects its
// worker and page use (host device identity, and the owner's memory library).
import { arr, int, method, obj, Server, type Static, str } from "@earendil-works/pi-roam/v1";
import { makiMemoryPlugin } from "./plugin.ts";

export const MemoryApp = makiMemoryPlugin.app("app");

export const NoteRow = obj({
	name: str(),
	size: int({ min: 0 }),
	tags: arr(str()),
});
export type NoteRow = Static<typeof NoteRow>;

export const ProjectRow = obj({
	project: str(),
	notes: int({ min: 0 }),
});
export type ProjectRow = Static<typeof ProjectRow>;

export const NotesAnswer = obj({
	notes: arr(NoteRow),
	warnings: arr(str()),
});
export type NotesAnswer = Static<typeof NotesAnswer>;

export const ReadAnswer = obj({
	content: str(),
	tags: arr(str()),
});
export type ReadAnswer = Static<typeof ReadAnswer>;

/** The server's This device identity, for worker calls to refuse other machines. */
export const MemoryHost = makiMemoryPlugin.remote("host", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: { device: str() },
});

/** The owner's view of maki's memory folders on This device. */
export const MemoryLibrary = makiMemoryPlugin.remote("library", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: { projects: arr(ProjectRow) },
	methods: {
		notes: method(obj({ project: str() }), NotesAnswer),
		read: method(obj({ project: str(), path: str() }), ReadAnswer),
		save: method(obj({ project: str(), path: str(), content: str() }), NotesAnswer),
		remove: method(obj({ project: str(), path: str() }), NotesAnswer),
	},
});

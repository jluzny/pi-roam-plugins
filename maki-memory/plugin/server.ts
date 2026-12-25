// The plugin's server facet: This device's identity for session workers, and
// the owner's read/write view of maki's memory folders on This device.

import { join } from "node:path";
import { allow, constant, defineFacet, deny, invalid, type PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { admitOwner, OneThing } from "@earendil-works/pi-roam/v1/server";
import { MemoryHost, MemoryLibrary, type NoteRow, type NotesAnswer, type ProjectRow } from "./contract.ts";
import { MemoryStore, makiStateDir, NodeFs, safeResolve, tagsForFile } from "./memory.ts";

/** The memory directory of project folder `project` under `stateDir`, validated against traversal. */
function projectMemoriesDir(store: MemoryStore, stateDir: string, project: string): string {
	if (
		typeof project !== "string" ||
		project === "" ||
		project === "." ||
		project === ".." ||
		project.includes("/") ||
		project.includes("\\") ||
		project.includes("\0")
	) {
		throw invalid("args", "maki.memory: not a memory project folder");
	}
	const projectsDir = join(stateDir, "projects");
	const entries = store.fs.readdir(projectsDir) ?? [];
	const found = entries.find((entry) => entry.name === project && entry.directory === true);
	if (found === undefined) throw invalid("args", `maki.memory: no memory project '${project}'`);
	return join(projectsDir, project, "memories");
}

function notesOf(store: MemoryStore, dir: string): NotesAnswer {
	const [files, warnings] = store.filesWithTags(dir);
	const notes: NoteRow[] = files.map((f) => ({ name: f.name, size: f.size, tags: f.tags }));
	return { notes, warnings };
}

function projectsOf(store: MemoryStore, stateDir: string): ProjectRow[] {
	const projectsDir = join(stateDir, "projects");
	const entries = (store.fs.readdir(projectsDir) ?? [])
		.filter((entry) => entry.directory === true)
		.map((entry) => entry.name)
		.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
	const rows: ProjectRow[] = [];
	for (const project of entries) {
		const dir = join(projectsDir, project, "memories");
		if (!store.fs.exists(dir)) continue;
		const [files] = store.filesWithTags(dir);
		rows.push({ project, notes: files.length });
	}
	return rows;
}

export default defineFacet((host) => {
	const store = new MemoryStore(new NodeFs());
	host.serve(
		MemoryHost,
		(_params, _principal, _admitted, self) => {
			const device = self.get(OneThing, { kind: ThisDevice.name });
			return { device: self.derive([device.thing], ([id]) => id) };
		},
		{
			admit: (_params, principal: PiRoamPrincipal) =>
				constant(
					principal.kind === "person" || principal.kind === "worker" || principal.kind === "server"
						? allow({})
						: deny("maki.memory: signed in only"),
				),
		},
	);
	host.serve(
		MemoryLibrary,
		(_params, _principal, _admitted) => {
			const stateDir = makiStateDir();
			const projects = stateDir === null ? [] : projectsOf(store, stateDir);
			const requireState = (): string => {
				if (stateDir === null) throw invalid("args", "maki.memory: cannot resolve state dir");
				return stateDir;
			};
			const listNotes = (project: string): NotesAnswer => {
				const state = requireState();
				const dir = projectMemoriesDir(store, state, project);
				return notesOf(store, dir);
			};
			return {
				projects: constant(projects),
				notes: async ({ project }) => listNotes(project),
				read: async ({ project, path }) => {
					const state = requireState();
					const dir = projectMemoriesDir(store, state, project);
					const [filePath, err] = safeResolve(dir, path);
					if (filePath === null) throw invalid("args", `maki.memory: ${err}`);
					const read = store.fs.read(filePath);
					if (!read.ok) throw invalid("args", `maki.memory: read error: ${read.error}`);
					const [tags] = tagsForFile(path, read.content);
					return { content: read.content, tags };
				},
				save: async ({ project, path, content }) => {
					const state = requireState();
					const dir = projectMemoriesDir(store, state, project);
					const [filePath, err] = safeResolve(dir, path);
					if (filePath === null) throw invalid("args", `maki.memory: ${err}`);
					const writeErr = store.fs.write(filePath, content);
					if (writeErr !== null) throw invalid("args", `maki.memory: write error: ${writeErr}`);
					return notesOf(store, dir);
				},
				remove: async ({ project, path }) => {
					const state = requireState();
					const dir = projectMemoriesDir(store, state, project);
					const [filePath, err] = safeResolve(dir, path);
					if (filePath === null) throw invalid("args", `maki.memory: ${err}`);
					if (store.fs.metadata(filePath) === null) {
						throw invalid("args", `maki.memory: '${path}' does not exist`);
					}
					const rmErr = store.fs.rm(filePath);
					if (rmErr !== null) throw invalid("args", `maki.memory: delete error: ${rmErr}`);
					return notesOf(store, dir);
				},
			};
		},
		{ admit: admitOwner },
	);
});

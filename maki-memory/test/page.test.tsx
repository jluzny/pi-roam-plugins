// The Memory app page on page stand-ins: projects, flat and grouped views
// (remembered in storage), sizes and tags, open, edit, save and delete.
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { allow, constant, BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns, type StandIn, standInValue } from "@earendil-works/pi-roam/v1/testing/page";
import { waitFor } from "@testing-library/dom";
import { MemoryLibrary, type NoteRow, type NotesAnswer, type ProjectRow } from "../plugin/contract.ts";
import { encodeFrontmatter, tagsForFile } from "../plugin/memory.ts";
import memoryWeb, { MemoryAppView } from "../plugin/web.tsx";

type FakeProject = { project: string; notes: Map<string, string> };

const PROJECTS_KEY = "pi.page-slot:";

function noteRow(name: string, content: string): NoteRow {
	const [tags] = tagsForFile(name, content);
	return { name, size: Buffer.byteLength(content, "utf8"), tags };
}

function notesAnswer(project: FakeProject): NotesAnswer {
	const notes = [...project.notes.entries()]
		.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
		.map(([name, content]) => noteRow(name, content));
	return { notes, warnings: [] };
}

function formatSize(bytes: number): string {
	return bytes < 1024 ? `${bytes}B` : `${(bytes / 1024).toFixed(1)}K`;
}

function recordName(person: string): string {
	return `${PROJECTS_KEY}${person}:maki.memory.view:`;
}

let page: PageStandIns | undefined;
let projects: FakeProject[];
let projectRows: ReturnType<typeof standInValue<ProjectRow[]>>;
let savedViewCalls: unknown[];

afterEach(() => page?.close(context));

function libraryStandIn(): StandIn {
	const find = (name: string): FakeProject => {
		const found = projects.find((each) => each.project === name);
		if (!found) throw new Error(`no project ${name}`);
		return found;
	};
	const answer = (name: string): NotesAnswer => notesAnswer(find(name));
	return {
		serve: (host) =>
			host.serve(
				MemoryLibrary,
				(_params, _principal, _admitted, self) => ({
					projects: projectRows.watch(self),
					notes: async ({ project }) => answer(project),
					read: async ({ project, path }) => {
						const content = find(project).notes.get(path);
						if (content === undefined) throw new Error(`no note ${path}`);
						const [tags] = tagsForFile(path, content);
						return { content, tags };
					},
					save: async ({ project, path, content }) => {
						savedViewCalls.push({ method: "save", project, path, content });
						find(project).notes.set(path, content);
						return answer(project);
					},
					remove: async ({ project, path }) => {
						savedViewCalls.push({ method: "remove", project, path });
						find(project).notes.delete(path);
						return answer(project);
					},
				}),
				{ admit: () => constant(allow({})) },
			),
	};
}

async function open(options: { storage?: Readonly<Record<string, string>> } = {}): Promise<PageStandIns> {
	page = await pageStandIns(
		{
			serve: [libraryStandIn()],
			facets: [{ name: "maki.memory", facet: memoryWeb }],
			storage: options.storage,
		},
		context,
	);
	page.render(
		<MemoryAppView
			root={null}
			path={[]}
			focus={null}
			route={{ value: undefined, inner: [], go: () => {}, replace: () => {} }}
		/>,
	);
	return page;
}

beforeEach(() => {
	savedViewCalls = [];
	projects = [
		{
			project: "alpha-0123456789abcdef",
			notes: new Map([
				["arch.md", `${encodeFrontmatter(["architecture"])}We use FNV-1a for folder names.`],
				["todo.md", "Buy milk."],
			]),
		},
		{
			project: "beta-fedcba9876543210",
			notes: new Map([["only.md", `${encodeFrontmatter(["beta"])}Beta note.`]]),
		},
	];
	projectRows = standInValue<ProjectRow[]>([
		{ project: "alpha-0123456789abcdef", notes: 2 },
		{ project: "beta-fedcba9876543210", notes: 1 },
	]);
});

describe("the Memory page", () => {
	it("lists projects, opens one in flat view with sizes and tags, and switches to grouped view", async () => {
		const on = await open();
		const projectButton = await on.screen.findByRole("button", {
			name: "alpha-0123456789abcdef",
		});
		assert.ok(on.screen.queryByRole("button", { name: "beta-fedcba9876543210" }));

		await on.user.click(projectButton);
		await waitFor(() =>
			assert.ok(document.querySelector('[data-memory-note="arch.md"]') !== null, "flat notes are drawn"),
		);
		const archContent = projects[0]!.notes.get("arch.md")!;
		const archButton = document.querySelector<HTMLButtonElement>('[data-memory-note="arch.md"]')!;
		const archTexts = [...archButton.parentElement!.querySelectorAll("[data-memory-tags], [data-memory-size]")].map(
			(el) => el.textContent,
		);
		assert.ok(archTexts.includes("architecture"), archTexts.join(" | "));
		assert.ok(archTexts.includes(formatSize(Buffer.byteLength(archContent, "utf8"))));

		await on.user.click(on.screen.getByRole("button", { name: "Grouped" }));
		await waitFor(() =>
			assert.ok(document.querySelector('[data-memory-group="architecture"]') !== null, "grouped view is drawn"),
		);
		assert.ok(document.querySelector('[data-memory-group="todo"]') !== null);
		assert.equal(
			document.querySelector('[data-memory-group="architecture"] [data-memory-group-heading]')?.textContent,
			"architecture (1)",
		);
		assert.equal(
			document.querySelector<HTMLButtonElement>('[data-memory-view="grouped"]')?.getAttribute("aria-pressed"),
			"true",
		);
		await waitFor(() =>
			assert.match(
				(() => {
					const values: string[] = [];
					for (let i = 0; i < globalThis.localStorage.length; i++) {
						const key = globalThis.localStorage.key(i);
						if (key?.startsWith(PROJECTS_KEY)) {
							values.push(globalThis.localStorage.getItem(key) ?? "");
						}
					}
					return values.join("\n");
				})(),
				/"value":"grouped"/,
			),
		);
	});

	it("remembers the grouped view from browser storage", async () => {
		const on = await open({
			storage: {
				[recordName(ids.person("anna"))]: JSON.stringify({
					version: 1,
					lastUse: 1,
					value: "grouped",
				}),
			},
		});
		await on.user.click(await on.screen.findByRole("button", { name: "alpha-0123456789abcdef" }));
		await waitFor(() => assert.ok(document.querySelector('[data-memory-group="architecture"]') !== null));
		assert.equal(
			document.querySelector<HTMLButtonElement>('[data-memory-view="grouped"]')?.getAttribute("aria-pressed"),
			"true",
		);
	});

	it("opens, edits, saves and deletes a note", async () => {
		const on = await open();
		await on.user.click(await on.screen.findByRole("button", { name: "alpha-0123456789abcdef" }));
		await on.user.click(await on.screen.findByRole("button", { name: "arch.md" }));

		const editor = await waitFor(() => {
			const field = document.querySelector<HTMLTextAreaElement>("[data-memory-editor]");
			assert.ok(field !== null);
			return field;
		});
		assert.equal(editor.value, projects[0]!.notes.get("arch.md"));

		const updated = `${encodeFrontmatter(["architecture", "decisions"])}FNV-1a is kept.`;
		await on.user.clear(editor);
		await on.user.type(editor, updated);
		await on.user.click(on.screen.getByRole("button", { name: "Save" }));

		await waitFor(() =>
			assert.equal(
				document.querySelector<HTMLTextAreaElement>("[data-memory-editor]"),
				null,
				"the editor closes after saving",
			),
		);
		assert.deepEqual(savedViewCalls.at(-1), {
			method: "save",
			project: "alpha-0123456789abcdef",
			path: "arch.md",
			content: updated,
		});
		await waitFor(() =>
			assert.ok(document.querySelector('[data-memory-note="arch.md"]') !== null, "the saved note is listed"),
		);

		await on.user.click(document.querySelector<HTMLButtonElement>('[data-memory-note="arch.md"]')!);
		const reopened = await waitFor(() => {
			const field = document.querySelector<HTMLTextAreaElement>("[data-memory-editor]");
			assert.ok(field !== null);
			return field;
		});
		assert.equal(reopened.value, updated);
		await on.user.click(on.screen.getByRole("button", { name: "Delete" }));

		await waitFor(() =>
			assert.equal(document.querySelector('[data-memory-note="arch.md"]'), null, "the deleted note leaves the list"),
		);
		assert.deepEqual(savedViewCalls.at(-1), {
			method: "remove",
			project: "alpha-0123456789abcdef",
			path: "arch.md",
		});
		assert.equal(document.querySelectorAll("[data-memory-note]").length, 1);
		assert.deepEqual(on.errors, []);
	});
});

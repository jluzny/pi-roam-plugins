// The project's view on page stand-ins (`/v1/testing/page`): the page draws the roadmap of the project at its address
// through the real page host (the things plugin's `PageView`, the kind's page facet): Plan, Changes,
// Specs, Archive; a row opens its page with rendered Markdown. Run with
// `node --import @earendil-works/pi-roam/v1/testing/page --test ./test/project-view.test.tsx`.
import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns, standIn, standInValue } from "@earendil-works/pi-roam/v1/testing/page";
import { PageView, usePageView } from "@earendil-works/pi-roam/v1/web";
import { DEFAULT_ROOT, ProjectKind, ProjectView } from "../plugin/contract.ts";
import type { Roadmap } from "../plugin/lib/roadmap.ts";
import projectWeb from "../plugin/web.tsx";

const pi = ids.workspace("pi");
const project = ids.thing("p1", ProjectKind);

const ROADMAP: Roadmap = {
	root: DEFAULT_ROOT,
	plan: {
		found: true,
		markdown: "# Plan",
		milestones: [
			{
				title: "M1 Ground",
				tasks: [{ id: "A1", title: "First task", status: "open", line: 3, links: [] }],
			},
		],
	},
	changes: [
		{
			name: "a1-first",
			archived: false,
			files: ["openspec/changes/a1-first/proposal.md"],
			tasks: { done: 1, total: 2 },
			deltaSpecs: [],
		},
		{
			name: "2025-01-01-old",
			archived: true,
			files: ["openspec/changes/archive/2025-01-01-old/proposal.md"],
			tasks: null,
			deltaSpecs: [],
		},
	],
	specs: [{ name: "cap", path: "openspec/specs/cap/spec.md" }],
};

const FILES: Record<string, string> = {
	"openspec/changes/a1-first/proposal.md": "# Proposal of a1\n",
};

/** The page: what its address shows, drawn by the page host (as the chrome's frame draws it). */
function Page() {
	return <PageView current page={usePageView()} />;
}

let page: PageStandIns;
beforeEach(async () => {
	const root = standInValue<string>(DEFAULT_ROOT);
	page = await pageStandIns(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				things: [{ thing: project, kind: ProjectKind.name, name: "Demo", ticks: ["read"] }],
			},
			// The project's server, as the test plays it: its root, its roadmap, and a file's text.
			serve: [
				standIn(ProjectKind, ({ self }) => ({
					root: () => root.watch(self),
					roadmap: async () => ROADMAP,
					file: async ({ path }: { path: string }) => FILES[path] ?? "",
				})),
			],
			builtIns: ["things", "transcript", "mentions", "preferences"],
			facets: [{ name: "jiri.roadmap", facet: projectWeb }],
			address: `/w/${pi}/t/${project}?view=${ProjectView}`,
		},
		context,
	);
	page.render(<Page />);
});
afterEach(() => page.close(context));

const click = async (name: RegExp) => page.user.click(await page.screen.findByRole("button", { name }));

it("opens a milestone, then a task, and goes back", async () => {
	await click(/M1 Ground/);
	await click(/A1/);
	await page.screen.findByText(/A1 · Open/);
	await click(/Back/);
	await click(/Back/);
	await page.screen.findByRole("button", { name: /M1 Ground/ });
	assert.deepEqual(page.errors, []);
});

it("shows a change's file rendered, and the archive and specs in their sections", async () => {
	await click(/^Changes$/);
	await click(/a1-first/);
	await page.screen.findByRole("heading", { name: "Proposal of a1" });
	await click(/^Archive$/);
	await page.screen.findByRole("button", { name: /2025-01-01-old/ });
	await click(/^Specs$/);
	await page.screen.findByRole("button", { name: /cap/ });
	assert.deepEqual(page.errors, []);
});

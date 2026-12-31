// Links inside a project's Markdown: where they resolve in the view (or to another file), how they are drawn and
// followed, and the trail back through the pages shown.

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import type { PageStandIns } from "@earendil-works/pi-roam/v1/testing/page";
import { waitFor } from "@testing-library/dom";
import { createElement, useRef, useState } from "react";
import type { Methods } from "../change-view.tsx";
import type { Archived, Change, Project } from "../contract.ts";
import { resolveLink } from "../link-target.ts";
import type { SpotValue } from "../spot.ts";
import { useTrail } from "../trail.ts";

// The page's own register first (it makes the DOM and the .tsx loader before React DOM loads), as page tests do.
const { pageStandIns } = await import("@earendil-works/pi-roam/v1/testing/page");
const { LinkScope, LinkedMarkdown } = await import("../links.tsx");
type LinkScopeProps = import("../links.tsx").LinkScopeProps;
const { ChangeView } = await import("../change-view.tsx");

const ROOT = "/work/demo";

function change(name: string, root = ROOT): Change {
	return {
		name,
		path: `${root}/openspec/changes/${name}`,
		root,
		worktree: "",
		artifacts: [],
		done: 0,
		total: 0,
		modified: 0,
		stamp: "s1",
		own: false,
	};
}

function archived(id: string, name: string, root = ROOT): Archived {
	return {
		id,
		name,
		date: "",
		path: `${root}/openspec/changes/archive/${id}`,
		artifacts: [],
		done: 0,
		total: 0,
		stamp: "s1",
	};
}

function project(over: Partial<Project> = {}): Project {
	return {
		kind: "ready",
		name: "Demo",
		root: ROOT,
		main: ROOT,
		store: "",
		worktrees: 1,
		commands: false,
		changes: [change("add-auth"), change("from-worktree", "/work/tree")],
		archived: [archived("2026-01-02-old-work", "old-work")],
		specs: [{ name: "user-auth", path: `${ROOT}/openspec/specs/user-auth/spec.md`, stamp: "s1" }],
		live: true,
		...over,
	};
}

const PROPOSAL = `${ROOT}/openspec/changes/add-auth/proposal.md`;

describe("resolveLink", () => {
	it("opens a spec and a change at its tab, in the list the project holds it in", () => {
		const demo = project();
		assert.deepEqual(resolveLink("../../specs/user-auth/spec.md", PROPOSAL, demo), {
			kind: "spot",
			spot: { list: "specs", item: "user-auth" },
		});
		assert.deepEqual(resolveLink("openspec/specs/user-auth/", PROPOSAL, demo), {
			kind: "spot",
			spot: { list: "specs", item: "user-auth" },
		});
		assert.deepEqual(resolveLink("openspec/changes/add-auth/tasks.md", PROPOSAL, demo), {
			kind: "spot",
			spot: { list: "active", item: "add-auth", part: "tasks" },
		});
		assert.deepEqual(resolveLink("./design.md", PROPOSAL, demo), {
			kind: "spot",
			spot: { list: "active", item: "add-auth", part: "design" },
		});
		assert.deepEqual(resolveLink("openspec/changes/add-auth/specs/auth/spec.md", PROPOSAL, demo), {
			kind: "spot",
			spot: { list: "active", item: "add-auth", part: "specs" },
		});
		assert.deepEqual(resolveLink("openspec/changes/add-auth/", PROPOSAL, demo), {
			kind: "spot",
			spot: { list: "active", item: "add-auth" },
		});
		assert.deepEqual(resolveLink("./proposal.md#goals", PROPOSAL, demo), {
			kind: "spot",
			spot: { list: "active", item: "add-auth", part: "proposal" },
		});
	});

	it("finds an archived change by its archive folder or by its name", () => {
		const demo = project();
		const fromPlan = `${ROOT}/PLAN.md`;
		assert.deepEqual(resolveLink("openspec/changes/archive/2026-01-02-old-work/", fromPlan, demo), {
			kind: "spot",
			spot: { list: "archived", item: "2026-01-02-old-work" },
		});
		assert.deepEqual(resolveLink("openspec/changes/archive/2026-01-02-old-work/design.md", fromPlan, demo), {
			kind: "spot",
			spot: { list: "archived", item: "2026-01-02-old-work", part: "design" },
		});
		assert.deepEqual(resolveLink("openspec/changes/old-work/proposal.md", fromPlan, demo), {
			kind: "spot",
			spot: { list: "archived", item: "2026-01-02-old-work", part: "proposal" },
		});
		// A change the project no longer has still goes to the list its path names.
		assert.deepEqual(resolveLink("openspec/changes/gone/proposal.md", fromPlan, demo), {
			kind: "spot",
			spot: { list: "active", item: "gone", part: "proposal" },
		});
		assert.deepEqual(resolveLink("openspec/changes/archive/2025-01-01-older/", fromPlan, demo), {
			kind: "spot",
			spot: { list: "archived", item: "2025-01-01-older" },
		});
	});

	it("opens PLAN.md at the plan, however it is written", () => {
		const demo = project();
		for (const href of ["PLAN.md", "../../../PLAN.md", "/PLAN.md", "PLAN.md#status"]) {
			assert.deepEqual(
				resolveLink(href, PROPOSAL, demo),
				{ kind: "spot", spot: { list: "plan", item: "PLAN.md" } },
				href,
			);
		}
	});

	it("gives another file as an absolute path in the document's checkout", () => {
		const demo = project();
		assert.deepEqual(resolveLink("./notes.md", PROPOSAL, demo), {
			kind: "file",
			path: `${ROOT}/openspec/changes/add-auth/notes.md`,
		});
		assert.deepEqual(resolveLink("docs/architecture.md", PROPOSAL, demo), {
			kind: "file",
			path: `${ROOT}/openspec/changes/add-auth/docs/architecture.md`,
		});
		const inWorktree = "/work/tree/openspec/changes/from-worktree/design.md";
		assert.deepEqual(resolveLink("./research.md", inWorktree, demo), {
			kind: "file",
			path: "/work/tree/openspec/changes/from-worktree/research.md",
		});
		// A checkout the project has not read is still named by its openspec folder.
		const elsewhere = "/work/other/openspec/changes/side/proposal.md";
		assert.deepEqual(resolveLink("./notes.md", elsewhere, demo), {
			kind: "file",
			path: "/work/other/openspec/changes/side/notes.md",
		});
	});

	it("treats only openspec/ and PLAN.md as root-relative, and decodes local hrefs", () => {
		const demo = project();
		assert.deepEqual(resolveLink("docs/architecture.md", `${ROOT}/PLAN.md`, demo), {
			kind: "file",
			path: `${ROOT}/docs/architecture.md`,
		});
		assert.deepEqual(resolveLink("README.md", `${ROOT}/PLAN.md`, demo), {
			kind: "file",
			path: `${ROOT}/README.md`,
		});
		assert.deepEqual(resolveLink("README.md", PROPOSAL, demo), {
			kind: "file",
			path: `${ROOT}/openspec/changes/add-auth/README.md`,
		});
		assert.deepEqual(resolveLink("openspec/specs/a/b/spec.md", PROPOSAL, demo), {
			kind: "spot",
			spot: { list: "specs", item: "a/b" },
		});
		assert.deepEqual(resolveLink("./notes%20one.md", PROPOSAL, demo), {
			kind: "file",
			path: `${ROOT}/openspec/changes/add-auth/notes one.md`,
		});
		assert.deepEqual(resolveLink("./bad%ZZ.md", PROPOSAL, demo), {
			kind: "file",
			path: `${ROOT}/openspec/changes/add-auth/bad%ZZ.md`,
		});
	});

	it("leaves web addresses, anchors and other schemes without a place here", () => {
		const demo = project();
		for (const href of ["https://example.com/a", "mailto:someone@example.com", "#section", ""]) {
			assert.equal(resolveLink(href, PROPOSAL, demo), undefined, href);
		}
	});
});

let page: PageStandIns | undefined;

afterEach(() => page?.close(context));

async function open(): Promise<PageStandIns> {
	page = await pageStandIns({}, context);
	return page;
}

describe("LinkedMarkdown", () => {
	it("draws links the view can follow as buttons, web links as links, and the rest as text", async () => {
		const on = await open();
		const went: SpotValue[] = [];
		const files: string[] = [];
		on.render(
			createElement(
				LinkScope,
				{
					project: project(),
					go: (spot: SpotValue) => went.push(spot),
					onFile: (path: string) => files.push(path),
				} as unknown as LinkScopeProps,
				createElement(LinkedMarkdown, {
					from: PROPOSAL,
					text: [
						"See [auth](../../specs/user-auth/spec.md), [tasks](./tasks.md), [plan](../../../PLAN.md),",
						"[notes](./notes.md), [web](https://example.com/x) and [top](#top).",
					].join("\n"),
				}),
			),
		);
		await on.user.click(await on.screen.findByRole("button", { name: "auth" }));
		await on.user.click(on.screen.getByRole("button", { name: "tasks" }));
		await on.user.click(on.screen.getByRole("button", { name: "plan" }));
		await on.user.click(on.screen.getByRole("button", { name: "notes" }));
		assert.deepEqual(went, [
			{ list: "specs", item: "user-auth" },
			{ list: "active", item: "add-auth", part: "tasks" },
			{ list: "plan", item: "PLAN.md" },
		]);
		assert.deepEqual(files, [`${ROOT}/openspec/changes/add-auth/notes.md`]);
		const web = on.screen.getByRole("link", { name: "web" });
		assert.equal(web.getAttribute("href"), "https://example.com/x");
		assert.equal(on.screen.queryByRole("button", { name: "top" }), null);
		assert.match(document.body.textContent ?? "", /and top\./);
	});

	it("keeps a file link plain text where nothing can open a file", async () => {
		const on = await open();
		on.render(
			createElement(
				LinkScope,
				{ project: project(), go: () => {} } as unknown as LinkScopeProps,
				createElement(LinkedMarkdown, {
					from: PROPOSAL,
					text: "See [notes](./notes.md) and [auth](../../specs/user-auth/spec.md).",
				}),
			),
		);
		const auth = await on.screen.findByRole("button", { name: "auth" });
		assert.ok(auth);
		assert.equal(on.screen.queryByRole("button", { name: "notes" }), null);
		assert.match(document.body.textContent ?? "", /See notes and/);
	});

	it("keeps every local link plain text outside a LinkScope", async () => {
		const on = await open();
		on.render(
			createElement(LinkedMarkdown, {
				from: PROPOSAL,
				text: "See [auth](../../specs/user-auth/spec.md) and [web](https://example.com/y).",
			}),
		);
		const web = await on.screen.findByRole("link", { name: "web" });
		assert.equal(web.getAttribute("href"), "https://example.com/y");
		assert.equal(on.screen.queryByRole("button", { name: "auth" }), null);
		assert.match(document.body.textContent ?? "", /See auth and/);
	});

	it("shows task boxes as the text writes them", async () => {
		const on = await open();
		on.render(
			createElement(LinkedMarkdown, {
				from: PROPOSAL,
				text: "- [x] done\n- [ ] open",
			}),
		);
		const boxes = await on.screen.findAllByRole("checkbox");
		assert.deepEqual(
			boxes.map((box) => box.getAttribute("aria-checked")),
			["true", "false"],
		);
	});
});

/** A page driven by `useTrail`: its spot on screen, and buttons that go and go back through the trail. */
function TrailHarness({
	initial,
	went,
}: {
	readonly initial: SpotValue;
	readonly went: (spot: SpotValue | undefined) => void;
}) {
	const [spot, setSpot] = useState(initial);
	const root = useRef<HTMLDivElement>(null);
	const trail = useTrail(
		spot,
		(next) => {
			went(next);
			setSpot(next ?? { list: initial.list });
		},
		root,
	);
	const label = `${spot.list}:${spot.item ?? ""}:${spot.part ?? ""}`;
	return createElement(
		"div",
		{ "data-scroller": "", style: { overflowY: "auto" } },
		createElement(
			"div",
			{ ref: root },
			createElement("p", { "data-spot": label }, label),
			createElement(
				"button",
				{ "data-go": "one", onClick: () => trail.go({ list: "active", item: "one" }), type: "button" },
				"one",
			),
			createElement(
				"button",
				{
					"data-go": "tasks",
					onClick: () => trail.go({ list: "active", item: "one", part: "tasks" }),
					type: "button",
				},
				"tasks",
			),
			createElement("button", { "data-go": "same", onClick: () => trail.go(spot), type: "button" }, "same"),
			createElement(
				"button",
				{
					"data-replace": "tasks",
					onClick: () => trail.replace({ list: "active", item: "one", part: "tasks" }),
					type: "button",
				},
				"replace",
			),
			createElement(
				"button",
				{ "data-jump": "specs", onClick: () => setSpot({ list: "specs", item: "two" }), type: "button" },
				"jump",
			),
			createElement("button", { "data-back": "", onClick: trail.back, type: "button" }, "back"),
		),
	);
}

const scroller = () => document.querySelector<HTMLElement>("[data-scroller]")!;
const shownSpot = () => document.querySelector("[data-spot]")?.getAttribute("data-spot");

describe("ChangeView's files", () => {
	it("draws a file's links and strips its comments, keeps task boxes as written, and copies the raw text", async () => {
		const on = await open();
		const folder = `${ROOT}/openspec/changes/archive/2026-01-02-old-work`;
		const texts: Record<string, string> = {
			[`${folder}/proposal.md`]: [
				"# Proposal",
				"",
				"<!-- a note to the writer -->",
				"",
				"See [auth](../../../specs/user-auth/spec.md) and [web](https://example.com/x).",
			].join("\n"),
			[`${folder}/tasks.md`]: [
				"# Tasks",
				"",
				"<!-- another note -->",
				"",
				"## 1. Auth",
				"- [x] first",
				"- [ ] second",
			].join("\n"),
		};
		const methods = {
			files: async () => ["proposal.md", "tasks.md"],
			text: async ({ path }: { path: string }) => ({ kind: "text", text: texts[path] ?? "" }),
		} as unknown as Methods;
		const old = archived("2026-01-02-old-work", "old-work");
		old.artifacts = [
			{ id: "proposal", output: "proposal.md", state: "done" },
			{ id: "tasks", output: "tasks.md", state: "done" },
		];
		const went: SpotValue[] = [];
		const draw = (part: string) =>
			on.render(
				createElement(
					LinkScope,
					{ project: project(), go: (spot: SpotValue) => went.push(spot) } as unknown as LinkScopeProps,
					createElement(ChangeView, {
						change: old,
						methods,
						part,
						onPart: () => {},
						onBack: () => {},
					}),
				),
			);
		draw("proposal");
		const auth = await on.screen.findByRole("button", { name: "auth" });
		await on.user.click(auth);
		assert.deepEqual(went, [{ list: "specs", item: "user-auth" }]);
		assert.equal(on.screen.getByRole("link", { name: "web" }).getAttribute("href"), "https://example.com/x");
		assert.match(document.body.textContent ?? "", /See auth and web\./);
		assert.ok(!(document.body.textContent ?? "").includes("a note to the writer"));
		assert.ok(!(document.body.textContent ?? "").includes("# Proposal"));
		assert.ok(document.querySelector("[data-openspec-copy]") !== null);

		draw("tasks");
		await waitFor(() => assert.ok(document.querySelector('[data-openspec-group="1. Auth"]') !== null));
		const boxes = [...document.querySelectorAll('[role="checkbox"]')];
		assert.deepEqual(
			boxes.map((box) => box.getAttribute("aria-checked")),
			["true", "false"],
		);
		const shown = document.body.textContent ?? "";
		assert.ok(!shown.includes("another note"));
		assert.ok(!shown.includes("# Tasks"));
		assert.ok(document.querySelector(`[data-openspec-file="${folder}/tasks.md"]`) !== null);
		assert.ok(document.querySelector("[data-openspec-copy]") !== null);
	});
});

describe("useTrail", () => {
	it("returns through the pages shown, each at the scroll it was left at", async () => {
		const on = await open();
		on.render(createElement(TrailHarness, { initial: { list: "active" }, went: () => {} }));
		await on.screen.findByText("active::", { selector: "[data-spot]" });
		scroller().scrollTop = 40;
		await on.user.click(document.querySelector('[data-go="one"]')!);
		assert.equal(shownSpot(), "active:one:");
		scroller().scrollTop = 90;
		await on.user.click(document.querySelector('[data-go="tasks"]')!);
		assert.equal(shownSpot(), "active:one:tasks");
		await on.user.click(document.querySelector("[data-back]")!);
		assert.equal(shownSpot(), "active:one:");
		assert.equal(scroller().scrollTop, 90);
		await on.user.click(document.querySelector("[data-back]")!);
		assert.equal(shownSpot(), "active::");
		assert.equal(scroller().scrollTop, 40);
	});

	it("goes to the list when there is no page to return to, and remembers nothing for the page already shown", async () => {
		const on = await open();
		const went: (SpotValue | undefined)[] = [];
		on.render(
			createElement(TrailHarness, {
				initial: { list: "specs", item: "user-auth" },
				went: (spot) => went.push(spot),
			}),
		);
		await on.screen.findByText("specs:user-auth:", { selector: "[data-spot]" });
		await on.user.click(document.querySelector("[data-back]")!);
		assert.deepEqual(went, [{ list: "specs" }]);
		assert.equal(shownSpot(), "specs::");
		await on.user.click(document.querySelector('[data-go="one"]')!);
		assert.equal(shownSpot(), "active:one:");
		const count = went.length;
		await on.user.click(document.querySelector('[data-go="same"]')!);
		assert.equal(went.length, count);
		await on.user.click(document.querySelector("[data-back]")!);
		assert.equal(shownSpot(), "specs::");
	});

	it("replaces a spot without a way back, and drops the trail when the spot moves outside it", async () => {
		const on = await open();
		on.render(createElement(TrailHarness, { initial: { list: "active" }, went: () => {} }));
		await on.screen.findByText("active::", { selector: "[data-spot]" });
		await on.user.click(document.querySelector('[data-go="one"]')!);
		assert.equal(shownSpot(), "active:one:");
		await on.user.click(document.querySelector('[data-replace="tasks"]')!);
		assert.equal(shownSpot(), "active:one:tasks");
		await on.user.click(document.querySelector("[data-back]")!);
		assert.equal(shownSpot(), "active::");

		await on.user.click(document.querySelector('[data-go="one"]')!);
		await on.user.click(document.querySelector('[data-go="tasks"]')!);
		assert.equal(shownSpot(), "active:one:tasks");
		await on.user.click(document.querySelector('[data-jump="specs"]')!);
		assert.equal(shownSpot(), "specs:two:");
		await on.user.click(document.querySelector("[data-back]")!);
		assert.equal(shownSpot(), "specs::");
	});

	it("puts the scroll back once a page that loads short grows tall enough to hold it", async () => {
		const on = await open();
		on.render(createElement(TrailHarness, { initial: { list: "active" }, went: () => {} }));
		await on.screen.findByText("active::", { selector: "[data-spot]" });
		scroller().scrollTop = 75;
		await on.user.click(document.querySelector('[data-go="one"]')!);
		const box = scroller();
		let top = 0;
		let most = 0;
		Object.defineProperty(box, "scrollTop", {
			configurable: true,
			get: () => top,
			set: (value: number) => {
				top = Math.min(value, most);
			},
		});
		await on.user.click(document.querySelector("[data-back]")!);
		assert.equal(shownSpot(), "active::");
		assert.equal(top, 0);
		most = 400;
		await waitFor(() => assert.equal(top, 75));
	});
});

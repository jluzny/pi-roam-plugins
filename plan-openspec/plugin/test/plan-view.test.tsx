// The Plan section and a project's view on page stand-ins: the Plan segment and index, a milestone, a task, the raw
// PLAN.md, a spec page, the strips a change page carries, and the trail back through them.
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import type { PageStandIns } from "@earendil-works/pi-roam/v1/testing/page";
import { waitFor } from "@testing-library/dom";
import { type ReactNode, useState } from "react";
import type { Methods } from "../change-view.tsx";
import type { Archived, Change, Project, Spec } from "../contract.ts";
import { type SpotValue, spotRoute } from "../spot.ts";

const { pageStandIns } = await import("@earendil-works/pi-roam/v1/testing/page");
const { componentOf, ErrorLine } = await import("@earendil-works/pi-roam/v1/web");
const { ProjectView } = await import("../project-view.tsx");

function FakeErrorLine({ text }: { readonly text?: string | undefined }): ReactNode {
	return text === undefined ? null : (
		<p data-error-line="" role="alert">
			{text}
		</p>
	);
}

const ROOT = "/work/demo";
const PLAN_PATH = `${ROOT}/PLAN.md`;

const PLAN_TEXT = `# PLAN — Demo

## Milestones
- **P1 — First phase.** Build the base ([base](openspec/specs/base/spec.md)).
- **P2 — Second phase.** Ship it ([ship](openspec/specs/ship/spec.md)).

**P1 tasks**
- **P1-A1** First task [base](openspec/specs/base/spec.md)
- **P1-A2** Second task after P1-A1 [base](openspec/specs/base/spec.md) [other](openspec/changes/other-change/)
- **P1-A3** Legacy task replaced by P1-A1 and installs with P1-A2 [old](openspec/changes/archive/2026-02-01-old-work/)

**P2 tasks**
- **P2-B1** Wait for first task. needs P1-A1 [ship](openspec/specs/ship/spec.md)

## Status
| Milestone | State |
|---|---|
| P1 | Done 2026-01-01: wrapped up |
| P2 | Open |

## Open work
| Next step by | Work |
|---|---|
| Ada | P2-B1 needs P1-A1 [p2-b1-ship](openspec/changes/p2-b1-ship/) |
| Open-work folders | P2-B1 [p2-b1-ship](openspec/changes/p2-b1-ship/); P1-A2 [p1-a2-other](openspec/changes/p1-a2-other/) |
`;

const BASE_SPEC = `# base

## Purpose
Keeps things steady, see [ship](../ship/spec.md).
Owns: the base

## Requirements

### Requirement: Steady
The system SHALL stay steady.

#### Scenario: Still
- **WHEN** left alone
- **THEN** it stays

### Requirement: Linked
See [ship](../ship/spec.md).
`;

const SHIP_SPEC = `# ship

## Purpose
Ships the result.

## Requirements

### Requirement: Ships
It SHALL ship.
`;

function change(name: string, done: number, total: number): Change {
	return {
		name,
		path: `${ROOT}/openspec/changes/${name}`,
		root: ROOT,
		worktree: "",
		artifacts: name === "p2-b1-ship" ? [{ id: "proposal", output: "proposal.md", state: "done" }] : [],
		done,
		total,
		modified: 0,
		stamp: "c1",
		own: false,
	};
}

function archived(id: string, name: string, done: number, total: number): Archived {
	return {
		id,
		name,
		date: "2026-02-01",
		path: `${ROOT}/openspec/changes/archive/${id}`,
		artifacts: [],
		done,
		total,
		stamp: "a1",
	};
}

function spec(name: string): Spec {
	return { name, path: `${ROOT}/openspec/specs/${name}/spec.md`, stamp: "s1" };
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
		changes: [change("p2-b1-ship", 1, 3), change("p1-a2-other", 2, 2), change("other-change", 0, 2)],
		archived: [archived("2026-02-01-old-work", "old-work", 0, 3)],
		specs: [spec("base"), spec("ship")],
		live: true,
		plan: { path: PLAN_PATH, stamp: "p1" },
		...over,
	};
}

const TEXTS: Record<string, string> = {
	[PLAN_PATH]: PLAN_TEXT,
	[`${ROOT}/openspec/specs/base/spec.md`]: BASE_SPEC,
	[`${ROOT}/openspec/specs/ship/spec.md`]: SHIP_SPEC,
	[`${ROOT}/openspec/changes/p2-b1-ship/proposal.md`]: "# The proposal\n\nSome words.\n",
};

function methodsFor(texts: Readonly<Record<string, string>> = TEXTS): Methods {
	return {
		refresh: async () => null,
		files: async () => ["proposal.md"],
		text: async ({ path }: { path: string }) => ({ kind: "text", text: texts[path] ?? "" }),
		check: async () => ({ valid: true, issues: [] }),
		commands: async () => false,
	} as unknown as Methods;
}

const methods = methodsFor();

let page: PageStandIns | undefined;

afterEach(() => {
	page?.close(context);
	page = undefined;
});

async function open(): Promise<PageStandIns> {
	page = await pageStandIns({ components: [componentOf(ErrorLine, FakeErrorLine)] }, context);
	return page;
}

function Harness({
	project: shown,
	initial,
	went,
	methods: reader = methods,
}: {
	readonly project: Project;
	readonly initial: SpotValue | undefined;
	readonly went: (spot: SpotValue | undefined) => void;
	readonly methods?: Methods;
}) {
	const [spot, setSpot] = useState<SpotValue | undefined>(initial);
	return (
		<div style={{ overflowY: "auto" }}>
			<ProjectView
				folder={ROOT}
				go={(next) => {
					went(next);
					setSpot(next);
				}}
				methods={reader}
				onAction={async () => {}}
				onNew={async () => {}}
				read={shown}
				spot={spot}
			/>
		</div>
	);
}

const click = async (on: PageStandIns, selector: string) => {
	const element = await waitFor(() => {
		const found = document.querySelector<HTMLElement>(selector);
		assert.ok(found, `missing ${selector}`);
		return found;
	});
	await on.user.click(element);
};

const text = () => document.body.textContent ?? "";

describe("project view: plan", () => {
	it("shows a Plan segment before Active only with a PLAN.md", async () => {
		const on = await open();
		on.render(<Harness initial={{ list: "active" }} project={project()} went={() => {}} />);
		await waitFor(() => assert.ok(document.querySelector("[data-openspec-list]")));
		assert.deepEqual(
			[...document.querySelectorAll("[data-openspec-list]")].map((item) => item.getAttribute("data-openspec-list")),
			["plan", "active", "archived", "specs"],
		);
		on.render(<Harness initial={{ list: "active" }} project={project({ plan: undefined })} went={() => {}} />);
		await waitFor(() =>
			assert.deepEqual(
				[...document.querySelectorAll("[data-openspec-list]")].map((item) =>
					item.getAttribute("data-openspec-list"),
				),
				["active", "archived", "specs"],
			),
		);
	});

	it("shows the index, the raw file and the trail back", async () => {
		const on = await open();
		const went: (SpotValue | undefined)[] = [];
		on.render(<Harness initial={{ list: "active" }} project={project()} went={(spot) => went.push(spot)} />);
		await click(on, '[data-openspec-list="plan"]');
		await waitFor(() => assert.ok(document.querySelector("[data-openspec-plan-progress]")));
		assert.equal(
			document.querySelector("[data-openspec-plan-progress]")?.getAttribute("data-openspec-plan-progress"),
			"1/3",
		);
		assert.ok(document.querySelector('[data-openspec-wait="P2-B1>P1-A1"]'));
		assert.ok(document.querySelector('[data-openspec-wait="P1-A2>P1-A1"]'));
		assert.match(
			document.querySelector('[data-openspec-wait="P2-B1>P1-A1"]')?.textContent ?? "",
			/P2-B1.*waits for.*P1-A1/,
		);
		assert.ok(document.querySelector('[data-openspec-open-work="Open-work folders"]'));
		assert.ok(document.querySelector('[data-openspec-open-work="Ada"]'));
		const p1 = document.querySelector('[data-openspec-milestone="P1"]');
		const p2 = document.querySelector('[data-openspec-milestone="P2"]');
		assert.ok(p1 && p2);
		assert.ok(document.querySelector('[data-openspec-milestone-progress="done"]'));
		assert.match(p1.textContent ?? "", /Done/);
		assert.match(p1.textContent ?? "", /done/);
		assert.match(p2.textContent ?? "", /Open/);
		assert.match(p2.textContent ?? "", /1\/3/);
		assert.deepEqual(went, [{ list: "plan" }]);
		await click(on, "[data-openspec-plan-raw-link]");
		await waitFor(() => assert.ok(document.querySelector("[data-openspec-plan-raw]")));
		assert.match(text(), /PLAN — Demo/);
		await click(on, "[data-openspec-back]");
		await waitFor(() => assert.ok(document.querySelector("[data-openspec-plan-progress]")));
	});

	it("shows a short custom state as a pill but not a long Status paragraph", async () => {
		const on = await open();
		const statusPlan = `# PLAN — Statuses

## Milestones
- **P1 — Long status.**
- **P2 — Short status.**
- **P3 — Standard state.**

## Status

| Milestone | State |
|---|---|
| P1 | Closed for docks (archived; old ships) and lamps (waiting) |
| P2 | Blocked. |
| P3 | Done: wrapped up. |
`;
		on.render(
			<Harness
				initial={{ list: "plan" }}
				methods={methodsFor({ ...TEXTS, [PLAN_PATH]: statusPlan })}
				project={project()}
				went={() => {}}
			/>,
		);
		await waitFor(() => assert.ok(document.querySelector('[data-openspec-milestone="P1"]')));
		const row = (id: string) => document.querySelector(`[data-openspec-milestone="${id}"]`);
		assert.equal(row("P1")?.querySelector("[data-openspec-milestone-state]"), null, "a long paragraph has no pill");
		assert.equal(row("P2")?.querySelector("[data-openspec-milestone-state]")?.textContent, "Blocked");
		assert.equal(row("P3")?.querySelector("[data-openspec-milestone-state]")?.textContent, "Done");
		assert.match(
			document.querySelector("[data-openspec-plan-warnings]")?.textContent ?? "",
			/Status state should start with Done, Open or Not started/,
		);
		await click(on, '[data-openspec-milestone="P1"]');
		await waitFor(() => assert.ok(document.querySelector('[data-openspec-milestone-page="P1"]')));
		assert.equal(document.querySelector('[data-openspec-milestone-page="P1"] [data-openspec-milestone-state]'), null);
		assert.equal(
			document.querySelector("[data-openspec-status-text]")?.textContent,
			"Closed for docks (archived; old ships) and lamps (waiting)",
		);
	});

	it("opens a milestone, a task with its dependencies and citations, and opens cited specs", async () => {
		const on = await open();
		on.render(<Harness initial={{ list: "plan" }} project={project()} went={() => {}} />);
		await waitFor(() => assert.ok(document.querySelector('[data-openspec-milestone="P2"]')));
		await click(on, '[data-openspec-milestone="P2"]');
		await waitFor(() => assert.ok(document.querySelector('[data-openspec-milestone-page="P2"]')));
		const milestoneText = text();
		assert.match(milestoneText, /Second phase/);
		assert.match(milestoneText, /Ship it/);
		assert.match(milestoneText, /Open/);
		const row = document.querySelector('[data-openspec-task="P2-B1"]');
		assert.ok(row);
		assert.match(row.textContent ?? "", /Wait for first task/);
		assert.match(row.querySelector('[data-kind="open-work"]')?.textContent ?? "", /Ada/);
		assert.match(row.textContent ?? "", /waits P1-A1/);
		await click(on, '[data-openspec-task="P2-B1"]');
		await waitFor(() => assert.ok(document.querySelector('[data-openspec-task-page="P2-B1"]')));
		assert.match(text(), /Wait for first task\. needs P1-A1/);
		assert.ok(document.querySelector('[data-openspec-edge="waits"]'));
		assert.equal(document.querySelector("[data-openspec-dependencies]")?.textContent?.includes("P1-A1"), true);
		assert.match(document.querySelector('[data-openspec-lands-in="p2-b1-ship"]')?.textContent ?? "", /p2-b1-ship/);
		assert.match(document.querySelector('[data-openspec-lands-in="p2-b1-ship"]')?.textContent ?? "", /1\/3/);
		await click(on, "[data-openspec-spec-link]");
		await waitFor(() => assert.ok(document.querySelector('[data-openspec-spec-page="ship"]')));
		await click(on, "[data-openspec-back]");
		await waitFor(() => assert.ok(document.querySelector('[data-openspec-task-page="P2-B1"]')));
		await click(on, "[data-openspec-back]");
		await waitFor(() => assert.ok(document.querySelector('[data-openspec-milestone-page="P2"]')));
		await click(on, "[data-openspec-back]");
		await waitFor(() => assert.ok(document.querySelector("[data-openspec-plan-progress]")));
		// P1-A2's other cited change and its own citation.
		await click(on, '[data-openspec-milestone="P1"]');
		await waitFor(() => assert.ok(document.querySelector('[data-openspec-milestone-page="P1"]')));
		assert.match(text(), /Done 2026-01-01: wrapped up/);
		await click(on, '[data-openspec-task="P1-A2"]');
		await waitFor(() => assert.ok(document.querySelector('[data-openspec-task-page="P1-A2"]')));
		assert.ok(document.querySelector('[data-openspec-change-link="p1-a2-other"]'));
		assert.ok(document.querySelector('[data-openspec-change-link="other-change"]'));
		assert.ok(document.querySelector('[data-openspec-edge="waits"]'));
		await click(on, "[data-openspec-back]");
		await waitFor(() => assert.ok(document.querySelector('[data-openspec-milestone-page="P1"]')));
		await click(on, '[data-openspec-task="P1-A3"]');
		await waitFor(() => assert.ok(document.querySelector('[data-openspec-task-page="P1-A3"]')));
		assert.ok(document.querySelector('[data-openspec-edge="replaced-by"]'));
		assert.ok(document.querySelector('[data-openspec-edge="ships-with"]'));
		assert.match(document.querySelector('[data-openspec-edge="replaced-by"]')?.textContent ?? "", /P1-A1/);
		assert.match(document.querySelector('[data-openspec-edge="ships-with"]')?.textContent ?? "", /P1-A2/);
		const citedArchived = document.querySelector('[data-openspec-change-link="2026-02-01-old-work"]');
		assert.ok(citedArchived);
		assert.match(citedArchived.textContent ?? "", /old-work/);
		assert.match(citedArchived.textContent ?? "", /0\/3/);
		await click(on, '[data-openspec-edge="replaced-by"] [data-openspec-task-link="P1-A1"]');
		await waitFor(() => assert.ok(document.querySelector('[data-openspec-task-page="P1-A1"]')));
		assert.ok(document.querySelector('[data-openspec-edge="unblocks"]'));
		assert.ok(document.querySelector('[data-openspec-edge="replaces"]'));
	});

	it("draws a spec page with cited by, purpose first and folded requirements", async () => {
		const on = await open();
		on.render(<Harness initial={{ list: "specs" }} project={project()} went={() => {}} />);
		await click(on, '[data-openspec-spec="base"]');
		await waitFor(() => assert.ok(document.querySelector('[data-openspec-spec-page="base"]')));
		const cited = document.querySelector('[data-openspec-spec-cited="base"]');
		assert.ok(cited);
		assert.match(cited.textContent ?? "", /Cited by/);
		assert.match(cited.textContent ?? "", /P1-A1/);
		assert.match(cited.textContent ?? "", /P1-A2/);
		const purpose = document.querySelector("[data-openspec-purpose]");
		const requirements = document.querySelector("[data-openspec-requirements]");
		assert.ok(purpose && requirements);
		assert.ok(
			(purpose.compareDocumentPosition(requirements) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
			"purpose comes first",
		);
		assert.match(purpose.textContent ?? "", /Keeps things steady/);
		assert.match(purpose.textContent ?? "", /Owns: the base/);
		assert.match(requirements.textContent ?? "", /Requirements 2/);
		assert.equal(document.querySelectorAll('[data-openspec-folded="Steady"]').length, 1);
		assert.equal(text().includes("The system SHALL stay steady."), false);
		await on.user.click(document.querySelector('[data-openspec-folded="Steady"]')!);
		await waitFor(() => assert.match(text(), /The system SHALL stay steady\./));
		// The whole file is offered as a folded row, with its copy button, so no section is lost.
		const whole = document.querySelector('[data-openspec-folded="Whole file"]');
		assert.ok(whole);
		await on.user.click(whole);
		await waitFor(() => assert.ok(document.querySelector("[data-openspec-spec-whole] [data-openspec-copy]")));
		assert.match(document.querySelector("[data-openspec-spec-whole]")?.textContent ?? "", /Requirements/);
		// The purpose's relative link opens the other spec page.
		await click(on, '[data-openspec-link="../ship/spec.md"]');
		await waitFor(() => assert.ok(document.querySelector('[data-openspec-spec-page="ship"]')));
		await click(on, "[data-openspec-back]");
		await waitFor(() => assert.ok(document.querySelector('[data-openspec-spec-page="base"]')));
		await click(on, "[data-openspec-back]");
		await waitFor(() => assert.ok(document.querySelector('[data-openspec-spec="base"]')));
	});

	it("shows Plan item and Cited by strips on a change page, and follows their task links", async () => {
		const on = await open();
		on.render(<Harness initial={{ list: "active" }} project={project()} went={() => {}} />);
		await waitFor(() => assert.ok(document.querySelector('[data-openspec-change="p2-b1-ship"]')));
		await click(on, '[data-openspec-change="p2-b1-ship"]');
		await waitFor(() => assert.ok(document.querySelector("[data-openspec-plan-strip]")));
		const strip = document.querySelector("[data-openspec-plan-strip]");
		assert.ok(strip);
		const back = document.querySelector("[data-openspec-back]");
		assert.ok(back);
		assert.ok(
			(back.compareDocumentPosition(strip) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
			"the strip comes below Back",
		);
		assert.match(strip.textContent ?? "", /Plan item/);
		assert.match(strip.textContent ?? "", /P2-B1/);
		await click(on, '[data-openspec-plan-strip] [data-openspec-task-link="P2-B1"]');
		await waitFor(() => assert.ok(document.querySelector('[data-openspec-task-page="P2-B1"]')));
		await click(on, "[data-openspec-back]");
		await waitFor(() => assert.ok(document.querySelector('[data-openspec-open="p2-b1-ship"]')));
		await click(on, "[data-openspec-back]");
		await waitFor(() => assert.ok(document.querySelector('[data-openspec-change="other-change"]')));
		await click(on, '[data-openspec-change="other-change"]');
		await waitFor(() => assert.ok(document.querySelector("[data-openspec-plan-strip]")));
		assert.match(document.querySelector("[data-openspec-plan-strip]")?.textContent ?? "", /Cited by/);
		assert.match(document.querySelector("[data-openspec-strip]")?.textContent ?? "", /Cited by/);
		await waitFor(() => assert.ok(document.querySelector('[data-openspec-strip="cited-by"]')));
		assert.ok(document.querySelector('[data-openspec-strip="cited-by"] [data-openspec-task-link="P1-A2"]'));
		// An archived change carries the same strip, with the task citing its archive folder.
		await click(on, "[data-openspec-back]");
		await waitFor(() => assert.ok(document.querySelector('[data-openspec-list="archived"]')));
		await click(on, '[data-openspec-list="archived"]');
		await click(on, '[data-openspec-archived="2026-02-01-old-work"]');
		await waitFor(() => assert.ok(document.querySelector("[data-openspec-plan-strip]")));
		await waitFor(() =>
			assert.ok(document.querySelector('[data-openspec-strip="cited-by"] [data-openspec-task-link="P1-A3"]')),
		);
	});

	it("shows only the raw PLAN.md when no milestones parse", async () => {
		const on = await open();
		const notePath = `${ROOT}/NOTE.md`;
		const noMilestones = project({ plan: { path: notePath, stamp: "n1" } });
		const noteMethods = methodsFor({ ...TEXTS, [notePath]: "# Just notes\n\nSome words.\n" });
		on.render(<Harness initial={{ list: "plan" }} methods={noteMethods} project={noMilestones} went={() => {}} />);
		await waitFor(() => assert.ok(document.querySelector("[data-openspec-plan-raw]")));
		assert.match(text(), /Just notes/);
		assert.equal(document.querySelector("[data-openspec-plan-progress]"), null);
		assert.equal(document.querySelector("[data-openspec-plan-raw-link]"), null);
	});

	it("lists dependency warnings with their line at the top of the Plan", async () => {
		const on = await open();
		const textWithProblems = `# PLAN — Demo\n\n## Milestones\n- **P1 — First phase.** Build the base.\n- **P2 - Wrong dash.**\n\n**P1 tasks**\n- **P1-A1** First. Depends on: P1-A2.\n- **P1-A2** Second. Depends on: P1-A1 and P9-Z9.\n`;
		const warnMethods = methodsFor({ ...TEXTS, [PLAN_PATH]: textWithProblems });
		on.render(<Harness initial={{ list: "plan" }} methods={warnMethods} project={project()} went={() => {}} />);
		await waitFor(() => assert.ok(document.querySelector("[data-openspec-plan-warnings]")));
		const warnings = document.querySelector("[data-openspec-plan-warnings]");
		assert.ok(warnings);
		assert.equal(warnings.getAttribute("data-openspec-plan-warnings"), "3");
		const rows = [...warnings.querySelectorAll("[data-openspec-plan-warning]")];
		assert.deepEqual(
			rows.map((row) => row.getAttribute("data-line")),
			["5", "8", "9"],
		);
		assert.match(rows[0]?.textContent ?? "", /Line 5/);
		assert.match(rows[0]?.textContent ?? "", /needs an em dash/);
		assert.match(rows[1]?.textContent ?? "", /dependency cycle: P1-A1 → P1-A2 → P1-A1/);
		assert.match(rows[2]?.textContent ?? "", /task P1-A2: Depends on names unknown task P9-Z9/);
	});

	it("shows each task's computed state: open, in development, done, archived unticked or no folder", async () => {
		const on = await open();
		const statesPlan = `# PLAN — States

## Milestones
- **P1 — States.** One state per task.

**P1 tasks**
- **P1-A1** Open active.
- **P1-A2** In development.
- **P1-A3** Done archived.
- **P1-A4** Archived unticked.
- **P1-A5** Open work no folder.
- **P1-A6** No folder.
- **P1-A7** Archived with no task list.

## Open work

| Next step by | Items |
|---|---|
| Ada | P1-A5 work |
`;
		const stateProject = project({
			changes: [change("p1-a1", 0, 2), change("p1-a2-build", 1, 3)],
			archived: [
				archived("2026-01-01-p1-a3", "p1-a3", 2, 2),
				archived("2026-01-02-p1-a4", "p1-a4", 1, 4),
				archived("2026-01-03-p1-a7", "p1-a7", 0, 0),
			],
			checkouts: [
				{
					folder: `${ROOT}/wt-p1-a2-build`,
					changes: ["p1-a2-build"],
					worktree: "repo-p1-a2-build",
					branch: "p1-a2-build",
				},
			],
		});
		const stateMethods = methodsFor({ ...TEXTS, [PLAN_PATH]: statesPlan });
		on.render(
			<Harness
				initial={{ list: "plan", item: "P1" }}
				methods={stateMethods}
				project={stateProject}
				went={() => {}}
			/>,
		);
		await waitFor(() => assert.ok(document.querySelector('[data-openspec-milestone-page="P1"]')));
		const expectState = async (id: string, kind: string, words: RegExp) => {
			await waitFor(() => assert.ok(document.querySelector(`[data-openspec-task="${id}"]`)));
			const row = document.querySelector(`[data-openspec-task="${id}"]`);
			const tag = row?.querySelector("[data-openspec-task-state]");
			assert.equal(tag?.getAttribute("data-openspec-task-state"), kind);
			assert.match(tag?.textContent ?? "", words);
		};
		await expectState("P1-A1", "open", /^open$/);
		await expectState("P1-A2", "development", /in development/);
		await expectState("P1-A3", "done", /^done$/);
		await expectState("P1-A4", "archived-unticked", /archived, 3 boxes unticked/);
		await expectState("P1-A5", "open", /^open$/);
		await expectState("P1-A6", "no-folder", /no folder/);
		await expectState("P1-A7", "archived-no-tasks", /archived, no task list/);
		await click(on, '[data-openspec-task="P1-A4"]');
		await waitFor(() => assert.ok(document.querySelector('[data-openspec-task-page="P1-A4"]')));
		const pageTag = document.querySelector('[data-openspec-task-page="P1-A4"] [data-openspec-task-state]');
		assert.equal(pageTag?.getAttribute("data-openspec-task-state"), "archived-unticked");
		assert.match(pageTag?.textContent ?? "", /archived, 3 boxes unticked/);
	});

	it("keeps a plan spot through the address", () => {
		for (const spot of [
			{ list: "plan" },
			{ list: "plan", item: "P2" },
			{ list: "plan", item: "P2-B1" },
			{ list: "plan", item: "PLAN.md" },
		] as const) {
			assert.deepEqual(spotRoute.parse(spotRoute.format(spot))?.value, spot);
		}
	});

	it("does not push a trail entry for a change tab", async () => {
		const on = await open();
		const tabbed = project({
			changes: [
				{
					...change("p2-b1-ship", 1, 3),
					artifacts: [
						{ id: "proposal", output: "proposal.md", state: "done" },
						{ id: "tasks", output: "tasks.md", state: "done" },
					],
				},
			],
		});
		const texts = {
			...TEXTS,
			[`${ROOT}/openspec/changes/p2-b1-ship/tasks.md`]: "# Tasks\n\n## 1. All\n- [ ] a\n",
		};
		const tabMethods = {
			...methodsFor(texts),
			files: async () => ["proposal.md", "tasks.md"],
		} as unknown as Methods;
		on.render(<Harness initial={{ list: "active" }} methods={tabMethods} project={tabbed} went={() => {}} />);
		await waitFor(() => assert.ok(document.querySelector('[data-openspec-change="p2-b1-ship"]')));
		await click(on, '[data-openspec-change="p2-b1-ship"]');
		await waitFor(() => assert.ok(document.querySelector('[data-openspec-open="p2-b1-ship"]')));
		await waitFor(() => assert.ok(document.querySelector('[data-openspec-part="tasks"]')));
		await click(on, '[data-openspec-part="tasks"]');
		await waitFor(() => assert.ok(document.querySelector('[data-openspec-file$="/tasks.md"]')));
		await click(on, "[data-openspec-back]");
		await waitFor(() => assert.ok(document.querySelector('[data-openspec-change="p2-b1-ship"]')));
	});

	it("turns known warning IDs into pills and keeps unknown IDs plain", async () => {
		const on = await open();
		const warnPlan = `# PLAN — Demo

## Milestones
- **P1 — First phase.**
- **P2 — Second phase.**

**P1 tasks**
- **P1-A1** First task. Depends on: P1-A2.
- **P1-A2** Second task. Depends on: P1-A1 and P9-Z9.
- **P1-A3** Third task.
- **P1-A3** Fourth task, duplicate.
- **P2-B1** Misplaced task in P1 block.

**P2 tasks**
- **P2-B2** Other task.
`;
		on.render(
			<Harness
				initial={{ list: "active" }}
				methods={methodsFor({ ...TEXTS, [PLAN_PATH]: warnPlan })}
				project={project()}
				went={() => {}}
			/>,
		);
		await click(on, '[data-openspec-list="plan"]');
		await waitFor(() => assert.ok(document.querySelector("[data-openspec-plan-warnings]")));
		const rows = [...document.querySelectorAll("[data-openspec-plan-warning]")];
		assert.equal(rows.length, 4);
		const rowText = (row: Element) => row.textContent ?? "";
		const cycle = rows.find((row) => rowText(row).includes("dependency cycle:"));
		assert.ok(cycle, "a cycle warning");
		assert.match(rowText(cycle), /dependency cycle: P1-A1 → P1-A2 → P1-A1/);
		assert.equal(cycle.querySelectorAll('[data-openspec-warning-id="P1-A1"]').length, 2);
		assert.equal(cycle.querySelectorAll('[data-openspec-warning-id="P1-A2"]').length, 1);
		const unknown = rows.find((row) => rowText(row).includes("names unknown task P9-Z9"));
		assert.ok(unknown, "an unknown dependency warning");
		assert.match(rowText(unknown), /task P1-A2: Depends on names unknown task P9-Z9/);
		assert.equal(unknown.querySelector('[data-openspec-warning-id="P9-Z9"]'), null);
		assert.ok(unknown.querySelector('[data-openspec-warning-id="P1-A2"]'));
		const duplicate = rows.find((row) => rowText(row).includes("duplicate task id P1-A3"));
		assert.ok(duplicate, "a duplicate warning");
		assert.ok(duplicate.querySelector('[data-openspec-warning-id="P1-A3"]'));
		const misplaced = rows.find((row) => rowText(row).includes("is in the P1 block"));
		assert.ok(misplaced, "a misplaced task warning");
		assert.match(rowText(misplaced), /task P2-B1 is in the P1 block, but its id starts with P2/);
		assert.deepEqual(
			["P2-B1", "P1", "P2"].map((id) => misplaced.querySelector(`[data-openspec-warning-id="${id}"]`)?.textContent),
			["P2-B1", "P1", "P2"],
		);
		// A task pill opens its task, and Back returns to the same scroll position.
		const scroller = document.querySelector<HTMLElement>('[style*="overflow-y"]');
		assert.ok(scroller);
		Object.defineProperty(scroller, "scrollTop", { configurable: true, writable: true, value: 40 });
		await click(on, '[data-openspec-plan-warning] [data-openspec-warning-id="P2-B1"]');
		await waitFor(() => assert.ok(document.querySelector('[data-openspec-task-page="P2-B1"]')));
		scroller.scrollTop = 0;
		await click(on, "[data-openspec-back]");
		await waitFor(() => assert.ok(document.querySelector("[data-openspec-plan-progress]")));
		await waitFor(() => assert.equal(scroller.scrollTop, 40));
		// A milestone pill opens its milestone.
		await click(on, '[data-openspec-plan-warning] [data-openspec-warning-id="P2"]');
		await waitFor(() => assert.ok(document.querySelector('[data-openspec-milestone-page="P2"]')));
	});

	it("reads a deeply nested plan instead of showing an error", async () => {
		const on = await open();
		const hostile = `## Milestones\n- **P1 — One.**\n\n${">".repeat(3000)}\n`;
		on.render(
			<Harness
				initial={{ list: "active" }}
				methods={methodsFor({ ...TEXTS, [PLAN_PATH]: hostile })}
				project={project()}
				went={() => {}}
			/>,
		);
		await click(on, '[data-openspec-list="plan"]');
		await waitFor(() => assert.ok(document.querySelector('[data-openspec-milestone="P1"]')));
		assert.doesNotMatch(text(), /PLAN\.md is nested too deeply to read|RangeError|Maximum call stack/);
	});
	it("returns to the page left with its scroll", async () => {
		const on = await open();
		on.render(<Harness initial={{ list: "active" }} project={project()} went={() => {}} />);
		await click(on, '[data-openspec-list="plan"]');
		await waitFor(() => assert.ok(document.querySelector("[data-openspec-plan-progress]")));
		const scroller = document.querySelector<HTMLElement>('[style*="overflow-y"]');
		assert.ok(scroller);
		Object.defineProperty(scroller, "scrollTop", { configurable: true, writable: true, value: 40 });
		await click(on, '[data-openspec-milestone="P2"]');
		await waitFor(() => assert.ok(document.querySelector('[data-openspec-milestone-page="P2"]')));
		scroller.scrollTop = 0;
		await click(on, "[data-openspec-back]");
		await waitFor(() => assert.ok(document.querySelector("[data-openspec-plan-progress]")));
		await waitFor(() => assert.equal(scroller.scrollTop, 40));
	});
});

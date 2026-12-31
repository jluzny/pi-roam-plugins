// The views of who works on what, on page stand-ins with invented agents: the Agents strip on the Plan, the badges of a
// change card, the agent lists, and "Implement in a new session" in a change's menu.
//
// No assertion passes a DOM node as actual or expected: a failing one makes node:assert inspect the whole jsdom and
// React graph, which can grow to gigabytes. Assertions take booleans and strings, and every wait has a short deadline.
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import type { PageStandIns } from "@earendil-works/pi-roam/v1/testing/page";
import { waitFor } from "@testing-library/dom";
import { type ReactNode, useState } from "react";
import type { Methods } from "../change-view.tsx";
import type { Archived, Change, Project } from "../contract.ts";
import type { SpotValue } from "../spot.ts";
import type { Worker, Working } from "../working-context.ts";

// The page's own register first (it makes the DOM and the .tsx loader before React DOM loads), as page tests do.
const { pageStandIns } = await import("@earendil-works/pi-roam/v1/testing/page");
const { componentOf, ErrorLine } = await import("@earendil-works/pi-roam/v1/web");
const { WorkingMark } = await import("@earendil-works/pi-roam/v1/web/transcript");
const { WorkingContext } = await import("../working-context.ts");
const { WorkBadge, WorkList, WorkNow } = await import("../working-view.tsx");
const { ArchivedCard, ChangeCard } = await import("../parts.tsx");
const { ProjectView } = await import("../project-view.tsx");

/** How long a wait polls before it fails the test (the test's own deadline is longer). */
const WAIT = { timeout: 4000 };

// Stand-ins for the two components of other plugins a stand-in page would otherwise draw as nothing.
function FakeMark({ working }: { readonly working: boolean }): ReactNode {
	return <span data-fake-mark={working ? "working" : "rest"} />;
}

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
- **P1 — Brief.** Write the scaffold.

**P1 tasks**
- **H8-BRIEF-20** Write the brief.

## Status
| Milestone | State |
|---|---|
| P1 | Open |
`;
const TEXTS: Record<string, string> = {
	[PLAN_PATH]: PLAN_TEXT,
	[`${ROOT}/openspec/changes/p2-b1-ship/proposal.md`]: "# The proposal\n\nSome words.\n",
	[`${ROOT}/openspec/changes/done-one/proposal.md`]: "# The proposal\n\nAll done.\n",
};

function change(name: string, done: number, total: number): Change {
	return {
		name,
		path: `${ROOT}/openspec/changes/${name}`,
		root: ROOT,
		worktree: "",
		artifacts: [{ id: "proposal", output: "proposal.md", state: "done" }],
		done,
		total,
		modified: 0,
		stamp: "c1",
		own: false,
	};
}

function archived(id: string, name: string): Archived {
	return {
		id,
		name,
		date: "2026-02-01",
		path: `${ROOT}/openspec/changes/archive/${id}`,
		artifacts: [],
		done: 1,
		total: 1,
		stamp: "a1",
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
		changes: [change("p2-b1-ship", 1, 3), change("done-one", 2, 2)],
		archived: [archived("2026-02-01-old-work", "old-work")],
		specs: [],
		live: true,
		...over,
	};
}

function methodsFor(): Methods {
	return {
		refresh: async () => null,
		files: async () => ["proposal.md"],
		text: async ({ path }: { path: string }) => ({ kind: "text", text: TEXTS[path] ?? "" }),
		check: async () => ({ valid: true, issues: [] }),
		commands: async () => false,
	} as unknown as Methods;
}

const methods = methodsFor();

function worker(over: Partial<Worker> & { readonly key: string }): Worker {
	return {
		session: over.key as unknown as Worker["session"],
		conversation: "main" as unknown as Worker["conversation"],
		main: true,
		name: "strider",
		sessionName: "strider",
		state: "working",
		changes: [],
		inProject: true,
		...over,
	};
}

const sess = (key: string): Worker["session"] => key as unknown as Worker["session"];
const conv = (key: string): Worker["conversation"] => key as unknown as Worker["conversation"];

function provider(workers: readonly Worker[], open: (worker: Worker) => void = () => {}): Working {
	return { workers, open };
}

let page: PageStandIns | undefined;
// React renders off the call that asks for it: each drawn node carries the number of its render, waited for before
// what it drew is read.
let drawn = 0;

afterEach(() => {
	page?.close(context);
	page = undefined;
	drawn = 0;
});

async function open(): Promise<PageStandIns> {
	page = await pageStandIns(
		{ components: [componentOf(WorkingMark, FakeMark), componentOf(ErrorLine, FakeErrorLine)] },
		context,
	);
	return page;
}

function framed(node: ReactNode): ReactNode {
	drawn += 1;
	const id = drawn;
	return (
		<>
			<span data-ready={id} hidden />
			{node}
		</>
	);
}

function show(working: Working, children: ReactNode): ReactNode {
	return framed(<WorkingContext.Provider value={working}>{children}</WorkingContext.Provider>);
}

const has = (selector: string): boolean => document.querySelector(selector) !== null;

const visible = (selector: string): string => document.querySelector(selector)?.textContent ?? "";

const hasIn = (parent: Element, selector: string): boolean => parent.querySelector(selector) !== null;

function need<T extends Element = HTMLElement>(selector: string): T {
	const found = document.querySelector<T>(selector);
	if (found === null) throw new Error(`missing ${selector}`);
	return found;
}

function needIn<T extends Element = HTMLElement>(parent: Element, selector: string): T {
	const found = parent.querySelector<T>(selector);
	if (found === null) throw new Error(`missing ${selector} in ${parent.tagName.toLowerCase()}`);
	return found;
}

async function untilPresent(selector: string): Promise<void> {
	await waitFor(() => assert.ok(has(selector), `missing ${selector}`), WAIT);
}

async function settled(): Promise<void> {
	const at = drawn;
	await untilPresent(`[data-ready="${at}"]`);
}

describe("working view: Agents", () => {
	it("draws nothing without a provider, or when every agent is idle", async () => {
		const on = await open();
		on.render(framed(<WorkNow go={() => {}} tasksOf={() => []} />));
		await settled();
		assert.equal(has("[data-openspec-now]"), false, "no strip without a provider");
		const quiet = provider([
			worker({ key: "s1", name: "quiet-one", sessionName: "quiet-one", state: "idle", changes: ["harbor-7"] }),
			worker({
				key: "s1/checker",
				session: sess("s1"),
				conversation: conv("2"),
				main: false,
				name: "quiet-checker",
				sessionName: "quiet-one",
				state: "idle",
				changes: ["harbor-7"],
			}),
		]);
		on.render(show(quiet, <WorkNow go={() => {}} tasksOf={() => []} />));
		await settled();
		assert.equal(has("[data-openspec-now]"), false, "no strip while everyone is idle");
	});

	it("lists the agents needs-you first with counts, their tasks and Open", async () => {
		const on = await open();
		const opened: Worker[] = [];
		const went: (SpotValue | undefined)[] = [];
		const agents = [
			worker({
				key: "s1/reviewer",
				main: false,
				name: "harbor-7-reviewer",
				sessionName: "Harbor 7",
				state: "needs-you",
				changes: ["harbor-7"],
			}),
			worker({
				key: "s3/main",
				name: "harbor-9-builder",
				sessionName: "harbor-9-builder",
				state: "failed",
				changes: ["harbor-9"],
			}),
			worker({ key: "s2/main", name: "Coordinator", sessionName: "Coordinator", state: "working", changes: [] }),
			worker({ key: "s4/main", name: "idle-one", sessionName: "idle-one", state: "idle", changes: ["harbor-7"] }),
		];
		const tasksOf = (name: string) => (name === "harbor-7" ? ["HARBOR-7", "HARBOR-8"] : []);
		on.render(
			show(
				provider(agents, (one) => opened.push(one)),
				<WorkNow go={(spot) => went.push(spot)} tasksOf={tasksOf} />,
			),
		);
		await untilPresent("[data-openspec-now]");
		const strip = visible("[data-openspec-now]");
		assert.equal(document.querySelector("[data-openspec-now] h3")?.textContent, "Agents");
		assert.equal(strip.includes("Needs you 1 · Failed 1 · Working 1"), true);
		assert.equal(strip.includes("Idle"), false);
		const lines = [...document.querySelectorAll("[data-openspec-now] [data-openspec-worker]")];
		assert.deepEqual(
			lines.map((line) => line.getAttribute("data-openspec-worker")),
			["s1/reviewer", "s3/main", "s2/main"],
		);
		assert.deepEqual(
			lines.map((line) => line.getAttribute("data-state")),
			["needs-you", "failed", "working"],
		);
		const first = need('[data-openspec-now] [data-openspec-worker="s1/reviewer"]');
		const firstText = first.textContent ?? "";
		assert.match(firstText, /needs you/);
		assert.match(firstText, /harbor-7-reviewer/);
		assert.equal(firstText.includes("Harbor 7"), false, "no repeated session name on a subagent's row");
		assert.equal(firstText.includes("Subagent"), true, "the subagent word stays in the row for screen readers");
		assert.equal(hasIn(first, "[data-openspec-worker-subagent]"), true);
		assert.equal(
			firstText.indexOf("harbor-7-reviewer") < firstText.indexOf("needs you"),
			true,
			"the state word follows the name",
		);
		const firstMark = needIn(first, "[data-openspec-worker-mark]");
		assert.equal(firstMark.getAttribute("title"), "needs you");
		assert.equal(firstMark.getAttribute("aria-hidden"), "true");
		assert.equal(hasIn(first, "[data-openspec-worker-dot]"), true);
		const firstWord = needIn(first, "[data-openspec-worker-state]");
		assert.equal(firstWord.getAttribute("data-state"), "needs-you");
		assert.equal(firstWord.textContent, "needs you");
		assert.deepEqual(
			[...first.querySelectorAll("[data-openspec-task-link]")].map((chip) =>
				chip.getAttribute("data-openspec-task-link"),
			),
			["HARBOR-7", "HARBOR-8"],
		);
		// The main agent has no second session name beside its own name, and a working word is only read by screen readers.
		const mainRow = need('[data-openspec-now] [data-openspec-worker="s2/main"]');
		assert.equal((mainRow.textContent ?? "").match(/Coordinator/g)?.length, 1);
		assert.equal(hasIn(mainRow, "[data-openspec-worker-subagent]"), false);
		assert.equal(hasIn(mainRow, '[data-fake-mark="working"]'), true);
		assert.equal(hasIn(mainRow, "[data-openspec-worker-dot]"), false);
		assert.equal(needIn(mainRow, "[data-openspec-worker-mark]").getAttribute("title"), "working");
		const mainWord = needIn(mainRow, "[data-openspec-worker-state]");
		assert.equal(mainWord.getAttribute("data-state"), "working");
		assert.equal(mainWord.textContent, "working");
		assert.notEqual(mainWord.className, firstWord.className, "a working word is visually hidden");
		const failedRow = need('[data-openspec-now] [data-openspec-worker="s3/main"]');
		const failedWord = needIn(failedRow, "[data-openspec-worker-state]");
		assert.equal(failedWord.textContent, "failed");
		assert.equal(failedWord.className, firstWord.className, "a failed word is shown like needs you");
		// A change no plan task names is its own chip; a worker on none says so.
		const changeChip = need(
			'[data-openspec-now] [data-openspec-worker="s3/main"] [data-openspec-change-link="harbor-9"]',
		);
		assert.equal(changeChip.textContent, "harbor-9");
		const noTask = need('[data-openspec-now] [data-openspec-worker="s2/main"] [data-openspec-no-task]');
		assert.match(noTask.textContent ?? "", /no task/);
		// The chips go where they say.
		await on.user.click(
			need('[data-openspec-now] [data-openspec-worker="s1/reviewer"] [data-openspec-task-link="HARBOR-7"]'),
		);
		assert.deepEqual(went, [{ list: "plan", item: "HARBOR-7" }]);
		await on.user.click(changeChip);
		assert.deepEqual(went.at(-1), { list: "active", item: "harbor-9" });
		// Open goes to that agent.
		const openButton = need('[data-openspec-now] [data-openspec-open-worker="s1/reviewer"]');
		assert.equal(openButton.getAttribute("aria-label"), "Open harbor-7-reviewer");
		assert.equal(openButton.textContent, "Open");
		await on.user.click(openButton);
		assert.deepEqual(opened, [agents[0]]);
	});

	it("puts each session's main agent first, idle or not, and leaves idle subagents out", async () => {
		const on = await open();
		const mainSession = sess("s1");
		const agents = [
			worker({
				key: "s1/reviewer",
				session: mainSession,
				conversation: conv("2"),
				main: false,
				name: "harbor-7-reviewer",
				sessionName: "Harbor 7",
				state: "needs-you",
				changes: ["harbor-7"],
			}),
			worker({
				key: "s2/main",
				session: sess("s2"),
				name: "harbor-9-builder",
				sessionName: "harbor-9-builder",
				state: "failed",
				changes: ["harbor-9"],
			}),
			worker({
				key: "s1/writer",
				session: mainSession,
				conversation: conv("3"),
				main: false,
				name: "harbor-7-writer",
				sessionName: "Harbor 7",
				state: "working",
				changes: ["harbor-7"],
			}),
			worker({
				key: "s1/checker",
				session: mainSession,
				conversation: conv("4"),
				main: false,
				name: "harbor-7-checker",
				sessionName: "Harbor 7",
				state: "idle",
				changes: ["harbor-7"],
			}),
			worker({
				key: "s1/main",
				session: mainSession,
				name: "Harbor 7",
				sessionName: "Harbor 7",
				state: "idle",
				changes: [],
			}),
		];
		on.render(show(provider(agents), <WorkNow go={() => {}} tasksOf={() => []} />));
		await untilPresent("[data-openspec-now]");
		const lines = [...document.querySelectorAll("[data-openspec-now] [data-openspec-worker]")];
		assert.deepEqual(
			lines.map((line) => line.getAttribute("data-openspec-worker")),
			["s1/main", "s1/reviewer", "s1/writer", "s2/main"],
		);
		assert.deepEqual(
			lines.map((line) => line.getAttribute("data-state")),
			["idle", "needs-you", "working", "failed"],
		);
		assert.equal(
			has('[data-openspec-now] [data-openspec-worker="s1/checker"]'),
			false,
			"an idle subagent stays out of the strip",
		);
		const strip = visible("[data-openspec-now]");
		assert.equal(strip.includes("Needs you 1 · Failed 1 · Working 1"), true);
		assert.equal(strip.includes("Idle"), false);
		// The idle main agent of an active session sits above its subagents, with no repeated session name.
		const mainRow = need('[data-openspec-now] [data-openspec-worker="s1/main"]');
		assert.equal(hasIn(mainRow, "[data-openspec-worker-subagent]"), false);
		assert.equal(hasIn(mainRow, "[data-openspec-no-task]"), true);
		assert.equal((mainRow.textContent ?? "").match(/Harbor 7/g)?.length, 1);
		assert.equal(needIn(mainRow, "[data-openspec-worker-mark]").getAttribute("title"), "idle");
		assert.equal(needIn(mainRow, "[data-openspec-worker-state]").textContent, "idle");
		const subRow = need('[data-openspec-now] [data-openspec-worker="s1/reviewer"]');
		assert.equal(hasIn(subRow, "[data-openspec-worker-subagent]"), true);
		assert.equal((subRow.textContent ?? "").includes("Harbor 7"), false);
	});

	it("leaves an outside-project main heading out of the counts and activation, above an active subagent", async () => {
		const on = await open();
		const active = sess("active");
		const outside = sess("outside");
		const heading = worker({
			key: "active/main",
			session: active,
			name: "Harbor 7",
			sessionName: "Harbor 7",
			state: "needs-you",
			changes: [],
			inProject: false,
		});
		const workerRow = worker({
			key: "active/worker",
			session: active,
			conversation: conv("2"),
			main: false,
			name: "harbor-7-worker",
			sessionName: "Harbor 7",
			state: "working",
			changes: ["harbor-7"],
		});
		const outsideMain = worker({
			key: "outside/main",
			session: outside,
			name: "Harbor 8",
			sessionName: "Harbor 8",
			state: "working",
			changes: [],
			inProject: false,
		});
		const outsideIdle = worker({
			key: "outside/checker",
			session: outside,
			conversation: conv("2"),
			main: false,
			name: "harbor-8-checker",
			sessionName: "Harbor 8",
			state: "idle",
			changes: ["harbor-8"],
		});
		on.render(
			show(provider([heading, workerRow, outsideMain, outsideIdle]), <WorkNow go={() => {}} tasksOf={() => []} />),
		);
		await untilPresent("[data-openspec-now]");
		const lines = [...document.querySelectorAll("[data-openspec-now] [data-openspec-worker]")];
		assert.deepEqual(
			lines.map((line) => line.getAttribute("data-openspec-worker")),
			["active/main", "active/worker"],
		);
		assert.deepEqual(
			lines.map((line) => line.getAttribute("data-state")),
			["needs-you", "working"],
		);
		const strip = visible("[data-openspec-now]");
		assert.equal(strip.includes("Working 1"), true);
		assert.equal(strip.includes("Needs you"), false, "an outside heading does not count toward the totals");
		assert.equal(has('[data-openspec-now] [data-openspec-worker="outside/main"]'), false);
		assert.equal(has('[data-openspec-now] [data-openspec-worker="outside/checker"]'), false);
		const headingRow = need('[data-openspec-now] [data-openspec-worker="active/main"]');
		assert.equal(needIn(headingRow, "[data-openspec-worker-mark]").getAttribute("title"), "needs you");
		assert.equal(needIn(headingRow, "[data-openspec-worker-state]").textContent, "needs you");
		// An outside-project main alone does not activate its session.
		on.render(show(provider([outsideMain, outsideIdle]), <WorkNow go={() => {}} tasksOf={() => []} />));
		await settled();
		assert.equal(has("[data-openspec-now]"), false, "an outside main alone draws no strip");
	});

	it("shows an unnamed agent as Unnamed and marks a working one with the comet", async () => {
		const on = await open();
		const agents = [worker({ key: "s1", name: "", sessionName: "", state: "working", changes: [] })];
		on.render(show(provider(agents), <WorkNow go={() => {}} tasksOf={() => []} />));
		await untilPresent('[data-openspec-worker="s1"]');
		assert.ok(has('[data-openspec-worker="s1"] [data-openspec-no-task]'), "a worker on none says no task");
		assert.match(visible('[data-openspec-worker="s1"]'), /Unnamed/);
		assert.ok(has('[data-openspec-worker="s1"] [data-fake-mark="working"]'), "the comet marks a working agent");
	});
});

describe("working view: badge", () => {
	it("shows the name of one agent or how many, and nothing while nobody is at work", async () => {
		const on = await open();
		const one = provider([
			worker({
				key: "s1",
				name: "harbor-7-builder",
				sessionName: "harbor-7-builder",
				state: "working",
				changes: ["harbor-7"],
			}),
		]);
		on.render(show(one, <WorkBadge change="harbor-7" />));
		await settled();
		const badge = need('[data-openspec-working="harbor-7"]');
		assert.equal(badge.getAttribute("data-state"), "working");
		assert.match(badge.textContent ?? "", /harbor-7-builder/);
		assert.match(badge.textContent ?? "", /working/);
		needIn(badge, '[data-fake-mark="working"]');
		// An idle agent alone draws nothing; one working beside it counts only the working one.
		const idle = provider([
			worker({ key: "s2", name: "quiet-one", sessionName: "quiet-one", state: "idle", changes: ["harbor-7"] }),
		]);
		on.render(show(idle, <WorkBadge change="harbor-7" />));
		await settled();
		assert.equal(has("[data-openspec-working]"), false, "no badge for an idle agent alone");
		const both = provider([
			worker({
				key: "s1",
				name: "harbor-7-builder",
				sessionName: "harbor-7-builder",
				state: "working",
				changes: ["harbor-7"],
			}),
			worker({ key: "s2", name: "quiet-one", sessionName: "quiet-one", state: "idle", changes: ["harbor-7"] }),
		]);
		on.render(show(both, <WorkBadge change="harbor-7" />));
		await settled();
		assert.match(visible('[data-openspec-working="harbor-7"]'), /harbor-7-builder/);
		assert.equal(visible('[data-openspec-working="harbor-7"]').includes("2 agents"), false);
		// Two at work: how many, with the most pressing state of them.
		const several = provider([
			worker({
				key: "s1/reviewer",
				main: false,
				name: "harbor-7-reviewer",
				sessionName: "Harbor 7",
				state: "needs-you",
				changes: ["harbor-7"],
			}),
			worker({
				key: "s2",
				name: "harbor-7-builder",
				sessionName: "harbor-7-builder",
				state: "working",
				changes: ["harbor-7"],
			}),
		]);
		on.render(show(several, <WorkBadge change="harbor-7" />));
		await settled();
		const many = need('[data-openspec-working="harbor-7"]');
		assert.equal(many.getAttribute("data-state"), "needs-you");
		assert.match(many.textContent ?? "", /2 agents/);
		assert.match(many.textContent ?? "", /needs you/);
		// No change, nobody on it, or no provider: nothing.
		on.render(show(several, <WorkBadge change={undefined} />));
		await settled();
		assert.equal(has("[data-openspec-working]"), false, "no badge without a change");
		on.render(show(several, <WorkBadge change="other-change" />));
		await settled();
		assert.equal(has("[data-openspec-working]"), false, "no badge while nobody is on it");
		on.render(framed(<WorkBadge change="harbor-7" />));
		await settled();
		assert.equal(has("[data-openspec-working]"), false, "no badge without a provider");
	});

	it("sits in the foot of a change card and never on an archived one", async () => {
		const on = await open();
		const agents = provider([
			worker({
				key: "s1",
				name: "p2-b1-builder",
				sessionName: "p2-b1-builder",
				state: "working",
				changes: ["p2-b1-ship"],
			}),
		]);
		on.render(show(agents, <ChangeCard change={change("p2-b1-ship", 1, 3)} onOpen={() => {}} />));
		await settled();
		assert.ok(
			has('[data-openspec-change="p2-b1-ship"] [data-openspec-working="p2-b1-ship"]'),
			"the card carries the badge",
		);
		on.render(show(agents, <ChangeCard change={change("unworked", 0, 1)} onOpen={() => {}} />));
		await settled();
		assert.equal(has('[data-openspec-working="unworked"]'), false, "no badge on a card nobody works on");
		on.render(show(agents, <ArchivedCard change={archived("2026-02-01-old-work", "old-work")} onOpen={() => {}} />));
		await settled();
		assert.equal(has("[data-openspec-working]"), false, "no badge on an archived card");
	});
});

describe("working view: agents list", () => {
	it("lists everyone on the change, idle ones too, each with Open", async () => {
		const on = await open();
		const opened: Worker[] = [];
		const agents = [
			worker({
				key: "s1/main",
				main: true,
				name: "harbor-7-builder",
				sessionName: "harbor-7-builder",
				state: "working",
				changes: ["harbor-7"],
			}),
			worker({
				key: "s2/writer",
				main: false,
				name: "harbor-7-writer",
				sessionName: "Harbor 7",
				state: "idle",
				changes: ["harbor-7"],
			}),
			worker({
				key: "s3/main",
				main: true,
				name: "elsewhere",
				sessionName: "elsewhere",
				state: "working",
				changes: ["harbor-8"],
			}),
		];
		on.render(
			show(
				provider(agents, (one) => opened.push(one)),
				<WorkList change="harbor-7" />,
			),
		);
		await untilPresent('[data-openspec-agents="harbor-7"]');
		assert.match(visible('[data-openspec-agents="harbor-7"]'), /Agents/);
		const list = need('[data-openspec-agents="harbor-7"]');
		const lines = [...list.querySelectorAll("[data-openspec-worker]")];
		assert.deepEqual(
			lines.map((line) => line.getAttribute("data-openspec-worker")),
			["s1/main", "s2/writer"],
		);
		assert.deepEqual(
			lines.map((line) => line.getAttribute("data-state")),
			["working", "idle"],
		);
		assert.match(visible('[data-openspec-worker="s1/main"]'), /working/);
		assert.match(visible('[data-openspec-worker="s2/writer"]'), /idle/);
		assert.match(visible('[data-openspec-worker="s2/writer"]'), /harbor-7-writer/);
		assert.equal(
			visible('[data-openspec-worker="s2/writer"]').includes("Harbor 7"),
			false,
			"no repeated session name on a subagent's row",
		);
		assert.equal(
			visible('[data-openspec-worker="s2/writer"]').includes("Subagent"),
			true,
			"the subagent word stays in the row for screen readers",
		);
		assert.equal(hasIn(need('[data-openspec-worker="s2/writer"]'), "[data-openspec-worker-subagent]"), true);
		assert.equal(hasIn(need('[data-openspec-worker="s1/main"]'), "[data-openspec-worker-subagent]"), false);
		const openButton = need('[data-openspec-open-worker="s2/writer"]');
		await on.user.click(openButton);
		assert.deepEqual(opened, [agents[1]]);
		// Nobody on it, no change, or none at all: nothing.
		on.render(show(provider(agents), <WorkList change="harbor-9" />));
		await settled();
		assert.equal(has("[data-openspec-agents]"), false, "no list while nobody is on the change");
		on.render(show(provider(agents), <WorkList change={undefined} />));
		await settled();
		assert.equal(has("[data-openspec-agents]"), false, "no list without a change");
		on.render(framed(<WorkList change="harbor-7" />));
		await settled();
		assert.equal(has("[data-openspec-agents]"), false, "no list without a provider");
	});

	it("puts a session's main agent above its subagents, with the state word after the name and shown when it needs a person", async () => {
		const on = await open();
		const opened: Worker[] = [];
		const mainSession = sess("s1");
		const agents = [
			worker({
				key: "s1/reviewer",
				session: mainSession,
				conversation: conv("2"),
				main: false,
				name: "harbor-7-reviewer",
				sessionName: "Harbor 7",
				state: "needs-you",
				changes: ["harbor-7"],
			}),
			worker({
				key: "s2/main",
				session: sess("s2"),
				name: "Harbor 7 fixes",
				sessionName: "Harbor 7 fixes",
				state: "failed",
				changes: ["harbor-7"],
			}),
			worker({
				key: "s1/writer",
				session: mainSession,
				conversation: conv("3"),
				main: false,
				name: "harbor-7-writer",
				sessionName: "Harbor 7",
				state: "working",
				changes: ["harbor-7"],
			}),
			worker({
				key: "s1/main",
				session: mainSession,
				name: "Harbor 7",
				sessionName: "Harbor 7",
				state: "idle",
				changes: [],
			}),
		];
		on.render(
			show(
				provider(agents, (one) => opened.push(one)),
				<WorkList change="harbor-7" />,
			),
		);
		await untilPresent('[data-openspec-agents="harbor-7"]');
		const list = need('[data-openspec-agents="harbor-7"]');
		const lines = [...list.querySelectorAll("[data-openspec-worker]")];
		assert.deepEqual(
			lines.map((line) => line.getAttribute("data-openspec-worker")),
			["s1/main", "s1/reviewer", "s1/writer", "s2/main"],
		);
		assert.deepEqual(
			lines.map((line) => line.getAttribute("data-state")),
			["idle", "needs-you", "working", "failed"],
		);
		// The main agent of a session whose subagent is on the change sits above it even when not matched itself.
		assert.equal(lines[0]?.getAttribute("data-openspec-worker"), "s1/main");
		assert.equal(hasIn(need('[data-openspec-worker="s1/main"]'), "[data-openspec-worker-subagent]"), false);
		assert.equal(hasIn(need('[data-openspec-worker="s1/reviewer"]'), "[data-openspec-worker-subagent]"), true);
		assert.equal(hasIn(need('[data-openspec-worker="s1/writer"]'), "[data-openspec-worker-subagent]"), true);
		assert.equal((visible('[data-openspec-worker="s1/reviewer"]').match(/Harbor 7/g) ?? []).length, 0);
		assert.equal((visible('[data-openspec-worker="s1/main"]').match(/Harbor 7/g) ?? []).length, 1);
		assert.equal((visible('[data-openspec-worker="s2/main"]').match(/Harbor 7 fixes/g) ?? []).length, 1);
		const reviewerText = visible('[data-openspec-worker="s1/reviewer"]');
		assert.equal(reviewerText.indexOf("Subagent") < reviewerText.indexOf("harbor-7-reviewer"), true);
		assert.equal(
			reviewerText.indexOf("harbor-7-reviewer") < reviewerText.indexOf("needs you"),
			true,
			"the state word follows the name",
		);
		const reviewerWord = needIn(need('[data-openspec-worker="s1/reviewer"]'), "[data-openspec-worker-state]");
		const failedWord = needIn(need('[data-openspec-worker="s2/main"]'), "[data-openspec-worker-state]");
		const workingWord = needIn(need('[data-openspec-worker="s1/writer"]'), "[data-openspec-worker-state]");
		const idleWord = needIn(need('[data-openspec-worker="s1/main"]'), "[data-openspec-worker-state]");
		assert.equal(reviewerWord.textContent, "needs you");
		assert.equal(failedWord.textContent, "failed");
		assert.equal(workingWord.textContent, "working");
		assert.equal(idleWord.textContent, "idle");
		assert.equal(reviewerWord.className, failedWord.className, "needs you and failed are shown");
		assert.equal(workingWord.className, idleWord.className, "working and idle share the screen-reader-only style");
		assert.notEqual(reviewerWord.className, workingWord.className, "working is visually hidden");
		assert.equal(
			needIn(need('[data-openspec-worker="s1/main"]'), "[data-openspec-worker-mark]").getAttribute("title"),
			"idle",
		);
		assert.equal(
			needIn(need('[data-openspec-worker="s1/writer"]'), "[data-openspec-worker-mark]").getAttribute("title"),
			"working",
		);
		assert.equal(hasIn(need('[data-openspec-worker="s1/writer"]'), '[data-fake-mark="working"]'), true);
		assert.equal(hasIn(need('[data-openspec-worker="s1/writer"]'), "[data-openspec-worker-dot]"), false);
		assert.equal(hasIn(need('[data-openspec-worker="s1/main"]'), "[data-openspec-worker-dot]"), true);
		const openButton = need('[data-openspec-open-worker="s1/main"]');
		await on.user.click(openButton);
		assert.deepEqual(opened, [agents[3]]);
	});

	it("orders sessions by their agents on the change, with an outside-project main above its subagents", async () => {
		const on = await open();
		const slow = sess("slow");
		const fast = sess("fast");
		const agents = [
			worker({
				key: "slow/main",
				session: slow,
				name: "Alpha work",
				sessionName: "Alpha work",
				state: "needs-you",
				changes: [],
				inProject: false,
			}),
			worker({
				key: "slow/other",
				session: slow,
				conversation: conv("3"),
				main: false,
				name: "alpha-checker",
				sessionName: "Alpha work",
				state: "needs-you",
				changes: ["harbor-8"],
			}),
			worker({
				key: "slow/reviewer",
				session: slow,
				conversation: conv("2"),
				main: false,
				name: "alpha-reviewer",
				sessionName: "Alpha work",
				state: "working",
				changes: ["harbor-7"],
			}),
			worker({
				key: "fast/main",
				session: fast,
				name: "Zeta work",
				sessionName: "Zeta work",
				state: "idle",
				changes: [],
			}),
			worker({
				key: "fast/reviewer",
				session: fast,
				conversation: conv("2"),
				main: false,
				name: "zeta-reviewer",
				sessionName: "Zeta work",
				state: "needs-you",
				changes: ["harbor-7"],
			}),
		];
		on.render(show(provider(agents), <WorkList change="harbor-7" />));
		await untilPresent('[data-openspec-agents="harbor-7"]');
		const list = need('[data-openspec-agents="harbor-7"]');
		const lines = [...list.querySelectorAll("[data-openspec-worker]")];
		assert.deepEqual(
			lines.map((line) => line.getAttribute("data-openspec-worker")),
			["fast/main", "fast/reviewer", "slow/main", "slow/reviewer"],
		);
		assert.deepEqual(
			lines.map((line) => line.getAttribute("data-state")),
			["idle", "needs-you", "needs-you", "working"],
		);
		assert.equal(has('[data-openspec-agents="harbor-7"] [data-openspec-worker="slow/other"]'), false);
		// The outside-project main heading keeps its actual state above its on-change subagent.
		const slowMain = need('[data-openspec-worker="slow/main"]');
		assert.equal(needIn(slowMain, "[data-openspec-worker-mark]").getAttribute("title"), "needs you");
		assert.equal(needIn(slowMain, "[data-openspec-worker-state]").textContent, "needs you");
		assert.equal(hasIn(slowMain, "[data-openspec-worker-subagent]"), false);
		assert.equal(hasIn(need('[data-openspec-worker="slow/reviewer"]'), "[data-openspec-worker-subagent]"), true);
	});

	it("shows an unnamed agent as Unnamed, named so for Open", async () => {
		const on = await open();
		const agents = [worker({ key: "s1", name: "", sessionName: "", state: "idle", changes: ["harbor-7"] })];
		on.render(show(provider(agents), <WorkList change="harbor-7" />));
		await untilPresent('[data-openspec-agents="harbor-7"]');
		assert.match(visible('[data-openspec-worker="s1"]'), /Unnamed/);
		const openButton = need('[data-openspec-open-worker="s1"]');
		assert.equal(openButton.getAttribute("aria-label"), "Open Unnamed");
	});
});

function Harness({
	project: shown,
	initial,
	onNewSession,
}: {
	readonly project: Project;
	readonly initial: SpotValue | undefined;
	readonly onNewSession?: ((change: Change) => Promise<void>) | undefined;
}) {
	const [spot, setSpot] = useState<SpotValue | undefined>(initial);
	return (
		<div style={{ overflowY: "auto" }}>
			<ProjectView
				folder={ROOT}
				go={(next) => setSpot(next)}
				methods={methods}
				onAction={async () => {}}
				onNew={async () => {}}
				onNewSession={onNewSession}
				read={shown}
				spot={spot}
			/>
		</div>
	);
}

async function pickNewSession(on: PageStandIns): Promise<HTMLElement> {
	await untilPresent("[data-openspec-more]");
	await on.user.click(need("[data-openspec-more]"));
	await untilPresent('[data-openspec-action="implement-new"]');
	return need('[data-openspec-action="implement-new"]');
}

describe("working view: a plan task without a change folder", () => {
	const planTasks = { plan: { path: PLAN_PATH, stamp: "p1", tasks: ["H8-BRIEF-20"] } };
	const agents = (key: string) =>
		provider([
			worker({
				key: "s1/architect",
				main: false,
				name: "h8-brief-20-architect",
				sessionName: "H8-BRIEF-20 brief",
				state: "working",
				changes: [key],
			}),
		]);

	it("shows the task id on the task chip in the Agents strip, the task row's badge and the task page's agents", async () => {
		const on = await open();
		on.render(
			<WorkingContext.Provider value={agents("H8-BRIEF-20")}>
				<Harness initial={{ list: "plan" }} project={project(planTasks)} />
			</WorkingContext.Provider>,
		);
		await untilPresent("[data-openspec-now]");
		assert.equal(has("[data-openspec-now] [data-openspec-change-link]"), false, "no change link for a task id");
		const chip = need('[data-openspec-now] [data-openspec-task-link="H8-BRIEF-20"]');
		assert.equal(chip.textContent, "H8-BRIEF-20");
		await on.user.click(chip);
		await untilPresent('[data-openspec-task-page="H8-BRIEF-20"]');
		await untilPresent('[data-openspec-agents="H8-BRIEF-20"]');
		assert.match(visible('[data-openspec-agents="H8-BRIEF-20"]'), /h8-brief-20-architect/);
		// The task row in its milestone carries the badge.
		await on.user.click(need("[data-openspec-back]"));
		await untilPresent('[data-openspec-milestone="P1"]');
		await on.user.click(need('[data-openspec-milestone="P1"]'));
		await untilPresent('[data-openspec-milestone-page="P1"]');
		const badge = need('[data-openspec-task="H8-BRIEF-20"] [data-openspec-working="H8-BRIEF-20"]');
		assert.match(badge.textContent ?? "", /h8-brief-20-architect/);
	});

	it("keeps the same mark once a change folder exists, with no duplicate chip", async () => {
		const on = await open();
		on.render(
			<WorkingContext.Provider value={agents("h8-brief-20")}>
				<Harness
					initial={{ list: "plan" }}
					key="with-change"
					project={project({ ...planTasks, changes: [change("h8-brief-20", 0, 2)] })}
				/>
			</WorkingContext.Provider>,
		);
		await untilPresent("[data-openspec-now]");
		const chips = [...document.querySelectorAll("[data-openspec-now] [data-openspec-task-link]")];
		assert.deepEqual(
			chips.map((one) => one.getAttribute("data-openspec-task-link")),
			["H8-BRIEF-20"],
		);
		assert.equal(has("[data-openspec-now] [data-openspec-change-link]"), false, "the change does not add a chip");
		await on.user.click(need('[data-openspec-now] [data-openspec-task-link="H8-BRIEF-20"]'));
		await untilPresent('[data-openspec-task-page="H8-BRIEF-20"]');
		await untilPresent('[data-openspec-agents="h8-brief-20"]');
		assert.match(visible('[data-openspec-agents="h8-brief-20"]'), /h8-brief-20-architect/);
		await on.user.click(need("[data-openspec-back]"));
		await untilPresent('[data-openspec-milestone="P1"]');
		await on.user.click(need('[data-openspec-milestone="P1"]'));
		await untilPresent('[data-openspec-milestone-page="P1"]');
		const badge = need('[data-openspec-task="H8-BRIEF-20"] [data-openspec-working="h8-brief-20"]');
		assert.match(badge.textContent ?? "", /h8-brief-20-architect/);
	});
});

describe("working view: Implement in a new session", () => {
	it("shows the item in More steps with a new-session action, and runs it without a note", async () => {
		const on = await open();
		const started: Change[] = [];
		on.render(
			<Harness
				initial={{ list: "active" }}
				onNewSession={async (each) => {
					started.push(each);
				}}
				project={project()}
			/>,
		);
		await untilPresent('[data-openspec-change="p2-b1-ship"]');
		await on.user.click(need('[data-openspec-change="p2-b1-ship"]'));
		const item = await pickNewSession(on);
		assert.match(item.textContent ?? "", /Implement in a new session/);
		await on.user.click(item);
		await waitFor(() => assert.equal(started.length, 1), WAIT);
		assert.equal(started[0]!.name, "p2-b1-ship");
		await new Promise((resolve) => setTimeout(resolve, 20));
		assert.equal(
			document.body.textContent?.includes("The command is in the message box") ?? false,
			false,
			"no note in the message box",
		);
	});

	it("is absent without the action, and once every task is ticked", async () => {
		const on = await open();
		on.render(<Harness initial={{ list: "active" }} project={project()} />);
		await untilPresent('[data-openspec-change="p2-b1-ship"]');
		await on.user.click(need('[data-openspec-change="p2-b1-ship"]'));
		await untilPresent("[data-openspec-more]");
		await on.user.click(need("[data-openspec-more]"));
		await untilPresent('[data-openspec-action="check"]');
		assert.equal(has('[data-openspec-action="implement-new"]'), false, "no new-session item without the action");
		// All tasks ticked: on an open change the item is hidden.
		on.render(
			<Harness
				initial={{ list: "active", item: "done-one" }}
				key="ticked"
				onNewSession={async () => {}}
				project={project()}
			/>,
		);
		await untilPresent('[data-openspec-open="done-one"]');
		await untilPresent("[data-openspec-more]");
		await on.user.click(need("[data-openspec-more]"));
		await untilPresent('[data-openspec-action="check"]');
		assert.equal(has('[data-openspec-action="implement-new"]'), false, "no new-session item once all is ticked");
	});

	it("shows a failure on the command's error line", async () => {
		const on = await open();
		on.render(
			<Harness
				initial={{ list: "active", item: "p2-b1-ship" }}
				onNewSession={async () => {
					throw new Error("A new session could not be started");
				}}
				project={project()}
			/>,
		);
		const item = await pickNewSession(on);
		await on.user.click(item);
		await untilPresent("[data-error-line]");
		assert.match(
			document.querySelector("[data-error-line]")?.textContent ?? "",
			/A new session could not be started/,
		);
	});
});

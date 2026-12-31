// Who works on what, with no server: which change an agent is on (its name, its worktree, its session's name) and
// what the views are told of it (state, order, who is left out).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import type { Archived, Change, Project } from "../contract.ts";
import { type Agent, changesFor, type Where, workersIn } from "../working.ts";
import type { Worker } from "../working-context.ts";

function change(name: string): Change {
	return {
		name,
		path: `/work/demo/openspec/changes/${name}`,
		root: "/work/demo",
		worktree: "",
		artifacts: [],
		done: 0,
		total: 0,
		modified: 0,
		stamp: "s",
		own: false,
	};
}

function project(names: readonly string[], over: Partial<Project> = {}): Project {
	return {
		kind: "ready",
		name: "Demo",
		root: "/work/demo",
		main: "/work/demo",
		store: "",
		worktrees: 1,
		commands: false,
		changes: names.map(change),
		archived: [],
		specs: [],
		live: true,
		...over,
	};
}

const session = "s1" as SessionId;
const main = "main" as ConversationKey;
const sub = "2" as ConversationKey;

function agent(over: Partial<Agent> = {}): Agent {
	return {
		session,
		sessionName: "Demo work",
		conversation: main,
		main: true,
		name: "Demo work",
		run: "busy",
		machine: "m1",
		folder: "/work/demo",
		...over,
	};
}

function where(names: readonly string[], over: Partial<Where> = {}, more: Partial<Project> = {}): Where {
	return { machine: "m1", folder: "/work/demo", project: project(names, more), ...over };
}

describe("which change an agent is on", () => {
	it("is nowhere on another machine, or with no folder", () => {
		const at = where(["dock-2-gate"], {}, { checkouts: [{ folder: "/work/demo", changes: [] }] });
		assert.equal(changesFor(agent({ machine: "m2", sessionName: "dock-2-gate" }), at), undefined);
		assert.equal(changesFor(agent({ folder: "", sessionName: "dock-2-gate" }), at), undefined);
	});

	it("compares folders by whole path segments, the deepest checkout winning", () => {
		const at = where(
			["dock-2-gate"],
			{},
			{
				checkouts: [
					{ folder: "/work/demo", changes: [] },
					{ folder: "/work/demo/.worktrees/dock-2-gate", changes: ["dock-2-gate"] },
				],
			},
		);
		assert.deepEqual(changesFor(agent({ folder: "/work/demo/src" }), at), []);
		assert.deepEqual(changesFor(agent({ folder: "/work/demo/.worktrees/dock-2-gate/src" }), at), ["dock-2-gate"]);
		// A sibling whose name only starts with the checkout's is not in it.
		assert.equal(changesFor(agent({ folder: "/work/demo-2" }), at), undefined);
	});

	it("finds an agent in the deepest of nested checkouts", () => {
		const at = where(
			["dock-2-gate"],
			{ folder: "/work/demo" },
			{
				checkouts: [
					{ folder: "/work/demo", changes: [] },
					{ folder: "/work/demo/inner", changes: [] },
					{ folder: "/work/demo/inner/tree", changes: ["dock-2-gate"] },
				],
			},
		);
		assert.deepEqual(changesFor(agent({ folder: "/work/demo/inner/tree/a/b" }), at), ["dock-2-gate"]);
		assert.deepEqual(changesFor(agent({ folder: "/work/demo/inner/x" }), at), []);
	});

	it("takes a store's code folder for a checkout of no change when none holds it", () => {
		const at = where(["dock-2-gate"], { folder: "/work/code" }, { main: "/work/store", checkouts: [] });
		assert.deepEqual(changesFor(agent({ folder: "/work/code" }), at), []);
		assert.deepEqual(changesFor(agent({ folder: "/work/code/src" }), at), []);
		assert.equal(changesFor(agent({ folder: "/work/elsewhere" }), at), undefined);
		// A matching name alone never brings an agent in.
		assert.equal(changesFor(agent({ folder: "/work/elsewhere", sessionName: "dock-2-gate" }), at), undefined);
	});

	it("knows the main folder alone when a project has no checkouts", () => {
		const at = where(["dock-2-gate"], {}, { checkouts: undefined });
		assert.deepEqual(changesFor(agent({ folder: "/work/demo/sub" }), at), []);
		assert.deepEqual(
			changesFor(agent({ folder: "/work/demo", sessionName: "DOCK-2 Gate", name: "DOCK-2 Gate" }), at),
			["dock-2-gate"],
		);
		assert.equal(changesFor(agent({ folder: "/work/other" }), at), undefined);
	});

	it("reads a subagent's own name before its worktree", () => {
		const at = where(
			["dock-2-gate", "dock-3-sign"],
			{},
			{ checkouts: [{ folder: "/work/demo/.worktrees/dock-3-sign", changes: ["dock-3-sign"] }] },
		);
		assert.deepEqual(
			changesFor(
				agent({
					main: false,
					conversation: sub,
					name: "dock-2-gate-reviewer",
					folder: "/work/demo/.worktrees/dock-3-sign",
				}),
				at,
			),
			["dock-2-gate"],
		);
	});

	it("takes the worktree of a main agent before its name", () => {
		const at = where(
			["dock-2-gate", "dock-3-sign"],
			{},
			{ checkouts: [{ folder: "/work/demo/.worktrees/dock-3-sign", changes: ["dock-3-sign"] }] },
		);
		assert.deepEqual(
			changesFor(
				agent({ sessionName: "DOCK-2 Gate", name: "DOCK-2 Gate", folder: "/work/demo/.worktrees/dock-3-sign" }),
				at,
			),
			["dock-3-sign"],
		);
	});

	it("looks at the session's name last: a main agent's own name, a subagent's session's", () => {
		const at = where(["dock-2-gate"], {}, { checkouts: [{ folder: "/work/demo", changes: [] }] });
		assert.deepEqual(changesFor(agent({ sessionName: "DOCK-2 Gate", name: "DOCK-2 Gate" }), at), ["dock-2-gate"]);
		assert.deepEqual(
			changesFor(agent({ main: false, conversation: sub, name: "helper", sessionName: "DOCK-2 Gate" }), at),
			["dock-2-gate"],
		);
		// A shortened subagent name counts for nothing, and its session's says nothing either.
		assert.deepEqual(
			changesFor(agent({ main: false, conversation: sub, name: "helper-h7", sessionName: "Review" }), at),
			[],
		);
	});

	it("matches names in full, folded, and never shortened or as a part of a word", () => {
		const at = where(["dock-2-gate"], {}, { checkouts: [{ folder: "/work/demo", changes: [] }] });
		const named = (sessionName: string) => changesFor(agent({ sessionName, name: sessionName }), at);
		assert.deepEqual(named("DOCK-2 Gate: fix the gate"), ["dock-2-gate"]);
		assert.deepEqual(named("dock_2_gate"), ["dock-2-gate"]);
		assert.deepEqual(named("work on dock-2-gatex"), []);
		assert.deepEqual(named("dock-2"), []);
		assert.deepEqual(named("gate review"), []);
	});

	it("separates names that are a prefix or a word of another", () => {
		const at = where(["dock-4", "dock-42", "dock-42-a"], {}, { checkouts: [{ folder: "/work/demo", changes: [] }] });
		const named = (sessionName: string) => changesFor(agent({ sessionName, name: sessionName }), at);
		assert.deepEqual(named("dock-42-filters"), ["dock-42"]);
		assert.deepEqual(named("dock-4x"), []);
		assert.deepEqual(named("dock-4 review"), ["dock-4"]);
		assert.deepEqual(named("dock-42-a review"), ["dock-42-a"]);
	});

	it("ignores a name without a digit or a dash, so docs is no docs-writer", () => {
		const at = where(["docs"], {}, { checkouts: [{ folder: "/work/demo", changes: [] }] });
		assert.deepEqual(changesFor(agent({ sessionName: "docs-writer", name: "docs-writer" }), at), []);
		assert.deepEqual(changesFor(agent({ sessionName: "docs", name: "docs" }), at), []);
	});

	it("does not match a change of another project", () => {
		const at = where(["dock-2-gate"], {}, { checkouts: [{ folder: "/work/demo", changes: [] }] });
		assert.deepEqual(changesFor(agent({ sessionName: "other-1-thing", name: "other-1-thing" }), at), []);
	});

	it("keeps all the changes a name names in full", () => {
		const at = where(["dock-2-gate", "dock-3-sign"], {}, { checkouts: [{ folder: "/work/demo", changes: [] }] });
		assert.deepEqual(
			changesFor(
				agent({
					main: false,
					conversation: sub,
					name: "dock-2-gate-reviewer-for-dock-3-sign",
					sessionName: "Review",
				}),
				at,
			),
			["dock-2-gate", "dock-3-sign"],
		);
	});

	it("keeps unrelated hits, even when one name is a prefix of another", () => {
		const tree = "/work/demo/.worktrees/dock-2-gate";
		const names = ["dock-2-gate", "dock-3-sign", "dock-4", "dock-42", "fix-1", "prefix-1"];
		const at = where(
			names,
			{},
			{
				checkouts: [
					{ folder: "/work/demo", changes: [] },
					{ folder: tree, changes: ["dock-2-gate"] },
				],
			},
		);
		const named = (name: string) => changesFor(agent({ main: false, conversation: sub, name, folder: tree }), at);
		assert.deepEqual(named("dock-2-gate-reviewer-for-dock-3-sign"), ["dock-2-gate", "dock-3-sign"]);
		assert.deepEqual(named("dock-4-and-dock-42-merge"), ["dock-4", "dock-42"]);
		assert.deepEqual(named("fix-1-and-prefix-1"), ["fix-1", "prefix-1"]);
	});

	it("keeps the one change a checkout is for where one name lies inside another; else the longer", () => {
		const names = ["harbor-7", "harbor-7-docs"];
		const named = (here: readonly string[]) => {
			const at = where(names, {}, { checkouts: [{ folder: "/work/demo", changes: [...here] }] });
			return changesFor(
				agent({ main: false, conversation: sub, name: "harbor-7-docs-writer", sessionName: "Harbor work" }),
				at,
			);
		};
		assert.deepEqual(named([]), ["harbor-7-docs"]);
		assert.deepEqual(named(["harbor-7"]), ["harbor-7"]);
		assert.deepEqual(named(["harbor-7-docs"]), ["harbor-7-docs"]);
	});
});

describe("plan tasks with no change folder yet", () => {
	const plan = (tasks: readonly string[]): Partial<Project> => ({
		plan: { path: "/work/demo/PLAN.md", stamp: "p1", tasks: [...tasks] },
	});
	const mainFolder = { checkouts: [{ folder: "/work/demo", changes: [] as string[] }] };
	const worktree = (name: string, branch: string) => ({
		checkouts: [
			{ folder: "/work/demo", changes: [] as string[] },
			{ folder: `/work/demo/.worktrees/${name}`, changes: [] as string[], worktree: name, branch },
		],
	});
	const gone = (id: string, name: string): Archived => ({
		id,
		name,
		date: "2026-12-01",
		path: `/work/demo/openspec/changes/archive/${id}`,
		artifacts: [],
		done: 0,
		total: 0,
		stamp: "a1",
	});

	it("marks a task by a subagent's name, a session's name, and a worktree's folder or branch", () => {
		const at = where(["dock-2-gate"], {}, { ...plan(["H8-BRIEF-20"]), ...mainFolder });
		assert.deepEqual(
			changesFor(
				agent({ main: false, conversation: sub, name: "h8-brief-20-architect", sessionName: "Dock brief" }),
				at,
			),
			["H8-BRIEF-20"],
		);
		assert.deepEqual(changesFor(agent({ sessionName: "H8-BRIEF-20 brief", name: "H8-BRIEF-20 brief" }), at), [
			"H8-BRIEF-20",
		]);
		const folder = "/work/demo/.worktrees/h8-brief-20";
		const byFolder = where([], {}, { ...plan(["H8-BRIEF-20"]), ...worktree("h8-brief-20", "main-work") });
		assert.deepEqual(changesFor(agent({ folder, sessionName: "Dock brief", name: "Dock brief" }), byFolder), [
			"H8-BRIEF-20",
		]);
		const byBranch = where([], {}, { ...plan(["H8-BRIEF-20"]), ...worktree("brief-work", "anna/h8-brief-20") });
		assert.deepEqual(
			changesFor(
				agent({ folder: "/work/demo/.worktrees/brief-work", sessionName: "Dock brief", name: "Dock brief" }),
				byBranch,
			),
			["H8-BRIEF-20"],
		);
	});

	it("does not match a task id's prefix, nor let a bare milestone take it on", () => {
		const at = where([], {}, { ...plan(["H8-BRIEF-20", "H8-BRIEF-2"]), ...mainFolder });
		assert.deepEqual(changesFor(agent({ sessionName: "H8-BRIEF-2 work", name: "H8-BRIEF-2 work" }), at), [
			"H8-BRIEF-2",
		]);
		assert.deepEqual(
			changesFor(
				agent({ main: false, conversation: sub, name: "h8-brief-2-reviewer", sessionName: "Dock brief" }),
				at,
			),
			["H8-BRIEF-2"],
		);
		assert.deepEqual(changesFor(agent({ sessionName: "H8", name: "H8" }), at), []);
		const only20 = where(["dock-2-gate"], {}, { ...plan(["H8-BRIEF-20"]), ...mainFolder });
		assert.deepEqual(changesFor(agent({ sessionName: "h8-brief-2 work", name: "h8-brief-2 work" }), only20), []);
		assert.deepEqual(changesFor(agent({ sessionName: "H8", name: "H8" }), only20), []);
		const byFolder = where([], {}, { ...plan(["H8-BRIEF-20"]), ...worktree("h8-brief-2", "h8-brief-2") });
		assert.deepEqual(
			changesFor(
				agent({ folder: "/work/demo/.worktrees/h8-brief-2", sessionName: "Dock brief", name: "Dock brief" }),
				byFolder,
			),
			[],
		);
	});

	it("takes a worktree named exactly a task id instead of the checkout's issue-number change", () => {
		const at = where(
			["dock-42-a"],
			{},
			{
				...plan(["DOCK-42-B"]),
				checkouts: [
					{ folder: "/work/demo", changes: [] },
					{
						folder: "/work/demo/.worktrees/dock-42-b",
						changes: ["dock-42-a"],
						worktree: "dock-42-b",
						branch: "dock-42-b",
					},
				],
			},
		);
		const tree = "/work/demo/.worktrees/dock-42-b";
		const inTree = (name: string) => changesFor(agent({ folder: tree, sessionName: "Dock brief", name }), at);
		assert.deepEqual(inTree("Dock brief"), ["DOCK-42-B"]);
		assert.deepEqual(inTree("dock-42-b-writer"), ["DOCK-42-B"]);
		// A branch named exactly the task id counts too.
		const byBranch = where(
			["dock-42-a"],
			{},
			{
				...plan(["DOCK-42-B"]),
				checkouts: [
					{ folder: "/work/demo", changes: [] },
					{
						folder: "/work/demo/.worktrees/brief-tree",
						changes: ["dock-42-a"],
						worktree: "brief-tree",
						branch: "anna/dock-42-b",
					},
				],
			},
		);
		assert.deepEqual(
			changesFor(
				agent({ folder: "/work/demo/.worktrees/brief-tree", sessionName: "Dock brief", name: "Dock brief" }),
				byBranch,
			),
			["DOCK-42-B"],
		);
	});

	it("is one mark once a change folder exists, and none for an archived change", () => {
		const withChange = where(
			["h8-brief-20"],
			{},
			{
				...plan(["H8-BRIEF-20"]),
				checkouts: [
					{ folder: "/work/demo", changes: [] },
					{
						folder: "/work/demo/.worktrees/h8-brief-20",
						changes: ["h8-brief-20"],
						worktree: "h8-brief-20",
						branch: "h8-brief-20",
					},
				],
			},
		);
		assert.deepEqual(
			changesFor(
				agent({ main: false, conversation: sub, name: "h8-brief-20-architect", sessionName: "Dock brief" }),
				withChange,
			),
			["h8-brief-20"],
		);
		assert.deepEqual(
			changesFor(
				agent({ folder: "/work/demo/.worktrees/h8-brief-20", sessionName: "Dock brief", name: "Dock brief" }),
				withChange,
			),
			["h8-brief-20"],
		);
		// A task id that is the change folder's prefix: the same mark, once.
		const slice = where(["h8-brief-20-slices"], {}, { ...plan(["H8-BRIEF-20"]), ...mainFolder });
		assert.deepEqual(
			changesFor(
				agent({ main: false, conversation: sub, name: "h8-brief-20-architect", sessionName: "Dock brief" }),
				slice,
			),
			["h8-brief-20-slices"],
		);
		const archived = where(
			[],
			{},
			{ ...plan(["H8-BRIEF-20"]), archived: [gone("2026-12-01-h8-brief-20", "h8-brief-20")], ...mainFolder },
		);
		assert.deepEqual(
			changesFor(agent({ sessionName: "H8-BRIEF-20 brief", name: "H8-BRIEF-20 brief" }), archived),
			[],
		);
	});
});

describe("the agents the views are told of", () => {
	const at = where(
		["dock-2-gate", "dock-3-sign"],
		{},
		{
			checkouts: [
				{ folder: "/work/demo", changes: [] },
				{ folder: "/work/demo/.worktrees/dock-2-gate", changes: ["dock-2-gate"] },
			],
		},
	);

	it("puts asking first, then failed, working, idle, each by name", () => {
		const tree = "/work/demo/.worktrees/dock-2-gate";
		const worker = (session: string, name: string, run: Agent["run"]) =>
			agent({ session: session as SessionId, conversation: sub, main: false, name, run, folder: tree });
		const agents: Agent[] = [
			worker("s1", "zoe", "busy"),
			worker("s2", "bea", "busy"),
			worker("s3", "ada", "failed"),
			worker("s4", "cato", "idle"),
			worker("s5", "dora", "failed"),
			// An idle main agent on no change is kept, so a session's main sits above its subagents.
			agent({ session: "s6" as SessionId, name: "eve", run: "idle", folder: "/work/demo" }),
		];
		const workers = workersIn(agents, new Set(["s5/2"]), at);
		assert.deepEqual(
			workers.map((w) => `${w.state}:${w.name}`),
			["needs-you:dora", "failed:ada", "working:bea", "working:zoe", "idle:cato", "idle:Demo work"],
		);
		const states = workers.map((w) => w.state);
		assert.deepEqual(
			states,
			[...states].sort((a, b) => rank(a) - rank(b)),
		);
	});

	it("shows an asking agent that is idle, and one that is busy or failed, as needs you", () => {
		const folder = "/work/demo/.worktrees/dock-2-gate";
		const one = (run: Agent["run"], asking: boolean) =>
			workersIn(
				[agent({ main: false, conversation: sub, name: "dock-2-gate-dev", run, folder })],
				asking ? new Set(["s1/2"]) : new Set(),
				at,
			)[0]!;
		assert.equal(one("idle", true).state, "needs-you");
		assert.equal(one("busy", true).state, "needs-you");
		assert.equal(one("failed", true).state, "needs-you");
		assert.equal(one("failed", false).state, "failed");
		assert.equal(one("busy", false).state, "working");
	});

	it("leaves out an idle subagent on no change, and any agent not in the project, but keeps an idle main", () => {
		const onMain = agent({ run: "idle", folder: "/work/demo" });
		const idleSub = agent({
			main: false,
			conversation: sub,
			name: "quiet-one",
			run: "idle",
			folder: "/work/demo",
		});
		assert.deepEqual(workersIn([idleSub], new Set(), at), []);
		assert.deepEqual(
			workersIn([onMain], new Set(), at).map((w) => [w.key, w.main, w.state, w.changes]),
			[["s1/main", true, "idle", []]],
		);
		assert.equal(workersIn([{ ...onMain, run: "busy" }], new Set(), at)[0]!.changes.length, 0);
		assert.deepEqual(
			workersIn([agent({ machine: "m2", folder: "/work/demo/.worktrees/dock-2-gate" })], new Set(), at),
			[],
		);
		assert.deepEqual(workersIn([agent({ folder: "/work/elsewhere" })], new Set(), at), []);
	});

	it("groups each session's main agent first, even while idle, under the session's most pressing state", () => {
		const tree = "/work/demo/.worktrees/dock-2-gate";
		const alpha = "alpha" as SessionId;
		const beta = "beta" as SessionId;
		const gamma = "gamma" as SessionId;
		const agents: Agent[] = [
			agent({ session: alpha, sessionName: "Alpha work", run: "idle", folder: "/work/demo" }),
			agent({
				session: alpha,
				conversation: "2" as ConversationKey,
				main: false,
				name: "alpha-tester",
				run: "failed",
				folder: tree,
			}),
			agent({
				session: alpha,
				conversation: "3" as ConversationKey,
				main: false,
				name: "alpha-builder",
				run: "busy",
				folder: tree,
			}),
			agent({
				session: alpha,
				conversation: "4" as ConversationKey,
				main: false,
				name: "alpha-reviewer",
				run: "idle",
				folder: tree,
			}),
			agent({ session: beta, sessionName: "Beta work", run: "failed", folder: "/work/demo" }),
			agent({
				session: beta,
				conversation: "2" as ConversationKey,
				main: false,
				name: "beta-builder",
				run: "busy",
				folder: tree,
			}),
			agent({ session: gamma, sessionName: "Gamma work", run: "idle", folder: "/work/demo" }),
		];
		const workers = workersIn(agents, new Set(["alpha/4"]), at);
		assert.deepEqual(
			workers.map((w) => [w.key, w.state]),
			[
				["alpha/main", "idle"],
				["alpha/4", "needs-you"],
				["alpha/2", "failed"],
				["alpha/3", "working"],
				["beta/main", "failed"],
				["beta/2", "working"],
				["gamma/main", "idle"],
			],
		);
	});

	it("adds an outside-project main as a heading above its session's subagent, sorting as idle", () => {
		const tree = "/work/demo/.worktrees/dock-2-gate";
		const beta = "beta" as SessionId;
		const cedar = "cedar" as SessionId;
		const agents: Agent[] = [
			agent({ session: beta, sessionName: "Beta work", run: "busy", folder: "/work/elsewhere" }),
			agent({
				session: beta,
				conversation: sub,
				main: false,
				name: "zulu-builder",
				run: "busy",
				folder: tree,
			}),
			agent({ session: cedar, sessionName: "Cedar work", run: "busy", folder: "/work/demo" }),
		];
		const workers = workersIn(agents, new Set(), at);
		assert.deepEqual(
			workers.map((w) => [w.key, w.state, w.changes, w.main, w.inProject]),
			[
				["cedar/main", "working", [], true, true],
				["beta/main", "working", [], true, false],
				["beta/2", "working", ["dock-2-gate"], false, true],
			],
		);
		assert.equal(workers[1]?.name, "Beta work");
	});

	it("lists every agent on one change, with its key, session name and changes", () => {
		const folder = "/work/demo/.worktrees/dock-2-gate";
		const workers = workersIn(
			[
				agent({
					main: false,
					conversation: "2" as ConversationKey,
					name: "dock-2-gate-developer",
					run: "busy",
					folder,
				}),
				agent({
					main: false,
					conversation: "3" as ConversationKey,
					name: "dock-2-gate-reviewer",
					run: "idle",
					folder,
				}),
			],
			new Set(["s1/3"]),
			at,
		);
		assert.deepEqual(
			workers.map((w) => [w.key, w.state, w.changes]),
			[
				["s1/3", "needs-you", ["dock-2-gate"]],
				["s1/2", "working", ["dock-2-gate"]],
			],
		);
		assert.equal(workers[0]!.sessionName, "Demo work");
		assert.equal(workers[0]!.main, false);
	});
});

/** Where a state sorts in the strip: needs you, failed, working, idle. */
function rank(state: Worker["state"]): number {
	return ["needs-you", "failed", "working", "idle"].indexOf(state);
}

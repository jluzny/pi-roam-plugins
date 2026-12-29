// Who works on what, with no server: which change an agent is on (its name, its worktree, its session's name) and
// what the views are told of it (state, order, who is left out).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import type { Change, Project } from "../contract.ts";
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
			// Idle on the main folder and on no change: left out.
			agent({ session: "s6" as SessionId, name: "eve", run: "idle", folder: "/work/demo" }),
		];
		const workers = workersIn(agents, new Set(["s5/2"]), at);
		assert.deepEqual(
			workers.map((w) => `${w.state}:${w.name}`),
			["needs-you:dora", "failed:ada", "working:bea", "working:zoe", "idle:cato"],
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

	it("leaves out an idle agent on no change, and any agent not in the project", () => {
		const onMain = agent({ run: "idle", folder: "/work/demo" });
		assert.deepEqual(workersIn([onMain], new Set(), at), []);
		assert.equal(workersIn([{ ...onMain, run: "busy" }], new Set(), at)[0]!.changes.length, 0);
		assert.deepEqual(
			workersIn([agent({ machine: "m2", folder: "/work/demo/.worktrees/dock-2-gate" })], new Set(), at),
			[],
		);
		assert.deepEqual(workersIn([agent({ folder: "/work/elsewhere" })], new Set(), at), []);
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

// Who works on what: from what the page read of a project's sessions (each agent's name, state and folder) and the
// project's checkouts, which change each agent is on. Pure: no React, no reads.

import type { SessionId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import type { Project } from "./contract.ts";
import { changeIndex, matchChangeIn } from "./plan/index.ts";
import { bySessions, sortedWorkers, type Worker, type WorkState } from "./working-context.ts";

/** An agent as the page read it: its session and conversation, its name, run and where it works. */
export type Agent = {
	readonly session: SessionId;
	readonly sessionName: string;
	readonly conversation: ConversationKey;
	readonly main: boolean;
	readonly name: string;
	readonly run: "busy" | "failed" | "idle"; // `stopped` counts as idle
	readonly machine: string; // "" with `folder` "": it works nowhere, or hasn't reported yet
	readonly folder: string;
};

/** The project as shown: `folder` is the one it was opened by. */
export type Where = { readonly machine: string; readonly folder: string; readonly project: Project };

/** Lower case, every run of other characters one `-`, none at the ends. */
function folded(text: string): string {
	return text
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "");
}

/** Whether `folder` is `base` or lies below it, compared by whole path segments. */
function holds(base: string, folder: string): boolean {
	const top = base.length > 1 && base.endsWith("/") ? base.slice(0, -1) : base;
	return folder === top || (top === "/" ? folder.startsWith("/") : folder.startsWith(`${top}/`));
}

/** A thing an agent can be on: an open change (its name is the key) or, without a change folder yet, a plan task. */
type Target = { readonly key: string; readonly name: string };

/** A checkout as the project shows it: its folder, the changes the server says it is for, and a worktree's names. */
type CheckoutAt = {
	readonly folder: string;
	readonly changes: readonly string[];
	readonly worktree?: string | undefined;
	readonly branch?: string | undefined;
};

/** Whether two target names' folded forms overlap on whole dash-separated words: one lies inside the other. */
function overlaps(a: string, b: string): boolean {
	const fa = folded(a);
	const fb = folded(b);
	if (fa === fb) return false;
	return `-${fb}-`.includes(`-${fa}-`) || `-${fa}-`.includes(`-${fb}-`);
}

/** Between two overlapping hits, whether `a` wins: the one `here` names, else the longer. */
function beats(a: Target, b: Target, here: ReadonlySet<string>): boolean {
	const ownA = here.has(a.key);
	const ownB = here.has(b.key);
	if (ownA !== ownB) return ownA;
	const lenA = folded(a.name).length;
	const lenB = folded(b.name).length;
	return lenA !== lenB && lenA > lenB;
}

/**
 * The keys of the targets `text` names in full (case-folded, whole dash-separated words); `here`: the keys the
 * checkout is for. Only two hits that overlap on whole dash-separated words compete: the one `here` names wins, else
 * the longer; unrelated hits all stay, and two names of one mark (a change and its task) are one.
 */
function namedTargets(text: string, targets: readonly Target[], here: ReadonlySet<string>): readonly string[] {
	const hay = `-${folded(text)}-`;
	if (hay === "--") return [];
	const hits = targets.filter((one) => /[0-9-]/.test(one.name) && hay.includes(`-${folded(one.name)}-`));
	if (hits.length === 0) return [];
	const kept = hits.filter(
		(hit) => !hits.some((other) => other !== hit && overlaps(hit.name, other.name) && beats(other, hit, here)),
	);
	return [...new Set(kept.map((one) => one.key))];
}

/** What an agent may be on, built once per recompute: every target, the plan tasks, and the tasks with no folder. */
type Targets = {
	readonly all: readonly Target[];
	readonly tasks: readonly Target[];
	readonly bare: readonly Target[];
};

/**
 * What an agent may be on: the open changes, and the plan's tasks. A task whose change folder exists is that change
 * (its key), so the two are one mark and a change folder that appears later changes nothing; an archived change marks
 * no agent, and a task without a change folder is its own mark (its id).
 */
function targetsOf(project: Project): Targets {
	const changes = project.changes.map(({ name }) => name);
	const index = changeIndex(
		changes,
		project.archived.map(({ id }) => id),
	);
	const all: Target[] = [];
	const tasks: Target[] = [];
	const bare: Target[] = [];
	const added = new Set<string>();
	const add = (target: Target, task: boolean): void => {
		if (task) tasks.push(target);
		const mark = `${target.key}\n${folded(target.name)}`;
		if (added.has(mark)) return;
		added.add(mark);
		all.push(target);
	};
	for (const name of changes) add({ key: name, name }, false);
	const seen = new Set<string>();
	for (const id of project.plan?.tasks ?? []) {
		if (seen.has(id)) continue;
		seen.add(id);
		const owned = matchChangeIn(id, index);
		if (owned?.archived === true) continue;
		const target: Target = { key: owned === null ? id : owned.name, name: id };
		if (owned === null) bare.push(target);
		add(target, true);
	}
	return { all, tasks, bare };
}

/** The changes or plan tasks `agent` is on (their keys) against `targets`; `undefined`: not in this project. */
function changesIn(agent: Agent, where: Where, targets: Targets): readonly string[] | undefined {
	if (agent.machine !== where.machine || agent.folder === "") return undefined;
	const { project } = where;
	const listed: readonly CheckoutAt[] = project.checkouts ?? [{ folder: project.main, changes: [] }];
	const bases = listed.some(({ folder }) => holds(folder, where.folder))
		? listed
		: [...listed, { folder: where.folder, changes: [] }];
	// The deepest checkout holding its folder: a worktree may lie inside the main folder.
	let at: CheckoutAt | undefined;
	for (const checkout of bases) {
		if (!holds(checkout.folder, agent.folder)) continue;
		if (at === undefined || checkout.folder.length > at.folder.length) at = checkout;
	}
	if (at === undefined) return undefined;
	const texts = at.worktree === undefined || at.worktree === "" ? [] : [at.worktree, at.branch ?? ""];
	// A worktree whose folder or branch is exactly a task id with no change folder is that task, not the checkout's
	// issue-number match (`dev-42-b` for `DEV-42-B` beside a change `dev-42-a`).
	const exact = targets.bare.filter((task) => {
		const id = folded(task.name);
		return texts.some((text) =>
			[text, text.split("/").at(-1) ?? ""].some((part) => part !== "" && folded(part) === id),
		);
	});
	// What the checkout is for: the changes the server resolved for it (unless `exact`), and the plan tasks its
	// folder or branch names.
	const here = new Set<string>(exact.length > 0 ? exact.map((one) => one.key) : at.changes);
	for (const text of texts) for (const key of namedTargets(text, targets.tasks, here)) here.add(key);
	const atKeys = [...here];
	// A subagent's own name comes before its worktree; a main agent's name is looked at last.
	if (!agent.main) {
		const named = namedTargets(agent.name, targets.all, here);
		if (named.length > 0) return named;
	}
	if (atKeys.length > 0) return atKeys;
	const named = namedTargets(agent.main ? agent.name : agent.sessionName, targets.all, here);
	if (named.length > 0) return named;
	return [];
}

/** The changes or plan tasks `agent` is on (their keys); `undefined`: it isn't in this project. */
export function changesFor(agent: Agent, where: Where): readonly string[] | undefined {
	return changesIn(agent, where, targetsOf(where.project));
}

/** The project's agents as the views show them; `asking`: the keys (`Worker.key`) of those who asked the reader. */
export function workersIn(agents: readonly Agent[], asking: ReadonlySet<string>, where: Where): readonly Worker[] {
	const workers: Worker[] = [];
	const targets = targetsOf(where.project);
	const stateOf = (agent: Agent, key: string): WorkState =>
		asking.has(key) ? "needs-you" : agent.run === "failed" ? "failed" : agent.run === "busy" ? "working" : "idle";
	const rawMains = new Map<SessionId, Agent>();
	for (const agent of agents) {
		if (agent.main && !rawMains.has(agent.session)) rawMains.set(agent.session, agent);
	}
	for (const agent of agents) {
		const changes = changesIn(agent, where, targets);
		if (changes === undefined) continue;
		const key = `${agent.session}/${agent.conversation}`;
		const state = stateOf(agent, key);
		// An idle subagent on no change is left out; a session's main agent stays so its subagents have it above them.
		if (state === "idle" && changes.length === 0 && !agent.main) continue;
		workers.push({
			key,
			session: agent.session,
			conversation: agent.conversation,
			main: agent.main,
			name: agent.main ? agent.sessionName : agent.name,
			sessionName: agent.sessionName,
			state,
			changes,
			inProject: true,
		});
	}
	// A session with in-project agents but a main agent outside the project (another machine, no folder, or outside
	// the checkouts) still gets a heading row for it, with no changes and its actual state; it sorts as idle.
	const listed = new Set(workers.map((one) => one.session));
	const withMain = new Set(workers.filter((one) => one.main).map((one) => one.session));
	for (const session of listed) {
		if (withMain.has(session)) continue;
		const agent = rawMains.get(session);
		if (agent === undefined) continue;
		const key = `${agent.session}/${agent.conversation}`;
		workers.push({
			key,
			session: agent.session,
			conversation: agent.conversation,
			main: true,
			name: agent.sessionName,
			sessionName: agent.sessionName,
			state: stateOf(agent, key),
			changes: [],
			inProject: false,
		});
	}
	return bySessions(sortedWorkers(workers));
}

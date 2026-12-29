// Who works on what: from what the page read of a project's sessions (each agent's name, state and folder) and the
// project's checkouts, which change each agent is on. Pure: no React, no reads.

import type { SessionId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import type { Project } from "./contract.ts";
import type { Worker, WorkState } from "./working-context.ts";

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

/** Whether two changes' folded names overlap on whole dash-separated words: one lies inside the other. */
function overlaps(a: string, b: string): boolean {
	const fa = folded(a);
	const fb = folded(b);
	if (fa === fb) return false;
	return `-${fb}-`.includes(`-${fa}-`) || `-${fa}-`.includes(`-${fb}-`);
}

/** Between two overlapping hits, whether `a` wins: the one `here` names, else the longer. */
function beats(a: string, b: string, here: readonly string[]): boolean {
	const ownA = here.includes(a);
	const ownB = here.includes(b);
	if (ownA !== ownB) return ownA;
	const lenA = folded(a).length;
	const lenB = folded(b).length;
	return lenA !== lenB && lenA > lenB;
}

/**
 * The open changes `text` names in full; `here`: the changes the checkout is for. Only two hits that overlap on whole
 * dash-separated words compete: the one `here` names wins, else the longer; unrelated hits all stay.
 */
function changesNamed(text: string, names: readonly string[], here: readonly string[]): readonly string[] {
	const hay = `-${folded(text)}-`;
	if (hay === "--") return [];
	const hits = names.filter((name) => /[0-9-]/.test(name) && hay.includes(`-${folded(name)}-`));
	if (hits.length === 0) return [];
	return hits.filter((hit) => !hits.some((other) => other !== hit && overlaps(hit, other) && beats(other, hit, here)));
}

/** The open changes `agent` works on; `undefined`: it isn't in this project. */
export function changesFor(agent: Agent, where: Where): readonly string[] | undefined {
	if (agent.machine !== where.machine || agent.folder === "") return undefined;
	const { project } = where;
	const listed: readonly { readonly folder: string; readonly changes: readonly string[] }[] = project.checkouts ?? [
		{ folder: project.main, changes: [] },
	];
	const bases = listed.some(({ folder }) => holds(folder, where.folder))
		? listed
		: [...listed, { folder: where.folder, changes: [] }];
	// The deepest checkout holding its folder: a worktree may lie inside the main folder.
	let at: { readonly folder: string; readonly changes: readonly string[] } | undefined;
	for (const checkout of bases) {
		if (!holds(checkout.folder, agent.folder)) continue;
		if (at === undefined || checkout.folder.length > at.folder.length) at = checkout;
	}
	if (at === undefined) return undefined;
	const names = project.changes.map(({ name }) => name);
	// A subagent's own name comes before its worktree; a main agent's name is looked at last.
	if (!agent.main) {
		const named = changesNamed(agent.name, names, at.changes);
		if (named.length > 0) return named;
	}
	if (at.changes.length > 0) return [...at.changes];
	const named = changesNamed(agent.main ? agent.name : agent.sessionName, names, at.changes);
	if (named.length > 0) return named;
	return [];
}

/** What a state comes before: needs you, failed, working, idle. */
const ORDER: Readonly<Record<WorkState, number>> = { "needs-you": 0, failed: 1, working: 2, idle: 3 };

/** The project's agents as the views show them; `asking`: the keys (`Worker.key`) of those who asked the reader. */
export function workersIn(agents: readonly Agent[], asking: ReadonlySet<string>, where: Where): readonly Worker[] {
	const workers: Worker[] = [];
	for (const agent of agents) {
		const changes = changesFor(agent, where);
		if (changes === undefined) continue;
		const key = `${agent.session}/${agent.conversation}`;
		const state: WorkState = asking.has(key)
			? "needs-you"
			: agent.run === "failed"
				? "failed"
				: agent.run === "busy"
					? "working"
					: "idle";
		if (state === "idle" && changes.length === 0) continue;
		workers.push({
			key,
			session: agent.session,
			conversation: agent.conversation,
			main: agent.main,
			name: agent.main ? agent.sessionName : agent.name,
			sessionName: agent.sessionName,
			state,
			changes,
		});
	}
	return workers.sort(
		(a, b) =>
			ORDER[a.state] - ORDER[b.state] ||
			a.name.localeCompare(b.name) ||
			a.sessionName.localeCompare(b.sessionName) ||
			a.key.localeCompare(b.key),
	);
}

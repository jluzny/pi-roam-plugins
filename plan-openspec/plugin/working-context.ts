// Who works on what in the project shown: what `WorkingHere` (`working-here.tsx`) finds out and the views draw
// (`working-view.tsx`). Without a provider nobody does.

import type { SessionId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { createContext, useContext } from "react";

/** What an agent does, the first that is true: it asked the reader something, its run failed, it works, or none. */
export type WorkState = "needs-you" | "failed" | "working" | "idle";

/** An agent of the project: a session's main one or a subagent. */
export type Worker = {
	/** `<session>/<conversation>`. */
	readonly key: string;
	readonly session: SessionId;
	readonly conversation: ConversationKey;
	/** Whether it is its session's main agent. */
	readonly main: boolean;
	/** The subagent's name, or the session's for its main agent (`""`: it has none). */
	readonly name: string;
	/** Its session's name (`""`: it has none). */
	readonly sessionName: string;
	readonly state: WorkState;
	/** The open changes it works on, by name; none: it works in the project on none that is known. */
	readonly changes: readonly string[];
	/**
	 * Whether the agent is in the project; false only for a heading row of a session's main agent outside the
	 * project (on another machine, in no folder, or outside the checkouts), which has no changes and does not raise
	 * its session's priority.
	 */
	readonly inProject?: boolean;
};

/** The project's agents, and how to go to one. */
export type Working = {
	/**
	 * By session: each session sits where its most pressing in-project agent sorts it (needs you, failed, working,
	 * idle, then by name), its main agent first (even while idle, or as a heading row outside the project), then its
	 * subagents in that order. A subagent on no change is here only while not idle.
	 */
	readonly workers: readonly Worker[];
	readonly open: (worker: Worker) => void;
};

/** Nobody works. */
export const NOBODY: Working = { workers: [], open: () => {} };

export const WorkingContext = createContext<Working>(NOBODY);

/** The project's agents (see `Working`). */
export function useWorking(): Working {
	return useContext(WorkingContext);
}

/** The agents of `workers` on change `change`, in their order. */
export function workersOn(workers: readonly Worker[], change: string): readonly Worker[] {
	return workers.filter(({ changes }) => changes.includes(change));
}

/** What a state comes before: needs you, failed, working, idle. */
const ORDER: Readonly<Record<WorkState, number>> = { "needs-you": 0, failed: 1, working: 2, idle: 3 };

/**
 * The agents of `workers` in the order the views sort them: needs you, failed, working, idle, each by name, session
 * name and key. An outside-project heading sorts as idle so it does not raise its session's priority.
 */
export function sortedWorkers(workers: readonly Worker[]): readonly Worker[] {
	const rank = (worker: Worker): number => (worker.inProject === false ? ORDER.idle : ORDER[worker.state]);
	return [...workers].sort(
		(a, b) =>
			rank(a) - rank(b) ||
			a.name.localeCompare(b.name) ||
			a.sessionName.localeCompare(b.sessionName) ||
			a.key.localeCompare(b.key),
	);
}

/**
 * The agents of `workers` by session: each session's main agent first, then its subagents in the order given (the
 * state and name order of the flat list), and the sessions in the order they first appear. Called on the sorted flat
 * list, it keeps each session where its most pressing agent put it.
 */
export function bySessions(workers: readonly Worker[]): readonly Worker[] {
	const sessions: SessionId[] = [];
	const groups = new Map<SessionId, Worker[]>();
	for (const worker of workers) {
		const group = groups.get(worker.session);
		if (group === undefined) {
			sessions.push(worker.session);
			groups.set(worker.session, [worker]);
		} else {
			group.push(worker);
		}
	}
	const out: Worker[] = [];
	for (const session of sessions) {
		const group = groups.get(session) ?? [];
		out.push(...group.filter((one) => one.main), ...group.filter((one) => !one.main));
	}
	return out;
}

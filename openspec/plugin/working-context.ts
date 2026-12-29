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
};

/** The project's agents, and how to go to one. */
export type Working = {
	/** Needs-you first, then failed, working, idle; each by name. One on no change is here only while not idle. */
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

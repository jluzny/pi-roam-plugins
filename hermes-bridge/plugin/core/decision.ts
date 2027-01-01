// What saves and what waits (docs/design.md §4): the one table of how a call is handled, by mode, origin and part. Pure.

import type { Mode, WorkerOrigin } from "../contract.ts";
import type { MemoryChange } from "../interface.ts";

/**
 * What happens to a call:
 * - `save`: run now and record it with Undo (a saved change);
 * - `wait`: record it as `waiting` for a person to approve;
 * - `run-unlogged`: call the backend without a change row (a provider tool ending in `_recall`);
 * - `run-logged`: call the backend now, record it as saved, with no Undo (another provider tool in `like-hermes`).
 */
export type Decision = "save" | "wait" | "run-unlogged" | "run-logged";

export type DecisionInput =
	| {
			readonly part: "memory";
			readonly mode: Mode;
			readonly origin: WorkerOrigin;
			readonly changes: readonly MemoryChange[];
	  }
	| { readonly part: "skills"; readonly mode: Mode; readonly origin: WorkerOrigin }
	| { readonly part: "provider"; readonly mode: Mode; readonly origin: WorkerOrigin; readonly tool: string };

/**
 * One call's decision (`docs/design.md` §4): memory and skills wait in `ask-first` and `manual` and save in `like-hermes`;
 * a provider tool ending in `_recall` runs unlogged in every mode; another provider tool waits in `ask-first` and
 * `manual` and runs logged (no Undo) in `like-hermes`. A review follows the same table, except that in `like-hermes`
 * its memory `patch`/`remove` and its provider tools other than `_recall`/`_remember` still wait.
 */
export function decideChange(input: DecisionInput): Decision {
	if (input.part === "provider") {
		if (input.tool.endsWith("_recall")) return "run-unlogged";
		if (input.mode !== "like-hermes") return "wait";
		if (input.origin === "review" && !input.tool.endsWith("_remember")) return "wait";
		return "run-logged";
	}
	if (input.mode !== "like-hermes") return "wait";
	if (input.part === "memory" && input.origin === "review" && !input.changes.every((change) => change.do === "add")) {
		return "wait";
	}
	return "save";
}

/**
 * The line manual mode tells the agents (docs/design.md §4: "Manual also tells the agent to change something only when a
 * person asks"). The worker can put it in its tool descriptions; `undefined` in the other modes. The automatic
 * review is off in manual mode.
 */
export function modeInstruction(mode: Mode): string | undefined {
	if (mode !== "manual") return undefined;
	return "In manual mode, change memory or skills only when a person asks you to.";
}

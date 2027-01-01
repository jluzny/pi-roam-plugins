// What saves and what waits (docs/design.md §4): the one table of how a call is handled, by mode and part. Pure.
//
// `like-hermes` does what Hermes does: everything saves at once, but a review's patch or removal of a memory file.
// `ask-first` and `manual` save nothing without a person.

import type { Mode, WorkerOrigin } from "../contract.ts";
import type { MemoryChange } from "../interface.ts";
import { isReadTool, isRecallTool } from "./tools.ts";

/**
 * What happens to a call:
 * - `save`: run now and record it (a saved change, with Undo where it can be undone);
 * - `wait`: record it as `waiting` for a person to approve;
 * - `run-unlogged`: call the backend without a change row (it only reads).
 */
export type Decision = "save" | "wait" | "run-unlogged";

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
 * One call's decision (`docs/design.md` §4). A provider's `_recall` runs unlogged in every mode. Everything else waits
 * in `ask-first` and `manual`. In `like-hermes` it saves, and what only reads runs unlogged.
 */
export function decideChange(input: DecisionInput): Decision {
	if (input.part === "provider" && isRecallTool(input.tool)) return "run-unlogged";
	if (input.mode !== "like-hermes") return "wait";
	if (input.part === "provider") return isReadTool(input.tool) ? "run-unlogged" : "save";
	if (input.part === "memory" && input.origin === "review") {
		return input.changes.every((change) => change.do === "add") ? "save" : "wait";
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

// What saves and what waits (docs/design.md §4): the one table of how a call is handled, by mode and part. Pure.
//
// The rule in `like-hermes`, for an agent and a review alike: what adds saves by itself; what changes or removes
// memory, what removes anything of a skill, and what isn't known to do neither waits for a person.

import type { Mode, WorkerOrigin } from "../contract.ts";
import type { Json, MemoryChange } from "../interface.ts";
import { isRecallTool, isRememberTool, onlyAdds } from "./tools.ts";

/**
 * What happens to a call:
 * - `save`: run now and record it (a saved change, with Undo where it can be undone);
 * - `wait`: record it as `waiting` for a person to approve;
 * - `run-unlogged`: call the backend without a change row (a provider's `_recall`).
 */
export type Decision = "save" | "wait" | "run-unlogged";

export type DecisionInput =
	| {
			readonly part: "memory";
			readonly mode: Mode;
			readonly origin: WorkerOrigin;
			readonly changes: readonly MemoryChange[];
	  }
	| {
			readonly part: "skills";
			readonly mode: Mode;
			readonly origin: WorkerOrigin;
			/** The change removes a file or text, or can't be undone (`state.ts` `takesAway`). */
			readonly removes: boolean;
	  }
	| {
			readonly part: "provider";
			readonly mode: Mode;
			readonly origin: WorkerOrigin;
			readonly tool: string;
			readonly args: Json;
			/** The tool's parameter schema. */
			readonly parameters: Json;
	  };

/**
 * One call's decision (`docs/design.md` §4). A provider's `_recall` runs unlogged in every mode. Everything else waits
 * in `ask-first` and `manual`. In `like-hermes` only these save: a memory file batch of adds, a skill change that takes
 * nothing away, and a provider's `_remember` that only adds.
 */
export function decideChange(input: DecisionInput): Decision {
	if (input.part === "provider" && isRecallTool(input.tool)) return "run-unlogged";
	if (input.mode !== "like-hermes") return "wait";
	if (input.part === "memory") return input.changes.every((change) => change.do === "add") ? "save" : "wait";
	if (input.part === "skills") return input.removes ? "wait" : "save";
	return isRememberTool(input.tool) && onlyAdds(input.args, input.parameters) ? "save" : "wait";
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

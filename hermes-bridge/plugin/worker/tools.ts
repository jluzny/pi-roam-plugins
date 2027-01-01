// The Hermes bridge's tools for the agents: behind code mode in the namespace `hermes_bridge`
// (`hermes_bridge__skill_read`, `__skill_change`, `__memory_change`, `__memory_call`, `__history_search`). Which
// tools there are comes from what the place offers (`Offer`): memory change only with a memory file, memory call only
// with an allowed provider tool (its description lists them with their parameters), history search only with session
// search, skill tools only with skills. The change tools are replay safe and pass the harness task id (`api.taskId`)
// as the change's `toolCall`, so a rerun after a restart meets the same key; they pass the origin `agent` as a
// constant, never from the model.

import type { Context } from "@earendil-works/pi-roam/v1";
import { arr, described, lit, obj, oneOf, opt, type Schema, type Static, str, union } from "@earendil-works/pi-roam/v1";
import { answered, type CodeModeTool, defineTool } from "@earendil-works/pi-roam/v1/worker/harness";
import {
	type ChangeAnswer,
	HitSchema,
	JsonSchema,
	MemoryChangeSchema,
	SkillChangeSchema,
	SkillEditSchema,
	TargetSchema,
	type WorkerOrigin,
} from "../contract.ts";
import { modeInstruction } from "../core/index.ts";
import { declares, isRememberTool } from "../core/tools.ts";
import type { Json, MemoryChange, SkillChange, Target } from "../interface.ts";
import type { Offer } from "./offer.ts";
import { callRemote } from "./remote.ts";
import { ReviewCursorDoc } from "./review/task.ts";

/** The code-mode namespace of the Hermes bridge's tools. */
export const NAMESPACE = "hermes_bridge";

/** The namespace's one line in every request's `codemode` section. */
export const NAMESPACE_DESCRIPTION =
	"The Hermes bridge: the chosen Hermes skills and the Hermes profile's memory: read and change skills, change " +
	"memory, call the profile's memory tools, search past sessions.";

const toolName = (verb: string): string => `${NAMESPACE}__${verb}`;

/** The installed names of the Hermes bridge's tools. */
export const TOOL_NAMES = {
	skillRead: toolName("skill_read"),
	skillChange: toolName("skill_change"),
	memoryChange: toolName("memory_change"),
	memoryCall: toolName("memory_call"),
	historySearch: toolName("history_search"),
} as const;

/** Every name the Hermes bridge can install. */
export const ALL_TOOL_NAMES: readonly string[] = Object.values(TOOL_NAMES);

/** A change's outcome (memory or skill): saved, waiting for a person, or rejected by them. */
const ChangeValue = obj({ kind: oneOf("saved", "waiting", "rejected"), id: str(), message: str() });
/** What a provider tool call answers: its value, or waiting for a person, or rejected by them. */
const CallValue = union([
	obj({ kind: lit("done"), value: JsonSchema }),
	obj({ kind: lit("waiting"), id: str(), message: str() }),
	obj({ kind: lit("rejected"), id: str(), message: str() }),
]);
const SkillReadValue = obj({ content: str(), files: arr(str()), folder: opt(str()) });
const SearchValue = obj({ hits: arr(HitSchema) });

/** What `memory_call` answers a script: the tool's value, or its outcome with the message. */
type CallOutcome =
	| { readonly kind: "done"; readonly value: Json }
	| { readonly kind: "waiting" | "rejected"; readonly id: string; readonly message: string };

type Api = Parameters<CodeModeTool["execute"]>[1];
const conversationOf = (api: Api) => String(api.conversationId);
const taskOf = (api: Api) => String(api.taskId);
const origin: WorkerOrigin = "agent";

/**
 * The outcome of a change with the message the agent reads: a waiting change says that it waits, where a person
 * approves it, and not to send it again.
 */
function changeOutcome(kind: "saved" | "waiting" | "rejected", id: string) {
	const message =
		kind === "saved"
			? `Saved (change ${id}).`
			: kind === "waiting"
				? `Waiting for a person to approve this change (change ${id}). A person approves it on this place's Settings page, under Hermes. Don't send it again: it is applied once approved.`
				: `A person rejected this change (change ${id}).`;
	return { kind, id, message };
}

/** The mode's line for the change tools (Manual: change only when a person asks). */
function modeNote(offer: Offer): string {
	const line = modeInstruction(offer.mode);
	return line === undefined ? "" : ` ${line}`;
}

/** What an agent must know in Like Hermes: its changes don't wait (`core/decision.ts`). */
function likeNote(offer: Offer, what: string): string {
	return offer.mode === "like-hermes" ? ` In Like Hermes ${what}` : "";
}

/** What `memory_call` says about the provider's remember tool: what its scope means. */
function rememberNote(offer: Offer): string {
	const remember = offer.providerTools.find((tool) => isRememberTool(tool.name));
	const scope =
		remember !== undefined && declares(remember.parameters, "scope")
			? ` For \`${remember.name}\`, \`scope\` "global" is recalled in every session of the profile, "session" (the ` +
				"default) only in this conversation."
			: "";
	return scope + likeNote(offer, "every call runs at once; an update, a forget, a batch or an import has no Undo.");
}

/** The tools the place's `offer` allows, in a fixed order. */
export function toolsFor(offer: Offer): CodeModeTool[] {
	if (offer.state !== "ready") return [];
	const tools: CodeModeTool[] = [];
	if (offer.skills) tools.push(skillReadTool(), changeTool("skill", offer));
	if (offer.files.length > 0) tools.push(changeTool("memory", offer));
	if (offer.providerTools.length > 0) tools.push(memoryCallTool(offer));
	if (offer.search) tools.push(historySearchTool());
	return tools;
}

/** The shared body of `skill_change` and `memory_change`: replay safe, the task id as `toolCall`, origin `agent`. */
function changeToolOf<P extends object>(
	name: string,
	description: string,
	parameters: Schema<P>,
	send: (args: P, api: Api, context: Context) => Promise<Static<typeof ChangeAnswer>>,
): CodeModeTool {
	return defineTool({
		name,
		description,
		parameters,
		structuredOutputSchema: ChangeValue,
		replay: "safe",
		execute: async (args, api, context) => {
			const answer = await send(args as P, api, context);
			if (!answer.ok) throw new Error(answer.message);
			const outcome = changeOutcome(answer.kind, answer.id);
			return { output: [{ type: "text" as const, text: outcome.message }], structuredOutput: outcome };
		},
	});
}

/** `skill_change` or `memory_change` for `offer`. */
function changeTool(kind: "skill" | "memory", offer: Offer): CodeModeTool {
	const base = (api: Api) => ({ conversation: conversationOf(api), toolCall: taskOf(api), origin });
	if (kind === "skill") {
		// Deleting needs a companion that can say whether Hermes holds skill writes.
		const deletes = offer.mode === "like-hermes" && offer.learning !== undefined;
		return changeToolOf<{ changes: SkillChange[] }>(
			TOOL_NAMES.skillChange,
			"Changes one chosen skill, as one call all or nothing: `create` a new skill (with its `content`), `patch` " +
				"the skill's text or a `file` (`old` once replaced by `text`), `write-file` a file, or `remove-file` a " +
				`file${deletes ? ", or `delete` the whole skill (alone in its call)" : ""}. All changes of one call are for ` +
				"one skill (its name in every change). Creating a skill that exists but is not chosen fails, and a skill " +
				"marked read-only refuses every change. Answers `{ kind, id, message }`: `saved`, `waiting` for a person's " +
				`approval, or \`rejected\`; \`message\` says what to tell the person.${modeNote(offer)}` +
				likeNote(offer, "changes, removals and deletes save at once; a deleted skill is archived."),
			obj({
				changes: described(
					arr(deletes ? SkillChangeSchema : (SkillEditSchema as unknown as typeof SkillChangeSchema)),
					"The changes, all for one skill.",
				),
			}),
			async ({ changes }, api, context) => {
				if (offer.mode === "like-hermes") await reviewedUntilNow("skills", api, context);
				return await callRemote("skillChange", { ...base(api), changes }, context);
			},
		);
	}
	const files = offer.files;
	return changeToolOf<{ target: Target; changes: MemoryChange[] }>(
		TOOL_NAMES.memoryChange,
		`Changes one memory file of the profile (${files.map((file) => `\`${file}\``).join(" or ")}), all or ` +
			"nothing: `add` an entry (`text`), `patch` an entry (`old` once replaced by `text`), or `remove` the one " +
			"entry containing `old`. Answers `{ kind, id, message }`: `saved`, `waiting` for a person's approval, or " +
			`\`rejected\`; \`message\` says what to tell the person.${modeNote(offer)}` +
			likeNote(offer, "every change saves at once."),
		obj({
			target: described(files.length === 1 ? oneOf(files[0]!) : TargetSchema, "The memory file to change."),
			changes: described(arr(MemoryChangeSchema), "The changes to the memory file."),
		}),
		async ({ target, changes }, api, context) => {
			if (offer.mode === "like-hermes") await reviewedUntilNow("memory", api, context);
			return await callRemote("memoryChange", { ...base(api), target, changes }, context);
		},
	);
}

/** As Hermes: an agent that changes a skill or a memory file has just learned, so the next review counts from here. */
async function reviewedUntilNow(what: "memory" | "skills", api: Api, context: Context): Promise<void> {
	await api.commit(async (tx) => {
		const until = await tx.latestEntryId(api.conversationId);
		if (until === undefined) return;
		const doc = await tx.doc(ReviewCursorDoc, api.conversationId);
		doc[what] = until;
	}, context);
}

function skillReadTool(): CodeModeTool {
	return defineTool({
		name: TOOL_NAMES.skillRead,
		description:
			"Reads one of the chosen skills, or one of its files, as it is now and counts the use. `name` is a skill " +
			"listed in the prompt; `file` is one of its files (as `files` answers them, e.g. `references/notes.md`); " +
			"leave it out for the skill's own text. Answers `{ content, files, folder? }`: the text, the skill's files, " +
			"and the skill's folder when its scripts can be run from where you work.",
		parameters: obj({
			name: described(str({ min: 1, max: 128 }), "The skill's name, as the skills section lists it."),
			file: opt(described(str({ min: 1, max: 300 }), "A file of the skill; leave it out for the skill's own text.")),
		}),
		structuredOutputSchema: SkillReadValue,
		replay: "safe",
		execute: async ({ name, file }, api, context) => {
			const answer = await callRemote(
				"skillRead",
				{ conversation: conversationOf(api), name, ...(file === undefined ? {} : { file }) },
				context,
			);
			if (!answer.ok) throw new Error(answer.message);
			return answered({
				content: answer.content,
				files: answer.files,
				...(answer.folder === undefined ? {} : { folder: answer.folder }),
			});
		},
	});
}

/** One allowed provider tool as `memory_call`'s description lists it: name, description and parameters. */
function providerToolLine(tool: Offer["providerTools"][number]): string {
	const description = tool.description.trim().replace(/\s+/g, " ");
	return `- \`${tool.name}\`${description === "" ? "" : `: ${description}`} Parameters (JSON Schema): ${JSON.stringify(tool.parameters)}`;
}

function memoryCallTool(offer: Offer): CodeModeTool {
	const names = offer.providerTools.map((tool) => tool.name);
	const nameSchema = names.length === 1 ? oneOf(names[0]!) : oneOf(...(names as [string, ...string[]]));
	const list = offer.providerTools.map(providerToolLine).join("\n");
	return defineTool({
		name: TOOL_NAMES.memoryCall,
		description:
			"Calls one of the profile's allowed memory provider tools with its arguments (`args`, a JSON object " +
			`matching the tool's parameters). Allowed tools:\n${list}\n` +
			'Answers `{ kind: "done", value }` with the tool\'s value, `{ kind: "waiting", id, message }` for a ' +
			'person\'s approval, or `{ kind: "rejected", id, message }`.' +
			modeNote(offer) +
			rememberNote(offer),
		parameters: obj({
			name: described(nameSchema, "One of the allowed provider tools listed in this tool's description."),
			args: opt(described(JsonSchema, "The tool's arguments, a JSON object matching its parameters.")),
		}),
		structuredOutputSchema: CallValue,
		replay: "safe",
		execute: async ({ name, args }, api, context) => {
			const answer = await callRemote(
				"providerCall",
				{ conversation: conversationOf(api), toolCall: taskOf(api), origin, name, args: (args ?? {}) as Json },
				context,
			);
			if (!answer.ok) throw new Error(answer.message);
			if (answer.kind === "done") {
				const outcome: CallOutcome = { kind: "done", value: answer.value };
				return { output: [{ type: "text", text: JSON.stringify(answer.value) }], structuredOutput: outcome };
			}
			const changed = changeOutcome(answer.kind, answer.id);
			const outcome: CallOutcome = {
				kind: changed.kind === "waiting" ? "waiting" : "rejected",
				id: changed.id,
				message: changed.message,
			};
			return { output: [{ type: "text", text: outcome.message }], structuredOutput: outcome };
		},
	});
}

function historySearchTool(): CodeModeTool {
	return defineTool({
		name: TOOL_NAMES.historySearch,
		description:
			"Searches the profile's past sessions: `ask` is `{ query }` for words, or `{ session, around }` for the " +
			"messages around one message of a session. Answers `{ hits }`: each with `session`, `title`, `at`, " +
			"`snippet` and `messages`.",
		parameters: obj({
			ask: described(
				union([obj({ query: str({ min: 1 }) }), obj({ session: str({ min: 1 }), around: str({ min: 1 }) })]),
				"Words to search for, or a session and one of its messages to read around.",
			),
		}),
		structuredOutputSchema: SearchValue,
		replay: "safe",
		execute: async ({ ask }, api, context) => {
			const answer = await callRemote("search", { conversation: conversationOf(api), ask }, context);
			if (!answer.ok) throw new Error(answer.message);
			return answered({ hits: answer.hits });
		},
	});
}

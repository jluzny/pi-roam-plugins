// The review's tools: `skill_read`, `skill_change` and `memory_add` (add only; memory file or `_remember` provider).
// Calls go through `callRemote` with origin "review" and the review step's tool key; a rejected call returns `rejected`.
// Where the profile has a provider with recall, `memory_add` first looks for what is known: a text memory already has
// is not added, and similar entries are shown before the same text can be added.

import type { Context } from "@earendil-works/pi-roam/v1";
import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { isRememberTool, textArgument } from "../../core/tools.ts";
import type { Json, Reason, SkillChange, Target } from "../../interface.ts";
import { callRemote } from "../remote.ts";
import { cutMiddle } from "./input.ts";

export type ReviewSetup = {
	readonly automatic: boolean;
	readonly model: ModelChoice | null;
	readonly text: string;
	readonly files: readonly Target[];
	readonly remember: string | null;
	readonly rememberArg?: string | null;
	/** The provider's recall tool; absent in a review that started before there was one. */
	readonly recall?: string | null;
	/** Like Hermes, with Hermes's own prompts where the companion could read them. Absent in an older review. */
	readonly like?: boolean;
	readonly prompts?: { readonly memory: string; readonly skill: string; readonly combined: string } | null;
	readonly fallback?: string | null;
};

export type ReviewChange = {
	readonly id: string;
	readonly part: "memory" | "skills" | "provider";
	readonly name: string | null;
	readonly scripts: string[];
	readonly status: "saved" | "waiting" | "rejected";
};

export type ReviewToolResult = {
	readonly ok: boolean;
	readonly model: Json;
	readonly change?: ReviewChange;
	readonly saved?: boolean;
	readonly rejected?: boolean;
	readonly message?: string;
	/** The text whose similar entries the model was shown: sent again in a later step, it is added. */
	readonly checked?: string;
};

/** What looking for a text answered: the tool's answer instead of adding, or `null` to add. */
export type Looked = { readonly answer: ReviewToolResult | null };

/** The key under which `reads` keeps a text whose similar entries were shown. */
export const checkedKey = (text: string): string => `\0memory\0${text}`;

const SIMILAR_LIMIT = 5;
const SIMILAR_LENGTH = 500;

export function readKey(name: string, file?: string): string {
	return `${name}\0${file === undefined || file === "SKILL.md" ? "SKILL.md" : file}`;
}

export function readKeyOf(call: { readonly arguments?: unknown }): string {
	const args = recordOf(call.arguments);
	return readKey(
		typeof args.name === "string" ? args.name : "",
		typeof args.file === "string" ? args.file : undefined,
	);
}

/** The argument name the allowed `_remember` tool's parameter schema uses for the text. */
export function rememberArgument(
	tools: readonly { readonly name: string; readonly parameters: unknown }[],
): string | null {
	const tool = tools.find((entry) => isRememberTool(entry.name));
	return tool === undefined ? null : textArgument(tool.parameters as Json);
}

export const REVIEW_TOOLS = [
	{
		name: "skill_read",
		description:
			"Reads one chosen skill, or one of its support files, as it is now. A patch of a skill or file needs a " +
			"successful read of that skill or file in this review first. Answers `{ ok, content, files }`.",
		parameters: {
			type: "object",
			properties: {
				name: { type: "string", description: "The skill's name, as the current state lists it." },
				file: {
					type: "string",
					description: "A support file such as references/notes.md; leave out for SKILL.md.",
				},
			},
			required: ["name"],
			additionalProperties: false,
		},
	},
	{
		name: "skill_change",
		description:
			"Changes one chosen skill as one call, all or nothing: `create` a new skill (with `content`), `patch` the " +
			"skill's text or a `file` (`old` copied exactly, replaced by `text`), `write-file` a file, or `remove-file` " +
			"a file. Put a new skill and all its files into one call. Answers `{ ok, kind, id }`: `saved`, `waiting` " +
			"for a person's approval, or `rejected`.",
		parameters: {
			type: "object",
			properties: {
				changes: {
					type: "array",
					description: "All changes of one skill, in order.",
					items: {
						type: "object",
						properties: {
							do: { type: "string", enum: ["create", "patch", "write-file", "remove-file"] },
							name: { type: "string" },
							category: { type: "string" },
							content: { type: "string" },
							file: { type: "string" },
							old: { type: "string" },
							text: { type: "string" },
						},
						required: ["do", "name"],
						additionalProperties: false,
					},
				},
			},
			required: ["changes"],
			additionalProperties: false,
		},
	},
	{
		name: "memory_add",
		description:
			"Adds one short entry to memory. It can only add; it cannot change or remove an entry. `target` is " +
			"`memory` or `user` when the profile has memory files; when it has none, the entry goes to the profile's " +
			"memory provider instead. Answers `{ ok, kind, id? }`. When memory already has something similar, nothing is " +
			"saved: `kind` is `check` with the `similar` entries (send exactly the same text again only if none of them " +
			"says it), or `known` when the same text is there.",
		parameters: {
			type: "object",
			properties: {
				text: { type: "string", description: "The entry to add." },
				target: {
					type: "string",
					enum: ["memory", "user"],
					description: "Which memory file, when there are files.",
				},
			},
			required: ["text"],
			additionalProperties: false,
		},
	},
];

/**
 * The tools of one review. In Like Hermes as Hermes's review has them: `memory_add` only with memory files and when the
 * memory counter came due, `skill_change` only when the skill counter did (`/refine`: both).
 */
export function reviewTools(setup: ReviewSetup, scope: "memory" | "skills" | "combined"): typeof REVIEW_TOOLS {
	if (setup.like !== true) return REVIEW_TOOLS;
	return REVIEW_TOOLS.filter((tool) => {
		if (tool.name === "memory_add") return setup.files.length > 0 && scope !== "skills";
		return tool.name !== "skill_change" || scope !== "memory";
	});
}

/** The texts of a recall's answer: the entries of its `results` or `facts` list. */
function entriesOf(value: Json): string[] {
	const answer = recordOf(value);
	const list = Array.isArray(answer.results) ? answer.results : Array.isArray(answer.facts) ? answer.facts : undefined;
	if (list === undefined) return [JSON.stringify(value)];
	return list.map((item) => {
		const entry = recordOf(item);
		const text = typeof item === "string" ? item : (entry.content ?? entry.text);
		return typeof text === "string" ? text : JSON.stringify(item);
	});
}

/**
 * What `memory_add` answers instead of adding: the text is known, or similar entries to look at first, or they could
 * not be looked up. `undefined`: add.
 */
async function lookFirst(
	text: string,
	tool: {
		readonly conversation: string;
		readonly toolCall: string;
		readonly setup: ReviewSetup;
		readonly reads: Set<string>;
		readonly context: Context;
	},
): Promise<ReviewToolResult | undefined> {
	const recall = tool.setup.recall;
	if (recall === undefined || recall === null) return undefined;
	const answer = await callRemote(
		"providerCall",
		{
			conversation: tool.conversation,
			toolCall: `${tool.toolCall}/recall`,
			origin: "review",
			name: recall,
			args: { query: text },
		},
		tool.context,
	);
	if (!answer.ok) return fail(answer);
	if (answer.kind !== "done") return failure("refused", "What memory has already could not be looked up.");
	const entries = entriesOf(answer.value);
	if (entries.some((entry) => entry.trim() === text.trim())) {
		return { ok: true, model: { ok: true, kind: "known", message: "Already in memory; nothing was saved." } };
	}
	if (entries.length === 0 || tool.reads.has(checkedKey(text))) return undefined;
	const message =
		"Not saved. Memory has these similar entries: if one of them says it, even in other words, leave it. Only if " +
		"yours is new, call memory_add again with exactly the same text.";
	const similar = entries.slice(0, SIMILAR_LIMIT).map((entry) => cutMiddle(entry, SIMILAR_LENGTH));
	return { ok: true, model: { ok: true, kind: "check", similar, message }, checked: text };
}

function recordOf(value: unknown): Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};
}

function fail(answer: { readonly reason: Reason; readonly message: string }): ReviewToolResult {
	return { ok: false, model: { ok: false, reason: answer.reason, message: answer.message } };
}

function failure(reason: Reason, message: string): ReviewToolResult {
	return fail({ reason, message });
}

function changed(
	id: string,
	part: ReviewChange["part"],
	name: string | null,
	scripts: string[],
	status: ReviewChange["status"],
): ReviewToolResult {
	return { ok: true, model: { ok: true, kind: status, id }, saved: true, change: { id, part, name, scripts, status } };
}

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/** A review's skill changes: a review never deletes a skill. */
type SkillEdit = Exclude<SkillChange, { do: "delete" }>;

function scriptsOf(changes: readonly SkillEdit[]): string[] {
	const scripts = new Set<string>();
	for (const change of changes) {
		if ("file" in change && typeof change.file === "string" && change.file.startsWith("scripts/"))
			scripts.add(change.file);
	}
	return [...scripts];
}

function parseSkillChanges(raw: unknown): SkillEdit[] | string {
	if (!Array.isArray(raw) || raw.length === 0) return "changes must be a non-empty array";
	const changes: SkillEdit[] = [];
	for (const item of raw) {
		const e = recordOf(item);
		const doValue = typeof e.do === "string" ? e.do : "";
		const name = typeof e.name === "string" ? e.name : "";
		if (name.trim() === "") return "each change needs a skill name";
		if (doValue === "create") {
			if (typeof e.content !== "string") return "create needs content";
			const category = typeof e.category === "string" && e.category !== "" ? e.category : undefined;
			changes.push({ do: "create", name, ...(category === undefined ? {} : { category }), content: e.content });
		} else if (doValue === "patch") {
			if (typeof e.old !== "string" || typeof e.text !== "string") return "patch needs old and text";
			const file = typeof e.file === "string" && e.file !== "" ? e.file : undefined;
			changes.push({ do: "patch", name, ...(file === undefined ? {} : { file }), old: e.old, text: e.text });
		} else if (doValue === "write-file") {
			if (typeof e.file !== "string" || e.file === "" || typeof e.content !== "string") {
				return "write-file needs file and content";
			}
			changes.push({ do: "write-file", name, file: e.file, content: e.content });
		} else if (doValue === "remove-file") {
			if (typeof e.file !== "string" || e.file === "") return "remove-file needs file";
			changes.push({ do: "remove-file", name, file: e.file });
		} else {
			return `unknown skill_change do "${doValue}"`;
		}
	}
	return changes;
}

export async function executeReviewTool(
	call: { readonly name: string; readonly arguments?: unknown },
	tool: {
		readonly conversation: string;
		readonly toolCall: string;
		readonly setup: ReviewSetup;
		readonly reads: Set<string>;
		readonly context: Context;
		/** `run`'s answer, kept for a replay of this call: it must not look again once it may have saved. */
		readonly once: (run: () => Promise<Looked>) => Promise<Looked>;
	},
): Promise<ReviewToolResult> {
	const args = recordOf(call.arguments);
	const conversation = tool.conversation;
	try {
		if (call.name === "skill_read") {
			const name = typeof args.name === "string" ? args.name : "";
			if (name.trim() === "") return failure("invalid", "skill_read needs a skill name");
			const file = typeof args.file === "string" && args.file !== "" ? args.file : undefined;
			const answer = await callRemote(
				"skillRead",
				{ conversation, name, ...(file === undefined ? {} : { file }) },
				tool.context,
			);
			if (!answer.ok) return fail(answer);
			tool.reads.add(readKey(name, file));
			return { ok: true, model: { ok: true, content: answer.content, files: [...answer.files] } };
		}
		if (call.name === "skill_change") {
			const changes = parseSkillChanges(args.changes);
			if (typeof changes === "string") return failure("invalid", changes);
			const created = new Set(changes.filter((change) => change.do === "create").map((change) => change.name));
			for (const change of changes) {
				if (change.do === "create") continue;
				if (change.do === "patch") {
					if (tool.reads.has(readKey(change.name, change.file))) continue;
					const where =
						change.file === undefined ? `skill "${change.name}"` : `"${change.name}" file "${change.file}"`;
					return failure("refused", `Read ${where} with skill_read before changing it in this review.`);
				}
				if (created.has(change.name)) continue;
				if (tool.reads.has(readKey(change.name)) || tool.reads.has(readKey(change.name, change.file))) continue;
				return failure(
					"refused",
					`Read skill "${change.name}" or file "${change.file}" with skill_read before changing it in this review.`,
				);
			}
			const answer = await callRemote(
				"skillChange",
				{ conversation, toolCall: tool.toolCall, origin: "review", changes },
				tool.context,
			);
			if (!answer.ok) return fail(answer);
			return changed(answer.id, "skills", changes[0]?.name ?? null, scriptsOf(changes), answer.kind);
		}
		if (call.name === "memory_add") {
			if ("old" in args || "changes" in args || ("do" in args && args.do !== "add")) {
				return failure("refused", "memory_add can only add one entry; it cannot patch or remove an entry.");
			}
			const text = typeof args.text === "string" ? args.text : "";
			if (text.trim() === "") return failure("invalid", "memory_add needs non-empty text");
			const looked = await tool.once(async () => ({ answer: (await lookFirst(text, tool)) ?? null }));
			if (looked.answer !== null) return looked.answer;
			if (tool.setup.files.length === 0) {
				const remember = tool.setup.remember;
				if (remember === null)
					return failure("unsupported", "This profile has no memory file and no remember tool.");
				const field = tool.setup.rememberArg ?? "text";
				const answer = await callRemote(
					"providerCall",
					{ conversation, toolCall: tool.toolCall, origin: "review", name: remember, args: { [field]: text } },
					tool.context,
				);
				if (!answer.ok) return fail(answer);
				if (answer.kind === "done") {
					return {
						ok: true,
						model: { ok: true, kind: "done", value: answer.value },
						saved: true,
						change: { id: tool.toolCall, part: "provider", name: null, scripts: [], status: "saved" },
					};
				}
				return changed(answer.id, "provider", null, [], answer.kind);
			}
			const target =
				typeof args.target === "string" ? args.target : tool.setup.files.includes("memory") ? "memory" : "user";
			if (target !== "memory" && target !== "user") return failure("invalid", "target must be memory or user");
			if (!tool.setup.files.includes(target)) {
				return failure("unsupported", `Memory file "${target}" is not available for this profile.`);
			}
			const answer = await callRemote(
				"memoryChange",
				{ conversation, toolCall: tool.toolCall, origin: "review", target, changes: [{ do: "add", text }] },
				tool.context,
			);
			if (!answer.ok) return fail(answer);
			return changed(answer.id, "memory", null, [], answer.kind);
		}
		return failure(
			"refused",
			`Unknown tool "${call.name}"; only skill_read, skill_change and memory_add are available.`,
		);
	} catch (error) {
		if (tool.context.abortSignal?.aborted === true) throw error;
		const message = `Remote call failed: ${errorText(error)}`;
		return { ok: false, rejected: true, message, model: { ok: false, reason: "refused", message } };
	}
}

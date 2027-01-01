// The review's tasks. `Review` runs the model loop and appends a `ReviewNote` (no model
// message) when anything changed, waited or failed, for `/refine` always; one memo per completed step (step 1 also
// keeps the setup and intro). A rejected remote call ends with one failed note and a `failedAt` retry mark.

import { awaitWithContext, type Context, type JsonValue, withAbortSignal } from "@earendil-works/pi-roam/v1";
import {
	type Api,
	type AssistantMessage,
	type ConversationId,
	type Cursor,
	defineDoc,
	defineTask,
	type EntryId,
	type EntryRecord,
	type Message,
	type Model,
	type TaskRuntime,
	type ThinkingLevel,
	type ToolCall,
	type ToolResultMessage,
	type Tx,
} from "@earendil-works/pi-roam/v1/worker";
import { ReviewNote } from "../../contract.ts";
import type { Reason } from "../../interface.ts";
import { hermesBridgePlugin } from "../../plugin.ts";
import { callRemote } from "../remote.ts";
import { buildReviewMessage, cutMiddle } from "./input.ts";
import { hermesInstructions, systemPromptOf } from "./prompt.ts";
import {
	checkedKey,
	executeReviewTool,
	type Looked,
	type ReviewChange,
	type ReviewSetup,
	type ReviewToolResult,
	readKeyOf,
	reviewTools,
} from "./tools.ts";

export const REVIEW_TASK_NAME = hermesBridgePlugin.id("review");
export const START_REVIEW_TASK_NAME = hermesBridgePlugin.id("start-review");
export const EVERY = 10;
export const MAX_STEPS = 16;
export const TOOL_RESULT_MESSAGE_LIMIT = 20_000;

/** What a review in Like Hermes looks for, as Hermes: which of its counters came due. */
export type ReviewScope = "memory" | "skills" | "combined";

export type ReviewInput = {
	readonly conversation: ConversationId;
	readonly after: EntryId | null;
	readonly until: EntryId;
	readonly trigger: "automatic" | "refine";
	readonly focus: string | null;
	readonly rememberArg?: string | null;
	/** Like Hermes: the whole conversation is reviewed, for this. */
	readonly scope?: ReviewScope;
};

/** `memory` and `skills`: where Like Hermes counts from, until the first of them `entry`. */
export type ReviewCursor = {
	entry: EntryId | null;
	refine: EntryId | null;
	failedAt: EntryId | null;
	memory?: EntryId | null;
	skills?: EntryId | null;
};

export const ReviewCursorDoc = defineDoc<ReviewCursor>({
	kind: hermesBridgePlugin.id("review-cursor"),
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "initial",
	initial: () => ({ entry: null, refine: null, failedAt: null }),
	checkpointWhen: () => true,
});

type ReviewState = { phase: "step"; step: number };
type ReviewRuntime = TaskRuntime<ReviewInput, ReviewState, null, object>;
type StepContext = Parameters<ReviewRuntime["commit"]>[1];
type SetupMemo =
	| (ReviewSetup & { readonly ok: true })
	| { readonly ok: false; readonly reason: string; readonly message: string };
type PrepMemo = { readonly setup: SetupMemo; readonly intro: string; readonly rejected: boolean };
type StepMemo = {
	readonly answer: AssistantMessage;
	readonly results: readonly ReviewToolResult[];
	readonly prep?: PrepMemo;
};
type ReviewRemoteAnswer =
	| ({ readonly ok: true } & ReviewSetup)
	| { readonly ok: false; readonly reason: Reason; readonly message: string };

const LIVE_STATUSES = ["pending", "running", "waiting", "sleeping", "completing"] as const;
const stepKey = (step: number): string => `step.${step}`;

export async function liveReview(tx: Tx, conversation: ConversationId): Promise<boolean> {
	for (const status of LIVE_STATUSES) {
		const page = await tx.scanTasks({ conversationId: conversation, kind: REVIEW_TASK_NAME, status }, 1);
		if (page.items.length > 0) return true;
	}
	return false;
}

export async function createReviewInTx(
	tx: Tx,
	input: ReviewInput,
	options: { readonly refineEntry?: EntryId } = {},
): Promise<boolean> {
	if (await liveReview(tx, input.conversation)) return false;
	const doc = await tx.doc(ReviewCursorDoc, input.conversation);
	const previous = doc.entry ?? null;
	const since = input.trigger === "automatic" && input.scope === undefined;
	const after = since && previous !== null && previous < input.until ? previous : input.after;
	doc.entry = input.until;
	if (input.scope !== "skills") doc.memory = input.until;
	if (input.scope !== "memory") doc.skills = input.until;
	doc.failedAt = null;
	if (options.refineEntry !== undefined) doc.refine = options.refineEntry;
	await tx.createTask(
		Review,
		{ ...input, after },
		{ ownership: { kind: "conversation" }, conversationId: input.conversation, background: true },
	);
	return true;
}

export const StartReview = defineTask<ReviewInput, { phase: "start" }, null>({
	name: START_REVIEW_TASK_NAME,
	version: 1,
	initial: () => ({ phase: "start" }),
	phases: {
		start: async (task, runtime, context) => {
			await runtime.commit(async (tx) => {
				await createReviewInTx(tx, task.input);
				return { status: "terminal" as const, outcome: { status: "completed" as const, result: null } };
			}, context);
		},
	},
	abort: (_task, runtime, context) =>
		runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
});

export const Review = defineTask<ReviewInput, ReviewState, null, object>({
	name: REVIEW_TASK_NAME,
	version: 1,
	initial: () => ({ phase: "step", step: 1 }),
	phases: {
		step: async (task, runtime, context) => {
			const step = task.state.checkpoint.step;
			const prep = await prepFor(runtime, task.input, step, context);
			const setup = prep.setup;
			const changes: ReviewChange[] = [];
			const stop = (
				outcome: "done" | "nothing" | "failed",
				summary: string,
				model: string,
				tokens: number,
				options?: { readonly report?: Error; readonly rollback?: boolean },
			) => finish(runtime, task.input, { outcome, summary, model, tokens, changes }, context, options);
			if (!setup.ok) {
				await stop("failed", `Review failed: ${setup.message}`, "", 0, { rollback: prep.rejected });
				return;
			}
			if (task.input.trigger === "automatic" && !setup.automatic) {
				await stop("nothing", "", "", 0);
				return;
			}
			const resolved = await resolveModel(runtime, setup, context);
			if (!resolved.ok) {
				await stop("failed", withModelNote(resolved.message, resolved.note), resolved.label, 0, {
					report: new Error(resolved.message),
				});
				return;
			}
			const { model, thinking, label, note } = resolved;
			const replay = await replaySteps(runtime, prep.intro, step, context);
			changes.push(...replay.changes);
			let handled = replay.handled;
			const reads = replay.reads;
			let memo = (await runtime.memo(stepKey(step), context)) as unknown as StepMemo | undefined;
			let answer: AssistantMessage;
			let results: ReviewToolResult[];
			let fresh = false;
			if (memo !== undefined) {
				answer = memo.answer;
				results = [...memo.results];
			} else {
				const scope = task.input.scope ?? "combined";
				const raced = await callModel(runtime, model, thinking, setup, scope, replay.messages, context);
				if (!raced.ok) {
					await stop("failed", withModelNote(raced.message, note), label, replay.tokens + raced.tokens, {
						report: new Error(raced.message),
					});
					return;
				}
				answer = raced.answer;
				const calls = toolCalls(answer);
				results = [];
				for (let index = 0; index < calls.length; index++) {
					const call = calls[index]!;
					const guard = withAbortSignal(runtime.signal, context);
					let result: ReviewToolResult;
					try {
						result = await awaitWithContext(
							executeReviewTool(call, {
								conversation: String(task.input.conversation),
								toolCall: `${runtime.taskId}/${step}/${index + 1}`,
								setup,
								reads,
								context: guard,
								once: async (run) => {
									const key = `${stepKey(step)}.look.${index + 1}`;
									const kept = (await runtime.memo(key, context)) as unknown as Looked | undefined;
									if (kept !== undefined) return kept;
									const looked = await run();
									await runtime.memo(key, looked as unknown as JsonValue, context);
									return looked;
								},
							}),
							guard,
						);
					} catch (error) {
						if (isAborted(runtime, context)) throw error;
						await stop(
							"failed",
							`Review tool call failed: ${errorText(error)}`,
							label,
							replay.tokens + tokensOf(answer),
							{
								rollback: true,
							},
						);
						return;
					}
					results.push(result);
					if (result.rejected === true) {
						await stop(
							"failed",
							result.message ?? "Remote call failed",
							label,
							replay.tokens + tokensOf(answer),
							{
								rollback: true,
							},
						);
						return;
					}
					if (call.name === "skill_read" && result.ok) reads.add(readKeyOf(call));
					if (result.change !== undefined) changes.push(result.change);
					if (result.saved === true) handled = true;
				}
				fresh = true;
				memo = { answer, results, ...(step === 1 ? { prep } : {}) };
				await runtime.memo(stepKey(step), memo as unknown as JsonValue, context);
			}
			const calls = toolCalls(answer);
			if (!fresh) handled = applyResults(calls, results, reads, changes) || handled;
			const tokens = replay.tokens + tokensOf(answer);
			const outcome = changes.length > 0 || handled ? "done" : "nothing";
			if (calls.length === 0 || step >= MAX_STEPS) {
				await stop(
					outcome,
					noteSummary(outcome, changes, withModelNote(setup.fallback ?? "", note) || null),
					label,
					tokens,
				);
				return;
			}
			await runtime.commit(
				() => ({ status: "running" as const, checkpoint: { phase: "step" as const, step: step + 1 } }),
				context,
			);
		},
	},
	abort: (_task, runtime, context) =>
		runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
});

async function fetchReview(conversation: string, context: Context): Promise<ReviewRemoteAnswer> {
	const call = callRemote as unknown as (
		method: "review",
		args: { conversation: string },
		context: Context,
	) => Promise<ReviewRemoteAnswer>;
	return await call("review", { conversation }, context);
}

async function prepFor(runtime: ReviewRuntime, input: ReviewInput, step: number, context: Context): Promise<PrepMemo> {
	if (step > 1) {
		const first = (await runtime.memo(stepKey(1), context)) as unknown as StepMemo | undefined;
		if (first?.prep !== undefined) return first.prep;
	}
	let setup: SetupMemo;
	let rejected = false;
	const guard = withAbortSignal(runtime.signal, context);
	try {
		const answer = await awaitWithContext(fetchReview(String(input.conversation), guard), guard);
		setup = answer.ok
			? { ...answer, rememberArg: input.rememberArg ?? null }
			: { ok: false, reason: answer.reason, message: answer.message };
	} catch (error) {
		if (isAborted(runtime, context)) throw error;
		rejected = true;
		setup = { ok: false, reason: "refused", message: `Remote review call failed: ${errorText(error)}` };
	}
	return { setup, intro: setup.ok ? await introOf(runtime, input, setup, context) : "", rejected };
}

async function introOf(
	runtime: ReviewRuntime,
	input: ReviewInput,
	setup: ReviewSetup,
	context: Context,
): Promise<string> {
	const entries: EntryRecord[] = [];
	const query = {
		maxEntryId: input.until,
		...(input.after === null ? {} : { minEntryId: (input.after + 1) as EntryId }),
		order: "ascending" as const,
	};
	let cursor: Cursor | undefined;
	do {
		const page = await runtime.entries(query, 200, cursor, context);
		entries.push(
			...page.items.filter((entry) => entry.id <= input.until && (input.after === null || entry.id > input.after)),
		);
		cursor = page.next;
	} while (cursor !== undefined);
	const hermes = hermesInstructions(setup, input.scope ?? "combined");
	if (hermes === null) return buildReviewMessage({ entries, focus: input.focus, stateText: setup.text });
	// As Hermes, the instructions follow the conversation, and the focus of `/refine` follows them.
	const focus =
		input.focus === null
			? ""
			: "\n\nThe user explicitly requested this review with the following focus — prioritize it over the general " +
				`instructions above:\n${input.focus}`;
	return `${buildReviewMessage({ entries, focus: null, stateText: setup.text })}\n\n${hermes}${focus}`;
}

function reasoningOf(level: string | undefined): ThinkingLevel | undefined {
	return level === undefined || level === "off" ? undefined : (level as ThinkingLevel);
}

type ResolvedModel =
	| {
			readonly ok: true;
			readonly model: Model<Api>;
			readonly thinking: ThinkingLevel | undefined;
			readonly label: string;
			readonly note: string | null;
	  }
	| { readonly ok: false; readonly message: string; readonly note: string | null; readonly label: string };

async function resolveModel(runtime: ReviewRuntime, setup: ReviewSetup, context: Context): Promise<ResolvedModel> {
	const agent = await runtime.agent(context);
	const chosen = setup.model;
	const chosenModel = chosen === null ? undefined : runtime.models.getModel(chosen.provider, chosen.model);
	if (chosen !== null && chosenModel !== undefined) {
		return {
			ok: true,
			model: chosenModel,
			thinking: reasoningOf(chosen.thinking),
			label: `${chosenModel.provider}/${chosenModel.id}`,
			note: null,
		};
	}
	// Pi Roam gives a session's worker only the models its settings name (the session's and each conversation's), and
	// no other plugin can ask it for one more: a review model none of them uses is not here, as one no longer offered.
	const unused =
		chosen === null
			? null
			: `The review model "${chosen.provider}/${chosen.model}" was not used: a session's worker only holds models ` +
				"the session already uses (or the model is no longer offered)";
	const ref = agent.model;
	if (ref === undefined) {
		const note = unused === null ? null : `${unused}.`;
		return { ok: false, message: "No model is available for this review.", note, label: "" };
	}
	const label = `${ref.provider}/${ref.modelId}`;
	const found = runtime.models.getModel(ref.provider, ref.modelId);
	if (found === undefined) {
		const note = unused === null ? null : `${unused}.`;
		return { ok: false, message: `The conversation's model "${label}" is not available here.`, note, label };
	}
	const note =
		unused === null
			? null
			: `${unused}, so the review ran on the conversation's model. Pick a model the session uses, or "the ` +
				`conversation's model", as the review model in the place's Hermes settings.`;
	return {
		ok: true,
		model: found,
		thinking: reasoningOf(agent.thinkingLevel),
		label: `${found.provider}/${found.id}`,
		note,
	};
}

type Replay = {
	readonly messages: Message[];
	readonly reads: Set<string>;
	readonly changes: ReviewChange[];
	readonly handled: boolean;
	readonly tokens: number;
};

async function replaySteps(runtime: ReviewRuntime, intro: string, step: number, context: Context): Promise<Replay> {
	const messages: Message[] = [{ role: "user", content: intro, timestamp: 0 }];
	const reads = new Set<string>();
	const changes: ReviewChange[] = [];
	let handled = false;
	let tokens = 0;
	for (let earlier = 1; earlier < step; earlier++) {
		const memo = (await runtime.memo(stepKey(earlier), context)) as unknown as StepMemo | undefined;
		if (memo === undefined) break;
		const calls = toolCalls(memo.answer);
		messages.push(memo.answer);
		for (let index = 0; index < calls.length; index++) {
			const result = memo.results[index];
			if (result !== undefined) messages.push(toolResultMessage(calls[index]!, result));
		}
		handled = applyResults(calls, memo.results, reads, changes) || handled;
		tokens += tokensOf(memo.answer);
	}
	return { messages, reads, changes, handled, tokens };
}

type ModelResult =
	| { readonly ok: true; readonly answer: AssistantMessage }
	| { readonly ok: false; readonly message: string; readonly tokens: number };

async function callModel(
	runtime: ReviewRuntime,
	model: Model<Api>,
	thinking: ThinkingLevel | undefined,
	setup: ReviewSetup,
	scope: ReviewScope,
	messages: readonly Message[],
	context: Context,
): Promise<ModelResult> {
	const guard = withAbortSignal(runtime.signal, context);
	const options = { signal: runtime.signal, ...(thinking === undefined ? {} : { reasoning: thinking }) };
	let response: AssistantMessage;
	try {
		response = await awaitWithContext(
			runtime.models.completeSimple(
				model,
				{ systemPrompt: systemPromptOf(setup), messages: [...messages], tools: reviewTools(setup, scope) },
				options,
			),
			guard,
		);
	} catch (error) {
		if (isAborted(runtime, context)) throw error;
		return { ok: false, message: `Review model request failed: ${errorText(error)}`, tokens: 0 };
	}
	if (response.stopReason === "error" || response.stopReason === "aborted") {
		return {
			ok: false,
			message: `Review model error: ${response.errorMessage ?? response.stopReason}`,
			tokens: tokensOf(response),
		};
	}
	return { ok: true, answer: response };
}

function toolCalls(answer: AssistantMessage): ToolCall[] {
	return answer.content.filter((part): part is ToolCall => part.type === "toolCall");
}

function tokensOf(answer: AssistantMessage): number {
	const u = answer.usage as { totalTokens?: number; input?: number; output?: number } | undefined;
	return u === undefined ? 0 : (u.totalTokens ?? (u.input ?? 0) + (u.output ?? 0));
}

function toolResultMessage(call: ToolCall, result: ReviewToolResult): ToolResultMessage {
	const raw = JSON.stringify(result.model);
	const text = raw.length > TOOL_RESULT_MESSAGE_LIMIT ? cutMiddle(raw, TOOL_RESULT_MESSAGE_LIMIT) : raw;
	return {
		role: "toolResult",
		toolCallId: call.id,
		toolName: call.name,
		content: [{ type: "text", text }],
		isError: !result.ok,
		timestamp: 0,
	};
}

function withModelNote(text: string, note: string | null): string {
	const base = text.trim();
	return note === null ? base : base === "" ? note : `${base}\n\n${note}`;
}

function changeWords(changes: readonly ReviewChange[]): string {
	const parts: string[] = [];
	const skills = changes.filter((change) => change.part === "skills");
	if (skills.length > 0) {
		const names = [
			...new Set(skills.map((change) => change.name).filter((name): name is string => name !== null && name !== "")),
		];
		parts.push(
			`${skills.length} skill change${skills.length === 1 ? "" : "s"}${names.length === 0 ? "" : ` (${names.join(", ")})`}`,
		);
	}
	const memory = changes.filter((change) => change.part === "memory").length;
	if (memory > 0) parts.push(`${memory} memory entr${memory === 1 ? "y" : "ies"}`);
	const provider = changes.filter((change) => change.part === "provider").length;
	if (provider > 0) parts.push(`${provider} provider entr${provider === 1 ? "y" : "ies"}`);
	return parts.join(", ");
}

function fixedSummary(changes: readonly ReviewChange[]): string {
	const clauses: string[] = [];
	const saved = changes.filter((change) => change.status === "saved");
	if (saved.length > 0) clauses.push(`Saved ${changeWords(saved)}`);
	const waiting = changes.filter((change) => change.status === "waiting");
	if (waiting.length > 0) clauses.push(`Waiting for approval: ${changeWords(waiting)}`);
	const rejected = changes.filter((change) => change.status === "rejected");
	if (rejected.length > 0) clauses.push(`Rejected: ${changeWords(rejected)}`);
	return clauses.length === 0 ? "No changes." : `${clauses.join("; ")}.`;
}

function noteSummary(outcome: "done" | "nothing", changes: readonly ReviewChange[], note: string | null): string {
	return withModelNote(outcome === "nothing" ? "Nothing to save." : fixedSummary(changes), note);
}

function dedupeChanges(changes: readonly ReviewChange[]): ReviewChange[] {
	const seen = new Set<string>();
	return changes.filter((change) => {
		if (seen.has(change.id)) return false;
		seen.add(change.id);
		return true;
	});
}

function applyResults(
	calls: readonly ToolCall[],
	results: readonly ReviewToolResult[],
	reads: Set<string>,
	changes: ReviewChange[],
): boolean {
	let handled = false;
	for (let index = 0; index < calls.length; index++) {
		const call = calls[index]!;
		const result = results[index];
		if (result === undefined) continue;
		if (call.name === "skill_read" && result.ok) reads.add(readKeyOf(call));
		// Only from here, a finished step: within one step the model has not seen the similar entries yet.
		if (result.checked !== undefined) reads.add(checkedKey(result.checked));
		if (result.change !== undefined) changes.push(result.change);
		if (result.saved === true) handled = true;
	}
	return handled;
}

type FinishData = {
	readonly outcome: "done" | "nothing" | "failed";
	readonly summary: string;
	readonly model: string;
	readonly tokens: number;
	readonly changes: readonly ReviewChange[];
};

async function finish(
	runtime: ReviewRuntime,
	input: ReviewInput,
	data: FinishData,
	context: StepContext,
	options: { readonly report?: Error; readonly rollback?: boolean } = {},
): Promise<void> {
	if (options.report !== undefined) runtime.report(options.report);
	const note = {
		trigger: input.trigger,
		outcome: data.outcome,
		summary: data.summary,
		changes: dedupeChanges(data.changes).map((change) => ({ ...change, scripts: [...change.scripts] })),
		model: data.model,
		tokens: data.tokens,
	};
	const withNote = input.trigger === "refine" || data.outcome !== "nothing";
	await runtime.commit(async (tx) => {
		// Like Hermes counts on after a review that failed, as Hermes does.
		if (options.rollback === true && data.outcome === "failed" && input.scope === undefined) {
			const doc = await tx.doc(ReviewCursorDoc, input.conversation);
			doc.entry = input.after;
			doc.failedAt = input.until;
		}
		if (withNote) await tx.appendEntry(ReviewNote, input.conversation, { data: note });
		return data.outcome === "failed"
			? {
					status: "terminal" as const,
					outcome: { status: "failed" as const, error: { message: data.summary || "review failed" } },
				}
			: { status: "terminal" as const, outcome: { status: "completed" as const, result: null } };
	}, context);
}

function isAborted(runtime: ReviewRuntime, context: Context): boolean {
	return runtime.signal.aborted || context.abortSignal?.aborted === true;
}

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

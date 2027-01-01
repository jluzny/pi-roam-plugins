// The review's always-installed parts: the `afterRun` hook, the two tasks, the `/refine`
// instruction section and the `/refine` tool (only while something is connected). `worker/extension.ts` merges them
// into the Hermes bridge's extension; the tasks and hook check the main conversation, the offer's mode and state.

import type { Context } from "@earendil-works/pi-roam/v1";
import { bool, described, forbidden, obj, opt, str } from "@earendil-works/pi-roam/v1";
import { conversationKey, inputAuthor } from "@earendil-works/pi-roam/v1/harness";
import {
	type ConversationId,
	type Cursor,
	defineExtension,
	type EntryId,
	type EntryRecord,
	GenerationTask,
	type HookApi,
	hook,
	hookTask,
	type RunSummary,
	section,
	ToolResultEntry,
	type Tx,
} from "@earendil-works/pi-roam/v1/worker";
import { defineTool, type SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import { hermesBridgePlugin } from "../../plugin.ts";
import type { Offer } from "../offer.ts";
import { cutMiddle, saidTextOf } from "./input.ts";
import { REFINE_INSTRUCTION } from "./prompt.ts";
import { createReviewInTx, EVERY, Review, ReviewCursorDoc, type ReviewScope, StartReview } from "./task.ts";
import { rememberArgument } from "./tools.ts";

export const REFINE_TOOL = "hermes_bridge__refine";
export const COMMANDS_SECTION = "hermes_bridge_commands";

export type ReviewDeps = {
	readonly settings: { readonly value: SessionSettings | undefined | null };
	readonly offer: () => Offer;
};

export function reviewOffered(offer: Offer): boolean {
	return offer.state === "ready" && (offer.skills || offer.files.length > 0 || offer.providerTools.length > 0);
}

export function reviewExtensionParts(offer: Offer, deps: ReviewDeps) {
	return defineExtension({
		name: hermesBridgePlugin.id("review"),
		tasks: [StartReview, Review],
		hooks: [
			hook(GenerationTask, {
				afterRun: async (run, api, context) => {
					const settings = deps.settings.value;
					const now = deps.offer();
					if (settings?.known !== true || settings.main !== conversationKey(api.conversationId)) return undefined;
					if (!reviewOffered(now) || now.mode === "manual") return undefined;
					const cursor = await api.snapshot(ReviewCursorDoc, api.conversationId, context);
					const after = cursor?.entry ?? null;
					const hermes = now.mode === "like-hermes" ? now.learning : undefined;
					if (hermes !== undefined) {
						if (!hermes.reviews) return undefined;
						// As Hermes: person messages for the memory files, model responses for the skills.
						const memory =
							now.files.length > 0 &&
							(await counted(run, cursor?.memory ?? after, hermes.memoryEvery, isPerson, api, context));
						const skills =
							now.skills &&
							(await counted(run, cursor?.skills ?? after, hermes.skillEvery, isResponse, api, context));
						if (!memory && !skills) return undefined;
						const scope = memory && skills ? "combined" : memory ? "memory" : "skills";
						return {
							tasks: [
								hookTask(StartReview, {
									conversation: api.conversationId,
									after: null,
									until: run.last,
									trigger: "automatic" as const,
									focus: null,
									scope: scope as ReviewScope,
								}),
							],
						};
					}
					const countFrom = laterEntry(after, cursor?.failedAt ?? null);
					if (!(await reviewDue(run, countFrom, api, context))) return undefined;
					return {
						tasks: [
							hookTask(StartReview, {
								conversation: api.conversationId,
								after,
								until: run.last,
								trigger: "automatic" as const,
								focus: null,
								rememberArg: rememberArgument(now.providerTools),
							}),
						],
					};
				},
			}),
		],
		sections: [commandsSection(deps)],
		tools: reviewOffered(offer) ? [refineTool(deps)] : [],
	});
}

async function reviewDue(run: RunSummary, after: EntryId | null, api: HookApi, context: Context): Promise<boolean> {
	let person = 0;
	let tools = 0;
	let cursor: Cursor | undefined;
	do {
		const page = await api.entries({ maxEntryId: run.last, order: "descending" }, 500, cursor, context);
		for (const entry of page.items) {
			if (after !== null && entry.id <= after) return false;
			if (inputAuthor(entry)?.kind === "person" && ++person >= EVERY) return true;
			if (ToolResultEntry.is(entry) && ++tools >= EVERY) return true;
		}
		cursor = page.next;
	} while (cursor !== undefined);
	return false;
}

const isPerson = (entry: EntryRecord): boolean => inputAuthor(entry)?.kind === "person";
const isResponse = (entry: EntryRecord): boolean => entry.model?.some((item) => item.role === "assistant") === true;

/** Whether `every` entries that `counts` came after `after`, up to the end of the run; `every` 0: never. */
async function counted(
	run: RunSummary,
	after: EntryId | null,
	every: number,
	counts: (entry: EntryRecord) => boolean,
	api: HookApi,
	context: Context,
): Promise<boolean> {
	if (every <= 0) return false;
	let seen = 0;
	let cursor: Cursor | undefined;
	do {
		const page = await api.entries({ maxEntryId: run.last, order: "descending" }, 500, cursor, context);
		for (const entry of page.items) {
			if (after !== null && entry.id <= after) return false;
			if (counts(entry) && ++seen >= every) return true;
		}
		cursor = page.next;
	} while (cursor !== undefined);
	return false;
}

function laterEntry(a: EntryId | null, b: EntryId | null): EntryId | null {
	if (a === null) return b;
	if (b === null) return a;
	return a > b ? a : b;
}

async function newestPersonMessage(tx: Tx, conversation: ConversationId) {
	let cursor: Cursor | undefined;
	do {
		const page = await tx.scanEntries({ conversationId: conversation, order: "descending" }, 100, cursor);
		for (const entry of page.items) {
			if (inputAuthor(entry)?.kind === "person") return { id: entry.id, text: saidTextOf(entry).trim() };
		}
		cursor = page.next;
	} while (cursor !== undefined);
	return undefined;
}

function commandsSection(deps: ReviewDeps) {
	return section(COMMANDS_SECTION, ({ conversationId }) => {
		if (!reviewOffered(deps.offer())) return undefined;
		const settings = deps.settings.value;
		if (settings?.known !== true || settings.main !== conversationKey(conversationId)) return undefined;
		return REFINE_INSTRUCTION;
	});
}

function refineTool(deps: ReviewDeps) {
	return defineTool({
		name: REFINE_TOOL,
		description:
			"Starts a review of this conversation now, for a person's `/refine` message. Only when the newest person's " +
			"message starts with `/refine`; the focus is the text after `/refine` in that message, and one review is " +
			"started per such message. Answers at once `{ started, message }`; when a review is already running it " +
			"starts none. Only the main conversation has this tool.",
		parameters: obj({
			focus: opt(described(str({ min: 1, max: 2000 }), "The text after `/refine`; taken from the message itself.")),
		}),
		structuredOutputSchema: obj({ started: bool(), message: str() }),
		direct: true,
		callers: ["model"],
		scope: "main",
		execute: async (_args, api, context) => {
			const settings = deps.settings.value;
			if (settings?.known !== true || settings.main !== conversationKey(api.conversationId)) {
				throw forbidden("hermes-bridge: refine is for the main conversation only");
			}
			const result = await api.commit(async (tx) => {
				const message = await newestPersonMessage(tx, api.conversationId);
				if (message === undefined || !/^\/refine(?:\s+([\s\S]*))?$/.test(message.text)) {
					throw forbidden("hermes-bridge: refine needs the newest person's message to start with /refine");
				}
				const text = cutMiddle(message.text.replace(/^\/refine\s*/, "").trim(), 2_000);
				const doc = await tx.doc(ReviewCursorDoc, api.conversationId);
				if ((doc.refine ?? null) === message.id) {
					return {
						started: false,
						message: "This /refine message has already started a review; none was started.",
					};
				}
				const until = await tx.latestEntryId(api.conversationId);
				if (until === undefined)
					return { started: false, message: "There is nothing in this conversation to review yet." };
				const started = await createReviewInTx(
					tx,
					{
						conversation: api.conversationId,
						after: null,
						until,
						trigger: "refine",
						focus: text === "" ? null : text,
						rememberArg: rememberArgument(deps.offer().providerTools),
						...(deps.offer().mode === "like-hermes" ? { scope: "combined" as const } : {}),
					},
					{ refineEntry: message.id },
				);
				return started
					? { started: true, message: "Started a review of this conversation." }
					: { started: false, message: "A review is already running for this conversation; none was started." };
			}, context);
			return { output: [{ type: "text" as const, text: result.message }], structuredOutput: result };
		},
	});
}

// Recording what a person typed (Like Hermes, the place's switch): at the end of an answered run of the main
// conversation the hook takes the typed words of that run, and a background task hands them to the server, so no turn
// waits. Only the composer's own inputs by a person: never an agent's, a subagent's or a plugin's input, a page's send
// (a widget, comments), a mention's expansion, the chat digest, or a prompt template's text. The server decides
// whether the place records at all, checks for secrets and records each entry once.

import { awaitWithContext, type Context } from "@earendil-works/pi-roam/v1";
import { conversationKey, INPUT_ENTRY, inputAuthor } from "@earendil-works/pi-roam/v1/harness";
import {
	type ConversationId,
	type Cursor,
	defineTask,
	GenerationTask,
	type HookApi,
	hook,
	hookTask,
	type RunSummary,
} from "@earendil-works/pi-roam/v1/worker";
import type { OpenHarness, SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import { fromTemplate, notRecorded } from "../core/record.ts";
import { hermesBridgePlugin } from "../plugin.ts";
import type { Offer } from "./offer.ts";
import { callRemote, type RemoteCall } from "./remote.ts";
import { saidTextOf } from "./review/input.ts";

export const START_RECORD_TASK_NAME = hermesBridgePlugin.id("start-record");
export const RECORD_TASK_NAME = hermesBridgePlugin.id("record");
/** How long after each failed try the next one comes: only for what was certainly not stored. */
const RETRY_MS = [2_000, 10_000];

export type RecordDeps = {
	readonly harness: { readonly value: OpenHarness | undefined };
	readonly settings: { readonly value: SessionSettings | undefined | null };
	readonly offer: () => Offer;
	readonly call?: RemoteCall;
};

type Typed = { readonly entry: string; readonly text: string };
type RecordInput = { readonly conversation: ConversationId; readonly messages: Typed[] };

/** The words a person typed in the run, oldest first. */
async function typedIn(run: RunSummary, api: HookApi, context: Context): Promise<Typed[]> {
	const typed: Typed[] = [];
	let cursor: Cursor | undefined;
	do {
		const page = await api.entries(
			{ minEntryId: run.first, maxEntryId: run.last, order: "ascending" },
			500,
			cursor,
			context,
		);
		for (const entry of page.items) {
			// The harness's own input entry: a page's send has its own kind, and a file's or a widget's text in it.
			if (entry.kind !== INPUT_ENTRY || inputAuthor(entry)?.kind !== "person") continue;
			const text = saidTextOf(entry);
			if (!notRecorded(text)) typed.push({ entry: String(entry.id), text });
		}
		cursor = page.next;
	} while (cursor !== undefined);
	return typed;
}

const absent = (code: string): boolean => code === "not_found" || code === "not_directory";

/**
 * The texts of the prompt templates a `/name` send could have used where `conversation` works (the project's and the
 * user's, as the prompt plugin finds them); `undefined` when that can't be told.
 */
async function templatesOf(
	deps: RecordDeps,
	conversation: ConversationId,
	context: Context,
): Promise<string[] | undefined> {
	const open = deps.harness.value;
	if (open === undefined) return undefined;
	const location = await open.location(conversationKey(conversation), context);
	if (location === undefined) return [];
	const env = await open.env(location, context);
	if (env === undefined) return undefined;
	const project = await env.joinPath([location.folder, ".pi", "prompts"], context);
	if (!project.ok) return undefined;
	const texts: string[] = [];
	for (const folder of [project.value, "~/.config/pi/prompts"]) {
		const listed = await env.listDir(folder, context);
		if (!listed.ok) {
			if (absent(listed.error.code)) continue;
			return undefined;
		}
		for (const entry of listed.value) {
			if (!entry.name.endsWith(".md")) continue;
			const read = await env.readTextFile(entry.path, context);
			if (read.ok) texts.push(read.value);
			else if (!absent(read.error.code) && read.error.code !== "is_directory") return undefined;
		}
	}
	return texts;
}

const pause = (ms: number, context: Context): Promise<void> => {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const waited = new Promise<void>((resolve) => {
		timer = setTimeout(resolve, ms);
	});
	return awaitWithContext(waited, context).finally(() => clearTimeout(timer));
};

/** The recording tasks and hook of one session's worker. */
export function createRecording(deps: RecordDeps) {
	const call = deps.call ?? callRemote;
	const Record = defineTask<RecordInput, { phase: "send" }, null>({
		name: RECORD_TASK_NAME,
		version: 1,
		initial: () => ({ phase: "send" }),
		phases: {
			send: async (task, runtime, context) => {
				const { conversation, messages } = task.input;
				const templates = await templatesOf(deps, conversation, context).catch(() => undefined);
				// Without the templates a file's text could pass for typed words: nothing is sent.
				const typed =
					templates === undefined
						? []
						: messages.filter(({ text }) => !templates.some((file) => fromTemplate(text, file)));
				for (let tried = 0; typed.length > 0; tried++) {
					const answer = await call(
						"record",
						{ conversation: conversationKey(conversation), messages: typed },
						context,
					).catch((error: unknown) => {
						if (context.abortSignal?.aborted === true) throw error;
						return undefined;
					});
					// Only what is certain not to be stored is sent again.
					const again = answer === undefined || (!answer.ok && answer.reason === "unavailable");
					if (!again || tried >= RETRY_MS.length) break;
					await pause(RETRY_MS[tried]!, context);
				}
				await runtime.commit(
					() => ({ status: "terminal", outcome: { status: "completed", result: null } }),
					context,
				);
			},
		},
		abort: (_task, runtime, context) =>
			runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
	});
	const Start = defineTask<RecordInput, { phase: "start" }, null>({
		name: START_RECORD_TASK_NAME,
		version: 1,
		initial: () => ({ phase: "start" }),
		phases: {
			start: async (task, runtime, context) => {
				await runtime.commit(async (tx) => {
					await tx.createTask(Record, task.input, {
						ownership: { kind: "conversation" },
						conversationId: task.input.conversation,
						background: true,
					});
					return { status: "terminal", outcome: { status: "completed", result: null } };
				}, context);
			},
		},
		abort: (_task, runtime, context) =>
			runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
	});
	return {
		tasks: [Start, Record],
		hooks: [
			hook(GenerationTask, {
				afterRun: async (run, api, context) => {
					const settings = deps.settings.value;
					if (settings?.known !== true || settings.main !== conversationKey(api.conversationId)) return undefined;
					const offer = deps.offer();
					if (offer.mode !== "like-hermes" || offer.state === "off") return undefined;
					const messages = await typedIn(run, api, context);
					if (messages.length === 0) return undefined;
					return { tasks: [hookTask(Start, { conversation: api.conversationId, messages })] };
				},
			}),
		],
	};
}

/** The recording's parts, as the worker makes them once. */
export type Recording = ReturnType<typeof createRecording>;

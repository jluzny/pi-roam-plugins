// The worker side: reporting a run a usage limit stopped, and resuming it when the server says the window is open.

import {
	allow,
	awaitWithContext,
	type Context,
	constant,
	contribute,
	defineFacet,
	deny,
	type EpochMs,
	epochNow,
	epochOf,
	reportError,
	until,
	untilAborted,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { conversationId, conversationKey, inputAuthor } from "@earendil-works/pi-roam/v1/harness";
import { builtInKindOf, CompatibleKind, type ModelId, type ProviderId } from "@earendil-works/pi-roam/v1/providers";
import {
	AgentDoc,
	ConversationBusy,
	defineExtension,
	type EntryRecord,
	GenerationTask,
	hook,
	LiveDoc,
	type RunEnd,
	type RunEndApi,
	type Tx,
} from "@earendil-works/pi-roam/v1/worker";
import {
	HarnessPlugins,
	HeldThings,
	type Holding,
	SessionHarness,
	SessionSettings,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { StopsDoc } from "@earendil-works/pi-roam/v1/worker/sessions";
import { classify, troubleCause } from "./classify.ts";
import { type FailureReport, Reports, Resume, ResumeNote, type ResumeOutcome } from "./contract.ts";
import { contributeHold } from "./hold.ts";
import { messages } from "./messages.ts";
import { autoResumePlugin } from "./plugin.ts";
import { reportTimeoutMs, retryMs, timingFromEnv } from "./rules.ts";

/** The names the model provider goes by in the note. */
const LABELS: Readonly<Record<string, string>> = {
	radius: "Radius",
	anthropic: "Claude",
	"opencode-go": "OpenCode Go",
	"openai-codex": "OpenAI Codex",
	openai: "OpenAI",
};

export default defineFacet((host) => {
	// The server resumes a conversation on its session's worker; holding the remote starts a stopped worker.
	host.serve(
		Resume,
		(_params, _principal, _admitted, self) => {
			const harnesses = self.registry(SessionHarness);
			const settings = self.registry(SessionSettings);
			const held = self.registry(HeldThings);
			return {
				go: async (args, context): Promise<ResumeOutcome> => {
					context.abortSignal?.throwIfAborted();
					const harness = await until(harnesses, (value) => value !== undefined, context);
					if (harness === undefined) return "notready";
					await harness.ready(context);
					context.abortSignal?.throwIfAborted();
					if (harness.closing) return "notready";
					const now0 = settings.value;
					if (now0 === undefined || now0 === null || !now0.known) return "notready";
					if (now0.ended || now0.main !== args.conversation) return "superseded";
					const durable = harness.durable;
					const found = await durable.conversation(conversationId(args.conversation), context);
					if (found === undefined) return "superseded";
					const conversation = found;
					const id = conversation.id;
					const noteRequest = `${ResumeNote.kind}:${args.automatic === true ? "auto" : "manual"}:${args.task}`;
					const continueRequest = `${autoResumePlugin.id("continue")}:${args.task}`;
					// Every commit first checks the failure is still the same, not stopped, still main, with the same model.
					// A run under way that already has our note or continue request is this resume still going: answer sent.
					const check = async (tx: Tx): Promise<"ok" | "sent" | "superseded" | "model" | "notready"> => {
						context.abortSignal?.throwIfAborted();
						if (harness.closing) return "notready";
						const live = await tx.doc(LiveDoc, id);
						if (live.run !== undefined) {
							const note = await tx.submissionByRequest(id, noteRequest);
							const continued = await tx.submissionByRequest(id, continueRequest);
							if (note !== undefined || continued !== undefined) return "sent";
							return "superseded";
						}
						const failure = live.runFailure;
						if (failure === undefined || failure.taskId !== args.task) return "superseded";
						const stops = await tx.doc(StopsDoc, id);
						const stop = stops.run;
						if (
							stop !== undefined &&
							(stop.kind === "submission" ? stop.id === failure.inputs[0] : stop.id === failure.taskId)
						)
							return "superseded";
						const current = settings.value;
						if (current === undefined || current === null || !current.known) return "notready";
						if (current.ended || current.main !== args.conversation) return "superseded";
						const agent = await tx.doc(AgentDoc, id);
						const model = agent.model;
						if (model === undefined || model.provider !== args.provider || model.modelId !== args.model)
							return "model";
						return "ok";
					};
					const now = epochNow();
					const label = providerInfo(args.provider, held.value).label;
					const text = messages(
						args.cause === "connection" ? "noteConnection" : args.cause === "server" ? "noteServer" : "note",
						new Date(args.from).toISOString(),
						label,
						new Date(now).toISOString(),
					);
					context.abortSignal?.throwIfAborted();
					const noted = await conversation.commit(async (tx) => {
						const state = await check(tx);
						if (state !== "ok") return state;
						await conversation.admit(tx, {
							type: "write",
							requestId: noteRequest,
							entry: {
								kind: ResumeNote.kind,
								data: {
									from: args.from,
									now,
									...(args.automatic === true ? { automatic: true } : {}),
									...(args.cause === undefined ? {} : { cause: args.cause }),
								},
								model: [{ role: "user", content: [{ type: "text", text }], timestamp: now }],
							},
						});
						return "ok";
					}, context);
					if (noted !== "ok") return noted;
					try {
						context.abortSignal?.throwIfAborted();
						return await conversation.commit(async (tx) => {
							const state = await check(tx);
							if (state !== "ok") return state;
							await conversation.admit(tx, {
								type: "continue",
								requestId: continueRequest,
							});
							return "sent";
						}, context);
					} catch (error) {
						// A run started between the two commits (for instance from queued messages): the work goes on already.
						if (error instanceof ConversationBusy) return "sent";
						throw error;
					}
				},
			};
		},
		{
			admit: (_params, principal) =>
				constant(principal.kind === "server" ? allow({}) : deny("auto-resume: the server only resumes a worker")),
			accepts: { 1: { methods: { go: { args: (args) => args } } } },
		},
	);

	contribute(host, autoResumePlugin.id("watcher"), (self) => {
		const harnesses = self.registry(SessionHarness);
		const settings = self.registry(SessionSettings);
		const held = self.registry(HeldThings);
		const reports = self.get(Reports, {});
		let live: Context | undefined;

		/** Reports a failed run; once more after a lost link. */
		const report = async (failure: FailureReport, context: Context) => {
			const t = timingFromEnv();
			const bounded = withAbortSignal(AbortSignal.timeout(reportTimeoutMs(t)), context);
			try {
				await reports.failed(failure, bounded);
			} catch (error) {
				if (context.abortSignal?.aborted === true) throw error;
				await pause(retryMs(t), context);
				await reports.failed(failure, withAbortSignal(AbortSignal.timeout(reportTimeoutMs(t)), context));
			}
		};

		const ended = async (end: RunEnd, api: RunEndApi, context: Context) => {
			if (end.kind !== "unanswered" || end.reason !== "model_error") return;
			const harness = harnesses.value;
			if (harness === undefined) return;
			const current = settings.value;
			if (current === undefined || current === null || !current.known || current.ended) return;
			const key = conversationKey(api.conversationId);
			if (current.main !== key) return;
			const agent = await harness.durable.snapshot(AgentDoc, api.conversationId, context);
			const model = agent?.model;
			if (model === undefined) return;
			const now: EpochMs = epochOf(api.now());
			let text = end.detail ?? "";
			let diagnosticProvider: string | undefined;
			if (end.last !== undefined) {
				const entry = await api.entry(end.last, context);
				const seen = failureDiagnostic(entry);
				if (seen !== undefined) {
					diagnosticProvider = seen.provider;
					text = [text, ...seen.texts].filter((part) => part !== "").join("\n");
				}
			}
			const info = providerInfo(model.provider as ProviderId, held.value);
			const classified = classify(text, diagnosticProvider ?? info.type, now);
			if (classified.verdict === "never") return;
			let byPerson = false;
			if (end.first !== undefined) {
				const first = await api.entry(end.first, context);
				byPerson = inputAuthor(first)?.kind === "person";
			}
			const task = Number(end.taskId);
			const first = end.first === undefined ? 0 : Number(end.first);
			if (!Number.isSafeInteger(task) || task < 1 || !Number.isSafeInteger(first) || first < 0) return;
			const silent = await quietRepeat(end, api, classified.verdict, diagnosticProvider ?? info.type, context);
			await report(
				{
					conversation: key,
					task,
					first,
					byPerson,
					provider: model.provider as ProviderId,
					model: model.modelId as ModelId,
					failedAt: now,
					verdict: classified.verdict,
					...(classified.verdict === "trouble" ? { cause: troubleCause(text) } : {}),
					silent,
					...(classified.resetAt === undefined ? {} : { resetAt: classified.resetAt }),
				},
				context,
			);
		};

		/** Runs `work` in the background for as long as this object lives. */
		const start = (work: (context: Context) => Promise<void>) => {
			const context = live;
			if (context === undefined) return;
			void work(context).catch((error: unknown) => {
				if (context.abortSignal?.aborted !== true) reportError("auto-resume: a failure report", error, context);
			});
		};

		self.contribute(HarnessPlugins, [
			defineExtension({
				name: autoResumePlugin.id("watcher"),
				hooks: [hook(GenerationTask, { onRunEnd: (end, api) => start((context) => ended(end, api, context)) })],
			}),
		]);

		self.onLive(async (context) => {
			live = context;
			try {
				await untilAborted(context);
			} finally {
				live = undefined;
			}
		});
	});

	// The reserve's hold is contributed as an object of its own: see `hold.ts`.
	contributeHold(host);
});

/**
 * Whether this failure is only our own automatic continue failing the same way again before doing any work: the most
 * recent note is automatic, nothing said or answered came after it, and the previous failure was the same kind.
 * Anything else, including any doubt or a history read that fails, is false so it alerts.
 */
export async function quietRepeat(
	end: RunEnd,
	api: RunEndApi,
	verdict: "limit" | "overload" | "trouble",
	providerType: string,
	context: Context,
): Promise<boolean> {
	try {
		if (end.kind !== "unanswered" || end.last === undefined) return false;
		let cursor: Readonly<Record<string, unknown>> | undefined;
		let worked = false;
		let said = false;
		for (;;) {
			const page = await api.entries(
				{
					...(end.first === undefined ? {} : { minEntryId: end.first }),
					maxEntryId: end.last,
					order: "descending",
				},
				100,
				cursor as never,
				context,
			);
			for (const entry of page.items) {
				if (entry.kind === ResumeNote.kind) {
					const automatic =
						typeof entry.data === "object" && entry.data !== null
							? (entry.data as { readonly automatic?: unknown }).automatic === true
							: false;
					if (!automatic || worked || said) return false;
					const previous = await previousFailureVerdict(api, entry.id, providerType, context);
					return previous === verdict;
				}
				for (const message of entry.model ?? []) {
					if (message.role === "user") said = true;
					if (
						message.role === "assistant" &&
						!["error", "aborted", "pending", "deferred"].includes(message.stopReason)
					)
						worked = true;
				}
			}
			if (page.next === undefined) return false;
			cursor = page.next;
		}
	} catch {
		// A history read that fails is no reason to lose the failure report and the pause.
		return false;
	}
}

/** Whether the failure just before entry `before` was a limit, an overload or trouble (`undefined`: none found). */
async function previousFailureVerdict(
	api: RunEndApi,
	before: EntryRecord["id"],
	providerType: string,
	context: Context,
): Promise<"limit" | "overload" | "trouble" | undefined> {
	let cursor: Readonly<Record<string, unknown>> | undefined;
	for (;;) {
		const page = await api.entries(
			{ maxEntryId: (before - 1) as EntryRecord["id"], order: "descending" },
			100,
			cursor as never,
			context,
		);
		for (const entry of page.items) {
			for (const message of entry.model ?? []) {
				if (message.role !== "assistant" || message.stopReason !== "error") continue;
				const seen = failureDiagnostic(entry);
				const messageText =
					"errorMessage" in message && typeof message.errorMessage === "string" ? message.errorMessage : "";
				const text = [messageText, ...(seen?.texts ?? [])].filter((part) => part !== "").join("\n");
				const verdict = classify(text, seen?.provider ?? providerType, epochOf(message.timestamp)).verdict;
				return verdict === "never" ? undefined : verdict;
			}
		}
		if (page.next === undefined) return undefined;
		cursor = page.next;
	}
}

/** What a provider thing is, as far as the worker knows: its pi-ai type and the name the note calls it. */
function providerInfo(provider: ProviderId, holding: Holding | undefined | null): { type: string; label: string } {
	const known: readonly (readonly [string, ReturnType<typeof builtInKindOf>])[] = [
		["radius", builtInKindOf("radius")],
		["anthropic", builtInKindOf("anthropic")],
		["opencode-go", builtInKindOf("opencode-go")],
		["openai-codex", builtInKindOf("openai-codex")],
		["openai", builtInKindOf("openai")],
	];
	if (holding !== undefined && holding !== null) {
		for (const list of holding.things.values()) {
			for (const thing of list) {
				if (thing.thing !== provider) continue;
				if (thing.kind === CompatibleKind.name) return { type: "compatible", label: "the model provider" };
				for (const [type, Kind] of known) {
					if (Kind !== undefined && thing.kind === Kind.name) {
						return { type, label: LABELS[type] ?? "the model provider" };
					}
				}
				return { type: "", label: "the model provider" };
			}
		}
	}
	return { type: "", label: "the model provider" };
}

/** The pi-ai provider and texts of a `pi_messages_response_failure` diagnostic on `entry`, if any. */
function failureDiagnostic(
	entry: EntryRecord | undefined,
): { readonly provider?: string; readonly texts: readonly string[] } | undefined {
	for (const message of entry?.model ?? []) {
		if (message.role !== "assistant") continue;
		for (const diagnostic of message.diagnostics ?? []) {
			if (diagnostic.type !== "pi_messages_response_failure") continue;
			const details =
				typeof diagnostic.details === "object" && diagnostic.details !== null
					? (diagnostic.details as Record<string, unknown>)
					: {};
			const provider = typeof details.provider === "string" ? details.provider : undefined;
			const texts: string[] = [];
			if (diagnostic.error?.message !== undefined) texts.push(diagnostic.error.message);
			const inner = details.error;
			if (typeof inner === "object" && inner !== null) {
				const fields = inner as Record<string, unknown>;
				if (typeof fields.message === "string") texts.push(fields.message);
				if (typeof fields.code === "string") texts.push(fields.code);
			}
			return { ...(provider === undefined ? {} : { provider }), texts };
		}
	}
	return undefined;
}

function pause(ms: number, context: Context): Promise<void> {
	return awaitWithContext(new Promise<void>((resolve) => setTimeout(resolve, ms)), context);
}

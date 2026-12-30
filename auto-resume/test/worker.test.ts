// On a real server with a session's worker (settings from the agent thing): a usage-limit failure is reported,
// and a resume places one note and one continue run, refusing when the failure moved on.

import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { afterEach, beforeEach, it } from "node:test";
import { BACKGROUND_CONTEXT as context, until, withAbortSignal } from "@earendil-works/pi-roam/v1";
import { type ConversationKey, inputAuthor } from "@earendil-works/pi-roam/v1/harness";
import {
	owner as machineOwner,
	TEST_MODEL_PROVIDER,
	type TestHarness,
	type TestServer,
	testHarness,
	testServer,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import {
	AgentDoc,
	type ConversationId,
	configure,
	fauxAssistantMessage,
	fauxText,
	fauxToolCall,
	LiveDoc,
} from "@earendil-works/pi-roam/v1/worker";
import { SessionSettings } from "@earendil-works/pi-roam/v1/worker/harness";
import { stopConversation } from "@earendil-works/pi-roam/v1/worker/sessions";
import { Pause, type PausedRow, Resume, ResumeNote, type ResumeOutcome } from "../plugin/contract.ts";
import { quietRepeat } from "../plugin/worker.ts";
import { makePluginRepo } from "./fixture.ts";
import { OldResume } from "./old-contracts.ts";

const SPAWN = "pi__subagents__tools__spawn";
const GO_LIMIT =
	"429 GoUsageLimitError: You have reached your monthly usage limit. Limit: monthly, resets in 18d 12h. Use balance to continue.";
const BILLING = "402 insufficient_quota: billing is disabled";
const DAY = 24 * 60 * 60 * 1000;

let t: TestServer;
let h: TestHarness;
let repo: string;
const saved = new Map<string, string | undefined>();

function setEnv(key: string, value: string): void {
	if (!saved.has(key)) saved.set(key, process.env[key]);
	process.env[key] = value;
}

function restoreEnv(): void {
	for (const [key, value] of saved) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	saved.clear();
}

beforeEach(async () => {
	setEnv("PI_AUTO_RESUME_MINUTE_MS", "60000");
	setEnv("PI_AUTO_RESUME_SECOND_MS", "1000");
	repo = await makePluginRepo(["auto-resume"]);
	t = await testServer({ plugins: [repo, TEST_MODEL_PROVIDER] }, context);
	await machineOwner(t, context);
	h = await testHarness(t, { plugins: [repo], settings: "agent thing" }, context);
});

afterEach(async () => {
	try {
		await h?.close(context);
	} finally {
		try {
			await t?.close(context);
		} finally {
			if (repo !== undefined) await rm(repo, { recursive: true, force: true });
			restoreEnv();
		}
	}
});

const failure = (errorMessage: string) => fauxAssistantMessage([], { stopReason: "error", errorMessage });
const say = (text: string) => fauxAssistantMessage([fauxText(text)]);

/** The paused row of conversation `conversation`, null when none. */
async function rowOf(conversation: ConversationKey = "1" as ConversationKey): Promise<PausedRow | null> {
	return t.host.root(async (ctx) => {
		const ref = await ctx.get(Pause, { session: h.session, conversation });
		const row = await until(ref.row!, (value) => value !== undefined, within("the row", ctx));
		return row ?? null;
	}, context);
}

async function waitRow(conversation: ConversationKey = "1" as ConversationKey, after?: number): Promise<PausedRow> {
	return t.host.root(async (ctx) => {
		const ref = await ctx.get(Pause, { session: h.session, conversation });
		const row = await until(
			ref.row!,
			(value) => value != null && (after === undefined || value.task !== after),
			within("the paused row", ctx),
		);
		return row!;
	}, context);
}

/** Asks the server's worker to resume the row's failed run. */
function go(row: PausedRow, cause?: "connection" | "server"): Promise<ResumeOutcome> {
	// The server's call to the session's worker: the worker host runs the call as the server (its trusted base).
	return h.host.root(
		async (ctx) => {
			const worker = await ctx.get(Resume, { session: h.session });
			return worker.go(
				{
					conversation: row.conversation,
					task: row.task,
					provider: row.provider,
					model: row.model,
					from: row.failedAt,
					...(cause === undefined ? {} : { cause }),
				},
				ctx,
			);
		},
		context,
		{ principal: { kind: "server" } },
	);
}

async function entries() {
	const { durable } = await h.harness(context);
	const page = await durable.commit(
		(tx) => tx.scanEntries({ conversationId: 1 as ConversationId, order: "ascending" }, 200),
		context,
	);
	return page.items;
}

async function sleep(ms: number) {
	await new Promise((resolve) => setTimeout(resolve, ms));
}

it("reports a limit once, not a billing error and not a subagent's failure", async () => {
	h.respond([failure(BILLING)]);
	await h.ask("Bill.", context);
	await sleep(300);
	assert.equal(await rowOf(), null, "a billing error is not resumed");

	const before = Date.now();
	h.respond([failure(GO_LIMIT)]);
	await h.ask("Go limit.", context);
	const row = await waitRow();
	assert.equal(row.state, "waiting");
	assert.equal(row.attempts, 0);
	assert.equal(row.seenClosed, false);
	assert.equal(row.first > 0, true);
	assert.ok(row.resetAt > before + 18 * DAY, "the stated reset is kept");
	assert.ok(row.sendAt >= row.resetAt + 30_000, "send waits past the reset");
	assert.equal(row.provider.length > 0, true);

	// A subagent's failure in the same session is not the main conversation's.
	const step = (request: unknown) => {
		const text = JSON.stringify(request);
		if (!text.includes("MAIN")) return failure(GO_LIMIT);
		return text.includes("helper")
			? say("The helper failed.")
			: fauxAssistantMessage(
					[
						fauxToolCall("codemode", {
							code: `return await tools.${SPAWN}({ name: "helper", task: "Fail.", once: true }).catch(String);`,
						}),
					],
					{ stopReason: "toolUse" },
				);
	};
	h.respond(Array.from({ length: 12 }, () => step));
	await h.ask("MAIN: go.", context);
	await sleep(300);
	const after = await rowOf();
	assert.ok(after !== null, "the main conversation's row is still there");
	assert.equal(after.task, row.task, "the subagent's failure was not reported");
});

it("go places one note and one continue run, and repeating adds nothing", async () => {
	h.respond([failure(GO_LIMIT)]);
	await h.ask("Go limit.", context);
	const row = await waitRow();
	const before = (await entries()).length;
	h.respond([say("Continuing.")]);
	assert.equal(await go(row), "sent");
	// Wait for the note and the continued run's answer to be placed.
	const deadline = Date.now() + 10_000;
	let list = await entries();
	while (
		(list.filter((entry) => entry.kind === ResumeNote.kind).length === 0 || list.slice(before).length < 2) &&
		Date.now() < deadline
	) {
		await sleep(100);
		list = await entries();
	}
	const notes = list.filter((entry) => entry.kind === ResumeNote.kind);
	assert.equal(notes.length, 1);
	const note = notes[0]!;
	assert.equal(inputAuthor(note), undefined, "the note has no author");
	assert.equal((note.data as { from: number; now: number }).from, row.failedAt);
	assert.ok((note.data as { from: number; now: number }).now >= row.failedAt);
	const content = note.model?.[0]?.content;
	const words =
		typeof content === "string"
			? content
			: Array.isArray(content)
				? content.flatMap((part) => (part.type === "text" && "text" in part ? [part.text] : [])).join("\n")
				: "";
	assert.match(words ?? "", /Work stopped at .* reached a limit; it is now .*. Continue where you stopped\./);
	assert.match(words ?? "", /Subagents that failed with a rate or usage limit kept their context/);
	// The continue placed no new user entry of its own: just the note and the answer.
	const added = list.slice(before);
	assert.equal(added.length, 2, "one note and one answer");
	assert.equal(added[0]!.kind, ResumeNote.kind);
	assert.equal(added[1]!.model?.[0]?.role, "assistant", "the continued run answered");

	assert.equal(await go(row), "superseded", "a repeat adds nothing");
	await sleep(200);
	assert.equal((await entries()).filter((entry) => entry.kind === ResumeNote.kind).length, 1);
});

it("answers sent for a repeated go while its resumed run is still going", async () => {
	h.respond([failure(GO_LIMIT)]);
	await h.ask("Go limit.", context);
	const row = await waitRow();
	h.respond([
		fauxAssistantMessage(
			[fauxToolCall("codemode", { code: "await tools.bash({ command: 'sleep 1.5' }); return 'waited';" })],
			{ stopReason: "toolUse" },
		),
		say("Finished."),
	]);
	assert.equal(await go(row), "sent");
	const open = await h.harness(context);
	const deadline = Date.now() + 2_500;
	for (;;) {
		const live = await open.durable.snapshot(LiveDoc, 1 as ConversationId, context);
		if (live?.run !== undefined) break;
		if (Date.now() >= deadline) break;
		await sleep(20);
	}
	assert.equal(await go(row), "sent", "a repeat while the resumed run is still going answers sent");
	const entriesDeadline = Date.now() + 5_000;
	while (!JSON.stringify(await entries()).includes("Finished.") && Date.now() < entriesDeadline) await sleep(50);
});

it("answers sent when its note starts a run from a queued message", async () => {
	h.respond([
		fauxAssistantMessage([fauxToolCall("codemode", { code: "return 'ok';" })], { stopReason: "toolUse" }),
		failure(GO_LIMIT),
		say("Queued answer."),
	]);
	const open = await h.harness(context);
	const conversation = await open.durable.conversation(1 as ConversationId, context);
	assert.ok(conversation !== undefined);
	const first = await conversation.submit(
		{
			type: "input",
			content: [{ type: "text", text: "First." }],
			whenBusy: "steer",
			requestId: "queued-first",
		},
		context,
	);
	const deadline = Date.now() + 2_000;
	for (;;) {
		const live = await open.durable.snapshot(LiveDoc, 1 as ConversationId, context);
		if (live?.run !== undefined) break;
		if (Date.now() > deadline) break;
		await sleep(10);
	}
	await conversation.submit(
		{
			type: "input",
			content: [{ type: "text", text: "Queued." }],
			whenBusy: "followUp",
			requestId: "queued-second",
		},
		context,
	);
	await first.wait(context);
	const row = await waitRow();
	assert.equal(await go(row), "sent", "the note started a run with the queued message");
});

it("answers notready while the harness is closing instead of dropping the row", async () => {
	h.respond([failure(GO_LIMIT)]);
	await h.ask("Go limit.", context);
	const row = await waitRow();
	const open = await h.harness(context);
	Object.defineProperty(open, "closing", { value: true, configurable: true });
	assert.equal(await go(row), "notready", "a closing harness is temporary, not superseded");
});

it("answers notready while the session's settings are not known yet instead of dropping the row", async () => {
	h.respond([failure(GO_LIMIT)]);
	await h.ask("Go limit.", context);
	const row = await waitRow();
	const reg = await h.host.registry(SessionSettings, context);
	Object.defineProperty(reg.value, "known", { configurable: true, value: false });
	assert.equal(await go(row), "notready");
});

it("stops a late worker call once its context is aborted", async () => {
	h.respond([failure(GO_LIMIT)]);
	await h.ask("Go limit.", context);
	const row = await waitRow();
	const open = await h.harness(context);
	const release = Promise.withResolvers<void>();
	const started = Promise.withResolvers<void>();
	Object.defineProperty(open, "ready", {
		configurable: true,
		value: async () => {
			started.resolve();
			await release.promise;
		},
	});
	const abort = new AbortController();
	const call = h.host.root(
		async (ctx) => {
			const worker = await ctx.get(Resume, { session: h.session });
			return worker.go(
				{
					conversation: row.conversation,
					task: row.task,
					provider: row.provider,
					model: row.model,
					from: row.failedAt,
				},
				withAbortSignal(abort.signal, ctx),
			);
		},
		context,
		{ principal: { kind: "server" } },
	);
	await started.promise;
	abort.abort();
	release.resolve();
	await assert.rejects(call);
	await sleep(200);
	const list = await entries();
	assert.equal(list.filter((entry) => entry.kind === ResumeNote.kind).length, 0, "the aborted call placed no note");
	assert.equal(JSON.stringify(list).includes("Continuing."), false, "the aborted call ran nothing");
});

it("refuses a late go for an older task after a newer failure", async () => {
	h.respond([failure(GO_LIMIT)]);
	await h.ask("First go limit.", context);
	const first = await waitRow();
	h.respond([failure(GO_LIMIT)]);
	await h.ask("Second go limit.", context);
	const second = await waitRow("1" as ConversationKey, first.task);
	assert.notEqual(second.task, first.task);
	h.respond([say("Late answer.")]);
	assert.equal(await go(first), "superseded");
	await sleep(200);
	const list = await entries();
	assert.equal(list.filter((entry) => entry.kind === ResumeNote.kind).length, 0, "the late go placed no note");
	assert.equal(JSON.stringify(list).includes("Late answer."), false, "the late go ran nothing");
});

it("go refuses after a person's message, a Stop or a model change", async () => {
	h.respond([failure(GO_LIMIT)]);
	await h.ask("Go limit.", context);
	const row = await waitRow();

	// A person's message starts a new run; the old failure no longer matches.
	h.respond([say("Answering the person.")]);
	await h.ask("A person's message.", context);
	assert.equal(await go(row), "superseded");
	assert.equal((await entries()).filter((entry) => entry.kind === ResumeNote.kind).length, 0);

	// A new failure, then a Stop naming it.
	h.respond([failure(GO_LIMIT)]);
	await h.ask("Another limit.", context);
	const second = await waitRow("1" as ConversationKey, row.task);
	assert.notEqual(second.task, row.task);
	const open = await h.harness(context);
	await stopConversation(open, second.conversation, context);
	assert.equal(await go(second), "superseded");
	assert.equal((await entries()).filter((entry) => entry.kind === ResumeNote.kind).length, 0);

	// A new failure, then a model change.
	h.respond([failure(GO_LIMIT)]);
	await h.ask("Third limit.", context);
	const third = await waitRow("1" as ConversationKey, second.task);
	await open.durable.commit(async (tx) => {
		await configure(tx, 1 as ConversationId, {
			model: { provider: third.provider, modelId: "faux-thinking" as never },
		});
	}, context);
	const agent = await open.durable.snapshot(AgentDoc, 1 as ConversationId, context);
	assert.equal(agent?.model?.modelId, "faux-thinking", "the conversation's model changed");
	assert.equal(await go(third), "model");
	assert.equal((await entries()).filter((entry) => entry.kind === ResumeNote.kind).length, 0);
});

it("treats a history read that fails as no quiet repeat, so the failure still pauses", async () => {
	const api = {
		entries: async () => {
			throw new Error("history unreadable");
		},
	} as never;
	const end = { kind: "unanswered", taskId: 1, last: 1 } as never;
	assert.equal(await quietRepeat(end, api, "limit", "", context), false);
});

it("Resume now places its own note even when an automatic note was left", async () => {
	h.respond([failure(GO_LIMIT)]);
	await h.ask("Go limit.", context);
	const row = await waitRow();
	const open = await h.harness(context);
	const conversation = await open.durable.conversation(1 as ConversationId, context);
	assert.ok(conversation !== undefined);
	await conversation.commit(async (tx) => {
		await conversation.admit(tx, {
			type: "write",
			// The key automatic notes used before this fix: an older automatic note left behind.
			requestId: `${ResumeNote.kind}:${row.task}`,
			entry: {
				kind: ResumeNote.kind,
				data: { from: row.failedAt, now: row.failedAt, automatic: true },
				model: [
					{
						role: "user",
						content: [{ type: "text", text: "Automatic note left behind." }],
						timestamp: row.failedAt,
					},
				],
			},
		});
	}, context);
	h.respond([say("Continuing.")]);
	assert.equal(await go(row), "sent");
	const deadline = Date.now() + 3_000;
	let list = await entries();
	while (
		!list.some(
			(entry) =>
				entry.kind === ResumeNote.kind &&
				(entry.data as { readonly automatic?: unknown } | undefined)?.automatic !== true,
		) &&
		Date.now() < deadline
	) {
		await sleep(50);
		list = await entries();
	}
	assert.ok(
		list.some(
			(entry) =>
				entry.kind === ResumeNote.kind &&
				(entry.data as { readonly automatic?: unknown } | undefined)?.automatic !== true,
		),
		"Resume now wrote its own, non-automatic note",
	);
});

it("classifies the previous failure at its own time when the reset has passed", async () => {
	const failedAt = Date.now() - 120_000;
	const reset = new Date(failedAt + 60_000).toISOString();
	const text = `402 {"error":{"code":"insufficient_credits_for_paid_model","message":"Your balance is too low."}} resets at ${reset}`;
	const prior = {
		id: 10,
		model: [
			{
				role: "assistant",
				stopReason: "error",
				errorMessage: text,
				timestamp: failedAt,
			},
		],
	};
	const note = { id: 20, kind: ResumeNote.kind, data: { from: failedAt, now: failedAt, automatic: true } };
	const api = {
		entries: async (query: { readonly maxEntryId?: number }) => ({
			items: query.maxEntryId === 19 ? [prior] : [note],
		}),
	} as never;
	const end = { kind: "unanswered", taskId: 1, first: 10, last: 30 } as never;
	assert.equal(await quietRepeat(end, api, "limit", "radius", context), true);
});

it("tells the agent truthfully about a dropped connection and to check a tool call before repeating it", async () => {
	h.respond([failure("the link closed")]);
	await h.ask("Connection dropped.", context);
	const row = await waitRow();
	assert.equal(row.state, "waiting");
	h.respond([say("Continuing.")]);
	assert.equal(await go(row, "connection"), "sent");
	const deadline = Date.now() + 8_000;
	let notes: readonly { data?: unknown; model?: readonly { content?: unknown }[] }[] = [];
	while (Date.now() < deadline) {
		notes = (await entries()).filter((entry) => entry.kind === ResumeNote.kind);
		if (notes.length > 0 && JSON.stringify(await entries()).includes("Continuing.")) break;
		await sleep(50);
	}
	assert.equal(notes.length, 1);
	assert.equal((notes[0]!.data as { readonly cause?: unknown }).cause, "connection");
	const content = notes[0]!.model?.[0]?.content;
	const words =
		typeof content === "string"
			? content
			: Array.isArray(content)
				? content.flatMap((part) => (part.type === "text" && "text" in part ? [part.text] : [])).join("\n")
				: "";
	assert.match(words ?? "", /because the connection to the model provider failed; it is now /);
	assert.match(
		words ?? "",
		/Anything you read before the pause may be out of date: check it again before acting on it\./,
	);
	assert.match(words ?? "", /A tool call that was under way may or may not have run: check before repeating it\./);
	assert.doesNotMatch(words ?? "", /reached a limit/);
});

it("tells the agent truthfully about a server error", async () => {
	h.respond([failure("bad gateway")]);
	await h.ask("Server error.", context);
	const row = await waitRow();
	assert.equal(row.state, "waiting");
	h.respond([say("Continuing.")]);
	assert.equal(await go(row, "server"), "sent");
	const deadline = Date.now() + 8_000;
	let notes: readonly { data?: unknown; model?: readonly { content?: unknown }[] }[] = [];
	while (Date.now() < deadline) {
		notes = (await entries()).filter((entry) => entry.kind === ResumeNote.kind);
		if (notes.length > 0 && JSON.stringify(await entries()).includes("Continuing.")) break;
		await sleep(50);
	}
	assert.equal(notes.length, 1);
	assert.equal((notes[0]!.data as { readonly cause?: unknown }).cause, "server");
	const content = notes[0]!.model?.[0]?.content;
	const words =
		typeof content === "string"
			? content
			: Array.isArray(content)
				? content.flatMap((part) => (part.type === "text" && "text" in part ? [part.text] : [])).join("\n")
				: "";
	assert.match(words ?? "", /because the model provider had a server error; it is now /);
	assert.match(words ?? "", /A tool call that was under way may or may not have run: check before repeating it\./);
	assert.doesNotMatch(words ?? "", /reached a limit/);
});

it("keeps a trouble retry quiet only when the previous failure was trouble too", async () => {
	const scenarios: readonly (readonly [string, "limit" | "overload" | "trouble", boolean])[] = [
		["the link closed", "trouble", true],
		[GO_LIMIT, "trouble", false],
		["the link closed", "limit", false],
		["HTTP 529 from the gateway", "overload", true],
		["HTTP 529 from the gateway", "trouble", false],
	];
	for (const [previousText, verdict, quiet] of scenarios) {
		const failedAt = Date.now() - 60_000;
		const prior = {
			id: 10,
			model: [{ role: "assistant", stopReason: "error", errorMessage: previousText, timestamp: failedAt }],
		};
		const note = { id: 20, kind: ResumeNote.kind, data: { from: failedAt, now: failedAt, automatic: true } };
		const api = {
			entries: async (query: { readonly maxEntryId?: number }) => ({
				items: query.maxEntryId === 19 ? [prior] : [note],
			}),
		} as never;
		const end = { kind: "unanswered", taskId: 1, first: 10, last: 30 } as never;
		assert.equal(
			await quietRepeat(end, api, verdict, "anthropic", context),
			quiet,
			`${previousText} then ${verdict}`,
		);
	}
});

it("accepts a version 1 server's resume call", async () => {
	h.respond([failure(GO_LIMIT)]);
	await h.ask("Go limit.", context);
	const row = await waitRow();
	h.respond([say("Continuing.")]);
	const outcome = await h.host.root(
		async (ctx) => {
			const worker = await ctx.get(OldResume, { session: h.session });
			return worker.go(
				{
					conversation: row.conversation,
					task: row.task,
					provider: row.provider,
					model: row.model,
					from: row.failedAt,
				},
				ctx,
			);
		},
		context,
		{ principal: { kind: "server" } },
	);
	assert.equal(outcome, "sent");
	const deadline = Date.now() + 5_000;
	let list = await entries();
	while (!list.some((entry) => entry.kind === ResumeNote.kind) && Date.now() < deadline) {
		await sleep(50);
		list = await entries();
	}
	assert.ok(
		list.some((entry) => entry.kind === ResumeNote.kind),
		"the version 1 call placed its note",
	);
});

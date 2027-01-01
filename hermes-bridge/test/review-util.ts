// Shared helpers for the review tests: a session worker with the Hermes bridge's worker
// facet and the test stand-in server (`worker-standin.ts`) serving the frozen `HermesBridgeWorker` remote over the
// real `Core` and the in-memory backend. The plugin root given to the test server copies `plugin/` without its server
// and web facets, so the real server facet (which would serve the same remote) is not loaded.

import { cp, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Context } from "@earendil-works/pi-roam/v1";
import type { Location } from "@earendil-works/pi-roam/v1/harness";
import {
	TEST_MODEL_PROVIDER,
	type TestHarness,
	type TestServer,
	testHarness,
	testServer,
} from "@earendil-works/pi-roam/v1/testing";
import {
	type AssistantMessage,
	fauxAssistantMessage,
	fauxText,
	fauxToolCall,
	type Message,
} from "@earendil-works/pi-roam/v1/worker";
import type { Settings } from "../plugin/contract.ts";
import { ReviewNote, type ReviewNoteData } from "../plugin/contract.ts";
import { skillContent } from "./core-testing.ts";
import type { MemoryBackend } from "./memory-backend.ts";
import { seedSkill } from "./memory-backend.ts";
import type { WorkerStandIn } from "./worker-standin.ts";
import { workerStandIn } from "./worker-standin.ts";

const PLUGIN_SOURCE = fileURLToPath(new URL("../plugin/", import.meta.url));
const SKIP = new Set(["server.ts", "web.tsx", "server", "web"]);

/** A copy of the plugin folder with only its worker side (no server or web facet). */
async function workerOnlyRoot(): Promise<string> {
	const dir = await mkdtemp(join(tmpdir(), "hermes-bridge-review-plugin-"));
	for (const entry of await readdir(PLUGIN_SOURCE)) {
		if (SKIP.has(entry)) continue;
		await cp(join(PLUGIN_SOURCE, entry), join(dir, entry), { recursive: true });
	}
	return dir;
}

/** Settings with the backend on, profile `main`, the skill `notes` chosen, in Ask first. */
export const CONNECTED: Settings = {
	backend: "hermes",
	mode: "ask-first",
	profile: "main",
	skills: { choose: "listed", listed: [{ profile: "main", name: "notes" }] },
	providerTools: null,
	reviewModel: null,
	record: true,
};

/** Seeds the skill `notes` in `profile` (`main` by default) with its description. */
export function seedNotes(standin: WorkerStandIn, profile = "main", description = "Writes notes."): void {
	seedSkill(standin.backend, profile, {
		name: "notes",
		content: skillContent("notes", "Write short notes.", description),
	});
}

/** One scripted model step calling code mode with `code`. */
export function script(code: string) {
	return fauxAssistantMessage([fauxToolCall("codemode", { code })], { stopReason: "toolUse" });
}

/** One scripted model step with a plain answer. */
export function reply(text = "Done.") {
	return fauxAssistantMessage([fauxText(text)]);
}

/** A running review world: the stand-in server facet, the session worker and the plugin's worker-only root. */
export type ReviewWorld = {
	readonly standin: WorkerStandIn;
	readonly server: TestServer;
	readonly harness: TestHarness;
	readonly conversation: string;
	close(): Promise<void>;
};

/** Starts a review world; `prepare` runs after the stand-in is made, before the server starts. */
export async function startReviewWorld(
	options: {
		readonly settings?: Partial<Settings>;
		readonly backend?: MemoryBackend;
		readonly sectionWaitMs?: number;
		readonly prepare?: (standin: WorkerStandIn) => void | Promise<void>;
		/** Further plugins: the test server's, and those the session's worker loads besides the plugin. */
		readonly also?: { readonly server: readonly string[]; readonly worker: readonly string[] };
		/** The worker follows the session's agent thing for its settings, as a real session does. */
		readonly followed?: boolean;
		/** Where the session's conversations work (needed for a prompt template on that machine). */
		readonly location?: (server: TestServer) => Promise<Location>;
	},
	context: Context,
): Promise<ReviewWorld> {
	const standin = workerStandIn({
		settings: options.settings ?? CONNECTED,
		backend: options.backend,
		sectionWaitMs: options.sectionWaitMs,
	});
	await options.prepare?.(standin);
	const root = await workerOnlyRoot();
	let server: TestServer | undefined;
	try {
		server = await testServer(
			{
				plugins: [root, TEST_MODEL_PROVIDER, ...(options.also?.server ?? [])],
				facets: [{ name: "test-worker-standin", facet: standin.facet }],
			},
			context,
		);
		const harness = await testHarness(
			server,
			{
				plugins: [root, ...(options.also?.worker ?? [])],
				...(options.followed === true ? { settings: "agent thing" as const } : {}),
				...(options.location === undefined ? {} : { location: await options.location(server) }),
			},
			context,
		);
		return {
			standin,
			server,
			harness,
			conversation: "1",
			close: async () => {
				try {
					await harness.close(context);
				} finally {
					try {
						await server?.close(context);
					} finally {
						await rm(root, { recursive: true, force: true });
					}
				}
			},
		};
	} catch (error) {
		try {
			await server?.close(context);
		} finally {
			await rm(root, { recursive: true, force: true });
		}
		throw error;
	}
}

/** The leading system message text of a request. */
export function systemText(messages: readonly Message[]): string {
	const first = messages[0];
	if (first === undefined || first.role !== "system") return "";
	if (typeof first.content === "string") return first.content;
	return first.content.map((part) => (part.type === "text" ? part.text : "")).join("");
}

/** Whether a request is the review model's (its system prompt is the review prompt). */
export function isReviewRequest(messages: readonly Message[]): boolean {
	return systemText(messages).includes("You review a finished conversation between a person and an agent.");
}

/** The `ReviewNote` entries of the conversation's raw transcript, oldest first. */
export async function reviewNotes(world: ReviewWorld, context: Context): Promise<ReviewNoteData[]> {
	const open = await world.harness.harness(context);
	const root = await open.durable.root(context);
	const notes: ReviewNoteData[] = [];
	let cursor: Awaited<ReturnType<typeof root.entries>>["next"];
	do {
		const page = await root.entries({ order: "ascending" }, 500, cursor, context);
		for (const entry of page.items) {
			if (ReviewNote.is(entry)) notes.push(entry.data);
		}
		cursor = page.next;
	} while (cursor !== undefined);
	return notes;
}

/** Polls `probe` until `done`; rejects after `ms`. */
export async function waitFor<T>(
	probe: () => T | Promise<T>,
	done: (value: T) => boolean,
	what = "state",
	ms = 20_000,
): Promise<T> {
	const started = Date.now();
	for (;;) {
		const value = await probe();
		if (done(value)) return value;
		if (Date.now() - started > ms) throw new Error(`waitFor: timed out waiting for ${what}`);
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
}

/** Resolves once `what` happened (a review note appears, etc.). */
export async function waitForNote(
	world: ReviewWorld,
	context: Context,
	done: (notes: readonly ReviewNoteData[]) => boolean = (notes) => notes.length > 0,
	what = "a review note",
	ms = 20_000,
): Promise<ReviewNoteData[]> {
	return await waitFor(() => reviewNotes(world, context), done, what, ms);
}

/** A scripted model: one response factory queue for conversation and review requests, by system prompt. */
export type Scripts = {
	readonly conversation?: (
		request: number,
		messages: readonly Message[],
		options?: { readonly signal?: AbortSignal },
	) => AssistantMessage | Promise<AssistantMessage>;
	readonly review?: (
		request: number,
		messages: readonly Message[],
		options?: { readonly signal?: AbortSignal },
	) => AssistantMessage | Promise<AssistantMessage>;
};

/** Installs a scripted model distinguishing conversation and review requests by system prompt. */
export function installScripts(
	world: ReviewWorld,
	scripts: Scripts,
	counter: { conversation: number; review: number; reviewMessages: Message[][]; conversationMessages: Message[][] },
): void {
	const factory = async (
		ctx: { readonly messages: readonly Message[] },
		options: { readonly signal?: AbortSignal } | undefined,
	) => {
		if (isReviewRequest(ctx.messages)) {
			counter.review++;
			counter.reviewMessages.push(ctx.messages as Message[]);
			return scripts.review === undefined
				? fauxAssistantMessage("no review script")
				: await scripts.review(counter.review, ctx.messages, options);
		}
		counter.conversation++;
		counter.conversationMessages.push(ctx.messages as Message[]);
		return scripts.conversation === undefined
			? fauxAssistantMessage("ok")
			: await scripts.conversation(counter.conversation, ctx.messages, options);
	};
	world.harness.respond(Array.from({ length: 1024 }, () => factory as never));
}

/** An empty script counter. */
export function scriptCounter(): {
	conversation: number;
	review: number;
	reviewMessages: Message[][];
	conversationMessages: Message[][];
} {
	return { conversation: 0, review: 0, reviewMessages: [], conversationMessages: [] };
}

/** Whether no review or start-review task of the conversation is live any more. */
export async function reviewIdle(world: ReviewWorld, context: Context): Promise<boolean> {
	const open = await world.harness.harness(context);
	const inspection = await open.durable.inspect(context);
	return !inspection.tasks.some(
		(task) => task.record.kind === "hermes-bridge.review" || task.record.kind === "hermes-bridge.start-review",
	);
}

/** Waits until every review task has ended. */
export function waitForReviewIdle(world: ReviewWorld, context: Context, ms = 20_000): Promise<boolean> {
	return waitFor(
		() => reviewIdle(world, context),
		(idle) => idle,
		"the review to end",
		ms,
	);
}

/** A run that triggers one automatic review through 10 tool results, then answers. */
export function triggerConversation(request: number): AssistantMessage {
	if (request === 1) {
		return fauxAssistantMessage(
			Array.from({ length: 10 }, (_, index) => fauxToolCall(`probe_${index}`, { index })),
			{ stopReason: "toolUse" },
		);
	}
	return fauxAssistantMessage([fauxText(`answer ${request}`)]);
}

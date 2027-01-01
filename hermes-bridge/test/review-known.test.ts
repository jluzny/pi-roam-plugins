// A review in Ask first looks for what memory already has before it adds (`worker/review/tools.ts`): it is shown similar
// entries first, an entry with the same text is never added again, and what it proposes is for the whole profile.

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { fauxAssistantMessage, fauxText, fauxToolCall, type Message } from "@earendil-works/pi-roam/v1/worker";
import { REVIEW_SYSTEM_PROMPT } from "../plugin/worker/review/prompt.ts";
import { type ProviderStandIn, providerStandIn } from "./provider-standin.ts";
import {
	CONNECTED,
	installScripts,
	type ReviewWorld,
	reviewNotes,
	scriptCounter,
	seedNotes,
	startReviewWorld,
	triggerConversation,
	waitFor,
	waitForReviewIdle,
} from "./review-util.ts";

const add = (...texts: string[]) =>
	fauxAssistantMessage(
		texts.map((text) => fauxToolCall("memory_add", { text })),
		{ stopReason: "toolUse" },
	);
const nothing = () => fauxAssistantMessage([fauxText("Nothing to save.")]);

describe("a review looks for what is known before it adds", () => {
	const worlds: ReviewWorld[] = [];
	afterEach(async () => {
		for (const world of worlds.splice(0).reverse()) await world.close();
	});

	/** Runs one automatic review that answers `steps` in turn; gives what the model read at each step. */
	async function review(
		backend: ProviderStandIn,
		steps: ReadonlyArray<ReturnType<typeof add>>,
	): Promise<{ world: ReviewWorld; read: Message[][] }> {
		const world = await startReviewWorld({ settings: CONNECTED, backend, prepare: seedNotes }, context);
		worlds.push(world);
		const counter = scriptCounter();
		installScripts(
			world,
			{ conversation: triggerConversation, review: (request) => steps[request - 1] ?? nothing() },
			counter,
		);
		assert.equal((await world.harness.ask("go", context)).status, "done");
		await waitFor(
			() => counter.review,
			(count) => count > steps.length,
			"the review to finish",
		);
		await waitForReviewIdle(world, context);
		return { world, read: counter.reviewMessages };
	}

	const lastResult = (messages: readonly Message[]): string => JSON.stringify(messages.at(-1));
	/** What the review proposed: the text and scope of each waiting remember. */
	const proposed = (world: ReviewWorld) =>
		world.standin.store.listChanges(world.standin.thing).map((row) => {
			const { args } = row.forward as unknown as { args: { text?: string; content?: string; scope?: string } };
			return [row.status, args.content ?? args.text, args.scope];
		});

	it("shows similar entries and saves nothing until asked again", async () => {
		const backend = providerStandIn({ noFiles: true });
		backend.seed("heron ledger is kept in cents");
		const { world, read } = await review(backend, [add("the heron ledger rounds down")]);
		assert.match(lastResult(read[1]!), /heron ledger is kept in cents/);
		assert.match(lastResult(read[1]!), /Not saved/);
		assert.equal(backend.entries.size, 1);
		assert.deepEqual(await reviewNotes(world, context), []);
	});

	it("proposes it for the whole profile when the same text is sent again", async () => {
		const backend = providerStandIn({ noFiles: true });
		backend.seed("heron ledger is kept in cents");
		const text = "the heron ledger rounds down";
		const { world } = await review(backend, [add(text), add(text)]);
		assert.deepEqual(proposed(world), [["waiting", text, "global"]]);
	});

	it("never adds a text memory already has", async () => {
		const backend = providerStandIn({ noFiles: true });
		backend.seed("heron ledger is kept in cents");
		const { read } = await review(backend, [
			add("heron ledger is kept in cents"),
			add("heron ledger is kept in cents"),
		]);
		assert.match(lastResult(read[1]!), /Already in memory/);
		assert.equal(backend.calls.filter((call) => call.name === "memo_remember").length, 0);
	});

	it("does not save twice in one step what it has not yet seen the similar entries for", async () => {
		const backend = providerStandIn({ noFiles: true });
		backend.seed("heron ledger is kept in cents");
		const text = "the heron ledger rounds down";
		const { world } = await review(backend, [add(text, text)]);
		assert.deepEqual(proposed(world), []);
	});

	it("proposes at once when nothing similar is there", async () => {
		const backend = providerStandIn({ noFiles: true });
		const { world } = await review(backend, [add("the heron ledger rounds down")]);
		assert.deepEqual(proposed(world), [["waiting", "the heron ledger rounds down", "global"]]);
		assert.deepEqual(
			backend.calls.map((call) => call.name),
			["memo_recall"],
		);
	});
});

describe("the review's instructions", () => {
	it("say what never to save, and how memory_add answers", () => {
		for (const rule of [
			/currently/,
			/approved but not yet/,
			/done once/,
			/rejected, took back or banned/,
			/home folder/,
			/Pi Roam/,
			/exactly the same text/,
		]) {
			assert.match(REVIEW_SYSTEM_PROMPT, rule);
		}
	});
});

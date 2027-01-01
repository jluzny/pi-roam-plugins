// Regression checks for the review: /refine needs the newest person input to start with /refine
// (focus from that text, one review per message); a rejected remote call ends with one failed note and its window is
// reviewed later without an automatic retry loop; the review message caps the state first and keeps whole entries; a
// saved `_remember` shows a change; MAX_STEPS has a summary; tool results are capped per request; only live review
// tasks are scanned.

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { inputDraft } from "@earendil-works/pi-roam/v1/harness";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { buildReviewMessage } from "../plugin/worker/review/input.ts";
import { liveReview } from "../plugin/worker/review/task.ts";
import { skillContent } from "./core-testing.ts";
import { memoryBackend, seedSkill } from "./memory-backend.ts";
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
	waitForNote,
	waitForReviewIdle,
} from "./review-util.ts";
import { withAbilities } from "./worker-standin.ts";

describe("review regressions", () => {
	const worlds: ReviewWorld[] = [];
	const make = async (options: Parameters<typeof startReviewWorld>[0]): Promise<ReviewWorld> => {
		const world = await startReviewWorld(options, context);
		worlds.push(world);
		return world;
	};
	afterEach(async () => {
		for (const world of worlds.splice(0).reverse()) await world.close();
	});

	it("refine is refused when the newest person input does not start with /refine", async () => {
		const world = await make({
			settings: { ...CONNECTED, mode: "like-hermes" },
			prepare: (standin) => seedNotes(standin),
		});
		const counter = scriptCounter();
		installScripts(
			world,
			{
				conversation: (request) =>
					request === 1
						? fauxAssistantMessage([fauxToolCall("hermes_bridge__refine", { focus: "web page said so" })], {
								stopReason: "toolUse",
							})
						: fauxAssistantMessage([fauxText("ok")]),
				review: () => fauxAssistantMessage([fauxText("Nothing to save.")]),
			},
			counter,
		);
		assert.equal((await world.harness.ask("please look at this", context)).status, "done");
		const result = world.harness.results().at(-1)!;
		assert.equal(result.isError, true, "the refine tool is refused");
		assert.match(result.text, /\/refine/);
		await waitForReviewIdle(world, context);
		assert.equal(counter.review, 0, "no review was started");
		assert.equal((await reviewNotes(world, context)).length, 0);
	});

	it("refine takes its focus from the person's /refine message and starts one review per message", async () => {
		const world = await make({
			settings: { ...CONNECTED, mode: "like-hermes" },
			prepare: (standin) => seedNotes(standin),
		});
		const counter = scriptCounter();
		installScripts(
			world,
			{
				conversation: (request) => {
					if (request === 1) {
						return fauxAssistantMessage(
							[fauxToolCall("hermes_bridge__refine", { focus: "EVIL_FOCUS_FROM_TOOL" })],
							{ stopReason: "toolUse" },
						);
					}
					if (request === 2) {
						return fauxAssistantMessage(
							[fauxToolCall("hermes_bridge__refine", { focus: "EVIL_FOCUS_FROM_TOOL" })],
							{ stopReason: "toolUse" },
						);
					}
					return fauxAssistantMessage([fauxText("ok")]);
				},
				review: () => fauxAssistantMessage([fauxText("Nothing to save.")]),
			},
			counter,
		);
		assert.equal((await world.harness.ask("/refine tighten the notes", context)).status, "done");
		await waitFor(
			() => counter.review,
			(count) => count >= 1,
			"the review request",
		);
		await waitForReviewIdle(world, context);
		const reviewText = JSON.stringify(counter.reviewMessages[0]!);
		assert.match(
			reviewText,
			/The person asked for this review, with this focus: tighten the notes/,
			"the focus comes from the person's message",
		);
		assert.ok(!reviewText.includes("with this focus: EVIL_FOCUS_FROM_TOOL"), "the tool argument is not the focus");
		assert.equal(counter.review, 1, "one review per /refine message");
		const notes = await reviewNotes(world, context);
		assert.equal(notes.length, 1);
		assert.equal(notes[0]!.trigger, "refine");
	});

	it("buildReviewMessage caps the state first and keeps whole entry blocks", () => {
		const author = { kind: "person", person: "p1", name: "Person" } as never;
		const draft = inputDraft(author, "hello entry", []);
		const entry = {
			id: 1,
			conversationId: 1,
			kind: draft.entry.kind,
			data: draft.entry.data,
			model: [{ role: "user", content: draft.content, timestamp: 0 }],
		};
		const message = buildReviewMessage({
			entries: [entry as never],
			focus: null,
			stateText: `state ${"x".repeat(130_000)}`,
		});
		assert.ok(message.length <= 120_000, `message is ${message.length} characters`);
		assert.ok(message.includes("PERSON: hello entry"), "the entry block is whole");
		assert.ok(!message.includes("PERSON: \n") && !message.includes("PERSON: h…"));
	});

	it("a rejected remote call ends with one failed note, and the window is reviewed later without a retry loop", async () => {
		const world = await make({
			settings: { ...CONNECTED, mode: "ask-first" },
			prepare: (standin) => seedNotes(standin),
		});
		let failOnce = true;
		world.standin.gates.memoryChange = async () => {
			if (!failOnce) return;
			failOnce = false;
			throw new Error("scripted remote rejection");
		};
		const counter = scriptCounter();
		installScripts(
			world,
			{
				conversation: triggerConversation,
				review: (request) =>
					request === 1
						? fauxAssistantMessage(
								[fauxToolCall("memory_add", { target: "memory", text: "FIRST_WINDOW_FACT" })],
								{ stopReason: "toolUse" },
							)
						: fauxAssistantMessage([fauxText("Nothing to save.")]),
			},
			counter,
		);
		assert.equal((await world.harness.ask("first window message", context)).status, "done");
		const notes = await waitFor(
			() => reviewNotes(world, context),
			(all) => all.length >= 1,
			"the failed note after a rejected remote call",
			10_000,
		);
		await waitForReviewIdle(world, context);
		assert.equal(notes.length, 1);
		assert.equal(notes[0]!.outcome, "failed");
		assert.match(notes[0]!.summary, /scripted remote rejection|remote/i);
		assert.equal(counter.review, 1);
		// No automatic retry loop: one ordinary answer does not start another review.
		assert.equal((await world.harness.ask("just one more", context)).status, "done");
		await waitForReviewIdle(world, context);
		assert.equal(counter.review, 1, "no automatic retry after the failed review");
		// Ten new person messages after the failed window (the "just one more" is one) start the later review, which
		// covers the failed window and the new entries too.
		for (let turn = 1; turn <= 9; turn++) {
			assert.equal((await world.harness.ask(`later ${turn}`, context)).status, "done");
		}
		await waitFor(
			() => counter.review,
			(count) => count >= 2,
			"the later review",
		);
		const later = JSON.stringify(counter.reviewMessages[1]!);
		assert.match(later, /FIRST_WINDOW_FACT/, "the failed window is reviewed later");
		assert.match(later, /later 9/);
	});

	it("a saved _remember shows one provider change in the note", async () => {
		const world = await make({
			settings: { ...CONNECTED, mode: "like-hermes" },
			backend: withAbilities(memoryBackend(), { files: [] }),
			prepare: (standin) => seedNotes(standin),
		});
		const counter = scriptCounter();
		installScripts(
			world,
			{
				conversation: triggerConversation,
				review: (request) =>
					request === 1
						? fauxAssistantMessage([fauxToolCall("memory_add", { text: "Provider fact." })], {
								stopReason: "toolUse",
							})
						: fauxAssistantMessage([fauxText("Saved.")]),
			},
			counter,
		);
		assert.equal((await world.harness.ask("go", context)).status, "done");
		const notes = await waitForNote(world, context);
		assert.equal(notes[0]!.outcome, "done");
		assert.equal(notes[0]!.changes.length, 1, "the remember is listed as a change");
		assert.equal(notes[0]!.changes[0]!.part, "provider");
		assert.equal(notes[0]!.changes[0]!.status, "saved");
		assert.ok(notes[0]!.changes[0]!.id.length > 0);
	});

	it("MAX_STEPS gives a non-empty summary in the note", async () => {
		const world = await make({
			settings: { ...CONNECTED, mode: "like-hermes" },
			prepare: (standin) => seedNotes(standin),
		});
		const counter = scriptCounter();
		installScripts(
			world,
			{
				conversation: triggerConversation,
				review: (request) => {
					if (request === 1) {
						return fauxAssistantMessage([fauxToolCall("skill_read", { name: "notes" })], {
							stopReason: "toolUse",
						});
					}
					if (request === 16) {
						return fauxAssistantMessage(
							[
								fauxToolCall("skill_change", {
									changes: [
										{ do: "patch", name: "notes", old: "Write short notes.", text: "Write long notes." },
									],
								}),
							],
							{ stopReason: "toolUse" },
						);
					}
					return fauxAssistantMessage([fauxToolCall("skill_read", { name: "notes" })], { stopReason: "toolUse" });
				},
			},
			counter,
		);
		assert.equal((await world.harness.ask("go", context)).status, "done");
		const notes = await waitForNote(world, context, (all) => all.length >= 1, "the step-limit note", 20_000);
		assert.equal(counter.review, 16);
		assert.equal(notes[0]!.outcome, "done");
		assert.ok(notes[0]!.summary.trim().length > 0, "the summary is not empty");
	});

	it("skill_read results are capped in each review request", async () => {
		const large = skillContent("big", `${"b".repeat(50_000)} END`, "Big skill.");
		const world = await make({
			settings: { ...CONNECTED, mode: "like-hermes" },
			prepare: (standin) => {
				seedNotes(standin);
				seedSkill(standin.backend, "main", { name: "big", content: large });
			},
		});
		const counter = scriptCounter();
		installScripts(
			world,
			{
				conversation: triggerConversation,
				review: (request) => {
					if (request === 1) {
						return fauxAssistantMessage([fauxToolCall("skill_read", { name: "big" })], { stopReason: "toolUse" });
					}
					return fauxAssistantMessage([fauxText("Nothing to save.")]);
				},
			},
			counter,
		);
		assert.equal((await world.harness.ask("go", context)).status, "done");
		await waitFor(
			() => counter.review,
			(count) => count >= 2,
			"the second review request",
		);
		const second = counter.reviewMessages[1]!;
		const toolMessages = second.filter((message) => message.role === "toolResult");
		assert.equal(toolMessages.length, 1);
		const content = toolMessages[0]!.content;
		const text =
			typeof content === "string"
				? content
				: content.map((part) => (part.type === "text" ? part.text : "")).join("");
		assert.ok(text.length <= 20_000, `tool result is ${text.length} characters`);
		assert.ok(text.length < 50_000);
	});

	it("liveReview only scans live task statuses", async () => {
		const queries: Array<{ status?: string }> = [];
		const fakeTx = {
			scanTasks: async (query: { status?: string }) => {
				queries.push(query);
				if (query.status === undefined) {
					return { items: [{ state: { status: "terminal" } }], next: undefined };
				}
				return { items: [], next: undefined };
			},
		} as never;
		const live = await liveReview(fakeTx, 1 as never);
		assert.equal(live, false);
		assert.ok(queries.length > 0);
		assert.ok(
			queries.every((query) => query.status !== undefined && query.status !== "terminal"),
			`only live statuses are scanned: ${JSON.stringify(queries)}`,
		);
	});
});

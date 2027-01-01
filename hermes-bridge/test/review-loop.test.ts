// The review loop over the real Core and the in-memory backend: the review
// does not hold up the conversation, loops with its tools, refuses a patch without a read and an unknown tool, stops
// after 16 requests, never triggers a review, stays invisible to the conversation's model, survives a restart and a
// conversation abort, and ends when the harness closes.

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { ReviewNote } from "../plugin/contract.ts";
import { MAX_STEPS } from "../plugin/worker/review/task.ts";
import { seedSkill } from "./memory-backend.ts";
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

describe("the review loop over the core", () => {
	const worlds: ReviewWorld[] = [];
	const make = async (options: Parameters<typeof startReviewWorld>[0]): Promise<ReviewWorld> => {
		const world = await startReviewWorld(options, context);
		worlds.push(world);
		return world;
	};
	afterEach(async () => {
		for (const world of worlds.splice(0).reverse()) await world.close();
	});

	it("A1: with the review's first answer blocked, a second ask still settles done", async () => {
		const world = await make({
			settings: { ...CONNECTED, mode: "like-hermes" },
			prepare: (standin) => seedNotes(standin),
		});
		let release!: () => void;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const counter = scriptCounter();
		installScripts(
			world,
			{
				conversation: triggerConversation,
				review: async (request) => {
					if (request === 1) {
						await gate;
						return fauxAssistantMessage([fauxToolCall("skill_read", { name: "notes" })], {
							stopReason: "toolUse",
						});
					}
					if (request === 2) {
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
					return fauxAssistantMessage([fauxText("Saved the lesson.")]);
				},
			},
			counter,
		);
		assert.equal((await world.harness.ask("first", context)).status, "done");
		await waitFor(
			() => counter.review,
			(count) => count === 1,
			"the blocked review request",
		);
		assert.equal((await reviewNotes(world, context)).length, 0);
		const second = await world.harness.ask("second", context);
		assert.equal(second.status, "done");
		assert.equal(counter.review, 1, "the second ask settled while the review was blocked");
		assert.equal(
			world.standin.backend.profile("main").skills.get("notes")!.content.includes("Write short notes."),
			true,
		);
		release();
		const notes = await waitForNote(world, context);
		assert.equal(counter.review, 3);
		assert.equal(notes[0]!.outcome, "done");
		assert.ok(world.standin.backend.profile("main").skills.get("notes")!.content.includes("Write long notes."));
	});

	it("A2: scripted read, change, finish: the skill has the change and exactly 3 review requests", async () => {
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
					if (request === 2) {
						return fauxAssistantMessage(
							[
								fauxToolCall("skill_change", {
									changes: [
										{ do: "patch", name: "notes", old: "Write short notes.", text: "Write long notes." },
										{ do: "write-file", name: "notes", file: "scripts/run.py", content: "print('hi')\n" },
									],
								}),
							],
							{ stopReason: "toolUse" },
						);
					}
					return fauxAssistantMessage([fauxText("Saved the lesson.")]);
				},
			},
			counter,
		);
		assert.equal((await world.harness.ask("please remember the demo skill", context)).status, "done");
		const notes = await waitForNote(world, context);
		assert.equal(counter.review, 3);
		assert.ok(world.standin.backend.profile("main").skills.get("notes")!.content.includes("Write long notes."));
		assert.match(JSON.stringify(counter.reviewMessages[0]!), /please remember the demo skill/);
		assert.match(JSON.stringify(counter.reviewMessages[0]!), /Current state of the profile/);
		assert.equal(notes[0]!.outcome, "done");
		assert.equal(notes[0]!.trigger, "automatic");
		assert.deepEqual(
			notes[0]!.changes.map((change) => [change.part, change.name, change.status]),
			[["skills", "notes", "saved"]],
		);
		assert.deepEqual(notes[0]!.changes[0]!.scripts, ["scripts/run.py"]);
		assert.ok(notes[0]!.model.length > 0);
		assert.equal(typeof notes[0]!.tokens, "number");
		assert.equal(world.standin.store.listChanges(world.standin.thing).length, 1);
		const row = world.standin.store.listChanges(world.standin.thing)[0]!;
		assert.equal(row.origin, "review");
		assert.equal(notes[0]!.changes[0]!.id, row.id);
		// A review never triggers a review: one more answer, still 3 review requests.
		assert.equal((await world.harness.ask("one more", context)).status, "done");
		await waitForReviewIdle(world, context);
		assert.equal(counter.review, 3);
	});

	it("A3: a change without a read, an unknown tool, a memory patch and an unchosen skill are refused and the loop goes on", async () => {
		const world = await make({
			settings: { ...CONNECTED, mode: "like-hermes" },
			prepare: (standin) => {
				seedNotes(standin);
				seedSkill(standin.backend, "main", {
					name: "other",
					content: "---\nname: other\ndescription: Other skill.\n---\n# other\nWrite other things.\n",
				});
			},
		});
		const counter = scriptCounter();
		installScripts(
			world,
			{
				conversation: triggerConversation,
				review: (request) => {
					if (request === 1) {
						return fauxAssistantMessage(
							[
								fauxToolCall("skill_change", {
									changes: [{ do: "patch", name: "notes", old: "Write short notes.", text: "x" }],
								}),
							],
							{ stopReason: "toolUse" },
						);
					}
					if (request === 2) {
						return fauxAssistantMessage([fauxToolCall("unknown_probe_tool", { x: 1 })], {
							stopReason: "toolUse",
						});
					}
					if (request === 3) {
						return fauxAssistantMessage([fauxToolCall("memory_add", { do: "patch", old: "a", text: "b" })], {
							stopReason: "toolUse",
						});
					}
					if (request === 4) {
						return fauxAssistantMessage([fauxToolCall("skill_read", { name: "other" })], {
							stopReason: "toolUse",
						});
					}
					if (request === 5) {
						return fauxAssistantMessage(
							[
								fauxToolCall("skill_change", {
									changes: [{ do: "patch", name: "other", old: "Write other things.", text: "x" }],
								}),
							],
							{ stopReason: "toolUse" },
						);
					}
					if (request === 6) {
						return fauxAssistantMessage([fauxToolCall("skill_read", { name: "notes" })], {
							stopReason: "toolUse",
						});
					}
					if (request === 7) {
						return fauxAssistantMessage(
							[
								fauxToolCall("skill_change", {
									changes: [
										{ do: "patch", name: "notes", old: "Write short notes.", text: "Write changed notes." },
									],
								}),
							],
							{ stopReason: "toolUse" },
						);
					}
					return fauxAssistantMessage([fauxText("Saved the lesson.")]);
				},
			},
			counter,
		);
		assert.equal((await world.harness.ask("go", context)).status, "done");
		const notes = await waitForNote(world, context);
		assert.equal(counter.review, 8);
		assert.match(world.standin.backend.profile("main").skills.get("notes")!.content, /Write changed notes\./);
		assert.match(world.standin.backend.profile("main").skills.get("other")!.content, /Write other things\./);
		const secondRequest = JSON.stringify(counter.reviewMessages[1]!);
		assert.match(secondRequest, /Read skill/);
		assert.match(secondRequest, /before changing it/);
		assert.match(secondRequest, /"isError":true/);
		const thirdRequest = JSON.stringify(counter.reviewMessages[2]!);
		assert.match(thirdRequest, /Unknown tool/);
		const fourthRequest = JSON.stringify(counter.reviewMessages[3]!);
		assert.match(fourthRequest, /memory_add can only add/);
		const fifthRequest = JSON.stringify(counter.reviewMessages[4]!);
		assert.match(fifthRequest, /not chosen for this place/);
		const sixthRequest = JSON.stringify(counter.reviewMessages[5]!);
		assert.match(sixthRequest, /Read skill/);
		assert.equal(notes[0]!.outcome, "done");
		assert.equal(notes[0]!.changes.length, 1);
	});

	it("A3: a model that never finishes stops after 16 requests", async () => {
		const world = await make({
			settings: { ...CONNECTED, mode: "like-hermes" },
			prepare: (standin) => seedNotes(standin),
		});
		const counter = scriptCounter();
		installScripts(
			world,
			{
				conversation: triggerConversation,
				review: () =>
					fauxAssistantMessage([fauxToolCall("skill_read", { name: "notes" })], { stopReason: "toolUse" }),
			},
			counter,
		);
		assert.equal((await world.harness.ask("go", context)).status, "done");
		await waitFor(
			() => counter.review,
			(count) => count >= MAX_STEPS,
			"the 16-step limit",
		);
		await waitForReviewIdle(world, context);
		assert.equal(MAX_STEPS, 16);
		assert.equal(counter.review, 16);
		// Automatic review with nothing saved leaves no note.
		assert.equal((await reviewNotes(world, context)).length, 0);
	});

	it("A5: the next conversation request has nothing of the review or the note", async () => {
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
					if (request === 2) {
						return fauxAssistantMessage(
							[
								fauxToolCall("skill_change", {
									changes: [
										{ do: "patch", name: "notes", old: "Write short notes.", text: "REVIEW_CHANGED_TEXT" },
									],
								}),
							],
							{ stopReason: "toolUse" },
						);
					}
					if (request === 3) {
						return fauxAssistantMessage(
							[fauxToolCall("memory_add", { target: "memory", text: "REVIEW_MEMORY_ENTRY" })],
							{
								stopReason: "toolUse",
							},
						);
					}
					return fauxAssistantMessage([fauxText("Saved the lesson.")]);
				},
			},
			counter,
		);
		assert.equal((await world.harness.ask("first question", context)).status, "done");
		const notes = await waitForNote(world, context);
		assert.equal(counter.review, 4);
		assert.equal(notes[0]!.outcome, "done");
		assert.equal(notes[0]!.changes.length, 2);
		assert.ok(world.standin.backend.profile("main").skills.get("notes")!.content.includes("REVIEW_CHANGED_TEXT"));
		assert.ok(world.standin.backend.profile("main").memory.memory.includes("REVIEW_MEMORY_ENTRY"));
		const forbidden = [
			"You review a finished conversation",
			"REVIEW_CHANGED_TEXT",
			"REVIEW_MEMORY_ENTRY",
			"Saved the lesson.",
			// Quoted: the prompt's tool-name note names `hermes_bridge__skill_read` and `hermes_bridge__skill_change`.
			'"skill_read"',
			'"skill_change"',
			'"memory_add"',
		];
		const open = await world.harness.harness(context);
		const root = await open.durable.root(context);
		const raw: unknown[] = [];
		let cursor: Awaited<ReturnType<typeof root.entries>>["next"];
		do {
			const page = await root.entries({ order: "ascending" }, 500, cursor, context);
			for (const entry of page.items) {
				if (ReviewNote.is(entry)) {
					assert.equal(entry.model, undefined, "the note carries no model message");
					continue;
				}
				raw.push(entry);
			}
			cursor = page.next;
		} while (cursor !== undefined);
		const entriesText = JSON.stringify(raw);
		for (const token of forbidden) {
			assert.equal(entriesText.includes(token), false, `conversation entries hold ${token}`);
		}
		const before = counter.conversation;
		assert.equal((await world.harness.ask("second question", context)).status, "done");
		const nextRequest = JSON.stringify(counter.conversationMessages[counter.conversation - 1]!);
		for (const token of forbidden) {
			assert.equal(nextRequest.includes(token), false, `the next request holds ${token}`);
		}
		assert.match(nextRequest, /second question/);
		const sections = JSON.stringify([...world.harness.sections()]);
		const results = JSON.stringify(world.harness.results());
		for (const token of forbidden) {
			assert.equal(sections.includes(token), false, `a prompt section holds ${token}`);
			assert.equal(results.includes(token), false, `a tool result holds ${token}`);
		}
		assert.ok(counter.conversation > before);
	});

	it("A6: h.restart() during step 2 ends after the restart, each change applied once", async () => {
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
					if (request === 2) return new Promise(() => {});
					if (request === 3) {
						return fauxAssistantMessage(
							[
								fauxToolCall("skill_change", {
									changes: [
										{ do: "patch", name: "notes", old: "Write short notes.", text: "patched-after-restart" },
									],
								}),
							],
							{ stopReason: "toolUse" },
						);
					}
					return fauxAssistantMessage([fauxText("Saved the lesson.")]);
				},
			},
			counter,
		);
		assert.equal((await world.harness.ask("go", context)).status, "done");
		await waitFor(
			() => counter.review,
			(count) => count === 2,
			"the blocked step 2",
		);
		assert.equal((await reviewNotes(world, context)).length, 0);
		await world.harness.restart(context);
		const notes = await waitForNote(world, context);
		assert.equal(counter.review, 4);
		assert.ok(world.standin.backend.profile("main").skills.get("notes")!.content.includes("patched-after-restart"));
		assert.equal(world.standin.store.listChanges(world.standin.thing).length, 1);
		assert.equal(notes[0]!.outcome, "done");
		assert.equal(notes[0]!.changes.length, 1);
	});

	it("A7: a model error gives one note, no second try, and the next ask works", async () => {
		const world = await make({
			settings: { ...CONNECTED, mode: "like-hermes" },
			prepare: (standin) => seedNotes(standin),
		});
		const counter = scriptCounter();
		installScripts(
			world,
			{
				conversation: triggerConversation,
				review: () => fauxAssistantMessage([], { stopReason: "error", errorMessage: "scripted model error" }),
			},
			counter,
		);
		assert.equal((await world.harness.ask("first", context)).status, "done");
		const notes = await waitForNote(world, context);
		assert.equal(counter.review, 1);
		assert.equal(notes.length, 1);
		assert.equal(notes[0]!.outcome, "failed");
		assert.match(notes[0]!.summary, /scripted model error/);
		assert.ok(world.harness.errors.length <= 1, `h.errors has ${world.harness.errors.length} entries`);
		assert.equal((await world.harness.ask("second", context)).status, "done");
		await waitForReviewIdle(world, context);
		assert.equal(counter.review, 1, "the failed review is not tried again by itself");
		assert.equal((await reviewNotes(world, context)).length, 1);
	});

	it("A8: aborting the conversation does not stop the review", async () => {
		const world = await make({
			settings: { ...CONNECTED, mode: "like-hermes" },
			prepare: (standin) => seedNotes(standin),
		});
		let release!: () => void;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		const counter = scriptCounter();
		installScripts(
			world,
			{
				conversation: (request, _messages, options) => {
					if (request === 1) return triggerConversation(1);
					if (request === 2) return fauxAssistantMessage([fauxText("answer 2")]);
					if (request === 3) {
						return new Promise((resolve) => {
							const aborted = () =>
								resolve(fauxAssistantMessage([], { stopReason: "aborted", errorMessage: "stopped" }));
							if (options?.signal?.aborted === true) aborted();
							else options?.signal?.addEventListener("abort", aborted, { once: true });
						});
					}
					return fauxAssistantMessage([fauxText(`answer ${request}`)]);
				},
				review: async (request) => {
					if (request === 1) {
						await gate;
						return fauxAssistantMessage([fauxToolCall("skill_read", { name: "notes" })], {
							stopReason: "toolUse",
						});
					}
					if (request === 2) {
						return fauxAssistantMessage(
							[
								fauxToolCall("skill_change", {
									changes: [{ do: "patch", name: "notes", old: "Write short notes.", text: "after-abort" }],
								}),
							],
							{ stopReason: "toolUse" },
						);
					}
					return fauxAssistantMessage([fauxText("Saved the lesson.")]);
				},
			},
			counter,
		);
		assert.equal((await world.harness.ask("first", context)).status, "done");
		await waitFor(
			() => counter.review,
			(count) => count === 1,
			"the blocked review",
		);
		const second = world.harness.ask("second", context);
		await waitFor(
			() => counter.conversation,
			(count) => count === 3,
			"the second run waiting at its model",
		);
		const open = await world.harness.harness(context);
		const root = await open.durable.root(context);
		await root.abort(context);
		const settled = await second;
		assert.notEqual(settled.status, "done");
		assert.equal(counter.review, 1, "the abort neither ended nor restarted the review");
		assert.equal((await reviewNotes(world, context)).length, 0);
		assert.ok(world.standin.backend.profile("main").skills.get("notes")!.content.includes("Write short notes."));
		release();
		await waitForNote(world, context);
		assert.equal(counter.review, 3);
		assert.ok(world.standin.backend.profile("main").skills.get("notes")!.content.includes("after-abort"));
	});

	it("A8: closing the harness during a blocked review ends quickly", async () => {
		const world = await make({
			settings: { ...CONNECTED, mode: "like-hermes" },
			prepare: (standin) => seedNotes(standin),
		});
		const counter = scriptCounter();
		installScripts(
			world,
			{
				conversation: triggerConversation,
				review: () => new Promise(() => {}),
			},
			counter,
		);
		assert.equal((await world.harness.ask("go", context)).status, "done");
		await waitFor(
			() => counter.review,
			(count) => count === 1,
			"the blocked review",
		);
		const started = Date.now();
		await world.harness.close(context);
		const ms = Date.now() - started;
		assert.ok(ms < 30_000, `h.close took ${ms} ms`);
		assert.equal(counter.review, 1);
	});
});

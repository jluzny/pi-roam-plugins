// Checks around when a review starts: at the 10th message of a person, with
// all ten entries, and after ten more with only those; at 10 tool results; plugin and subagent messages neither count
// as a person's nor carry the label `PERSON`; Manual starts nothing; `/refine` starts the same review in every mode.

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import {
	CONNECTED,
	installScripts,
	type ReviewWorld,
	reviewNotes,
	scriptCounter,
	seedNotes,
	startReviewWorld,
	waitFor,
	waitForNote,
	waitForReviewIdle,
} from "./review-util.ts";
import { namesBridge } from "./worker-util.ts";

describe("review triggers", () => {
	const worlds: ReviewWorld[] = [];
	const make = async (options: Parameters<typeof startReviewWorld>[0]): Promise<ReviewWorld> => {
		const world = await startReviewWorld(options, context);
		worlds.push(world);
		return world;
	};
	afterEach(async () => {
		for (const world of worlds.splice(0).reverse()) await world.close();
	});

	it("with nothing connected there is no refine tool, no instruction section and no review", async () => {
		const world = await make({ settings: {} });
		const counter = scriptCounter();
		installScripts(world, {}, counter);
		for (let turn = 1; turn <= 10; turn++) {
			assert.equal((await world.harness.ask(`turn ${turn}`, context)).status, "done");
		}
		await waitForReviewIdle(world, context);
		assert.equal(counter.review, 0);
		const open = await world.harness.harness(context);
		const root = await open.durable.root(context);
		const agent = await root.agent(context);
		const names = [...agent.tools, ...agent.callable].map((tool) => tool.name);
		assert.ok(!names.includes("hermes_bridge__refine"), "no refine tool while nothing is connected");
		const sections = world.harness.sections();
		assert.equal(sections.has("hermes_bridge_commands"), false);
		assert.equal(sections.has("hermes_bridge"), false);
		assert.ok(!namesBridge(sections.get("codemode") ?? ""));
	});

	it("starts at the 10th person message with all ten, and after ten more with only those", async () => {
		const world = await make({ prepare: (standin) => seedNotes(standin) });
		const counter = scriptCounter();
		installScripts(
			world,
			{
				conversation: () => fauxAssistantMessage([fauxText("ok")]),
				review: () => fauxAssistantMessage([fauxText("Nothing to save.")]),
			},
			counter,
		);
		for (let turn = 1; turn <= 9; turn++) {
			assert.equal((await world.harness.ask(`turn ${turn}`, context)).status, "done");
			await waitFor(
				() => reviewTasksDone(world),
				(done) => done,
				"idle after turn",
			);
		}
		assert.equal(counter.review, 0, "no review after 9 person messages");
		assert.equal((await world.harness.ask("turn 10", context)).status, "done");
		await waitFor(
			() => counter.review,
			(count) => count >= 1,
			"the first review request",
		);
		const first = counter.reviewMessages[0]!;
		const firstText = JSON.stringify(first);
		for (let turn = 1; turn <= 10; turn++) {
			assert.match(firstText, new RegExp(`turn ${turn}\\b`), `the first review holds turn ${turn}`);
		}
		assert.match(firstText, /PERSON/);
		// The automatic review saved nothing and no /refine was asked: it leaves no note.
		assert.equal((await reviewNotes(world, context)).length, 0);

		for (let turn = 11; turn <= 19; turn++) {
			assert.equal((await world.harness.ask(`turn ${turn}`, context)).status, "done");
			await waitFor(
				() => reviewTasksDone(world),
				(done) => done,
				"idle",
			);
		}
		assert.equal(counter.review, 1, "no review between turn 10 and turn 20");
		assert.equal((await world.harness.ask("turn 20", context)).status, "done");
		await waitFor(
			() => counter.review,
			(count) => count >= 2,
			"the second review request",
		);
		const secondText = JSON.stringify(counter.reviewMessages[1]!);
		for (let turn = 1; turn <= 10; turn++) {
			assert.ok(!secondText.includes(`turn ${turn}\\n`), `the second review leaves out turn ${turn}`);
			assert.ok(!new RegExp(`"turn ${turn}"`).test(secondText), `the second review leaves out turn ${turn}`);
		}
		for (let turn = 11; turn <= 20; turn++) {
			assert.match(secondText, new RegExp(`turn ${turn}\\b`), `the second review holds turn ${turn}`);
		}
	});

	it("starts at 10 tool results, not at 9", async () => {
		const world = await make({ prepare: (standin) => seedNotes(standin) });
		const counter = scriptCounter();
		installScripts(
			world,
			{
				conversation: (request) => {
					if (request === 1) {
						return fauxAssistantMessage(
							Array.from({ length: 9 }, (_, index) => fauxToolCall(`probe_${index}`, { index })),
							{ stopReason: "toolUse" },
						);
					}
					if (request === 3) {
						return fauxAssistantMessage([fauxToolCall("probe_9", { index: 9 })], { stopReason: "toolUse" });
					}
					return fauxAssistantMessage([fauxText(`answer ${request}`)]);
				},
				review: () => fauxAssistantMessage([fauxText("Nothing to save.")]),
			},
			counter,
		);
		assert.equal((await world.harness.ask("first", context)).status, "done");
		await waitFor(
			() => reviewTasksDone(world),
			(done) => done,
			"idle",
		);
		assert.equal(counter.review, 0, "no review after 9 tool results");
		assert.equal((await world.harness.ask("second", context)).status, "done");
		await waitFor(
			() => counter.review,
			(count) => count >= 1,
			"the review at 10 tool results",
		);
		assert.equal(counter.review, 1);
	});

	it("plugin and subagent messages neither count nor carry the label PERSON", async () => {
		const world = await make({ prepare: (standin) => seedNotes(standin) });
		const counter = scriptCounter();
		installScripts(
			world,
			{
				conversation: () => fauxAssistantMessage([fauxText("ok")]),
				review: () => fauxAssistantMessage([fauxText("Nothing to save.")]),
			},
			counter,
		);
		const open = await world.harness.harness(context);
		const pluginAuthor = { kind: "plugin", plugin: "webhook-test", name: "webhook" } as never;
		const subagentAuthor = {
			kind: "subagent",
			conversation: "42",
			name: "scout",
			outcome: "answered",
		} as never;
		for (let i = 0; i < 5; i++) {
			await open.submit(
				undefined,
				{ text: `plugin news ${i}`, requestId: `plugin-${i}`, author: pluginAuthor },
				context,
			);
			await open.durable.waitForIdle(context);
			await open.submit(
				undefined,
				{ text: `subagent report ${i}`, requestId: `subagent-${i}`, author: subagentAuthor },
				context,
			);
			await open.durable.waitForIdle(context);
		}
		// 9 person messages and 10 other inputs: no review yet.
		for (let turn = 1; turn <= 9; turn++) {
			assert.equal((await world.harness.ask(`person ${turn}`, context)).status, "done");
			await waitFor(
				() => reviewTasksDone(world),
				(done) => done,
				"idle",
			);
		}
		assert.equal(counter.review, 0, "plugin and subagent messages don't count as person messages");
		assert.equal((await world.harness.ask("person 10", context)).status, "done");
		await waitFor(
			() => counter.review,
			(count) => count >= 1,
			"the review at the 10th person message",
		);
		const text = JSON.stringify(counter.reviewMessages[0]!);
		assert.match(text, /PERSON: person 10/);
		assert.match(text, /PLUGIN \(webhook\): plugin news 0/);
		assert.match(text, /SUBAGENT \(scout\): subagent report 0/);
		for (const sample of ["plugin news 0", "subagent report 0"]) {
			const at = text.indexOf(sample);
			assert.ok(at > 0);
			const before = text.slice(Math.max(0, at - 40), at);
			assert.ok(!before.includes("PERSON"), `${sample} is not labelled PERSON: ${before}`);
		}
	});

	it("/refine while a review is running says so and starts none", async () => {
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
				conversation: (request) => {
					if (request === 1) {
						return fauxAssistantMessage([fauxToolCall("hermes_bridge__refine", {})], { stopReason: "toolUse" });
					}
					if (request === 2) return fauxAssistantMessage([fauxText("ok")]);
					return fauxAssistantMessage([fauxText("ok")]);
				},
				review: async (request) => {
					if (request === 1) {
						await gate;
						return fauxAssistantMessage([fauxText("Nothing to save.")]);
					}
					return fauxAssistantMessage([fauxText("Nothing to save.")]);
				},
			},
			counter,
		);
		assert.equal((await world.harness.ask("/refine", context)).status, "done");
		await waitFor(
			() => counter.review,
			(count) => count === 1,
			"the first review request",
		);
		world.harness.respond([
			fauxAssistantMessage([fauxToolCall("hermes_bridge__refine", {})], { stopReason: "toolUse" }),
			fauxAssistantMessage([fauxText("ok")]),
		]);
		// The second /refine is answered while the first review is blocked.
		assert.equal((await world.harness.ask("/refine again", context)).status, "done");
		const refineResult = JSON.stringify(world.harness.results().at(-1));
		assert.match(refineResult, /already running/);
		assert.equal(counter.review, 1, "no second review started");
		release();
		await waitForNote(world, context, (notes) => notes.some((note) => note.trigger === "refine"));
		await waitForReviewIdle(world, context);
		assert.equal(counter.review, 1);
	});

	it("Manual starts nothing, while /refine works in all three modes", async () => {
		// Manual: ten person messages start no review.
		const manual = await make({
			settings: { ...CONNECTED, mode: "manual" },
			prepare: (standin) => seedNotes(standin),
		});
		const manualCounter = scriptCounter();
		installScripts(
			manual,
			{
				conversation: () => fauxAssistantMessage([fauxText("ok")]),
				review: () => fauxAssistantMessage([fauxText("Nothing to save.")]),
			},
			manualCounter,
		);
		for (let turn = 1; turn <= 10; turn++) {
			assert.equal((await manual.harness.ask(`manual ${turn}`, context)).status, "done");
		}
		await waitFor(
			() => reviewTasksDone(manual),
			(done) => done,
			"idle",
		);
		assert.equal(manualCounter.review, 0, "Manual starts no automatic review");
		assert.equal((await reviewNotes(manual, context)).length, 0);

		// /refine in each mode: the model calls the refine tool after the person's /refine message.
		for (const mode of ["ask-first", "like-hermes", "manual"] as const) {
			const world = await make({
				settings: { ...CONNECTED, mode },
				prepare: (standin) => seedNotes(standin),
			});
			const counter = scriptCounter();
			installScripts(
				world,
				{
					conversation: (request) =>
						request === 1
							? fauxAssistantMessage([fauxToolCall("hermes_bridge__refine", { focus: "make it shorter" })], {
									stopReason: "toolUse",
								})
							: fauxAssistantMessage([fauxText("ok")]),
					review: () => fauxAssistantMessage([fauxText("Nothing to save.")]),
				},
				counter,
			);
			assert.equal((await world.harness.ask("/refine make it shorter", context)).status, "done");
			await waitFor(
				() => counter.review,
				(count) => count >= 1,
				`the refine review in ${mode}`,
			);
			assert.match(JSON.stringify(counter.reviewMessages[0]!), /make it shorter/);
			const notes = await waitForNote(world, context, (all) => all.length >= 1, "the refine note");
			assert.equal(notes[0]!.trigger, "refine");
			assert.equal(notes[0]!.outcome, "nothing");
		}
	});
});

/** Polls until no live review task remains in the root conversation. */
async function reviewTasksDone(world: ReviewWorld): Promise<boolean> {
	const open = await world.harness.harness(context);
	const inspection = await open.durable.inspect(context);
	return !inspection.tasks.some((task) => task.record.kind.startsWith("hermes-bridge.review"));
}

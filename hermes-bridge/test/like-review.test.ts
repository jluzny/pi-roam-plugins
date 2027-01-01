// A review in Like Hermes, through a session's worker: Hermes's counters start it, Hermes's prompt instructs it, and it
// has Hermes's tools, never the memory provider's.

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { fauxAssistantMessage, fauxText, type Message } from "@earendil-works/pi-roam/v1/worker";
import { hermesInstructions } from "../plugin/worker/review/prompt.ts";
import { LEARNING, type ProviderStandIn, providerStandIn } from "./provider-standin.ts";
import {
	CONNECTED,
	installScripts,
	type ReviewWorld,
	script,
	scriptCounter,
	seedNotes,
	startReviewWorld,
	systemText,
	waitFor,
	waitForReviewIdle,
} from "./review-util.ts";

const LIKE = { ...CONNECTED, mode: "like-hermes" as const };
const answer = () => fauxAssistantMessage([fauxText("ok")]);
const nothing = () => fauxAssistantMessage([fauxText("Nothing to save.")]);
const textOf = (message: Message): string =>
	typeof message.content === "string"
		? message.content
		: message.content.map((part) => (part.type === "text" ? part.text : "")).join("");

describe("a review in Like Hermes", () => {
	const worlds: ReviewWorld[] = [];
	afterEach(async () => {
		for (const world of worlds.splice(0).reverse()) await world.close();
	});

	type Request = { system: string; text: string; tools: string[] };

	async function start(backend: ProviderStandIn, conversation: (request: number) => ReturnType<typeof answer>) {
		const world = await startReviewWorld({ settings: LIKE, backend, prepare: seedNotes }, context);
		worlds.push(world);
		const counter = scriptCounter();
		const requests: Request[] = [];
		installScripts(
			world,
			{
				conversation,
				review: (_request, messages) => {
					const tools = messages.flatMap((message) =>
						message.role === "system" ? (message.toolsAdded ?? []) : [],
					);
					requests.push({
						system: systemText(messages),
						text: textOf(messages[1]!),
						tools: tools.map((tool) => tool.name),
					});
					return nothing();
				},
			},
			counter,
		);
		const ask = async (text: string) => {
			assert.equal((await world.harness.ask(text, context)).status, "done");
			await waitForReviewIdle(world, context);
		};
		return { world, counter, requests, ask };
	}

	it("starts at the 15th model response, not the 14th, and person messages alone start none", async () => {
		const backend = providerStandIn({ noFiles: true, learning: {} });
		const { counter, requests, ask } = await start(backend, answer);
		for (let turn = 1; turn <= 14; turn++) await ask(`turn ${turn}`);
		assert.equal(counter.review, 0, "no review after 14 responses and 14 messages");
		await ask("turn 15");
		await waitFor(
			() => counter.review,
			(count) => count === 1,
			"the review",
		);
		const [request] = requests;
		// The whole conversation, then Hermes's prompt for skills and only what differs here.
		for (const turn of [1, 8, 15]) assert.match(request!.text, new RegExp(`turn ${turn}\\b`));
		const hermes = hermesInstructions({ like: true, prompts: LEARNING.prompts, files: [] }, "skills")!;
		assert.ok(hermes.startsWith(`${LEARNING.prompts!.skill}\n\n`));
		assert.ok(request!.text.endsWith(hermes), request!.text.slice(-600));
		assert.match(hermes, /lines marked PERSON/);
		assert.match(hermes, /no memory tool/);
		assert.doesNotMatch(request!.system, /save nothing/i);
	});

	it("counts on from the last review, and from an agent's skill change", async () => {
		const backend = providerStandIn({ noFiles: true, learning: { skillEvery: 4 } });
		// The third turn changes a skill: two model responses, and the counter starts again after the call.
		let turn = 0;
		const change = script(
			'return await tools.hermes_bridge__skill_change({ changes: [{ do: "write-file", name: "notes", ' +
				'file: "references/n.md", content: "n" }] });',
		);
		let changed = false;
		const { counter, ask } = await start(backend, () => {
			if (turn === 3 && !changed) {
				changed = true;
				return change;
			}
			return answer();
		});
		const say = async () => {
			turn++;
			await ask(`turn ${turn}`);
		};
		for (let n = 1; n <= 3; n++) await say();
		assert.equal(counter.review, 0, "the change at the third turn reset the count");
		for (let n = 4; n <= 5; n++) await say();
		assert.equal(counter.review, 0, "three responses after the change");
		await say();
		await waitFor(
			() => counter.review,
			(count) => count === 1,
			"the review at the fourth response after the change",
		);
		for (let n = 7; n <= 9; n++) await say();
		assert.equal(counter.review, 1);
		await say();
		await waitFor(
			() => counter.review,
			(count) => count === 2,
			"the next review four responses on",
		);
	});

	it("without memory files has no memory tool and never calls the provider", async () => {
		const backend = providerStandIn({ noFiles: true, learning: { skillEvery: 2 } });
		const { counter, requests, ask } = await start(backend, answer);
		await ask("one");
		await ask("two");
		await waitFor(
			() => counter.review,
			(count) => count === 1,
			"the review",
		);
		assert.deepEqual(requests[0]!.tools, ["skill_read", "skill_change"]);
		assert.deepEqual(backend.calls, []);
	});

	it("with memory files reviews memory at the 10th person message, adding only", async () => {
		const backend = providerStandIn({ learning: { memoryEvery: 2, skillEvery: 0 } });
		const { counter, requests, ask } = await start(backend, answer);
		await ask("one");
		assert.equal(counter.review, 0);
		await ask("two");
		await waitFor(
			() => counter.review,
			(count) => count === 1,
			"the memory review",
		);
		assert.deepEqual(requests[0]!.tools, ["skill_read", "memory_add"]);
		assert.match(requests[0]!.text, /PROMPT for memory\./);
		assert.deepEqual(backend.calls, []);
	});
});

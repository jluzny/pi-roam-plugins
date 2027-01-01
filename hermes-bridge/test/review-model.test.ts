// A chosen review model on a session's worker as Pi Roam really builds it: the providers plugin gives a worker only the
// models its session's settings name. A review model nothing in the session uses is therefore not there, and the review
// runs on the conversation's model with a note saying so; one the session uses is used, also after a restart. The test
// harness's own provider gives all its models whatever the settings say, so a second provider kind (`model-code/`),
// given only by the providers plugin's part, holds the review model.

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, sessionOf, ThingsList } from "@earendil-works/pi-roam/v1";
import type { ProviderId } from "@earendil-works/pi-roam/v1/providers";
import { makeThing, Things } from "@earendil-works/pi-roam/v1/server";
import { AgentKind } from "@earendil-works/pi-roam/v1/sessions";
import { builtInPlugin, owner } from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { OTHER_MODEL, OtherModelProvider } from "./model-code/contract.ts";
import {
	CONNECTED,
	installScripts,
	type ReviewWorld,
	reviewNotes,
	scriptCounter,
	seedNotes,
	startReviewWorld,
	waitFor,
	waitForReviewIdle,
} from "./review-util.ts";
import { asPrincipal } from "./server-util.ts";

const OTHER = fileURLToPath(new URL("./model-code/", import.meta.url));
const CALLS = Symbol.for("hermes-bridge.test-model-calls");

/** The note's words about a review model the session doesn't use. */
const NOTE =
	/The review model "[^"]+" was not used: a session's worker only holds models the session already uses.*so the review ran on the conversation's model\. Pick a model the session uses, or "the conversation's model"/s;

describe("a chosen review model the session's worker may not hold", () => {
	const worlds: ReviewWorld[] = [];
	afterEach(async () => {
		for (const world of worlds.splice(0).reverse()) await world.close();
		delete (globalThis as Record<symbol, unknown>)[CALLS];
	});

	/** A world with the second provider, its model chosen for reviews; `calls` are the requests made to it. */
	async function start() {
		const calls: string[] = [];
		(globalThis as Record<symbol, unknown>)[CALLS] = calls;
		const world = await startReviewWorld(
			{
				settings: { ...CONNECTED, mode: "like-hermes" },
				prepare: (standin) => seedNotes(standin),
				also: { server: [OTHER], worker: [builtInPlugin("providers"), OTHER] },
				followed: true,
			},
			context,
		);
		worlds.push(world);
		const person = await owner(world.server, context);
		const provider = (await world.server.host.root(async (ctx) => {
			const made = await makeThing(
				await ctx.get(Things, {}),
				OtherModelProvider,
				{
					workspace: world.harness.workspace,
					name: "Other",
					input: {},
					by: { kind: "person", person: person.person },
				},
				ctx,
			);
			return made.thing;
		}, context)) as ProviderId;
		const choose = (model: string) =>
			world.standin.apply({ reviewModel: { provider, model, thinking: "off" } } as never);
		await choose(OTHER_MODEL);
		const counter = scriptCounter();
		let asked = false;
		installScripts(
			world,
			{
				// Each /refine: the tool call, then the answer.
				conversation: () => {
					asked = !asked;
					return asked
						? fauxAssistantMessage([fauxToolCall("hermes_bridge__refine", {})], { stopReason: "toolUse" })
						: fauxAssistantMessage([fauxText("ok")]);
				},
				review: () => fauxAssistantMessage([fauxText("Nothing to save.")]),
			},
			counter,
		);
		/** One review by `/refine`, answered by its note. */
		const review = async () => {
			const before = (await reviewNotes(world, context)).length;
			assert.equal((await world.harness.ask("/refine", context)).status, "done");
			const notes = await waitFor(
				() => reviewNotes(world, context),
				(all) => all.length > before,
				"the review's note",
			);
			await waitForReviewIdle(world, context);
			return notes.at(-1)!;
		};
		/** Makes the session use the second model: a subagent registered on it, as a spawn does. */
		const useInSession = async () => {
			const session = sessionOf(world.harness.workspace);
			await asPrincipal(world.server, { kind: "worker", session }, context, async (call) => {
				const list = await call.get(ThingsList, {
					workspace: world.harness.workspace,
					kind: AgentKind.name,
					from: "",
				});
				const watch = await list.list.watch(call);
				const thing = watch.value.rows.at(-1)!.thing;
				await watch.stop();
				const agent = await call.get(AgentKind.contract, {
					workspace: world.harness.workspace,
					thing: thing as never,
				});
				await agent.addAgent!(
					{
						conversation: "999999" as never,
						name: "helper",
						model: { provider, model: OTHER_MODEL, thinking: "off" },
					},
					call,
				);
			});
		};
		return { world, counter, calls, choose, review, useInSession };
	}

	it("falls back to the conversation's model and says why and what works", async () => {
		const w = await start();
		const note = await w.review();
		assert.deepEqual(w.calls, [], "no request reached the chosen model");
		assert.ok(w.counter.review > 0, "the review ran on the conversation's model");
		assert.match(note.summary, NOTE);
		assert.ok(!note.model.includes(OTHER_MODEL), note.model);
	});

	it("falls back the same way for a model that is not offered", async () => {
		const w = await start();
		await w.choose("removed-model");
		const note = await w.review();
		assert.match(note.summary, NOTE);
		assert.match(note.summary, /removed-model/);
		assert.match(note.summary, /no longer offered/);
		assert.ok(w.counter.review > 0);
	});

	it("uses the model once the session uses it, also after a worker restart", async () => {
		const w = await start();
		await w.useInSession();
		const first = await waitFor(
			() => w.review(),
			(note) => note.model.includes(OTHER_MODEL),
			"a review on the chosen model",
		);
		assert.doesNotMatch(first.summary, /was not used/);
		assert.deepEqual([...new Set(w.calls)], [OTHER_MODEL]);
		await w.world.harness.restart(context);
		const before = w.calls.length;
		const after = await w.review();
		assert.ok(after.model.includes(OTHER_MODEL), after.model);
		assert.doesNotMatch(after.summary, /was not used/);
		assert.ok(w.calls.length > before);
	});
});

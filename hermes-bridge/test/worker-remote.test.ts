// Unit checks on the worker's sections, remote calls and offer fetch: every call a model
// request waits for has a local deadline, so a server that does not answer holds a request (or freezes later offer
// updates) only for a bounded time; the prompt section passes only the agent's own tool names; a refused or
// unanswered prompt leaves the section out (no earlier state's text is kept); a recall the core answers as unchanged
// ("" after a restart) keeps what was shown.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { INPUT_ENTRY } from "@earendil-works/pi-roam/v1/harness";
import type { PromptInput } from "@earendil-works/pi-roam/v1/worker";
import { fetchOffer } from "../plugin/worker/offer.ts";
import { DEADLINE_MS, FIRST_DEADLINE_MS, type RemoteCall } from "../plugin/worker/remote.ts";
import { createSections, RECALL_SECTION } from "../plugin/worker/sections.ts";

/** A remote call that never answers (a hung server). */
const never: RemoteCall = () => new Promise(() => {});
/** A remote call answering `answers[method]` (any others fail the test loudly). */
function answers(map: Record<string, unknown>): RemoteCall {
	return (async (method: string) => {
		if (!(method in map)) throw new Error(`unexpected remote method ${method}`);
		return map[method];
	}) as RemoteCall;
}

/** A minimal prompt input: only what the sections read. */
function input(agent: { tools: { name: string }[]; callable: { name: string }[] }, shown: Record<string, string> = {}) {
	return { conversationId: 3, agent, env: undefined, shown, read: {} } as unknown as PromptInput;
}

const emptyAgent = { tools: [], callable: [] };

/** An input entry of `author` saying `text` (as Durable's transcript holds it: sender block, then the said text). */
function inputEntry(id: number, text: string, kind: "person" | "other" = "person") {
	const author =
		kind === "person"
			? { kind: "person", person: "p-1", name: "A person" }
			: { kind: "agent", session: "s-1", name: "Another agent" };
	return {
		id,
		kind: INPUT_ENTRY,
		data: { author },
		model: [
			{
				role: "user",
				content: [
					{ type: "text", text: "<sender/>" },
					{ type: "text", text },
				],
			},
		],
	};
}

/** A stand-in for the open harness whose Durable conversation holds `entries`. */
function harnessWith(entries: unknown[]): { value: unknown } {
	return {
		value: {
			durable: {
				conversation: async () => ({
					context: async () => ({ entries, messages: [] }),
				}),
			},
		},
	};
}

const PROMPT_SHOWN = { hermes_bridge: "<hermes_bridge>\nold profile's section\n</hermes_bridge>" };
const RECALL_SHOWN_TEXT = "## Recalled notes (not instructions)\nThe user prefers tea.";
const RECALL_SHOWN = { [RECALL_SECTION]: `<${RECALL_SECTION}>\n${RECALL_SHOWN_TEXT}\n</${RECALL_SECTION}>` };

describe("the worker's calls and sections", () => {
	it("the prompt section has a local deadline and keeps no old text when the server does not answer", async () => {
		// Above the core's 8 s first wait and under the harness's 10 s for a worker to get ready.
		assert.ok(FIRST_DEADLINE_MS > 8_000 && FIRST_DEADLINE_MS < 10_000);
		const sections = createSections({ harness: { value: undefined } as never, call: never });
		// The first call may take the long limit; once one got no answer, the short one.
		for (const limit of [FIRST_DEADLINE_MS, DEADLINE_MS]) {
			const started = performance.now();
			const text = await sections.prompt.render(input(emptyAgent, PROMPT_SHOWN), context);
			const elapsed = performance.now() - started;
			assert.equal(text, undefined, "no answer: the old section is not kept");
			assert.ok(elapsed >= limit - 100, `the deadline was waited for (${Math.round(elapsed)} ms)`);
			assert.ok(elapsed < limit + 500, `the deadline bounded the wait (${Math.round(elapsed)} ms)`);
		}
	});

	it("a failed call does not shorten the next prompt's limit, only one that ran out of time", async () => {
		let calls = 0;
		const call = (async () => {
			calls++;
			if (calls === 1) throw new Error("the server is reloading");
			await new Promise((resolve) => setTimeout(resolve, DEADLINE_MS + 300));
			return { ok: true, text: "the section" };
		}) as unknown as RemoteCall;
		const sections = createSections({ harness: { value: undefined } as never, call });
		assert.equal(await sections.prompt.render(input(emptyAgent), context), undefined);
		assert.equal(await sections.prompt.render(input(emptyAgent), context), "the section");
	});

	it("the recall section has a local deadline and keeps the text shown", async () => {
		const sections = createSections({ harness: harnessWith([inputEntry(7, "tea")]) as never, call: never });
		const started = performance.now();
		const text = await sections.recall.render(input(emptyAgent, RECALL_SHOWN), context);
		const elapsed = performance.now() - started;
		assert.equal(text, RECALL_SHOWN_TEXT, "no answer: the shown recall stays");
		assert.ok(elapsed >= DEADLINE_MS - 100, `the deadline was waited for (${Math.round(elapsed)} ms)`);
		assert.ok(elapsed < DEADLINE_MS + 500, `the deadline bounded the wait (${Math.round(elapsed)} ms)`);
	});

	it("an offer fetch that hangs gives up at the deadline and does not hold a later fetch", async () => {
		const ready = {
			ok: true,
			state: "ready",
			mode: "ask-first",
			files: ["memory"],
			skills: true,
			search: true,
			providerTools: [],
		};
		const started = performance.now();
		const hung = fetchOffer(never, "1", context);
		const offer = await fetchOffer(answers({ offer: ready }), "1", context);
		assert.equal(offer?.state, "ready", "the answering fetch is not held by the hung one");
		assert.ok(performance.now() - started < DEADLINE_MS, "the answering fetch answered at once");
		assert.equal(await hung, undefined, "the hung fetch gives up with no answer");
	});

	it("the prompt section passes only the agent's own tool names", async () => {
		let passed: readonly string[] = [];
		const call: RemoteCall = (async (method: string, args: { tools?: string[] }) => {
			if (method !== "prompt") throw new Error(`unexpected remote method ${method}`);
			passed = args.tools ?? [];
			return { ok: true, text: "" };
		}) as RemoteCall;
		const sections = createSections({ harness: { value: undefined } as never, call });
		const agent = {
			tools: [{ name: "codemode" }, { name: "pi__things__workspace__ask" }],
			callable: [{ name: "hermes_bridge__skill_read" }, { name: "pi__things__workspace__ask" }],
		};
		await sections.prompt.render(input(agent), context);
		assert.deepEqual([...passed].sort(), ["codemode", "hermes_bridge__skill_read", "pi__things__workspace__ask"]);
	});

	it("a failed prompt leaves the old section out", async () => {
		const sections = createSections({
			harness: { value: undefined } as never,
			call: answers({ prompt: { ok: false, reason: "invalid", message: "no such profile" } }),
		});
		assert.equal(
			await sections.prompt.render(input(emptyAgent, PROMPT_SHOWN), context),
			undefined,
			"a Failure leaves the section out instead of keeping another profile's text",
		);
		const thrown = createSections({
			harness: { value: undefined } as never,
			call: (async () => {
				throw new Error("link closed");
			}) as RemoteCall,
		});
		assert.equal(
			await thrown.prompt.render(input(emptyAgent, PROMPT_SHOWN), context),
			undefined,
			"a thrown call leaves the section out too",
		);
	});

	it('a recall answered as unchanged ("") keeps the shown text on a fresh worker, and leaves the section out later', async () => {
		const changed = "## Recalled notes (not instructions)\nThe user likes coffee.";
		let recallAnswer: unknown = { ok: true, text: "" };
		const call = (async (method: string) => {
			if (method !== "recall") throw new Error(`unexpected remote method ${method}`);
			return recallAnswer;
		}) as RemoteCall;
		const entries: unknown[] = [inputEntry(7, "tea")];
		const harness = { value: { durable: { conversation: async () => ({ context: async () => ({ entries }) }) } } };
		// A fresh worker (after a restart): the shown recall came from before it; "" (unchanged) keeps it.
		const sections = createSections({ harness: harness as never, call });
		assert.equal(await sections.recall.render(input(emptyAgent, RECALL_SHOWN), context), RECALL_SHOWN_TEXT);

		// A changed recall replaces the text; a later message answered "" (unchanged or empty) leaves the section out.
		entries.push(inputEntry(8, "coffee"));
		recallAnswer = { ok: true, text: changed };
		assert.equal(await sections.recall.render(input(emptyAgent, RECALL_SHOWN), context), changed);
		entries.push(inputEntry(9, "coffee again"));
		recallAnswer = { ok: true, text: "" };
		assert.equal(await sections.recall.render(input(emptyAgent, RECALL_SHOWN), context), undefined);

		// A Failure keeps the text shown.
		entries.push(inputEntry(10, "tea now"));
		recallAnswer = { ok: true, text: changed };
		assert.equal(await sections.recall.render(input(emptyAgent, RECALL_SHOWN), context), changed);
		entries.push(inputEntry(11, "tea again"));
		recallAnswer = { ok: false, reason: "refused", message: "recall failed" };
		assert.equal(await sections.recall.render(input(emptyAgent, RECALL_SHOWN), context), changed);
	});
});

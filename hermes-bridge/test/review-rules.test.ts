// The review's rules on the core: each mode's decision for a review's changes, /refine in
// all three modes, a restart between an applied change and its recorded result (one change for memory add, remember,
// create and patch), a profile without a memory file writing through `remember`, a missing review model falling back
// with a note that says so, the length limits, and a 2,000-entry conversation keeping an answer's end quick.

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { inputDraft } from "@earendil-works/pi-roam/v1/harness";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { skillContent } from "./core-testing.ts";
import { memoryBackend } from "./memory-backend.ts";
import {
	CONNECTED,
	installScripts,
	type ReviewWorld,
	scriptCounter,
	seedNotes,
	startReviewWorld,
	triggerConversation,
	waitForNote,
	waitForReviewIdle,
} from "./review-util.ts";
import { withAbilities } from "./worker-standin.ts";

const PATCH = (text: string) =>
	fauxToolCall("skill_change", {
		changes: [{ do: "patch", name: "notes", old: "Write short notes.", text }],
	});

describe("review rules on the core", () => {
	const worlds: ReviewWorld[] = [];
	const make = async (options: Parameters<typeof startReviewWorld>[0]): Promise<ReviewWorld> => {
		const world = await startReviewWorld(options, context);
		worlds.push(world);
		return world;
	};
	afterEach(async () => {
		for (const world of worlds.splice(0).reverse()) await world.close();
	});

	it("Like Hermes saves a review's skill and memory changes; Ask first waits for both", async () => {
		for (const mode of ["like-hermes", "ask-first"] as const) {
			const world = await make({
				settings: { ...CONNECTED, mode },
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
						if (request === 2) return fauxAssistantMessage([PATCH(`${mode} notes`)], { stopReason: "toolUse" });
						if (request === 3) {
							return fauxAssistantMessage(
								[fauxToolCall("memory_add", { target: "memory", text: `${mode} memory fact` })],
								{ stopReason: "toolUse" },
							);
						}
						return fauxAssistantMessage([fauxText("Tried to save.")]);
					},
				},
				counter,
			);
			assert.equal((await world.harness.ask("go", context)).status, "done");
			const notes = await waitForNote(world, context);
			const expectSaved = mode === "like-hermes";
			const profile = world.standin.backend.profile("main");
			assert.equal(profile.skills.get("notes")!.content.includes(`${mode} notes`), expectSaved);
			assert.equal(profile.memory.memory.includes(`${mode} memory fact`), expectSaved);
			const rows = world.standin.store.listChanges(world.standin.thing);
			assert.equal(rows.length, 2);
			for (const row of rows) {
				assert.equal(row.origin, "review");
				assert.equal(row.status, expectSaved ? "saved" : "waiting");
			}
			assert.equal(notes[0]!.outcome, "done");
			assert.deepEqual(
				notes[0]!.changes.map((change) => [change.part, change.status]),
				[
					["skills", expectSaved ? "saved" : "waiting"],
					["memory", expectSaved ? "saved" : "waiting"],
				],
			);
		}
	});

	it("/refine works in all three modes with a change: Like Hermes saves, the others wait", async () => {
		for (const mode of ["like-hermes", "ask-first", "manual"] as const) {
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
							? fauxAssistantMessage([fauxToolCall("hermes_bridge__refine", { focus: "shorter notes" })], {
									stopReason: "toolUse",
								})
							: fauxAssistantMessage([fauxText("ok")]),
					review: (request) => {
						if (request === 1) {
							return fauxAssistantMessage([fauxToolCall("skill_read", { name: "notes" })], {
								stopReason: "toolUse",
							});
						}
						if (request === 2) return fauxAssistantMessage([PATCH(`${mode} refine`)], { stopReason: "toolUse" });
						return fauxAssistantMessage([fauxText("Saved the change.")]);
					},
				},
				counter,
			);
			assert.equal((await world.harness.ask("/refine shorter notes", context)).status, "done");
			const notes = await waitForNote(world, context);
			assert.equal(notes[0]!.trigger, "refine");
			const saved = mode === "like-hermes";
			assert.equal(
				world.standin.backend.profile("main").skills.get("notes")!.content.includes(`${mode} refine`),
				saved,
			);
			const rows = world.standin.store.listChanges(world.standin.thing);
			assert.equal(rows.length, 1);
			assert.equal(rows[0]!.status, saved ? "saved" : "waiting");
			assert.equal(notes[0]!.outcome, "done");
			assert.equal(counter.review, 3);
		}
	});

	it("a restart between an applied change and its recorded result makes one change (memory add, remember, create, patch)", async () => {
		const cases = [
			{
				name: "memory add",
				file: "memory",
				backend: () => memoryBackend(),
				gate: "memoryChange" as const,
				review: (request: number) =>
					request <= 2
						? fauxAssistantMessage(
								[fauxToolCall("memory_add", { target: "memory", text: "Restart memory fact." })],
								{ stopReason: "toolUse" },
							)
						: fauxAssistantMessage([fauxText("Saved.")]),
				check: (world: ReviewWorld) => {
					assert.deepEqual(
						world.standin.backend.profile("main").memory.memory.filter((e) => e === "Restart memory fact."),
						["Restart memory fact."],
					);
				},
			},
			{
				name: "remember",
				file: "provider",
				backend: () => withAbilities(memoryBackend(), { files: [] }),
				gate: "providerCall" as const,
				review: (request: number) =>
					request <= 2
						? fauxAssistantMessage([fauxToolCall("memory_add", { text: "Restart remembered fact." })], {
								stopReason: "toolUse",
							})
						: fauxAssistantMessage([fauxText("Saved.")]),
				check: (world: ReviewWorld) => {
					assert.deepEqual(
						world.standin.backend.profile("main").facts.filter((f) => f === "Restart remembered fact."),
						["Restart remembered fact."],
					);
					assert.ok(world.standin.calls.includes("providerCall"));
				},
			},
			{
				name: "create",
				file: "skills",
				backend: () => memoryBackend(),
				gate: "skillChange" as const,
				review: (request: number) =>
					request <= 2
						? fauxAssistantMessage(
								[
									fauxToolCall("skill_change", {
										changes: [
											{
												do: "create",
												name: "fresh-skill",
												content: skillContent("fresh-skill", "Fresh body."),
											},
										],
									}),
								],
								{ stopReason: "toolUse" },
							)
						: fauxAssistantMessage([fauxText("Saved.")]),
				check: (world: ReviewWorld) => {
					assert.ok(world.standin.backend.profile("main").skills.has("fresh-skill"));
				},
			},
			{
				name: "patch",
				file: "skills",
				backend: () => memoryBackend(),
				gate: "skillChange" as const,
				review: (request: number) => {
					if (request === 1) {
						return fauxAssistantMessage([fauxToolCall("skill_read", { name: "notes" })], {
							stopReason: "toolUse",
						});
					}
					if (request === 2 || request === 3) {
						return fauxAssistantMessage([PATCH("Restart patched.")], { stopReason: "toolUse" });
					}
					return fauxAssistantMessage([fauxText("Saved.")]);
				},
				check: (world: ReviewWorld) => {
					assert.match(world.standin.backend.profile("main").skills.get("notes")!.content, /Restart patched\./);
				},
			},
		];
		// Like Hermes saves and looks nothing up; Ask first looks for what is known, and the change waits.
		const runs = (["like-hermes", "ask-first"] as const).flatMap((mode) =>
			cases
				.filter((entry) => mode === "ask-first" || entry.name !== "remember")
				.map((entry) => ({ ...entry, mode, applied: mode === "like-hermes" })),
		);
		for (const entry of runs) {
			const world = await make({
				settings: { ...CONNECTED, mode: entry.mode },
				backend: entry.backend(),
				prepare: (standin) => seedNotes(standin),
			});
			const counter = scriptCounter();
			installScripts(
				world,
				{
					conversation: (request) =>
						request === 1
							? fauxAssistantMessage([fauxToolCall("hermes_bridge__refine", {})], { stopReason: "toolUse" })
							: fauxAssistantMessage([fauxText("ok")]),
					review: entry.review,
				},
				counter,
			);
			let reached!: () => void;
			const coreRan = new Promise<void>((resolve) => {
				reached = resolve;
			});
			let release!: () => void;
			const held = new Promise<void>((resolve) => {
				release = resolve;
			});
			let first = true;
			const looks = (key: string) => key.endsWith("/recall");
			const hold = async () => {
				// The look for what is known comes first; the gate holds the change.
				if (!first || (entry.gate === "providerCall" && looks(world.standin.toolCalls.at(-1)!))) return;
				first = false;
				reached();
				await held;
			};
			world.standin.gates[entry.gate] = hold;
			assert.equal((await world.harness.ask("/refine", context)).status, "done");
			await coreRan;
			assert.equal(world.standin.store.listChanges(world.standin.thing).length, 1);
			const status = entry.applied ? "saved" : "waiting";
			assert.equal(world.standin.store.listChanges(world.standin.thing)[0]!.status, status);
			await world.harness.restart(context);
			release();
			const notes = await waitForNote(world, context);
			world.standin.gates[entry.gate] = undefined;
			// The call was made twice with the same key; the core answered the stored result the second time.
			const changed = world.standin.toolCalls.filter((key) => !looks(key));
			assert.equal(changed.length, 2, `${entry.name}: two calls, one key`);
			assert.equal(changed[0], changed[1]);
			// The replayed step reuses what it looked up: looking again would find its own new entry and call it known.
			const looked = world.standin.toolCalls.length - changed.length;
			const looks1 = entry.applied || entry.file === "skills" ? 0 : 1;
			assert.equal(looked, looks1, `${entry.name} ${entry.mode}: at most one look`);
			const rows = world.standin.store.listChanges(world.standin.thing);
			assert.equal(rows.length, 1, `${entry.name}: one change row`);
			assert.equal(rows[0]!.status, status);
			assert.equal(rows[0]!.origin, "review");
			assert.equal(rows[0]!.part, entry.file);
			if (entry.applied) entry.check(world);
			assert.equal(notes.length, 1);
			assert.equal(notes[0]!.outcome, "done");
		}
	});

	it("a profile without a memory file puts the fact in remember", async () => {
		const world = await make({
			settings: CONNECTED,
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
		const profile = world.standin.backend.profile("main");
		assert.equal(profile.memory.memory.length, 0);
		assert.ok(world.standin.calls.includes("providerCall"));
		const rows = world.standin.store.listChanges(world.standin.thing);
		assert.equal(rows.length, 1);
		assert.equal(rows[0]!.part, "provider");
		assert.equal(rows[0]!.origin, "review");
		assert.equal(rows[0]!.status, "waiting");
		assert.equal(notes[0]!.outcome, "done");
	});

	it("a missing review model falls back to the conversation's model and the note says so", async () => {
		const world = await make({
			settings: {
				...CONNECTED,
				mode: "like-hermes",
				reviewModel: { provider: "missing-provider", model: "missing-model", thinking: "off" } as never,
			},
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
					if (request === 2) return fauxAssistantMessage([PATCH("fallback notes")], { stopReason: "toolUse" });
					return fauxAssistantMessage([fauxText("Saved the fallback.")]);
				},
			},
			counter,
		);
		assert.equal((await world.harness.ask("go", context)).status, "done");
		const notes = await waitForNote(world, context);
		assert.match(notes[0]!.summary, /Saved 1 skill change \(notes\)\./);
		assert.equal(
			notes[0]!.summary.includes("Saved the fallback."),
			false,
			"the model's free text is not in the summary",
		);
		assert.match(notes[0]!.summary, /missing-provider\/missing-model/);
		assert.match(notes[0]!.summary, /was not used: a session.s worker only holds models the session already uses/);
		assert.ok(!notes[0]!.model.includes("missing-provider"), "the actual model is recorded");
		assert.ok(notes[0]!.model.length > 0);
		assert.ok(world.standin.backend.profile("main").skills.get("notes")!.content.includes("fallback notes"));
	});

	it("length limits hold: tool results cut to 2,000 keeping start and end, people whole, at most 120,000 with oldest left out", async () => {
		const world = await make({
			settings: { ...CONNECTED, mode: "like-hermes" },
			prepare: (standin) => seedNotes(standin),
		});
		const open = await world.harness.harness(context);
		const root = await open.durable.root(context);
		const author = { kind: "person", person: "p1", name: "Person" } as const;
		const personText = `PERSON_START ${"p".repeat(2600)} PERSON_END`;
		const draft = inputDraft(author as never, personText, []);
		const toolCount = 70;
		const hugeTail = "z".repeat(5000);
		await root.commit(async (tx) => {
			for (let index = 0; index < toolCount; index++) {
				await tx.appendEntry(root.id, {
					kind: "pi.tool-result",
					data: { diagnostics: [] },
					model: [
						{
							role: "toolResult",
							toolCallId: `call-${index}`,
							toolName: "probe",
							content: [{ type: "text", text: `TOOL_START_${index} ${hugeTail} TOOL_END_${index}` }],
							isError: false,
							timestamp: 0,
						},
					],
				} as never);
			}
			await tx.appendEntry(root.id, {
				kind: draft.entry.kind,
				data: draft.entry.data as never,
				model: [{ role: "user", content: draft.content, timestamp: 0 }],
			} as never);
		}, context);
		const counter = scriptCounter();
		installScripts(
			world,
			{
				conversation: (request) =>
					request === 1
						? fauxAssistantMessage([fauxToolCall("hermes_bridge__refine", {})], { stopReason: "toolUse" })
						: fauxAssistantMessage([fauxText("ok")]),
				review: () => fauxAssistantMessage([fauxText("Nothing to save.")]),
			},
			counter,
		);
		assert.equal((await world.harness.ask("/refine", context)).status, "done");
		await waitForNote(world, context, (notes) => notes.length >= 1, "the refine note");
		const request = counter.reviewMessages[0]!;
		const user = request.find((message) => message.role === "user");
		assert.ok(user !== undefined);
		const text = typeof user.content === "string" ? user.content : JSON.stringify(user.content);
		assert.ok(text.length <= 120_000, `the review text is ${text.length} characters`);
		assert.ok(text.includes("Older entries were left out"));
		assert.ok(!text.includes("TOOL_START_0 "), "the oldest entry was left out");
		assert.ok(text.includes("PERSON_START"));
		assert.ok(text.includes("PERSON_END"), "the person's message stays whole");
		const personAt = text.indexOf("PERSON_START");
		const personPortion = text.slice(personAt, text.indexOf("PERSON_END", personAt) + "PERSON_END".length);
		assert.ok(personPortion.length > 2600, "the person's message is not cut to 2,000");
		const lastTool = `TOOL_START_${toolCount - 1} `;
		const at = text.indexOf(lastTool);
		assert.ok(at >= 0, "the newest tool result is there");
		const lineEnd = text.indexOf("\n", at);
		const toolLine = text.slice(at, lineEnd < 0 ? undefined : lineEnd);
		assert.ok(toolLine.length <= 2000, `a tool result is ${toolLine.length} characters`);
		assert.ok(toolLine.includes("TOOL_END_69"), "the tool result keeps its end");
		assert.ok(toolLine.includes("…"));
	});

	it("a conversation of 2,000 entries delays the end of an answer by less than 200 ms", async () => {
		const world = await make({ prepare: (standin) => seedNotes(standin) });
		const counter = scriptCounter();
		installScripts(world, {}, counter);
		assert.equal((await world.harness.ask("warm up", context)).status, "done");
		const open = await world.harness.harness(context);
		const root = await open.durable.root(context);
		await root.commit(async (tx) => {
			for (let index = 0; index < 2000; index++) {
				await tx.appendEntry(root.id, { kind: "test.filler", data: { index } } as never);
			}
		}, context);
		const started = performance.now();
		assert.equal((await world.harness.ask("now", context)).status, "done");
		const elapsed = performance.now() - started;
		assert.ok(elapsed < 200, `the answer took ${Math.round(elapsed)} ms after 2,000 filler entries`);
		await waitForReviewIdle(world, context);
		assert.equal(counter.review, 0);
	});
});

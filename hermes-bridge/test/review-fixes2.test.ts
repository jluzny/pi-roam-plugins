// Final review findings: provider remember uses the argument its tool schema names; memory_add picks the only
// enabled memory file (user); write-file and remove-file need a prior read of the skill or file, while creating a new
// skill with its files stays allowed; ReviewNote.summary is a fixed summary from the changes (names and counts), not
// the model's free text.

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import type { Connection, Json } from "../plugin/interface.ts";
import { type MemoryBackend, memoryBackend } from "./memory-backend.ts";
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

type RememberCall = { readonly name: string; readonly args: Json };

function mnemosyneBackend(rememberCalls: RememberCall[]): MemoryBackend {
	const raw = memoryBackend();
	const base = withAbilities(raw, { files: [] });
	return {
		name: base.name,
		profile: (name) => raw.profile(name),
		async open(at) {
			const opened = await base.open(at);
			if (!opened.ok) return opened;
			const memory: Connection["memory"] = {
				...opened.connection.memory,
				tools: async () =>
					({
						ok: true,
						tools: [
							{
								name: "mnemosyne_remember",
								description: "Save a fact.",
								parameters: {
									type: "object",
									properties: {
										content: { type: "string" },
										scope: { type: "string", enum: ["global", "session"] },
									},
									required: ["content"],
								},
							},
							{
								name: "mnemosyne_recall",
								description: "Recall facts.",
								parameters: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
							},
						],
					}) as never,
				call: async (name, args, origin) => {
					rememberCalls.push({ name, args });
					if (name === "mnemosyne_remember") {
						const record = args !== null && typeof args === "object" && !Array.isArray(args) ? args : {};
						const content = record.content;
						if (typeof content !== "string" || content.trim() === "") {
							return { ok: false, reason: "invalid", message: "mnemosyne_remember needs content" };
						}
						raw.profile("main").facts.push(content.trim());
						return { ok: true, value: { remembered: content.trim() } };
					}
					if (name === "mnemosyne_recall") return { ok: true, value: { results: [] } as Json };
					return opened.connection.memory.call(name, args, origin);
				},
			};
			return { ...opened, connection: { ...opened.connection, memory } };
		},
	};
}

describe("review final fixes", () => {
	const worlds: ReviewWorld[] = [];
	const make = async (options: Parameters<typeof startReviewWorld>[0]): Promise<ReviewWorld> => {
		const world = await startReviewWorld(options, context);
		worlds.push(world);
		return world;
	};
	afterEach(async () => {
		for (const world of worlds.splice(0).reverse()) await world.close();
	});

	it("a provider remember sends the argument its tool schema names", async () => {
		const rememberCalls: RememberCall[] = [];
		const backend = mnemosyneBackend(rememberCalls);
		const world = await make({
			settings: { ...CONNECTED, mode: "like-hermes" },
			backend,
			prepare: (standin) => seedNotes(standin),
		});
		const counter = scriptCounter();
		installScripts(
			world,
			{
				conversation: triggerConversation,
				review: (request) =>
					request === 1
						? fauxAssistantMessage([fauxToolCall("memory_add", { text: "Mnemosyne fact." })], {
								stopReason: "toolUse",
							})
						: fauxAssistantMessage([fauxText("Saved.")]),
			},
			counter,
		);
		assert.equal((await world.harness.ask("go", context)).status, "done");
		await waitFor(
			() => counter.review,
			(count) => count >= 2,
			"the finish after the remember",
		);
		await waitForReviewIdle(world, context);
		const remember = rememberCalls.find((call) => call.name === "mnemosyne_remember");
		assert.ok(remember, "remember was called");
		assert.deepEqual(
			remember.args,
			{ content: "Mnemosyne fact.", scope: "global" },
			"the schema's content argument is sent, for the whole profile",
		);
		assert.ok(rawFacts(world).includes("Mnemosyne fact."));
	});

	it("memory_add uses the user file when only the user file is enabled", async () => {
		const world = await make({
			settings: { ...CONNECTED, mode: "like-hermes" },
			backend: withAbilities(memoryBackend(), { files: ["user"] }),
			prepare: (standin) => seedNotes(standin),
		});
		const counter = scriptCounter();
		installScripts(
			world,
			{
				conversation: triggerConversation,
				review: (request) => {
					if (request === 1) {
						return fauxAssistantMessage(
							[fauxToolCall("memory_add", { target: "memory", text: "Wrong target fact." })],
							{ stopReason: "toolUse" },
						);
					}
					if (request === 2) {
						return fauxAssistantMessage([fauxToolCall("memory_add", { text: "Only user fact." })], {
							stopReason: "toolUse",
						});
					}
					return fauxAssistantMessage([fauxText("Saved.")]);
				},
			},
			counter,
		);
		assert.equal((await world.harness.ask("go", context)).status, "done");
		await waitFor(
			() => counter.review,
			(count) => count >= 3,
			"the finish after memory_add",
		);
		await waitForReviewIdle(world, context);
		const profile = world.standin.backend.profile("main");
		assert.ok(profile.memory.user.includes("Only user fact."), "the fact went to the enabled user file");
		assert.deepEqual(profile.memory.memory, [], "nothing went to the disabled memory file");
		const notes = await reviewNotes(world, context);
		assert.equal(notes.length, 1);
		assert.equal(notes[0]!.changes.length, 1);
		assert.equal(notes[0]!.changes[0]!.part, "memory");
		assert.equal(notes[0]!.changes[0]!.status, "saved");
	});

	it("write-file and remove-file need a prior read of the skill or file, but new skills are allowed", async () => {
		const world = await make({
			settings: { ...CONNECTED, mode: "like-hermes" },
			prepare: (standin) => {
				seedNotes(standin);
				standin.backend.profile("main").skills.get("notes")!.files.set("references/old.md", "old body");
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
									changes: [{ do: "write-file", name: "notes", file: "references/blocked.md", content: "x" }],
								}),
							],
							{ stopReason: "toolUse" },
						);
					}
					if (request === 2) {
						return fauxAssistantMessage(
							[
								fauxToolCall("skill_change", {
									changes: [{ do: "remove-file", name: "notes", file: "references/old.md" }],
								}),
							],
							{ stopReason: "toolUse" },
						);
					}
					if (request === 3) {
						return fauxAssistantMessage(
							[
								fauxToolCall("skill_change", {
									changes: [
										{
											do: "create",
											name: "fresh-skill",
											content: "---\nname: fresh-skill\ndescription: Fresh.\n---\n# fresh-skill\nBody.\n",
										},
										{ do: "write-file", name: "fresh-skill", file: "references/x.md", content: "x" },
									],
								}),
							],
							{ stopReason: "toolUse" },
						);
					}
					if (request === 4) {
						return fauxAssistantMessage(
							[fauxToolCall("skill_read", { name: "notes", file: "references/old.md" })],
							{ stopReason: "toolUse" },
						);
					}
					if (request === 5) {
						return fauxAssistantMessage(
							[
								fauxToolCall("skill_change", {
									changes: [{ do: "remove-file", name: "notes", file: "references/old.md" }],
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
										{ do: "write-file", name: "notes", file: "references/new.md", content: "new body" },
									],
								}),
							],
							{ stopReason: "toolUse" },
						);
					}
					return fauxAssistantMessage([fauxText("Saved.")]);
				},
			},
			counter,
		);
		assert.equal((await world.harness.ask("go", context)).status, "done");
		await waitFor(
			() => counter.review,
			(count) => count >= 8,
			"the review finish",
		);
		await waitForReviewIdle(world, context);
		const notesSkill = world.standin.backend.profile("main").skills.get("notes")!;
		assert.equal(notesSkill.files.has("references/blocked.md"), false, "unread write-file was refused");
		assert.equal(notesSkill.files.has("references/old.md"), true, "a removal waits for a person");
		assert.equal(notesSkill.files.get("references/new.md"), "new body", "write-file after skill_read applied");
		const fresh = world.standin.backend.profile("main").skills.get("fresh-skill");
		assert.ok(fresh, "new skill was created");
		assert.equal(fresh.files.get("references/x.md"), "x", "its file was written in the same review");
		const rows = world.standin.store.listChanges(world.standin.thing);
		assert.equal(rows.length, 3, "only the allowed changes were recorded");
		assert.equal(rows.filter((row) => row.status === "waiting").length, 1, "the removal of the read file");
	});

	it("ReviewNote.summary is a fixed summary from the changes, not the model's text", async () => {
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
									],
								}),
							],
							{ stopReason: "toolUse" },
						);
					}
					if (request === 3) {
						return fauxAssistantMessage(
							[fauxToolCall("memory_add", { target: "memory", text: "MEMORY_SECRET_FOR_SUMMARY" })],
							{ stopReason: "toolUse" },
						);
					}
					return fauxAssistantMessage([
						fauxText("I saved MODEL_SECRET_FOR_SUMMARY and Write long notes. in the profile."),
					]);
				},
			},
			counter,
		);
		assert.equal((await world.harness.ask("go", context)).status, "done");
		const notes = await waitForNote(world, context);
		const summary = notes[0]!.summary;
		assert.equal(summary.includes("MODEL_SECRET_FOR_SUMMARY"), false, "model text is not in the summary");
		assert.equal(summary.includes("MEMORY_SECRET_FOR_SUMMARY"), false, "memory text is not in the summary");
		assert.equal(summary.includes("Write long notes."), false, "skill text is not in the summary");
		assert.match(summary, /notes/);
		assert.match(summary, /1 skill change/);
		assert.match(summary, /1 memory/);
	});
});

function rawFacts(world: ReviewWorld): string[] {
	return world.standin.backend.profile("main").facts;
}

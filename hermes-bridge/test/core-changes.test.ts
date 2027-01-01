// Checks through the Core on the in-memory backend: the saves/waits table, Undo, repeated keys, approval,
// history, prompt, recall, offer and the page data helpers.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { checkValue } from "@earendil-works/pi-roam/v1";
import { type Change, ProfileSkills, type Settings } from "../plugin/contract.ts";
import { type CallAnswer, type ChangeAnswer, type Core, keepChanges, recallSection } from "../plugin/core/index.ts";
import {
	type Backend,
	type Connection,
	failure,
	type Json,
	type Reason,
	type Result,
	type Target,
} from "../plugin/interface.ts";
import {
	andApproved,
	changeCall,
	direct,
	MemoryStore,
	makeCore,
	settingsOn,
	skillContent,
	workerCall,
} from "./core-testing.ts";
import { disableSkill, type MemoryBackend, memoryBackend, seedSkill } from "./memory-backend.ts";

const PLACE = "thing-1";

async function setup(settings: Settings = settingsOn()) {
	const backend = memoryBackend();
	const store = new MemoryStore();
	const core = makeCore(store, backend);
	store.saveSettings(PLACE, settings);
	return { backend, store, core };
}

function isSaved(
	answer: ChangeAnswer | CallAnswer,
): answer is { ok: true; kind: "saved"; id: string } | { ok: true; kind: "done"; value: Json } {
	return answer.ok === true && (answer.kind === "saved" || answer.kind === "done");
}

function changeCount(backend: MemoryBackend, profile: string, op: string): number {
	return backend.profile(profile).log.filter((entry) => entry === op).length;
}

async function memoryEntriesOf(backend: MemoryBackend, target: Target = "memory"): Promise<string[]> {
	const conn = await direct(backend, "main");
	const read = await conn.memory.read();
	await conn.close();
	if (!read.ok) throw new Error(`memory read failed: ${read.reason}`);
	return [...read.targets.find((item) => item.target === target)!.entries];
}

async function skillTextOf(backend: MemoryBackend, name: string): Promise<string> {
	const conn = await direct(backend, "main");
	const read = await conn.skills.read(name);
	await conn.close();
	if (!read.ok) throw new Error(`skill read failed: ${read.reason}`);
	return read.content;
}

type Faults = { readFailures: number; changeFailures: number; changeReason: Reason; changeApplies: boolean };

/** Wraps a memory backend so a test can fail the next memory reads or changes (and optionally apply a change first). */
function faultyBackend(inner: MemoryBackend): { backend: Backend; faults: Faults } {
	const faults: Faults = { readFailures: 0, changeFailures: 0, changeReason: "unavailable", changeApplies: false };
	const backend: Backend = {
		name: inner.name,
		async open(at) {
			const opened = await inner.open(at);
			if (!opened.ok) return opened;
			const base = opened.connection;
			const connection: Connection = {
				skills: base.skills,
				sessions: base.sessions,
				close: () => base.close(),
				memory: {
					async read() {
						if (faults.readFailures > 0) {
							faults.readFailures -= 1;
							return failure("unavailable", "test read failure");
						}
						return await base.memory.read();
					},
					async change(target, changes, origin) {
						if (faults.changeFailures > 0) {
							faults.changeFailures -= 1;
							if (faults.changeApplies) await base.memory.change(target, changes, origin);
							return failure(faults.changeReason, "test change failure");
						}
						return await base.memory.change(target, changes, origin);
					},
					recall: (query) => base.memory.recall(query),
					tools: () => base.memory.tools(),
					call: (name, args, origin) => base.memory.call(name, args, origin),
				},
			};
			return { ok: true, connection, info: opened.info };
		},
	};
	return { backend, faults };
}

/** Wraps a memory backend with session-scoped provider facts keyed by the conversation id given to `open`. */
function sessionBackend(inner: MemoryBackend): {
	backend: Backend;
	opens: string[];
	facts: Map<string, string[]>;
} {
	const opens: string[] = [];
	const facts = new Map<string, string[]>();
	const factsFor = (scope: string): string[] => {
		let list = facts.get(scope);
		if (list === undefined) {
			list = [];
			facts.set(scope, list);
		}
		return list;
	};
	const backend: Backend = {
		name: inner.name,
		async open(at) {
			opens.push(at.conversation);
			const opened = await inner.open(at);
			if (!opened.ok) return opened;
			const base = opened.connection;
			const list = factsFor(at.conversation);
			const connection: Connection = {
				skills: base.skills,
				sessions: base.sessions,
				close: () => base.close(),
				memory: {
					read: () => base.memory.read(),
					change: (target, changes, origin) => base.memory.change(target, changes, origin),
					recall: (query) => base.memory.recall(query),
					tools: () => base.memory.tools(),
					call: async (name, args, origin): Promise<Result<{ value: Json }>> => {
						const record =
							args !== null && typeof args === "object" && !Array.isArray(args)
								? (args as { [key: string]: Json })
								: {};
						if (name.endsWith("_remember")) {
							const text = typeof record.text === "string" ? record.text : "";
							if (text !== "" && !list.includes(text)) list.push(text);
							return { ok: true, value: { remembered: text } };
						}
						if (name.endsWith("_recall")) {
							const query = typeof record.query === "string" ? record.query.toLowerCase() : "";
							return {
								ok: true,
								value: { facts: list.filter((fact) => fact.toLowerCase().includes(query)) },
							};
						}
						return await base.memory.call(name, args, origin);
					},
				},
			};
			return { ok: true, connection, info: opened.info };
		},
	};
	return { backend, opens, facts };
}

/** Wraps a memory backend so its first memory.change waits on a gate (a slow change holding the per-thing queue). */
function heldChangeBackend(inner: MemoryBackend): {
	backend: Backend;
	entered: Promise<void>;
	release: () => void;
} {
	let markEntered!: () => void;
	const entered = new Promise<void>((resolve) => {
		markEntered = resolve;
	});
	let openGate!: () => void;
	const gate = new Promise<void>((resolve) => {
		openGate = resolve;
	});
	let held = false;
	const backend: Backend = {
		name: inner.name,
		async open(at) {
			const opened = await inner.open(at);
			if (!opened.ok) return opened;
			const base = opened.connection;
			const connection: Connection = {
				skills: base.skills,
				sessions: base.sessions,
				close: () => base.close(),
				memory: {
					read: () => base.memory.read(),
					recall: (query) => base.memory.recall(query),
					tools: () => base.memory.tools(),
					call: (name, args, origin) => base.memory.call(name, args, origin),
					change: async (target, changes, origin) => {
						if (!held) {
							held = true;
							const result = await base.memory.change(target, changes, origin);
							markEntered();
							await gate;
							return result;
						}
						return await base.memory.change(target, changes, origin);
					},
				},
			};
			return { ok: true, connection, info: opened.info };
		},
	};
	return { backend, entered, release: openGate };
}

describe("what saves and what waits, through the Core", () => {
	for (const mode of ["ask-first", "manual", "like-hermes"] as const) {
		it(`agent calls in ${mode}`, async () => {
			const settings = settingsOn({
				mode,
				skills: { choose: "listed", listed: [] },
			});
			const { core, store, backend } = await setup(settings);
			const connMain = await direct(backend, "main");

			// Memory file changes: waits in ask-first and manual, saves with Undo in like-hermes.
			const memory = await core.memoryChange(
				changeCall(PLACE, settings, "conv-m", "tc-m"),
				"memory",
				[{ do: "add", text: `fact in ${mode}` }],
				"agent",
			);
			assert.ok(memory.ok);
			if (mode === "like-hermes") {
				assert.equal(memory.ok && memory.kind, "saved");
				const row = store.changeById(memory.id);
				assert.equal(row?.status, "saved");
				assert.notEqual(row?.reverse, null);
				const read = await connMain.memory.read();
				assert.ok(read.ok && read.targets[0]!.entries.includes(`fact in ${mode}`));
			} else {
				assert.equal(memory.ok && memory.kind, "waiting");
				const row = store.changeById(memory.id);
				assert.equal(row?.status, "waiting");
				const before = await connMain.memory.read();
				assert.ok(before.ok && !before.targets[0]!.entries.includes(`fact in ${mode}`));
				const approved = await core.approve({ thing: PLACE, settings }, memory.id, "person-1");
				assert.equal((approved as { ok?: boolean }).ok, true);
				const after = await connMain.memory.read();
				assert.ok(after.ok && after.targets[0]!.entries.includes(`fact in ${mode}`));
			}

			// Skill changes: waits in ask-first and manual, saves in like-hermes.
			const skill = await core.skillChange(
				changeCall(PLACE, settings, "conv-s", "tc-s"),
				[{ do: "create", name: `skill-${mode}`, content: skillContent(`skill-${mode}`, "body") }],
				"agent",
			);
			assert.ok(skill.ok);
			if (mode === "like-hermes") assert.equal(skill.ok && skill.kind, "saved");
			else {
				assert.equal(skill.ok && skill.kind, "waiting");
				await core.approve({ thing: PLACE, settings }, skill.id, "person-1");
			}
			const list = await connMain.skills.list({ archived: false });
			assert.ok(list.ok && list.skills.some((item) => item.name === `skill-${mode}`));

			// Provider _recall: runs, not logged, in every mode.
			const rowsBeforeRecall = store.changes.size;
			const recall = await core.providerCall(
				changeCall(PLACE, settings, "conv-r", "tc-r"),
				"memory_recall",
				{ query: "anything" },
				"agent",
			);
			assert.ok(recall.ok && recall.kind === "done");
			assert.equal(store.changes.size, rowsBeforeRecall);

			// Any other provider tool: waits in ask-first and manual, runs logged with no Undo in like-hermes.
			const call = await core.providerCall(
				changeCall(PLACE, settings, "conv-p", "tc-p"),
				"memory_remember",
				{ text: `provider fact in ${mode}` },
				"agent",
			);
			assert.ok(call.ok);
			if (mode === "like-hermes") {
				assert.equal(call.kind, "done");
				const row = [...store.changes.values()].find((item) => item.part === "provider");
				assert.equal(row?.status, "saved");
				assert.equal(row?.reverse, null);
			} else {
				assert.equal(call.kind, "waiting");
				const row = store.changeById(call.id);
				assert.equal(row?.status, "waiting");
				assert.equal(row?.part, "provider");
				assert.equal(row?.reverse, null);
				assert.ok(!backend.profile("main").facts.includes(`provider fact in ${mode}`));
				const approved = await core.approve({ thing: PLACE, settings }, call.id, "person-1");
				assert.equal((approved as { ok?: boolean }).ok, true);
			}
			assert.ok(backend.profile("main").facts.includes(`provider fact in ${mode}`));
			await connMain.close();
		});
	}

	it("a review follows the table through the Core", async () => {
		for (const mode of ["ask-first", "manual", "like-hermes"] as const) {
			const like = mode === "like-hermes";
			const settings = settingsOn({ mode, skills: { choose: "listed", listed: [] } });
			const { core, backend, store } = await setup(settings);
			const conn = await direct(backend, "main");
			assert.ok((await conn.memory.change("memory", [{ do: "add", text: `review base ${mode}` }], "agent")).ok);

			const add = await core.memoryChange(
				changeCall(PLACE, settings, `conv-ra-${mode}`, "tc-ra"),
				"memory",
				[{ do: "add", text: `review add ${mode}` }],
				"review",
			);
			assert.ok(add.ok);
			if (like) assert.equal(add.kind, "saved");
			else {
				assert.equal(add.kind, "waiting");
				await core.approve({ thing: PLACE, settings }, add.id, "p1");
			}
			const readAfterAdd = await conn.memory.read();
			assert.ok(readAfterAdd.ok && readAfterAdd.targets[0]!.entries.includes(`review add ${mode}`));

			const patch = await core.memoryChange(
				changeCall(PLACE, settings, `conv-rp-${mode}`, "tc-rp"),
				"memory",
				[{ do: "patch", old: `review add ${mode}`, text: `review patched ${mode}` }],
				"review",
			);
			assert.ok(patch.ok && patch.kind === "waiting", `review memory patch in ${mode} must wait`);
			const remove = await core.memoryChange(
				changeCall(PLACE, settings, `conv-rm-${mode}`, "tc-rm"),
				"memory",
				[{ do: "remove", old: `review base ${mode}` }],
				"review",
			);
			assert.ok(remove.ok && remove.kind === "waiting", `review memory remove in ${mode} must wait`);

			const skill = await core.skillChange(
				changeCall(PLACE, settings, `conv-rs-${mode}`, "tc-rs"),
				[{ do: "create", name: `review-skill-${mode}`, content: skillContent(`review-skill-${mode}`, "body") }],
				"review",
			);
			assert.ok(skill.ok);
			if (like) assert.equal(skill.kind, "saved");
			else {
				assert.equal(skill.kind, "waiting");
				await core.approve({ thing: PLACE, settings }, skill.id, "p1");
			}

			const rowsBefore = store.changes.size;
			const recall = await core.providerCall(
				changeCall(PLACE, settings, `conv-rr-${mode}`, "tc-rr"),
				"memory_recall",
				{ query: "x" },
				"review",
			);
			assert.ok(recall.ok && recall.kind === "done");
			assert.equal(store.changes.size, rowsBefore);

			const remember = await core.providerCall(
				changeCall(PLACE, settings, `conv-rmb-${mode}`, "tc-rmb"),
				"memory_remember",
				{ text: `review fact ${mode}` },
				"review",
			);
			assert.ok(remember.ok);
			if (like) assert.equal(remember.kind, "done");
			else {
				assert.equal(remember.kind, "waiting");
				await core.approve({ thing: PLACE, settings }, remember.id, "p1");
			}
			assert.ok(backend.profile("main").facts.includes(`review fact ${mode}`));

			const other = await core.providerCall(
				changeCall(PLACE, settings, `conv-rot-${mode}`, "tc-rot"),
				"memory_forget",
				{ old: "nothing" },
				"review",
			);
			// In Like Hermes it runs (and fails: there is no such fact); elsewhere it waits.
			assert.equal(other.ok && other.kind === "waiting", !like, `review memory_forget in ${mode}`);
			await conn.close();
		}
	});
});

describe("review() and review adopt", () => {
	const MODEL = { provider: "provider-1", model: "model-1", thinking: "low" } as unknown as Settings["reviewModel"];

	it("reads fresh: skills (name, description, locked), memory entries, this conversation's changes, model, automatic, files", async () => {
		const settings = settingsOn({ mode: "like-hermes", reviewModel: MODEL, skills: { choose: "all", listed: [] } });
		const { core, backend } = await setup(settings);
		const conn = await direct(backend, "main");
		seedSkill(backend, "main", {
			name: "review-skill",
			content: skillContent("review-skill", "body", "Old description"),
		});
		assert.ok((await conn.memory.change("memory", [{ do: "add", text: "review memory entry" }], "agent")).ok);

		const call = workerCall(PLACE, settings, "conv-r");
		const prompt = await core.prompt(call, ["read"]);
		assert.ok(prompt.ok && prompt.text.includes("Old description"));

		// A skill and memory changed a moment ago: review() reads fresh, not from the prompt's cache.
		assert.ok(
			(
				await conn.skills.change(
					[{ do: "patch", name: "review-skill", old: "Old description", text: "New description" }],
					"agent",
				)
			).ok,
		);
		assert.ok((await conn.skills.mark("review-skill", "lock")).ok);
		assert.ok((await conn.memory.change("memory", [{ do: "add", text: "fresh review entry" }], "agent")).ok);

		const own = await core.memoryChange(
			changeCall(PLACE, settings, "conv-r", "tc-own"),
			"memory",
			[{ do: "add", text: "own conversation change" }],
			"agent",
		);
		assert.ok(own.ok && own.kind === "saved");
		const otherConv = await core.memoryChange(
			changeCall(PLACE, settings, "conv-other", "tc-other"),
			"memory",
			[{ do: "add", text: "other conversation change" }],
			"agent",
		);
		assert.ok(otherConv.ok && otherConv.kind === "saved");

		const review = await core.review(call);
		assert.ok(review.ok);
		if (!review.ok) return;
		assert.equal(review.automatic, true);
		assert.deepEqual(review.model, MODEL);
		assert.deepEqual(review.files, ["memory", "user"]);
		assert.equal(review.remember, null);
		assert.ok(review.text.includes("- review-skill (locked): New description"));
		assert.ok(!review.text.includes("Old description"));
		assert.ok(review.text.includes("fresh review entry"));
		assert.ok(review.text.includes("own conversation change"));
		assert.ok(review.text.includes(own.id));
		assert.ok(!review.text.includes(otherConv.id));

		const manual = await core.review({ ...call, settings: { ...settings, mode: "manual", reviewModel: null } });
		assert.ok(manual.ok);
		if (manual.ok) {
			assert.equal(manual.automatic, false);
			assert.equal(manual.model, null);
		}
		await conn.close();
	});

	it("gives remember only when the profile has no memory file, and only an allowed _remember tool", async () => {
		const inner = memoryBackend();
		const noFiles = {
			name: "memory",
			async open(at: Parameters<typeof inner.open>[0]) {
				const opened = await inner.open(at);
				if (!opened.ok) return opened;
				return {
					...opened,
					info: { ...opened.info, abilities: { ...opened.info.abilities, files: [] as Target[] } },
				};
			},
		};
		const store = new MemoryStore();
		const settings = settingsOn({ mode: "ask-first" });
		store.saveSettings(PLACE, settings);
		const core = makeCore(store, noFiles);
		const review = await core.review(workerCall(PLACE, settings, "c1"));
		assert.ok(review.ok);
		if (review.ok) {
			assert.deepEqual(review.files, []);
			assert.equal(review.remember, "memory_remember");
		}
		const narrowed = { ...settings, providerTools: ["memory_recall"] };
		const second = await core.review(workerCall(PLACE, narrowed, "c1"));
		assert.ok(second.ok);
		if (second.ok) assert.equal(second.remember, null);
		// Like Hermes, a review has no provider tool at all.
		const like = { ...settings, mode: "like-hermes" as const };
		store.saveSettings(PLACE, like);
		const third = await core.review(workerCall(PLACE, like, "c1"));
		assert.ok(third.ok && third.remember === null && third.recall === null);
	});

	it("adopts a review's created skill after a direct save, and not an agent's", async () => {
		const settings = settingsOn({ mode: "like-hermes", skills: { choose: "listed", listed: [] } });
		const { core, backend, store } = await setup(settings);
		const agentCreate = await core.skillChange(
			changeCall(PLACE, settings, "c1", "tc-a"),
			[{ do: "create", name: "agent-skill", content: skillContent("agent-skill", "body") }],
			"agent",
		);
		assert.ok(agentCreate.ok && agentCreate.kind === "saved");
		assert.equal(backend.profile("main").log.filter((entry) => entry === "skills.mark:adopt").length, 0);
		const reviewCreate = await core.skillChange(
			changeCall(PLACE, settings, "c2", "tc-r"),
			[{ do: "create", name: "review-made", content: skillContent("review-made", "body") }],
			"review",
		);
		assert.ok(reviewCreate.ok && reviewCreate.kind === "saved");
		assert.equal(backend.profile("main").log.filter((entry) => entry === "skills.mark:adopt").length, 1);
		assert.equal(store.changeById(reviewCreate.id)?.reason, null);
		assert.deepEqual(
			store
				.listCreated(PLACE)
				.map((entry) => entry.name)
				.sort(),
			["agent-skill", "review-made"],
		);
	});

	it("adopts a review's created skill after an approval too", async () => {
		const settings = settingsOn({ mode: "ask-first", skills: { choose: "listed", listed: [] } });
		const { core, backend } = await setup(settings);
		const create = await core.skillChange(
			changeCall(PLACE, settings, "c1", "tc-r"),
			[{ do: "create", name: "waiting-review-skill", content: skillContent("waiting-review-skill", "body") }],
			"review",
		);
		assert.ok(create.ok && create.kind === "waiting");
		assert.equal(backend.profile("main").log.filter((entry) => entry === "skills.mark:adopt").length, 0);
		assert.equal(((await core.approve({ thing: PLACE, settings }, create.id, "p1")) as { ok?: boolean }).ok, true);
		assert.equal(backend.profile("main").log.filter((entry) => entry === "skills.mark:adopt").length, 1);
	});

	it("leaves the created skill saved with the reason when adopt fails", async () => {
		const inner = memoryBackend();
		const failingAdopt = {
			name: "memory",
			async open(at: Parameters<typeof inner.open>[0]) {
				const opened = await inner.open(at);
				if (!opened.ok) return opened;
				const connection = opened.connection;
				return {
					...opened,
					connection: {
						...connection,
						skills: {
							...connection.skills,
							mark: (
								name: string,
								mark: "pin" | "unpin" | "lock" | "unlock" | "adopt" | "archive" | "restore",
							) =>
								mark === "adopt"
									? Promise.resolve({
											ok: false as const,
											reason: "refused" as const,
											message: "curator refused",
										})
									: connection.skills.mark(name, mark),
						},
					},
				};
			},
		};
		const store = new MemoryStore();
		const settings = settingsOn({ mode: "like-hermes", skills: { choose: "listed", listed: [] } });
		store.saveSettings(PLACE, settings);
		const core = makeCore(store, failingAdopt);
		const result = await core.skillChange(
			changeCall(PLACE, settings, "c1", "tc-r"),
			[{ do: "create", name: "unadopted-skill", content: skillContent("unadopted-skill", "body") }],
			"review",
		);
		assert.ok(result.ok && result.kind === "saved");
		if (!result.ok) return;
		const row = store.changeById(result.id);
		assert.equal(row?.status, "saved");
		assert.equal(row?.reason, "refused");
		assert.deepEqual(row?.result, { ok: true, kind: "saved", id: result.id });
		assert.deepEqual(store.listCreated(PLACE), [{ profile: "main", name: "unadopted-skill" }]);
		const conn = await direct(inner, "main");
		const list = await conn.skills.list({ archived: false });
		assert.ok(list.ok && list.skills.some((item) => item.name === "unadopted-skill"));
		await conn.close();
	});
});

describe("Undo", () => {
	it("restores add, patch, remove, create, write-file (new and replaced) and remove-file", async () => {
		const settings = settingsOn({ mode: "like-hermes", skills: { choose: "all", listed: [] } });
		const { core, backend, store } = await setup(settings);
		const conn = await direct(backend, "main");

		// Memory add, then its Undo twice (safe to repeat).
		const add = await core.memoryChange(
			changeCall(PLACE, settings, "c1", "t1"),
			"memory",
			[{ do: "add", text: "undo add fact" }],
			"agent",
		);
		assert.ok(add.ok && add.kind === "saved");
		const afterAdd = await conn.memory.read();
		assert.ok(afterAdd.ok && afterAdd.targets[0]!.entries.includes("undo add fact"));
		const changesBefore = changeCount(backend, "main", "memory.change");
		assert.ok((await core.undo({ thing: PLACE, settings }, add.id, "person-1")).ok);
		const afterUndoAdd = await conn.memory.read();
		assert.ok(afterUndoAdd.ok && !afterUndoAdd.targets[0]!.entries.includes("undo add fact"));
		const original = store.changeById(add.id);
		assert.equal(original?.status, "undone");
		assert.equal(original?.by, "person-1");
		const undoRow = store.changeByKey(`undo/${add.id}`);
		assert.ok(undoRow);
		assert.equal(undoRow!.origin, "person");
		assert.equal(undoRow!.status, "saved");
		assert.equal(undoRow!.part, "memory");
		assert.equal(changeCount(backend, "main", "memory.change"), changesBefore + 1);
		const again = await core.undo({ thing: PLACE, settings }, add.id, "person-1");
		assert.ok(again.ok);
		assert.equal(changeCount(backend, "main", "memory.change"), changesBefore + 1);
		assert.equal([...store.changes.values()].filter((change) => change.key === `undo/${add.id}`).length, 1);

		// Memory patch.
		assert.ok((await conn.memory.change("memory", [{ do: "add", text: "alpha one" }], "agent")).ok);
		const patch = await andApproved(
			core,
			PLACE,
			settings,
			core.memoryChange(
				changeCall(PLACE, settings, "c2", "t2"),
				"memory",
				[{ do: "patch", old: "alpha one", text: "omega one" }],
				"agent",
			),
		);
		assert.ok(patch.ok && patch.kind === "saved");
		assert.ok((await core.undo({ thing: PLACE, settings }, patch.id, "person-1")).ok);
		const afterPatchUndo = await conn.memory.read();
		assert.ok(afterPatchUndo.ok);
		if (afterPatchUndo.ok) {
			assert.ok(afterPatchUndo.targets[0]!.entries.includes("alpha one"));
			assert.ok(!afterPatchUndo.targets[0]!.entries.includes("omega one"));
		}

		// Memory remove.
		assert.ok((await conn.memory.change("memory", [{ do: "add", text: "remove me entry" }], "agent")).ok);
		const remove = await andApproved(
			core,
			PLACE,
			settings,
			core.memoryChange(
				changeCall(PLACE, settings, "c3", "t3"),
				"memory",
				[{ do: "remove", old: "remove me entry" }],
				"agent",
			),
		);
		assert.ok(remove.ok && remove.kind === "saved");
		const afterRemove = await conn.memory.read();
		assert.ok(afterRemove.ok && !afterRemove.targets[0]!.entries.includes("remove me entry"));
		assert.ok((await core.undo({ thing: PLACE, settings }, remove.id, "person-1")).ok);
		const afterRemoveUndo = await conn.memory.read();
		assert.ok(afterRemoveUndo.ok && afterRemoveUndo.targets[0]!.entries.includes("remove me entry"));

		// Skill create: Undo archives it and removes the created name.
		const create = await core.skillChange(
			changeCall(PLACE, settings, "c4", "t4"),
			[{ do: "create", name: "undo-create", content: skillContent("undo-create", "body") }],
			"agent",
		);
		assert.ok(create.ok && create.kind === "saved");
		assert.deepEqual(store.listCreated(PLACE), [{ profile: "main", name: "undo-create" }]);
		assert.ok((await core.undo({ thing: PLACE, settings }, create.id, "person-1")).ok);
		assert.deepEqual(store.listCreated(PLACE), []);
		const archived = await conn.skills.list({ archived: true });
		assert.ok(archived.ok && archived.skills.some((item) => item.name === "undo-create"));
		const createUndoRow = store.changeByKey(`undo/${create.id}`);
		assert.deepEqual(createUndoRow?.forward, { mark: "archive", name: "undo-create" });
		const createRead = await conn.skills.read("undo-create");
		assert.equal(createRead.ok, false);

		// write-file (new), then write-file (replaced), then remove-file.
		const skillName = "file-undo-skill";
		assert.ok(
			(
				await conn.skills.change(
					[{ do: "create", name: skillName, content: skillContent(skillName, "body") }],
					"agent",
				)
			).ok,
		);
		const writeNew = await core.skillChange(
			changeCall(PLACE, settings, "c5", "t5"),
			[{ do: "write-file", name: skillName, file: "references/new.md", content: "first content" }],
			"agent",
		);
		assert.ok(writeNew.ok && writeNew.kind === "saved");
		assert.equal(store.changeById(writeNew.id)?.folder, "/memory/main/skills/file-undo-skill");
		assert.ok((await core.undo({ thing: PLACE, settings }, writeNew.id, "person-1")).ok);
		const goneFile = await conn.skills.read(skillName, "references/new.md");
		assert.equal(goneFile.ok, false);
		if (!goneFile.ok) assert.equal(goneFile.reason, "not-found");
		const writeNewUndo = store.changeByKey(`undo/${writeNew.id}`);
		assert.deepEqual(writeNewUndo?.forward, {
			changes: [{ do: "remove-file", name: skillName, file: "references/new.md" }],
		});

		// Write the file again (new), then replace it, then undo the replacement.
		const writeFirst = await core.skillChange(
			changeCall(PLACE, settings, "c6", "t6"),
			[{ do: "write-file", name: skillName, file: "references/new.md", content: "version one" }],
			"agent",
		);
		assert.ok(writeFirst.ok && writeFirst.kind === "saved");
		const replace = await core.skillChange(
			changeCall(PLACE, settings, "c7", "t7"),
			[{ do: "write-file", name: skillName, file: "references/new.md", content: "version two" }],
			"agent",
		);
		assert.ok(replace.ok && replace.kind === "saved");
		assert.ok((await core.undo({ thing: PLACE, settings }, replace.id, "person-1")).ok);
		const restoredFile = await conn.skills.read(skillName, "references/new.md");
		assert.ok(restoredFile.ok && restoredFile.content === "version one");
		const replaceUndo = store.changeByKey(`undo/${replace.id}`);
		assert.deepEqual(replaceUndo?.forward, {
			changes: [{ do: "write-file", name: skillName, file: "references/new.md", content: "version one" }],
		});

		const removeFile = await andApproved(
			core,
			PLACE,
			settings,
			core.skillChange(
				changeCall(PLACE, settings, "c8", "t8"),
				[{ do: "remove-file", name: skillName, file: "references/new.md" }],
				"agent",
			),
		);
		assert.ok(removeFile.ok && removeFile.kind === "saved");
		const afterRemoveFile = await conn.skills.read(skillName, "references/new.md");
		assert.equal(afterRemoveFile.ok, false);
		assert.ok((await core.undo({ thing: PLACE, settings }, removeFile.id, "person-1")).ok);
		const backFile = await conn.skills.read(skillName, "references/new.md");
		assert.ok(backFile.ok && backFile.content === "version one");
		await conn.close();
	});

	it("fails with outdated and changes nothing when someone else changed the text", async () => {
		const settings = settingsOn({ mode: "like-hermes", skills: { choose: "all", listed: [] } });
		const { core, backend, store } = await setup(settings);
		const conn = await direct(backend, "main");

		// Memory patch changed again by someone else.
		assert.ok((await conn.memory.change("memory", [{ do: "add", text: "base one phrase" }], "agent")).ok);
		const patch = await andApproved(
			core,
			PLACE,
			settings,
			core.memoryChange(
				changeCall(PLACE, settings, "c1", "t1"),
				"memory",
				[{ do: "patch", old: "base one phrase", text: "base two phrase" }],
				"agent",
			),
		);
		assert.ok(patch.ok && patch.kind === "saved");
		assert.ok(
			(
				await conn.memory.change(
					"memory",
					[{ do: "patch", old: "base two phrase", text: "base three phrase" }],
					"agent",
				)
			).ok,
		);
		const failPatch = await core.undo({ thing: PLACE, settings }, patch.id, "person-1");
		assert.equal(failPatch.ok, false);
		if (!failPatch.ok) assert.equal(failPatch.reason, "outdated");
		const afterPatchFail = await conn.memory.read();
		assert.ok(afterPatchFail.ok);
		if (afterPatchFail.ok) assert.deepEqual(afterPatchFail.targets[0]!.entries, ["base three phrase"]);
		assert.equal(store.changeById(patch.id)?.status, "saved");
		const failedUndo = store.changeByKey(`undo/${patch.id}`);
		assert.equal(failedUndo?.status, "failed");
		assert.equal(failedUndo?.reason, "outdated");
		const countAfterFail = changeCount(backend, "main", "memory.change");
		const retryFail = await core.undo({ thing: PLACE, settings }, patch.id, "person-1");
		assert.equal(retryFail.ok, false);
		if (!retryFail.ok) assert.equal(retryFail.reason, "outdated");
		assert.equal(changeCount(backend, "main", "memory.change"), countAfterFail);

		// Skill write-file replaced, then changed again by someone else.
		assert.ok(
			(
				await conn.skills.change(
					[{ do: "create", name: "doc-skill", content: skillContent("doc-skill", "body") }],
					"agent",
				)
			).ok,
		);
		assert.ok(
			(
				await conn.skills.change(
					[{ do: "write-file", name: "doc-skill", file: "references/r.md", content: "v1" }],
					"agent",
				)
			).ok,
		);
		const write = await core.skillChange(
			changeCall(PLACE, settings, "c2", "t2"),
			[{ do: "write-file", name: "doc-skill", file: "references/r.md", content: "v2" }],
			"agent",
		);
		assert.ok(write.ok && write.kind === "saved");
		assert.ok(
			(
				await conn.skills.change(
					[{ do: "write-file", name: "doc-skill", file: "references/r.md", content: "v3" }],
					"agent",
				)
			).ok,
		);
		const failWrite = await core.undo({ thing: PLACE, settings }, write.id, "person-1");
		assert.equal(failWrite.ok, false);
		if (!failWrite.ok) assert.equal(failWrite.reason, "outdated");
		const stillV3 = await conn.skills.read("doc-skill", "references/r.md");
		assert.ok(stillV3.ok && stillV3.content === "v3");
		assert.equal(store.changeById(write.id)?.status, "saved");

		// Skill patch, then someone else changes the patched text.
		assert.ok(
			(
				await conn.skills.change(
					[{ do: "create", name: "patch-skill", content: skillContent("patch-skill", "line old") }],
					"agent",
				)
			).ok,
		);
		const skillPatch = await core.skillChange(
			changeCall(PLACE, settings, "c3", "t3"),
			[{ do: "patch", name: "patch-skill", old: "line old", text: "line new" }],
			"agent",
		);
		assert.ok(skillPatch.ok && skillPatch.kind === "saved");
		assert.ok(
			(
				await conn.skills.change(
					[{ do: "patch", name: "patch-skill", old: "line new", text: "line other" }],
					"agent",
				)
			).ok,
		);
		const failSkillPatch = await core.undo({ thing: PLACE, settings }, skillPatch.id, "person-1");
		assert.equal(failSkillPatch.ok, false);
		if (!failSkillPatch.ok) assert.equal(failSkillPatch.reason, "outdated");
		const stillOther = await conn.skills.read("patch-skill");
		assert.ok(stillOther.ok && stillOther.content.includes("line other"));
		await conn.close();
	});
});

describe("repeated key", () => {
	type RepeatCase = {
		name: string;
		op: string;
		seed: (backend: MemoryBackend) => void;
		run: (core: Core, call: ReturnType<typeof changeCall>) => Promise<ChangeAnswer | CallAnswer>;
		stopped: {
			before: { answer: "saved" | "uncertain"; calls: number };
			after: { answer: "saved" | "uncertain"; calls: number };
		};
		check: (backend: MemoryBackend, store: MemoryStore, calls: number) => Promise<void>;
	};
	const cases: RepeatCase[] = [
		{
			name: "memory add",
			op: "memory.change",
			seed: () => undefined,
			run: async (core, call) =>
				core.memoryChange(call, "memory", [{ do: "add", text: "repeat-add fact" }], "agent"),
			stopped: { before: { answer: "saved", calls: 1 }, after: { answer: "saved", calls: 1 } },
			check: async (backend, _store, calls) => {
				assert.equal(calls, 1);
				const entries = await memoryEntriesOf(backend);
				assert.deepEqual(
					entries.filter((entry) => entry === "repeat-add fact"),
					["repeat-add fact"],
				);
			},
		},
		{
			name: "provider _remember",
			op: "memory.call:memory_remember",
			seed: () => undefined,
			run: async (core, call) =>
				core.providerCall(call, "memory_remember", { text: "repeat-remember fact" }, "agent"),
			stopped: { before: { answer: "uncertain", calls: 0 }, after: { answer: "uncertain", calls: 1 } },
			check: async (backend, _store, calls) => {
				const facts = backend.profile("main").facts.filter((fact) => fact === "repeat-remember fact");
				assert.equal(facts.length, calls, "the fact exists exactly when the backend call ran");
			},
		},
		{
			name: "skill create",
			op: "skills.change",
			seed: () => undefined,
			run: async (core, call) =>
				core.skillChange(
					call,
					[{ do: "create", name: "repeat-create", content: skillContent("repeat-create", "body") }],
					"agent",
				),
			stopped: { before: { answer: "saved", calls: 1 }, after: { answer: "saved", calls: 1 } },
			check: async (backend, store, calls) => {
				assert.equal(calls, 1);
				const conn = await direct(backend, "main");
				const list = await conn.skills.list({ archived: false });
				await conn.close();
				assert.ok(list.ok);
				if (list.ok) assert.equal(list.skills.filter((skill) => skill.name === "repeat-create").length, 1);
				assert.deepEqual(store.listCreated(PLACE), [{ profile: "main", name: "repeat-create" }]);
			},
		},
		{
			name: "skill patch",
			op: "skills.change",
			seed: (backend) =>
				seedSkill(backend, "main", {
					name: "repeat-patch",
					content: skillContent("repeat-patch", "old line here"),
				}),
			run: async (core, call) =>
				core.skillChange(
					call,
					[{ do: "patch", name: "repeat-patch", old: "old line here", text: "new line here" }],
					"agent",
				),
			stopped: { before: { answer: "saved", calls: 1 }, after: { answer: "saved", calls: 1 } },
			check: async (backend, _store, calls) => {
				assert.equal(calls, 1);
				assert.equal(await skillTextOf(backend, "repeat-patch"), skillContent("repeat-patch", "new line here"));
			},
		},
		{
			name: "memory patch whose new text contains the old",
			op: "memory.change",
			seed: (backend) => backend.profile("main").memory.memory.push("repeat-overlap alpha"),
			run: async (core, call) =>
				core.memoryChange(call, "memory", [{ do: "patch", old: "alpha", text: "alpha beta" }], "agent"),
			stopped: { before: { answer: "saved", calls: 1 }, after: { answer: "saved", calls: 1 } },
			check: async (backend, _store, calls) => {
				assert.equal(calls, 1);
				assert.deepEqual(await memoryEntriesOf(backend), ["repeat-overlap alpha beta"]);
			},
		},
		{
			name: "skill patch whose new text contains the old",
			op: "skills.change",
			seed: (backend) =>
				seedSkill(backend, "main", {
					name: "repeat-overlap",
					content: skillContent("repeat-overlap", "old line here"),
				}),
			run: async (core, call) =>
				core.skillChange(
					call,
					[{ do: "patch", name: "repeat-overlap", old: "old line here", text: "old line here plus" }],
					"agent",
				),
			stopped: { before: { answer: "saved", calls: 1 }, after: { answer: "saved", calls: 1 } },
			check: async (backend, _store, calls) => {
				assert.equal(calls, 1);
				assert.equal(
					await skillTextOf(backend, "repeat-overlap"),
					skillContent("repeat-overlap", "old line here plus"),
				);
			},
		},
	];

	for (const entry of cases) {
		for (const stop of ["before the call", "after the call", "after the result"] as const) {
			it(`${entry.name}, stop ${stop}: always exactly one change`, async () => {
				const settings = settingsOn({ mode: "like-hermes", skills: { choose: "all", listed: [] } });
				const { core, backend, store } = await setup(settings);
				entry.seed(backend);
				const call = changeCall(PLACE, settings, "conv-repeat", "tc-repeat");
				const count = () => changeCount(backend, "main", entry.op);
				const base = count();

				if (stop === "after the result") {
					const first = await andApproved(core, PLACE, settings, entry.run(core, call));
					assert.ok(isSaved(first));
					assert.equal(count() - base, 1);
					const fresh = makeCore(store, backend);
					const second = await entry.run(fresh, call);
					assert.deepEqual(second, first, "the stored answer is given again");
					assert.equal(count() - base, 1);
					assert.equal(store.changes.size, 1);
					const row = [...store.changes.values()][0]!;
					assert.ok(row.result !== null, "the stored result is persisted");
					assert.deepEqual(row.result, first);
					await entry.check(backend, store, 1);
					return;
				}

				let thrown = false;
				store.interceptPut = (change: Change) => {
					if (thrown) return undefined;
					if (stop === "before the call" && change.status === "running") {
						thrown = true;
						return "after";
					}
					if (stop === "after the call" && change.status === "saved") {
						thrown = true;
						return "before";
					}
					return undefined;
				};
				const run = andApproved(core, PLACE, settings, entry.run(core, call));
				await assert.rejects(run, /stop (before|after) storing the change/);
				assert.ok(thrown);
				store.interceptPut = undefined;
				const row = [...store.changes.values()][0];
				assert.ok(row);
				assert.equal(row!.status, "running");
				assert.equal(store.changes.size, 1);
				assert.equal(count() - base, stop === "before the call" ? 0 : 1);

				const fresh = makeCore(store, backend);
				const second = await entry.run(fresh, call);
				const expected = stop === "before the call" ? entry.stopped.before : entry.stopped.after;
				assert.equal(count() - base, expected.calls, "the backend change ran exactly once");
				assert.equal(store.changes.size, 1, "exactly one change row");
				const finalRow = [...store.changes.values()][0]!;
				assert.equal(finalRow.key, "session-1/conv-repeat/tc-repeat");
				assert.ok(finalRow.result !== null, "the outcome is persisted");
				assert.deepEqual(finalRow.result, second);
				if (expected.answer === "saved") {
					assert.ok(isSaved(second), `second answer was ${JSON.stringify(second)}`);
					assert.equal(finalRow.status, "saved");
				} else {
					assert.equal(second.ok, false);
					if (!second.ok) assert.equal(second.reason, "uncertain");
					assert.equal(finalRow.status, "uncertain");
				}
				await entry.check(backend, store, expected.calls);
			});
		}
	}
});

describe("approval and rejection", () => {
	it("runs a waiting change once, also with two approvals at the same moment; rejecting never runs", async () => {
		const settings = settingsOn({ mode: "ask-first", skills: { choose: "all", listed: [] } });
		const { core, backend, store } = await setup(settings);
		const conn = await direct(backend, "main");

		const waiting = await core.memoryChange(
			changeCall(PLACE, settings, "c1", "t1"),
			"memory",
			[{ do: "add", text: "approve once fact" }],
			"agent",
		);
		assert.ok(waiting.ok && waiting.kind === "waiting");
		const [one, two] = await Promise.all([
			core.approve({ thing: PLACE, settings }, waiting.id, "p1"),
			core.approve({ thing: PLACE, settings }, waiting.id, "p2"),
		]);
		assert.equal((one as { ok?: boolean }).ok, true);
		assert.equal((two as { ok?: boolean }).ok, true);
		assert.equal(changeCount(backend, "main", "memory.change"), 1);
		const read = await conn.memory.read();
		assert.ok(read.ok);
		if (read.ok) assert.deepEqual(read.targets[0]!.entries, ["approve once fact"]);
		const third = await core.approve({ thing: PLACE, settings }, waiting.id, "p3");
		assert.equal((third as { ok?: boolean }).ok, true);
		assert.equal(changeCount(backend, "main", "memory.change"), 1);

		// Waiting changes survive a restart (a new Core over the same store and backend).
		const waiting2 = await core.memoryChange(
			changeCall(PLACE, settings, "c2", "t2"),
			"memory",
			[{ do: "add", text: "second fact" }],
			"agent",
		);
		assert.ok(waiting2.ok && waiting2.kind === "waiting");
		const restarted = makeCore(store, backend);
		const approved = await restarted.approve({ thing: PLACE, settings }, waiting2.id, "p1");
		assert.equal((approved as { ok?: boolean }).ok, true);

		const rejectedRow = await restarted.memoryChange(
			changeCall(PLACE, settings, "c3", "t3"),
			"memory",
			[{ do: "add", text: "rejected fact" }],
			"agent",
		);
		assert.ok(rejectedRow.ok && rejectedRow.kind === "waiting");
		const rejected = await restarted.reject({ thing: PLACE, settings }, rejectedRow.id, "p1");
		assert.ok(rejected.ok);
		const app = await restarted.approve({ thing: PLACE, settings }, rejectedRow.id, "p1");
		assert.equal((app as { ok?: boolean }).ok, false);
		assert.equal(store.changeById(rejectedRow.id)?.status, "rejected");
		const finalRead = await conn.memory.read();
		assert.ok(finalRead.ok);
		if (finalRead.ok) assert.ok(!finalRead.targets[0]!.entries.includes("rejected fact"));
		await conn.close();
	});

	it("answers outdated and changes nothing when the text changed since it started waiting", async () => {
		const settings = settingsOn({ mode: "ask-first", skills: { choose: "all", listed: [] } });
		const { core, backend, store } = await setup(settings);
		const conn = await direct(backend, "main");

		assert.ok((await conn.memory.change("memory", [{ do: "add", text: "wait-one text" }], "agent")).ok);
		const waitingPatch = await core.memoryChange(
			changeCall(PLACE, settings, "c1", "t1"),
			"memory",
			[{ do: "patch", old: "wait-one text", text: "wait-two text" }],
			"agent",
		);
		assert.ok(waitingPatch.ok && waitingPatch.kind === "waiting");
		assert.notEqual(store.changeById(waitingPatch.id)?.reverse, null);
		assert.ok(
			(
				await conn.memory.change(
					"memory",
					[{ do: "patch", old: "wait-one text", text: "wait-changed text" }],
					"agent",
				)
			).ok,
		);
		const failed = await core.approve({ thing: PLACE, settings }, waitingPatch.id, "p1");
		assert.equal((failed as { ok?: boolean }).ok, false);
		if ((failed as { ok?: boolean }).ok === false) {
			assert.equal((failed as { reason: string }).reason, "outdated");
		}
		const read = await conn.memory.read();
		assert.ok(read.ok);
		if (read.ok) assert.deepEqual(read.targets[0]!.entries, ["wait-changed text"]);
		assert.equal(store.changeById(waitingPatch.id)?.status, "failed");
		assert.equal(store.changeById(waitingPatch.id)?.reason, "outdated");

		// Skill write-file replaced: the file changed while waiting.
		assert.ok(
			(
				await conn.skills.change(
					[{ do: "create", name: "wait-skill", content: skillContent("wait-skill", "body") }],
					"agent",
				)
			).ok,
		);
		assert.ok(
			(
				await conn.skills.change(
					[{ do: "write-file", name: "wait-skill", file: "references/w.md", content: "w1" }],
					"agent",
				)
			).ok,
		);
		const waitingWrite = await core.skillChange(
			changeCall(PLACE, settings, "c2", "t2"),
			[{ do: "write-file", name: "wait-skill", file: "references/w.md", content: "w2" }],
			"agent",
		);
		assert.ok(waitingWrite.ok && waitingWrite.kind === "waiting");
		assert.ok(
			(
				await conn.skills.change(
					[{ do: "write-file", name: "wait-skill", file: "references/w.md", content: "w3" }],
					"agent",
				)
			).ok,
		);
		const failedWrite = await core.approve({ thing: PLACE, settings }, waitingWrite.id, "p1");
		assert.equal((failedWrite as { ok?: boolean }).ok, false);
		if ((failedWrite as { ok?: boolean }).ok === false) {
			assert.equal((failedWrite as { reason: string }).reason, "outdated");
		}
		const stillW3 = await conn.skills.read("wait-skill", "references/w.md");
		assert.ok(stillW3.ok && stillW3.content === "w3");
		assert.equal(store.changeById(waitingWrite.id)?.status, "failed");
		await conn.close();
	});
});

describe("history", () => {
	it("keeps every running and waiting change and the newest 500 finished ones, newest first", () => {
		const changes: Change[] = [];
		const base = Date.UTC(2026, 0, 1);
		for (let i = 0; i < 505; i++) {
			changes.push({
				id: `done-${i}`,
				key: `k/${i}`,
				thing: PLACE,
				conversation: "c",
				session: "s",
				at: new Date(base + i * 1000).toISOString(),
				origin: "agent",
				profile: "main",
				folder: null,
				part: "memory",
				forward: {},
				reverse: null,
				after: null,
				result: null,
				status: "saved",
				reason: null,
				by: null,
			});
		}
		changes.push({
			...changes[0]!,
			id: "old-running",
			key: "k/running",
			at: new Date(base - 5000).toISOString(),
			status: "running",
		});
		changes.push({
			...changes[0]!,
			id: "old-waiting",
			key: "k/waiting",
			at: new Date(base - 6000).toISOString(),
			status: "waiting",
		});
		const kept = keepChanges(changes);
		assert.equal(kept.filter((change) => change.status === "saved").length, 500);
		assert.equal(kept.length, 502);
		assert.ok(kept.some((change) => change.id === "old-running"));
		assert.ok(kept.some((change) => change.id === "old-waiting"));
		for (let i = 0; i < 5; i++) assert.ok(!kept.some((change) => change.id === `done-${i}`));
		assert.equal(kept[0]!.id, "done-504");
		for (let i = 1; i < kept.length; i++) {
			assert.ok(kept[i - 1]!.at >= kept[i]!.at, "kept changes are newest first");
		}
	});

	it("recentChanges applies the keep rule to the store's list", async () => {
		const { core, store } = await setup(settingsOn());
		for (let i = 0; i < 3; i++) {
			await store.putChange({
				id: `row-${i}`,
				key: `key-${i}`,
				thing: PLACE,
				conversation: "c",
				session: "s",
				at: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString(),
				origin: "agent",
				profile: "main",
				folder: null,
				part: "memory",
				forward: {},
				reverse: null,
				after: null,
				result: null,
				status: "saved",
				reason: null,
				by: null,
			});
		}
		const recent = await core.recentChanges(PLACE);
		assert.deepEqual(
			recent.map((change) => change.id),
			["row-2", "row-1", "row-0"],
		);
	});
});

describe("exact state snapshots (Change.after)", () => {
	it("records the exact after state and keeps a reverse only when it inverts it exactly", async () => {
		type Case = {
			name: string;
			seed: (backend: MemoryBackend) => void;
			run: (core: Core, call: ReturnType<typeof changeCall>) => Promise<ChangeAnswer>;
			op: string;
			after: Json;
			reverse: Json | null;
			state: (backend: MemoryBackend) => Promise<Json>;
			stateAfter: Json;
			restored: Json;
		};
		const memoryStateOf = async (backend: MemoryBackend): Promise<Json> => memoryEntriesOf(backend);
		const skillStateOf =
			(name: string) =>
			async (backend: MemoryBackend): Promise<Json> => ({
				name,
				files: { "SKILL.md": await skillTextOf(backend, name) },
			});
		const cases: Case[] = [
			{
				name: "memory patch whose reverse is ambiguous",
				seed: (backend) => backend.profile("main").memory.memory.push("x a x"),
				run: async (core, call) =>
					core.memoryChange(call, "memory", [{ do: "patch", old: "a", text: "x" }], "agent"),
				op: "memory.change",
				after: { target: "memory", entries: [{ before: "x a x", after: "x x x" }] },
				reverse: null,
				state: memoryStateOf,
				stateAfter: ["x x x"],
				restored: ["x x x"],
			},
			{
				name: "skill patch whose reverse is ambiguous",
				seed: (backend) =>
					seedSkill(backend, "main", {
						name: "snap-skill",
						content: skillContent("snap-skill", "x QQQ x"),
					}),
				run: async (core, call) =>
					core.skillChange(call, [{ do: "patch", name: "snap-skill", old: "QQQ", text: "x" }], "agent"),
				op: "skills.change",
				after: { name: "snap-skill", files: { "SKILL.md": skillContent("snap-skill", "x x x") } },
				reverse: null,
				state: skillStateOf("snap-skill"),
				stateAfter: { name: "snap-skill", files: { "SKILL.md": skillContent("snap-skill", "x x x") } },
				restored: { name: "snap-skill", files: { "SKILL.md": skillContent("snap-skill", "x x x") } },
			},
			{
				name: "memory patch whose new text contains the old",
				seed: (backend) => backend.profile("main").memory.memory.push("alpha"),
				run: async (core, call) =>
					core.memoryChange(call, "memory", [{ do: "patch", old: "alpha", text: "alpha beta" }], "agent"),
				op: "memory.change",
				after: { target: "memory", entries: [{ before: "alpha", after: "alpha beta" }] },
				reverse: { target: "memory", changes: [{ do: "patch", old: "alpha beta", text: "alpha" }] },
				state: memoryStateOf,
				stateAfter: ["alpha beta"],
				restored: ["alpha"],
			},
			{
				name: "skill patch whose new text contains the old",
				seed: (backend) =>
					seedSkill(backend, "main", {
						name: "snap-skill",
						content: skillContent("snap-skill", "alpha"),
					}),
				run: async (core, call) =>
					core.skillChange(call, [{ do: "patch", name: "snap-skill", old: "alpha", text: "alpha beta" }], "agent"),
				op: "skills.change",
				after: { name: "snap-skill", files: { "SKILL.md": skillContent("snap-skill", "alpha beta") } },
				reverse: { changes: [{ do: "patch", name: "snap-skill", old: "alpha beta", text: "alpha" }] },
				state: skillStateOf("snap-skill"),
				stateAfter: { name: "snap-skill", files: { "SKILL.md": skillContent("snap-skill", "alpha beta") } },
				restored: { name: "snap-skill", files: { "SKILL.md": skillContent("snap-skill", "alpha") } },
			},
		];
		for (const entry of cases) {
			const settings = settingsOn({ mode: "like-hermes", skills: { choose: "all", listed: [] } });
			const { core, backend, store } = await setup(settings);
			entry.seed(backend);
			const base = changeCount(backend, "main", entry.op);
			const asked = entry.run(core, changeCall(PLACE, settings, "conv-snap", "tc-snap"));
			const saved = await andApproved(core, PLACE, settings, asked);
			assert.ok(saved.ok && saved.kind === "saved", entry.name);
			const row = store.changeById(saved.id);
			assert.equal(row?.status, "saved", entry.name);
			assert.deepEqual(row?.after, entry.after, entry.name);
			assert.deepEqual(row?.reverse, entry.reverse, entry.name);
			assert.deepEqual(row?.result, saved, entry.name);
			assert.equal(changeCount(backend, "main", entry.op) - base, 1, entry.name);
			assert.deepEqual(await entry.state(backend), entry.stateAfter, entry.name);
			const undone = await core.undo({ thing: PLACE, settings }, saved.id, "p1");
			if (entry.reverse === null) {
				assert.equal(undone.ok, false, entry.name);
				if (!undone.ok) assert.equal(undone.reason, "unsupported", entry.name);
				assert.equal(store.changeByKey(`undo/${saved.id}`), undefined, entry.name);
				assert.equal(changeCount(backend, "main", entry.op) - base, 1, entry.name);
			} else {
				assert.ok(undone.ok, entry.name);
				assert.equal(changeCount(backend, "main", entry.op) - base, 2, entry.name);
				assert.equal(store.changeById(saved.id)?.status, "undone", entry.name);
			}
			assert.deepEqual(await entry.state(backend), entry.restored, entry.name);
		}
	});

	it("approval checks only the touched text: unrelated edits pass, changed touched text is outdated", async () => {
		type Case = {
			name: string;
			seed: (conn: Connection) => Promise<void>;
			waiting: (core: Core, call: ReturnType<typeof changeCall>) => Promise<ChangeAnswer>;
			intervene: (conn: Connection) => Promise<void>;
			state: (conn: Connection) => Promise<Json>;
			expected: "saved" | "outdated";
			edited: Json;
			op: string;
			approvalCalls: number;
		};
		const cases: Case[] = [
			{
				name: "memory patch: the touched entry itself changed",
				seed: async (conn) => {
					assert.ok(
						(await conn.memory.change("memory", [{ do: "add", text: "keep original | change target" }], "agent"))
							.ok,
					);
				},
				waiting: async (core, call) =>
					core.memoryChange(
						call,
						"memory",
						[{ do: "patch", old: "change target", text: "change target edited" }],
						"agent",
					),
				intervene: async (conn) => {
					assert.ok(
						(
							await conn.memory.change(
								"memory",
								[{ do: "patch", old: "keep original", text: "keep edited" }],
								"agent",
							)
						).ok,
					);
				},
				state: async (conn) => {
					const read = await conn.memory.read();
					assert.ok(read.ok);
					return read.ok ? read.targets[0]!.entries : [];
				},
				expected: "outdated",
				edited: ["keep edited | change target"],
				op: "memory.change",
				approvalCalls: 0,
			},
			{
				name: "memory patch: only another entry changed",
				seed: async (conn) => {
					assert.ok(
						(
							await conn.memory.change(
								"memory",
								[
									{ do: "add", text: "target entry" },
									{ do: "add", text: "other entry" },
								],
								"agent",
							)
						).ok,
					);
				},
				waiting: async (core, call) =>
					core.memoryChange(
						call,
						"memory",
						[{ do: "patch", old: "target entry", text: "target entry edited" }],
						"agent",
					),
				intervene: async (conn) => {
					assert.ok(
						(
							await conn.memory.change(
								"memory",
								[{ do: "patch", old: "other entry", text: "other edited" }],
								"agent",
							)
						).ok,
					);
				},
				state: async (conn) => {
					const read = await conn.memory.read();
					assert.ok(read.ok);
					return read.ok ? read.targets[0]!.entries : [];
				},
				expected: "saved",
				edited: ["target entry edited", "other edited"],
				op: "memory.change",
				approvalCalls: 1,
			},
			{
				name: "memory add: another entry added while waiting",
				seed: async () => undefined,
				waiting: async (core, call) =>
					core.memoryChange(call, "memory", [{ do: "add", text: "approved addition" }], "agent"),
				intervene: async (conn) => {
					assert.ok(
						(await conn.memory.change("memory", [{ do: "add", text: "someone else addition" }], "agent")).ok,
					);
				},
				state: async (conn) => {
					const read = await conn.memory.read();
					assert.ok(read.ok);
					return read.ok ? read.targets[0]!.entries : [];
				},
				expected: "saved",
				edited: ["someone else addition", "approved addition"],
				op: "memory.change",
				approvalCalls: 1,
			},
			{
				name: "skill patch: another line of SKILL.md changed",
				seed: async (conn) => {
					assert.ok(
						(
							await conn.skills.change(
								[
									{
										do: "create",
										name: "approve-skill",
										content: skillContent("approve-skill", "keep original\nchange target"),
									},
								],
								"agent",
							)
						).ok,
					);
				},
				waiting: async (core, call) =>
					core.skillChange(
						call,
						[{ do: "patch", name: "approve-skill", old: "change target", text: "change target edited" }],
						"agent",
					),
				intervene: async (conn) => {
					assert.ok(
						(
							await conn.skills.change(
								[{ do: "patch", name: "approve-skill", old: "keep original", text: "keep edited" }],
								"agent",
							)
						).ok,
					);
				},
				state: async (conn) => {
					const read = await conn.skills.read("approve-skill");
					assert.ok(read.ok);
					return read.ok ? read.content : "";
				},
				expected: "saved",
				edited: skillContent("approve-skill", "keep edited\nchange target edited"),
				op: "skills.change",
				approvalCalls: 1,
			},
			{
				name: "skill patch: the old text now occurs twice",
				seed: async (conn) => {
					assert.ok(
						(
							await conn.skills.change(
								[
									{
										do: "create",
										name: "approve-skill",
										content: skillContent("approve-skill", "change target"),
									},
								],
								"agent",
							)
						).ok,
					);
				},
				waiting: async (core, call) =>
					core.skillChange(
						call,
						[{ do: "patch", name: "approve-skill", old: "change target", text: "change target edited" }],
						"agent",
					),
				intervene: async (conn) => {
					assert.ok(
						(
							await conn.skills.change(
								[
									{
										do: "patch",
										name: "approve-skill",
										old: "\nchange target\n",
										text: "\nchange target\nchange target\n",
									},
								],
								"agent",
							)
						).ok,
					);
				},
				state: async (conn) => {
					const read = await conn.skills.read("approve-skill");
					assert.ok(read.ok);
					return read.ok ? read.content : "";
				},
				expected: "outdated",
				edited: skillContent("approve-skill", "change target\nchange target"),
				op: "skills.change",
				approvalCalls: 0,
			},
		];
		for (const entry of cases) {
			const settings = settingsOn({ mode: "ask-first", skills: { choose: "all", listed: [] } });
			const { core, backend, store } = await setup(settings);
			const seedConn = await direct(backend, "main");
			await entry.seed(seedConn);
			await seedConn.close();
			const base = changeCount(backend, "main", entry.op);
			const waiting = await entry.waiting(core, changeCall(PLACE, settings, "conv-wait", "tc-wait"));
			assert.ok(waiting.ok && waiting.kind === "waiting", entry.name);
			const row = store.changeById(waiting.id);
			assert.notEqual(row?.after, null, entry.name);
			const conn = await direct(backend, "main");
			await entry.intervene(conn);
			const beforeApproval = changeCount(backend, "main", entry.op) - base;
			assert.equal(beforeApproval, 1, entry.name);
			const approved = (await core.approve({ thing: PLACE, settings }, waiting.id, "p1")) as {
				ok?: boolean;
				kind?: string;
				reason?: string;
				id?: string;
			};
			const finalRow = store.changeById(waiting.id);
			assert.equal(changeCount(backend, "main", entry.op) - base - beforeApproval, entry.approvalCalls, entry.name);
			assert.deepEqual(await entry.state(conn), entry.edited, entry.name);
			assert.deepEqual(finalRow?.result, approved, entry.name);
			if (entry.expected === "outdated") {
				assert.equal(approved.ok, false, entry.name);
				assert.equal(approved.reason, "outdated", entry.name);
				assert.equal(finalRow?.status, "failed", entry.name);
			} else {
				assert.equal(approved.ok, true, entry.name);
				assert.equal(finalRow?.status, "saved", entry.name);
			}
			await conn.close();
		}
	});

	it("undo of a created skill is outdated once the skill was edited, and leaves it active", async () => {
		const settings = settingsOn({ mode: "like-hermes", skills: { choose: "all", listed: [] } });
		const { core, backend, store } = await setup(settings);
		const created = await core.skillChange(
			changeCall(PLACE, settings, "conv-edit", "tc-edit"),
			[{ do: "create", name: "edited-create", content: skillContent("edited-create", "body") }],
			"agent",
		);
		assert.ok(created.ok && created.kind === "saved");
		const conn = await direct(backend, "main");
		assert.ok(
			(
				await conn.skills.change(
					[{ do: "patch", name: "edited-create", old: "body", text: "changed body" }],
					"agent",
				)
			).ok,
		);
		const undo = await core.undo({ thing: PLACE, settings }, created.id, "p1");
		assert.equal(undo.ok, false);
		if (!undo.ok) assert.equal(undo.reason, "outdated");
		const active = await conn.skills.list({ archived: false });
		assert.ok(active.ok && active.skills.some((skill) => skill.name === "edited-create" && skill.state === "active"));
		const archived = await conn.skills.list({ archived: true });
		assert.ok(archived.ok && !archived.skills.some((skill) => skill.name === "edited-create"));
		assert.deepEqual(store.listCreated(PLACE), [{ profile: "main", name: "edited-create" }]);
		assert.equal(store.changeById(created.id)?.status, "saved");
		const undoRow = store.changeByKey(`undo/${created.id}`);
		assert.equal(undoRow?.status, "failed");
		assert.equal(undoRow?.reason, "outdated");
		assert.equal(changeCount(backend, "main", "skills.mark:archive"), 0);
		await conn.close();
	});
});

describe("approval re-plans against fresh state", () => {
	it("a waiting memory add approved after the text already exists becomes a no-op with no Undo", async () => {
		const scenarios = [
			{ name: "Hermes added the text", second: false },
			{ name: "an identical waiting add was approved first", second: true },
		];
		for (const entry of scenarios) {
			const settings = settingsOn({ mode: "ask-first", skills: { choose: "all", listed: [] } });
			const { core, backend, store } = await setup(settings);
			const first = await core.memoryChange(
				changeCall(PLACE, settings, "conv-add", "tc-first"),
				"memory",
				[{ do: "add", text: "same live fact" }],
				"agent",
			);
			assert.ok(first.ok && first.kind === "waiting");
			let target = first;
			if (entry.second) {
				const second = await core.memoryChange(
					changeCall(PLACE, settings, "conv-add", "tc-second"),
					"memory",
					[{ do: "add", text: "same live fact" }],
					"agent",
				);
				assert.ok(second.ok && second.kind === "waiting");
				assert.equal(
					((await core.approve({ thing: PLACE, settings }, first.id, "p1")) as { ok?: boolean }).ok,
					true,
				);
				target = second;
			} else {
				const conn = await direct(backend, "main");
				assert.ok((await conn.memory.change("memory", [{ do: "add", text: "same live fact" }], "agent")).ok);
				await conn.close();
			}
			const callsBefore = changeCount(backend, "main", "memory.change");
			const approved = (await core.approve({ thing: PLACE, settings }, target.id, "p1")) as {
				ok?: boolean;
				kind?: string;
				id?: string;
			};
			assert.equal(approved.ok, true, entry.name);
			assert.equal(changeCount(backend, "main", "memory.change"), callsBefore, `${entry.name}: no backend call`);
			const row = store.changeById(target.id);
			assert.equal(row?.status, "saved", entry.name);
			assert.equal(row?.reverse, null, `${entry.name}: no Undo for a no-op`);
			assert.deepEqual(row?.after, { target: "memory", entries: [] }, entry.name);
			assert.deepEqual(row?.result, approved, entry.name);
			assert.deepEqual(await memoryEntriesOf(backend), ["same live fact"], entry.name);
			const undo = await core.undo({ thing: PLACE, settings }, target.id, "p1");
			assert.equal(undo.ok, false, entry.name);
			if (!undo.ok) assert.equal(undo.reason, "unsupported", entry.name);
			assert.equal(store.changeByKey(`undo/${target.id}`), undefined, entry.name);
			assert.deepEqual(await memoryEntriesOf(backend), ["same live fact"], entry.name);
		}
	});

	it("re-planning on approval stores the fresh reverse and after when the state changed since proposal", async () => {
		const settings = settingsOn({ mode: "ask-first", skills: { choose: "all", listed: [] } });
		const { core, backend, store } = await setup(settings);
		backend.profile("main").memory.memory.push("fact that may vanish");
		const waiting = await core.memoryChange(
			changeCall(PLACE, settings, "conv-add", "tc-replan"),
			"memory",
			[{ do: "add", text: "fact that may vanish" }],
			"agent",
		);
		assert.ok(waiting.ok && waiting.kind === "waiting");
		assert.equal(store.changeById(waiting.id)?.reverse, null);
		const conn = await direct(backend, "main");
		assert.ok((await conn.memory.change("memory", [{ do: "remove", old: "fact that may vanish" }], "agent")).ok);
		await conn.close();
		const callsBefore = changeCount(backend, "main", "memory.change");
		const approved = (await core.approve({ thing: PLACE, settings }, waiting.id, "p1")) as { ok?: boolean };
		assert.equal(approved.ok, true);
		assert.equal(changeCount(backend, "main", "memory.change"), callsBefore + 1);
		const row = store.changeById(waiting.id);
		assert.equal(row?.status, "saved");
		assert.notEqual(row?.reverse, null);
		assert.deepEqual(row?.after, { target: "memory", entries: [{ before: null, after: "fact that may vanish" }] });
		assert.deepEqual(await memoryEntriesOf(backend), ["fact that may vanish"]);
		assert.ok((await core.undo({ thing: PLACE, settings }, waiting.id, "p1")).ok);
		assert.deepEqual(await memoryEntriesOf(backend), []);
	});

	it("skill create and write-file already there at approval are outdated, never archived or removed", async () => {
		type Case = {
			name: string;
			prepare: (core: Core, settings: Settings, backend: MemoryBackend) => Promise<{ id: string }>;
			intervene: (backend: MemoryBackend) => Promise<void>;
			check: (backend: MemoryBackend) => Promise<void>;
		};
		const cases: Case[] = [
			{
				name: "skill create after Hermes created the skill",
				prepare: async (core, settings) => {
					const waiting = await core.skillChange(
						changeCall(PLACE, settings, "conv-skill", "tc-create"),
						[{ do: "create", name: "already-created", content: skillContent("already-created", "body") }],
						"agent",
					);
					assert.ok(waiting.ok && waiting.kind === "waiting");
					return { id: waiting.id };
				},
				intervene: async (backend) => {
					const conn = await direct(backend, "main");
					assert.ok(
						(
							await conn.skills.change(
								[{ do: "create", name: "already-created", content: skillContent("already-created", "body") }],
								"agent",
							)
						).ok,
					);
					await conn.close();
				},
				check: async (backend) => {
					const conn = await direct(backend, "main");
					const active = await conn.skills.list({ archived: false });
					const archived = await conn.skills.list({ archived: true });
					await conn.close();
					assert.ok(active.ok && active.skills.some((skill) => skill.name === "already-created"));
					assert.ok(archived.ok && !archived.skills.some((skill) => skill.name === "already-created"));
					assert.equal(changeCount(backend, "main", "skills.mark:archive"), 0);
				},
			},
			{
				name: "skill create after an identical waiting create was approved first",
				prepare: async (core, settings) => {
					const waiting = await core.skillChange(
						changeCall(PLACE, settings, "conv-skill", "tc-create-two"),
						[{ do: "create", name: "already-created", content: skillContent("already-created", "body") }],
						"agent",
					);
					assert.ok(waiting.ok && waiting.kind === "waiting");
					const first = await core.skillChange(
						changeCall(PLACE, settings, "conv-skill", "tc-create-one"),
						[{ do: "create", name: "already-created", content: skillContent("already-created", "body") }],
						"agent",
					);
					assert.ok(first.ok && first.kind === "waiting");
					assert.equal(
						((await core.approve({ thing: PLACE, settings }, first.id, "p1")) as { ok?: boolean }).ok,
						true,
					);
					return { id: waiting.id };
				},
				intervene: async () => undefined,
				check: async (backend) => {
					const conn = await direct(backend, "main");
					const active = await conn.skills.list({ archived: false });
					const archived = await conn.skills.list({ archived: true });
					await conn.close();
					assert.ok(active.ok && active.skills.some((skill) => skill.name === "already-created"));
					assert.ok(archived.ok && !archived.skills.some((skill) => skill.name === "already-created"));
					assert.equal(changeCount(backend, "main", "skills.mark:archive"), 0);
				},
			},
			{
				name: "skill write-file after Hermes wrote the same content",
				prepare: async (core, settings, backend) => {
					seedSkill(backend, "main", {
						name: "already-file",
						content: skillContent("already-file", "body"),
					});
					const waiting = await core.skillChange(
						changeCall(PLACE, settings, "conv-skill", "tc-write"),
						[
							{
								do: "write-file",
								name: "already-file",
								file: "references/new.md",
								content: "same content",
							},
						],
						"agent",
					);
					assert.ok(waiting.ok && waiting.kind === "waiting");
					return { id: waiting.id };
				},
				intervene: async (backend) => {
					const conn = await direct(backend, "main");
					assert.ok(
						(
							await conn.skills.change(
								[
									{
										do: "write-file",
										name: "already-file",
										file: "references/new.md",
										content: "same content",
									},
								],
								"agent",
							)
						).ok,
					);
					await conn.close();
				},
				check: async (backend) => {
					const conn = await direct(backend, "main");
					const file = await conn.skills.read("already-file", "references/new.md");
					await conn.close();
					assert.ok(file.ok && file.content === "same content");
				},
			},
		];
		for (const entry of cases) {
			const settings = settingsOn({ mode: "ask-first", skills: { choose: "all", listed: [] } });
			const { core, backend, store } = await setup(settings);
			const { id } = await entry.prepare(core, settings, backend);
			await entry.intervene(backend);
			const opsBefore = changeCount(backend, "main", "skills.change");
			const approved = (await core.approve({ thing: PLACE, settings }, id, "p1")) as {
				ok?: boolean;
				reason?: string;
			};
			assert.equal(approved.ok, false, entry.name);
			if (approved.ok === false) assert.equal(approved.reason, "outdated", entry.name);
			assert.equal(changeCount(backend, "main", "skills.change"), opsBefore, entry.name);
			assert.equal(store.changeById(id)?.status, "failed", entry.name);
			assert.equal(store.changeById(id)?.reason, "outdated", entry.name);
			await entry.check(backend);
			const undo = await core.undo({ thing: PLACE, settings }, id, "p1");
			assert.equal(undo.ok, false, entry.name);
			await entry.check(backend);
		}
	});
});

describe("touched-text snapshots in shared live state", () => {
	it("two waiting memory adds can be approved one after the other", async () => {
		const settings = settingsOn({ mode: "ask-first", skills: { choose: "all", listed: [] } });
		const { core, backend, store } = await setup(settings);
		const first = await core.memoryChange(
			changeCall(PLACE, settings, "conv-adds", "tc-a"),
			"memory",
			[{ do: "add", text: "first waiting fact" }],
			"agent",
		);
		const second = await core.memoryChange(
			changeCall(PLACE, settings, "conv-adds", "tc-b"),
			"memory",
			[{ do: "add", text: "second waiting fact" }],
			"agent",
		);
		assert.ok(first.ok && first.kind === "waiting" && second.ok && second.kind === "waiting");
		assert.equal(((await core.approve({ thing: PLACE, settings }, first.id, "p1")) as { ok?: boolean }).ok, true);
		assert.equal(((await core.approve({ thing: PLACE, settings }, second.id, "p1")) as { ok?: boolean }).ok, true);
		assert.equal(store.changeById(second.id)?.status, "saved");
		assert.deepEqual(await memoryEntriesOf(backend), ["first waiting fact", "second waiting fact"]);
		assert.equal(changeCount(backend, "main", "memory.change"), 2);
	});

	it("two waiting skill patches on different lines can be approved one after the other", async () => {
		const settings = settingsOn({ mode: "ask-first", skills: { choose: "all", listed: [] } });
		const { core, backend, store } = await setup(settings);
		seedSkill(backend, "main", {
			name: "two-patches",
			content: skillContent("two-patches", "line one\nline two"),
		});
		const first = await core.skillChange(
			changeCall(PLACE, settings, "conv-two", "tc-one"),
			[{ do: "patch", name: "two-patches", old: "line one", text: "line ONE" }],
			"agent",
		);
		const second = await core.skillChange(
			changeCall(PLACE, settings, "conv-two", "tc-two"),
			[{ do: "patch", name: "two-patches", old: "line two", text: "line TWO" }],
			"agent",
		);
		assert.ok(first.ok && first.kind === "waiting" && second.ok && second.kind === "waiting");
		assert.equal(((await core.approve({ thing: PLACE, settings }, first.id, "p1")) as { ok?: boolean }).ok, true);
		assert.equal(((await core.approve({ thing: PLACE, settings }, second.id, "p1")) as { ok?: boolean }).ok, true);
		assert.equal(store.changeById(second.id)?.status, "saved");
		assert.equal(await skillTextOf(backend, "two-patches"), skillContent("two-patches", "line ONE\nline TWO"));
		assert.equal(changeCount(backend, "main", "skills.change"), 2);
	});

	it("memory approval and Undo ignore Hermes-style writes to other entries", async () => {
		const settings = settingsOn({ mode: "ask-first", skills: { choose: "all", listed: [] } });
		const { core, backend } = await setup(settings);
		const conn = await direct(backend, "main");
		assert.ok(
			(
				await conn.memory.change(
					"memory",
					[
						{ do: "add", text: "base entry" },
						{ do: "add", text: "other entry" },
					],
					"agent",
				)
			).ok,
		);
		// Between proposal and approval, Hermes writes another entry.
		const patch = await core.memoryChange(
			changeCall(PLACE, settings, "conv-live-m", "tc-patch"),
			"memory",
			[{ do: "patch", old: "base entry", text: "base entry edited" }],
			"agent",
		);
		assert.ok(patch.ok && patch.kind === "waiting");
		assert.ok((await conn.memory.change("memory", [{ do: "add", text: "hermes live one" }], "agent")).ok);
		assert.equal(((await core.approve({ thing: PLACE, settings }, patch.id, "p1")) as { ok?: boolean }).ok, true);
		assert.equal((await memoryEntriesOf(backend)).includes("base entry edited"), true);
		// Between save and Undo, Hermes writes another entry.
		assert.ok((await conn.memory.change("memory", [{ do: "add", text: "hermes live two" }], "agent")).ok);
		assert.ok((await core.undo({ thing: PLACE, settings }, patch.id, "p1")).ok);
		assert.deepEqual(await memoryEntriesOf(backend), [
			"base entry",
			"other entry",
			"hermes live one",
			"hermes live two",
		]);

		// Remove, with a write before approval and another before Undo.
		const remove = await core.memoryChange(
			changeCall(PLACE, settings, "conv-live-m", "tc-remove"),
			"memory",
			[{ do: "remove", old: "other entry" }],
			"agent",
		);
		assert.ok(remove.ok && remove.kind === "waiting");
		assert.ok((await conn.memory.change("memory", [{ do: "add", text: "hermes live three" }], "agent")).ok);
		assert.equal(((await core.approve({ thing: PLACE, settings }, remove.id, "p1")) as { ok?: boolean }).ok, true);
		assert.equal((await memoryEntriesOf(backend)).includes("other entry"), false);
		assert.ok((await conn.memory.change("memory", [{ do: "add", text: "hermes live four" }], "agent")).ok);
		assert.ok((await core.undo({ thing: PLACE, settings }, remove.id, "p1")).ok);
		const restored = await memoryEntriesOf(backend);
		assert.equal(restored.includes("other entry"), true);
		assert.equal(restored.includes("hermes live three"), true);
		assert.equal(restored.includes("hermes live four"), true);

		// Add approval and Undo with unrelated entries arriving in between.
		const add = await core.memoryChange(
			changeCall(PLACE, settings, "conv-live-m", "tc-add"),
			"memory",
			[{ do: "add", text: "added entry" }],
			"agent",
		);
		assert.ok(add.ok && add.kind === "waiting");
		assert.ok((await conn.memory.change("memory", [{ do: "add", text: "hermes live five" }], "agent")).ok);
		assert.equal(((await core.approve({ thing: PLACE, settings }, add.id, "p1")) as { ok?: boolean }).ok, true);
		assert.ok((await conn.memory.change("memory", [{ do: "add", text: "hermes live six" }], "agent")).ok);
		assert.ok((await core.undo({ thing: PLACE, settings }, add.id, "p1")).ok);
		const finalEntries = await memoryEntriesOf(backend);
		assert.equal(finalEntries.includes("added entry"), false);
		assert.equal(finalEntries.includes("hermes live five"), true);
		assert.equal(finalEntries.includes("hermes live six"), true);
		await conn.close();
	});

	it("skill patch approval and Undo ignore Hermes-style edits to other lines", async () => {
		const settings = settingsOn({ mode: "ask-first", skills: { choose: "all", listed: [] } });
		const { core, backend } = await setup(settings);
		seedSkill(backend, "main", {
			name: "live-skill",
			content: skillContent("live-skill", "line one\nline two"),
		});
		const conn = await direct(backend, "main");
		const waiting = await core.skillChange(
			changeCall(PLACE, settings, "conv-live-s", "tc-patch"),
			[{ do: "patch", name: "live-skill", old: "line two", text: "line two edited" }],
			"agent",
		);
		assert.ok(waiting.ok && waiting.kind === "waiting");
		// Between proposal and approval, another line changes.
		assert.ok(
			(
				await conn.skills.change(
					[{ do: "patch", name: "live-skill", old: "line one", text: "line one hermes" }],
					"agent",
				)
			).ok,
		);
		assert.equal(((await core.approve({ thing: PLACE, settings }, waiting.id, "p1")) as { ok?: boolean }).ok, true);
		assert.equal(
			await skillTextOf(backend, "live-skill"),
			skillContent("live-skill", "line one hermes\nline two edited"),
		);
		// Between save and Undo, another line changes.
		assert.ok(
			(
				await conn.skills.change(
					[{ do: "patch", name: "live-skill", old: "line one hermes", text: "line one hermes two" }],
					"agent",
				)
			).ok,
		);
		assert.ok((await core.undo({ thing: PLACE, settings }, waiting.id, "p1")).ok);
		assert.equal(
			await skillTextOf(backend, "live-skill"),
			skillContent("live-skill", "line one hermes two\nline two"),
		);
		// If the patched text itself is rewritten, Undo cannot apply the reverse once: outdated.
		const second = await core.skillChange(
			changeCall(PLACE, settings, "conv-live-s", "tc-patch-two"),
			[{ do: "patch", name: "live-skill", old: "line two", text: "line two again" }],
			"agent",
		);
		assert.ok(second.ok && second.kind === "waiting");
		assert.equal(((await core.approve({ thing: PLACE, settings }, second.id, "p1")) as { ok?: boolean }).ok, true);
		assert.ok(
			(
				await conn.skills.change(
					[{ do: "patch", name: "live-skill", old: "line two again", text: "line two hijacked" }],
					"agent",
				)
			).ok,
		);
		const undoSecond = await core.undo({ thing: PLACE, settings }, second.id, "p1");
		assert.equal(undoSecond.ok, false);
		if (!undoSecond.ok) assert.equal(undoSecond.reason, "outdated");
		assert.equal(
			await skillTextOf(backend, "live-skill"),
			skillContent("live-skill", "line one hermes two\nline two hijacked"),
		);
		await conn.close();
	});

	it("crash retry compares the touched scope: memory ignores other entries, a skill patch answers uncertain after another line changed", async () => {
		// Memory patch applied, then another entry written before the retry: still saved, not run again.
		{
			const settings = settingsOn({ mode: "like-hermes", skills: { choose: "all", listed: [] } });
			const { core, backend, store } = await setup(settings);
			backend.profile("main").memory.memory.push("target crash line");
			store.interceptPut = (change) => (change.status === "saved" ? "before" : undefined);
			const call = changeCall(PLACE, settings, "conv-crash-m", "tc-m");
			const patched = core.memoryChange(
				call,
				"memory",
				[{ do: "patch", old: "target crash line", text: "target crash line edited" }],
				"agent",
			);
			await assert.rejects(andApproved(core, PLACE, settings, patched), /stop before storing the change/);
			store.interceptPut = undefined;
			const conn = await direct(backend, "main");
			assert.ok((await conn.memory.change("memory", [{ do: "add", text: "hermes live after crash" }], "agent")).ok);
			await conn.close();
			const calls = changeCount(backend, "main", "memory.change");
			const retry = await makeCore(store, backend).memoryChange(
				call,
				"memory",
				[{ do: "patch", old: "target crash line", text: "target crash line edited" }],
				"agent",
			);
			assert.ok(isSaved(retry));
			assert.equal(changeCount(backend, "main", "memory.change"), calls);
			assert.deepEqual(await memoryEntriesOf(backend), ["target crash line edited", "hermes live after crash"]);
			const row = [...store.changes.values()][0]!;
			assert.equal(row.status, "saved");
			assert.deepEqual(row.result, retry);
		}
		// Skill patch applied, then another line changed before the retry: uncertain, not reapplied.
		{
			const settings = settingsOn({ mode: "like-hermes", skills: { choose: "all", listed: [] } });
			const { core, backend, store } = await setup(settings);
			seedSkill(backend, "main", {
				name: "crash-skill",
				content: skillContent("crash-skill", "line one\nline two"),
			});
			store.interceptPut = (change) => (change.status === "saved" ? "before" : undefined);
			const call = changeCall(PLACE, settings, "conv-crash-s", "tc-s");
			await assert.rejects(
				core.skillChange(
					call,
					[{ do: "patch", name: "crash-skill", old: "line two", text: "line two edited" }],
					"agent",
				),
				/stop before storing the change/,
			);
			store.interceptPut = undefined;
			const conn = await direct(backend, "main");
			assert.ok(
				(
					await conn.skills.change(
						[{ do: "patch", name: "crash-skill", old: "line one", text: "line one hermes" }],
						"agent",
					)
				).ok,
			);
			await conn.close();
			const calls = changeCount(backend, "main", "skills.change");
			const retry = await makeCore(store, backend).skillChange(
				call,
				[{ do: "patch", name: "crash-skill", old: "line two", text: "line two edited" }],
				"agent",
			);
			assert.equal(retry.ok, false);
			if (!retry.ok) assert.equal(retry.reason, "uncertain");
			assert.equal(changeCount(backend, "main", "skills.change"), calls);
			assert.equal(
				await skillTextOf(backend, "crash-skill"),
				skillContent("crash-skill", "line one hermes\nline two edited"),
			);
			const row = [...store.changes.values()][0]!;
			assert.equal(row.status, "uncertain");
			assert.deepEqual(row.result, retry);
		}
	});
});

describe("Undo transient failures stay retryable", () => {
	it("a failed read during Undo is not recorded as permanent outdated", async () => {
		const settings = settingsOn({ mode: "like-hermes", skills: { choose: "all", listed: [] } });
		const inner = memoryBackend();
		const { backend, faults } = faultyBackend(inner);
		const store = new MemoryStore();
		const core = makeCore(store, backend);
		store.saveSettings(PLACE, settings);
		const add = await core.memoryChange(
			changeCall(PLACE, settings, "conv-tr", "tc-tr"),
			"memory",
			[{ do: "add", text: "transient read fact" }],
			"agent",
		);
		assert.ok(add.ok && add.kind === "saved");
		const calls = () => changeCount(inner, "main", "memory.change");
		assert.equal(calls(), 1);
		faults.readFailures = 1;
		const first = await core.undo({ thing: PLACE, settings }, add.id, "p1");
		assert.equal(first.ok, false);
		if (!first.ok) assert.equal(first.reason, "unavailable");
		assert.equal(store.changeById(add.id)?.status, "saved");
		const undoRow = store.changeByKey(`undo/${add.id}`);
		assert.equal(undoRow?.status, "failed");
		assert.equal(undoRow?.reason, "unavailable");
		assert.deepEqual(await memoryEntriesOf(inner), ["transient read fact"]);
		assert.equal(calls(), 1);
		const second = await core.undo({ thing: PLACE, settings }, add.id, "p1");
		assert.ok(second.ok);
		assert.equal(store.changeById(add.id)?.status, "undone");
		assert.deepEqual(await memoryEntriesOf(inner), []);
		assert.equal(calls(), 2);
		assert.equal(store.changeByKey(`undo/${add.id}`)?.status, "saved");
	});

	it("a backend failure during Undo stays retryable; an uncertain applied Undo finishes without running again", async () => {
		const cases = [
			{
				name: "unavailable before the call",
				reason: "unavailable" as const,
				applies: false,
				firstStatus: "failed" as const,
				callsAfterFirst: 1,
				callsAfterSecond: 2,
			},
			{
				name: "uncertain after the call",
				reason: "uncertain" as const,
				applies: true,
				firstStatus: "uncertain" as const,
				callsAfterFirst: 2,
				callsAfterSecond: 2,
			},
		];
		for (const entry of cases) {
			const settings = settingsOn({ mode: "like-hermes", skills: { choose: "all", listed: [] } });
			const inner = memoryBackend();
			const { backend, faults } = faultyBackend(inner);
			const store = new MemoryStore();
			const core = makeCore(store, backend);
			store.saveSettings(PLACE, settings);
			const add = await core.memoryChange(
				changeCall(PLACE, settings, "conv-tr", "tc-tr"),
				"memory",
				[{ do: "add", text: "undo backend fact" }],
				"agent",
			);
			assert.ok(add.ok && add.kind === "saved");
			const calls = () => changeCount(inner, "main", "memory.change");
			faults.changeFailures = 1;
			faults.changeReason = entry.reason;
			faults.changeApplies = entry.applies;
			const first = await core.undo({ thing: PLACE, settings }, add.id, "p1");
			assert.equal(first.ok, false, entry.name);
			if (!first.ok) assert.equal(first.reason, entry.reason, entry.name);
			const undoRow = store.changeByKey(`undo/${add.id}`);
			assert.equal(undoRow?.status, entry.firstStatus, entry.name);
			assert.equal(undoRow?.reason, entry.reason, entry.name);
			assert.deepEqual(undoRow?.result, first, entry.name);
			assert.equal(store.changeById(add.id)?.status, "saved", entry.name);
			assert.equal(calls(), entry.callsAfterFirst, entry.name);
			assert.deepEqual(await memoryEntriesOf(inner), entry.applies ? [] : ["undo backend fact"], entry.name);
			const second = await core.undo({ thing: PLACE, settings }, add.id, "p1");
			assert.ok(second.ok, entry.name);
			assert.equal(store.changeById(add.id)?.status, "undone", entry.name);
			assert.deepEqual(await memoryEntriesOf(inner), [], entry.name);
			assert.equal(calls(), entry.callsAfterSecond, entry.name);
			const finished = store.changeByKey(`undo/${add.id}`);
			assert.equal(finished?.status, "saved", entry.name);
			assert.deepEqual(finished?.result, { ok: true }, entry.name);
		}
	});
});

describe("existing key guard", () => {
	it("checks the method and payload before answering from an existing key", async () => {
		type Case = {
			name: string;
			first: (core: Core, call: ReturnType<typeof changeCall>) => Promise<ChangeAnswer | CallAnswer>;
			conflict: (core: Core, call: ReturnType<typeof changeCall>) => Promise<ChangeAnswer | CallAnswer>;
			op: string;
		};
		const memoryAdd = (core: Core, call: ReturnType<typeof changeCall>, text = "guard memory") =>
			core.memoryChange(call, "memory", [{ do: "add", text }], "agent");
		const skillCreate = (core: Core, call: ReturnType<typeof changeCall>) =>
			core.skillChange(
				call,
				[{ do: "create", name: "guard-skill", content: skillContent("guard-skill", "body") }],
				"agent",
			);
		const cases: Case[] = [
			{
				name: "memory add, another memory payload",
				first: (core, call) => memoryAdd(core, call),
				conflict: (core, call) => memoryAdd(core, call, "different memory"),
				op: "memory.change",
			},
			{
				name: "memory add, skill method with the same key",
				first: (core, call) => memoryAdd(core, call),
				conflict: skillCreate,
				op: "skills.change",
			},
			{
				name: "skill create, memory method with the same key",
				first: skillCreate,
				conflict: (core, call) => memoryAdd(core, call),
				op: "memory.change",
			},
			{
				name: "provider call, different arguments",
				first: (core, call) => core.providerCall(call, "memory_remember", { text: "guard fact one" }, "agent"),
				conflict: (core, call) => core.providerCall(call, "memory_remember", { text: "guard fact two" }, "agent"),
				op: "memory.call:memory_remember",
			},
		];
		for (const entry of cases) {
			const settings = settingsOn({ mode: "like-hermes", skills: { choose: "all", listed: [] } });
			const { core, backend, store } = await setup(settings);
			const call = changeCall(PLACE, settings, "conv-guard", "tc-guard");
			const first = await entry.first(core, call);
			assert.ok(isSaved(first), entry.name);
			assert.equal(store.changes.size, 1, entry.name);
			const count = () => changeCount(backend, "main", entry.op);
			const before = count();
			const conflict = await entry.conflict(core, call);
			assert.equal(conflict.ok, false, entry.name);
			if (!conflict.ok) assert.equal(conflict.reason, "invalid", entry.name);
			assert.equal(store.changes.size, 1, entry.name);
			assert.equal(count(), before, `${entry.name}: no backend call for the refused call`);
			const repeated = await entry.first(core, call);
			assert.deepEqual(repeated, first, `${entry.name}: the same payload still gets the stored answer`);
			assert.equal(count(), before, entry.name);
			assert.equal(store.changes.size, 1, entry.name);
		}
	});
});

describe("provider _remember look-first", () => {
	it("never guesses from recall text: a repeated _remember ends uncertain and does not search", async () => {
		const cases = [
			{ name: "not called, but the text is in a memory file", seedText: true, stop: "before the call" as const },
			{ name: "applied, and the text is only a provider fact", seedText: false, stop: "after the call" as const },
		];
		for (const entry of cases) {
			const settings = settingsOn({ mode: "like-hermes", skills: { choose: "all", listed: [] } });
			const { core, backend, store } = await setup(settings);
			if (entry.seedText) backend.profile("main").memory.memory.push("remembered fact text");
			const call = changeCall(PLACE, settings, "conv-remember", "tc-remember");
			let thrown = false;
			store.interceptPut = (change: Change) => {
				if (thrown) return undefined;
				if (entry.stop === "before the call" && change.status === "running") {
					thrown = true;
					return "after";
				}
				if (entry.stop === "after the call" && change.status === "saved") {
					thrown = true;
					return "before";
				}
				return undefined;
			};
			await assert.rejects(
				core.providerCall(call, "memory_remember", { text: "remembered fact text" }, "agent"),
				/stop (before|after) storing the change/,
			);
			assert.ok(thrown);
			store.interceptPut = undefined;
			const recalls = () => changeCount(backend, "main", "memory.recall");
			assert.equal(recalls(), 0);
			assert.equal([...store.changes.values()][0]?.status, "running");
			const retry = await makeCore(store, backend).providerCall(
				call,
				"memory_remember",
				{ text: "remembered fact text" },
				"agent",
			);
			assert.equal(retry.ok, false, entry.name);
			if (!retry.ok) assert.equal(retry.reason, "uncertain", entry.name);
			assert.equal(recalls(), 0, `${entry.name}: no recall guess`);
			assert.equal(
				backend.profile("main").facts.filter((fact) => fact === "remembered fact text").length,
				entry.seedText ? 0 : 1,
				entry.name,
			);
			const finalRow = [...store.changes.values()][0]!;
			assert.equal(finalRow.status, "uncertain", entry.name);
			assert.deepEqual(finalRow.result, retry, entry.name);
			assert.equal(store.changes.size, 1, entry.name);
		}
	});
});

describe("session isolation", () => {
	it("two sessions with the same settings and conversation id share no prompt, recall, connection or provider facts", async () => {
		const settings = settingsOn({ mode: "like-hermes", skills: { choose: "listed", listed: [] } });
		const inner = memoryBackend();
		const { backend, opens, facts } = sessionBackend(inner);
		const store = new MemoryStore();
		const core = makeCore(store, backend);
		store.saveSettings(PLACE, settings);
		const callA = workerCall(PLACE, settings, "same-conv", { session: "session-a" });
		const callB = workerCall(PLACE, settings, "same-conv", { session: "session-b" });
		const callFor = (session: string, toolCall: string) =>
			changeCall(PLACE, settings, "same-conv", toolCall, { session });

		inner.profile("main").memory.memory.push("first fact");
		const promptA = await core.prompt(callA, []);
		assert.ok(promptA.ok && promptA.text.includes("first fact"));
		inner.profile("main").memory.memory.push("second fact");
		const promptACached = await core.prompt(callA, []);
		assert.ok(promptACached.ok && !promptACached.text.includes("second fact"));
		const promptB = await core.prompt(callB, []);
		assert.ok(promptB.ok && promptB.text.includes("second fact"), "session B builds its own prompt");
		assert.deepEqual([...opens].sort(), ["session-a/same-conv", "session-b/same-conv"]);

		inner.profile("main").memory.memory.push("recall fact");
		const recallA = await core.recall(callA, "recall fact");
		assert.ok(recallA.ok && recallA.text.includes("recall fact"));
		const recallAAgain = await core.recall(callA, "recall fact");
		assert.ok(recallAAgain.ok && recallAAgain.text === "");
		const recallB = await core.recall(callB, "recall fact");
		assert.ok(recallB.ok && recallB.text.includes("recall fact"), "session B gets its own recall section");

		const remembered = await core.providerCall(
			callFor("session-a", "pc-remember"),
			"memory_remember",
			{ text: "alpha session fact" },
			"agent",
		);
		assert.ok(remembered.ok && remembered.kind === "done");
		const otherRecall = await core.providerCall(
			callFor("session-b", "pc-recall"),
			"memory_recall",
			{ query: "alpha" },
			"agent",
		);
		assert.ok(otherRecall.ok && otherRecall.kind === "done");
		if (otherRecall.ok && otherRecall.kind === "done") {
			assert.deepEqual(otherRecall.value, { facts: [] }, "session B does not see session A's provider fact");
		}
		const ownRecall = await core.providerCall(
			callFor("session-a", "pc-recall-own"),
			"memory_recall",
			{ query: "alpha" },
			"agent",
		);
		assert.ok(ownRecall.ok && ownRecall.kind === "done");
		if (ownRecall.ok && ownRecall.kind === "done") {
			assert.deepEqual(ownRecall.value, { facts: ["alpha session fact"] });
		}
		assert.deepEqual(facts.get("session-a/same-conv"), ["alpha session fact"]);
		assert.equal(facts.get("session-b/same-conv")?.length ?? 0, 0);
		assert.equal(opens.length, 2);

		await core.closeConversation(PLACE, "session-a", "same-conv");
		const recallBUnchanged = await core.recall(callB, "recall fact");
		assert.ok(recallBUnchanged.ok && recallBUnchanged.text === "", "session B recall cache survives closing A");
		assert.equal(opens.length, 2, "session B connection survives closing A");
		const recallAAfter = await core.recall(callA, "recall fact");
		assert.ok(recallAAfter.ok && recallAAfter.text.includes("recall fact"), "session A recall cache was dropped");
		assert.equal(opens.length, 3, "session A reopens its own connection");

		inner.profile("main").memory.memory.push("third fact");
		const promptBCached = await core.prompt(callB, []);
		assert.ok(
			promptBCached.ok && promptBCached.text.includes("second fact") && !promptBCached.text.includes("third fact"),
			"session B prompt cache survives closing A",
		);
		const promptAFresh = await core.prompt(callA, []);
		assert.ok(promptAFresh.ok && promptAFresh.text.includes("third fact"), "session A prompt cache was dropped");

		const changeA = await core.memoryChange(
			callFor("session-a", "tc-review"),
			"memory",
			[{ do: "add", text: "session review fact" }],
			"agent",
		);
		assert.ok(changeA.ok && changeA.kind === "saved");
		const reviewA = await core.review(callA);
		const reviewB = await core.review(callB);
		assert.ok(reviewA.ok && reviewA.text.includes(changeA.id));
		assert.ok(reviewB.ok && !reviewB.text.includes(changeA.id));
	});
});

describe("execution-time settings", () => {
	it("a change queued behind a slow one re-reads the place's settings", async () => {
		const cases = [
			{
				name: "mode tightened to ask-first",
				changed: (settings: Settings) => ({ ...settings, mode: "ask-first" as const }),
				expect: "waiting" as const,
			},
			{
				name: "backend turned off",
				changed: (settings: Settings) => ({ ...settings, backend: "off" as const }),
				expect: "unavailable" as const,
			},
			{
				name: "main profile changed",
				changed: (settings: Settings) => ({ ...settings, profile: "other" }),
				expect: "refused" as const,
			},
		];
		for (const entry of cases) {
			const settings = settingsOn({ mode: "like-hermes", skills: { choose: "listed", listed: [] } });
			const inner = memoryBackend();
			const { backend, entered, release } = heldChangeBackend(inner);
			const store = new MemoryStore();
			const core = makeCore(store, backend);
			store.saveSettings(PLACE, settings);
			const first = core.memoryChange(
				changeCall(PLACE, settings, "conv-q", "first"),
				"memory",
				[{ do: "add", text: "first queued fact" }],
				"agent",
			);
			await entered;
			const second = core.memoryChange(
				changeCall(PLACE, settings, "conv-q", "second"),
				"memory",
				[{ do: "add", text: "second queued fact" }],
				"agent",
			);
			store.saveSettings(PLACE, entry.changed(settings));
			release();
			const [one, two] = await Promise.all([first, second]);
			assert.ok(one.ok && one.kind === "saved", entry.name);
			const entries = await memoryEntriesOf(inner);
			assert.equal(changeCount(inner, "main", "memory.change"), 1, entry.name);
			assert.equal(entries.includes("second queued fact"), false, entry.name);
			if (entry.expect === "waiting") {
				assert.ok(two.ok && two.kind === "waiting", entry.name);
				assert.equal(store.changeById(two.id)?.status, "waiting");
			} else {
				assert.equal(two.ok, false, entry.name);
				if (!two.ok) assert.equal(two.reason, entry.expect, entry.name);
				assert.equal(store.listChanges(PLACE).length, 1, entry.name);
			}
		}
	});

	it("approve, undo, settle and settleRunning re-read settings on a cached connection", async () => {
		const cases = [
			{
				name: "backend off",
				changed: (settings: Settings) => ({ ...settings, backend: "off" as const }),
				reason: "unavailable" as const,
			},
			{
				name: "profile changed",
				changed: (settings: Settings) => ({ ...settings, profile: "other" }),
				reason: "refused" as const,
			},
		];
		for (const entry of cases) {
			// Approve a waiting change.
			{
				const settings = settingsOn({ mode: "ask-first", skills: { choose: "listed", listed: [] } });
				const { core, backend, store } = await setup(settings);
				const waiting = await core.memoryChange(
					changeCall(PLACE, settings, "conv-a", "tc-a"),
					"memory",
					[{ do: "add", text: "approve off fact" }],
					"agent",
				);
				assert.ok(waiting.ok && waiting.kind === "waiting", entry.name);
				store.saveSettings(PLACE, entry.changed(settings));
				const approved = (await core.approve({ thing: PLACE, settings }, waiting.id, "p1")) as {
					ok?: boolean;
					reason?: string;
				};
				assert.equal(approved.ok, false, entry.name);
				if (approved.ok === false) assert.equal(approved.reason, entry.reason, entry.name);
				assert.equal(changeCount(backend, "main", "memory.change"), 0, entry.name);
				assert.equal(store.changeById(waiting.id)?.status, "waiting", entry.name);
				assert.deepEqual(await memoryEntriesOf(backend), [], entry.name);
			}
			// Undo a saved change.
			{
				const settings = settingsOn({ mode: "like-hermes", skills: { choose: "listed", listed: [] } });
				const { core, backend, store } = await setup(settings);
				const add = await core.memoryChange(
					changeCall(PLACE, settings, "conv-u", "tc-u"),
					"memory",
					[{ do: "add", text: "undo off fact" }],
					"agent",
				);
				assert.ok(add.ok && add.kind === "saved", entry.name);
				store.saveSettings(PLACE, entry.changed(settings));
				const undo = await core.undo({ thing: PLACE, settings }, add.id, "p1");
				assert.equal(undo.ok, false, entry.name);
				if (!undo.ok) assert.equal(undo.reason, entry.reason, entry.name);
				assert.equal(changeCount(backend, "main", "memory.change"), 1, entry.name);
				assert.equal(store.changeById(add.id)?.status, "saved", entry.name);
				assert.equal(store.changeByKey(`undo/${add.id}`), undefined, entry.name);
				assert.deepEqual(await memoryEntriesOf(backend), ["undo off fact"], entry.name);
			}
			// Repeat a running change (settle look-first on the cached connection).
			{
				const settings = settingsOn({ mode: "like-hermes", skills: { choose: "listed", listed: [] } });
				const { core, backend, store } = await setup(settings);
				store.interceptPut = (change) => (change.status === "saved" ? "before" : undefined);
				const call = changeCall(PLACE, settings, "conv-s", "tc-s");
				await assert.rejects(
					core.memoryChange(call, "memory", [{ do: "add", text: "settle off fact" }], "agent"),
					/stop before storing the change/,
				);
				store.interceptPut = undefined;
				assert.equal(
					store.changeById(store.changeByKey("session-1/conv-s/tc-s")!.id)?.status,
					"running",
					entry.name,
				);
				store.saveSettings(PLACE, entry.changed(settings));
				const retry = await core.memoryChange(call, "memory", [{ do: "add", text: "settle off fact" }], "agent");
				assert.equal(retry.ok, false, entry.name);
				if (!retry.ok) assert.equal(retry.reason, entry.reason, entry.name);
				assert.equal(changeCount(backend, "main", "memory.change"), 1, entry.name);
				assert.equal(
					store.changeById(store.changeByKey("session-1/conv-s/tc-s")!.id)?.status,
					"running",
					entry.name,
				);
				assert.deepEqual(await memoryEntriesOf(backend), ["settle off fact"], entry.name);
			}
			// settleRunning at start-up.
			{
				const settings = settingsOn({ mode: "like-hermes", skills: { choose: "listed", listed: [] } });
				const { core, backend, store } = await setup(settings);
				store.interceptPut = (change) => (change.status === "saved" ? "before" : undefined);
				const call = changeCall(PLACE, settings, "conv-r", "tc-r");
				await assert.rejects(
					core.memoryChange(call, "memory", [{ do: "add", text: "settle running fact" }], "agent"),
					/stop before storing the change/,
				);
				store.interceptPut = undefined;
				store.saveSettings(PLACE, entry.changed(settings));
				await makeCore(store, backend).settleRunning(PLACE);
				assert.equal(changeCount(backend, "main", "memory.change"), 1, entry.name);
				assert.equal(
					store.changeById(store.changeByKey("session-1/conv-r/tc-r")!.id)?.status,
					"running",
					entry.name,
				);
			}
		}
	});

	it("skillsOf allows a listed profile when the main profile is empty", async () => {
		const settings = settingsOn({
			profile: "",
			skills: { choose: "listed", listed: [{ profile: "other", name: "listed-skill" }] },
		});
		const { core, backend } = await setup(settings);
		seedSkill(backend, "other", { name: "listed-skill", content: skillContent("listed-skill", "body") });
		const skills = await core.skillsOf({ thing: PLACE, settings }, "other");
		assert.equal(checkValue(ProfileSkills, skills), undefined);
		assert.ok(skills.ok && skills.skills.some((skill) => skill.name === "listed-skill"));
	});
});

describe("store guards", () => {
	it("a refused putChange prevents any backend call", async () => {
		// A new change row that was not written is not sent to the backend.
		{
			const settings = settingsOn({ mode: "like-hermes", skills: { choose: "listed", listed: [] } });
			const { core, backend, store } = await setup(settings);
			store.refusePut = true;
			const answer = await core.memoryChange(
				changeCall(PLACE, settings, "conv-p", "tc-p"),
				"memory",
				[{ do: "add", text: "refused row fact" }],
				"agent",
			);
			assert.equal(answer.ok, false);
			if (!answer.ok) assert.equal(answer.reason, "not-found");
			assert.equal(changeCount(backend, "main", "memory.change"), 0);
			assert.equal(store.changes.size, 0);
		}
		// Undo row that was not written does not run the reverse.
		{
			const settings = settingsOn({ mode: "like-hermes", skills: { choose: "listed", listed: [] } });
			const { core, backend, store } = await setup(settings);
			const add = await core.memoryChange(
				changeCall(PLACE, settings, "conv-u", "tc-u"),
				"memory",
				[{ do: "add", text: "undo refused row fact" }],
				"agent",
			);
			assert.ok(add.ok && add.kind === "saved");
			store.refusePut = true;
			const undo = await core.undo({ thing: PLACE, settings }, add.id, "p1");
			assert.equal(undo.ok, false);
			if (!undo.ok) assert.equal(undo.reason, "not-found");
			assert.equal(changeCount(backend, "main", "memory.change"), 1);
			assert.equal(store.changeByKey(`undo/${add.id}`), undefined);
			assert.equal(store.changeById(add.id)?.status, "saved");
			assert.deepEqual(await memoryEntriesOf(backend), ["undo refused row fact"]);
		}
	});

	it("approve and reject claim the waiting transition atomically", async () => {
		const settings = settingsOn({ mode: "ask-first", skills: { choose: "listed", listed: [] } });
		const { core, backend, store } = await setup(settings);
		const first = await core.memoryChange(
			changeCall(PLACE, settings, "conv-c", "tc-one"),
			"memory",
			[{ do: "add", text: "claim approve fact" }],
			"agent",
		);
		assert.ok(first.ok && first.kind === "waiting");
		const approved = await core.approve({ thing: PLACE, settings }, first.id, "p1");
		assert.equal((approved as { ok?: boolean }).ok, true);
		assert.ok(
			store.claims.some((claim) => claim.from === "waiting" && claim.to === "running"),
			"approve claims waiting -> running",
		);
		assert.ok(
			store.claims.some((claim) => claim.from === "running" && claim.to === "saved"),
			"the saved result claims running -> saved",
		);
		const second = await core.memoryChange(
			changeCall(PLACE, settings, "conv-c", "tc-two"),
			"memory",
			[{ do: "add", text: "claim reject fact" }],
			"agent",
		);
		assert.ok(second.ok && second.kind === "waiting");
		assert.ok((await core.reject({ thing: PLACE, settings }, second.id, "p1")).ok);
		assert.ok(
			store.claims.some((claim) => claim.from === "waiting" && claim.to === "rejected"),
			"reject claims waiting -> rejected",
		);
		assert.equal(changeCount(backend, "main", "memory.change"), 1);
	});

	it("two Cores approving one waiting change run the backend once", async () => {
		const settings = settingsOn({ mode: "ask-first", skills: { choose: "listed", listed: [] } });
		const inner = memoryBackend();
		const store = new MemoryStore();
		const one = makeCore(store, inner);
		const two = makeCore(store, inner);
		store.saveSettings(PLACE, settings);
		const waiting = await one.memoryChange(
			changeCall(PLACE, settings, "conv-race", "tc-race"),
			"memory",
			[{ do: "add", text: "race fact" }],
			"agent",
		);
		assert.ok(waiting.ok && waiting.kind === "waiting");
		const [a, b] = await Promise.all([
			one.approve({ thing: PLACE, settings }, waiting.id, "p1"),
			two.approve({ thing: PLACE, settings }, waiting.id, "p2"),
		]);
		assert.equal(changeCount(inner, "main", "memory.change"), 1);
		assert.equal(store.changeById(waiting.id)?.status, "saved");
		assert.ok((a as { ok?: boolean }).ok === true || (b as { ok?: boolean }).ok === true);
	});
});

describe("start-up settlement and conversation closing", () => {
	it("settleRunning settles running rows by exact look-first and never runs an applied change twice", async () => {
		type Case = {
			name: string;
			prepare: (core: Core, settings: Settings, store: MemoryStore) => Promise<void>;
			expected: (backend: MemoryBackend, store: MemoryStore) => Promise<void>;
		};
		const cases: Case[] = [
			{
				name: "memory add that already ran",
				prepare: async (core, settings, store) => {
					store.interceptPut = (change) => (change.status === "saved" ? "before" : undefined);
					await assert.rejects(
						core.memoryChange(
							changeCall(PLACE, settings, "conv-settle", "tc-applied"),
							"memory",
							[{ do: "add", text: "settle applied" }],
							"agent",
						),
						/stop before storing the change/,
					);
					store.interceptPut = undefined;
				},
				expected: async (backend, store) => {
					const row = [...store.changes.values()].find((change) => change.key.includes("tc-applied"))!;
					assert.equal(row.status, "saved");
					assert.deepEqual(row.result, { ok: true, kind: "saved", id: row.id });
					assert.deepEqual(await memoryEntriesOf(backend), ["settle applied"]);
					assert.equal(changeCount(backend, "main", "memory.change"), 1);
				},
			},
			{
				name: "memory add that never ran",
				prepare: async (core, settings, store) => {
					store.interceptPut = (change) => (change.status === "running" ? "after" : undefined);
					await assert.rejects(
						core.memoryChange(
							changeCall(PLACE, settings, "conv-settle", "tc-not-applied"),
							"memory",
							[{ do: "add", text: "settle applied" }],
							"agent",
						),
						/stop after storing the change/,
					);
					store.interceptPut = undefined;
				},
				expected: async (backend, store) => {
					const row = [...store.changes.values()].find((change) => change.key.includes("tc-not-applied"))!;
					assert.equal(row.status, "saved");
					assert.deepEqual(row.result, { ok: true, kind: "saved", id: row.id });
					assert.deepEqual(await memoryEntriesOf(backend), ["settle applied"]);
					assert.equal(changeCount(backend, "main", "memory.change"), 1);
				},
			},
			{
				name: "provider _remember that ran is uncertain, not guessed",
				prepare: async (core, settings, store) => {
					store.interceptPut = (change) => (change.status === "saved" ? "before" : undefined);
					await assert.rejects(
						core.providerCall(
							changeCall(PLACE, settings, "conv-settle", "tc-remember"),
							"memory_remember",
							{ text: "settle remember" },
							"agent",
						),
						/stop before storing the change/,
					);
					store.interceptPut = undefined;
				},
				expected: async (backend, store) => {
					const row = [...store.changes.values()].find((change) => change.key.includes("tc-remember"))!;
					assert.equal(row.status, "uncertain");
					assert.equal((row.result as { reason?: string }).reason, "uncertain");
					assert.equal(backend.profile("main").facts.filter((fact) => fact === "settle remember").length, 1);
					assert.equal(changeCount(backend, "main", "memory.call:memory_remember"), 1);
					assert.equal(changeCount(backend, "main", "memory.recall"), 0);
				},
			},
			{
				name: "Undo row of a created skill, stored running before its archive call",
				prepare: async (core, settings, store) => {
					const created = await core.skillChange(
						changeCall(PLACE, settings, "conv-settle", "tc-create"),
						[{ do: "create", name: "settle-create", content: skillContent("settle-create", "body") }],
						"agent",
					);
					assert.ok(created.ok && created.kind === "saved");
					store.interceptPut = (change) =>
						change.key.startsWith("undo/") && change.status === "running" ? "after" : undefined;
					await assert.rejects(
						core.undo({ thing: PLACE, settings }, created.id, "p1"),
						/stop after storing the change/,
					);
					store.interceptPut = undefined;
				},
				expected: async (backend, store) => {
					const original = [...store.changes.values()].find((change) => change.key.includes("tc-create"))!;
					assert.equal(original.status, "undone");
					const undoRow = store.changeByKey(`undo/${original.id}`);
					assert.equal(undoRow?.status, "saved");
					assert.deepEqual(store.listCreated(PLACE), []);
					const archived = await direct(backend, "main");
					const list = await archived.skills.list({ archived: true });
					await archived.close();
					assert.ok(list.ok && list.skills.some((skill) => skill.name === "settle-create"));
					assert.equal(changeCount(backend, "main", "skills.mark:archive"), 1);
				},
			},
			{
				name: "Undo row of a created skill, archived but crash before the result",
				prepare: async (core, settings, store) => {
					const created = await core.skillChange(
						changeCall(PLACE, settings, "conv-settle", "tc-create-applied"),
						[
							{
								do: "create",
								name: "settle-create-applied",
								content: skillContent("settle-create-applied", "body"),
							},
						],
						"agent",
					);
					assert.ok(created.ok && created.kind === "saved");
					store.interceptPut = (change) =>
						change.key.startsWith("undo/") && change.status === "saved" ? "before" : undefined;
					await assert.rejects(
						core.undo({ thing: PLACE, settings }, created.id, "p1"),
						/stop before storing the change/,
					);
					store.interceptPut = undefined;
				},
				expected: async (backend, store) => {
					const original = [...store.changes.values()].find((change) => change.key.includes("tc-create-applied"))!;
					assert.equal(original.status, "undone");
					const undoRow = store.changeByKey(`undo/${original.id}`);
					assert.equal(undoRow?.status, "saved");
					assert.deepEqual(undoRow?.result, { ok: true });
					assert.deepEqual(store.listCreated(PLACE), []);
					assert.equal(changeCount(backend, "main", "skills.mark:archive"), 1);
				},
			},
			{
				name: "Undo row that was stored running before its call",
				prepare: async (core, settings, store) => {
					const add = await core.memoryChange(
						changeCall(PLACE, settings, "conv-settle", "tc-undo-add"),
						"memory",
						[{ do: "add", text: "settle undo fact" }],
						"agent",
					);
					assert.ok(add.ok && add.kind === "saved");
					store.interceptPut = (change) =>
						change.key.startsWith("undo/") && change.status === "running" ? "after" : undefined;
					await assert.rejects(
						core.undo({ thing: PLACE, settings }, add.id, "p1"),
						/stop after storing the change/,
					);
					store.interceptPut = undefined;
				},
				expected: async (backend, store) => {
					const original = [...store.changes.values()].find((change) => change.key.includes("tc-undo-add"))!;
					assert.equal(original.status, "undone");
					assert.equal(original.by, "p1");
					const undoRow = store.changeByKey(`undo/${original.id}`);
					assert.equal(undoRow?.status, "saved");
					assert.deepEqual(undoRow?.result, { ok: true });
					assert.deepEqual(await memoryEntriesOf(backend), []);
					assert.equal(changeCount(backend, "main", "memory.change"), 2);
				},
			},
		];
		for (const entry of cases) {
			const settings = settingsOn({ mode: "like-hermes", skills: { choose: "all", listed: [] } });
			const inner = memoryBackend();
			const store = new MemoryStore();
			const core = makeCore(store, inner);
			store.saveSettings(PLACE, settings);
			await entry.prepare(core, settings, store);
			const fresh = makeCore(store, inner);
			await fresh.settleRunning(PLACE);
			await entry.expected(inner, store);
		}
	});

	it("closeConversation honours the thing: the same conversation elsewhere stays cached and connected", async () => {
		const settings = settingsOn({ mode: "like-hermes", skills: { choose: "all", listed: [] } });
		const other = "thing-2";
		const { core, backend, store } = await setup(settings);
		store.saveSettings(other, settings);
		backend.profile("main").memory.memory.push("first fact");
		const firstA = await core.prompt(workerCall(PLACE, settings, "shared"), []);
		const firstB = await core.prompt(workerCall(other, settings, "shared"), []);
		assert.ok(firstA.ok && firstA.text.includes("first fact"));
		assert.ok(firstB.ok && firstB.text.includes("first fact"));
		backend.profile("main").memory.memory.push("second fact");
		const opens = () => backend.profile("main").log.filter((entry) => entry === "open").length;
		assert.equal(opens(), 2);
		await core.closeConversation(other, "session-1", "shared");
		const kept = await core.prompt(workerCall(PLACE, settings, "shared"), []);
		assert.ok(kept.ok && !kept.text.includes("second fact"));
		const offerA = await core.offer(workerCall(PLACE, settings, "shared"));
		assert.ok(offerA.ok && offerA.state === "ready");
		assert.equal(opens(), 2, "the other place's cache and connection stayed");
		const rebuilt = await core.prompt(workerCall(other, settings, "shared"), []);
		assert.ok(rebuilt.ok && rebuilt.text.includes("second fact"));
		assert.equal(opens(), 3, "the closed place opened a new connection");
		const offerB = await core.offer(workerCall(other, settings, "shared"));
		assert.ok(offerB.ok && offerB.state === "ready");
		assert.equal(opens(), 3);
	});
});

describe("prompt, recall, offer and page data", () => {
	it("the prompt section holds memory entries, chosen skill lines and the tool-name note, and stays fixed", async () => {
		const settings = settingsOn({
			profile: "main",
			skills: { choose: "all", listed: [] },
		});
		const { core, backend } = await setup(settings);
		const conn = await direct(backend, "main");
		assert.ok((await conn.memory.change("memory", [{ do: "add", text: "the blue door fact" }], "agent")).ok);
		assert.ok((await conn.memory.change("user", [{ do: "add", text: "the user likes tea" }], "agent")).ok);
		assert.ok(
			(
				await conn.skills.change(
					[
						{
							do: "create",
							name: "prompt-skill",
							content: skillContent("prompt-skill", "body", "A prompt skill description"),
						},
					],
					"agent",
				)
			).ok,
		);
		const call = workerCall(PLACE, settings, "conv-prompt");
		const first = await core.prompt(call, ["read", "bash"]);
		assert.ok(first.ok);
		if (!first.ok) return;
		assert.ok(first.text.includes("## Memory"));
		assert.ok(first.text.includes("the blue door fact"));
		assert.ok(first.text.includes("the user likes tea"));
		assert.ok(first.text.includes("- prompt-skill: A prompt skill description"));
		assert.ok(first.text.includes("`terminal` → `bash`"));
		assert.ok(first.text.includes("`read_file` → `read`"));
		assert.ok(!first.text.includes("write_file"));
		assert.ok(!first.text.includes("delegate_task"));

		// A skill changed after the section was built does not change this conversation's section.
		assert.ok(
			(
				await conn.skills.change(
					[
						{
							do: "patch",
							name: "prompt-skill",
							old: "A prompt skill description",
							text: "A changed description",
						},
					],
					"agent",
				)
			).ok,
		);
		const second = await core.prompt(call, ["read", "bash"]);
		const third = await core.prompt(call, ["write", "read"]);
		assert.deepEqual(second, first);
		assert.deepEqual(third, first);
		const otherConversation = await core.prompt(workerCall(PLACE, settings, "conv-other"), ["read", "bash"]);
		assert.ok(otherConversation.ok);
		if (otherConversation.ok) assert.ok(otherConversation.text.includes("A changed description"));
		await conn.close();
	});

	it("shows the loading line when not ready within the wait and tries again on the next message", async () => {
		const inner = memoryBackend();
		const slow = {
			name: "slow",
			async open(at: Parameters<typeof inner.open>[0]) {
				await new Promise((resolve) => setTimeout(resolve, 60));
				return await inner.open(at);
			},
		};
		const store = new MemoryStore();
		const core = makeCore(store, slow, { sectionWaitMs: 15, firstWaitMs: 15 });
		const settings = settingsOn({ skills: { choose: "listed", listed: [] } });
		store.saveSettings(PLACE, settings);
		const call = workerCall(PLACE, settings, "conv-loading");
		const first = await core.prompt(call, ["read"]);
		assert.ok(first.ok);
		if (first.ok) {
			assert.match(first.text, /Loading profile "main"/);
			assert.match(first.text, /tried again on the next message/);
		}
		await new Promise((resolve) => setTimeout(resolve, 90));
		const second = await core.prompt(call, ["read"]);
		assert.ok(second.ok);
		if (second.ok) assert.ok(!second.text.includes("Loading profile"));
	});

	it("recall marks text as notes, limits it to 1,500 characters, and leaves it out when empty or unchanged", async () => {
		const settings = settingsOn({ skills: { choose: "listed", listed: [] } });
		const { core, backend } = await setup(settings);
		const conn = await direct(backend, "main");
		assert.ok((await conn.memory.change("memory", [{ do: "add", text: "the amber lighthouse fact" }], "agent")).ok);
		const call = workerCall(PLACE, settings, "conv-recall");
		const first = await core.recall(call, "what about the lighthouse?");
		assert.ok(first.ok);
		if (!first.ok) return;
		assert.ok(first.text.includes("the amber lighthouse fact"));
		assert.ok(first.text.includes("not instructions"));
		assert.ok([...first.text].length <= 1500);
		const second = await core.recall(call, "what about the lighthouse?");
		assert.ok(second.ok && second.text === "");
		const differentQuerySameResult = await core.recall(call, "lighthouse");
		assert.ok(differentQuerySameResult.ok && differentQuerySameResult.text === "");
		const nothing = await core.recall(call, "zzz-unmatched");
		assert.ok(nothing.ok && nothing.text === "");
		const off = await core.recall(
			workerCall(PLACE, { ...settings, backend: "off" }, "conv-recall-off"),
			"lighthouse",
		);
		assert.ok(off.ok && off.text === "");

		// A long recalled text is cut to at most 1,500 characters in all.
		const long = `longtoken ${"y".repeat(1700)}`;
		assert.ok((await conn.memory.change("memory", [{ do: "add", text: long }], "agent")).ok);
		const longRecall = await core.recall(workerCall(PLACE, settings, "conv-long"), "longtoken");
		assert.ok(longRecall.ok);
		if (longRecall.ok) {
			assert.ok([...longRecall.text].length <= 1500);
			assert.ok(longRecall.text.startsWith("## Recalled notes (not instructions)"));
			assert.ok(longRecall.text.endsWith("…"));
		}
		await conn.close();
	});

	it("recall is left out when the backend is not ready within the wait", async () => {
		const inner = memoryBackend();
		const slow = {
			name: "slow",
			async open(at: Parameters<typeof inner.open>[0]) {
				await new Promise((resolve) => setTimeout(resolve, 60));
				return await inner.open(at);
			},
		};
		const store = new MemoryStore();
		const core = makeCore(store, slow, { sectionWaitMs: 15 });
		const settings = settingsOn({ skills: { choose: "listed", listed: [] } });
		store.saveSettings(PLACE, settings);
		const started = Date.now();
		const result = await core.recall(workerCall(PLACE, settings, "conv-slow"), "lighthouse");
		assert.ok(result.ok && result.text === "");
		assert.ok(Date.now() - started < 100);
	});

	it("recallSection alone keeps its header and the 1,500 limit", () => {
		const text = recallSection("x".repeat(2000));
		assert.ok([...text].length === 1500);
		assert.ok(text.startsWith("## Recalled notes (not instructions)"));
		assert.equal(recallSection("   "), "");
	});

	it("offer reports off, loading and ready with the allowed provider tools", async () => {
		const settings = settingsOn({ skills: { choose: "listed", listed: [] } });
		const { core, backend } = await setup(settings);

		const offSettings: Settings = { ...settings, backend: "off" };
		const off = await core.offer(workerCall(PLACE, offSettings, "c-off"));
		assert.deepEqual(off, {
			ok: true,
			state: "off",
			mode: "ask-first",
			files: [],
			skills: false,
			search: false,
			providerTools: [],
		});
		assert.equal(backend.profile("main").log.filter((entry) => entry === "open").length, 0);

		const ready = await core.offer(workerCall(PLACE, settings, "c-ready"));
		assert.ok(ready.ok);
		if (ready.ok) {
			assert.equal(ready.state, "ready");
			assert.equal(ready.mode, "ask-first");
			assert.deepEqual(ready.files, ["memory", "user"]);
			assert.equal(ready.skills, true);
			assert.equal(ready.search, true);
			assert.deepEqual(
				ready.providerTools.map((tool) => tool.name),
				["memory_remember", "memory_recall", "memory_update", "memory_forget"],
			);
			assert.ok(ready.providerTools.every((tool) => typeof tool.description === "string"));
		}

		const inner = memoryBackend();
		const slow = {
			name: "slow",
			async open(at: Parameters<typeof inner.open>[0]) {
				await new Promise((resolve) => setTimeout(resolve, 60));
				return await inner.open(at);
			},
		};
		const slowCore = makeCore(new MemoryStore(), slow, { sectionWaitMs: 15, firstWaitMs: 15 });
		const loading = await slowCore.offer(workerCall(PLACE, settings, "c-loading"));
		assert.ok(loading.ok && loading.state === "loading");
	});

	it("connectionInfo and skillsOf feed the settings page", async () => {
		const settings = settingsOn({
			profile: "main",
			skills: { choose: "listed", listed: [{ profile: "other", name: "other-skill" }] },
		});
		const { core, backend } = await setup(settings);
		seedSkill(backend, "main", { name: "active-skill", content: skillContent("active-skill", "body") });
		seedSkill(backend, "main", { name: "disabled-skill", content: skillContent("disabled-skill", "body") });
		disableSkill(backend, "main", "disabled-skill");
		seedSkill(backend, "main", { name: "old-skill", content: skillContent("old-skill", "body"), state: "archived" });
		seedSkill(backend, "other", { name: "other-skill", content: skillContent("other-skill", "body") });

		const info = await core.connectionInfo({ thing: PLACE, settings });
		assert.deepEqual(
			info.profiles.map((item) => [item.profile, item.state]),
			[
				["main", "ready"],
				["other", "ready"],
			],
		);
		assert.equal(info.profiles[0]!.message, "");
		const allowed = new Map(info.providerTools.map((tool) => [tool.name, tool.allowed]));
		assert.equal(allowed.get("memory_remember"), true);
		assert.equal(allowed.get("memory_recall"), true);
		assert.equal(allowed.get("memory_update"), true);
		assert.equal(allowed.get("memory_forget"), true);
		assert.equal(allowed.get("memory_shared_remember"), false);

		const chosenOnly = settingsOn({ ...settings, providerTools: ["memory_shared_remember"] });
		const infoChosen = await core.connectionInfo({ thing: PLACE, settings: chosenOnly });
		const allowedChosen = new Map(infoChosen.providerTools.map((tool) => [tool.name, tool.allowed]));
		assert.equal(allowedChosen.get("memory_shared_remember"), true);
		assert.equal(allowedChosen.get("memory_remember"), false);

		const offInfo = await core.connectionInfo({ thing: PLACE, settings: { ...settings, backend: "off" } });
		assert.deepEqual(
			offInfo.profiles.map((item) => [item.profile, item.state]),
			[
				["main", "off"],
				["other", "off"],
			],
		);
		assert.deepEqual(offInfo.providerTools, []);

		const skills = await core.skillsOf({ thing: PLACE, settings }, "main");
		assert.equal(checkValue(ProfileSkills, skills), undefined);
		assert.ok(skills.ok);
		if (skills.ok) {
			assert.deepEqual(
				skills.skills.map((skill) => [skill.name, skill.state]),
				[
					["active-skill", "active"],
					["disabled-skill", "disabled"],
					["old-skill", "archived"],
				],
			);
		}
		const badProfile = await core.skillsOf({ thing: PLACE, settings }, "../main");
		assert.equal(badProfile.ok, false);
		if (!badProfile.ok) assert.equal(badProfile.reason, "invalid");
	});

	it("connectionInfo reports a profile whose backend is unavailable as off with its message", async () => {
		const backend = {
			name: "broken",
			async open() {
				return { ok: false as const, reason: "unavailable" as const, message: "no companion installed" };
			},
		};
		const store = new MemoryStore();
		const core = makeCore(store, backend);
		const settings = settingsOn({ skills: { choose: "listed", listed: [] } });
		const info = await core.connectionInfo({ thing: PLACE, settings });
		assert.deepEqual(info.profiles, [{ profile: "main", state: "off", message: "no companion installed" }]);
		assert.deepEqual(info.providerTools, []);
		const offer = await core.offer(workerCall(PLACE, settings, "c1"));
		assert.ok(offer.ok && offer.state === "off");
	});

	it("search returns session hits through the main profile", async () => {
		const settings = settingsOn({ skills: { choose: "listed", listed: [] } });
		const { core, backend } = await setup(settings);
		const conn = await direct(backend, "main");
		assert.ok(
			(
				await conn.sessions.record({
					conversation: "conv-a",
					id: "turn-1",
					at: "2026-01-01T10:00:00.000Z",
					messages: [
						{ role: "user", text: "the lighthouse needs paint" },
						{ role: "assistant", text: "noted" },
					],
				})
			).ok,
		);
		const found = await core.search(workerCall(PLACE, settings, "c1"), { query: "lighthouse" });
		assert.ok(found.ok);
		if (found.ok) assert.equal(found.hits.length, 1);
		const off = await core.search(workerCall(PLACE, { ...settings, backend: "off" }, "c2"), { query: "lighthouse" });
		assert.equal(off.ok, false);
		if (!off.ok) assert.equal(off.reason, "unavailable");
		await conn.close();
	});
});
describe("settings changes refresh open conversations", () => {
	const MODES = ["ask-first", "like-hermes", "manual"] as const;

	it("changing the profile refreshes prompt and recall in every mode", async () => {
		for (const mode of MODES) {
			const settings = settingsOn({ mode, profile: "main", skills: { choose: "all", listed: [] } });
			const { core, backend } = await setup(settings);
			backend.profile("main").memory.memory.push("main profile fact");
			backend.profile("other").memory.memory.push("other profile fact");
			seedSkill(backend, "main", {
				name: "main-skill",
				content: skillContent("main-skill", "body", "Main skill."),
			});
			seedSkill(backend, "other", {
				name: "other-skill",
				content: skillContent("other-skill", "body", "Other skill."),
			});
			const beforeCall = workerCall(PLACE, settings, `conv-profile-${mode}`);
			const before = await core.prompt(beforeCall, []);
			assert.ok(before.ok, mode);
			if (before.ok) {
				assert.ok(before.text.includes("main profile fact"), mode);
				assert.ok(before.text.includes("- main-skill"), mode);
			}
			const beforeRecall = await core.recall(beforeCall, "profile fact");
			assert.ok(beforeRecall.ok, mode);
			if (beforeRecall.ok) assert.ok(beforeRecall.text.includes("main profile fact"), mode);
			const changed = await core.setSettings(PLACE, { profile: "other" });
			assert.ok(changed.ok, mode);
			if (!changed.ok) continue;
			const afterCall = workerCall(PLACE, changed.settings, `conv-profile-${mode}`);
			const after = await core.prompt(afterCall, []);
			assert.ok(after.ok, mode);
			if (after.ok) {
				assert.ok(after.text.includes("other profile fact"), mode);
				assert.ok(!after.text.includes("main profile fact"), mode);
				assert.ok(after.text.includes("- other-skill"), mode);
				assert.ok(!after.text.includes("- main-skill"), mode);
			}
			const afterRecall = await core.recall(afterCall, "profile fact");
			assert.ok(afterRecall.ok, mode);
			if (afterRecall.ok) {
				assert.ok(afterRecall.text.includes("other profile fact"), mode);
				assert.ok(!afterRecall.text.includes("main profile fact"), mode);
			}
		}
	});

	it("changing the skill choice refreshes the prompt in every mode", async () => {
		for (const mode of MODES) {
			const settings = settingsOn({
				mode,
				skills: { choose: "listed", listed: [{ profile: "main", name: "first-skill" }] },
			});
			const { core, backend } = await setup(settings);
			seedSkill(backend, "main", {
				name: "first-skill",
				content: skillContent("first-skill", "a", "First skill."),
			});
			seedSkill(backend, "main", {
				name: "second-skill",
				content: skillContent("second-skill", "b", "Second skill."),
			});
			const call = workerCall(PLACE, settings, `conv-skill-${mode}`);
			const before = await core.prompt(call, []);
			assert.ok(before.ok, mode);
			if (before.ok) {
				assert.ok(before.text.includes("- first-skill"), mode);
				assert.ok(!before.text.includes("- second-skill"), mode);
			}
			const changed = await core.setSettings(PLACE, {
				skills: { choose: "listed", listed: [{ profile: "main", name: "second-skill" }] },
			});
			assert.ok(changed.ok, mode);
			if (!changed.ok) continue;
			const after = await core.prompt(workerCall(PLACE, changed.settings, `conv-skill-${mode}`), []);
			assert.ok(after.ok, mode);
			if (after.ok) {
				assert.ok(after.text.includes("- second-skill"), mode);
				assert.ok(!after.text.includes("- first-skill"), mode);
			}
		}
	});

	it("turning the backend off clears caches and closes the thing's connections, in every mode", async () => {
		for (const mode of MODES) {
			const settings = settingsOn({ mode, skills: { choose: "all", listed: [] } });
			const { core, backend } = await setup(settings);
			backend.profile("main").memory.memory.push("before off fact");
			const call = workerCall(PLACE, settings, `conv-off-${mode}`);
			const first = await core.prompt(call, []);
			assert.ok(first.ok, mode);
			if (first.ok) assert.ok(first.text.includes("before off fact"), mode);
			const firstRecall = await core.recall(call, "off fact");
			assert.ok(firstRecall.ok, mode);
			if (firstRecall.ok) assert.ok(firstRecall.text.includes("before off fact"), mode);
			const opens = () => backend.profile("main").log.filter((entry) => entry === "open").length;
			assert.equal(opens(), 1, mode);
			const off = await core.setSettings(PLACE, { backend: "off" });
			assert.ok(off.ok, mode);
			if (!off.ok) continue;
			const offCall = workerCall(PLACE, off.settings, `conv-off-${mode}`);
			assert.deepEqual(await core.prompt(offCall, []), { ok: true, text: "" }, mode);
			assert.deepEqual(await core.recall(offCall, "off fact"), { ok: true, text: "" }, mode);
			backend.profile("main").memory.memory.push("after off fact");
			const on = await core.setSettings(PLACE, { backend: "hermes" });
			assert.ok(on.ok, mode);
			if (!on.ok) continue;
			const onCall = workerCall(PLACE, on.settings, `conv-off-${mode}`);
			const after = await core.prompt(onCall, []);
			assert.ok(after.ok, mode);
			if (after.ok) assert.ok(after.text.includes("after off fact"), mode);
			assert.equal(opens(), 2, `${mode}: opened a new connection after turning off`);
			const afterRecall = await core.recall(onCall, "off fact");
			assert.ok(afterRecall.ok, mode);
			if (afterRecall.ok) {
				assert.ok(afterRecall.text.includes("before off fact"), mode);
				assert.ok(afterRecall.text.includes("after off fact"), mode);
			}
		}
	});

	it("closeThing closes the caches and connections of one thing only", async () => {
		const settings = settingsOn({ skills: { choose: "all", listed: [] } });
		const other = "thing-2";
		const { core, backend, store } = await setup(settings);
		store.saveSettings(other, settings);
		backend.profile("main").memory.memory.push("first fact");
		const callA = workerCall(PLACE, settings, "shared");
		const callB = workerCall(other, settings, "shared");
		const firstA = await core.prompt(callA, []);
		const firstB = await core.prompt(callB, []);
		assert.ok(firstA.ok && firstA.text.includes("first fact"));
		assert.ok(firstB.ok && firstB.text.includes("first fact"));
		const opens = () => backend.profile("main").log.filter((entry) => entry === "open").length;
		assert.equal(opens(), 2);
		backend.profile("main").memory.memory.push("second fact");
		await core.closeThing(PLACE);
		const rebuiltA = await core.prompt(callA, []);
		assert.ok(rebuiltA.ok && rebuiltA.text.includes("second fact"));
		assert.equal(opens(), 3, "the closed thing opened a new connection");
		const keptB = await core.prompt(callB, []);
		assert.ok(keptB.ok && !keptB.text.includes("second fact"));
		const offerB = await core.offer(callB);
		assert.ok(offerB.ok && offerB.state === "ready");
		assert.equal(opens(), 3, "the other thing's cache and connection stayed");
	});
});

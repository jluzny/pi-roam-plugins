// What is written to a Hermes profile without a person (`core/decision.ts`): in "Like Hermes" only what adds saves by
// itself, for agents and reviews alike, and every other write waits. Every write path they have, then the reach of a
// saved memory and its Undo.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Change, Mode, Settings, WorkerOrigin } from "../plugin/contract.ts";
import { decideChange, type PlaceCall } from "../plugin/core/index.ts";
import type { Json, SkillChange } from "../plugin/interface.ts";
import type { Offer } from "../plugin/worker/offer.ts";
import { TOOL_NAMES, toolsFor } from "../plugin/worker/tools.ts";
import { changeCall, direct, MemoryStore, makeCore, settingsOn, skillContent, workerCall } from "./core-testing.ts";
import { seedSkill } from "./memory-backend.ts";
import { type ProviderStandIn, providerStandIn } from "./provider-standin.ts";

const PLACE = "thing-1";
const ORIGINS: readonly WorkerOrigin[] = ["agent", "review"];
const SKILL = "notes";

type World = ReturnType<typeof world>;
/** A person at the place, with its settings. */
const person = (w: World): PlaceCall => ({ thing: PLACE, settings: w.settings });

function world(mode: Mode = "like-hermes", options: Parameters<typeof providerStandIn>[0] = {}) {
	const backend = providerStandIn(options);
	const store = new MemoryStore();
	const core = makeCore(store, backend);
	// Every tool of the stand-in is allowed, so the table alone decides what runs.
	const settings: Settings = settingsOn({
		mode,
		skills: { choose: "listed", listed: [{ profile: "main", name: SKILL }] },
		providerTools: [
			"memo_remember",
			"memo_recall",
			"memo_update",
			"memo_forget",
			"memo_batch",
			"memo_shared_remember",
			"memo_shared_recall",
			"memo_stats",
		],
	});
	store.saveSettings(PLACE, settings);
	const seeded = seedSkill(backend.inner, "main", {
		name: SKILL,
		content: skillContent(SKILL, "Keep it short.\nCheck the date."),
	});
	seeded.files.set("references/a.md", "Reference text.");
	let calls = 0;
	const call = () => changeCall(PLACE, settings, "c1", `t${++calls}`);
	const rows = () => [...store.changes.values()];
	const last = (): Change => rows().at(-1)!;
	return { backend, store, core, settings, call, rows, last };
}

const remember = (w: World, args: { [key: string]: Json }, origin: WorkerOrigin = "agent") =>
	w.core.providerCall(w.call(), "memo_remember", args, origin);

const writtenSkills = (backend: ProviderStandIn) =>
	backend.inner.profile("main").log.filter((line) => line.startsWith("skills.change"));

async function memoryOf(backend: ProviderStandIn): Promise<readonly string[]> {
	const conn = await direct(backend, "main");
	const read = await conn.memory.read();
	assert.ok(read.ok);
	return read.targets.find((item) => item.target === "memory")!.entries;
}

describe("Like Hermes: memory files", () => {
	for (const origin of ORIGINS) {
		it(`${origin}: an add saves; a patch, a removal and a mixed batch wait`, async () => {
			const w = world();
			const added = await w.core.memoryChange(w.call(), "memory", [{ do: "add", text: "alpha" }], origin);
			assert.ok(added.ok && added.kind === "saved");
			for (const changes of [
				[{ do: "patch" as const, old: "alpha", text: "beta" }],
				[{ do: "remove" as const, old: "alpha" }],
				[
					{ do: "add" as const, text: "gamma" },
					{ do: "remove" as const, old: "alpha" },
				],
			]) {
				const answer = await w.core.memoryChange(w.call(), "memory", changes, origin);
				assert.ok(answer.ok && answer.kind === "waiting", JSON.stringify(changes));
			}
			assert.deepEqual(await memoryOf(w.backend), ["alpha"]);
		});
	}
});

describe("Like Hermes: skills", () => {
	const saves: ReadonlyArray<readonly [string, SkillChange[]]> = [
		[
			"create with a script",
			[
				{ do: "create", name: "fresh", content: skillContent("fresh", "Body.") },
				{ do: "write-file", name: "fresh", file: "scripts/run.sh", content: "echo hi\n" },
			],
		],
		["patch", [{ do: "patch", name: SKILL, old: "Keep it short.", text: "Keep it very short." }]],
		["write a new script", [{ do: "write-file", name: SKILL, file: "scripts/run.sh", content: "echo hi\n" }]],
		["replace a file", [{ do: "write-file", name: SKILL, file: "references/a.md", content: "New text." }]],
	];
	const waits: ReadonlyArray<readonly [string, SkillChange[]]> = [
		["remove a file", [{ do: "remove-file", name: SKILL, file: "references/a.md" }]],
		["patch text away (no Undo)", [{ do: "patch", name: SKILL, old: "Check the date.", text: "" }]],
		[
			"patch a whole file empty",
			[{ do: "patch", name: SKILL, file: "references/a.md", old: "Reference text.", text: " " }],
		],
		["write a file empty", [{ do: "write-file", name: SKILL, file: "references/a.md", content: "" }]],
		[
			"an edit together with a removal",
			[
				{ do: "patch", name: SKILL, old: "Keep it short.", text: "Keep it very short." },
				{ do: "remove-file", name: SKILL, file: "references/a.md" },
			],
		],
	];
	for (const origin of ORIGINS) {
		for (const [label, changes] of saves) {
			it(`${origin}: ${label} saves, with Undo`, async () => {
				const w = world();
				const answer = await w.core.skillChange(w.call(), changes, origin);
				assert.ok(answer.ok && answer.kind === "saved", JSON.stringify(answer));
				assert.notEqual(w.last().reverse, null);
			});
		}
		for (const [label, changes] of waits) {
			it(`${origin}: ${label} waits, and nothing is written`, async () => {
				const w = world();
				const answer = await w.core.skillChange(w.call(), changes, origin);
				assert.ok(answer.ok && answer.kind === "waiting", JSON.stringify(answer));
				assert.deepEqual(writtenSkills(w.backend), []);
			});
		}
	}

	it("marks nothing but a review's new skill, which goes to Hermes's curator", async () => {
		const w = world();
		const marks = () => w.backend.inner.profile("main").log.filter((line) => line.startsWith("skills.mark"));
		const create = (name: string): SkillChange[] => [{ do: "create", name, content: skillContent(name, "Body.") }];
		await w.core.skillChange(w.call(), create("by-agent"), "agent");
		await w.core.skillChange(w.call(), [{ do: "remove-file", name: SKILL, file: "references/a.md" }], "review");
		assert.deepEqual(marks(), []);
		await w.core.skillChange(w.call(), create("by-review"), "review");
		assert.equal(marks().length, 1);
		assert.match(marks()[0]!, /adopt/);
	});

	it("a waiting removal runs once a person approves it", async () => {
		const w = world();
		const waiting = await w.core.skillChange(
			w.call(),
			[{ do: "remove-file", name: SKILL, file: "references/a.md" }],
			"review",
		);
		assert.ok(waiting.ok && waiting.kind === "waiting");
		await w.core.approve(person(w), waiting.id, "Person");
		assert.equal(w.last().status, "saved");
		assert.equal(writtenSkills(w.backend).length, 1);
	});
});

describe("Like Hermes: provider tools", () => {
	const held: ReadonlyArray<readonly [string, string, { [key: string]: Json }]> = [
		["update", "memo_update", { memory_id: "id0001", content: "other" }],
		["forget", "memo_forget", { memory_id: "id0001" }],
		["batch", "memo_batch", {}],
		["a shared remember", "memo_shared_remember", { content: "shared" }],
		["a shared recall (unclassified)", "memo_shared_recall", { query: "x" }],
		["stats (unclassified)", "memo_stats", {}],
		["a remember that sets an expiry", "memo_remember", { content: "x", scope: "global", valid_until: "2000-01-01" }],
		["a remember with an unknown argument", "memo_remember", { content: "x", scope: "global", memory_id: "id0001" }],
		["a remember for this conversation only", "memo_remember", { content: "x", scope: "session" }],
	];
	for (const origin of ORIGINS) {
		for (const [label, name, args] of held) {
			// A review's remember is stored for the whole profile whatever it says (below).
			if (origin === "review" && label === "a remember for this conversation only") continue;
			it(`${origin}: ${label} waits, and the provider is not called`, async () => {
				const w = world();
				w.backend.seed("seeded");
				const answer = await w.core.providerCall(w.call(), name, args, origin);
				assert.ok(answer.ok && answer.kind === "waiting", JSON.stringify(answer));
				assert.deepEqual(w.backend.calls, []);
				assert.equal(w.backend.entries.size, 1);
			});
		}
		it(`${origin}: a remember saves, and a recall runs unlogged`, async () => {
			const w = world();
			const saved = await remember(w, { content: "a new fact", scope: "global", importance: 0.6 }, origin);
			assert.ok(saved.ok && saved.kind === "done", JSON.stringify(saved));
			const rows = w.rows().length;
			const recalled = await w.core.providerCall(w.call(), "memo_recall", { query: "fact" }, origin);
			assert.ok(recalled.ok && recalled.kind === "done");
			assert.equal(w.rows().length, rows);
		});
	}

	for (const mode of ["ask-first", "manual"] as const) {
		it(`${mode}: every write waits, a remember too`, async () => {
			const w = world(mode);
			for (const origin of ORIGINS) {
				const answer = await remember(w, { content: "a fact", scope: "global" }, origin);
				assert.ok(answer.ok && answer.kind === "waiting");
				const file = await w.core.memoryChange(w.call(), "memory", [{ do: "add", text: "a" }], origin);
				assert.ok(file.ok && file.kind === "waiting");
			}
			assert.deepEqual(w.backend.calls, []);
		});
	}

	it("only a tool named <provider>_remember counts as an addition, <provider>_recall as a read", () => {
		const decide = (tool: string) =>
			decideChange({
				part: "provider",
				mode: "like-hermes",
				origin: "agent",
				tool,
				args: { content: "x" },
				parameters: { type: "object", properties: { content: { type: "string" } } },
			});
		assert.equal(decide("memo_remember"), "save");
		assert.equal(decide("memo_recall"), "run-unlogged");
		for (const tool of [
			"memo_shared_remember",
			"memo_remember_canonical",
			"memo_remember_media",
			"memo_forget_and_recall",
			"remember",
			"memo_retain",
			"memo_apply_pending",
			"memo_sleep",
			"memo_import",
		]) {
			assert.equal(decide(tool), "wait", tool);
		}
	});
});

describe("a saved memory reaches the whole profile", () => {
	it("a review's remember is stored global when the provider has a scope", async () => {
		const w = world();
		const saved = await remember(w, { content: "learned" }, "review");
		assert.ok(saved.ok && saved.kind === "done");
		assert.deepEqual(
			[...w.backend.entries.values()].map((entry) => entry.scope),
			["global"],
		);
		assert.deepEqual(w.last().forward, { name: "memo_remember", args: { content: "learned", scope: "global" } });
	});

	it("also when it waits in Ask first and a person approves it", async () => {
		const w = world("ask-first");
		const waiting = await remember(w, { content: "learned" }, "review");
		assert.ok(waiting.ok && waiting.kind === "waiting");
		await w.core.approve(person(w), waiting.id);
		assert.deepEqual(
			[...w.backend.entries.values()].map((entry) => entry.scope),
			["global"],
		);
	});

	it("also a review's remember that already waited without a scope", async () => {
		const w = world("ask-first");
		const waiting = await remember(w, { content: "learned before" }, "review");
		assert.ok(waiting.ok && waiting.kind === "waiting");
		const row = w.last();
		w.store.changes.set(row.key, { ...row, forward: { name: "memo_remember", args: { content: "learned before" } } });
		await w.core.approve(person(w), waiting.id);
		assert.deepEqual(
			[...w.backend.entries.values()].map((entry) => entry.scope),
			["global"],
		);
		assert.deepEqual(w.last().forward, {
			name: "memo_remember",
			args: { content: "learned before", scope: "global" },
		});
	});

	it("the same review call again answers from the log, not a second entry", async () => {
		const w = world();
		const again = changeCall(PLACE, w.settings, "c1", "same");
		const first = await w.core.providerCall(again, "memo_remember", { content: "once" }, "review");
		const second = await w.core.providerCall(again, "memo_remember", { content: "once" }, "review");
		assert.deepEqual(second, first);
		assert.equal(w.backend.entries.size, 1);
		assert.equal(w.rows().length, 1);
	});

	it("a provider without a scope field gets the call as it is", async () => {
		const w = world("like-hermes", { scope: false });
		for (const origin of ORIGINS) {
			const saved = await remember(w, { content: `from ${origin}` }, origin);
			assert.ok(saved.ok && saved.kind === "done", JSON.stringify(saved));
		}
		for (const each of w.backend.calls.filter((call) => call.name === "memo_remember")) {
			assert.ok(!("scope" in each.args));
		}
	});

	it("an agent's remember must say its scope", async () => {
		for (const mode of ["like-hermes", "ask-first"] as const) {
			const w = world(mode);
			const answer = await remember(w, { content: "a fact" });
			assert.ok(!answer.ok);
			assert.equal(answer.reason, "invalid");
			assert.match(answer.message, /scope/);
			assert.deepEqual(w.backend.calls, []);
			assert.equal(w.rows().length, 0);
		}
	});
});

describe("Undo of a saved remember", () => {
	const saveOne = async (w: World, content = "a new fact") => {
		const saved = await remember(w, { content, scope: "global" }, "review");
		assert.ok(saved.ok && saved.kind === "done", JSON.stringify(saved));
		return w.last();
	};

	it("forgets exactly the entry it created", async () => {
		const w = world();
		const other = w.backend.seed("another entry");
		const row = await saveOne(w);
		assert.notEqual(row.reverse, null);
		const undone = await w.core.undo(person(w), row.id, "Person");
		assert.ok(undone.ok, JSON.stringify(undone));
		assert.deepEqual([...w.backend.entries.keys()], [other]);
		assert.equal(w.store.changeById(row.id)!.status, "undone");
		assert.ok((await w.core.undo(person(w), row.id)).ok);
		assert.equal(w.backend.writes().filter((name) => name === "memo_forget").length, 1);
	});

	for (const [label, agoMs] of [
		["long ago", 3_600_000],
		["just now", 0],
	] as const) {
		it(`offers no Undo when the provider answers an entry made ${label} by someone else`, async () => {
			const w = world();
			const there = w.backend.seed("already known", agoMs);
			const row = await saveOne(w, "already known");
			assert.equal(row.status, "saved");
			assert.equal(row.reverse, null);
			const undone = await w.core.undo(person(w), row.id);
			assert.ok(!undone.ok);
			assert.equal(undone.reason, "unsupported");
			assert.ok(w.backend.entries.has(there));
		});
	}

	it("offers no Undo on the second of two identical saves, and keeps the first one's", async () => {
		const w = world();
		const first = await saveOne(w);
		const second = await saveOne(w);
		assert.notEqual(first.reverse, null);
		assert.equal(second.reverse, null);
		assert.equal(w.backend.entries.size, 1);
	});

	it("offers no Undo when the provider can't show the entry", async () => {
		const w = world("like-hermes", { get: false });
		const row = await saveOne(w);
		assert.equal(row.status, "saved");
		assert.equal(row.reverse, null);
	});

	it("never deletes an entry that was changed since", async () => {
		const w = world();
		const row = await saveOne(w);
		const [id] = [...w.backend.entries.keys()];
		w.backend.entries.get(id!)!.content = "changed by Hermes";
		const undone = await w.core.undo(person(w), row.id);
		assert.ok(!undone.ok);
		assert.equal(undone.reason, "outdated");
		assert.ok(w.backend.entries.has(id!));
		assert.equal(w.store.changeById(row.id)!.status, "saved");
	});

	it("counts an entry that is gone already as undone, without deleting", async () => {
		const w = world();
		const row = await saveOne(w);
		w.backend.entries.clear();
		assert.ok((await w.core.undo(person(w), row.id)).ok);
		assert.deepEqual(w.backend.writes(), ["memo_remember"]);
		assert.equal(w.store.changeById(row.id)!.status, "undone");
	});

	it("works after a restart, from the log alone", async () => {
		const w = world();
		const row = await saveOne(w);
		const restarted = makeCore(w.store, w.backend);
		assert.ok((await restarted.undo(person(w), row.id)).ok);
		assert.equal(w.backend.entries.size, 0);
	});

	it("is there for a remember a person approved", async () => {
		const w = world("ask-first");
		const waiting = await remember(w, { content: "approved fact", scope: "session" });
		assert.ok(waiting.ok && waiting.kind === "waiting");
		await w.core.approve(person(w), waiting.id);
		assert.notEqual(w.last().reverse, null);
		assert.ok((await w.core.undo(person(w), waiting.id)).ok);
		assert.equal(w.backend.entries.size, 0);
	});

	it("goes to no other profile", async () => {
		const w = world();
		const row = await saveOne(w);
		w.store.saveSettings(PLACE, { ...w.settings, profile: "second" });
		const undone = await w.core.undo(person(w), row.id);
		assert.ok(!undone.ok);
		assert.equal(w.backend.entries.size, 1);
	});
});

describe("what a review reads before it saves", () => {
	it("is told the provider's recall tool, also when the place doesn't allow it to agents", async () => {
		const w = world("like-hermes", { noFiles: true });
		const settings = { ...w.settings, providerTools: ["memo_remember"] };
		w.store.saveSettings(PLACE, settings);
		const review = await w.core.review(workerCall(PLACE, settings, "c1"));
		assert.ok(review.ok);
		assert.equal(review.remember, "memo_remember");
		assert.equal(review.recall, "memo_recall");
		w.backend.seed("known fact");
		const recalled = await w.core.providerCall(
			changeCall(PLACE, settings, "c1", "r1"),
			"memo_recall",
			{ query: "fact" },
			"review",
		);
		assert.ok(recalled.ok && recalled.kind === "done");
		const agent = await w.core.providerCall(
			changeCall(PLACE, settings, "c1", "r2"),
			"memo_recall",
			{ query: "fact" },
			"agent",
		);
		assert.ok(!agent.ok);
	});

	it("never takes a shared remember for the profile's own", async () => {
		const w = world("like-hermes", { noFiles: true });
		const settings = { ...w.settings, providerTools: ["memo_shared_remember"] };
		w.store.saveSettings(PLACE, settings);
		const review = await w.core.review(workerCall(PLACE, settings, "c1"));
		assert.ok(review.ok);
		assert.equal(review.remember, null);
	});
});

describe("what the agents' tools say", () => {
	const offer = (mode: Mode, scoped: boolean): Offer => ({
		ok: true,
		state: "ready",
		mode,
		files: ["memory"],
		skills: true,
		search: false,
		providerTools: [
			{
				name: "memo_remember",
				description: "Store.",
				parameters: { type: "object", properties: { content: {}, ...(scoped ? { scope: {} } : {}) } },
			},
		],
	});
	const descriptions = (of: Offer) =>
		Object.fromEntries(toolsFor(of).map((tool) => [tool.name, tool.description])) as { [name: string]: string };

	it("memory_call asks for the scope where the remember tool has one", () => {
		for (const mode of ["ask-first", "like-hermes"] as const) {
			const text = descriptions(offer(mode, true))[TOOL_NAMES.memoryCall]!;
			assert.match(text, /always pass `scope`/);
			assert.match(text, /every session/);
		}
		assert.doesNotMatch(descriptions(offer("ask-first", false))[TOOL_NAMES.memoryCall]!, /always pass `scope`/);
	});

	it("in Like Hermes each change tool says what waits", () => {
		const like = descriptions(offer("like-hermes", true));
		for (const name of [TOOL_NAMES.memoryCall, TOOL_NAMES.memoryChange, TOOL_NAMES.skillChange]) {
			assert.match(like[name]!, /waits? for a person/i, name);
			assert.match(like[name]!, /Like Hermes/, name);
		}
		const ask = descriptions(offer("ask-first", true));
		assert.doesNotMatch(ask[TOOL_NAMES.memoryChange]!, /Like Hermes/);
	});
});

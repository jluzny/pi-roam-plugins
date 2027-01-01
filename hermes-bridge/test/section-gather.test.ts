// The prompt section when gathering takes longer than the wait (a real skill list takes about a second): the load
// goes on and its result is used by a later request, one load at a time per conversation, never a late result for an
// old setting, a long first wait per place (a cold start), a short one once an attempt failed or timed out until a
// load succeeds, and a line in the log without content.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { Settings } from "../plugin/contract.ts";
import { Core, type CoreOptions } from "../plugin/core/index.ts";
import type { Backend, Result, Skill } from "../plugin/interface.ts";
import { createProfilesBackend, TEST_BACKEND, TEST_BACKEND_ENV } from "../plugin/server/backend.ts";
import { MemoryStore, settingsOn, skillContent, workerCall } from "./core-testing.ts";
import { type MemoryBackend, memoryBackend, seedSkill } from "./memory-backend.ts";

const PLACE = "place-1";
const LOADING = /Loading profile "[a-z]+" memory and skills/;
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

type SkillList = Result<{ skills: Skill[] }>;
type Slow = {
	readonly backend: Backend;
	readonly inner: MemoryBackend;
	/** `skills.list` calls, by profile, in order. */
	readonly lists: string[];
	/** Profiles opened, in order. */
	readonly opens: string[];
	/** Holds every `skills.list` until the returned function is called. */
	hold(): () => void;
	/** How long `open` takes. */
	openMs: number;
	/** How long `skills.list` takes. */
	listMs: number;
	/** When set, `skills.list` answers this instead. */
	listAnswer: SkillList | undefined;
	/** When set, `skills.list` throws. */
	listThrows: boolean;
};

function slowBackend(): Slow {
	const inner = memoryBackend();
	seedSkill(inner, "main", { name: "notes", content: skillContent("notes", "Write short notes.", "Writes notes.") });
	seedSkill(inner, "other", { name: "maps", content: skillContent("maps", "Draw maps.", "Draws maps.") });
	let gate: Promise<void> | undefined;
	const slow: Slow = {
		inner,
		lists: [],
		opens: [],
		openMs: 0,
		listMs: 0,
		listAnswer: undefined,
		listThrows: false,
		hold() {
			let release!: () => void;
			gate = new Promise<void>((resolve) => {
				release = resolve;
			});
			return () => {
				gate = undefined;
				release();
			};
		},
		backend: {
			name: "slow",
			async open(at) {
				const profile = (at.config as { profile: string }).profile;
				if (slow.openMs > 0) await sleep(slow.openMs);
				const opened = await inner.open(at);
				if (!opened.ok) return opened;
				slow.opens.push(profile);
				const connection = opened.connection;
				return {
					ok: true,
					info: opened.info,
					connection: {
						close: () => connection.close(),
						memory: connection.memory,
						sessions: connection.sessions,
						skills: {
							...connection.skills,
							list: async (options) => {
								slow.lists.push(profile);
								const held = gate;
								if (held !== undefined) await held;
								if (slow.listMs > 0) await sleep(slow.listMs);
								if (slow.listThrows) throw new Error("boom while listing notes");
								return slow.listAnswer ?? connection.skills.list(options);
							},
						},
					},
				};
			},
		},
	};
	return slow;
}

const ALL = settingsOn({ skills: { choose: "all", listed: [] } });

function setup(options: Partial<CoreOptions> = {}, settings: Settings = ALL) {
	const slow = slowBackend();
	const store = new MemoryStore();
	const lines: string[] = [];
	const core = new Core({
		store,
		backend: slow.backend,
		sectionWaitMs: 20,
		firstWaitMs: 20,
		log: (line) => lines.push(line),
		...options,
	});
	store.saveSettings(PLACE, settings);
	return { slow, store, core, lines, settings };
}

async function timed<T>(run: () => Promise<T>): Promise<{ value: T; ms: number }> {
	const started = performance.now();
	const value = await run();
	return { value, ms: Math.round(performance.now() - started) };
}

async function section(core: Core, settings: Settings, conversation = "c1"): Promise<string> {
	const answer = await core.prompt(workerCall(PLACE, settings, conversation), ["read"]);
	assert.ok(answer.ok, JSON.stringify(answer));
	return answer.text;
}

describe("the prompt section when gathering is slower than the wait", () => {
	it("keeps the late result: a later request gets the section", async () => {
		const { slow, core, settings } = setup();
		slow.listMs = 80;
		assert.match(await section(core, settings), LOADING);
		await sleep(150);
		const text = await section(core, settings);
		assert.match(text, /## Skills\n- notes: Writes notes\./);
		assert.equal(await section(core, settings), text);
		assert.deepEqual(slow.lists, ["main"], "one gather in all");
	});

	it("runs one gather at a time per conversation", async () => {
		const { slow, core, settings } = setup();
		const release = slow.hold();
		for (let i = 0; i < 3; i++) assert.match(await section(core, settings), LOADING);
		const together = await Promise.all([section(core, settings), section(core, settings)]);
		for (const text of together) assert.match(text, LOADING);
		assert.deepEqual(slow.lists, ["main"]);
		release();
		await sleep(30);
		const ready = await Promise.all([section(core, settings), section(core, settings)]);
		assert.match(ready[0]!, /- notes/);
		assert.equal(ready[1], ready[0]);
		assert.deepEqual(slow.lists, ["main"]);
	});

	it("never uses a late result for an old profile", async () => {
		const { slow, core, settings } = setup();
		const release = slow.hold();
		assert.match(await section(core, settings), LOADING);
		assert.ok((await core.setSettings(PLACE, { profile: "other" })).ok);
		release();
		await sleep(30);
		const text = await section(core, { ...settings, profile: "other" });
		assert.match(text, /- maps/);
		assert.ok(!text.includes("notes"));
		assert.deepEqual(slow.lists, ["main", "other"]);
	});

	it("never serves a section built for other settings", async () => {
		const { core, settings } = setup();
		assert.match(await section(core, settings), /- notes/);
		// A request with other settings that no `setSettings` announced (a change racing a running request).
		const text = await section(core, { ...settings, profile: "other" });
		assert.match(text, /- maps/);
		assert.ok(!text.includes("notes"), text);
	});

	it("keeps nothing when the place is turned off while it loads", async () => {
		const { slow, core, settings } = setup();
		const release = slow.hold();
		assert.match(await section(core, settings), LOADING);
		assert.ok((await core.setSettings(PLACE, { backend: "off" })).ok);
		release();
		await sleep(30);
		assert.equal(await section(core, { ...settings, backend: "off" }), "");
		assert.ok((await core.setSettings(PLACE, { backend: "hermes" })).ok);
		slow.inner.profile("main").skills.clear();
		assert.ok(!(await section(core, settings)).includes("notes"));
		assert.deepEqual(slow.lists, ["main", "main"]);
	});

	it("opens nothing more for a conversation that was closed while it loads", async () => {
		const settings = settingsOn({
			skills: {
				choose: "listed",
				listed: [
					{ profile: "main", name: "notes" },
					{ profile: "other", name: "maps" },
				],
			},
		});
		const { slow, core } = setup({}, settings);
		const release = slow.hold();
		assert.match(await section(core, settings), LOADING);
		await core.closeConversation(PLACE, "session-1", "c1");
		release();
		await sleep(30);
		assert.deepEqual(slow.opens, ["main"]);
	});

	it("does not keep a late failure: the next request gathers again", async () => {
		const { slow, core, settings } = setup();
		slow.listMs = 60;
		slow.listAnswer = { ok: false, reason: "refused", message: "curator failed for notes" };
		assert.match(await section(core, settings), LOADING);
		await sleep(120);
		slow.listAnswer = undefined;
		slow.listMs = 0;
		assert.match(await section(core, settings), /- notes/);
		assert.deepEqual(slow.lists, ["main", "main"]);
	});

	it("waits for a cold start on the first request, also before any offer", async () => {
		const { slow, core, settings } = setup({ firstWaitMs: 2_000 });
		slow.openMs = 100;
		slow.listMs = 80;
		assert.match(await section(core, settings), /- notes/);
	});

	it("waits for a cold start in the offer too: the tools come with the first section", async () => {
		const { slow, core, settings } = setup({ firstWaitMs: 2_000 });
		slow.openMs = 100;
		const offer = await core.offer(workerCall(PLACE, settings, "0"));
		assert.ok(offer.ok && offer.state === "ready", JSON.stringify(offer));
	});

	it("after an attempt timed out, the place waits short until a load succeeds", async () => {
		const { slow, core, settings } = setup({ firstWaitMs: 300 });
		const release = slow.hold();
		assert.ok((await timed(() => section(core, settings))).ms >= 290, "the first attempt waits long");
		// Another conversation of the place, and its offer with a backend that is slow to open.
		assert.ok((await timed(() => section(core, settings, "c2"))).ms < 150, "a new conversation waits short");
		slow.openMs = 500;
		const offer = await timed(() => core.offer(workerCall(PLACE, settings, "c3")));
		assert.ok(offer.ms < 150 && offer.value.ok && offer.value.state === "loading", `${offer.ms} ms`);
		slow.openMs = 0;
		release();
		await sleep(30);
		// A load succeeded: the next first request waits long again.
		slow.listMs = 80;
		assert.match(await section(core, settings, "c4"), /- notes/);
	});

	it("after a failed attempt waits short, until the settings change", async () => {
		const { slow, core, settings } = setup({ firstWaitMs: 400 });
		slow.listMs = 100;
		slow.listAnswer = { ok: false, reason: "refused", message: "curator failed" };
		assert.match(await section(core, settings), LOADING);
		slow.listAnswer = undefined;
		const release = slow.hold();
		// Closing a conversation changes nothing about the place.
		await core.closeConversation(PLACE, "session-1", "c1");
		assert.ok((await timed(() => section(core, settings, "c2"))).ms < 150);
		release();
		assert.ok((await core.setSettings(PLACE, { profile: "other" })).ok);
		assert.match(await section(core, { ...settings, profile: "other" }, "c2"), /- maps/);
	});

	it("an offer that timed out makes the section wait short", async () => {
		const { slow, core, settings } = setup({ firstWaitMs: 300 });
		slow.openMs = 600;
		const offer = await timed(() => core.offer(workerCall(PLACE, settings, "0")));
		assert.ok(offer.ms >= 290 && offer.value.ok && offer.value.state === "loading", `${offer.ms} ms`);
		const first = await timed(() => section(core, settings, "0"));
		assert.match(first.value, LOADING);
		assert.ok(first.ms < 150, `${first.ms} ms`);
	});

	it("logs why the section is not ready, once, without content", async () => {
		const { slow, core, lines, settings } = setup();
		const release = slow.hold();
		await section(core, settings);
		await section(core, settings);
		assert.equal(lines.length, 1, lines.join("\n"));
		assert.match(lines[0]!, /^hermes-bridge: prompt section not ready after \d+ ms \(waiting for skills\.list\)/);
		release();
		await sleep(30);
		assert.equal(lines.length, 2, lines.join("\n"));
		assert.match(lines[1]!, /^hermes-bridge: prompt section ready after \d+ ms/);
		await section(core, settings);
		assert.equal(lines.length, 2);
		assert.ok(!lines.join("\n").includes("notes"));
	});

	it("logs a failing gather once, by step and reason only", async () => {
		const { slow, core, lines, settings } = setup();
		slow.listAnswer = { ok: false, reason: "refused", message: "curator failed for notes" };
		for (let i = 0; i < 3; i++) assert.match(await section(core, settings), LOADING);
		assert.equal(lines.length, 1, lines.join("\n"));
		assert.match(lines[0]!, /^hermes-bridge: prompt section not ready: skills\.list failed \(refused\) after \d+ ms/);
		assert.ok(!lines[0]!.includes("notes") && !lines[0]!.includes("curator failed"));
	});

	it("gives up a load when a created name is removed, also one of another profile", async () => {
		const settings = settingsOn({ skills: { choose: "listed", listed: [{ profile: "main", name: "notes" }] } });
		const { slow, store, core } = setup({}, settings);
		const maps = { profile: "other", name: "maps" };
		for (const [conversation, finished] of [
			["finished", true],
			["running", false],
		] as const) {
			store.addCreated(PLACE, maps);
			const release = slow.hold();
			assert.match(await section(core, settings, conversation), LOADING);
			if (finished) release();
			await sleep(30);
			assert.ok((await core.removeCreated(PLACE, maps)).ok);
			release();
			await sleep(30);
			const text = await section(core, settings, conversation);
			assert.match(text, /- notes/, conversation);
			assert.ok(!text.includes("maps"), `${conversation}: ${text}`);
		}
	});

	it("gives up a load when a skill is created or its creation undone meanwhile", async () => {
		const settings = settingsOn({
			mode: "like-hermes",
			skills: { choose: "listed", listed: [{ profile: "main", name: "notes" }] },
		});
		const { slow, core } = setup({}, settings);
		slow.listMs = 60;
		assert.match(await section(core, settings, "before"), LOADING);
		await sleep(100);
		const made = await core.skillChange(
			{ ...workerCall(PLACE, settings, "maker"), toolCall: "t1" },
			[{ do: "create", name: "plans", content: skillContent("plans", "Plan.", "Makes plans.") }],
			"agent",
		);
		assert.ok(made.ok && made.kind === "saved", JSON.stringify(made));
		slow.listMs = 0;
		assert.match(await section(core, settings, "before"), /- plans/);

		slow.listMs = 60;
		assert.match(await section(core, settings, "after"), LOADING);
		await sleep(100);
		assert.ok((await core.undo({ thing: PLACE, settings }, made.id)).ok);
		slow.listMs = 0;
		assert.ok(!(await section(core, settings, "after")).includes("plans"));
	});

	it("gives a waiting request nothing of a load that is dropped meanwhile", async () => {
		const settings = settingsOn({ skills: { choose: "listed", listed: [{ profile: "main", name: "notes" }] } });
		const { slow, store, core } = setup({ sectionWaitMs: 300 }, settings);
		seedSkill(slow.inner, "main", { name: "drafts", content: skillContent("drafts", "Draft.", "Drafts.") });
		const drafts = { profile: "main", name: "drafts" };
		store.addCreated(PLACE, drafts);
		const release = slow.hold();
		const waiting = section(core, settings);
		await sleep(30);
		// Gives the load up and leaves its backend calls working: they answer with the old names.
		assert.ok((await core.removeCreated(PLACE, drafts)).ok);
		release();
		assert.match(await waiting, LOADING);
		const text = await section(core, settings);
		assert.ok(text.includes("- notes") && !text.includes("drafts"), text);
	});

	it("opens nothing when closed before the load reached the backend", async () => {
		const { slow, store, core, settings } = setup();
		const listCreated = store.listCreated.bind(store);
		store.listCreated = (async (thing: string) => {
			await sleep(60);
			return listCreated(thing);
		}) as never;
		assert.match(await section(core, settings), LOADING);
		await core.closeConversation(PLACE, "session-1", "c1");
		await sleep(90);
		assert.deepEqual(slow.opens, []);
	});

	it("answers a throwing backend with the loading line, logs no content and tries again", async () => {
		const { slow, core, lines, settings } = setup();
		slow.listThrows = true;
		assert.match(await section(core, settings), LOADING);
		assert.equal(lines.length, 1, lines.join("\n"));
		assert.match(lines[0]!, /^hermes-bridge: prompt section not ready: skills\.list failed \(refused\) after \d+ ms/);
		assert.ok(!lines[0]!.includes("boom") && !lines[0]!.includes("notes"));
		slow.listThrows = false;
		assert.match(await section(core, settings), /- notes/);
	});

	it("opens nothing once the plugin stopped, also for an open that was under way", async () => {
		let opens = 0;
		const inner = memoryBackend();
		let release!: () => void;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		process.env[TEST_BACKEND_ENV] = "memory";
		(globalThis as Record<symbol, unknown>)[TEST_BACKEND] = {
			name: "counting",
			open: (at: Parameters<Backend["open"]>[0]) => {
				opens++;
				return inner.open(at);
			},
		};
		try {
			const backend = createProfilesBackend({
				isOff: async () => {
					await gate;
					return false;
				},
				signal: () => undefined,
			});
			const core = new Core({ store: new MemoryStore(), backend, sectionWaitMs: 20 });
			assert.match(await section(core, ALL), LOADING);
			// The server facet's order at plugin stop.
			await core.close();
			await backend.close();
			release();
			await sleep(30);
			assert.equal(opens, 0);
			const later = await backend.open({ place: PLACE, conversation: "c", config: { profile: "main" } });
			assert.equal(later.ok, false);
			assert.equal(opens, 0);
		} finally {
			delete (globalThis as Record<symbol, unknown>)[TEST_BACKEND];
			delete process.env[TEST_BACKEND_ENV];
		}
	});
});

// The rules for an agent's changes to the settings (`core/agent.ts`: nothing an agent does loosens what may happen
// without a person), read-only skills, "all" with other profiles' listed skills, and waiting changes across a profile
// change. Core only, on the in-memory backend.

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import type { Settings } from "../plugin/contract.ts";
import {
	agentLoosening,
	decideChange,
	mergeSettings,
	type PlaceCall,
	protectedByFolder,
	toolWidening,
	usableSkillChoice,
} from "../plugin/core/index.ts";
import type { Backend, SkillChange } from "../plugin/interface.ts";
import {
	changeCall,
	direct,
	MemoryStore,
	makeCore,
	settingsOn,
	skillContent,
	useSettings,
	workerCall,
} from "./core-testing.ts";
import { type MemoryBackend, memoryBackend, seedSkill } from "./memory-backend.ts";

const PLACE = "thing-1";

const settings = (partial?: Partial<Settings>): Settings => settingsOn(partial);
const listed = (...entries: Array<[string, string, boolean?]>): Settings["skills"] => ({
	choose: "listed",
	listed: entries.map(([profile, name, readOnly]) => ({ profile, name, ...(readOnly ? { readOnly } : {}) })),
});
const all = (...entries: Array<[string, string, boolean?]>): Settings["skills"] => ({
	...listed(...entries),
	choose: "all",
});

function seed(backend: MemoryBackend, profile: string, name: string, body = `Body of ${name}.`): void {
	seedSkill(backend, profile, { name, content: skillContent(name, body) });
}

/** The skill changes that reached profile `name`'s backend. */
const writes = (backend: MemoryBackend, name: string): string[] =>
	backend.profile(name).log.filter((entry) => entry.startsWith("skills.change") || entry.startsWith("skills.mark"));

async function world(patch: Partial<Settings>) {
	const backend = memoryBackend();
	const store = new MemoryStore();
	const core = makeCore(store, backend);
	const current = settings(patch);
	store.saveSettings(PLACE, current);
	return { backend, store, core, settings: current };
}

const patchOf = (name: string): SkillChange[] => [{ do: "patch", name, old: `Body of ${name}.`, text: "Changed." }];

describe("an agent never loosens the settings", () => {
	it("Manual writes exactly what Ask first writes without approval: nothing", () => {
		const change = [{ do: "add", text: "x" }] as const;
		for (const origin of ["agent", "review"] as const) {
			const decisions = (mode: Settings["mode"]) => [
				decideChange({ part: "memory", mode, origin, changes: [...change] }),
				decideChange({ part: "skills", mode, origin }),
				decideChange({ part: "provider", mode, origin, tool: "memory_remember" }),
				decideChange({ part: "provider", mode, origin, tool: "memory_forget" }),
				decideChange({ part: "provider", mode, origin, tool: "memory_recall" }),
			];
			assert.deepEqual(decisions("manual"), ["wait", "wait", "wait", "wait", "run-unlogged"]);
			assert.deepEqual(decisions("ask-first"), decisions("manual"));
		}
	});

	it("refuses like-hermes from ask-first and manual; allows tightening and keeping", () => {
		for (const from of ["ask-first", "manual"] as const) {
			assert.match(
				agentLoosening(settings({ mode: from }), settings({ mode: "like-hermes" }))!,
				/a person.*Settings/i,
			);
		}
		assert.equal(agentLoosening(settings({ mode: "ask-first" }), settings({ mode: "manual" })), null);
		assert.equal(agentLoosening(settings({ mode: "manual" }), settings({ mode: "ask-first" })), null);
		assert.equal(agentLoosening(settings({ mode: "like-hermes" }), settings({ mode: "ask-first" })), null);
		assert.equal(agentLoosening(settings({ mode: "like-hermes" }), settings({ mode: "like-hermes" })), null);
	});

	it("refuses clearing a read-only flag, removing its entry, or moving it to another profile", () => {
		const base = settings({ skills: listed(["main", "a", true], ["main", "b"]) });
		const refused = (skills: Settings["skills"]) =>
			assert.match(agentLoosening(base, settings({ skills }))!, /read-only.*"a"/i);
		refused(listed(["main", "a"], ["main", "b"]));
		refused(listed(["main", "b"]));
		refused(listed(["other", "a", true], ["main", "b"]));
		refused(all());
		const ok = (skills: Settings["skills"]) => assert.equal(agentLoosening(base, settings({ skills })), null);
		ok(listed(["main", "a", true]));
		ok(all(["main", "a", true]));
		ok(listed(["main", "a", true], ["main", "b", true], ["other", "c"]));
	});

	it("in Like Hermes also refuses widening where changes are saved without a person", () => {
		const base = settings({ mode: "like-hermes", skills: listed(["main", "a"], ["main", "r", true]) });
		const refused = (next: Partial<Settings>) =>
			assert.match(agentLoosening(base, { ...base, ...next })!, /Like Hermes/);
		refused({ profile: "other" });
		refused({ skills: all(["main", "r", true]) });
		refused({ skills: listed(["main", "a"], ["main", "r", true], ["main", "b"]) });
		refused({ skills: listed(["main", "a"], ["main", "r", true], ["other", "b"]) });
		assert.match(agentLoosening({ ...base, backend: "off" }, base)!, /Like Hermes/);
		const ok = (next: Partial<Settings>) => assert.equal(agentLoosening(base, { ...base, ...next }), null);
		ok({ backend: "off" });
		ok({ profile: "" });
		ok({ skills: listed(["main", "r", true]) });
		ok({ skills: listed(["main", "a"], ["main", "r", true], ["other", "b", true]) });
		ok({ mode: "ask-first", profile: "other" });
		// Under "all" every main-profile skill is writable already.
		const every = settings({ mode: "like-hermes", skills: all() });
		assert.equal(agentLoosening(every, { ...every, skills: listed(["main", "a"]) }), null);
	});

	it("lets an agent narrow the provider tools only", () => {
		const asked = (providerTools: string[] | null) => ({ mode: "ask-first" as const, providerTools });
		const tools = ["memory_remember", "memory_recall", "memory_update", "memory_forget", "memory_admin"].map(
			(name) => ({ name }),
		);
		const refused = (base: string[] | null, next: string[] | null, offered: typeof tools | null = tools) =>
			assert.match(toolWidening(asked(base), asked(next), offered)!, /provider tool/i);
		const ok = (base: string[] | null, next: string[] | null, offered: typeof tools | null = tools) =>
			assert.equal(toolWidening(asked(base), asked(next), offered), null);
		ok(null, null, null);
		ok(null, []);
		ok(null, ["memory_recall"]);
		ok(null, ["memory_forget", "memory_recall"]);
		refused(null, ["memory_admin"]);
		refused(null, ["memory_recall", "memory_admin"]);
		refused(null, ["memory_later"]);
		ok(["memory_recall"], ["memory_recall"], null);
		ok(["memory_recall", "memory_admin"], ["memory_admin"], null);
		ok(["memory_recall"], [], null);
		refused(["memory_recall"], ["memory_recall", "memory_forget"]);
		// The four defaults are wider than a narrowed list.
		refused(["memory_recall"], null);
		ok(["memory_recall", "memory_remember", "memory_update", "memory_forget"], null);
		// Without the provider's tool names nothing can be shown to be narrower.
		refused(["memory_recall"], null, null);
		refused(["memory_recall"], null, []);
		refused(null, ["memory_recall"], null);
	});

	it("in Like Hermes no choice is every tool: keeping it is fine, naming more than an explicit list is not", () => {
		const tools = ["memory_remember", "memory_recall", "memory_sleep"].map((name) => ({ name }));
		const like = (providerTools: string[] | null) => ({ mode: "like-hermes" as const, providerTools });
		assert.equal(toolWidening(like(null), like(["memory_sleep"]), tools), null);
		assert.equal(toolWidening(like(null), { mode: "ask-first", providerTools: null }, tools), null);
		assert.match(toolWidening(like(["memory_recall"]), like(null), tools)!, /provider tool/i);
		assert.match(toolWidening(like(["memory_recall"]), like(["memory_sleep"]), tools)!, /provider tool/i);
	});

	it("keeps a read-only flag a change leaves out; false clears it", () => {
		const current = settings({ skills: listed(["main", "a", true], ["main", "b"]) });
		const kept = mergeSettings(current, { skills: listed(["main", "a"], ["main", "b"]) });
		assert.deepEqual(kept.skills, current.skills);
		const cleared = mergeSettings(current, {
			skills: { choose: "listed", listed: [{ profile: "main", name: "a", readOnly: false }] },
		});
		assert.deepEqual(cleared.skills, listed(["main", "a"]));
		assert.deepEqual(mergeSettings(current, { mode: "manual" }).skills, current.skills);
	});
});

describe("read-only skills", () => {
	const protect = async (origin: "agent" | "review") => {
		const w = await world({ mode: "like-hermes", skills: listed(["main", "ro", true], ["main", "rw"]) });
		seed(w.backend, "main", "ro");
		seed(w.backend, "main", "rw");
		w.backend.profile("main").skills.get("ro")!.files.set("references/a.md", "A.");
		const attempts: SkillChange[][] = [
			patchOf("ro"),
			[{ do: "write-file", name: "ro", file: "references/b.md", content: "B." }],
			[{ do: "write-file", name: "ro", file: "references/a.md", content: "B." }],
			[{ do: "patch", name: "ro", file: "references/a.md", old: "A.", text: "B." }],
			[{ do: "remove-file", name: "ro", file: "references/a.md" }],
		];
		for (const [index, changes] of attempts.entries()) {
			const answer = await w.core.skillChange(changeCall(PLACE, w.settings, "c", `t${index}`), changes, origin);
			assert.equal(answer.ok, false, `attempt ${index}`);
			if (!answer.ok) assert.match(answer.message, /"ro" is read-only/);
		}
		assert.deepEqual(writes(w.backend, "main"), []);
		assert.equal(w.store.changes.size, 0);
		const fine = await w.core.skillChange(changeCall(PLACE, w.settings, "c", "fine"), patchOf("rw"), origin);
		assert.equal(fine.ok && fine.kind, "saved");
		const read = await w.core.skillRead(workerCall(PLACE, w.settings, "c"), "ro");
		assert.equal(read.ok, true);
	};

	it("refuses an agent's patch, new file and removal, and still changes a writable skill", async () => {
		await protect("agent");
	});

	it("refuses the review's changes the same way", async () => {
		await protect("review");
	});

	it("protects a main-profile skill under all, and refuses creating a read-only name", async () => {
		const w = await world({ mode: "like-hermes", skills: all(["main", "ro", true], ["main", "gone", true]) });
		seed(w.backend, "main", "ro");
		const patched = await w.core.skillChange(changeCall(PLACE, w.settings, "c", "t1"), patchOf("ro"), "agent");
		assert.equal(patched.ok, false);
		const made = await w.core.skillChange(
			changeCall(PLACE, w.settings, "c", "t2"),
			[{ do: "create", name: "gone", content: skillContent("gone", "New.") }],
			"agent",
		);
		assert.equal(made.ok, false);
		if (!made.ok) assert.match(made.message, /read-only/);
		assert.deepEqual(writes(w.backend, "main"), []);
	});

	it("refuses a change that would reach a read-only skill's folder by another name or profile", async () => {
		const w = await world({
			mode: "like-hermes",
			skills: listed(["main", "hidden", true], ["other", "shared", true], ["main", "alias"], ["main", "twin"]),
		});
		for (const name of ["hidden", "alias", "twin"]) seed(w.backend, "main", name);
		seed(w.backend, "other", "shared");
		const main = w.backend.profile("main").skills;
		// Hermes resolves a change by folder name before frontmatter name: "alias" would write into "hidden"'s folder.
		main.get("hidden")!.folder = "/skills/alias";
		main.get("alias")!.folder = "/skills/elsewhere";
		// One folder in two profiles (a shared skills directory).
		main.get("twin")!.folder = "/repo/skills/shared";
		w.backend.profile("other").skills.get("shared")!.folder = "/repo/skills/shared";
		for (const [index, name] of ["alias", "twin"].entries()) {
			const answer = await w.core.skillChange(
				changeCall(PLACE, w.settings, "c", `t${index}`),
				patchOf(name),
				"agent",
			);
			assert.equal(answer.ok, false, name);
			if (!answer.ok) assert.match(answer.message, /read-only/);
		}
		// A new skill filed under a read-only skill's folder would add files to it.
		const nested = await w.core.skillChange(
			changeCall(PLACE, w.settings, "c", "t9"),
			[{ do: "create", name: "nested", category: "alias", content: skillContent("nested", "x") }],
			"agent",
		);
		assert.equal(nested.ok, false);
		if (!nested.ok) assert.match(nested.message, /read-only/);
		assert.deepEqual(writes(w.backend, "main"), []);
	});

	it("refuses a support file that lands inside a read-only skill's folder", async () => {
		const w = await world({ mode: "like-hermes", skills: listed(["main", "outer"], ["main", "inner", true]) });
		seed(w.backend, "main", "outer");
		seed(w.backend, "main", "inner");
		w.backend.profile("main").skills.get("outer")!.folder = "/skills/outer";
		w.backend.profile("main").skills.get("inner")!.folder = "/skills/outer/references/inner";
		const answer = await w.core.skillChange(
			changeCall(PLACE, w.settings, "c", "t1"),
			[{ do: "write-file", name: "outer", file: "references/inner/SKILL.md", content: "x" }],
			"agent",
		);
		assert.equal(answer.ok, false);
		if (!answer.ok) assert.match(answer.message, /read-only/);
		assert.deepEqual(writes(w.backend, "main"), []);
	});

	it("changes nothing while a read-only skill's folder can't be checked", async () => {
		const backend = memoryBackend();
		const failing: Backend = {
			name: "failing",
			async open(at) {
				const opened = await backend.open(at);
				if (!opened.ok) return opened;
				const inner = opened.connection;
				return {
					...opened,
					connection: {
						...inner,
						skills: {
							...inner.skills,
							read: (name, file) =>
								name === "ro"
									? Promise.resolve({ ok: false, reason: "unavailable", message: "timed out" })
									: inner.skills.read(name, file),
						},
					},
				};
			},
		};
		const store = new MemoryStore();
		const core = makeCore(store, failing);
		const current = settings({ mode: "like-hermes", skills: listed(["main", "ro", true], ["main", "rw"]) });
		store.saveSettings(PLACE, current);
		seed(backend, "main", "ro");
		seed(backend, "main", "rw");
		const answer = await core.skillChange(changeCall(PLACE, current, "c", "t1"), patchOf("rw"), "agent");
		assert.equal(answer.ok, false);
		if (!answer.ok) assert.match(answer.message, /read-only/);
		assert.deepEqual(writes(backend, "main"), []);
	});

	it("does not run a waiting change once the skill is marked read-only", async () => {
		const w = await world({ skills: listed(["main", "a"]) });
		seed(w.backend, "main", "a");
		const waiting = await w.core.skillChange(changeCall(PLACE, w.settings, "c", "t1"), patchOf("a"), "agent");
		assert.equal(waiting.ok && waiting.kind, "waiting");
		const id = (waiting as { id: string }).id;
		await useSettings(w.core, PLACE, { skills: listed(["main", "a", true]) });
		const place: PlaceCall = { thing: PLACE, settings: await w.core.getSettings(PLACE) };
		const refused = (await w.core.approve(place, id, "p")) as { ok: boolean; message: string };
		assert.equal(refused.ok, false);
		assert.match(refused.message, /read-only/);
		assert.equal(w.store.changeById(id)!.status, "waiting");
		assert.deepEqual(writes(w.backend, "main"), []);
		await useSettings(w.core, PLACE, {
			skills: { choose: "listed", listed: [{ profile: "main", name: "a", readOnly: false }] },
		});
		await w.core.approve(place, id, "p");
		assert.equal(w.store.changeById(id)!.status, "saved");
	});

	it("does not redo an interrupted change once the skill is marked read-only", async () => {
		const w = await world({ mode: "like-hermes", skills: listed(["main", "a"]) });
		seed(w.backend, "main", "a");
		const call = changeCall(PLACE, w.settings, "c", "t1");
		w.store.interceptPut = (change) => (change.status === "running" ? "after" : undefined);
		await assert.rejects(w.core.skillChange(call, patchOf("a"), "agent"));
		w.store.interceptPut = undefined;
		await useSettings(w.core, PLACE, { skills: listed(["main", "a", true]) });
		await w.core.settleRunning(PLACE);
		assert.deepEqual(writes(w.backend, "main"), []);
		assert.match(w.backend.profile("main").skills.get("a")!.content, /Body of a\./);
	});

	it("marks a read-only skill in the prompt and as locked for the review", async () => {
		const w = await world({ skills: listed(["main", "a", true], ["main", "b"]) });
		seed(w.backend, "main", "a");
		seed(w.backend, "main", "b");
		const prompt = await w.core.prompt(workerCall(PLACE, w.settings, "c"), []);
		assert.ok(prompt.ok);
		assert.match(prompt.text, /- a \(read-only\)/);
		assert.doesNotMatch(prompt.text, /- b \(read-only\)/);
		const review = await w.core.review(workerCall(PLACE, w.settings, "c"));
		assert.ok(review.ok);
		assert.match(review.text, /a.*locked/i);
	});
});

describe("all skills of the main profile, plus listed skills of other profiles", () => {
	const start = async (mode: Settings["mode"] = "like-hermes") => {
		const w = await world({ mode, skills: all(["other", "extra"]) });
		seed(w.backend, "main", "one");
		seed(w.backend, "main", "two");
		seed(w.backend, "other", "extra");
		seed(w.backend, "other", "unlisted");
		return w;
	};
	const promptOf = async (w: Awaited<ReturnType<typeof start>>, conversation = "c"): Promise<string> => {
		const answer = await w.core.prompt(workerCall(PLACE, await w.core.getSettings(PLACE), conversation), []);
		assert.ok(answer.ok);
		return answer.text;
	};

	it("offers both, and reads and changes the other profile's skill in its own profile", async () => {
		const w = await start();
		const text = await promptOf(w);
		assert.match(text, /- one/);
		assert.match(text, /- two/);
		assert.match(text, /- extra/);
		assert.doesNotMatch(text, /unlisted/);
		const read = await w.core.skillRead(workerCall(PLACE, w.settings, "c"), "extra");
		assert.ok(read.ok);
		assert.match(read.content, /Body of extra/);
		const changed = await w.core.skillChange(changeCall(PLACE, w.settings, "c", "t"), patchOf("extra"), "agent");
		assert.equal(changed.ok && changed.kind, "saved");
		assert.match(w.backend.profile("other").skills.get("extra")!.content, /Changed\./);
		const refused = await w.core.skillRead(workerCall(PLACE, w.settings, "c"), "unlisted");
		assert.equal(refused.ok, false);
		const info = await w.core.connectionInfo({ thing: PLACE, settings: w.settings });
		assert.deepEqual(info.profiles.map((p) => p.profile).sort(), ["main", "other"]);
	});

	it("approves a waiting change to the other profile's skill there", async () => {
		const w = await start("ask-first");
		const waiting = await w.core.skillChange(changeCall(PLACE, w.settings, "c", "t"), patchOf("extra"), "agent");
		assert.equal(waiting.ok && waiting.kind, "waiting");
		await w.core.approve({ thing: PLACE, settings: w.settings }, (waiting as { id: string }).id, "p");
		assert.match(w.backend.profile("other").skills.get("extra")!.content, /Changed\./);
		assert.deepEqual(writes(w.backend, "main"), []);
	});

	it("respects read-only on the other profile's skill", async () => {
		const w = await start();
		await useSettings(w.core, PLACE, { skills: all(["other", "extra", true]) });
		const current = await w.core.getSettings(PLACE);
		const answer = await w.core.skillChange(changeCall(PLACE, current, "c", "t"), patchOf("extra"), "agent");
		assert.equal(answer.ok, false);
		assert.deepEqual(writes(w.backend, "other"), []);
	});

	it("refuses listing a name the main profile has, and creating a listed name", async () => {
		const w = await start();
		seed(w.backend, "other", "one");
		const refused = await useSettings(w.core, PLACE, { skills: all(["other", "extra"], ["other", "one"]) });
		assert.equal(refused.ok, false);
		if (!refused.ok) assert.match(refused.message, /share the name "one".*"main".*"other"/);
		assert.deepEqual((await w.core.getSettings(PLACE)).skills, all(["other", "extra"]));
		const made = await w.core.skillChange(
			changeCall(PLACE, w.settings, "c", "t"),
			[{ do: "create", name: "extra", content: skillContent("extra", "New.") }],
			"agent",
		);
		assert.equal(made.ok, false);
		if (!made.ok) assert.equal(made.reason, "exists");
		assert.equal(w.backend.profile("main").skills.has("extra"), false);
	});

	it("uses neither copy of a name that clashes later, and says why", async () => {
		const w = await start();
		seed(w.backend, "main", "extra", "The main copy.");
		const text = await promptOf(w, "later");
		assert.match(text, /- one/);
		assert.doesNotMatch(text, /- extra/);
		const read = await w.core.skillRead(workerCall(PLACE, w.settings, "c"), "extra");
		assert.equal(read.ok, false);
		if (!read.ok) assert.match(read.message, /share the name "extra"/);
		const change = await w.core.skillChange(changeCall(PLACE, w.settings, "c", "t"), patchOf("extra"), "agent");
		assert.equal(change.ok, false);
		assert.deepEqual(writes(w.backend, "main"), []);
		assert.deepEqual(writes(w.backend, "other"), []);
	});
});

describe("waiting changes when the profile changes", () => {
	it("are never sent to another profile: refused while the profile differs, sent to their own once it is back", async () => {
		const w = await world({ skills: listed(["main", "a"]) });
		seed(w.backend, "main", "a");
		seed(w.backend, "other", "a");
		const memory = await w.core.memoryChange(
			changeCall(PLACE, w.settings, "c", "m"),
			"memory",
			[{ do: "add", text: "for main" }],
			"agent",
		);
		const skill = await w.core.skillChange(changeCall(PLACE, w.settings, "c", "s"), patchOf("a"), "agent");
		const provider = await w.core.providerCall(
			changeCall(PLACE, w.settings, "c", "p"),
			"memory_remember",
			{ text: "fact for main" },
			"agent",
		);
		const ids = [memory, skill, provider].map((answer) => {
			assert.ok(answer.ok && answer.kind === "waiting");
			return (answer as { id: string }).id;
		});
		await useSettings(w.core, PLACE, { profile: "other", skills: listed(["other", "a"]) });
		const moved: PlaceCall = { thing: PLACE, settings: await w.core.getSettings(PLACE) };
		for (const id of ids) {
			const answer = (await w.core.approve(moved, id, "p")) as { ok: boolean; message: string };
			assert.equal(answer.ok, false);
			assert.match(answer.message, /profile "main" is no longer allowed/);
			assert.equal(w.store.changeById(id)!.status, "waiting");
		}
		assert.deepEqual(w.backend.profile("other").memory.memory, []);
		assert.deepEqual(w.backend.profile("other").facts, []);
		assert.deepEqual(writes(w.backend, "other"), []);
		assert.deepEqual(writes(w.backend, "main"), []);
		await useSettings(w.core, PLACE, { profile: "main", skills: listed(["main", "a"]) });
		const back: PlaceCall = { thing: PLACE, settings: await w.core.getSettings(PLACE) };
		for (const id of ids) await w.core.approve(back, id, "p");
		assert.deepEqual(w.backend.profile("main").memory.memory, ["for main"]);
		assert.match(w.backend.profile("main").skills.get("a")!.content, /Changed\./);
		assert.deepEqual(w.backend.profile("other").memory.memory, []);
		assert.match(w.backend.profile("other").skills.get("a")!.content, /Body of a\./);
		assert.ok((await direct(w.backend, "other")) !== undefined);
	});
});

describe("a read-only skill's folder reached through a link", () => {
	it("refuses a new file through a linked folder, also one whose target isn't there yet", () => {
		const root = mkdtempSync(join(tmpdir(), "linked-"));
		try {
			const guarded = join(root, "inner");
			const own = join(root, "outer");
			mkdirSync(join(guarded, "references"), { recursive: true });
			mkdirSync(own);
			symlinkSync(join(guarded, "references"), join(own, "references"));
			symlinkSync(join(guarded, "templates"), join(own, "templates"));
			const skill = [{ profile: "main", name: "inner", folder: guarded }];
			for (const file of ["references/new.md", "references/deeper/new.md", "templates/new.md"]) {
				const changes: SkillChange[] = [{ do: "write-file", name: "outer", file, content: "x" }];
				assert.equal(protectedByFolder(skill, own, changes), "inner", file);
			}
			const beside: SkillChange[] = [{ do: "write-file", name: "outer", file: "scripts/new.sh", content: "x" }];
			assert.equal(protectedByFolder(skill, own, beside), null);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
});

describe("other profiles' entries an older version kept beside all", () => {
	const stored = all(["main", "own", true], ["other", "kept"]);

	it("stay out until this version saved the choice", () => {
		assert.deepEqual(usableSkillChoice(stored, "main", undefined), all(["main", "own", true]));
		assert.deepEqual(usableSkillChoice(stored, "main", stored), stored);
		// The older version wrote the row again since: what it kept beside all stays out.
		assert.deepEqual(usableSkillChoice(stored, "main", all(["main", "own"])), all(["main", "own", true]));
	});

	it("are used as before under listed", () => {
		const chosen = listed(["main", "own"], ["other", "kept"]);
		assert.deepEqual(usableSkillChoice(chosen, "main", undefined), chosen);
	});
});

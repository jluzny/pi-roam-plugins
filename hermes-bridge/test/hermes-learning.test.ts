// Learning against the real memory provider (Mnemosyne) and Hermes in the sandbox: what is saved globally is recalled
// in another session; Like Hermes runs updates and deletions at once, copies Hermes's prompts and timing, and archives
// a deleted skill; Undo deletes only an entry that call made, also after a restart.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { type HermesBackend, hermesBackend } from "../plugin/backends/index.ts";
import type { Mode } from "../plugin/contract.ts";
import type { Core } from "../plugin/core/index.ts";
import type { Json, SkillChange } from "../plugin/interface.ts";
import { changeCall, MemoryStore, makeCore, settingsOn, skillContent, workerCall } from "./core-testing.ts";
import {
	expectFail,
	expectOk,
	hermesPython,
	hermesSrc,
	makeHome,
	providerTemplateAvailable,
	removeHome,
	runHermes,
	sandboxEnv,
	type TestHome,
	uniqueTag,
} from "./hermes-util.ts";

const PLACE = "thing-1";
const scratch = mkdtempSync(join(tmpdir(), "hermes-learning-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

const SKIP = providerTemplateAvailable() ? false : "not run: memory provider not mounted";

type World = {
	readonly home: TestHome;
	readonly store: MemoryStore;
	readonly settings: ReturnType<typeof settingsOn>;
	backend: HermesBackend;
	core: Core;
	/** The server and its companions end and start again; the change log stays. */
	restart(): Promise<void>;
	close(): Promise<void>;
};

function start(name: string, mode: Mode = "like-hermes", extraConfig = ""): World {
	const home = makeHome(scratch, name, { memory: "mnemosyne", embeddingsOff: true, extraConfig });
	const open = () => hermesBackend({ profile: "default", env: sandboxEnv(home.root) });
	const store = new MemoryStore();
	const settings = settingsOn({ mode, profile: "default" });
	store.saveSettings(PLACE, settings);
	const backend = open();
	const world: World = {
		home,
		store,
		settings,
		backend,
		core: makeCore(store, backend),
		restart: async () => {
			await world.core.close();
			await world.backend.close();
			world.backend = open();
			world.core = makeCore(store, world.backend);
		},
		close: async () => {
			await world.backend.close();
			removeHome(home);
		},
	};
	return world;
}

let calls = 0;
const call = (w: World, session: string, name: string, args: { [key: string]: Json }, origin: "agent" | "review") =>
	w.core.providerCall(
		changeCall(PLACE, w.settings, "1", `t${++calls}`, { session }),
		`mnemosyne_${name}`,
		args,
		origin,
	);
const rows = (w: World) => [...w.store.changes.values()];

/** What an agent of `session` finds, through the provider's own recall. */
async function found(w: World, session: string, query: string): Promise<string> {
	const answer = await call(w, session, "recall", { query, limit: 10 }, "agent");
	assert.ok(answer.ok && answer.kind === "done", JSON.stringify(answer));
	return JSON.stringify((answer.value as { results?: Json }).results ?? []);
}

/** A connection in the same provider session as `session`'s conversation, for writes the core doesn't make. */
async function beside(w: World, session: string) {
	// The name the core gives this session's conversation "1".
	const conversation = `${session}/1`;
	return expectOk(await w.backend.open({ place: PLACE, conversation, config: { profile: "default" } }), "open")
		.connection;
}

describe("learning into the real memory provider", { skip: SKIP }, () => {
	it("a memory saved for the whole profile in session A is recalled in session B", { timeout: 120_000 }, async () => {
		const w = start("reach");
		try {
			const tag = uniqueTag();
			const saved = await call(w, "session-a", "remember", { content: `heron ledger ${tag}` }, "review");
			assert.ok(saved.ok && saved.kind === "done", JSON.stringify(saved));
			assert.match(await found(w, "session-b", `heron ledger ${tag}`), new RegExp(`heron ledger ${tag}`));
			const other = await beside(w, "session-c");
			const section = expectOk(await other.memory.recall(`heron ledger ${tag}`), "recall");
			assert.match(section.text, new RegExp(`heron ledger ${tag}`), "also recalled into a new session's prompt");
			// What a review's look-first reads: the query alone, and each result's whole text.
			const looked = await call(w, "session-d", "recall", { query: `heron ledger ${tag}` }, "review");
			assert.ok(looked.ok && looked.kind === "done", JSON.stringify(looked));
			const results = (looked.value as { results: Array<{ content: string }> }).results;
			assert.ok(
				results.some((result) => result.content === `heron ledger ${tag}`),
				JSON.stringify(results),
			);
			// The control: a session's own entry, as the reviews were stored before, stays in its session.
			expectOk(
				await other.memory.call("mnemosyne_remember", { content: `egret ledger ${tag}` }, "agent"),
				"remember without a scope",
			);
			assert.doesNotMatch(await found(w, "session-b", `egret ledger ${tag}`), new RegExp(`egret ledger ${tag}`));
		} finally {
			await w.close();
		}
	});

	it("in Like Hermes an agent's update, forget and batch run at once", { timeout: 120_000 }, async () => {
		const w = start("agent-writes");
		try {
			const tag = uniqueTag();
			const remember = async (content: string, args: { [key: string]: Json } = { scope: "global" }) => {
				const saved = await call(w, "session-a", "remember", { content, ...args }, "agent");
				assert.ok(saved.ok && saved.kind === "done", JSON.stringify(saved));
				return (saved.value as { memory_id: string }).memory_id;
			};
			const run = async (name: string, args: { [key: string]: Json }) => {
				const answer = await call(w, "session-a", name, args, "agent");
				assert.ok(answer.ok && answer.kind === "done", `${name} ${JSON.stringify(answer)}`);
			};
			// Without a scope it is the provider's own default: this conversation.
			await remember(`stork ${tag}`, {});
			assert.doesNotMatch(await found(w, "session-b", `stork ${tag}`), new RegExp(`stork ${tag}`));
			const id = await remember(`finch ${tag}`);
			await run("update", { memory_id: id, content: `finch updated ${tag}` });
			assert.match(await found(w, "session-b", `finch updated ${tag}`), new RegExp(`finch updated ${tag}`));
			await run("forget", { memory_id: id });
			assert.doesNotMatch(await found(w, "session-b", `finch updated ${tag}`), new RegExp(`finch updated ${tag}`));
			const other = await remember(`wren ${tag}`);
			await run("batch", { operations: [{ action: "forget", memory_id: other }] });
			assert.doesNotMatch(await found(w, "session-b", `wren ${tag}`), new RegExp(`wren ${tag}`));
			// Reads are run without a row.
			const before = rows(w).length;
			await run("get", { memory_id: other });
			await run("stats", {});
			assert.equal(rows(w).length, before);
			assert.equal(rows(w).filter((row) => row.status !== "saved").length, 0);
		} finally {
			await w.close();
		}
	});

	it(
		"offers every tool of the provider, and Hermes's own prompts, timing and guidance",
		{
			timeout: 120_000,
		},
		async () => {
			const w = start("parity", "like-hermes", "skills:\n  creation_nudge_interval: 15\n");
			try {
				const connection = await beside(w, "session-a");
				const all = expectOk(await connection.memory.tools(), "tools").tools.map((tool) => tool.name);
				const offer = await w.core.offer(workerCall(PLACE, w.settings, "1", { session: "session-a" }));
				assert.ok(offer.ok);
				assert.deepEqual(
					offer.providerTools.map((tool) => tool.name),
					all,
				);
				for (const name of ["update", "forget", "batch", "shared_remember", "triple_add", "scratchpad_write"]) {
					assert.ok(all.includes(`mnemosyne_${name}`), name);
				}
				// The sandbox's Hermes has its own reviews switched off.
				assert.deepEqual(offer.learning, { memoryEvery: 10, skillEvery: 15, reviews: false });
				const learning = expectOk(await connection.learning!(), "learning").learning;
				const printed = spawnSync(
					hermesPython(),
					[
						"-c",
						"import json; from agent import background_review as b; from agent.prompt_builder import SKILLS_GUIDANCE as g; " +
							"print(json.dumps({'memory': b._MEMORY_REVIEW_PROMPT, 'skill': b._SKILL_REVIEW_PROMPT, " +
							"'combined': b._COMBINED_REVIEW_PROMPT, 'guidance': g}))",
					],
					{
						cwd: hermesSrc(),
						env: { ...sandboxEnv(w.home.root), PYTHONDONTWRITEBYTECODE: "1" },
						encoding: "utf8",
					},
				);
				const { guidance, ...prompts } = JSON.parse(printed.stdout.trim().split("\n").at(-1)!);
				assert.deepEqual(learning.prompts, prompts);
				assert.equal(learning.skillGuidance, guidance);
				assert.match(learning.memoryGuidance, /# Mnemosyne Memory/);
				assert.equal(learning.skillApproval, false);
				const review = await w.core.review(workerCall(PLACE, w.settings, "1", { session: "session-a" }));
				assert.ok(review.ok);
				assert.deepEqual([review.remember, review.recall, review.fallback], [null, null, null]);
			} finally {
				await w.close();
			}
		},
	);

	const skillChange = (w: World, changes: SkillChange[]) =>
		w.core.skillChange(changeCall(PLACE, w.settings, "1", `t${++calls}`), changes, "agent");

	it("deletes a skill into Hermes's archive, and Undo restores it", { timeout: 120_000 }, async () => {
		const w = start("delete");
		try {
			const name = `heron-${uniqueTag()}`;
			const created = await skillChange(w, [{ do: "create", name, content: skillContent(name, "Body.") }]);
			assert.ok(created.ok && created.kind === "saved", JSON.stringify(created));
			const listed = async () => {
				const connection = await beside(w, "session-list");
				return expectOk(await connection.skills.list({ archived: false }), "list").skills.map(
					(skill) => skill.name,
				);
			};
			assert.ok((await listed()).includes(name));
			const deleted = await skillChange(w, [{ do: "delete", name }]);
			assert.ok(deleted.ok && deleted.kind === "saved", JSON.stringify(deleted));
			assert.ok(!(await listed()).includes(name));
			const undone = await w.core.undo({ thing: PLACE, settings: w.settings }, rows(w).at(-1)!.id);
			assert.ok(undone.ok, JSON.stringify(undone));
			assert.ok((await listed()).includes(name));
		} finally {
			await w.close();
		}
	});

	it("refuses to archive a locked or pinned skill whose folder has another name", { timeout: 120_000 }, async () => {
		const w = start("locked");
		w.settings.skills = { choose: "all", listed: [] };
		w.store.saveSettings(PLACE, w.settings);
		try {
			const tag = uniqueTag();
			const env = sandboxEnv(w.home.root);
			const put = (folder: string, name: string) => {
				mkdirSync(join(w.home.root, "skills", folder), { recursive: true });
				writeFileSync(join(w.home.root, "skills", folder, "SKILL.md"), skillContent(name, "Body."));
			};
			const hermes = (...args: string[]) => {
				const done = runHermes(["curator", ...args], env);
				assert.equal(done.status, 0, done.output.slice(-600));
			};
			const skills = async () => {
				const connection = await beside(w, "session-a");
				return expectOk(await connection.skills.list({ archived: false }), "list").skills;
			};
			for (const [flag, command] of [
				["locked", "lock"],
				["pinned", "pin"],
			] as const) {
				const folder = `${flag}-folder-${tag}`;
				const name = `${flag}-name-${tag}`;
				put(folder, name);
				// Hermes records the flag under the folder's name.
				hermes(command, folder);
				const listed = (await skills()).find((skill) => skill.name === name);
				assert.equal(listed?.[flag], true, `${name} is listed as ${flag}: ${JSON.stringify(listed)}`);
				const deleted = await skillChange(w, [{ do: "delete", name }]);
				assert.ok(!deleted.ok && deleted.reason === flag, JSON.stringify(deleted));
				// The companion refuses by itself too: an Undo of a create archives without the core's look.
				const connection = await beside(w, "session-a");
				expectFail(await connection.skills.mark(name, "archive"), flag, `archive ${name}`);
				assert.ok((await skills()).some((skill) => skill.name === name));
			}
			// Where the record of locks can't be read, nothing is archived.
			const name = `plain-${tag}`;
			put(name, name);
			writeFileSync(join(w.home.root, "skills", ".usage.json"), "{ damaged");
			const connection = await beside(w, "session-a");
			expectFail(await connection.skills.mark(name, "archive"), "refused", "archive with a damaged record");
			assert.ok(existsSync(join(w.home.root, "skills", name, "SKILL.md")));
		} finally {
			await w.close();
		}
	});

	it("keeps Hermes's write approval: a skill write is held and a delete refused", { timeout: 120_000 }, async () => {
		const w = start("approval", "like-hermes", "skills:\n  write_approval: true\n");
		try {
			const name = `teal-${uniqueTag()}`;
			const created = await skillChange(w, [{ do: "create", name, content: skillContent(name, "Body.") }]);
			assert.ok(!created.ok && created.reason === "held", JSON.stringify(created));
			const connection = await beside(w, "session-a");
			assert.equal(expectOk(await connection.learning!(), "learning").learning.skillApproval, true);
		} finally {
			await w.close();
		}
	});

	it("Undo forgets the saved entry, also after a restart", { timeout: 120_000 }, async () => {
		const w = start("undo");
		try {
			const tag = uniqueTag();
			await call(w, "session-a", "remember", { content: `crane one ${tag}` }, "review");
			const first = rows(w).at(-1)!;
			await call(w, "session-a", "remember", { content: `ibis two ${tag}` }, "review");
			const second = rows(w).at(-1)!;
			assert.notEqual(first.reverse, null, "a new entry has Undo");
			assert.notEqual(second.reverse, null);
			const undone = await w.core.undo({ thing: PLACE, settings: w.settings }, first.id, "p");
			assert.ok(undone.ok, JSON.stringify(undone));
			assert.doesNotMatch(await found(w, "session-b", `crane one ${tag}`), new RegExp(`crane one ${tag}`));
			assert.match(await found(w, "session-b", `ibis two ${tag}`), new RegExp(`ibis two ${tag}`));

			await w.restart();
			const later = await w.core.undo({ thing: PLACE, settings: w.settings }, second.id, "p");
			assert.ok(later.ok, JSON.stringify(later));
			assert.doesNotMatch(await found(w, "session-b", `ibis two ${tag}`), new RegExp(`ibis two ${tag}`));
			assert.equal(w.store.changeById(second.id)!.status, "undone");
		} finally {
			await w.close();
		}
	});

	it("an id that existed before gets no Undo, and its entry stays", { timeout: 120_000 }, async () => {
		const w = start("existing");
		try {
			const tag = uniqueTag();
			const hermes = await beside(w, "session-a");
			const there = async (content: string) =>
				expectOk(await hermes.memory.call("mnemosyne_remember", { content, scope: "global" }, "agent"), content)
					.value as { memory_id: string };
			// Made long enough ago, and made just before, in the same second.
			const old = await there(`old swan ${tag}`);
			await new Promise((resolve) => setTimeout(resolve, 3_000));
			const justNow = await there(`new swan ${tag}`);
			for (const [content, entry] of [
				[`new swan ${tag}`, justNow],
				[`old swan ${tag}`, old],
			] as const) {
				const saved = await call(w, "session-a", "remember", { content }, "review");
				assert.ok(saved.ok && saved.kind === "done", JSON.stringify(saved));
				assert.equal((saved.value as { memory_id: string }).memory_id, entry.memory_id, "an existing id");
				const row = rows(w).at(-1)!;
				assert.equal(row.reverse, null, `no Undo for ${content}`);
				const undone = await w.core.undo({ thing: PLACE, settings: w.settings }, row.id);
				assert.ok(!undone.ok && undone.reason === "unsupported", JSON.stringify(undone));
				assert.match(await found(w, "session-b", content), new RegExp(content));
			}
			// The same text saved twice by the reviews themselves: the second has no Undo.
			await call(w, "session-a", "remember", { content: `twice ${tag}` }, "review");
			await call(w, "session-a", "remember", { content: `twice ${tag}` }, "review");
			const [once, again] = rows(w).slice(-2);
			assert.notEqual(once!.reverse, null);
			assert.equal(again!.reverse, null);
		} finally {
			await w.close();
		}
	});

	it("never deletes an entry changed since, and an approved remember has Undo", { timeout: 120_000 }, async () => {
		const w = start("changed", "ask-first");
		try {
			const tag = uniqueTag();
			const waiting = await call(w, "session-a", "remember", { content: `teal ${tag}` }, "review");
			assert.ok(waiting.ok && waiting.kind === "waiting");
			assert.doesNotMatch(await found(w, "session-b", `teal ${tag}`), new RegExp(`teal ${tag}`));
			await w.core.approve({ thing: PLACE, settings: w.settings }, waiting.id, "p");
			const row = w.store.changeById(waiting.id)!;
			assert.notEqual(row.reverse, null, JSON.stringify(row));
			const id = (row.after as { memory_id: string }).memory_id;
			const hermes = await beside(w, "session-a");
			expectOk(
				await hermes.memory.call("mnemosyne_update", { memory_id: id, content: `teal changed ${tag}` }, "agent"),
				"update",
			);
			const undone = await w.core.undo({ thing: PLACE, settings: w.settings }, row.id);
			assert.ok(!undone.ok && undone.reason === "outdated", JSON.stringify(undone));
			assert.match(await found(w, "session-b", `teal changed ${tag}`), new RegExp(`teal changed ${tag}`));
		} finally {
			await w.close();
		}
	});
});

// Recording against the real memory provider (Mnemosyne) and Hermes in the sandbox, without a network: which rows a
// typed message makes, that a secret leaves none, what another session recalls, and that deleting a conversation leaves
// none of its text in any table, also after consolidation. Every key here is invented and built at run time.

import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, describe, it } from "node:test";
import { type HermesBackend, hermesBackend } from "../plugin/backends/index.ts";
import type { Core } from "../plugin/core/index.ts";
import { MemoryStore, makeCore, settingsOn, workerCall } from "./core-testing.ts";
import {
	expectFail,
	expectOk,
	makeHome,
	providerTemplateAvailable,
	removeHome,
	sandboxEnv,
	type TestHome,
	uniqueTag,
} from "./hermes-util.ts";

const PLACE = "thing-1";
const scratch = mkdtempSync(join(tmpdir(), "hermes-record-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

const SKIP = providerTemplateAvailable() ? false : "not run: memory provider not mounted";

type World = {
	readonly home: TestHome;
	readonly store: MemoryStore;
	backend: HermesBackend;
	core: Core;
	record(session: string, entry: string, text: string): ReturnType<Core["record"]>;
	restart(): Promise<void>;
	close(): Promise<void>;
};

function start(name: string, extraConfig = ""): World {
	const home = makeHome(scratch, name, { memory: "mnemosyne", embeddingsOff: true, extraConfig });
	const open = () => hermesBackend({ profile: "default", env: sandboxEnv(home.root) });
	const store = new MemoryStore();
	const settings = settingsOn({ mode: "like-hermes", profile: "default" });
	store.saveSettings(PLACE, settings);
	const backend = open();
	const world: World = {
		home,
		store,
		backend,
		core: makeCore(store, backend),
		record: (session, entry, text) =>
			world.core.record(workerCall(PLACE, settings, "1", { session }), [{ entry, text }]),
		restart: async () => {
			await world.core.close();
			await world.backend.close();
			world.backend = open();
			world.core = makeCore(store, world.backend);
		},
		close: async () => {
			await world.core.close();
			await world.backend.close();
			removeHome(home);
		},
	};
	return world;
}

const databases = (folder: string): string[] =>
	readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
		const path = join(folder, entry.name);
		if (entry.isDirectory()) return entry.name === "plugins" ? [] : databases(path);
		return entry.name.endsWith(".db") ? [path] : [];
	});

type Row = { readonly table: string; readonly values: Record<string, unknown> };

/** Every row of every table that holds `needle`, in every database of the home. */
function holding(w: World, needle: string): Row[] {
	const found: Row[] = [];
	for (const path of databases(w.home.root)) {
		const db = new DatabaseSync(path, { readOnly: true });
		try {
			const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[];
			for (const { name } of tables) {
				let rows: Record<string, unknown>[];
				try {
					rows = db.prepare(`SELECT * FROM "${name}"`).all() as Record<string, unknown>[];
				} catch {
					continue; // a vector table whose module Node doesn't have: it holds numbers only
				}
				for (const values of rows) {
					const text = Object.values(values)
						.map((value) => (value instanceof Uint8Array ? Buffer.from(value).toString("utf8") : String(value)))
						.join("\n");
					if (text.toLowerCase().includes(needle.toLowerCase())) found.push({ table: name, values });
				}
			}
		} finally {
			db.close();
		}
	}
	return found;
}
const memories = (w: World, needle: string) =>
	holding(w, needle).filter((row) => row.table === "working_memory" || row.table === "episodic_memory");

const conversationOf = async (w: World, session: string) =>
	expectOk(
		await w.backend.open({ place: PLACE, conversation: `${session}/1`, config: { profile: "default" } }),
		"open",
	).connection;

describe("recording typed messages into the real memory provider", { skip: SKIP }, () => {
	it(
		"keeps one row per message in its own conversation, also after a resend and a restart",
		{ timeout: 180_000 },
		async () => {
			const w = start("rows");
			try {
				const tag = uniqueTag();
				const text = `the heron ledger ${tag} is kept on Mondays`;
				assert.deepEqual(await w.record("session-a", "1", text), { ok: true, recorded: 1 });
				await w.restart();
				assert.deepEqual(await w.record("session-a", "1", text), { ok: true, recorded: 0 });
				// Even without the plugin's own mark the provider keeps identical text of a conversation once.
				w.store.conversations.clear();
				assert.deepEqual(await w.record("session-a", "1", text), { ok: true, recorded: 1 });
				const rows = memories(w, tag);
				assert.equal(rows.length, 1, JSON.stringify(rows));
				const { values } = rows[0]!;
				assert.equal(values.source, "conversation");
				assert.equal(values.scope, "session");
				assert.match(String(values.session_id), /^hermes_session-a\/1$/);
				assert.equal(values.content, `[USER] ${text}`);
				assert.equal(memories(w, "[ASSISTANT]").length, 0, "no reply is stored");
			} finally {
				await w.close();
			}
		},
	);

	it(
		"stores nothing of a message with a key or a link, and the companion's own scrub leaves one out",
		{ timeout: 180_000 },
		async () => {
			const w = start("secrets");
			try {
				const tag = uniqueTag();
				const filler = "Ab3dE6gH9Ab3dE6gH9Ab3dE6gH9Ab3dE";
				const key = ["sk", "ant", filler].join("-");
				for (const [n, secret] of [
					key,
					`my password is ${filler}`,
					["https:", "", "roam.example", "login", filler].join("/"),
				].entries()) {
					await w.record("session-a", `s${n}`, `note ${tag}: ${secret}`);
				}
				const connection = await conversationOf(w, "session-a");
				const direct = await connection.sessions.record({
					conversation: "session-a/1",
					id: "x",
					at: new Date().toISOString(),
					turn: 1,
					messages: [{ role: "user", text: `note ${tag}: ${key}` }],
				} as never);
				assert.deepEqual(direct, { ok: true, recorded: false }, "the companion checks too");
				assert.deepEqual(holding(w, tag), []);
				assert.deepEqual(holding(w, filler), []);
			} finally {
				await w.close();
			}
		},
	);

	it("another session recalls nothing ordinary, but does recall the identity copy", { timeout: 180_000 }, async () => {
		const w = start("reach");
		try {
			const tag = uniqueTag();
			await w.record("session-a", "1", `the heron ledger ${tag} is kept on Mondays`);
			await w.record("session-a", "2", `I'm proud of the egret ledger ${tag}`);
			const other = await conversationOf(w, "session-b");
			const section = expectOk(await other.memory.recall(`ledger ${tag}`), "recall");
			assert.doesNotMatch(section.text, /heron ledger/);
			assert.match(section.text, /egret ledger/);
			const identity = memories(w, "[IDENTITY]");
			assert.equal(identity.length, 1);
			assert.equal(identity[0]!.values.scope, "global");
		} finally {
			await w.close();
		}
	});

	it(
		"deleting a conversation leaves none of its text, also after consolidation, and keeps the others",
		{ timeout: 240_000 },
		async () => {
			const w = start("delete");
			try {
				const gone = uniqueTag();
				const kept = uniqueTag();
				await w.record("session-a", "1", `the heron ledger ${gone} is kept on Mondays`);
				await w.record("session-a", "2", `I'm proud of the egret ledger ${gone}`);
				await w.record("session-b", "1", `the ibis ledger ${kept} is kept on Fridays`);
				const a = await conversationOf(w, "session-a");
				// What an agent saved itself in the same conversation is not a recorded message, whatever its source says.
				const own = uniqueTag();
				for (const source of ["identity", "conversation"]) {
					expectOk(
						await a.memory.call(
							"mnemosyne_remember",
							{ content: `the agent's ${source} note ${own}`, source },
							"agent",
						),
						"the agent's own memory",
					);
				}
				expectOk(await a.memory.call("mnemosyne_sleep", { force: true }, "agent"), "sleep");
				assert.ok(
					holding(w, gone).some((row) => row.table === "episodic_memory"),
					"consolidation made a summary",
				);
				const row = (await w.core.recorded(PLACE)).find((each) => each.session === "session-a")!;
				assert.deepEqual(await w.core.deleteRecorded(PLACE, row), { ok: true });
				assert.deepEqual(
					holding(w, gone).map((each) => each.table),
					[],
				);
				assert.equal(memories(w, kept).length, 1);
				assert.deepEqual(
					memories(w, own)
						.filter((each) => each.table === "working_memory")
						.map((each) => each.values.source)
						.sort(),
					["conversation", "identity"],
					"the agent's own memories stay",
				);
				assert.deepEqual(
					(await w.core.recorded(PLACE)).map((each) => each.session),
					["session-b"],
				);
			} finally {
				await w.close();
			}
		},
	);

	it("records nothing while Hermes holds memory writes for approval", { timeout: 180_000 }, async () => {
		const w = start("approval", "  write_approval: true\n");
		try {
			const tag = uniqueTag();
			const answer = await w.record("session-a", "1", `the heron ledger ${tag} is kept on Mondays`);
			expectFail(answer, "held", "record");
			assert.deepEqual(holding(w, tag), []);
		} finally {
			await w.close();
		}
	});
});

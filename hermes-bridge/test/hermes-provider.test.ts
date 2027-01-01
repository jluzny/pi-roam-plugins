// The memory provider beside the Hermes backend: one memory manager per conversation (session facts stay apart,
// global facts cross), one database per profile, and meaning-based recall when the machine's model files are mounted.

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, describe, it } from "node:test";
import { type HermesBackend, hermesBackend } from "../plugin/backends/index.ts";
import type { Connection } from "../plugin/interface.ts";
import {
	expectOk,
	makeHome,
	modelsMounted,
	providerTemplateAvailable,
	removeHome,
	sandboxEnv,
	type TestHome,
	uniqueTag,
} from "./hermes-util.ts";

const scratch = mkdtempSync(join(tmpdir(), "hermes-provider-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

const SKIP_PROVIDER = providerTemplateAvailable() ? false : "not run: memory provider not mounted";

function recallText(result: unknown): string {
	return JSON.stringify(result);
}

async function providerRecall(conn: Connection, query: string): Promise<string> {
	const result = expectOk(
		await conn.memory.call("mnemosyne_recall", { query, limit: 10 }, "agent"),
		"mnemosyne_recall",
	);
	return recallText(result);
}

function dbContains(path: string, needle: string): boolean {
	const db = new DatabaseSync(path, { readOnly: true });
	try {
		const tables = db.prepare("SELECT name, sql FROM sqlite_master WHERE type='table'").all() as Array<{
			name: string;
			sql?: string;
		}>;
		for (const table of tables) {
			if (!table.sql || /CREATE VIRTUAL TABLE/i.test(table.sql)) continue;
			try {
				const rows = db.prepare(`SELECT * FROM "${table.name}"`).all() as Array<Record<string, unknown>>;
				for (const row of rows) {
					for (const value of Object.values(row)) {
						if (typeof value === "string" && value.includes(needle)) return true;
						if (value instanceof Uint8Array && Buffer.from(value).toString("utf8").includes(needle)) return true;
					}
				}
			} catch {
				/* a table this reader cannot read */
			}
		}
		return false;
	} finally {
		db.close();
	}
}

function words(text: string): string[] {
	return text
		.toLowerCase()
		.split(/[^a-z0-9]+/)
		.filter((word) => word !== "");
}

describe("the memory provider beside the Hermes backend", { skip: SKIP_PROVIDER }, () => {
	it("keeps two conversations' session facts apart and shares global facts", { timeout: 120_000 }, async () => {
		let home: TestHome | undefined;
		let backend: HermesBackend | undefined;
		try {
			home = makeHome(scratch, "provider-conversations", { memory: "mnemosyne", embeddingsOff: true });
			backend = hermesBackend({ profile: "default", env: sandboxEnv(home.root) });
			const tag = uniqueTag();
			const a = expectOk(await backend.open({ place: "p", conversation: `conv-a-${tag}`, config: {} }), "open a");
			const b = expectOk(await backend.open({ place: "p", conversation: `conv-b-${tag}`, config: {} }), "open b");
			assert.equal(a.info.abilities.recall, true);
			assert.equal(a.info.abilities.providerTools, true);
			const tools = expectOk(await a.connection.memory.tools(), "memory.tools");
			const names = tools.tools.map((tool) => tool.name);
			assert.ok(
				names.includes("mnemosyne_remember") && names.includes("mnemosyne_recall"),
				`tools missing: ${names.join(",")}`,
			);

			const sessionA = `session-a-${tag} quokka ledger`;
			const sessionB = `session-b-${tag} wombat ledger`;
			expectOk(
				await a.connection.memory.call(
					"mnemosyne_remember",
					{ content: sessionA, scope: "session", importance: 0.7 },
					"agent",
				),
				"remember session a",
			);
			expectOk(
				await b.connection.memory.call(
					"mnemosyne_remember",
					{ content: sessionB, scope: "session", importance: 0.7 },
					"agent",
				),
				"remember session b",
			);
			const aSees = await providerRecall(a.connection, `quokka session-a-${tag}`);
			const bSees = await providerRecall(b.connection, `wombat session-b-${tag}`);
			assert.ok(
				aSees.includes(`quokka ledger`),
				`conversation A did not find its session fact: ${aSees.slice(0, 300)}`,
			);
			assert.ok(!aSees.includes(`wombat ledger`), "conversation A saw conversation B's session fact");
			assert.ok(
				bSees.includes(`wombat ledger`),
				`conversation B did not find its session fact: ${bSees.slice(0, 300)}`,
			);
			assert.ok(!bSees.includes(`quokka ledger`), "conversation B saw conversation A's session fact");

			const global = `global-${tag} capybara bridge`;
			expectOk(
				await a.connection.memory.call(
					"mnemosyne_remember",
					{ content: global, scope: "global", importance: 0.8 },
					"agent",
				),
				"remember global",
			);
			const bGlobal = await providerRecall(b.connection, `capybara global-${tag}`);
			assert.ok(
				bGlobal.includes(`capybara bridge`),
				`conversation B did not see the global fact: ${bGlobal.slice(0, 300)}`,
			);
			const aGlobal = await providerRecall(a.connection, `capybara global-${tag}`);
			assert.ok(aGlobal.includes(`capybara bridge`), "conversation A did not see its own global fact");
			const prefetchB = expectOk(await b.connection.memory.recall(`capybara global-${tag}`), "memory.recall global");
			assert.ok(
				prefetchB.text.includes(`capybara bridge`),
				`prefetch missed the global fact: ${prefetchB.text.slice(0, 200)}`,
			);
			await a.connection.close();
			await b.connection.close();
		} finally {
			await backend?.close();
			removeHome(home);
		}
	});

	it("puts a named profile's fact only in that profile's database", { timeout: 120_000 }, async () => {
		let home: TestHome | undefined;
		const backends: HermesBackend[] = [];
		try {
			home = makeHome(scratch, "provider-profiles", {
				profiles: ["second"],
				memory: "mnemosyne",
				embeddingsOff: true,
			});
			const tag = uniqueTag();
			const defaultBackend = hermesBackend({ profile: "default", env: sandboxEnv(home.root) });
			const secondBackend = hermesBackend({ profile: "second", env: sandboxEnv(home.root) });
			backends.push(defaultBackend, secondBackend);
			const d = expectOk(await defaultBackend.open({ place: "p", conversation: "d", config: {} }), "open default");
			const s = expectOk(await secondBackend.open({ place: "p", conversation: "s", config: {} }), "open second");
			const factDefault = `default-profile-${tag} narwhal`;
			const factSecond = `second-profile-${tag} beluga`;
			expectOk(
				await d.connection.memory.call(
					"mnemosyne_remember",
					{ content: factDefault, scope: "global", importance: 0.8 },
					"agent",
				),
				"remember default",
			);
			expectOk(
				await s.connection.memory.call(
					"mnemosyne_remember",
					{ content: factSecond, scope: "global", importance: 0.8 },
					"agent",
				),
				"remember second",
			);
			const dSees = await providerRecall(d.connection, `narwhal default-profile-${tag}`);
			const sSees = await providerRecall(s.connection, `beluga second-profile-${tag}`);
			assert.ok(dSees.includes("narwhal"), "default profile did not find its fact");
			assert.ok(!dSees.includes("beluga"), "default profile saw the named profile's fact");
			assert.ok(sSees.includes("beluga"), "named profile did not find its fact");
			assert.ok(!sSees.includes("narwhal"), "named profile saw the default profile's fact");

			const defaultDb = join(home.root, "mnemosyne", "data", "mnemosyne.db");
			const secondDb = join(home.profiles.second, "mnemosyne", "data", "mnemosyne.db");
			assert.ok(existsSync(defaultDb), `default database missing: ${defaultDb}`);
			assert.ok(existsSync(secondDb), `named profile database missing: ${secondDb}`);
			assert.ok(dbContains(defaultDb, factDefault), "default fact is not in the default database");
			assert.ok(!dbContains(defaultDb, factSecond), "named profile's fact is in the default database");
			assert.ok(dbContains(secondDb, factSecond), "named profile's fact is not in its database");
			assert.ok(!dbContains(secondDb, factDefault), "default fact is in the named profile's database");
			await d.connection.close();
			await s.connection.close();
		} finally {
			for (const backend of backends) await backend.close();
			removeHome(home);
		}
	});

	it(
		"finds a fact by a question that shares no word with it (meaning-based recall)",
		{ timeout: 180_000, skip: modelsMounted() ? false : "not run: no model files mounted" },
		async () => {
			let home: TestHome | undefined;
			let backend: HermesBackend | undefined;
			try {
				home = makeHome(scratch, "provider-meaning", {
					memory: "mnemosyne",
					embeddingsOff: false,
					mnemosyneConfig: "llm_enabled: false\nllm_file: /nonexistent-model.gguf\nllm_repo: local/none\n",
					models: true,
				});
				backend = hermesBackend({ profile: "default", env: sandboxEnv(home.root) });
				const opened = expectOk(await backend.open({ place: "p", conversation: "meaning", config: {} }), "open");
				const conn = opened.connection;
				const fact = "Harbour lantern glows orange each evening.";
				const query = "Which tint does a coastal beacon show after dark?";
				const shared = words(fact).filter((word) => words(query).includes(word));
				assert.deepEqual(shared, [], `the test question shares words with the fact: ${shared.join(",")}`);
				expectOk(
					await conn.memory.call(
						"mnemosyne_remember",
						{ content: fact, scope: "global", importance: 0.8 },
						"agent",
					),
					"remember fact",
				);
				const slept = expectOk(
					await conn.memory.call("mnemosyne_sleep", { force: true }, "agent"),
					"consolidate the fact into episodic memory",
				);
				assert.match(
					JSON.stringify(slept.value),
					/consolidated/,
					`sleep did not consolidate: ${JSON.stringify(slept.value).slice(0, 200)}`,
				);
				const recalled = expectOk(
					await conn.memory.call("mnemosyne_recall", { query, limit: 10 }, "agent"),
					"mnemosyne_recall",
				);
				const value = recalled.value as {
					results?: Array<{ content?: string; tier?: string; dense_score?: number }>;
				};
				const hit = (value.results ?? []).find(
					(row) => typeof row.content === "string" && row.content.includes("lantern"),
				);
				assert.ok(hit, `meaning recall missed the fact: ${JSON.stringify(recalled.value).slice(0, 300)}`);
				assert.equal(
					hit?.tier,
					"episodic",
					`the fact was not recalled from episodic memory: ${JSON.stringify(hit)}`,
				);
				assert.ok((hit?.dense_score ?? 0) > 0.5, `the hit has no dense similarity: ${JSON.stringify(hit)}`);
				await conn.close();
			} finally {
				await backend?.close();
				removeHome(home);
			}
		},
	);
});

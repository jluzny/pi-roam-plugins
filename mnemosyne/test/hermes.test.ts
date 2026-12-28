// Hermes's own Mnemosyne provider and library on throwaway databases: it sees facts Pi Roam wrote (explicit recall
// and automatic prefetch), Pi Roam sees facts Hermes wrote, and a pinned Pi Roam row survives the 72 h cleanup on
// writes from both sides while an unpinned control is deleted. Invented data only; never touches a real Hermes home.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, describe, it } from "node:test";
import { BridgeManager } from "../plugin/bridge.ts";
import { findHermesPython, type HermesFixture, makeHermesHome } from "./fixture.ts";

const python = findHermesPython();

describe(
	"Hermes's own provider and library with Pi Roam's facts",
	{ skip: python === undefined ? "Hermes not installed" : false },
	() => {
		let fixture: HermesFixture;
		let scratch: string;
		let driver: string;
		let bridge: BridgeManager;
		const savedEnv = new Map<string, string | undefined>();

		function setEnv(key: string, value: string | undefined): void {
			if (!savedEnv.has(key)) savedEnv.set(key, process.env[key]);
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}

		before(() => {
			fixture = makeHermesHome(python!);
			scratch = mkdtempSync(join(tmpdir(), "mnemosyne-hermes-"));
			driver = join(scratch, "provider-driver.py");
			writeFileSync(
				driver,
				`import json, sys
from mnemosyne_hermes import MnemosyneMemoryProvider

mode = sys.argv[1]
session = sys.argv[2]
home = sys.argv[3]
provider = MnemosyneMemoryProvider()
provider.initialize(session, hermes_home=home, profile_isolation=False, agent_context="primary")
if mode == "recall":
    query = sys.argv[4]
    recalled = json.loads(provider.handle_tool_call("mnemosyne_recall", {"query": query, "limit": 10}))
    prefetched = provider.prefetch(query, session_id=session)
    out = {
        "count": recalled.get("count"),
        "contents": [row.get("content") for row in recalled.get("results", [])],
        "prefetch": prefetched,
    }
elif mode == "remember":
    content = sys.argv[4]
    out = json.loads(provider.handle_tool_call("mnemosyne_remember", {
        "content": content,
        "importance": 0.8,
        "source": "fact",
        "scope": "global",
        "veracity": "stated",
    }))
else:
    raise SystemExit("unknown mode")
provider.shutdown()
print(json.dumps(out))
`,
			);
			bridge = new BridgeManager({ hermesHome: () => fixture.dir, deadlineMs: 4000 });
		});

		after(() => {
			bridge.stop();
			rmSync(scratch, { recursive: true, force: true });
			for (const [key, value] of savedEnv) {
				if (value === undefined) delete process.env[key];
				else process.env[key] = value;
			}
			fixture?.close();
		});

		function provider(
			mode: "recall" | "remember",
			session: string,
			arg: string,
			ttl = "168",
		): Record<string, unknown> {
			const out = execFileSync(python!, [driver, mode, session, join(fixture.dir, "profiles", "alpha"), arg], {
				env: {
					...process.env,
					HOME: fixture.dir,
					HERMES_HOME: fixture.dir,
					MNEMOSYNE_EMBEDDINGS_OFF: "1",
					MNEMOSYNE_WM_TTL_HOURS: ttl,
					PYTHONDONTWRITEBYTECODE: "1",
				},
				encoding: "utf8",
			});
			return JSON.parse(out.trim().split("\n").at(-1)!) as Record<string, unknown>;
		}

		function rows(db: string, sql: string, ...params: Array<string | number>): Array<Record<string, unknown>> {
			const conn = new DatabaseSync(db, { readOnly: true });
			try {
				return conn.prepare(sql).all(...params) as Array<Record<string, unknown>>;
			} finally {
				conn.close();
			}
		}

		function withDb<T>(db: string, fn: (conn: DatabaseSync) => T): T {
			const conn = new DatabaseSync(db);
			try {
				return fn(conn);
			} finally {
				conn.close();
			}
		}

		it("Hermes's own provider recalls a fact Pi Roam wrote, by tool and by automatic prefetch", async () => {
			const saved = await bridge.request<{ item: { id: string } }>(
				{
					op: "remember",
					profile: "alpha",
					project: "laps",
					session: "pi-session",
					text: "Project Laps zephyr widget uses cobalt flux.",
					source: "fact",
					veracity: "stated",
				},
				{ deadlineMs: 8000 },
			);
			assert.equal(saved.kind, "ok", JSON.stringify(saved));
			const seen = provider("recall", "hermes-sees-pi", "zephyr widget cobalt");
			assert.ok((seen.count as number) >= 1, JSON.stringify(seen));
			assert.ok(
				(seen.contents as string[]).includes("Project Laps zephyr widget uses cobalt flux."),
				JSON.stringify(seen),
			);
			assert.ok(
				String(seen.prefetch).includes("Project Laps zephyr widget uses cobalt flux."),
				String(seen.prefetch),
			);
		});

		it("Pi Roam recalls a fact Hermes's own provider wrote", async () => {
			const written = provider("remember", "hermes-writes-pi", "Project Laps obsidian widget needs calibration.");
			assert.equal(written.status, "stored", JSON.stringify(written));
			const found = await bridge.request<{ results: Array<Record<string, unknown>> }>({
				op: "recall",
				profile: "alpha",
				query: "obsidian widget calibration",
				limit: 10,
				includeRaw: false,
				project: "laps",
			});
			assert.equal(found.kind, "ok", JSON.stringify(found));
			if (found.kind === "ok") {
				assert.ok(
					found.result.results.some((row) => row.content === "Project Laps obsidian widget needs calibration."),
					JSON.stringify(found.result.results),
				);
			}
		});

		it("a Pi Roam row aged 100 h survives writes from both sides; an unpinned one does not", async () => {
			// The bridge runs with the 72 h working-memory TTL Hermes uses, so Pi Roam's own write runs the same trim.
			setEnv("MNEMOSYNE_WM_TTL_HOURS", "72");
			bridge.stop();
			bridge = new BridgeManager({ hermesHome: () => fixture.dir, deadlineMs: 4000 });
			const remember = async (text: string) => {
				const out = await bridge.request<{ item: { id: string } }>(
					{
						op: "remember",
						profile: "alpha",
						project: "laps",
						session: "pi-survival",
						text,
						source: "fact",
						veracity: "stated",
					},
					{ deadlineMs: 8000 },
				);
				assert.equal(out.kind, "ok", JSON.stringify(out));
				if (out.kind !== "ok") throw new Error(JSON.stringify(out));
				return out.result.item.id;
			};
			const pinned = await remember("Project Laps survival pinned zephyr.");
			const control = await remember("Project Laps survival control unpinned.");
			withDb(fixture.db.alpha, (conn) => {
				conn
					.prepare("UPDATE working_memory SET timestamp = datetime('now', '-100 hours') WHERE id IN (?, ?)")
					.run(pinned, control);
				conn.prepare("UPDATE working_memory SET pinned = 0 WHERE id = ?").run(control);
			});

			// A write from Hermes's own provider on its own session: the pinned Pi Roam row survives.
			const hermesWrite = provider("remember", "survival", "Project Laps survival hermes side obsidian.", "72");
			assert.equal(hermesWrite.status, "stored", JSON.stringify(hermesWrite));
			assert.equal(rows(fixture.db.alpha, "SELECT id FROM working_memory WHERE id = ?", pinned).length, 1);
			assert.equal(rows(fixture.db.alpha, "SELECT id FROM working_memory WHERE id = ?", control).length, 1);

			// Hermes's provider also trims its own session's aged unpinned row on its next write.
			const hermesControlText = "Project Laps survival hermes control.";
			const hermesControlWrite = provider("remember", "survival", hermesControlText, "72");
			assert.equal(hermesControlWrite.status, "stored", JSON.stringify(hermesControlWrite));
			const hermesControlId = String(hermesControlWrite.memory_id);
			withDb(fixture.db.alpha, (conn) => {
				conn
					.prepare("UPDATE working_memory SET timestamp = datetime('now', '-100 hours'), pinned = 0 WHERE id = ?")
					.run(hermesControlId);
			});
			const hermesTrigger = provider("remember", "survival", "Project Laps survival hermes trigger.", "72");
			assert.equal(hermesTrigger.status, "stored", JSON.stringify(hermesTrigger));
			assert.equal(
				rows(fixture.db.alpha, "SELECT id FROM working_memory WHERE id = ?", hermesControlId).length,
				0,
				"Hermes's aged unpinned row is trimmed",
			);
			assert.equal(
				rows(fixture.db.alpha, "SELECT id FROM working_memory WHERE id = ?", pinned).length,
				1,
				"the pinned Pi Roam row survives Hermes's write",
			);

			// A write from Pi Roam runs Mnemosyne's trim for session pi-roam: the pinned row survives, the control goes.
			await remember("Project Laps survival pi trigger cobalt.");
			assert.equal(
				rows(fixture.db.alpha, "SELECT id FROM working_memory WHERE id = ?", pinned).length,
				1,
				"the pinned Pi Roam row survives Pi Roam's write",
			);
			assert.equal(
				rows(fixture.db.alpha, "SELECT id FROM working_memory WHERE id = ?", control).length,
				0,
				"the unpinned Pi Roam control is trimmed",
			);
			assert.equal(rows(fixture.db.alpha, "PRAGMA integrity_check")[0]!.integrity_check, "ok");
		});
	},
);

// The Python bridge against throwaway Mnemosyne databases: read-only recall, read and pinned facts; profile
// isolation; nothing written to the database; timeouts, crashes, missing Python and the idle stop with fake bridges.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, describe, it } from "node:test";
import { BridgeManager, listProfiles } from "../plugin/bridge.ts";
import { BRIDGE_PYTHON } from "../plugin/bridge-script.ts";
import {
	fakePython,
	findHermesPython,
	type HermesFixture,
	LONG_TEXT_LENGTH,
	makeHermesHome,
	NOISY_RAW_ROWS,
} from "./fixture.ts";

const python = findHermesPython();

/** The rows recall counts on, before and after the bridge reads them. */
function countingRows(db: string): unknown[] {
	const conn = new DatabaseSync(db, { readOnly: true });
	try {
		return conn
			.prepare("SELECT id, recall_count, last_recalled, pinned, content FROM working_memory ORDER BY id")
			.all();
	} finally {
		conn.close();
	}
}

function sha(db: string): string {
	return createHash("sha256").update(readFileSync(db)).digest("hex");
}

function filesIn(dir: string): string[] {
	return readdirSync(dir).sort();
}

/** Sets env vars for one test and puts the old ones back. */
function withEnv<T>(vars: Record<string, string | undefined>, fn: () => Promise<T>): Promise<T> {
	const saved = new Map<string, string | undefined>();
	for (const [key, value] of Object.entries(vars)) {
		saved.set(key, process.env[key]);
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	return fn().finally(() => {
		for (const [key, value] of saved) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	});
}

function isAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

describe(
	"the Python bridge on real throwaway databases",
	{ skip: python === undefined ? "Hermes not installed" : false },
	() => {
		let fixture: HermesFixture;
		let bridge: BridgeManager;

		before(() => {
			fixture = makeHermesHome(python!);
			bridge = new BridgeManager({ hermesHome: () => fixture.dir, deadlineMs: 4000 });
		});

		after(() => {
			bridge.stop();
			fixture.close();
		});

		const recall = (profile: string, query: string, extra: Record<string, unknown> = {}) =>
			bridge.request<{ results: Array<Record<string, unknown>>; hiddenRaw: number }>({
				op: "recall",
				profile,
				query,
				limit: 8,
				includeRaw: false,
				project: null,
				...extra,
			});

		it("reads nothing into the database: no recall counts, no last_recalled, no file changed", async () => {
			const db = fixture.db.alpha;
			const beforeSha = sha(db);
			const beforeRows = countingRows(db);
			const beforeFiles = filesIn(join(fixture.dir, "profiles", "alpha", "mnemosyne", "data"));

			const found = await recall("alpha", "widgets");
			assert.equal(found.kind, "ok");
			assert.ok((found.result.results?.length ?? 0) > 0);
			const first = found.result.results[0]!;
			const read = await bridge.request<{ found: boolean }>({
				op: "read",
				profile: "alpha",
				id: String(first.id),
				includeRaw: false,
			});
			assert.equal(read.kind, "ok");
			const pinned = await bridge.request<{ facts: unknown[] }>({
				op: "pinned",
				profile: "alpha",
				project: "laps",
				includeRaw: false,
			});
			assert.equal(pinned.kind, "ok");

			assert.equal(sha(db), beforeSha, "the database file is byte-identical");
			assert.deepEqual(countingRows(db), beforeRows, "recall_body rows unchanged");
			const afterFiles = filesIn(join(fixture.dir, "profiles", "alpha", "mnemosyne", "data"));
			const added = afterFiles.filter((name) => !beforeFiles.includes(name));
			// SQLite creates empty -wal/-shm sidecars when a WAL database has none; nothing else may appear.
			for (const name of added) assert.match(name, /^mnemosyne\.db-(wal|shm)$/);
			for (const name of added.filter((n) => n.endsWith("-wal"))) {
				assert.equal(statSync(join(fixture.dir, "profiles", "alpha", "mnemosyne", "data", name)).size, 0);
			}
		});

		it("recalls facts of the project first, then the rest of the profile, leaving raw rows out by default", async () => {
			const out = await recall("alpha", "widgets", { project: "laps" });
			assert.equal(out.kind, "ok");
			const ids = out.result.results.map((row) => row.id);
			assert.equal(ids[0], fixture.ids.alphaProject1, "the project's fact comes first");
			assert.ok(ids.includes(fixture.ids.alphaGeneral1), "the rest of the profile follows");
			assert.ok(!ids.includes(fixture.ids.alphaRaw1), "raw conversation row left out");
			assert.equal(out.result.hiddenRaw, 1);
			assert.equal(out.result.results[0]!.project, true);
			assert.equal(out.result.results.find((row) => row.id === fixture.ids.alphaGeneral1)!.project, false);
			assert.equal(out.result.results[0]!.content, "Project Laps widgets are red.");
			assert.equal(out.result.results[0]!.source, "fact");
			assert.match(String(out.result.results[0]!.timestamp), /^\d{4}-\d{2}-\d{2}/);

			const withRaw = await recall("alpha", "widgets", { project: "laps", includeRaw: true });
			assert.equal(withRaw.kind, "ok");
			const rawRow = withRaw.result.results.find((row) => row.id === fixture.ids.alphaRaw1);
			assert.ok(rawRow !== undefined, "raw row comes when asked for");
			assert.equal(rawRow.raw, true);
		});

		it("keeps profiles apart: beta's facts never show in alpha and the other way round", async () => {
			const inBeta = await recall("beta", "widgets", { project: "laps" });
			assert.equal(inBeta.kind, "ok");
			const betaIds = inBeta.result.results.map((row) => row.id);
			assert.ok(betaIds.includes(fixture.ids.betaProject1));
			assert.ok(!betaIds.includes(fixture.ids.alphaProject1));
			assert.ok(!betaIds.includes(fixture.ids.alphaGeneral1));
			const inAlpha = await recall("alpha", "widgets");
			assert.equal(inAlpha.kind, "ok");
			assert.ok(!inAlpha.result.results.some((row) => row.id === fixture.ids.betaProject1));
		});

		it("still finds a fact when many raw conversation rows outrank it", async () => {
			const out = await recall("noisy", "widgets", { limit: 5 });
			assert.equal(out.kind, "ok");
			const ids = out.result.results.map((row) => row.id);
			assert.ok(ids.includes(fixture.ids.noisyFact), `the fact is found among ${ids.length} results`);
			assert.ok(
				out.result.results.every((row) => row.raw === false),
				"raw rows stay out by default",
			);
			assert.ok(out.result.hiddenRaw >= NOISY_RAW_ROWS, `hiddenRaw is ${out.result.hiddenRaw}`);

			const withRaw = await recall("noisy", "widgets", { limit: 3, project: "noisy", includeRaw: true });
			assert.equal(withRaw.kind, "ok");
			assert.equal(withRaw.result.results[0]!.id, fixture.ids.noisyFact);
			assert.equal(withRaw.result.results[0]!.project, true);
			assert.ok(
				withRaw.result.results.some((row) => row.raw === true),
				"raw rows come when asked for",
			);
		});

		it("every id a recall returns can be read back (no synthetic ids from MEMORIA or fact recall)", async () => {
			for (const [profile, project] of [
				["alpha", "laps"],
				["noisy", null],
			] as const) {
				const out = await recall(profile, "widgets", { project, limit: 10 });
				assert.equal(out.kind, "ok");
				assert.ok(out.result.results.length > 0, `${profile} returned results`);
				for (const row of out.result.results) {
					const read = await bridge.request<{ found: boolean }>({
						op: "read",
						profile,
						id: String(row.id),
						includeRaw: row.raw === true,
					});
					assert.equal(read.kind, "ok", `read ${String(row.id)}`);
					assert.equal(read.kind === "ok" ? read.result.found : false, true, `${String(row.id)} is readable`);
				}
			}
		});

		it("recall cuts long text at 500 characters; read returns the whole text by id", async () => {
			const found = await recall("alpha", "detail");
			assert.equal(found.kind, "ok");
			const row = found.result.results.find((item) => item.id === fixture.ids.alphaLong);
			assert.ok(row !== undefined);
			assert.equal(String(row.content).length, 500);

			const read = await bridge.request<{ found: boolean; item?: Record<string, unknown>; pinned?: boolean }>({
				op: "read",
				profile: "alpha",
				id: fixture.ids.alphaLong!,
				includeRaw: false,
			});
			assert.equal(read.kind, "ok");
			assert.equal(read.result.found, true);
			assert.equal(String(read.result.item!.content).length, LONG_TEXT_LENGTH);
			assert.ok(String(read.result.item!.content).endsWith("detail"));
			assert.equal(read.result.pinned, false);

			const missing = await bridge.request<{ found: boolean }>({
				op: "read",
				profile: "alpha",
				id: "no-such-id",
				includeRaw: false,
			});
			assert.equal(missing.kind, "ok");
			assert.equal(missing.result.found, false);
		});

		it("refuses to read a raw conversation row unless raw rows are allowed", async () => {
			const refused = await bridge.request({
				op: "read",
				profile: "alpha",
				id: fixture.ids.alphaRaw1!,
				includeRaw: false,
			});
			assert.equal(refused.kind, "unavailable");
			assert.equal(refused.kind === "unavailable" ? refused.reason : "", "raw-hidden");
			const allowed = await bridge.request<{ found: boolean; item?: Record<string, unknown> }>({
				op: "read",
				profile: "alpha",
				id: fixture.ids.alphaRaw1!,
				includeRaw: true,
			});
			assert.equal(allowed.kind, "ok");
			assert.equal(allowed.result.item!.raw, true);
		});

		it("lists pinned facts of a project, sorted by id, leaving out other projects and unpinned rows", async () => {
			const out = await bridge.request<{ facts: Array<Record<string, unknown>> }>({
				op: "pinned",
				profile: "alpha",
				project: "laps",
				includeRaw: false,
			});
			assert.equal(out.kind, "ok");
			const ids = out.result.facts.map((fact) => String(fact.id));
			assert.deepEqual(ids, [fixture.ids.alphaPinned1, fixture.ids.alphaPinned2].sort());
			assert.ok(!ids.includes(fixture.ids.alphaPinnedOther));
			assert.ok(!ids.includes(fixture.ids.alphaProject1));
		});

		it("answers missing-profile for a profile without a database and creates no file", async () => {
			const out = await recall("ghost", "widgets");
			assert.equal(out.kind, "unavailable");
			assert.equal(out.kind === "unavailable" ? out.reason : "", "missing-profile");
			assert.equal(existsSync(join(fixture.dir, "profiles", "ghost")), false);
		});

		it("refuses a profile name that is not a plain name (a path never reaches the filesystem)", async () => {
			for (const name of ["../x", "a/b", "", "x y"]) {
				const out = await recall(name, "widgets");
				assert.equal(out.kind, "unavailable");
				assert.equal(out.kind === "unavailable" ? out.reason : "", "bad-request");
			}
		});
	},
);

describe("the bridge manager with fake bridges", () => {
	let dir: string;

	before(() => {
		dir = mkdtempSync(join(tmpdir(), "mnemosyne-fake-"));
	});

	after(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	const ECHO = `
const fs = require("fs");
const readline = require("readline");
const mode = process.env.PI_MNEMOSYNE_FAKE_MODE || "echo";
const state = process.env.PI_MNEMOSYNE_FAKE_STATE + "." + process.pid;
const pidfile = process.env.PI_MNEMOSYNE_FAKE_PID;
let run = 1;
try { run = Number(fs.readFileSync(process.env.PI_MNEMOSYNE_FAKE_STATE, "utf8")) + 1; } catch {}
fs.writeFileSync(process.env.PI_MNEMOSYNE_FAKE_STATE, String(run));
if (pidfile) fs.writeFileSync(pidfile, String(process.pid));
process.stdout.write(JSON.stringify({ event: "ready", version: "fake" }) + "\\n");
if (mode === "hang") { setInterval(() => {}, 1000); }
else if (mode === "crash-once" && run === 1) { process.stdin.once("data", () => process.exit(3)); }
else {
  readline.createInterface({ input: process.stdin }).on("line", (line) => {
    const msg = JSON.parse(line);
    const answer = { req: msg.req, ok: true, result: { echo: msg.op, run } };
    if (mode === "slow") setTimeout(() => process.stdout.write(JSON.stringify(answer) + "\\n"), 5000);
    else process.stdout.write(JSON.stringify(answer) + "\\n");
  });
}
void state;
`;

	function fake(mode: string): { python: string; state: string; pid: string } {
		const python = fakePython(dir, `fake-${mode}`, ECHO);
		return { python, state: join(dir, `state-${mode}`), pid: join(dir, `pid-${mode}`) };
	}

	it("returns unavailable (no-python) when Hermes's wrapper manifest is missing, naming where it looked", async () => {
		const empty = mkdtempSync(join(tmpdir(), "mnemosyne-empty-"));
		const manager = new BridgeManager({ hermesHome: () => empty });
		try {
			const out = await withEnv({ PI_MNEMOSYNE_PYTHON: undefined }, () =>
				manager.request({ op: "recall", profile: "alpha" }),
			);
			assert.equal(out.kind, "unavailable");
			assert.equal(out.kind === "unavailable" ? out.reason : "", "no-python");
			assert.ok(out.kind === "unavailable" && out.message.includes("mnemosyne-wrapper.json"));
		} finally {
			manager.stop();
			rmSync(empty, { recursive: true, force: true });
		}
	});

	it("returns unavailable (no-python) when the Python cannot start", async () => {
		const manager = new BridgeManager({ hermesHome: () => dir });
		try {
			const out = await withEnv({ PI_MNEMOSYNE_PYTHON: join(dir, "no-such-python") }, () =>
				manager.request({ op: "recall", profile: "alpha" }),
			);
			assert.equal(out.kind, "unavailable");
			assert.equal(out.kind === "unavailable" ? out.reason : "", "no-python");
		} finally {
			manager.stop();
		}
	});

	it("waits at most the deadline for a hung bridge, kills it, and answers unavailable (timeout)", async () => {
		const hang = fake("hang");
		const manager = new BridgeManager({
			hermesHome: () => dir,
			deadlineMs: 300,
			startMs: 3000,
		});
		try {
			const started = Date.now();
			const out = await withEnv(
				{
					PI_MNEMOSYNE_PYTHON: hang.python,
					PI_MNEMOSYNE_FAKE_MODE: "hang",
					PI_MNEMOSYNE_FAKE_STATE: hang.state,
					PI_MNEMOSYNE_FAKE_PID: hang.pid,
				},
				() => manager.request({ op: "recall", profile: "alpha" }),
			);
			const elapsed = Date.now() - started;
			assert.equal(out.kind, "unavailable");
			assert.equal(out.kind === "unavailable" ? out.reason : "", "timeout");
			assert.ok(elapsed < 2000, `answered after ${elapsed} ms`);
			assert.ok(elapsed >= 250, `waited the deadline (${elapsed} ms)`);
			// The hung process was killed.
			const pid = Number(readFileSync(hang.pid, "utf8"));
			for (let i = 0; i < 40 && isAlive(pid); i++) await new Promise((resolve) => setTimeout(resolve, 50));
			assert.equal(isAlive(pid), false, "the hung bridge was killed");
		} finally {
			manager.stop();
		}
	});

	it("starts a new bridge after a crash and answers the next request", async () => {
		const crash = fake("crash-once");
		const manager = new BridgeManager({ hermesHome: () => dir, deadlineMs: 1000, startMs: 3000 });
		try {
			const env = {
				PI_MNEMOSYNE_PYTHON: crash.python,
				PI_MNEMOSYNE_FAKE_MODE: "crash-once",
				PI_MNEMOSYNE_FAKE_STATE: crash.state,
			};
			const first = await withEnv(env, () => manager.request<{ echo: string }>({ op: "recall" }));
			assert.equal(first.kind, "unavailable");
			assert.equal(first.kind === "unavailable" ? first.reason : "", "broken");
			const second = await withEnv(env, () => manager.request<{ echo: string; run: number }>({ op: "recall" }));
			assert.equal(second.kind, "ok");
			assert.deepEqual(second.result, { echo: "recall", run: 2 });
		} finally {
			manager.stop();
		}
	});

	it("stops an idle bridge and starts a new one on the next request", async () => {
		const echo = fake("echo");
		const manager = new BridgeManager({ hermesHome: () => dir, deadlineMs: 1000, startMs: 3000, idleMs: 120 });
		try {
			const env = {
				PI_MNEMOSYNE_PYTHON: echo.python,
				PI_MNEMOSYNE_FAKE_MODE: "echo",
				PI_MNEMOSYNE_FAKE_STATE: echo.state,
				PI_MNEMOSYNE_FAKE_PID: echo.pid,
			};
			const first = await withEnv(env, () => manager.request<{ run: number }>({ op: "recall" }));
			assert.equal(first.kind, "ok");
			const pid = Number(readFileSync(echo.pid, "utf8"));
			for (let i = 0; i < 60 && isAlive(pid); i++) await new Promise((resolve) => setTimeout(resolve, 50));
			assert.equal(isAlive(pid), false, "the idle bridge stopped");
			const second = await withEnv(env, () => manager.request<{ run: number }>({ op: "recall" }));
			assert.equal(second.kind, "ok");
			assert.equal(second.result.run, 2, "a new process answered");
		} finally {
			manager.stop();
		}
	});
});

describe("the bridge script's Python rules", { skip: python === undefined ? "Hermes not installed" : false }, () => {
	it("drops rows that are not memory rows, maps a memoria_source to its real id, and over-fetches past raw rows", () => {
		const dir = mkdtempSync(join(tmpdir(), "mnemosyne-py-"));
		try {
			const script = join(dir, "bridge.py");
			writeFileSync(script, BRIDGE_PYTHON);
			const driver = join(dir, "driver.py");
			writeFileSync(
				driver,
				`import json, sys
ns = {"__name__": "bridge"}
exec(compile(open(sys.argv[1]).read(), "bridge.py", "exec"), ns)
row = ns["_memory_row"]
copied = row({"id": "memoria_source_w2", "tier": "memoria_source", "source_memory_id": "w2", "source": "fact"})
out = {
    "working": row({"id": "w1", "tier": "working"})["id"],
    "episodic": row({"id": "e1", "tier": "episodic"})["id"],
    "memoria": row({"id": "memoria_recent", "tier": "memoria"}),
    "fact": row({"id": "cf_123", "tier": "fact"}),
    "copied_id": copied["id"],
    "copied_tier": copied["tier"],
}
calls = []
def fake_recall(beam, query, k, channel):
    calls.append(k)
    raw = [{"id": f"r{i}", "source": "conversation", "tier": "working"} for i in range(min(k, 150))]
    if k >= 200:
        raw.append({"id": "fact1", "source": "fact", "tier": "working"})
    return raw
ns["_recall"] = fake_recall
kept, hidden = ns["_recall_items"](None, "widgets", 3, None, False)
out["kept"] = [k["id"] for k in kept]
out["calls"] = calls
out["hidden"] = len(hidden)
print(json.dumps(out))
`,
			);
			const ran = execFileSync(python!, [driver, script], {
				encoding: "utf8",
				env: {
					...process.env,
					HERMES_HOME: dir,
					MNEMOSYNE_DATA_DIR: join(dir, "data"),
					MNEMOSYNE_EMBEDDINGS_OFF: "1",
					PYTHONDONTWRITEBYTECODE: "1",
				},
			});
			const out = JSON.parse(ran.trim().split("\n").at(-1) ?? "{}") as Record<string, unknown>;
			assert.equal(out.working, "w1");
			assert.equal(out.episodic, "e1");
			assert.equal(out.memoria, null);
			assert.equal(out.fact, null);
			assert.equal(out.copied_id, "w2");
			assert.equal(out.copied_tier, "working");
			assert.deepEqual(out.kept, ["fact1"], "the fact is found behind 150 raw rows");
			assert.deepEqual(out.calls, [30, 120, 480], "recall was asked for more rows each round");
			assert.equal(out.hidden, 150);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("the profile list", { skip: python === undefined ? "Hermes not installed" : false }, () => {
	it("lists the profiles whose database exists, and says when the Hermes folder is missing", () => {
		const fixture = makeHermesHome(python!);
		try {
			const listed = listProfiles(fixture.dir);
			assert.deepEqual(listed.profiles, ["alpha", "beta", "noisy"]);
			assert.equal(listed.problem, null);
			const missing = listProfiles(join(fixture.dir, "nope"));
			assert.deepEqual(missing.profiles, []);
			assert.ok(missing.problem !== null);
		} finally {
			fixture.close();
		}
	});
});

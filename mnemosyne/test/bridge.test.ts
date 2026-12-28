// The Python bridge against throwaway Mnemosyne databases: read-only recall, read and pinned facts; profile
// isolation; nothing written to the database; timeouts, crashes, missing Python and the idle stop with fake bridges.

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
	chmodSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, afterEach, before, describe, it } from "node:test";
import { activeBridge, BridgeManager, installBridge, listProfiles } from "../plugin/bridge.ts";
import { BRIDGE_PYTHON } from "../plugin/bridge-script.ts";
import {
	bankDb,
	fakePython,
	findHermesPython,
	type HermesDir,
	type HermesFixture,
	LONG_TEXT_LENGTH,
	makeHermesDir,
	makeHermesHome,
	NOISY_RAW_ROWS,
	oldDb,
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
			const dataDir = dirname(db);
			const beforeFiles = filesIn(dataDir);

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
			const afterFiles = filesIn(dataDir);
			const added = afterFiles.filter((name) => !beforeFiles.includes(name));
			// SQLite creates empty -wal/-shm sidecars when a WAL database has none; nothing else may appear.
			for (const name of added) assert.match(name, /^mnemosyne\.db-(wal|shm)$/);
			for (const name of added.filter((n) => n.endsWith("-wal"))) {
				assert.equal(statSync(join(dataDir, name)).size, 0);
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

describe(
	"writes through the Python bridge on throwaway databases",
	{ skip: python === undefined ? "Hermes not installed" : false },
	() => {
		let fixture: HermesFixture;
		let bridge: BridgeManager;
		let schemaBefore: number;

		before(() => {
			fixture = makeHermesHome(python!);
			bridge = new BridgeManager({ hermesHome: () => fixture.dir, deadlineMs: 4000 });
			const conn = new DatabaseSync(fixture.db.alpha, { readOnly: true });
			try {
				schemaBefore = Number(
					(conn.prepare("PRAGMA schema_version").get() as { schema_version: number }).schema_version,
				);
			} finally {
				conn.close();
			}
		});

		after(() => {
			bridge.stop();
			fixture.close();
		});

		type WriteOutcome<T> = { kind: "ok"; result: T } | { kind: "unavailable"; reason: string; message: string };
		const write = <T>(payload: { op: string } & Record<string, unknown>): Promise<WriteOutcome<T>> =>
			bridge.request<T>(payload, { deadlineMs: 8000 });

		async function save(text: string, extra: Record<string, unknown> = {}) {
			const out = await write<{
				duplicate: boolean;
				pinned: boolean;
				item: Record<string, unknown>;
			}>({
				op: "remember",
				profile: "alpha",
				project: "laps",
				session: "session-1",
				text,
				source: "fact",
				veracity: "stated",
				validUntil: null,
				tags: [],
				...extra,
			});
			assert.equal(out.kind, "ok", JSON.stringify(out));
			if (out.kind !== "ok") throw new Error(JSON.stringify(out));
			return out.result;
		}

		function rowsOf(db: string, sql: string, ...params: Array<string | number>): Array<Record<string, unknown>> {
			const conn = new DatabaseSync(db, { readOnly: true });
			try {
				return conn.prepare(sql).all(...params) as Array<Record<string, unknown>>;
			} finally {
				conn.close();
			}
		}

		function piRows(db: string): Array<Record<string, unknown>> {
			return rowsOf(db, "SELECT * FROM working_memory WHERE author_id = 'pi-roam' ORDER BY id");
		}

		/** Holds SQLite's write lock on `db` through a separate connection until `release` (or the end of `work`). */
		async function withWriteLock<T>(db: string, work: (release: () => void) => Promise<T>): Promise<T> {
			const locker = new DatabaseSync(db);
			let open = true;
			locker.exec("BEGIN IMMEDIATE");
			const release = () => {
				if (!open) return;
				open = false;
				try {
					locker.exec("ROLLBACK");
				} finally {
					locker.close();
				}
			};
			try {
				return await work(release);
			} finally {
				release();
			}
		}

		it("writes one pinned Pi Roam row with the design's fields, searchable at once by recall and read", async () => {
			const saved = await save("Project Laps uses zephyr calibration.", {
				source: "preference",
				veracity: "stated",
				validUntil: "2027-01-31",
				tags: ["setup", "calibration"],
			});
			assert.equal(saved.duplicate, false);
			assert.equal(saved.pinned, true);
			const item = saved.item as Record<string, unknown>;
			const id = String(item.id);
			assert.equal(item.content, "Project Laps uses zephyr calibration.");
			assert.equal(item.source, "preference");
			assert.equal(item.importance, 0.8);
			assert.equal(item.scope, "global");
			assert.equal(item.channelId, "project:laps");
			assert.equal(item.authorId, "pi-roam");
			assert.equal(item.veracity, "stated");
			assert.equal(item.tier, "working");
			assert.equal(item.raw, false);
			assert.equal(item.project, true);
			assert.match(String(item.timestamp), /^\d{4}-\d{2}-\d{2}/);

			const rows = rowsOf(fixture.db.alpha, "SELECT * FROM working_memory WHERE id = ?", id);
			assert.equal(rows.length, 1);
			const row = rows[0]!;
			assert.equal(row.scope, "global");
			assert.equal(row.session_id, "pi-roam");
			assert.equal(row.author_id, "pi-roam");
			assert.equal(row.source, "preference");
			assert.equal(row.importance, 0.8);
			assert.equal(row.veracity, "stated");
			assert.equal(row.channel_id, "project:laps");
			assert.equal(row.pinned, 1);
			assert.equal(row.valid_until, "2027-01-31");
			assert.deepEqual(JSON.parse(String(row.metadata_json)), {
				origin: "pi-roam",
				pi_session: "session-1",
				tags: ["setup", "calibration"],
			});
			assert.ok(row.created_at !== null);
			const fts = rowsOf(fixture.db.alpha, "SELECT id FROM fts_working WHERE id = ?", id);
			assert.equal(fts.length, 1, "FTS index has the row (trigger ran)");
			assert.equal(
				rowsOf(fixture.db.beta, "SELECT id FROM working_memory WHERE author_id = 'pi-roam'").length,
				0,
				"a write to alpha never touches beta",
			);

			const found = await bridge.request<{ results: Array<Record<string, unknown>>; hiddenRaw: number }>({
				op: "recall",
				profile: "alpha",
				query: "zephyr",
				limit: 5,
				includeRaw: false,
				project: "laps",
			});
			assert.equal(found.kind, "ok");
			if (found.kind === "ok") {
				assert.equal(found.result.results[0]!.id, id);
				assert.equal(found.result.results[0]!.authorId, "pi-roam");
				assert.equal(found.result.results[0]!.project, true);
			}
			const read = await bridge.request<{ found: boolean; item: Record<string, unknown>; pinned: boolean }>({
				op: "read",
				profile: "alpha",
				id,
				includeRaw: false,
			});
			assert.equal(read.kind, "ok");
			if (read.kind === "ok") {
				assert.equal(read.result.found, true);
				assert.equal(read.result.pinned, true);
				assert.equal(read.result.item.content, "Project Laps uses zephyr calibration.");
			}
		});

		it("sets importance from the source and stores validUntil and tags", async () => {
			const identity = await save("Project Laps identity note is meira.", { source: "identity" });
			const insight = await save("Project Laps insight note is northstar.", { source: "insight" });
			const fact = await save("Project Laps fact note is quartzite.", { source: "fact" });
			const preference = await save("Project Laps preference note is silverline.", { source: "preference" });
			assert.equal((identity.item as Record<string, unknown>).importance, 0.9);
			assert.equal((insight.item as Record<string, unknown>).importance, 0.7);
			assert.equal((fact.item as Record<string, unknown>).importance, 0.7);
			assert.equal((preference.item as Record<string, unknown>).importance, 0.8);
			const dated = await save("Project Laps event note ends soon.", {
				validUntil: "2027-02-28",
				tags: ["deadline"],
			});
			const row = rowsOf(
				fixture.db.alpha,
				"SELECT valid_until, metadata_json FROM working_memory WHERE id = ?",
				String((dated.item as Record<string, unknown>).id),
			)[0]!;
			assert.equal(row.valid_until, "2027-02-28");
			assert.deepEqual(JSON.parse(String(row.metadata_json)).tags, ["deadline"]);
		});

		it("refuses a duplicate fact without writing, matching Hermes's and Pi Roam's rows", async () => {
			const before = piRows(fixture.db.alpha).length;
			const sameAsHermes = await save("Project Laps widgets are red.");
			assert.equal(sameAsHermes.duplicate, true);
			assert.equal((sameAsHermes.item as Record<string, unknown>).id, fixture.ids.alphaProject1);
			assert.equal((sameAsHermes.item as Record<string, unknown>).authorId, "");
			assert.equal((sameAsHermes.item as Record<string, unknown>).project, true);
			assert.equal(piRows(fixture.db.alpha).length, before, "nothing written for a Hermes duplicate");

			const first = await save("Project Laps duplicate test is sylph.");
			const second = await save("project laps duplicate test is sylph.");
			assert.equal(first.duplicate, false);
			assert.equal(second.duplicate, true);
			assert.equal((second.item as Record<string, unknown>).id, (first.item as Record<string, unknown>).id);
			assert.equal((second.item as Record<string, unknown>).project, true);
			assert.equal(piRows(fixture.db.alpha).length, before + 1, "only one row written");
		});

		it("another project's row, an expired row and a superseded row do not block a save; the project flag follows the session's project", async () => {
			const shared = "Project Laps and Other share quartz calibration.";
			const inLaps = await save(shared);
			const inOther = await save(shared, { project: "other" });
			assert.equal(inLaps.duplicate, false);
			assert.equal(inOther.duplicate, false, "another project's live row does not block the save");
			assert.notEqual((inLaps.item as Record<string, unknown>).id, (inOther.item as Record<string, unknown>).id);
			assert.equal((inLaps.item as Record<string, unknown>).channelId, "project:laps");
			assert.equal((inOther.item as Record<string, unknown>).channelId, "project:other");
			assert.equal((inOther.item as Record<string, unknown>).project, true);

			const expired = await save("Project Laps expired duplicate is vapor.", { validUntil: "2020-01-01" });
			const afterExpired = await save("Project Laps expired duplicate is vapor.");
			assert.equal(expired.duplicate, false);
			assert.equal(afterExpired.duplicate, false, "an expired row does not block the save");
			assert.notEqual(
				(expired.item as Record<string, unknown>).id,
				(afterExpired.item as Record<string, unknown>).id,
			);

			const superseded = await save("Project Laps superseded duplicate is flicker.");
			const supersededId = String((superseded.item as Record<string, unknown>).id);
			{
				const conn = new DatabaseSync(fixture.db.alpha);
				try {
					conn.prepare("UPDATE working_memory SET superseded_by = 'anotherfact' WHERE id = ?").run(supersededId);
				} finally {
					conn.close();
				}
			}
			const afterSuperseded = await save("Project Laps superseded duplicate is flicker.");
			assert.equal(afterSuperseded.duplicate, false, "a superseded row does not block the save");
			assert.notEqual((afterSuperseded.item as Record<string, unknown>).id, supersededId);

			const unreferenced = await save("Project Laps unscoped duplicate is mirage.");
			const unreferencedId = String((unreferenced.item as Record<string, unknown>).id);
			{
				const conn = new DatabaseSync(fixture.db.alpha);
				try {
					conn.prepare("UPDATE working_memory SET channel_id = '' WHERE id = ?").run(unreferencedId);
				} finally {
					conn.close();
				}
			}
			const sameText = await save("Project Laps unscoped duplicate is mirage.");
			assert.equal(sameText.duplicate, true);
			assert.equal((sameText.item as Record<string, unknown>).id, unreferencedId);
			assert.equal(
				(sameText.item as Record<string, unknown>).project,
				false,
				"a duplicate outside this project is not marked as this project's",
			);
		});

		it("refuses secrets, emails, account numbers, long text and a missing project name, writing nothing", async () => {
			const before = piRows(fixture.db.alpha).length;
			const refused = [
				"Project Laps API key is sk-live1234567890abcdef",
				"Project Laps password is hunter2",
				"Project Laps contact anna@example.test for access",
				"Project Laps account number 4111 1111 1111 1111",
				"Project Laps account number 12345678",
				"Project Laps token: ghp_abcdefghijklmnopqrstuvwxyz0123456789",
				"Project Laps key is 0123456789abcdef0123456789abcdef",
				'Project Laps {"token": "abc123"}',
				'Project Laps api_key = "abc123"',
				'Project Laps Authorization: Bearer "abc123def"',
				'Project Laps {"password": "hunter2"}',
				"Project Laps pass: x",
				'Project Laps export SECRET_KEY="hunter2"',
				"Project Laps card 4111.1111.1111.1111",
				"Project Laps IBAN DE89.3704.0044.0532.0130.00",
				"Project Laps phone +1 (555) 123-4567",
			];
			for (const text of refused) {
				const out = await write({
					op: "remember",
					profile: "alpha",
					project: "laps",
					session: "s",
					text,
					source: "fact",
					veracity: "stated",
				});
				assert.equal(out.kind, "unavailable", text);
				if (out.kind === "unavailable") assert.equal(out.reason, "secret", `${text}: ${out.message}`);
			}
			const tooLong = await write({
				op: "remember",
				profile: "alpha",
				project: "laps",
				session: "s",
				text: `Project Laps ${"word ".repeat(90)}`,
				source: "fact",
				veracity: "stated",
			});
			assert.equal(tooLong.kind, "unavailable");
			if (tooLong.kind === "unavailable") assert.equal(tooLong.reason, "too-long");

			const noProject = await write({
				op: "remember",
				profile: "alpha",
				project: "laps",
				session: "s",
				text: "Widgets are red.",
				source: "fact",
				veracity: "stated",
			});
			assert.equal(noProject.kind, "unavailable");
			if (noProject.kind === "unavailable") {
				assert.equal(noProject.reason, "missing-project");
				assert.ok(noProject.message.includes("laps"), noProject.message);
			}

			const badVeracity = await write({
				op: "remember",
				profile: "alpha",
				project: "laps",
				session: "s",
				text: "Project Laps bad veracity text.",
				source: "fact",
				veracity: "maybe",
			});
			assert.equal(badVeracity.kind, "unavailable");
			if (badVeracity.kind === "unavailable") assert.equal(badVeracity.reason, "bad-request");

			const badDate = await write({
				op: "remember",
				profile: "alpha",
				project: "laps",
				session: "s",
				text: "Project Laps bad date text.",
				source: "fact",
				veracity: "stated",
				validUntil: "2027-13-40",
			});
			assert.equal(badDate.kind, "unavailable");
			if (badDate.kind === "unavailable") assert.equal(badDate.reason, "bad-request");

			const missingProfile = await write({
				op: "remember",
				profile: "ghost",
				project: "laps",
				session: "s",
				text: "Project Laps ghost text.",
				source: "fact",
				veracity: "stated",
			});
			assert.equal(missingProfile.kind, "unavailable");
			if (missingProfile.kind === "unavailable") assert.equal(missingProfile.reason, "missing-profile");
			assert.equal(existsSync(join(fixture.dir, "profiles", "ghost")), false, "no database created");

			assert.equal(piRows(fixture.db.alpha).length, before, "no refused write reached the database");
			// A date in a safe fact is not mistaken for an account number.
			const dated = await save("Project Laps ships on 2027-01-31.");
			assert.equal(dated.duplicate, false);
		});

		it("leaves ordinary numbers in facts alone: year ranges, line ranges, dates, tickets, order numbers, row counts and UUIDs", async () => {
			const ordinary = [
				"Project Laps supports years 2020-2025.",
				"Project Laps prints lines 1200-1300 in the log.",
				"Project Laps release date is 20261228.",
				"Project Laps ticket 12345678 is open.",
				"Project Laps order 48219374 shipped.",
				"Project Laps has 123456789 rows.",
				"Project Laps uses UUID 550e8400-e29b-41d4-a716-446655440000.",
			];
			for (const text of ordinary) {
				const saved = await save(text);
				assert.equal(saved.duplicate, false, text);
				assert.equal((saved.item as Record<string, unknown>).content, text);
			}
		});

		it("corrects only Pi Roam's facts, keeps the id and project, updates FTS and drops a stale embedding", async () => {
			const saved = await save("Project Laps aura calibration is green.");
			const id = String((saved.item as Record<string, unknown>).id);
			{
				const conn = new DatabaseSync(fixture.db.alpha);
				try {
					conn
						.prepare("INSERT OR REPLACE INTO memory_embeddings (memory_id, embedding_json) VALUES (?, ?)")
						.run(id, "[0.1,0.2]");
				} finally {
					conn.close();
				}
			}
			const corrected = await write<{ pinned: boolean; item: Record<string, unknown> }>({
				op: "correct",
				profile: "alpha",
				id,
				text: "Project Laps aura calibration is blue.",
				veracity: "tool",
				project: "laps",
			});
			assert.equal(corrected.kind, "ok", JSON.stringify(corrected));
			if (corrected.kind === "ok") {
				assert.equal(corrected.result.pinned, true);
				assert.equal(corrected.result.item.id, id);
				assert.equal(corrected.result.item.content, "Project Laps aura calibration is blue.");
				assert.equal(corrected.result.item.importance, 0.8);
				assert.equal(corrected.result.item.veracity, "tool");
				assert.equal(corrected.result.item.channelId, "project:laps");
				assert.equal(corrected.result.item.project, true);
			}
			assert.equal(
				rowsOf(fixture.db.alpha, "SELECT memory_id FROM memory_embeddings WHERE memory_id = ?", id).length,
				0,
				"the stale embedding was dropped on correct",
			);
			const row = rowsOf(
				fixture.db.alpha,
				"SELECT content, importance, veracity, author_id, pinned FROM working_memory WHERE id = ?",
				id,
			)[0]!;
			assert.equal(row.content, "Project Laps aura calibration is blue.");
			assert.equal(row.importance, 0.8);
			assert.equal(row.veracity, "tool");
			assert.equal(row.author_id, "pi-roam");
			assert.equal(row.pinned, 1);
			const found = await bridge.request<{ results: Array<Record<string, unknown>> }>({
				op: "recall",
				profile: "alpha",
				query: "aura blue",
				limit: 5,
				includeRaw: false,
				project: "laps",
			});
			assert.equal(found.kind, "ok");
			if (found.kind === "ok")
				assert.ok(found.result.results.some((r) => r.id === id && String(r.content).includes("blue")));

			const hermes = await write({
				op: "correct",
				profile: "alpha",
				id: fixture.ids.alphaGeneral1,
				text: "Project Laps changed.",
			});
			assert.equal(hermes.kind, "unavailable");
			if (hermes.kind === "unavailable") assert.equal(hermes.reason, "not-ours");
			assert.equal(
				rowsOf(fixture.db.alpha, "SELECT content FROM working_memory WHERE id = ?", fixture.ids.alphaGeneral1)[0]!
					.content,
				"General widgets notes are blue.",
			);

			const missing = await write({
				op: "correct",
				profile: "alpha",
				id: "nosuchid",
				text: "Project Laps changed.",
			});
			assert.equal(missing.kind, "unavailable");
			if (missing.kind === "unavailable") assert.equal(missing.reason, "not-found");

			const secret = await write({ op: "correct", profile: "alpha", id, text: "Project Laps password is hunter2" });
			assert.equal(secret.kind, "unavailable");
			if (secret.kind === "unavailable") assert.equal(secret.reason, "secret");
			assert.equal(
				rowsOf(fixture.db.alpha, "SELECT content FROM working_memory WHERE id = ?", id)[0]!.content,
				"Project Laps aura calibration is blue.",
			);

			const noProject = await write({ op: "correct", profile: "alpha", id, text: "Aura calibration is blue." });
			assert.equal(noProject.kind, "unavailable");
			if (noProject.kind === "unavailable") assert.equal(noProject.reason, "missing-project");
		});

		it("correct keeps a shared embedding while another tier owns the same id, and drops it when the last parent goes", async () => {
			const saved = await save("Project Laps shared embedding fact is amber.");
			const id = String((saved.item as Record<string, unknown>).id);
			const helper = join(fixture.dir, "tier-helper.py");
			writeFileSync(
				helper,
				`import sqlite3, sys
from mnemosyne.core.beam import _BeamConnection
mode, db, rid = sys.argv[1:4]
conn = sqlite3.connect(db, factory=_BeamConnection)
try:
    if mode == "insert":
        conn.execute(
            "INSERT INTO episodic_memory (id, content, session_id, source) VALUES (?, ?, 'other-tier', 'fact')",
            (rid, "Shared episodic content"),
        )
    elif mode == "delete":
        conn.execute("DELETE FROM episodic_memory WHERE id = ?", (rid,))
    conn.commit()
finally:
    conn.close()
`,
			);
			const runTier = (mode: string) => {
				execFileSync(python!, [helper, mode, fixture.db.alpha, id], {
					env: {
						...process.env,
						HERMES_HOME: fixture.dir,
						MNEMOSYNE_EMBEDDINGS_OFF: "1",
						PYTHONDONTWRITEBYTECODE: "1",
					},
				});
			};
			runTier("insert");
			{
				const conn = new DatabaseSync(fixture.db.alpha);
				try {
					conn
						.prepare("INSERT OR REPLACE INTO memory_embeddings (memory_id, embedding_json) VALUES (?, ?)")
						.run(id, "[0.3,0.4]");
				} finally {
					conn.close();
				}
			}
			const first = await write({
				op: "correct",
				profile: "alpha",
				id,
				text: "Project Laps shared embedding fact is bronze.",
				veracity: "stated",
				project: "laps",
			});
			assert.equal(first.kind, "ok", JSON.stringify(first));
			assert.equal(
				rowsOf(fixture.db.alpha, "SELECT memory_id FROM memory_embeddings WHERE memory_id = ?", id).length,
				1,
				"the shared embedding stays while the episodic row owns the id too",
			);
			runTier("delete");
			const second = await write({
				op: "correct",
				profile: "alpha",
				id,
				text: "Project Laps shared embedding fact is copper.",
				veracity: "stated",
				project: "laps",
			});
			assert.equal(second.kind, "ok", JSON.stringify(second));
			assert.equal(
				rowsOf(fixture.db.alpha, "SELECT memory_id FROM memory_embeddings WHERE memory_id = ?", id).length,
				0,
				"the shared embedding goes once the last parent is corrected alone",
			);
		});

		it("forgets only Pi Roam's facts with their annotations and gists, and retrying forget is safe", async () => {
			const saved = await save("Project Laps temporary cobalt note.");
			const id = String((saved.item as Record<string, unknown>).id);
			const hermesId = fixture.ids.alphaProject1;
			{
				const conn = new DatabaseSync(fixture.db.alpha);
				try {
					conn.prepare("INSERT INTO annotations (memory_id, kind, value) VALUES (?, 'mentions', 'pill')").run(id);
					conn
						.prepare("INSERT INTO annotations (memory_id, kind, value) VALUES (?, 'mentions', 'hermespill')")
						.run(hermesId);
					conn.prepare("INSERT INTO gists (id, text, memory_id) VALUES ('gist-pi', 'gist pi', ?)").run(id);
					conn
						.prepare("INSERT INTO gists (id, text, memory_id) VALUES ('gist-hermes', 'gist hermes', ?)")
						.run(hermesId);
					conn
						.prepare("INSERT OR REPLACE INTO memory_embeddings (memory_id, embedding_json) VALUES (?, '[]')")
						.run(id);
				} finally {
					conn.close();
				}
			}
			const forgot = await write<{ id: string }>({ op: "forget", profile: "alpha", id });
			assert.equal(forgot.kind, "ok");
			if (forgot.kind === "ok") assert.equal(forgot.result.id, id);
			assert.equal(rowsOf(fixture.db.alpha, "SELECT id FROM working_memory WHERE id = ?", id).length, 0);
			assert.equal(rowsOf(fixture.db.alpha, "SELECT id FROM fts_working WHERE id = ?", id).length, 0);
			assert.equal(rowsOf(fixture.db.alpha, "SELECT id FROM annotations WHERE memory_id = ?", id).length, 0);
			assert.equal(rowsOf(fixture.db.alpha, "SELECT id FROM gists WHERE memory_id = ?", id).length, 0);
			assert.equal(
				rowsOf(fixture.db.alpha, "SELECT memory_id FROM memory_embeddings WHERE memory_id = ?", id).length,
				0,
			);
			assert.equal(
				rowsOf(
					fixture.db.alpha,
					"SELECT id FROM annotations WHERE memory_id = ? AND value = 'hermespill'",
					hermesId,
				).length,
				1,
			);
			assert.equal(rowsOf(fixture.db.alpha, "SELECT id FROM gists WHERE id = 'gist-hermes'").length, 1);
			const read = await bridge.request<{ found: boolean }>({ op: "read", profile: "alpha", id, includeRaw: false });
			assert.equal(read.kind, "ok");
			if (read.kind === "ok") assert.equal(read.result.found, false);

			const hermes = await write({ op: "forget", profile: "alpha", id: fixture.ids.alphaGeneral1 });
			assert.equal(hermes.kind, "unavailable");
			if (hermes.kind === "unavailable") assert.equal(hermes.reason, "not-ours");
			assert.equal(
				rowsOf(fixture.db.alpha, "SELECT id FROM working_memory WHERE id = ?", fixture.ids.alphaGeneral1).length,
				1,
			);

			const again = await write<{ id: string }>({ op: "forget", profile: "alpha", id });
			assert.equal(again.kind, "ok", "a forget retry succeeds once the fact is already gone");
			if (again.kind === "ok") assert.equal(again.result.id, id);
			const unknown = await write<{ id: string }>({ op: "forget", profile: "alpha", id: "nosuchid" });
			assert.equal(unknown.kind, "ok", "forgetting an unknown id is idempotent");
			// Bridge writes only change rows, never the schema or the journal mode.
			const pragmas = rowsOf(fixture.db.alpha, "PRAGMA schema_version");
			assert.equal(Number(pragmas[0]!.schema_version), schemaBefore, "no schema change was made");
			const journal = rowsOf(fixture.db.alpha, "PRAGMA journal_mode");
			assert.equal(String(journal[0]!.journal_mode).toLowerCase(), "wal", "the database stays in WAL mode");
		});

		it("a read during a write waiting for Hermes's external lock leaves the write in flight", async () => {
			const text = "Project Laps lock race zephyr fact.";
			await withWriteLock(fixture.db.alpha, async (release) => {
				let writeSettled = false;
				const pending = write({
					op: "remember",
					profile: "alpha",
					project: "laps",
					session: "s",
					text,
					source: "fact",
					veracity: "stated",
				}).then((result) => {
					writeSettled = true;
					return result;
				});
				await new Promise((resolve) => setTimeout(resolve, 250));
				assert.equal(writeSettled, false, "the write is waiting for the external lock");
				const read = await bridge.request(
					{ op: "recall", profile: "alpha", query: "widgets", limit: 3, includeRaw: false, project: "laps" },
					{ deadlineMs: 1000 },
				);
				assert.equal(read.kind, "ok", JSON.stringify(read));
				assert.equal(writeSettled, false, "the read did not settle or kill the waiting write");
				release();
				const result = await pending;
				assert.equal(result.kind, "ok", JSON.stringify(result));
				if (result.kind === "ok") assert.equal((result.result as Record<string, unknown>).duplicate, false);
			});
			assert.equal(
				rowsOf(fixture.db.alpha, "SELECT id FROM working_memory WHERE content = ? AND author_id = 'pi-roam'", text)
					.length,
				1,
			);
		});

		it("a write that times out says it may have been saved; retries work and a timed-out forget retries safely", async () => {
			const text = "Project Laps timeout unknown fact.";
			await withWriteLock(fixture.db.alpha, async (release) => {
				const started = Date.now();
				const out = await bridge.request(
					{
						op: "remember",
						profile: "alpha",
						project: "laps",
						session: "s",
						text,
						source: "fact",
						veracity: "stated",
					},
					{ deadlineMs: 250 },
				);
				const elapsed = Date.now() - started;
				assert.equal(out.kind, "unavailable", JSON.stringify(out));
				if (out.kind === "unavailable") {
					assert.equal(out.reason, "timeout");
					assert.match(out.message, /may or may not have been saved/);
				}
				assert.ok(elapsed >= 200 && elapsed < 3000, `timed out after ${elapsed} ms`);
				release();
			});
			assert.equal(
				rowsOf(fixture.db.alpha, "SELECT id FROM working_memory WHERE content = ?", text).length,
				0,
				"the locked write never committed",
			);
			const retry = await save(text);
			assert.equal(retry.duplicate, false, "retrying after the timeout saves the fact");
			const savedId = String((retry.item as Record<string, unknown>).id);

			await withWriteLock(fixture.db.alpha, async (release) => {
				const out = await bridge.request({ op: "forget", profile: "alpha", id: savedId }, { deadlineMs: 250 });
				assert.equal(out.kind, "unavailable", JSON.stringify(out));
				if (out.kind === "unavailable") {
					assert.equal(out.reason, "timeout");
					assert.match(out.message, /may or may not have been saved/);
				}
				release();
			});
			const forgotten = await write<{ id: string }>({ op: "forget", profile: "alpha", id: savedId });
			assert.equal(forgotten.kind, "ok", JSON.stringify(forgotten));
			const again = await write<{ id: string }>({ op: "forget", profile: "alpha", id: savedId });
			assert.equal(again.kind, "ok", "forget retry after a timeout is safe");
			assert.equal(rowsOf(fixture.db.alpha, "SELECT id FROM working_memory WHERE id = ?", savedId).length, 0);
		});

		it("a read that times out kills only the read process, not a write in flight", async () => {
			const slowScript = join(fixture.dir, "bridge-slow-recall.py");
			const injected = BRIDGE_PYTHON.replace(
				"def op_recall(args):\n",
				"def op_recall(args):\n    import time\n    time.sleep(30)\n",
			);
			assert.notEqual(injected, BRIDGE_PYTHON);
			writeFileSync(slowScript, injected);
			const wrapper = join(fixture.dir, "slow-read-python.sh");
			writeFileSync(wrapper, `#!/bin/sh\nexec "${python}" -u "${slowScript}"\n`);
			chmodSync(wrapper, 0o755);
			const savedPython = process.env.PI_MNEMOSYNE_PYTHON;
			process.env.PI_MNEMOSYNE_PYTHON = wrapper;
			const isolated = new BridgeManager({ hermesHome: () => fixture.dir, deadlineMs: 4000 });
			try {
				const readPending = isolated.request(
					{ op: "recall", profile: "alpha", query: "widgets", limit: 3, includeRaw: false, project: "laps" },
					{ deadlineMs: 300 },
				);
				await new Promise((resolve) => setTimeout(resolve, 50));
				const writePending = isolated.request(
					{
						op: "remember",
						profile: "alpha",
						project: "laps",
						session: "s",
						text: "Project Laps isolated timeout zephyr fact.",
						source: "fact",
						veracity: "stated",
					},
					{ deadlineMs: 8000 },
				);
				const [readOut, writeOut] = await Promise.all([readPending, writePending]);
				assert.equal(readOut.kind, "unavailable");
				if (readOut.kind === "unavailable") assert.equal(readOut.reason, "timeout");
				assert.equal(writeOut.kind, "ok", JSON.stringify(writeOut));
			} finally {
				isolated.stop();
				if (savedPython === undefined) delete process.env.PI_MNEMOSYNE_PYTHON;
				else process.env.PI_MNEMOSYNE_PYTHON = savedPython;
			}
		});

		it("stop and installBridge replacement drop queued writes without starting a process and mark an in-flight write uncertain", async () => {
			const counter = join(fixture.dir, "python-starts.log");
			const wrapper = join(fixture.dir, "counting-python.sh");
			writeFileSync(wrapper, `#!/bin/sh\necho start >> "${counter}"\nexec "${python}" "$@"\n`);
			chmodSync(wrapper, 0o755);
			const savedPython = process.env.PI_MNEMOSYNE_PYTHON;
			process.env.PI_MNEMOSYNE_PYTHON = wrapper;
			const previous = activeBridge();
			const isolated = new BridgeManager({ hermesHome: () => fixture.dir, deadlineMs: 4000 });
			const replacement = new BridgeManager({ hermesHome: () => fixture.dir });
			installBridge(isolated);
			try {
				// Warm the write process so the first locked write is certainly in flight when stopped.
				const warm = await isolated.request(
					{
						op: "remember",
						profile: "alpha",
						project: "laps",
						session: "s",
						text: "Project Laps stop prewarm fact.",
						source: "fact",
						veracity: "stated",
					},
					{ deadlineMs: 8000 },
				);
				assert.equal(warm.kind, "ok", JSON.stringify(warm));
				assert.equal(readFileSync(counter, "utf8").trim().split("\n").filter(Boolean).length, 1);
				await withWriteLock(fixture.db.alpha, async (release) => {
					const firstText = "Project Laps stop in flight fact.";
					const secondText = "Project Laps stop queued fact.";
					const first = isolated.request(
						{
							op: "remember",
							profile: "alpha",
							project: "laps",
							session: "s",
							text: firstText,
							source: "fact",
							veracity: "stated",
						},
						{ deadlineMs: 8000 },
					);
					await new Promise((resolve) => setTimeout(resolve, 200));
					const second = isolated.request(
						{
							op: "remember",
							profile: "alpha",
							project: "laps",
							session: "s",
							text: secondText,
							source: "fact",
							veracity: "stated",
						},
						{ deadlineMs: 8000 },
					);
					await new Promise((resolve) => setTimeout(resolve, 50));
					// Replacing the active manager stops the old one: the in-flight write is interrupted and the queued
					// write must neither run nor start a process.
					installBridge(replacement);
					release();
					const [firstOut, secondOut] = await Promise.all([first, second]);
					assert.equal(firstOut.kind, "unavailable", JSON.stringify(firstOut));
					if (firstOut.kind === "unavailable") {
						assert.match(firstOut.message, /may or may not have been saved/);
					}
					assert.equal(secondOut.kind, "unavailable", JSON.stringify(secondOut));
					if (secondOut.kind === "unavailable") {
						assert.match(secondOut.message, /memory bridge was stopped/);
						assert.doesNotMatch(secondOut.message, /may or may not have been saved/);
					}
					await new Promise((resolve) => setTimeout(resolve, 250));
					assert.equal(
						readFileSync(counter, "utf8").trim().split("\n").filter(Boolean).length,
						1,
						"no process was started after stop, neither for the in-flight write nor for the queued one",
					);
					// The in-flight write may or may not have landed; the queued one never ran.
					assert.equal(
						rowsOf(fixture.db.alpha, "SELECT id FROM working_memory WHERE content = ?", secondText).length,
						0,
					);
				});
			} finally {
				replacement.stop();
				if (previous !== undefined) installBridge(previous);
				if (savedPython === undefined) delete process.env.PI_MNEMOSYNE_PYTHON;
				else process.env.PI_MNEMOSYNE_PYTHON = savedPython;
			}
		});

		it("runs Mnemosyne's own trim on writes: a pinned Pi Roam row survives, an unpinned one is deleted", async () => {
			// A child bridge process with the 72 h TTL Hermes uses, so the trim this test exercises is the 72 h cleanup.
			const script = join(fixture.dir, "bridge-72h.py");
			writeFileSync(script, BRIDGE_PYTHON);
			const driver = join(fixture.dir, "drive-72h.py");
			writeFileSync(
				driver,
				`import json, os, sys
ns = {"__name__": "bridge"}
exec(compile(open(sys.argv[1]).read(), "bridge.py", "exec"), ns)
def write(text):
    return ns["op_remember"]({"profile": "alpha", "project": "laps", "session": "s", "text": text, "source": "fact", "veracity": "stated"})
pinned = write("Project Laps trim pinned zephyr.")
control = write("Project Laps trim control unpinned.")
print(json.dumps({"pinned": pinned["item"]["id"], "control": control["item"]["id"]}))
`,
			);
			const env = {
				...process.env,
				HERMES_HOME: fixture.dir,
				MNEMOSYNE_EMBEDDINGS_OFF: "1",
				MNEMOSYNE_WM_TTL_HOURS: "72",
				PYTHONDONTWRITEBYTECODE: "1",
			};
			const ids = JSON.parse(
				execFileSync(python!, [driver, script], { env, encoding: "utf8" }).trim().split("\n").at(-1)!,
			) as { pinned: string; control: string };
			// Age both rows to 100 h and unpin the control (as Mnemosyne leaves an old non-pinned row).
			const conn = new DatabaseSync(fixture.db.alpha);
			try {
				conn
					.prepare("UPDATE working_memory SET timestamp = datetime('now', '-100 hours') WHERE id IN (?, ?)")
					.run(ids.pinned, ids.control);
				conn.prepare("UPDATE working_memory SET pinned = 0 WHERE id = ?").run(ids.control);
			} finally {
				conn.close();
			}
			// The next write through a bridge process with the 72 h TTL runs the trim.
			const savedTtl = process.env.MNEMOSYNE_WM_TTL_HOURS;
			process.env.MNEMOSYNE_WM_TTL_HOURS = "72";
			const envManager = new BridgeManager({ hermesHome: () => fixture.dir, deadlineMs: 4000 });
			try {
				const out = await envManager.request(
					{
						op: "remember",
						profile: "alpha",
						project: "laps",
						session: "s",
						text: "Project Laps trim trigger fact.",
						source: "fact",
						veracity: "stated",
					},
					{ deadlineMs: 8000 },
				);
				assert.equal(out.kind, "ok", JSON.stringify(out));
			} finally {
				envManager.stop();
				if (savedTtl === undefined) delete process.env.MNEMOSYNE_WM_TTL_HOURS;
				else process.env.MNEMOSYNE_WM_TTL_HOURS = savedTtl;
			}
			assert.equal(
				rowsOf(fixture.db.alpha, "SELECT id FROM working_memory WHERE id = ?", ids.pinned).length,
				1,
				"pinned row survives",
			);
			assert.equal(
				rowsOf(fixture.db.alpha, "SELECT id FROM working_memory WHERE id = ?", ids.control).length,
				0,
				"unpinned control is trimmed",
			);
			assert.equal(rowsOf(fixture.db.alpha, "PRAGMA integrity_check")[0]!.integrity_check, "ok");
		});

		it("refuses writes on an untested Mnemosyne version while reads continue", () => {
			const script = join(fixture.dir, "bridge-version.py");
			writeFileSync(script, BRIDGE_PYTHON);
			const driver = join(fixture.dir, "drive-version.py");
			writeFileSync(
				driver,
				`import json, os, sys
ns = {"__name__": "bridge"}
exec(compile(open(sys.argv[1]).read(), "bridge.py", "exec"), ns)
out = {}
recalled = ns["op_recall"]({"profile": "alpha", "query": "zephyr", "limit": 3, "includeRaw": False, "project": "laps"})
out["readCount"] = len(recalled["results"])
ns["VERSION"] = "9.9.9"
try:
    ns["op_remember"]({"profile": "alpha", "project": "laps", "session": "s", "text": "Project Laps version refusal fact.", "source": "fact", "veracity": "stated"})
    out["write"] = "allowed"
except ns["BadRequest"] as exc:
    out["write"] = exc.kind
out["readAfter"] = len(ns["op_recall"]({"profile": "alpha", "query": "zephyr", "limit": 3, "includeRaw": False, "project": "laps"})["results"])
print(json.dumps(out))
`,
			);
			const ran = execFileSync(python!, [driver, script], {
				env: {
					...process.env,
					HERMES_HOME: fixture.dir,
					MNEMOSYNE_EMBEDDINGS_OFF: "1",
					PYTHONDONTWRITEBYTECODE: "1",
				},
				encoding: "utf8",
			});
			const out = JSON.parse(ran.trim().split("\n").at(-1)!) as Record<string, unknown>;
			assert.ok((out.readCount as number) >= 1);
			assert.equal(out.write, "untested-version");
			assert.ok((out.readAfter as number) >= 1);
		});

		it("four writers at once lose no rows and leave the database intact", async () => {
			const writerScript = join(fixture.dir, "hermes-writer.py");
			writeFileSync(
				writerScript,
				`import os, sys
from mnemosyne.core.memory import Mnemosyne
writer = int(sys.argv[1])
m = Mnemosyne(session_id=f"concurrent-hermes-{writer}", db_path=os.environ["TEST_DB"], channel_id="project:laps")
for i in range(3):
    mid = m.beam.remember(f"Concurrent test hermes writer {writer} fact {i}.", source="fact", scope="global", importance=0.7)
    assert mid
print("ok")
`,
			);
			const runHermes = (writer: number) =>
				new Promise<string>((resolve, reject) => {
					const child = spawn(python!, [writerScript, String(writer)], {
						env: {
							...process.env,
							TEST_DB: fixture.db.alpha,
							HERMES_HOME: fixture.dir,
							MNEMOSYNE_EMBEDDINGS_OFF: "1",
							PYTHONDONTWRITEBYTECODE: "1",
						},
					});
					let out = "";
					let err = "";
					child.stdout.on("data", (chunk) => {
						out += String(chunk);
					});
					child.stderr.on("data", (chunk) => {
						err += String(chunk);
					});
					child.on("error", reject);
					child.on("close", (code) => {
						if (code === 0) resolve(out.trim());
						else reject(new Error(`hermes writer ${writer} exited ${code}: ${err}`));
					});
				});
			const bridgeWrites = [0, 1, 2].map((i) =>
				write({
					op: "remember",
					profile: "alpha",
					project: "laps",
					session: "s",
					text: `Concurrent test bridge writer laps fact ${i}.`,
					source: "fact",
					veracity: "stated",
				}),
			);
			const results = await Promise.all([runHermes(0), runHermes(1), runHermes(2), ...bridgeWrites]);
			for (const result of results) {
				if (typeof result === "object") assert.equal(result.kind, "ok", JSON.stringify(result));
			}
			const rows = rowsOf(
				fixture.db.alpha,
				"SELECT content FROM working_memory WHERE content LIKE 'Concurrent test %'",
			);
			const contents = new Set(rows.map((row) => String(row.content)));
			assert.equal(contents.size, 12, "all four writers' rows are there");
			for (let w = 0; w < 3; w++) {
				for (let i = 0; i < 3; i++) assert.ok(contents.has(`Concurrent test hermes writer ${w} fact ${i}.`));
			}
			for (let i = 0; i < 3; i++) assert.ok(contents.has(`Concurrent test bridge writer laps fact ${i}.`));
			assert.equal(rowsOf(fixture.db.alpha, "PRAGMA integrity_check")[0]!.integrity_check, "ok");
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

/** A copy of one fixture database at `to`, with its WAL merged into the main file. */
function copyDb(from: string, to: string): void {
	mkdirSync(dirname(to), { recursive: true });
	copyFileSync(from, to);
	if (existsSync(`${from}-wal`)) copyFileSync(`${from}-wal`, `${to}-wal`);
	const conn = new DatabaseSync(to);
	try {
		conn.exec("PRAGMA wal_checkpoint(TRUNCATE)");
	} finally {
		conn.close();
	}
}

describe("where a profile's database lives", { skip: python === undefined ? "Hermes not installed" : false }, () => {
	let fixture: HermesFixture;
	let home: HermesDir | undefined;
	let bridge: BridgeManager | undefined;

	before(() => {
		fixture = makeHermesHome(python!);
	});

	afterEach(() => {
		bridge?.stop();
		bridge = undefined;
		home?.close();
		home = undefined;
	});

	after(() => {
		fixture.close();
	});

	function start(): string {
		home = makeHermesDir(python!);
		bridge = new BridgeManager({ hermesHome: () => home!.dir, deadlineMs: 4000 });
		return home.dir;
	}

	function recall(profile: string, query: string) {
		return bridge!.request<{ results: Array<{ id: string; content: string }>; hiddenRaw: number }>({
			op: "recall",
			profile,
			query,
			limit: 8,
			includeRaw: false,
			project: null,
		});
	}

	it("uses and lists a profile whose database is only at the bank path", async () => {
		const dir = start();
		copyDb(fixture.db.alpha, bankDb(dir, "developer"));
		const out = await recall("developer", "widgets");
		assert.equal(out.kind, "ok", JSON.stringify(out));
		if (out.kind === "ok") {
			assert.ok(out.result.results.some((row) => row.id === fixture.ids.alphaProject1));
		}
		assert.equal(existsSync(oldDb(dir, "developer")), false, "no old-path file is created");
		assert.deepEqual(listProfiles(dir).profiles, ["developer"]);
	});

	it("uses the bank database when a stale old-path file also exists", async () => {
		const dir = start();
		const stale = oldDb(dir, "reviewer");
		copyDb(fixture.db.alpha, bankDb(dir, "reviewer"));
		copyDb(fixture.db.beta, stale);
		const staleSha = sha(stale);
		const out = await recall("reviewer", "widgets");
		assert.equal(out.kind, "ok", JSON.stringify(out));
		if (out.kind === "ok") {
			const contents = out.result.results.map((row) => row.content);
			assert.ok(contents.includes("Project Laps widgets are red."), JSON.stringify(contents));
			assert.ok(!contents.includes("Beta widgets are green."), "the stale old file is not read");
		}
		const tea = await recall("reviewer", "tea");
		assert.equal(tea.kind, "ok", JSON.stringify(tea));
		if (tea.kind === "ok") assert.equal(tea.result.results.length, 0, "beta's fact is only in the stale file");
		assert.equal(sha(stale), staleSha, "the stale file is left untouched");
		assert.deepEqual(listProfiles(dir).profiles, ["reviewer"]);
	});

	it("writes to the bank database when a stale old-path file also exists", async () => {
		const dir = start();
		const bank = bankDb(dir, "reviewer");
		const stale = oldDb(dir, "reviewer");
		copyDb(fixture.db.alpha, bank);
		copyDb(fixture.db.beta, stale);
		const staleSha = sha(stale);
		const saved = await bridge!.request<{ item: { id: string } }>(
			{
				op: "remember",
				profile: "reviewer",
				project: "laps",
				session: "layout",
				text: "Project Laps layout writes hit the bank database.",
				source: "fact",
				veracity: "stated",
			},
			{ deadlineMs: 8000 },
		);
		assert.equal(saved.kind, "ok", JSON.stringify(saved));
		const conn = new DatabaseSync(bank, { readOnly: true });
		try {
			const rows = conn.prepare("SELECT content FROM working_memory WHERE author_id = 'pi-roam'").all() as Array<{
				content: string;
			}>;
			assert.ok(rows.some((row) => row.content === "Project Laps layout writes hit the bank database."));
		} finally {
			conn.close();
		}
		assert.equal(sha(stale), staleSha, "the stale file is left untouched");
	});

	it("still uses the old path when only it exists", async () => {
		const dir = start();
		copyDb(fixture.db.beta, oldDb(dir, "legacy"));
		const out = await recall("legacy", "widgets");
		assert.equal(out.kind, "ok", JSON.stringify(out));
		if (out.kind === "ok") {
			assert.ok(out.result.results.some((row) => row.id === fixture.ids.betaProject1));
		}
		assert.equal(existsSync(bankDb(dir, "legacy")), false, "no bank file is created");
		assert.deepEqual(listProfiles(dir).profiles, ["legacy"]);
	});

	it("answers missing-profile when neither file exists, lists nothing, and creates nothing", async () => {
		const dir = start();
		const data = join(dir, "profiles", "ghost", "mnemosyne", "data");
		mkdirSync(data, { recursive: true });
		const out = await recall("ghost", "widgets");
		assert.equal(out.kind, "unavailable");
		assert.equal(out.kind === "unavailable" ? out.reason : "", "missing-profile");
		assert.deepEqual(readdirSync(data), [], "no file is created under the profile's data folder");
		assert.equal(existsSync(bankDb(dir, "ghost")), false);
		assert.equal(existsSync(oldDb(dir, "ghost")), false);
		assert.deepEqual(listProfiles(dir).profiles, []);
	});
});

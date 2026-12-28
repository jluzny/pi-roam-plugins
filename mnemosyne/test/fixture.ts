// A throwaway Hermes home for the tests: invented profiles (alpha, beta, noisy) with invented facts in real Mnemosyne
// databases, made by Hermes's own Mnemosyne (the Python named in its wrapper manifest). Never touches a real Hermes.

import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";

/** A fact the fixture puts into a profile's database. */
export type FixtureFact = {
	readonly key: string;
	readonly text: string;
	readonly source: string;
	readonly channel: string;
	readonly pinned?: boolean;
	/** Recall importance; 0.8 when left out. Raw rows of `noisy` are higher than its fact so they outrank it. */
	readonly importance?: number;
};

const LONG_TEXT = `Long note ${"detail ".repeat(120)}`.trim();

/** How many raw conversation rows the `noisy` profile has about widgets, above its one fact. */
export const NOISY_RAW_ROWS = 120;

/** `noisy`: one low-importance fact and many higher-importance raw conversation rows that match its words. */
function noisyFacts(): FixtureFact[] {
	const rows: FixtureFact[] = [
		{
			key: "noisyFact",
			text: "Noisy project widgets keep the green belt.",
			source: "fact",
			channel: "project:noisy",
			importance: 0.3,
		},
	];
	for (let i = 0; i < NOISY_RAW_ROWS; i++) {
		rows.push({
			key: `noisyRaw${String(i).padStart(3, "0")}`,
			text: `[USER] we talked about widgets in chatter number ${i}`,
			source: "conversation",
			channel: "session-noisy",
			importance: 0.95,
		});
	}
	return rows;
}

/** The invented facts: alpha, beta and noisy never see each other's. */
export const FACTS: Readonly<Record<string, readonly FixtureFact[]>> = {
	alpha: [
		{ key: "alphaProject1", text: "Project Laps widgets are red.", source: "fact", channel: "project:laps" },
		{ key: "alphaGeneral1", text: "General widgets notes are blue.", source: "fact", channel: "other" },
		{ key: "alphaRaw1", text: "[USER] chat about widgets", source: "conversation", channel: "session-a" },
		{ key: "alphaLong", text: LONG_TEXT, source: "fact", channel: "other" },
		{
			key: "alphaPinned1",
			text: "Project Laps builds into dist/.",
			source: "fact",
			channel: "project:laps",
			pinned: true,
		},
		{
			key: "alphaPinned2",
			text: "Project Laps keeps lines at 120 characters.",
			source: "preference",
			channel: "project:laps",
			pinned: true,
		},
		{
			key: "alphaPinnedOther",
			text: "Other project is pinned.",
			source: "fact",
			channel: "project:other",
			pinned: true,
		},
	],
	beta: [
		{ key: "betaProject1", text: "Beta widgets are green.", source: "fact", channel: "project:beta", pinned: true },
		{ key: "betaUnpinned", text: "Beta prefers tea.", source: "preference", channel: "project:beta" },
	],
	noisy: noisyFacts(),
};

export const LONG_TEXT_LENGTH = LONG_TEXT.length;

/** The Python Hermes's wrapper manifest names, or `undefined` when Hermes is not installed here (tests skip). */
export function findHermesPython(): string | undefined {
	const override = process.env.PI_MNEMOSYNE_TEST_PYTHON?.trim();
	if (override) return override;
	const hermesHome = process.env.HERMES_HOME?.trim() || join(homedir(), ".hermes");
	const wrapper = join(hermesHome, "plugins", "mnemosyne", "mnemosyne-wrapper.json");
	if (!existsSync(wrapper)) return undefined;
	try {
		const parsed: unknown = JSON.parse(readFileSync(wrapper, "utf8"));
		const python = (parsed as { python?: unknown }).python;
		return typeof python === "string" && python !== "" && existsSync(python) ? python : undefined;
	} catch {
		return undefined;
	}
}

const BUILD_DB = `
import json, os, sqlite3, sys
from pathlib import Path

facts = json.loads(os.environ["FIXTURE_FACTS"])
home = Path(os.environ["HERMES_HOME"])
from mnemosyne.core.memory import Mnemosyne

ids = {}
made = {}
for profile, entries in facts.items():
    db = home / "profiles" / profile / "mnemosyne" / "data" / "banks" / profile / "mnemosyne.db"
    db.parent.mkdir(parents=True, exist_ok=True)
    for entry in entries:
        key = (str(db), entry["channel"])
        m = made.get(key)
        if m is None:
            m = Mnemosyne(session_id="fixture", db_path=db, channel_id=entry["channel"])
            made[key] = m
        mid = m.beam.remember(
            entry["text"],
            source=entry["source"],
            scope="global",
            importance=float(entry.get("importance", 0.8)),
        )
        ids[entry["key"]] = mid
    conn = sqlite3.connect(str(db))
    for entry in entries:
        if entry.get("pinned"):
            conn.execute("UPDATE working_memory SET pinned = 1 WHERE id = ?", (ids[entry["key"]],))
    conn.commit()
    conn.close()
print(json.dumps(ids))
`;

/** A throwaway Hermes home with only Hermes's wrapper manifest: a test can place its own profile databases in it. */
export type HermesDir = {
	readonly dir: string;
	readonly wrapper: string;
	readonly close: () => void;
};

/** Makes a throwaway Hermes home with Hermes's wrapper manifest and no profiles yet. */
export function makeHermesDir(python: string): HermesDir {
	const dir = mkdtempSync(join(tmpdir(), "mnemosyne-test-"));
	const wrapper = join(dir, "plugins", "mnemosyne", "mnemosyne-wrapper.json");
	mkdirSync(dirname(wrapper), { recursive: true });
	writeFileSync(wrapper, JSON.stringify({ package: "mnemosyne_hermes", python, schema_version: 1 }));
	return { dir, wrapper, close: () => rmSync(dir, { recursive: true, force: true }) };
}

/** Where Hermes keeps a named profile's live database when profile isolation is on. */
export function bankDb(dir: string, profile: string): string {
	return join(dir, "profiles", profile, "mnemosyne", "data", "banks", profile, "mnemosyne.db");
}

/** The pre-isolation path of a named profile's database (live when the profile has isolation off). */
export function oldDb(dir: string, profile: string): string {
	return join(dir, "profiles", profile, "mnemosyne", "data", "mnemosyne.db");
}

export type HermesFixture = {
	/** The temporary Hermes home (`HERMES_HOME`). */
	readonly dir: string;
	readonly python: string;
	/** The database of each profile. */
	readonly db: Readonly<Record<string, string>>;
	/** The id of each fixture fact, by its key. */
	readonly ids: Readonly<Record<string, string>>;
	/** The Python named in the wrapper manifest inside the temporary Hermes home. */
	readonly wrapper: string;
	readonly close: () => void;
};

/** Makes a temporary Hermes home with Hermes's wrapper manifest and the alpha and beta databases. */
export function makeHermesHome(python: string): HermesFixture {
	const home = makeHermesDir(python);
	const dir = home.dir;
	const wrapper = home.wrapper;
	const scratch = join(dir, ".fixture-data");
	mkdirSync(scratch, { recursive: true });
	const out = execFileSync(python, ["-c", BUILD_DB], {
		env: {
			...process.env,
			HERMES_HOME: dir,
			MNEMOSYNE_DATA_DIR: scratch,
			MNEMOSYNE_EMBEDDINGS_OFF: "1",
			PYTHONDONTWRITEBYTECODE: "1",
			FIXTURE_FACTS: JSON.stringify(FACTS),
		},
		encoding: "utf8",
	});
	const ids = JSON.parse(out.trim().split("\n").at(-1) ?? "{}") as Record<string, string>;
	rmSync(scratch, { recursive: true, force: true });
	const db: Record<string, string> = {};
	for (const profile of Object.keys(FACTS)) {
		db[profile] = bankDb(dir, profile);
	}
	return { dir, python, db, ids, wrapper, close: home.close };
}

/** Makes an executable tiny shell wrapper that runs `nodeScript` with Node (a fake bridge Python for failure tests). */
export function fakePython(dir: string, name: string, nodeScript: string): string {
	const script = join(dir, `${name}.cjs`);
	writeFileSync(script, nodeScript);
	const wrapper = join(dir, `${name}.sh`);
	writeFileSync(wrapper, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
	chmodSync(wrapper, 0o755);
	return wrapper;
}

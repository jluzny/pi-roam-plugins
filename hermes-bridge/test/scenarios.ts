// Shared scenarios for memory.read/change and skills.read/change .
// Run unchanged against every backend: the in-memory one (test/memory-backend.ts) and the Hermes one.

import { randomUUID } from "node:crypto";
import type { Connection, Info, MemoryChange, Result, SkillChange } from "../plugin/interface.ts";

export type Opened = { conn: Connection; info: Info; close: () => Promise<void> };
export type OpenConnection = () => Promise<Opened>;

export type ScenarioResult = { name: string; ok: boolean; detail: string };

const DELIM = "\n§\n";

function cpLen(s: string): number {
	return [...s].length;
}

function check(cond: unknown, message: string): asserts cond {
	if (!cond) throw new Error(message);
}

function expectOk<T>(r: Result<T>, what: string): T {
	if (!r.ok) throw new Error(`${what}: expected ok, got ${r.reason}: ${r.message}`);
	return r;
}

function expectFail(r: Result<any>, reason: string, what: string): void {
	if (r.ok) throw new Error(`${what}: expected failure '${reason}', got ok`);
	if (r.reason !== reason) throw new Error(`${what}: expected reason '${reason}', got '${r.reason}': ${r.message}`);
}

function skillContent(name: string, body: string): string {
	return `---\nname: ${name}\ndescription: Test skill for the shared scenarios.\n---\n# ${name}\n${body}\n`;
}

async function readMemory(conn: Connection, target: "memory" | "user" = "memory") {
	const r = expectOk(await conn.memory.read(), "memory.read");
	const t = r.targets.find((x) => x.target === target);
	check(t, `memory.read: target '${target}' missing from result`);
	return t;
}

async function removeEntries(conn: Connection, target: "memory" | "user", entries: string[]): Promise<void> {
	for (const e of entries) {
		const now = await readMemory(conn, target);
		if (now.entries.includes(e)) {
			const r = await conn.memory.change(target, [{ do: "remove", old: e }], "agent");
			if (!r.ok) throw new Error(`cleanup remove failed: ${r.reason}: ${r.message}`);
		}
	}
}

async function memoryScenario(
	name: string,
	make: OpenConnection,
	body: (conn: Connection, tag: string, added: string[]) => Promise<void>,
): Promise<ScenarioResult> {
	const opened = await make();
	try {
		await body(opened.conn, randomUUID().slice(0, 8), []);
		return { name, ok: true, detail: "" };
	} catch (e) {
		return { name, ok: false, detail: e instanceof Error ? e.message : String(e) };
	} finally {
		await opened.close();
	}
}

// Adds text and records it so a failure part-way still cleans up.
async function addEntry(conn: Connection, added: string[], text: string, target: "memory" | "user" = "memory") {
	const r = await conn.memory.change(target, [{ do: "add", text }], "agent");
	added.push(text);
	return expectOk(r, "memory add");
}

async function scenarioAddRead(conn: Connection, tag: string, added: string[]) {
	const text = `add-${tag} remembers the colour blue`;
	try {
		await addEntry(conn, added, text);
		const t = await readMemory(conn);
		check(t.entries.includes(text), "added entry not in read result");
		const wantUsed = cpLen(t.entries.join(DELIM));
		check(t.used === wantUsed, `used ${t.used} != joined entries length ${wantUsed}`);
		await removeEntries(conn, "memory", [text]);
		const after = await readMemory(conn);
		check(!after.entries.includes(text), "entry still present after remove");
	} finally {
		await removeEntries(conn, "memory", added);
	}
}

async function scenarioPatchSpan(conn: Connection, tag: string, added: string[]) {
	const entry = `patch-${tag} alpha beta gamma`;
	const patched = `patch-${tag} OMEGA beta gamma`;
	try {
		await addEntry(conn, added, entry);
		const r = await conn.memory.change(
			"memory",
			[{ do: "patch", old: `patch-${tag} alpha`, text: `patch-${tag} OMEGA` }],
			"agent",
		);
		expectOk(r, "patch span");
		const t = await readMemory(conn);
		check(t.entries.includes(patched), `patched entry missing; entries: ${JSON.stringify(t.entries)}`);
		check(!t.entries.includes(entry), "old entry still present after patch");
		await removeEntries(conn, "memory", [patched]);
	} finally {
		await removeEntries(conn, "memory", added);
	}
}

async function scenarioRemove(conn: Connection, tag: string, added: string[]) {
	const entry = `remove-${tag} only this entry goes`;
	await addEntry(conn, added, entry);
	const r = await conn.memory.change("memory", [{ do: "remove", old: entry }], "agent");
	expectOk(r, "remove entry");
	const t = await readMemory(conn);
	check(!t.entries.includes(entry), "entry still present after remove");
}

async function scenarioMissingOutdated(conn: Connection, tag: string, added: string[]) {
	const before = await readMemory(conn);
	const r = await conn.memory.change(
		"memory",
		[{ do: "patch", old: `never-present-${tag}-xyz`, text: "replacement" }],
		"agent",
	);
	expectFail(r, "outdated", "patch missing old text");
	const r2 = await conn.memory.change("memory", [{ do: "remove", old: `never-present-${tag}-xyz` }], "agent");
	expectFail(r2, "outdated", "remove missing old text");
	const after = await readMemory(conn);
	check(JSON.stringify(after.entries) === JSON.stringify(before.entries), "entries changed by a failed change");
	check(after.used === before.used, "used changed by a failed change");
	void added;
}

async function scenarioAmbiguous(conn: Connection, tag: string, added: string[]) {
	const a = `dup-${tag}-a shares the marker shared-${tag}`;
	const b = `dup-${tag}-b shares the marker shared-${tag}`;
	try {
		await addEntry(conn, added, a);
		await addEntry(conn, added, b);
		const before = await readMemory(conn);
		const r = await conn.memory.change("memory", [{ do: "patch", old: `shared-${tag}`, text: "X" }], "agent");
		expectFail(r, "ambiguous", "patch text in two entries");
		const r2 = await conn.memory.change("memory", [{ do: "remove", old: `shared-${tag}` }], "agent");
		expectFail(r2, "ambiguous", "remove text in two entries");
		const after = await readMemory(conn);
		check(JSON.stringify(after.entries) === JSON.stringify(before.entries), "entries changed by ambiguous change");
		await removeEntries(conn, "memory", [a, b]);
	} finally {
		await removeEntries(conn, "memory", added);
	}
}

async function scenarioOverLimit(conn: Connection, tag: string, added: string[]) {
	const t = await readMemory(conn);
	const base = t.used;
	const limit = t.limit;
	const head = `over-${tag} `;
	const over = base === 0 ? limit + 10 : limit - base + DELIM.length + 10;
	const text = head + "x".repeat(Math.max(1, over - cpLen(head)));
	try {
		const r = await conn.memory.change("memory", [{ do: "add", text }], "agent");
		expectFail(r, "over-limit", "add over limit");
		const after = await readMemory(conn);
		check(after.used === base, `used changed on over-limit: ${base} -> ${after.used}`);
		check(JSON.stringify(after.entries) === JSON.stringify(t.entries), "entries changed on over-limit");
		check(after.limit === limit, "limit changed");
	} finally {
		await removeEntries(conn, "memory", added);
	}
}

async function scenarioBatchFitsAfterRemoval(conn: Connection, tag: string, added: string[]) {
	const t0 = await readMemory(conn);
	const base = t0.used;
	const limit = t0.limit;
	check(limit - base > 200, `not enough free space for the scenario (used ${base}, limit ${limit})`);
	const fillerHead = `filler-${tag} `;
	let fillerLen: number;
	let newLen: number;
	if (base === 0) {
		fillerLen = Math.min(200, Math.floor(limit / 3));
		newLen = limit;
	} else {
		fillerLen = Math.min(200, Math.floor((limit - base - DELIM.length) / 4));
		check(fillerLen >= 20, `small free space (${limit - base})`);
		newLen = limit - base - DELIM.length;
	}
	check(newLen > cpLen(`new-${tag} `) + 10, "no room for the new entry");
	const filler = fillerHead + "f".repeat(Math.max(1, fillerLen - cpLen(fillerHead)));
	const newEntry = `new-${tag} ` + "n".repeat(Math.max(1, newLen - cpLen(`new-${tag} `)));
	try {
		await addEntry(conn, added, filler);
		// The add alone must fail against the store that already holds the filler.
		const single = await conn.memory.change("memory", [{ do: "add", text: newEntry }], "agent");
		expectFail(single, "over-limit", "add of new entry alone above the limit");
		const changes: MemoryChange[] = [
			{ do: "remove", old: filler },
			{ do: "add", text: newEntry },
		];
		const batch = await conn.memory.change("memory", changes, "agent");
		expectOk(batch, "batch remove filler and add new entry");
		const after = await readMemory(conn);
		check(after.entries.includes(newEntry), "new entry missing after batch");
		check(!after.entries.includes(filler), "filler still present after batch");
		check(after.used <= limit, `used ${after.used} above limit ${limit}`);
		const expectedUsed = base === 0 ? cpLen(newEntry) : base + DELIM.length + cpLen(newEntry);
		check(after.used === expectedUsed, `unexpected used ${after.used}, wanted ${expectedUsed}`);
		await removeEntries(conn, "memory", [newEntry]);
	} finally {
		await removeEntries(conn, "memory", added);
	}
}

async function scenarioBatchBadLeavesNothing(conn: Connection, tag: string, added: string[]) {
	const before = await readMemory(conn);
	const good = `batch-good-${tag} must not appear`;
	try {
		const r = await conn.memory.change(
			"memory",
			[
				{ do: "add", text: good },
				{ do: "patch", old: `never-${tag}-in-batch`, text: "y" },
			],
			"agent",
		);
		expectFail(r, "outdated", "batch with one bad change");
		const after = await readMemory(conn);
		check(!after.entries.includes(good), "good part of a failed batch was applied");
		check(JSON.stringify(after.entries) === JSON.stringify(before.entries), "entries changed by a failed batch");
		check(after.used === before.used, "used changed by a failed batch");
	} finally {
		await removeEntries(conn, "memory", added);
	}
}

async function newSkill(conn: Connection, tag: string, body = "line one\nline two"): Promise<string> {
	const name = `proof-${tag}`;
	const content = skillContent(name, body);
	expectOk(await conn.skills.change([{ do: "create", name, content }], "agent"), "create skill");
	return name;
}

async function scenarioSkillCreate(conn: Connection, tag: string, _added: string[]) {
	const name = `create-${tag}`;
	const content = skillContent(name, "first body line\nsecond body line");
	expectOk(await conn.skills.change([{ do: "create", name, content }], "agent"), "create skill");
	const read = expectOk(await conn.skills.read(name), "read created skill");
	check(read.content.includes(`# ${name}`), "read content missing the body");
	check(read.files.includes("SKILL.md"), `files missing SKILL.md: ${JSON.stringify(read.files)}`);
	const again = await conn.skills.change([{ do: "create", name, content }], "agent");
	expectFail(again, "exists", "create existing skill");
}

async function scenarioSkillPatch(conn: Connection, tag: string, _added: string[]) {
	const name = `patch-${tag}`;
	const oldLine = `value: old-${tag}`;
	const newLine = `value: new-${tag}`;
	expectOk(
		await conn.skills.change([{ do: "create", name, content: skillContent(name, oldLine) }], "agent"),
		"create skill for patch",
	);
	expectOk(await conn.skills.change([{ do: "patch", name, old: oldLine, text: newLine }], "agent"), "patch skill");
	const read = expectOk(await conn.skills.read(name), "read patched skill");
	check(read.content.includes(newLine), "patched line missing");
	check(!read.content.includes(oldLine), "old line still present");
	const stale = await conn.skills.change(
		[{ do: "patch", name, old: `absent-${tag}-marker-zzz`, text: "should not land" }],
		"agent",
	);
	expectFail(stale, "outdated", "outdated skill patch");
	const after = expectOk(await conn.skills.read(name), "read after outdated patch");
	check(after.content.includes(newLine), "content changed by outdated patch");
	check(!after.content.includes("should not land"), "outdated patch was applied");
}

async function scenarioSkillFile(conn: Connection, tag: string, _added: string[]) {
	const name = `file-${tag}`;
	const file = `references/ref-${tag}.md`;
	const content = `Reference body for ${tag}.\nSecond line.\n`;
	expectOk(
		await conn.skills.change([{ do: "create", name, content: skillContent(name, "needs a reference") }], "agent"),
		"create skill for file",
	);
	expectOk(await conn.skills.change([{ do: "write-file", name, file, content }], "agent"), "write skill file");
	const read = expectOk(await conn.skills.read(name, file), "read skill file");
	check(read.content === content, `file content mismatch: ${JSON.stringify(read.content)}`);
	check(read.files.includes(file), `files list missing ${file}: ${JSON.stringify(read.files)}`);
	const whole = expectOk(await conn.skills.read(name), "read skill with file");
	check(whole.files.includes(file), `SKILL.md read files list missing ${file}: ${JSON.stringify(whole.files)}`);
}

async function scenarioSkillPathOutside(conn: Connection, tag: string, _added: string[]) {
	const name = `path-${tag}`;
	expectOk(
		await conn.skills.change([{ do: "create", name, content: skillContent(name, "path checks") }], "agent"),
		"create skill for path checks",
	);
	const badChanges: SkillChange[] = [
		{ do: "write-file", name, file: `../escape-${tag}.md`, content: "x" },
		{ do: "write-file", name, file: `/tmp/escape-${tag}.md`, content: "x" },
		{ do: "write-file", name, file: "elsewhere/a.txt", content: "x" },
		{ do: "write-file", name: `../evil-${tag}`, file: "references/a.md", content: "x" },
	];
	for (const c of badChanges) {
		const r = await conn.skills.change([c], "agent");
		expectFail(r, "invalid", `path outside refused: ${JSON.stringify(c)}`);
	}
	const read = await conn.skills.read(name, "../escape.md");
	expectFail(read, "invalid", "read path outside refused");
}

export async function runScenarios(make: OpenConnection): Promise<ScenarioResult[]> {
	const results: ScenarioResult[] = [];
	const memoryScenarios: Array<[string, typeof scenarioAddRead]> = [
		["memory add and read", scenarioAddRead],
		["memory patch a span", scenarioPatchSpan],
		["memory remove", scenarioRemove],
		["memory old text missing is outdated", scenarioMissingOutdated],
		["memory old text in two entries is ambiguous", scenarioAmbiguous],
		["memory over the limit changes nothing", scenarioOverLimit],
		["memory batch fits only after its removal", scenarioBatchFitsAfterRemoval],
		["memory batch with one bad change leaves nothing", scenarioBatchBadLeavesNothing],
	];
	for (const [name, fn] of memoryScenarios) {
		const opened = await make();
		const added: string[] = [];
		const tag = randomUUID().slice(0, 8);
		let result: ScenarioResult;
		try {
			await fn(opened.conn, tag, added);
			result = { name, ok: true, detail: "" };
		} catch (e) {
			result = { name, ok: false, detail: e instanceof Error ? e.message : String(e) };
		} finally {
			try {
				await removeEntries(opened.conn, "memory", added);
			} catch {
				/* scenario already failed */
			}
			await opened.close();
		}
		results.push(result);
	}
	const skillScenarios: Array<[string, typeof scenarioSkillCreate]> = [
		["skills create, read, create again is exists", scenarioSkillCreate],
		["skills patch and outdated patch", scenarioSkillPatch],
		["skills write and read a file", scenarioSkillFile],
		["skills path outside refused", scenarioSkillPathOutside],
	];
	for (const [name, fn] of skillScenarios) {
		const opened = await make();
		let result: ScenarioResult;
		try {
			await fn(opened.conn, randomUUID().slice(0, 8), []);
			result = { name, ok: true, detail: "" };
		} catch (e) {
			result = { name, ok: false, detail: e instanceof Error ? e.message : String(e) };
		} finally {
			await opened.close();
		}
		results.push(result);
	}
	return results;
}

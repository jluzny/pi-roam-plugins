// The checks beside the sandbox's own gateway: memory and skills shared live with a
// running Hermes, marks, usage, bridge kills during writes and a clean protocol channel.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { type HermesBackend, hermesBackend } from "../plugin/backends/index.ts";
import type { Connection, Info } from "../plugin/interface.ts";
import {
	COMPANION_DIR,
	clearMemory,
	eventCount,
	expectOk,
	gwChat,
	hermesPython,
	SKIP_OUTSIDE_SANDBOX,
	sandboxEnv,
	scriptMessage,
	skillContent,
	sleep,
	toolResultOk,
	toolResultsForMarker,
	uniqueTag,
	waitForScriptEvent,
} from "./hermes-util.ts";

const env = sandboxEnv("/proof/.hermes");
let backend: HermesBackend;
let conn: Connection;
let info: Info;

describe("the Hermes backend beside its own gateway", { skip: SKIP_OUTSIDE_SANDBOX }, () => {
	before(async () => {
		backend = hermesBackend({ profile: "default", env });
		const opened = expectOk(await backend.open({ place: "main", conversation: "main", config: {} }), "backend.open");
		conn = opened.connection;
		info = opened.info;
	});

	after(async () => {
		await conn?.close();
		await backend?.close();
	});

	before(() => {
		assert.equal(info.abilities.skills, true, "Hermes backend info.abilities.skills is false");
	});

	it("B2: memory, both at once", { timeout: 120_000 }, async () => {
		await clearMemory(conn);
		const tag = uniqueTag();
		const calls = Array.from({ length: 20 }, (_, i) => ({
			name: "memory",
			arguments: { target: "memory", operations: [{ action: "add", content: `gw-b2-${tag}-${i}` }] },
		}));
		const before = eventCount();
		const gwPromise = gwChat(scriptMessage(calls));
		const ev = await waitForScriptEvent(before);
		const bStart = Date.now();
		for (let i = 0; i < 20; i++) {
			expectOk(
				await conn.memory.change("memory", [{ do: "add", text: `br-b2-${tag}-${i}` }], "agent"),
				`bridge add ${i}`,
			);
		}
		const bEnd = Date.now();
		const reply = await gwPromise;
		assert.equal(reply.status, 200, `gateway chat status ${reply.status}: ${reply.text.slice(0, 200)}`);
		const overlap = Math.min(bEnd, reply.ended) - Math.max(bStart, Math.round(Number(ev.t) * 1000));
		assert.ok(overlap > 0, `writer intervals did not overlap (${overlap}ms)`);
		const read = expectOk(await conn.memory.read(), "memory.read");
		const entries = read.targets.find((target) => target.target === "memory")?.entries ?? [];
		const expected = new Set<string>();
		for (let i = 0; i < 20; i++) {
			expected.add(`gw-b2-${tag}-${i}`);
			expected.add(`br-b2-${tag}-${i}`);
		}
		assert.equal(entries.length, 40, `expected 40 entries, got ${entries.length}`);
		for (const entry of entries) {
			assert.ok(expected.has(entry), `unexpected or broken entry: ${JSON.stringify(entry)}`);
		}
	});

	it("B3: skill, both at once", { timeout: 120_000 }, async () => {
		const tag = uniqueTag();
		const skill = `b3-${tag}`;
		const lines: string[] = [];
		for (let i = 0; i < 20; i++) {
			lines.push(`gw-${String(i).padStart(2, "0")}: old`);
			lines.push(`br-${String(i).padStart(2, "0")}: old`);
		}
		lines.push("race-line: old");
		expectOk(
			await conn.skills.change(
				[{ do: "create", name: skill, content: skillContent(skill, lines.join("\n")) }],
				"agent",
			),
			"create b3 skill",
		);
		const calls = Array.from({ length: 20 }, (_, i) => ({
			name: "skill_manage",
			arguments: {
				operations: [
					{
						action: "patch",
						name: skill,
						old_string: `gw-${String(i).padStart(2, "0")}: old`,
						new_string: `gw-${String(i).padStart(2, "0")}: NEW-${tag}`,
					},
				],
			},
		}));
		const before = eventCount();
		const gwPromise = gwChat(scriptMessage(calls));
		const ev = await waitForScriptEvent(before);
		const bStart = Date.now();
		for (let i = 0; i < 20; i++) {
			expectOk(
				await conn.skills.change(
					[
						{
							do: "patch",
							name: skill,
							old: `br-${String(i).padStart(2, "0")}: old`,
							text: `br-${String(i).padStart(2, "0")}: NEW-${tag}`,
						},
					],
					"agent",
				),
				`bridge patch ${i}`,
			);
		}
		const bEnd = Date.now();
		const reply = await gwPromise;
		assert.equal(reply.status, 200, `gateway chat status ${reply.status}: ${reply.text.slice(0, 200)}`);
		const overlap = Math.min(bEnd, reply.ended) - Math.max(bStart, Math.round(Number(ev.t) * 1000));
		assert.ok(overlap > 0, `writer intervals did not overlap (${overlap}ms)`);
		const afterRead = expectOk(await conn.skills.read(skill), "read b3 skill");
		let missing = 0;
		for (let i = 0; i < 20; i++) {
			const index = String(i).padStart(2, "0");
			if (!afterRead.content.includes(`gw-${index}: NEW-${tag}`)) missing++;
			if (!afterRead.content.includes(`br-${index}: NEW-${tag}`)) missing++;
			if (afterRead.content.includes(`gw-${index}: old`) || afterRead.content.includes(`br-${index}: old`))
				missing++;
		}
		assert.equal(missing, 0, `${missing} of the 40 patches missing or old line still present`);

		const raceTag = uniqueTag();
		const raceCalls = [
			{
				name: "skill_manage",
				arguments: {
					operations: [
						{
							action: "patch",
							name: skill,
							old_string: "race-line: old",
							new_string: `race-line: GW-${raceTag}`,
						},
					],
				},
			},
		];
		const beforeRace = eventCount();
		const gwRace = gwChat(scriptMessage(raceCalls));
		await waitForScriptEvent(beforeRace);
		const bridgeRaceP = conn.skills.change(
			[{ do: "patch", name: skill, old: "race-line: old", text: `race-line: BR-${raceTag}` }],
			"agent",
		);
		const [raceReply, bridgeRace] = await Promise.all([gwRace, bridgeRaceP]);
		assert.equal(raceReply.status, 200, `race gateway chat status ${raceReply.status}`);
		const gwResults = toolResultsForMarker(raceTag);
		const gwOk = gwResults.some((text) => toolResultOk(text) === true);
		if (bridgeRace.ok) {
			assert.ok(!gwOk, "both the bridge and the gateway applied the same-text patch");
			assert.ok(gwResults.length > 0, "gateway returned no tool result for the losing patch");
			assert.match(
				gwResults.join(" "),
				/could not find a match/i,
				"gateway losing answer was not a missing-old-text failure",
			);
		} else {
			assert.equal(bridgeRace.reason, "outdated", `bridge lost with reason ${bridgeRace.reason}`);
			assert.ok(gwOk, "bridge lost but the gateway did not win");
		}
		const raced = expectOk(await conn.skills.read(skill), "read raced skill");
		const hasGw = raced.content.includes(`race-line: GW-${raceTag}`);
		const hasBr = raced.content.includes(`race-line: BR-${raceTag}`);
		assert.notEqual(hasGw, hasBr, "race line has neither or both winners");
	});

	it("B5: marks through the bridge block the gateway and work", { timeout: 120_000 }, async () => {
		const tag = uniqueTag();
		const skill = `b5-${tag}`;
		expectOk(
			await conn.skills.change([{ do: "create", name: skill, content: skillContent(skill, "value: 0") }], "agent"),
			"create b5 skill",
		);
		expectOk(await conn.skills.mark(skill, "lock"), "lock");
		const turnA = uniqueTag();
		const lockMsg = scriptMessage([
			{
				name: "skill_manage",
				arguments: {
					operations: [{ action: "patch", name: skill, old_string: "value: 0", new_string: `value: 1-${turnA}` }],
				},
			},
		]);
		const repA = await gwChat(lockMsg);
		assert.equal(repA.status, 200, `locked gateway turn status ${repA.status}`);
		assert.match(
			toolResultsForMarker(turnA).join(" "),
			/locked/i,
			"gateway patch on a locked skill did not report locked",
		);
		const lockedRead = expectOk(await conn.skills.read(skill), "read locked skill");
		assert.ok(
			lockedRead.content.includes("value: 0") && !lockedRead.content.includes(`value: 1-${turnA}`),
			"locked skill changed",
		);

		expectOk(await conn.skills.mark(skill, "unlock"), "unlock");
		const turnB = uniqueTag();
		const unlockMsg = scriptMessage([
			{
				name: "skill_manage",
				arguments: {
					operations: [{ action: "patch", name: skill, old_string: "value: 0", new_string: `value: 1-${turnB}` }],
				},
			},
		]);
		const repB = await gwChat(unlockMsg);
		assert.equal(repB.status, 200, `unlocked gateway turn status ${repB.status}`);
		const resB = toolResultsForMarker(turnB);
		assert.ok(
			resB.some((text) => toolResultOk(text) === true),
			`gateway patch after unlock failed: ${resB.join(" ").slice(0, 200)}`,
		);
		const unlockedRead = expectOk(await conn.skills.read(skill), "read unlocked skill");
		assert.ok(unlockedRead.content.includes(`value: 1-${turnB}`), "unlocked skill patch missing");

		expectOk(await conn.skills.mark(skill, "archive"), "archive");
		const archived = await conn.skills.read(skill);
		assert.ok(
			!archived.ok && archived.reason === "not-found",
			`archived skill read should be not-found, got ${JSON.stringify(archived).slice(0, 160)}`,
		);
		const listArchived = expectOk(await conn.skills.list({ archived: true }), "skills.list archived");
		assert.ok(
			listArchived.skills.some((row) => row.name === skill || row.name.startsWith(skill)),
			"archived skill not listed",
		);
		expectOk(await conn.skills.mark(skill, "restore"), "restore");
		const restored = expectOk(await conn.skills.read(skill), "read restored skill");
		assert.ok(restored.content.includes(`value: 1-${turnB}`), "restored skill content lost");
	});

	it("B6: reading a skill raises its use count by one", { timeout: 120_000 }, async () => {
		const skill = `b6-${uniqueTag()}`;
		expectOk(
			await conn.skills.change([{ do: "create", name: skill, content: skillContent(skill, "b6 body") }], "agent"),
			"create b6 skill",
		);
		const before = expectOk(await conn.skills.list({ archived: false }), "skills.list before");
		const rowBefore = before.skills.find((row) => row.name === skill);
		assert.ok(rowBefore, "b6 skill not in list before");
		expectOk(await conn.skills.read(skill), "skills.read");
		const after = expectOk(await conn.skills.list({ archived: false }), "skills.list after");
		const rowAfter = after.skills.find((row) => row.name === skill);
		assert.ok(rowAfter, "b6 skill not in list after");
		assert.equal(rowAfter.uses, rowBefore.uses + 1, `use count went ${rowBefore.uses} -> ${rowAfter.uses}`);
	});

	it("lists category and duplicate skill names readably without duplicate aliases", { timeout: 120_000 }, async () => {
		const tag = uniqueTag();
		const dup = `dup-${tag}`;
		const home = "/proof/.hermes";
		const catOne = join(home, "skills", `cat-one-${tag}`, dup);
		const catTwo = join(home, "skills", `cat-two-${tag}`, dup);
		mkdirSync(catOne, { recursive: true });
		mkdirSync(catTwo, { recursive: true });
		writeFileSync(join(catOne, "SKILL.md"), skillContent(dup, `body-one-${tag}`));
		writeFileSync(join(catTwo, "SKILL.md"), skillContent(dup, `body-two-${tag}`));
		const usagePath = join(home, "skills", ".usage.json");
		let usage: Record<string, unknown> = {};
		try {
			const parsed = JSON.parse(readFileSync(usagePath, "utf8"));
			if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
				usage = parsed as Record<string, unknown>;
			}
		} catch {
			usage = {};
		}
		usage[dup] = { state: "stale", pinned: true, locked: true, use_count: 7, created_by: "agent" };
		writeFileSync(usagePath, JSON.stringify(usage, null, 2));
		const listed = expectOk(await conn.skills.list({ archived: false }), "skills.list duplicate names");
		const names = listed.skills.map((row) => row.name);
		assert.equal(new Set(names).size, names.length, `skills.list has duplicate names: ${JSON.stringify(names)}`);
		const matching = listed.skills.filter((row) => row.name.includes(tag));
		assert.equal(
			matching.length,
			2,
			`expected two listed names for the duplicate skill, got ${JSON.stringify(matching)}`,
		);
		for (const row of matching) {
			assert.ok(row.name.includes("/"), `expected a category path name, got ${row.name}`);
			assert.equal(row.state, "stale", `duplicate ${row.name} state was ${row.state}`);
			assert.equal(row.pinned, true, `duplicate ${row.name} lost pinned`);
			assert.equal(row.locked, true, `duplicate ${row.name} lost locked`);
			assert.equal(row.uses, 7, `duplicate ${row.name} uses was ${row.uses}`);
			assert.equal(row.managed, true, `duplicate ${row.name} lost managed`);
			const read = expectOk(await conn.skills.read(row.name), `read listed name ${row.name}`);
			const expected = row.name.startsWith(`cat-one-${tag}/`) ? `body-one-${tag}` : `body-two-${tag}`;
			assert.ok(read.content.includes(expected), `read of ${row.name} returned the wrong skill: ${read.content}`);
		}
	});

	it("lists archived skills in nested and timestamped layouts by their real names", { timeout: 120_000 }, async () => {
		const tag = uniqueTag();
		const archiveRoot = "/proof/.hermes/skills/.archive";
		const nestedName = `arch-nested-${tag}`;
		const nestedDir = join(archiveRoot, `nested-${tag}`, nestedName);
		mkdirSync(nestedDir, { recursive: true });
		writeFileSync(join(nestedDir, "SKILL.md"), skillContent(nestedName, "nested archived body"));
		const timestampName = `arch-ts-${tag}`;
		const timestampFolder = `${timestampName}-20260102030405`;
		const timestampDir = join(archiveRoot, timestampFolder);
		mkdirSync(timestampDir, { recursive: true });
		writeFileSync(join(timestampDir, "SKILL.md"), skillContent(timestampName, "timestamp archived body"));
		const listed = expectOk(await conn.skills.list({ archived: true }), "skills.list archived layouts");
		const names = listed.skills.map((row) => row.name);
		assert.ok(
			names.includes(nestedName),
			`nested archived skill missing from ${JSON.stringify(names.filter((n) => n.includes(tag)))}`,
		);
		assert.ok(
			names.includes(timestampName),
			`timestamped archived skill missing from ${JSON.stringify(names.filter((n) => n.includes(tag)))}`,
		);
		assert.ok(!names.includes(timestampFolder), "timestamped archived folder name was listed mangled");
	});

	it("B8: killing the bridge during writes loses no confirmed change", { timeout: 300_000 }, async () => {
		const tag = uniqueTag();
		const confirmed: Array<{ kind: "mem" | "skill"; label: string; i: number }> = [];
		const marker = (label: string, i: number) => `b8-${tag}-${label}${i}`;
		let killed = 0;
		let pendingWin = 0;
		for (let i = 0; i < 20; i++) {
			const isMem = i % 2 === 0;
			const kind = isMem ? "mem" : "skill";
			const cName = marker("c", i);
			const cr: unknown = isMem
				? await conn.memory.change("memory", [{ do: "add", text: cName }], "agent")
				: await conn.skills.change(
						[{ do: "create", name: cName, content: skillContent(cName, "b8 confirmed body") }],
						"agent",
					);
			expectOk(cr as { ok: boolean } as never, `confirmed bridge change ${i}`);
			confirmed.push({ kind, label: "c", i });

			const pName = marker("p", i);
			const pending: Promise<unknown> = isMem
				? conn.memory.change("memory", [{ do: "add", text: pName }], "agent")
				: conn.skills.change(
						[{ do: "create", name: pName, content: skillContent(pName, "b8 pending body") }],
						"agent",
					);
			await sleep(Math.floor(Math.random() * 8));
			await backend.bridge.kill();
			killed++;
			const res = (await pending) as { ok?: boolean; reason?: string };
			if (res?.ok === true) {
				pendingWin++;
				confirmed.push({ kind, label: "p", i });
			} else {
				assert.ok(
					res?.ok === false &&
						(res.reason === "uncertain" || res.reason === "refused" || res.reason === "unavailable"),
					`unexpected pending result: ${JSON.stringify(res)}`,
				);
			}
			const mem = await conn.memory.read();
			assert.ok(mem.ok, "memory.read after kill failed");
			const entries = mem.targets.find((target) => target.target === "memory")?.entries ?? [];
			const allowed = new Set<string>();
			for (let j = 0; j <= i; j++) {
				allowed.add(`b8-${tag}-c${j}`);
				allowed.add(`b8-${tag}-p${j}`);
				allowed.add(`gw-b8-${tag}-${j}`);
			}
			for (const entry of entries) {
				if (entry.includes(tag))
					assert.ok(allowed.has(entry), `broken or unexpected B8 memory entry: ${JSON.stringify(entry)}`);
			}
			for (const c of confirmed) {
				if (c.kind === "mem")
					assert.ok(
						entries.includes(`b8-${tag}-${c.label}${c.i}`),
						`confirmed memory change b8 ${c.label}${c.i} missing`,
					);
			}
			if (!isMem) {
				for (const label of ["c", "p"] as const) {
					const name = `b8-${tag}-${label}${i}`;
					const sr = await conn.skills.read(name);
					if (confirmed.some((c) => c.kind === "skill" && c.label === label && c.i === i)) {
						assert.ok(sr.ok && sr.content.includes(`# ${name}`), `confirmed skill create ${name} broken`);
					} else if (sr.ok) {
						assert.ok(sr.content.includes(`# ${name}`), `unconfirmed skill ${name} exists but is broken`);
					} else {
						assert.equal(sr.reason, "not-found", `unconfirmed skill ${name} failed with ${sr.reason}`);
					}
				}
			}
			const gwEntry = `gw-b8-${tag}-${i}`;
			const gwReply = await gwChat(
				scriptMessage([
					{ name: "memory", arguments: { target: "memory", operations: [{ action: "add", content: gwEntry }] } },
				]),
			);
			assert.equal(gwReply.status, 200, `gateway chat after kill ${i} failed: ${gwReply.status}`);
			const mem2 = await conn.memory.read();
			assert.ok(mem2.ok, "memory.read after gateway write failed");
			const entries2 = mem2.targets.find((target) => target.target === "memory")?.entries ?? [];
			assert.ok(entries2.includes(gwEntry), `gateway memory write ${i} missing after bridge kill`);
		}
		const finalMem = expectOk(await conn.memory.read(), "final memory.read");
		const finalSet = new Set(finalMem.targets.find((target) => target.target === "memory")?.entries ?? []);
		for (const c of confirmed) {
			const name = `b8-${tag}-${c.label}${c.i}`;
			if (c.kind === "mem") {
				assert.ok(finalSet.has(name), `final check: confirmed memory ${name} lost`);
			} else {
				const sr = await conn.skills.read(name);
				assert.ok(sr.ok && sr.content.includes(`# ${name}`), `final check: confirmed skill ${name} lost`);
			}
		}
		for (let i = 0; i < 20; i++)
			assert.ok(finalSet.has(`gw-b8-${tag}-${i}`), `final check: gateway memory ${i} lost`);
		assert.equal(killed, 20, `killed ${killed} times`);
		assert.ok(pendingWin >= 0);
	});

	it("runs hermes curator off the request loop", { timeout: 120_000 }, () => {
		const scratch = mkdtempSync(join(tmpdir(), "hermes-curator-offloop-"));
		try {
			const driver = join(scratch, "driver.py");
			const companionFile = join(COMPANION_DIR, "__init__.py");
			const code = [
				"import importlib.util, io, json, subprocess, sys, time",
				`spec = importlib.util.spec_from_file_location("pi_roam_bridge_companion", ${JSON.stringify(companionFile)})`,
				"mod = importlib.util.module_from_spec(spec)",
				"spec.loader.exec_module(mod)",
				"class Ctx:",
				'    profile_name = "default"',
				"    def dispatch_tool(self, name, tool_args, **kw):",
				'        if name == "skills_list":',
				'            return json.dumps({"success": True, "skills": []})',
				'        raise RuntimeError("unexpected tool " + name)',
				"def slow_curator(argv):",
				"    time.sleep(1.0)",
				'    return subprocess.CompletedProcess([], 0, "[]", "")',
				"mod._run_curator = slow_curator",
				"requests = [",
				'    {"id": 1, "op": "open", "args": {"place": "p", "conversation": "c"}},',
				'    {"id": 2, "op": "skills.list", "args": {"options": {"archived": False}}, "connection": "c1"},',
				'    {"id": 3, "op": "memory.read", "args": {}, "connection": "c1"},',
				"]",
				'sys.stdin = io.StringIO("\\n".join(json.dumps(r) for r in requests) + "\\n")',
				"mod._run_cli(Ctx(), [])",
				"",
			].join("\n");
			writeFileSync(driver, code);
			const proc = spawnSync(hermesPython(), [driver], {
				env: {
					HOME: "/proof",
					HERMES_HOME: "/proof/.hermes",
					PATH: "/usr/bin",
					PYTHONDONTWRITEBYTECODE: "1",
				},
				encoding: "utf8",
				timeout: 60_000,
			});
			assert.equal(proc.status, 0, `driver exited ${proc.status}: ${(proc.stderr ?? "").slice(-300)}`);
			const lines = (proc.stdout ?? "").split("\n").filter((line) => line.trim() !== "");
			const messages = lines.map((line) => JSON.parse(line) as { id?: number; started?: boolean; result?: unknown });
			assert.deepEqual(
				messages.filter((msg) => msg.started === true).map((msg) => msg.id),
				[1, 2, 3],
			);
			const resultOrder = messages.filter((msg) => "result" in msg).map((msg) => msg.id);
			assert.deepEqual(resultOrder, [1, 3, 2], `memory.read was blocked behind curator usage: ${resultOrder}`);
		} finally {
			rmSync(scratch, { recursive: true, force: true });
		}
	});

	it("B9: a driver sees only valid JSON protocol lines, and prints reach stderr", { timeout: 120_000 }, () => {
		const scratch = mkdtempSync(join(tmpdir(), "hermes-b9-"));
		try {
			const driver = join(scratch, "driver.py");
			const companionFile = join(COMPANION_DIR, "__init__.py");
			const code = [
				"import importlib.util, io, json, os, sys",
				`spec = importlib.util.spec_from_file_location("pi_roam_bridge_companion", ${JSON.stringify(companionFile)})`,
				"mod = importlib.util.module_from_spec(spec)",
				"spec.loader.exec_module(mod)",
				"orig = mod.Companion.handle",
				"def noisy(self, op, args, connection=None):",
				'    os.write(1, b"FD-NOISE\\n")',
				'    print("PY-NOISE", flush=True)',
				"    return orig(self, op, args, connection)",
				"mod.Companion.handle = noisy",
				"requests = [",
				'    {"id": 1, "op": "open", "args": {"place": "p", "conversation": "c"}},',
				'    {"id": 2, "op": "memory.read", "args": {}, "connection": "c1"},',
				'    {"id": 3, "op": "memory.read", "args": {}, "connection": "missing"},',
				'    {"id": 4, "op": "close", "args": {}, "connection": "c1"},',
				"]",
				'sys.stdin = io.StringIO("\\n".join(json.dumps(r) for r in requests) + "\\n")',
				"mod._run_cli(None, [])",
				"",
			].join("\n");
			writeFileSync(driver, code);
			const proc = spawnSync(hermesPython(), [driver], {
				env: {
					HOME: "/proof",
					HERMES_HOME: "/proof/.hermes",
					PATH: "/usr/bin",
					PYTHONDONTWRITEBYTECODE: "1",
				},
				encoding: "utf8",
				timeout: 60_000,
			});
			assert.equal(proc.status, 0, `driver exited ${proc.status}: ${(proc.stderr ?? "").slice(-300)}`);
			const lines = (proc.stdout ?? "").split("\n").filter((line) => line.trim() !== "");
			assert.equal(
				lines.length,
				8,
				`protocol channel had ${lines.length} lines: ${(proc.stdout ?? "").slice(0, 300)}`,
			);
			const startedIds: number[] = [];
			const resultIds: number[] = [];
			let firstResult: { ok?: boolean } | undefined;
			for (const line of lines) {
				const parsed = JSON.parse(line) as { id?: unknown; started?: unknown; result?: unknown };
				assert.equal(typeof parsed, "object");
				assert.ok(parsed !== null && "id" in parsed, `bad protocol line: ${line}`);
				assert.equal(typeof parsed.id, "number");
				if (parsed.started === true) {
					startedIds.push(parsed.id as number);
					continue;
				}
				assert.ok("result" in parsed && typeof parsed.result === "object", `bad protocol line: ${line}`);
				resultIds.push(parsed.id as number);
				if (firstResult === undefined) firstResult = parsed.result as { ok?: boolean };
			}
			assert.deepEqual(startedIds, [1, 2, 3, 4]);
			assert.deepEqual(resultIds, [1, 2, 3, 4]);
			assert.equal(firstResult?.ok, true);
			assert.ok(!(proc.stdout ?? "").includes("NOISE"), "a print reached the protocol channel");
			assert.ok((proc.stderr ?? "").includes("FD-NOISE"), "the fd-level print did not reach stderr");
			assert.ok((proc.stderr ?? "").includes("PY-NOISE"), "the python print did not reach stderr");
		} finally {
			rmSync(scratch, { recursive: true, force: true });
		}
	});
});

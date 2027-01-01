// The client: hermes from HERMES_BRIDGE_HERMES or PATH, a minimal environment, the profile's folder as cwd, the
// deadlines (a timeout ends that companion process and the next request starts a fresh one), the idle stop and its
// closing race, a refused bad profile, stale stderr, no retained protocol text, no hang or leftover process when
// hermes or the companion is missing, and the eight newest companion connections.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { isValidProfileName, profileFolder } from "../plugin/backends/hermes.ts";
import {
	CHANGE_DEADLINE_MS,
	CURATOR_DEADLINE_MS,
	hermesBackend,
	IDLE_MS,
	READ_DEADLINE_MS,
	SHUTDOWN_DEADLINE_MS,
	START_DEADLINE_MS,
} from "../plugin/backends/index.ts";
import {
	expectOk,
	hermesHomePath,
	hermesPython,
	makeHome,
	removeHome,
	SKIP_OUTSIDE_SANDBOX,
	sandboxEnv,
	sleep,
	type TestHome,
	uniqueTag,
	writeScript,
} from "./hermes-util.ts";

const scratch = mkdtempSync(join(tmpdir(), "hermes-client-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

const INFO_JSON = {
	version: "test",
	abilities: {
		files: ["memory", "user"],
		recall: false,
		providerTools: false,
		skills: true,
		ageing: "backend",
		search: true,
		record: false,
	},
	limits: { memory: 2200, user: 1375 },
};

function fakeProtocolScript(recordFile?: string): string {
	const lines = [`#!${hermesPython()}`, "import json, os, sys"];
	lines.push(`INFO = json.loads(${JSON.stringify(JSON.stringify(INFO_JSON))})`);
	if (recordFile !== undefined) {
		lines.push(`with open(${JSON.stringify(recordFile)}, "w", encoding="utf-8") as f:`);
		lines.push(`    json.dump({"argv": sys.argv[1:], "cwd": os.getcwd(), "env": sorted(os.environ.keys())}, f)`);
	}
	lines.push("for line in sys.stdin:");
	lines.push("    line = line.strip()");
	lines.push("    if not line:");
	lines.push("        continue");
	lines.push("    try:");
	lines.push("        msg = json.loads(line)");
	lines.push("    except Exception:");
	lines.push("        continue");
	lines.push("    rid = msg.get('id')");
	lines.push("    op = msg.get('op')");
	lines.push("    if op == 'open':");
	lines.push("        res = {'ok': True, 'connection': 'c1', 'info': INFO}");
	lines.push("    elif op == 'memory.read':");
	lines.push("        res = {'ok': True, 'targets': []}");
	lines.push("    elif op == 'sessions.search':");
	lines.push(
		"        res = {'ok': True, 'hits': [{'session': 's', 'at': '2026-01-01T00:00:00Z', 'snippet': 'The >>>5<<< items', 'messages': []}]}",
	);
	lines.push("    elif op == 'close':");
	lines.push("        res = {'ok': True}");
	lines.push("    else:");
	lines.push("        res = {'ok': True, 'used': 0}");
	lines.push("    print(json.dumps({'id': rid, 'started': True}), flush=True)");
	lines.push("    print(json.dumps({'id': rid, 'result': res}), flush=True)");
	return `${lines.join("\n")}\n`;
}

function writeFake(script: string, name: string): string {
	return writeScript(join(scratch, name), script);
}

function shellQuote(text: string): string {
	return `'${text.replaceAll("'", "'\\''")}'`;
}

function writeShellRecorder(recordFile: string, protocol: string): string {
	const script = [
		"#!/bin/sh",
		"{",
		"  printf 'argv:%s\\n' \"$*\"",
		"  printf 'cwd:%s\\n' \"$(pwd)\"",
		"  env | sed 's/=.*//' | sort",
		`} > ${shellQuote(recordFile)}`,
		`exec ${shellQuote(hermesPython())} ${shellQuote(protocol)} "$@"`,
		"",
	].join("\n");
	return writeScript(join(scratch, `fake-recorder-${uniqueTag()}`), script);
}

function readRecording(file: string): { argv: string; cwd: string; env: string[] } {
	const lines = readFileSync(file, "utf8")
		.split("\n")
		.filter((line) => line !== "");
	let argv = "";
	let cwd = "";
	const env: string[] = [];
	for (const line of lines) {
		if (line.startsWith("argv:")) argv = line.slice(5);
		else if (line.startsWith("cwd:")) cwd = line.slice(4);
		else if (!["PWD", "SHLVL", "_"].includes(line)) env.push(line);
	}
	return { argv, cwd, env };
}

function noHermesEnv(home: string): { HOME: string; PATH: string; HERMES_HOME: string } {
	const bin = join(scratch, `empty-bin-${uniqueTag()}`);
	mkdirSync(bin, { recursive: true });
	return { HOME: home, PATH: bin, HERMES_HOME: join(scratch, "unused-home") };
}

function withEnv<T>(key: string, value: string | undefined, fn: () => Promise<T>): Promise<T> {
	const saved = process.env[key];
	if (value === undefined) delete process.env[key];
	else process.env[key] = value;
	return fn().finally(() => {
		if (saved === undefined) delete process.env[key];
		else process.env[key] = saved;
	});
}

async function waitGone(pid: number | null, timeoutMs = 3000): Promise<boolean> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (pid === null) return true;
		try {
			if (!existsSync(`/proc/${pid}`)) return true;
		} catch {
			return true;
		}
		await sleep(20);
	}
	return pid === null || !existsSync(`/proc/${pid}`);
}

describe("the Hermes client", { skip: SKIP_OUTSIDE_SANDBOX }, () => {
	it("uses the documented deadlines and idle time", () => {
		assert.equal(READ_DEADLINE_MS, 5_000);
		assert.equal(CHANGE_DEADLINE_MS, 30_000);
		assert.equal(START_DEADLINE_MS, 60_000);
		assert.equal(CURATOR_DEADLINE_MS, 95_000);
		assert.equal(SHUTDOWN_DEADLINE_MS, 30_000);
		assert.equal(IDLE_MS, 10 * 60_000);
	});

	it("returns search snippets without Hermes's highlight markers", async () => {
		const root = join(scratch, "search-home");
		mkdirSync(root, { recursive: true });
		const fake = writeFake(fakeProtocolScript(), `fake-search-${uniqueTag()}`);
		const env = { HOME: "/proof", PATH: "/proof/bin:/usr/bin", HERMES_HOME: root };
		const backend = hermesBackend({ profile: "default", env, hermes: fake });
		try {
			const opened = expectOk(await backend.open({ place: "p", conversation: "c", config: {} }), "open");
			const found = expectOk(await opened.connection.sessions.search({ query: "5" }), "search");
			assert.equal(found.hits[0]!.snippet, "The 5 items");
			const around = expectOk(await opened.connection.sessions.search({ session: "s", around: "m1" }), "around");
			assert.equal(around.hits[0]!.snippet, "The >>>5<<< items");
		} finally {
			await backend.close();
		}
	});

	it("starts no companion once the backend was closed", async () => {
		const root = join(scratch, "closed-home");
		mkdirSync(root, { recursive: true });
		const fake = writeFake(fakeProtocolScript(), `fake-closed-${uniqueTag()}`);
		const env = { HOME: "/proof", PATH: "/proof/bin:/usr/bin", HERMES_HOME: root };
		const backend = hermesBackend({ profile: "default", env, hermes: fake });
		const opened = expectOk(await backend.open({ place: "p", conversation: "c", config: {} }), "open");
		await backend.close();
		// A connection still held (a load running at plugin stop) must not bring the companion back.
		const read = await opened.connection.memory.read();
		const again = await backend.open({ place: "p", conversation: "d", config: {} });
		try {
			assert.equal(read.ok, false);
			assert.equal(again.ok, false);
			assert.equal(backend.bridge.spawns, 1);
			assert.equal(backend.bridge.running, false);
		} finally {
			await backend.close();
		}
	});

	it("refuses an empty or path-like profile and never falls back to default", async () => {
		const root = join(scratch, "bad-profile-home");
		mkdirSync(root, { recursive: true });
		const fake = writeFake(fakeProtocolScript(), `fake-bad-profile-${uniqueTag()}`);
		const env = { HOME: "/proof", PATH: "/proof/bin:/usr/bin", HERMES_HOME: root };
		for (const profile of ["", "../escape", "a/b", "a\\b", "default/../x", " default", "default "]) {
			const backend = hermesBackend({ profile, env, hermes: fake });
			const result = await backend.open({ place: "p", conversation: "c", config: {} });
			assert.equal(result.ok, false, `profile ${JSON.stringify(profile)} should be refused`);
			assert.equal(result.reason, "unavailable");
			assert.equal(backend.bridge.spawns, 0, `profile ${JSON.stringify(profile)} spawned a process`);
			assert.equal(backend.bridge.running, false);
			await backend.close();
		}
		const folderEnv = { HOME: "/proof", PATH: "", HERMES_HOME: root };
		assert.throws(() => profileFolder(folderEnv, ""));
		assert.throws(() => profileFolder(folderEnv, "../escape"));
		assert.throws(() => profileFolder(folderEnv, "a/b"));
		assert.equal(isValidProfileName("default"), true);
		assert.equal(isValidProfileName("second"), true);
		assert.equal(isValidProfileName("second_2-a"), true);
		assert.equal(isValidProfileName(""), false);
		assert.equal(isValidProfileName("a/b"), false);
		assert.equal(isValidProfileName("a b"), false);
	});

	it("answers unavailable without hermes, with no hang and no process", async () => {
		const root = join(scratch, "no-hermes-home");
		mkdirSync(root, { recursive: true });
		const backend = hermesBackend({ profile: "default", env: { ...noHermesEnv(root), HERMES_HOME: root } });
		const started = Date.now();
		const result = await withEnv("HERMES_BRIDGE_HERMES", undefined, () =>
			backend.open({ place: "p", conversation: "c", config: {} }),
		);
		const elapsed = Date.now() - started;
		assert.equal(result.ok, false, "open should fail without hermes");
		assert.equal(result.reason, "unavailable");
		assert.ok(elapsed < 2000, `took ${elapsed} ms`);
		assert.equal(backend.bridge.running, false);
		assert.equal(backend.bridge.spawns, 0);
		await backend.close();
	});

	it("answers unavailable with the two install commands for a profile without the companion", async () => {
		let home: TestHome | undefined;
		try {
			home = makeHome(scratch, "no-companion", { plugin: false });
			const backend = hermesBackend({ profile: "default", env: sandboxEnv(home.root) });
			const started = Date.now();
			const result = await backend.open({ place: "p", conversation: "c", config: {} });
			const elapsed = Date.now() - started;
			assert.equal(result.ok, false, "open should fail without the companion");
			assert.equal(result.reason, "unavailable");
			assert.match(result.message, /pi-roam-bridge/);
			assert.match(result.message, /plugins enable pi-roam-bridge/);
			assert.ok(elapsed < 30_000, `took ${elapsed} ms`);
			const pid = backend.bridge.lastPid;
			await backend.close();
			assert.equal(backend.bridge.running, false);
			assert.ok(await waitGone(pid), "the hermes process was left behind");
		} finally {
			removeHome(home);
		}
	});

	it("answers unavailable for a wrong profile name, with no hang and no process", async () => {
		let home: TestHome | undefined;
		try {
			home = makeHome(scratch, "wrong-profile");
			const backend = hermesBackend({ profile: `missing-${uniqueTag()}`, env: sandboxEnv(home.root) });
			const started = Date.now();
			const result = await backend.open({ place: "p", conversation: "c", config: {} });
			const elapsed = Date.now() - started;
			assert.equal(result.ok, false);
			assert.equal(result.reason, "unavailable");
			assert.ok(elapsed < 2000, `took ${elapsed} ms`);
			assert.equal(backend.bridge.spawns, 0);
			assert.equal(backend.bridge.running, false);
			await backend.close();
		} finally {
			removeHome(home);
		}
	});

	it("takes hermes from HERMES_BRIDGE_HERMES", async () => {
		const root = join(scratch, "override-home");
		mkdirSync(root, { recursive: true });
		const fake = writeFake(fakeProtocolScript(), `fake-override-${uniqueTag()}`);
		await withEnv("HERMES_BRIDGE_HERMES", fake, async () => {
			const backend = hermesBackend({ profile: "default", env: { HOME: "/proof", PATH: "", HERMES_HOME: root } });
			const opened = expectOk(await backend.open({ place: "p", conversation: "c", config: {} }), "open");
			assert.equal(opened.info.version, "test");
			await opened.connection.close();
			await backend.close();
		});
	});

	it("spawns with only HOME, PATH and HERMES_HOME, in the profile's folder", async () => {
		let home: TestHome | undefined;
		try {
			home = makeHome(scratch, "env-home", { profiles: ["second"] });
			const protocol = writeFake(fakeProtocolScript(), `fake-protocol-${uniqueTag()}.py`);
			const record1 = join(scratch, "record-1.txt");
			const fake1 = writeShellRecorder(record1, protocol);
			const env1 = sandboxEnv(home.root);
			const backend1 = hermesBackend({ profile: "second", env: env1, hermes: fake1 });
			const opened1 = expectOk(await backend1.open({ place: "p", conversation: "c", config: {} }), "open second");
			const recorded = readRecording(record1);
			assert.equal(recorded.argv, "-p second pi-roam-bridge");
			assert.equal(recorded.cwd, profileFolder(env1, "second"));
			assert.deepEqual(recorded.env, ["HOME", "HERMES_HOME", "PATH"].sort());
			await opened1.connection.close();
			await backend1.close();

			const customHome = join(scratch, "custom-home");
			const profileDir = join(customHome, ".hermes");
			mkdirSync(profileDir, { recursive: true });
			const record2 = join(scratch, "record-2.txt");
			const fake2 = writeShellRecorder(record2, protocol);
			const env2 = { HOME: customHome, PATH: "/proof/bin:/usr/bin:/bin" };
			const backend2 = hermesBackend({ profile: "default", env: env2, hermes: fake2 });
			const opened2 = expectOk(await backend2.open({ place: "p", conversation: "c", config: {} }), "open default");
			const recorded2 = readRecording(record2);
			assert.equal(recorded2.argv, "-p default pi-roam-bridge");
			assert.equal(recorded2.cwd, profileDir);
			assert.deepEqual(recorded2.env, ["HOME", "PATH"].sort());
			await opened2.connection.close();
			await backend2.close();
		} finally {
			removeHome(home);
		}
	});

	it("ends the companion on a timeout and recovers on the next request", async () => {
		const root = join(scratch, "deadline-home");
		mkdirSync(root, { recursive: true });
		const starts = join(scratch, `deadline-starts-${uniqueTag()}.txt`);
		const children = join(scratch, `deadline-children-${uniqueTag()}.txt`);
		const script = [
			`#!${hermesPython()}`,
			"import json, subprocess, sys, time",
			`INFO = json.loads(${JSON.stringify(JSON.stringify(INFO_JSON))})`,
			`with open(${JSON.stringify(children)}, "a", encoding="utf-8") as gf:`,
			"    child = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(30)'])",
			"    gf.write(str(child.pid) + '\\n')",
			"    gf.flush()",
			`with open(${JSON.stringify(starts)}, "a", encoding="utf-8") as f:`,
			"    f.write('1')",
			`count = len(open(${JSON.stringify(starts)}, encoding="utf-8").read())`,
			"for line in sys.stdin:",
			"    line = line.strip()",
			"    if not line:",
			"        continue",
			"    try:",
			"        msg = json.loads(line)",
			"    except Exception:",
			"        continue",
			"    op = msg.get('op')",
			"    rid = msg.get('id')",
			"    print(json.dumps({'id': rid, 'started': True}), flush=True)",
			"    if op == 'open':",
			"        print(json.dumps({'id': rid, 'result': {'ok': True, 'connection': 'c1', 'info': INFO}}), flush=True)",
			"    elif op == 'memory.read':",
			"        if count == 1:",
			"            time.sleep(10)",
			"        else:",
			"            print(json.dumps({'id': rid, 'result': {'ok': True, 'targets': []}}), flush=True)",
			"    elif op == 'memory.change':",
			"        time.sleep(10)",
			"    elif op == 'close':",
			"        print(json.dumps({'id': rid, 'result': {'ok': True}}), flush=True)",
			"    else:",
			"        print(json.dumps({'id': rid, 'result': {'ok': True}}), flush=True)",
		].join("\n");
		const fake = writeFake(`${script}\n`, `fake-deadline-${uniqueTag()}`);
		const grandPids = (): number[] =>
			existsSync(children)
				? readFileSync(children, "utf8")
						.trim()
						.split("\n")
						.filter((line) => line !== "")
						.map(Number)
				: [];
		const backend = hermesBackend({
			profile: "default",
			env: { HOME: "/proof", PATH: "/proof/bin:/usr/bin", HERMES_HOME: root },
			hermes: fake,
			deadlines: { readMs: 150, changeMs: 180, startMs: 1000, shutdownMs: 1000 },
		});
		const opened = expectOk(await backend.open({ place: "p", conversation: "c", config: {} }), "open");
		try {
			assert.equal(backend.bridge.spawns, 1);
			const pid1 = backend.bridge.lastPid;
			assert.equal(grandPids().length, 1, "fake companion did not start its child");

			let started = Date.now();
			const read = await opened.connection.memory.read();
			const readElapsed = Date.now() - started;
			assert.equal(read.ok, false);
			assert.equal(read.reason, "unavailable");
			assert.ok(readElapsed >= 100 && readElapsed < 1500, `read timeout took ${readElapsed} ms`);
			assert.equal(backend.bridge.spawns, 1, "a timed-out read started a second companion");
			assert.equal(backend.bridge.running, false, "the timed-out companion stayed the current one");
			assert.ok(await waitGone(pid1), "the process of the timed-out read was left behind");
			assert.ok(await waitGone(grandPids()[0]), "the timed-out companion's child was left behind");

			const readAgain = expectOk(await opened.connection.memory.read(), "read on a fresh companion");
			assert.deepEqual(readAgain.targets, []);
			assert.equal(backend.bridge.spawns, 2, "the next read did not start a fresh companion");
			const pid2 = backend.bridge.lastPid;
			assert.notEqual(pid2, pid1);
			assert.equal(grandPids().length, 2, "second fake companion did not start its child");

			started = Date.now();
			const change = await opened.connection.memory.change("memory", [{ do: "add", text: "x" }], "agent");
			const changeElapsed = Date.now() - started;
			assert.equal(change.ok, false);
			assert.equal(change.reason, "uncertain");
			assert.ok(changeElapsed >= 120 && changeElapsed < 1500, `change timeout took ${changeElapsed} ms`);
			assert.equal(backend.bridge.spawns, 2, "a timed-out change started a second companion");
			assert.equal(backend.bridge.running, false);
			assert.ok(await waitGone(pid2), "the process of the timed-out change was left behind");
			assert.ok(await waitGone(grandPids()[1]), "the timed-out change's companion child was left behind");

			const afterChange = expectOk(await opened.connection.memory.read(), "read after the change timeout");
			assert.deepEqual(afterChange.targets, []);
			assert.equal(backend.bridge.spawns, 3, "the next request after a change timeout did not start fresh");
			await opened.connection.close();
			await backend.close();
			assert.ok(await waitGone(grandPids()[2]), "the last companion's child was left behind");
		} finally {
			await opened.connection.close();
			await backend.close();
			for (const pid of grandPids()) {
				if (existsSync(`/proc/${pid}`)) {
					try {
						process.kill(pid, "SIGKILL");
					} catch {
						/* already gone */
					}
				}
			}
		}
	});

	it("starts a queued request's deadline only when the companion begins it", async () => {
		const root = join(scratch, "queue-deadline-home");
		mkdirSync(root, { recursive: true });
		const marker = join(scratch, `queue-started-${uniqueTag()}.txt`);
		const script = [
			`#!${hermesPython()}`,
			"import json, sys, time",
			`INFO = json.loads(${JSON.stringify(JSON.stringify(INFO_JSON))})`,
			"for line in sys.stdin:",
			"    line = line.strip()",
			"    if not line:",
			"        continue",
			"    msg = json.loads(line)",
			"    op = msg.get('op')",
			"    rid = msg.get('id')",
			"    print(json.dumps({'id': rid, 'started': True}), flush=True)",
			"    if op == 'open':",
			"        print(json.dumps({'id': rid, 'result': {'ok': True, 'connection': 'c1', 'info': INFO}}), flush=True)",
			"    elif op == 'skills.list':",
			`        open(${JSON.stringify(marker)}, 'w', encoding='utf-8').write('1')`,
			"        time.sleep(0.7)",
			"        print(json.dumps({'id': rid, 'result': {'ok': True, 'skills': []}}), flush=True)",
			"    elif op == 'memory.change':",
			"        print(json.dumps({'id': rid, 'result': {'ok': True, 'used': 0}}), flush=True)",
			"    else:",
			"        print(json.dumps({'id': rid, 'result': {'ok': True}}), flush=True)",
		].join("\n");
		const fake = writeFake(`${script}\n`, `fake-queue-deadline-${uniqueTag()}`);
		const backend = hermesBackend({
			profile: "default",
			env: { HOME: "/proof", PATH: "/proof/bin:/usr/bin", HERMES_HOME: root },
			hermes: fake,
			deadlines: { readMs: 120, changeMs: 120, curatorMs: 3000, startMs: 500 },
		});
		const first = expectOk(await backend.open({ place: "p", conversation: "a", config: {} }), "open a");
		const second = expectOk(await backend.open({ place: "p", conversation: "b", config: {} }), "open b");
		try {
			const slow = first.connection.skills.list({ archived: false });
			const waitUntil = Date.now() + 2000;
			while (!existsSync(marker) && Date.now() < waitUntil) await sleep(10);
			assert.ok(existsSync(marker), "the slow request did not start");
			const queued = second.connection.memory.change("memory", [{ do: "add", text: "queued" }], "agent");
			const [slowResult, queuedResult] = await Promise.all([slow, queued]);
			const slowOk = expectOk(slowResult, "slow skills.list");
			assert.deepEqual(slowOk.skills, []);
			const queuedOk = expectOk(queuedResult, "queued memory.change");
			assert.equal(queuedOk.used, 0);
			assert.equal(backend.bridge.spawns, 1, "the queued request timed out the companion");
			assert.equal(backend.bridge.running, true);
		} finally {
			await first.connection.close();
			await second.connection.close();
			await backend.close();
		}
	});

	it("reports unavailable, not uncertain, for an unstarted change when another request times out", async () => {
		const root = join(scratch, "unstarted-change-home");
		mkdirSync(root, { recursive: true });
		const marker = join(scratch, `unstarted-started-${uniqueTag()}.txt`);
		const script = [
			`#!${hermesPython()}`,
			"import json, sys, time",
			`INFO = json.loads(${JSON.stringify(JSON.stringify(INFO_JSON))})`,
			"for line in sys.stdin:",
			"    line = line.strip()",
			"    if not line:",
			"        continue",
			"    msg = json.loads(line)",
			"    op = msg.get('op')",
			"    rid = msg.get('id')",
			"    print(json.dumps({'id': rid, 'started': True}), flush=True)",
			"    if op == 'open':",
			"        print(json.dumps({'id': rid, 'result': {'ok': True, 'connection': 'c1', 'info': INFO}}), flush=True)",
			"    elif op == 'skills.list':",
			`        open(${JSON.stringify(marker)}, 'w', encoding='utf-8').write('1')`,
			"        time.sleep(3)",
			"        print(json.dumps({'id': rid, 'result': {'ok': True, 'skills': []}}), flush=True)",
			"    elif op == 'memory.change':",
			"        print(json.dumps({'id': rid, 'result': {'ok': True, 'used': 0}}), flush=True)",
			"    else:",
			"        print(json.dumps({'id': rid, 'result': {'ok': True}}), flush=True)",
		].join("\n");
		const fake = writeFake(`${script}\n`, `fake-unstarted-change-${uniqueTag()}`);
		const backend = hermesBackend({
			profile: "default",
			env: { HOME: "/proof", PATH: "/proof/bin:/usr/bin", HERMES_HOME: root },
			hermes: fake,
			deadlines: { readMs: 2000, changeMs: 2000, curatorMs: 150, startMs: 500 },
		});
		const first = expectOk(await backend.open({ place: "p", conversation: "a", config: {} }), "open a");
		const second = expectOk(await backend.open({ place: "p", conversation: "b", config: {} }), "open b");
		const pid = backend.bridge.lastPid;
		try {
			const slow = first.connection.skills.list({ archived: false });
			const waitUntil = Date.now() + 2000;
			while (!existsSync(marker) && Date.now() < waitUntil) await sleep(10);
			assert.ok(existsSync(marker), "the slow request did not start");
			const queued = second.connection.memory.change("memory", [{ do: "add", text: "queued" }], "agent");
			const [slowResult, queuedResult] = await Promise.all([slow, queued]);
			assert.equal(slowResult.ok, false);
			assert.equal(slowResult.reason, "unavailable");
			assert.equal(queuedResult.ok, false);
			assert.equal(queuedResult.reason, "unavailable", `unstarted change was ${queuedResult.reason}`);
			assert.match(queuedResult.message, /before starting memory\.change/i);
			assert.ok(await waitGone(pid), "the timed-out companion was left behind");
		} finally {
			await first.connection.close();
			await second.connection.close();
			await backend.close();
		}
	});

	it("kills a companion that never answers its first request and leaves no process", async () => {
		const root = join(scratch, "start-timeout-home");
		mkdirSync(root, { recursive: true });
		const script = `#!${hermesPython()}\nimport time\ntime.sleep(10)\n`;
		const fake = writeFake(script, `fake-start-deadline-${uniqueTag()}`);
		const backend = hermesBackend({
			profile: "default",
			env: { HOME: "/proof", PATH: "/proof/bin:/usr/bin", HERMES_HOME: root },
			hermes: fake,
			deadlines: { readMs: 200, changeMs: 200, startMs: 200 },
		});
		const started = Date.now();
		const result = await backend.open({ place: "p", conversation: "c", config: {} });
		const elapsed = Date.now() - started;
		assert.equal(result.ok, false);
		assert.equal(result.reason, "unavailable");
		assert.ok(elapsed < 1500, `first-start timeout took ${elapsed} ms`);
		const pid = backend.bridge.lastPid;
		const deadline = Date.now() + 1500;
		while (backend.bridge.running && Date.now() < deadline) await sleep(20);
		assert.equal(backend.bridge.running, false);
		assert.ok(await waitGone(pid), "the stuck companion process was left behind");
		await backend.close();
	});

	it("stops after ten minutes idle and starts again on the next use", async () => {
		const root = join(scratch, "idle-home");
		mkdirSync(root, { recursive: true });
		const fake = writeFake(fakeProtocolScript(), `fake-idle-${uniqueTag()}`);
		const backend = hermesBackend({
			profile: "default",
			env: { HOME: "/proof", PATH: "/proof/bin:/usr/bin", HERMES_HOME: root },
			hermes: fake,
			idleMs: 250,
		});
		const opened = expectOk(await backend.open({ place: "p", conversation: "c", config: {} }), "open");
		assert.equal(backend.bridge.spawns, 1);
		const pid = backend.bridge.lastPid;
		const deadline = Date.now() + 2500;
		while (backend.bridge.running && Date.now() < deadline) await sleep(25);
		assert.equal(backend.bridge.running, false, "the idle companion did not stop");
		assert.ok(await waitGone(pid), "the idle companion process was left behind");
		const read = expectOk(await opened.connection.memory.read(), "read after idle stop");
		assert.deepEqual(read.targets, []);
		assert.equal(backend.bridge.spawns, 2, "the connection did not start a new companion");
		await opened.connection.close();
		await backend.close();
	});

	it("starts a fresh companion for a request while the idle one is still closing", async () => {
		const root = join(scratch, "idle-race-home");
		mkdirSync(root, { recursive: true });
		const script = [
			`#!${hermesPython()}`,
			"import json, sys, time",
			`INFO = json.loads(${JSON.stringify(JSON.stringify(INFO_JSON))})`,
			"for line in sys.stdin:",
			"    line = line.strip()",
			"    if not line:",
			"        continue",
			"    try:",
			"        msg = json.loads(line)",
			"    except Exception:",
			"        continue",
			"    op = msg.get('op')",
			"    rid = msg.get('id')",
			"    if op == 'open':",
			"        print(json.dumps({'id': rid, 'result': {'ok': True, 'connection': 'c1', 'info': INFO}}), flush=True)",
			"    elif op == 'memory.read':",
			"        print(json.dumps({'id': rid, 'result': {'ok': True, 'targets': []}}), flush=True)",
			"    else:",
			"        print(json.dumps({'id': rid, 'result': {'ok': True}}), flush=True)",
			"time.sleep(1.5)",
		].join("\n");
		const fake = writeFake(`${script}\n`, `fake-idle-race-${uniqueTag()}`);
		const backend = hermesBackend({
			profile: "default",
			env: { HOME: "/proof", PATH: "/proof/bin:/usr/bin", HERMES_HOME: root },
			hermes: fake,
			idleMs: 150,
			deadlines: { shutdownMs: 5000 },
		});
		const openedAt = Date.now();
		const opened = expectOk(await backend.open({ place: "p", conversation: "c", config: {} }), "open");
		const pid1 = backend.bridge.lastPid;
		assert.ok(pid1 !== null);
		while (backend.bridge.running && Date.now() - openedAt < 700) await sleep(20);
		assert.equal(backend.bridge.running, false, "the idle closing companion was not detached");
		assert.ok(existsSync(`/proc/${pid1}`), "the old companion closed too fast to exercise the race");
		const read = expectOk(await opened.connection.memory.read(), "read during graceful close");
		assert.deepEqual(read.targets, []);
		assert.equal(backend.bridge.spawns, 2, "a request during graceful close reused the dying companion");
		const pid2 = backend.bridge.lastPid;
		assert.notEqual(pid2, pid1);
		assert.ok(await waitGone(pid1), "the old companion process was left behind");
		await opened.connection.close();
		await backend.close();
		assert.ok(await waitGone(pid2), "the new companion process was left behind");
	});

	it("does not use an earlier process's stderr for a later crash", async () => {
		const root = join(scratch, "stale-stderr-home");
		mkdirSync(root, { recursive: true });
		const counter = join(scratch, `stale-stderr-${uniqueTag()}.txt`);
		const script = [
			`#!${hermesPython()}`,
			"import sys",
			`with open(${JSON.stringify(counter)}, "a", encoding="utf-8") as f:`,
			"    f.write('1')",
			`count = len(open(${JSON.stringify(counter)}, encoding="utf-8").read())`,
			"if count == 1:",
			"    sys.stderr.write(\"hermes: 'pi-roam-bridge' is not a `hermes` command.\\n\")",
			"    sys.stderr.flush()",
			"    sys.exit(2)",
			"sys.stderr.write('fatal: something else went wrong\\n')",
			"sys.stderr.flush()",
			"sys.exit(3)",
		].join("\n");
		const fake = writeFake(`${script}\n`, `fake-stale-stderr-${uniqueTag()}`);
		const backend = hermesBackend({
			profile: "default",
			env: { HOME: "/proof", PATH: "/proof/bin:/usr/bin", HERMES_HOME: root },
			hermes: fake,
		});
		const first = await backend.open({ place: "p", conversation: "c", config: {} });
		assert.equal(first.ok, false);
		assert.equal(first.reason, "unavailable");
		assert.match(first.message, /plugins enable pi-roam-bridge/);
		const second = await backend.open({ place: "p", conversation: "c", config: {} });
		assert.equal(second.ok, false);
		assert.equal(second.reason, "unavailable");
		assert.doesNotMatch(second.message, /plugins enable pi-roam-bridge|not a .*command/);
		assert.match(second.message, /exited with code 3/);
		assert.equal(backend.bridge.spawns, 2);
		await backend.close();
	});

	it("does not store protocol line text or stderr", async () => {
		const root = join(scratch, "no-retain-home");
		mkdirSync(root, { recursive: true });
		const script = [
			`#!${hermesPython()}`,
			"import json, sys",
			`INFO = json.loads(${JSON.stringify(JSON.stringify(INFO_JSON))})`,
			"print('not json at all', flush=True)",
			"sys.stderr.write('diagnostic text that must not be kept\\n')",
			"sys.stderr.flush()",
			"for line in sys.stdin:",
			"    line = line.strip()",
			"    if not line:",
			"        continue",
			"    msg = json.loads(line)",
			"    rid = msg.get('id')",
			"    if msg.get('op') == 'open':",
			"        print(json.dumps({'id': rid, 'result': {'ok': True, 'connection': 'c1', 'info': INFO}}), flush=True)",
			"    elif msg.get('op') == 'memory.read':",
			"        print(json.dumps({'id': rid, 'result': {'ok': True, 'targets': []}}), flush=True)",
			"    else:",
			"        print(json.dumps({'id': rid, 'result': {'ok': True}}), flush=True)",
		].join("\n");
		const fake = writeFake(`${script}\n`, `fake-no-retain-${uniqueTag()}`);
		const backend = hermesBackend({
			profile: "default",
			env: { HOME: "/proof", PATH: "/proof/bin:/usr/bin", HERMES_HOME: root },
			hermes: fake,
		});
		const opened = expectOk(await backend.open({ place: "p", conversation: "c", config: {} }), "open");
		try {
			expectOk(await opened.connection.memory.read(), "read");
			const internals = backend.bridge as unknown as Record<string, unknown>;
			assert.equal(internals.rawLines, undefined);
			assert.equal(internals.stderrText, undefined);
		} finally {
			await opened.connection.close();
			await backend.close();
		}
	});

	it("kills the whole process group on idle stop and on close", async () => {
		const root = join(scratch, "group-idle-home");
		mkdirSync(root, { recursive: true });
		const children = join(scratch, `group-children-${uniqueTag()}.txt`);
		const script = [
			`#!${hermesPython()}`,
			"import json, subprocess, sys",
			`INFO = json.loads(${JSON.stringify(JSON.stringify(INFO_JSON))})`,
			`with open(${JSON.stringify(children)}, "a", encoding="utf-8") as gf:`,
			"    child = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(30)'])",
			"    gf.write(str(child.pid) + '\\n')",
			"    gf.flush()",
			"for line in sys.stdin:",
			"    line = line.strip()",
			"    if not line:",
			"        continue",
			"    try:",
			"        msg = json.loads(line)",
			"    except Exception:",
			"        continue",
			"    op = msg.get('op')",
			"    rid = msg.get('id')",
			"    if op == 'open':",
			"        print(json.dumps({'id': rid, 'result': {'ok': True, 'connection': 'c1', 'info': INFO}}), flush=True)",
			"    elif op == 'memory.read':",
			"        print(json.dumps({'id': rid, 'result': {'ok': True, 'targets': []}}), flush=True)",
			"    else:",
			"        print(json.dumps({'id': rid, 'result': {'ok': True}}), flush=True)",
		].join("\n");
		const fake = writeFake(`${script}\n`, `fake-group-idle-${uniqueTag()}`);
		const grandPids = (): number[] =>
			existsSync(children)
				? readFileSync(children, "utf8")
						.trim()
						.split("\n")
						.filter((line) => line !== "")
						.map(Number)
				: [];
		const backend = hermesBackend({
			profile: "default",
			env: { HOME: "/proof", PATH: "/proof/bin:/usr/bin", HERMES_HOME: root },
			hermes: fake,
			idleMs: 150,
		});
		try {
			const opened = expectOk(await backend.open({ place: "p", conversation: "c", config: {} }), "open");
			const pid1 = backend.bridge.lastPid;
			assert.equal(grandPids().length, 1);
			const deadline = Date.now() + 2000;
			while (backend.bridge.running && Date.now() < deadline) await sleep(20);
			assert.equal(backend.bridge.running, false, "the idle companion did not stop");
			assert.ok(await waitGone(pid1), "the idle companion process was left behind");
			assert.ok(await waitGone(grandPids()[0]), "the idle companion's child was left behind");

			const opened2 = expectOk(await backend.open({ place: "p", conversation: "c", config: {} }), "open second");
			void opened;
			assert.equal(grandPids().length, 2);
			const pid2 = backend.bridge.lastPid;
			await opened2.connection.close();
			await backend.close();
			assert.ok(await waitGone(pid2), "the closed companion process was left behind");
			assert.ok(await waitGone(grandPids()[1]), "the closed companion's child was left behind");
		} finally {
			await backend.close();
			for (const pid of grandPids()) {
				if (existsSync(`/proc/${pid}`)) {
					try {
						process.kill(pid, "SIGKILL");
					} catch {
						/* already gone */
					}
				}
			}
		}
	});

	it("kills the companion's whole group when the close deadline expires", async () => {
		const root = join(scratch, "group-close-home");
		mkdirSync(root, { recursive: true });
		const children = join(scratch, `close-children-${uniqueTag()}.txt`);
		const script = [
			`#!${hermesPython()}`,
			"import json, subprocess, sys, time",
			`INFO = json.loads(${JSON.stringify(JSON.stringify(INFO_JSON))})`,
			`with open(${JSON.stringify(children)}, "a", encoding="utf-8") as gf:`,
			"    child = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(30)'])",
			"    gf.write(str(child.pid) + '\\n')",
			"    gf.flush()",
			"for line in sys.stdin:",
			"    line = line.strip()",
			"    if not line:",
			"        continue",
			"    try:",
			"        msg = json.loads(line)",
			"    except Exception:",
			"        continue",
			"    if msg.get('op') == 'open':",
			"        rid = msg.get('id')",
			"        print(json.dumps({'id': rid, 'result': {'ok': True, 'connection': 'c1', 'info': INFO}}), flush=True)",
			"time.sleep(30)",
		].join("\n");
		const fake = writeFake(`${script}\n`, `fake-group-close-${uniqueTag()}`);
		const grandPids = (): number[] =>
			existsSync(children)
				? readFileSync(children, "utf8")
						.trim()
						.split("\n")
						.filter((line) => line !== "")
						.map(Number)
				: [];
		const backend = hermesBackend({
			profile: "default",
			env: { HOME: "/proof", PATH: "/proof/bin:/usr/bin", HERMES_HOME: root },
			hermes: fake,
			deadlines: { shutdownMs: 150 },
		});
		try {
			expectOk(await backend.open({ place: "p", conversation: "c", config: {} }), "open");
			const pid = backend.bridge.lastPid;
			assert.ok(pid !== null);
			assert.equal(grandPids().length, 1);
			const started = Date.now();
			await backend.close();
			const elapsed = Date.now() - started;
			assert.ok(elapsed < 2000, `close waited ${elapsed} ms`);
			assert.ok(await waitGone(pid), "the companion process was left behind");
			assert.ok(await waitGone(grandPids()[0]), "the companion's child was left behind");
		} finally {
			await backend.close();
			for (const pid of grandPids()) {
				if (existsSync(`/proc/${pid}`)) {
					try {
						process.kill(pid, "SIGKILL");
					} catch {
						/* already gone */
					}
				}
			}
		}
	});

	it("keeps the eight newest connections and drops the oldest", async () => {
		let home: TestHome | undefined;
		try {
			home = makeHome(scratch, "cap-home");
			const env = sandboxEnv(home.root);
			const folder = profileFolder(env, "default");
			const child = spawn(hermesPython(), [hermesHomePath(), "-p", "default", "pi-roam-bridge"], {
				cwd: folder,
				env: { HOME: env.HOME, PATH: env.PATH, HERMES_HOME: env.HERMES_HOME ?? "" },
				stdio: ["pipe", "pipe", "pipe"],
			});
			let buffer = "";
			let nextId = 1;
			const waiting = new Map<number, (result: Record<string, unknown>) => void>();
			child.stdout?.on("data", (chunk: Buffer | string) => {
				buffer += String(chunk);
				for (;;) {
					const index = buffer.indexOf("\n");
					if (index < 0) break;
					const line = buffer.slice(0, index);
					buffer = buffer.slice(index + 1);
					try {
						const msg = JSON.parse(line) as { id?: number; started?: boolean; result?: Record<string, unknown> };
						if (typeof msg.id === "number" && "result" in msg && !msg.started) {
							const resolve = waiting.get(msg.id);
							if (resolve) {
								waiting.delete(msg.id);
								resolve(msg.result ?? {});
							}
						}
					} catch {
						/* ignore */
					}
				}
			});
			const request = (
				op: string,
				args: Record<string, unknown>,
				connection?: string,
			): Promise<Record<string, unknown>> =>
				new Promise((resolve, reject) => {
					const id = nextId++;
					const timer = setTimeout(() => reject(new Error(`raw request ${op} timed out`)), 60_000);
					waiting.set(id, (result) => {
						clearTimeout(timer);
						resolve(result);
					});
					const message: Record<string, unknown> = { id, op, args };
					if (connection !== undefined) message.connection = connection;
					child.stdin?.write(`${JSON.stringify(message)}\n`);
				});
			try {
				const names: string[] = [];
				for (let i = 0; i < 9; i++) {
					const opened = await request("open", { place: "p", conversation: `conv-${i}` });
					assert.equal(opened.ok, true, `open ${i} failed: ${JSON.stringify(opened)}`);
					names.push(String(opened.connection));
				}
				const oldest = await request("memory.read", {}, names[0]);
				assert.equal(oldest.ok, false, "the oldest connection was not dropped");
				assert.equal(oldest.reason, "not-found");
				assert.match(String(oldest.message), /unknown connection/i);
				const second = await request("memory.read", {}, names[1]);
				assert.equal(second.ok, true, `second connection failed: ${JSON.stringify(second)}`);
				const newest = await request("memory.read", {}, names[8]);
				assert.equal(newest.ok, true, `newest connection failed: ${JSON.stringify(newest)}`);
			} finally {
				child.stdin?.end();
				await new Promise<void>((resolve) => {
					const timer = setTimeout(() => {
						try {
							child.kill("SIGKILL");
						} catch {
							/* gone */
						}
						resolve();
					}, 3000);
					child.on("close", () => {
						clearTimeout(timer);
						resolve();
					});
				});
			}
		} finally {
			removeHome(home);
		}
	});
});

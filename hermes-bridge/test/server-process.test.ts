// Process and test-switch checks for the server facet: one bridge process (companion) per
// profile, opened through the real Hermes backend client, and none left after the plugin stops; creating a server
// without the test switch does not run Hermes; with the switch on, the in-memory backend serves instead of Hermes.

import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context, sessionOf, until } from "@earendil-works/pi-roam/v1";
import { owner, type TestServer } from "@earendil-works/pi-roam/v1/testing";
import type { Backend } from "../plugin/interface.ts";
import { createProfilesBackend, TEST_BACKEND, TEST_BACKEND_ENV } from "../plugin/server/backend.ts";
import {
	controlledBackend,
	holdSettings,
	installBackend,
	makePlace,
	makeSettings,
	startServer,
	thingsOf,
	uninstallBackend,
	waitFor,
	workerCall,
} from "./server-util.ts";

type MarkerLine = { pid: number; args: string[] };

async function markerLines(path: string): Promise<MarkerLine[]> {
	try {
		const text = await readFile(path, "utf8");
		return text
			.split("\n")
			.filter((line) => line.trim() !== "")
			.map((line) => JSON.parse(line) as MarkerLine);
	} catch {
		return [];
	}
}

async function markerExists(path: string): Promise<boolean> {
	try {
		await readFile(path);
		return true;
	} catch {
		return false;
	}
}

function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
		return true;
	}
}

/** A fake `hermes` whose `-p <profile> pi-roam-bridge` is a companion speaking the line protocol, recording its pid. */
async function fakeCompanion(dir: string, name: string, marker: string): Promise<string> {
	const script = join(dir, name);
	const source = `#!${process.execPath}
const fs = require("node:fs");
const marker = ${JSON.stringify(marker)};
fs.appendFileSync(marker, JSON.stringify({ pid: process.pid, args: process.argv.slice(2) }) + "\\n");
let buffer = "";
let opened = 0;
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
	buffer += chunk;
	for (;;) {
		const index = buffer.indexOf("\\n");
		if (index < 0) break;
		const line = buffer.slice(0, index);
		buffer = buffer.slice(index + 1);
		if (line.trim() === "") continue;
		const request = JSON.parse(line);
		let result;
		if (request.op === "open") {
			opened += 1;
			result = {
				ok: true,
				connection: "c" + opened,
				info: {
					version: "fake",
					abilities: {
						files: ["memory", "user"],
						recall: true,
						providerTools: true,
						skills: true,
						ageing: "backend",
						search: true,
						record: true,
					},
				},
			};
		} else if (request.op === "memory.tools") {
			result = { ok: true, tools: [] };
		} else {
			result = { ok: true };
		}
		process.stdout.write(JSON.stringify({ id: request.id, result }) + "\\n");
	}
});
process.stdin.on("end", () => process.exit(0));
`;
	await writeFile(script, source);
	await chmod(script, 0o755);
	return script;
}

describe("the server facet's processes and test switch", () => {
	let server: TestServer | undefined;
	const saved = {
		hermes: process.env.HERMES_BRIDGE_HERMES,
		hermesHome: process.env.HERMES_HOME,
	};

	after(async () => {
		await server?.close(context).catch(() => undefined);
		if (saved.hermes === undefined) delete process.env.HERMES_BRIDGE_HERMES;
		else process.env.HERMES_BRIDGE_HERMES = saved.hermes;
		if (saved.hermesHome === undefined) delete process.env.HERMES_HOME;
		else process.env.HERMES_HOME = saved.hermesHome;
	});

	it("keeps one companion per profile while running and leaves none after the plugin stops", async () => {
		uninstallBackend();
		const scratch = await mkdtemp(join(tmpdir(), "hermes-bridge-process-"));
		const hermesHome = join(scratch, "hermes");
		await mkdir(join(hermesHome, "profiles", "proc-test"), { recursive: true });
		const marker = join(scratch, "companion.jsonl");
		const fake = await fakeCompanion(scratch, "fake-hermes", marker);
		process.env.HERMES_BRIDGE_HERMES = fake;
		process.env.HERMES_HOME = hermesHome;
		try {
			server = await startServer(context);
			let things = await thingsOf(server, context);
			let admin = await owner(server, context);
			const ws = await makePlace(things, context, things.pi, "proc");
			const thing = await makeSettings(things, context, ws, { backend: "hermes", profile: "proc-test" });
			const state = await holdSettings(server, admin, ws, thing, context, async (ref, call) =>
				until(ref.backend!, (value) => value !== undefined, call),
			);
			assert.equal(state, "hermes");

			const first = await workerCall(server, sessionOf(ws), context, (remote, call) =>
				remote.offer({ conversation: "c1" }, call),
			);
			assert.deepEqual(first, {
				ok: true,
				state: "ready",
				mode: "ask-first",
				files: ["memory", "user"],
				skills: true,
				search: true,
				providerTools: [],
			});
			const lines = await waitFor(
				() => markerLines(marker),
				(all) => all.length >= 1,
				"the companion process start",
			);
			assert.equal(lines.length, 1);
			const entry = lines[0]!;
			assert.deepEqual(entry.args, ["-p", "proc-test", "pi-roam-bridge"]);
			assert.equal(alive(entry.pid), true);

			// A second conversation opens another connection on the same companion process (one process per profile).
			const second = await workerCall(server, sessionOf(ws), context, (remote, call) =>
				remote.offer({ conversation: "c2" }, call),
			);
			assert.equal(second.ok, true);
			assert.equal((second as { state: string }).state, "ready");
			assert.equal((await markerLines(marker)).length, 1);
			assert.equal((await markerLines(marker))[0]!.pid, entry.pid);

			// Applied again (a restart): the old companion closes and the next use starts a fresh one.
			server = await server.restart(context);
			await waitFor(
				() => alive(entry.pid),
				(up) => !up,
				"the old companion after the plugin was applied again",
			);
			things = await thingsOf(server, context);
			admin = await owner(server, context);
			const again = await workerCall(server, sessionOf(ws), context, (remote, call) =>
				remote.offer({ conversation: "c1" }, call),
			);
			assert.equal((again as { state: string }).state, "ready");
			const started = await waitFor(
				() => markerLines(marker),
				(all) => all.length >= 2,
				"the new companion process",
			);
			const fresh = started[started.length - 1]!;
			assert.notEqual(fresh.pid, entry.pid);
			assert.deepEqual(fresh.args, ["-p", "proc-test", "pi-roam-bridge"]);
			assert.equal(alive(fresh.pid), true);

			await server.close(context);
			server = undefined;
			await waitFor(
				() => alive(fresh.pid),
				(up) => !up,
				"the companion process to end",
			);
			assert.equal(alive(fresh.pid), false);
		} finally {
			await server?.close(context).catch(() => undefined);
			server = undefined;
			await rm(scratch, { recursive: true, force: true });
		}
	});

	it("does not run Hermes when a server is created without the switch, and uses the memory backend with it", async () => {
		uninstallBackend();
		const scratch = await mkdtemp(join(tmpdir(), "hermes-bridge-switch-"));
		const hermesHome = join(scratch, "hermes");
		await mkdir(join(hermesHome, "profiles", "proc-test"), { recursive: true });
		await mkdir(join(hermesHome, "profiles", "mem-profile"), { recursive: true });
		const marker = join(scratch, "companion.jsonl");
		const fake = await fakeCompanion(scratch, "fake-hermes", marker);
		process.env.HERMES_BRIDGE_HERMES = fake;
		process.env.HERMES_HOME = hermesHome;
		try {
			// Without the switch: creating a server, making settings with a Hermes profile and reading them run nothing.
			server = await startServer(context);
			let things = await thingsOf(server, context);
			let admin = await owner(server, context);
			const ws = await makePlace(things, context, things.pi, "switch-off");
			const thing = await makeSettings(things, context, ws, { backend: "hermes", profile: "proc-test" });
			const backend = await holdSettings(server, admin, ws, thing, context, async (ref, call) =>
				until(ref.backend!, (value) => value !== undefined, call),
			);
			assert.equal(backend, "hermes");
			assert.equal(await markerExists(marker), false, "creating a server without the switch must not run Hermes");
			await server.close(context);
			server = undefined;
			assert.equal(await markerExists(marker), false);

			// With the switch on: the in-memory backend serves, Hermes is never started even though it is available.
			const controlled = controlledBackend();
			installBackend(controlled.backend);
			server = await startServer(context);
			things = await thingsOf(server, context);
			admin = await owner(server, context);
			const memWs = await makePlace(things, context, things.pi, "switch-on");
			const memThing = await makeSettings(things, context, memWs, { backend: "hermes", profile: "mem-profile" });
			const answer = await workerCall(server, sessionOf(memWs), context, (remote, call) =>
				remote.offer({ conversation: "c1" }, call),
			);
			assert.equal(answer.ok, true);
			assert.equal((answer as { state: string }).state, "ready");
			assert.deepEqual((answer as { files: string[] }).files, ["memory", "user"]);
			assert.deepEqual(
				(answer as { providerTools: Array<{ name: string }> }).providerTools.map((tool) => tool.name),
				["memory_remember", "memory_recall", "memory_update", "memory_forget"],
			);
			assert.deepEqual(controlled.opens, ["mem-profile"]);
			assert.equal(await markerExists(marker), false, "with the switch on Hermes must not run");
			const skip = await holdSettings(server, admin, memWs, memThing, context, async (ref, call) =>
				until(ref.backend!, (value) => value !== undefined, call),
			);
			assert.equal(skip, "hermes");
			await server.close(context);
			server = undefined;
			assert.equal(await markerExists(marker), false);
		} finally {
			uninstallBackend();
			await server?.close(context).catch(() => undefined);
			server = undefined;
			await rm(scratch, { recursive: true, force: true });
		}
	});

	it("closes a connection that finishes opening after its call was aborted", async () => {
		uninstallBackend();
		const base = controlledBackend();
		let release!: () => void;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		let started!: () => void;
		const startedP = new Promise<void>((resolve) => {
			started = resolve;
		});
		let closed = 0;
		const wrapped: Backend = {
			name: "fake",
			async open(at) {
				started();
				await gate;
				const result = await base.backend.open(at);
				if (!result.ok) return result;
				return {
					ok: true,
					info: result.info,
					connection: {
						...result.connection,
						close: async () => {
							closed += 1;
							await result.connection.close();
						},
					},
				};
			},
		};
		process.env[TEST_BACKEND_ENV] = "memory";
		(globalThis as Record<symbol, unknown>)[TEST_BACKEND] = wrapped;
		try {
			const controller = new AbortController();
			const backend = createProfilesBackend({ isOff: async () => false, signal: () => controller.signal });
			const opening = backend.open({ place: "p", conversation: "c1", config: { profile: "x" } });
			await startedP;
			controller.abort();
			const result = await opening;
			assert.equal(result.ok, false);
			release();
			await waitFor(
				() => closed,
				(count) => count === 1,
				"the late connection to close",
				3_000,
			);
			await backend.close();
		} finally {
			uninstallBackend();
		}
	});
});

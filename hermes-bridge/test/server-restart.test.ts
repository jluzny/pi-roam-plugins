// Restart checks for the server facet: a restart keeps waiting changes; a running change is
// settled by the core's look-first rule, whether the backend applied it before the crash or not, and never done twice.
// The same in-memory backend instance serves both servers, as its state outlives connections.

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import type { WorkspaceId } from "@earendil-works/pi-roam/v1";
import { BACKGROUND_CONTEXT as context, sessionOf } from "@earendil-works/pi-roam/v1";
import { type PagePerson, person, type TestServer, type TestThings } from "@earendil-works/pi-roam/v1/testing";
import type { SettingsId } from "../plugin/contract.ts";
import {
	type ControlledBackend,
	controlledBackend,
	holdSettings,
	installBackend,
	makePlace,
	makeSettings,
	startServer,
	storedRowsOf,
	thingsOf,
	waitFor,
	workerCall,
} from "./server-util.ts";

describe("the server facet across a restart", () => {
	let server: TestServer;
	let things: TestThings;
	let backend: ControlledBackend;
	let counter = 0;

	before(async () => {
		backend = controlledBackend();
		installBackend(backend.backend);
		server = await startServer(context);
		things = await thingsOf(server, context);
	});

	after(async () => {
		await server?.close(context);
	});

	function uniqueName(prefix: string): string {
		counter += 1;
		return `${prefix} ${counter}`;
	}
	async function place(name: string): Promise<WorkspaceId> {
		return await makePlace(things, context, things.pi, name);
	}
	async function settings(workspace: WorkspaceId, input: Record<string, unknown> = {}): Promise<SettingsId> {
		return await makeSettings(things, context, workspace, input);
	}
	async function editorIn(workspace: WorkspaceId): Promise<PagePerson> {
		return await person(server, { name: uniqueName("Ed"), in: [workspace], role: "editor" }, context);
	}
	async function setMode(
		workspace: WorkspaceId,
		thing: SettingsId,
		who: PagePerson,
		mode: "ask-first" | "like-hermes",
	): Promise<void> {
		await holdSettings(server, who, workspace, thing, context, async (ref, call) => {
			await ref.set!({ mode }, call);
		});
	}
	function rowsOf(thing: string) {
		return storedRowsOf(server, context, thing);
	}

	it("keeps waiting changes and settles a running change that had reached the backend, once", async () => {
		const ws = await place("restart-applied");
		const thing = await settings(ws, { backend: "hermes", profile: "restart1" });
		const ed = await editorIn(ws);
		const waiting = (await workerCall(server, sessionOf(ws), context, (remote, call) =>
			remote.memoryChange(
				{
					conversation: "c1",
					toolCall: "w1",
					origin: "agent",
					target: "memory",
					changes: [{ do: "add", text: "waiting across restart" }],
				},
				call,
			),
		)) as { kind: string; id: string };
		assert.equal(waiting.kind, "waiting");
		await setMode(ws, thing, ed, "like-hermes");

		let applied = false;
		let entered!: () => void;
		const enteredP = new Promise<void>((resolve) => {
			entered = resolve;
		});
		backend.setIntercept(async (op, run) => {
			if (op === "memory.change" && !applied) {
				await run();
				applied = true;
				entered();
				return await new Promise<never>(() => {});
			}
			return await run();
		});
		const runningKey = `${sessionOf(ws)}/c1/r1`;
		const pending = workerCall(server, sessionOf(ws), context, (remote, call) =>
			remote.memoryChange(
				{
					conversation: "c1",
					toolCall: "r1",
					origin: "agent",
					target: "memory",
					changes: [{ do: "add", text: "running applied" }],
				},
				call,
			),
		).then(
			() => undefined,
			() => undefined,
		);
		await enteredP;
		const before = await waitFor(
			() => rowsOf(thing),
			(rows) => rows.changes.some((row) => row.key === runningKey && row.status === "running"),
			"the running change row",
		);
		assert.equal(before.changes.filter((row) => row.key === runningKey).length, 1);
		assert.deepEqual(backend.inner.profile("restart1").memory.memory, ["running applied"]);

		backend.reset();
		server = await server.restart(context);
		things = await thingsOf(server, context);
		backend.setIntercept(undefined);
		const settled = await waitFor(
			() => rowsOf(thing),
			(rows) => rows.changes.some((row) => row.key === runningKey && row.status === "saved"),
			"the settled running change",
		);
		assert.equal(settled.changes.find((row) => row.key === runningKey)!.status, "saved");
		assert.equal(
			backend.log.filter((entry) => entry === "restart1:memory.change").length,
			0,
			"the applied change was not run again",
		);
		assert.deepEqual(backend.inner.profile("restart1").memory.memory, ["running applied"]);

		// The waiting change survived and can be approved after the restart.
		const stillWaiting = settled.changes.find((row) => row.id === waiting.id)!;
		assert.equal(stillWaiting.status, "waiting");
		await holdSettings(server, ed, ws, thing, context, async (ref, call) => {
			await ref.approve!({ id: waiting.id }, call);
		});
		assert.deepEqual(backend.inner.profile("restart1").memory.memory, ["running applied", "waiting across restart"]);
		await pending;
	});

	it("runs a running change that had not reached the backend once after a restart, and not on a second restart", async () => {
		const ws = await place("restart-unapplied");
		const thing = await settings(ws, { backend: "hermes", profile: "restart2" });
		const ed = await editorIn(ws);
		await setMode(ws, thing, ed, "like-hermes");
		const runningKey = `${sessionOf(ws)}/c1/r2`;
		backend.reset();
		let blocked = false;
		let entered!: () => void;
		const enteredP = new Promise<void>((resolve) => {
			entered = resolve;
		});
		backend.setIntercept(async (op, run) => {
			if (op === "memory.change" && !blocked) {
				blocked = true;
				entered();
				return await new Promise<never>(() => {});
			}
			return await run();
		});
		const pending = workerCall(server, sessionOf(ws), context, (remote, call) =>
			remote.memoryChange(
				{
					conversation: "c1",
					toolCall: "r2",
					origin: "agent",
					target: "memory",
					changes: [{ do: "add", text: "not yet applied" }],
				},
				call,
			),
		).then(
			() => undefined,
			() => undefined,
		);
		await enteredP;
		await waitFor(
			() => rowsOf(thing),
			(rows) => rows.changes.some((row) => row.key === runningKey && row.status === "running"),
			"the running change row",
		);
		assert.deepEqual(backend.inner.profile("restart2").memory.memory, []);

		backend.reset();
		server = await server.restart(context);
		things = await thingsOf(server, context);
		backend.setIntercept(undefined);
		const settled = await waitFor(
			() => rowsOf(thing),
			(rows) => rows.changes.some((row) => row.key === runningKey && row.status === "saved"),
			"the settled running change",
		);
		assert.equal(settled.changes.find((row) => row.key === runningKey)!.status, "saved");
		assert.deepEqual(backend.inner.profile("restart2").memory.memory, ["not yet applied"]);
		assert.equal(
			backend.log.filter((entry) => entry === "restart2:memory.change").length,
			1,
			"the change ran once on restart",
		);

		// A second restart finds nothing to do.
		const logBefore = backend.log.length;
		server = await server.restart(context);
		things = await thingsOf(server, context);
		const again = await rowsOf(thing);
		assert.equal(again.changes.find((row) => row.key === runningKey)!.status, "saved");
		assert.deepEqual(backend.inner.profile("restart2").memory.memory, ["not yet applied"]);
		assert.equal(backend.log.slice(logBefore).filter((entry) => entry === "restart2:memory.change").length, 0);
		await pending;
	});
});

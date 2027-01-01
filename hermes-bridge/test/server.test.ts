// The server facet's checks on a test server with the in-memory backend behind the test switch:
// rights, the machine right, making, the settings kind's state, the worker remote's place and key rules, approvals,
// Undo, restart recovery, deleting a settings thing, the backend's off gate, profiles and skills, origin and review.

import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import type { Ctx, PiRoamPrincipal, SessionId, WorkspaceId } from "@earendil-works/pi-roam/v1";
import { BACKGROUND_CONTEXT as context, sessionOf, ThingsList, until } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { OneThing } from "@earendil-works/pi-roam/v1/server";
import { AgentKind } from "@earendil-works/pi-roam/v1/sessions";
import { owner, type PagePerson, person, type TestServer, type TestThings } from "@earendil-works/pi-roam/v1/testing";
import { type Change, HermesBridgeWorker, type SettingsId, SettingsKind } from "../plugin/contract.ts";
import { worksOnServerMachine } from "../plugin/server/rules.ts";
import { skillContent } from "./core-testing.ts";
import { seedSkill } from "./memory-backend.ts";
import {
	asPrincipal,
	type ControlledBackend,
	controlledBackend,
	deviceOf,
	holdSettings,
	installBackend,
	makePlace,
	makeSession,
	makeSettings,
	roleOnThing,
	startServer,
	storedRowsOf,
	thingsOf,
	waitFor,
	workerCall,
} from "./server-util.ts";

describe("the server facet", () => {
	let server: TestServer;
	let things: TestThings;
	let backend: ControlledBackend;
	let admin: PagePerson;
	let counter = 0;

	before(async () => {
		backend = controlledBackend();
		installBackend(backend.backend);
		server = await startServer(context);
		things = await thingsOf(server, context);
		admin = await owner(server, context);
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
	function editorIn(workspace: WorkspaceId): Promise<PagePerson> {
		return person(server, { name: uniqueName("Ed"), in: [workspace], role: "editor" }, context);
	}
	async function giveAgentRole(
		workspace: WorkspaceId,
		session: SessionId,
		role: "editor" | "participant" = "editor",
	): Promise<void> {
		await things.setRole(
			{
				workspace,
				// The workspace's id is also its thing id when a role is given on the workspace itself.
				thing: workspace as never,
				party: { kind: "agent", session },
				role,
				source: { kind: "manual" },
				by: { kind: "system", as: "owner" },
			},
			context,
		);
	}
	function workerAs(
		session: SessionId,
		fn: (
			remote: Parameters<Parameters<typeof workerCall>[3]>[0],
			call: Parameters<Parameters<typeof workerCall>[3]>[1],
		) => Promise<unknown>,
	): Promise<unknown> {
		return workerCall(server, session, context, fn as never);
	}
	async function changesOf(
		workspace: WorkspaceId,
		thing: SettingsId,
		who: PagePerson = admin,
	): Promise<readonly Change[]> {
		return await holdSettings(server, who, workspace, thing, context, async (ref, call) => [
			...(await until(ref.changes!, (value) => value !== undefined, call)),
		]);
	}
	async function setMode(
		workspace: WorkspaceId,
		thing: SettingsId,
		who: PagePerson,
		mode: "ask-first" | "like-hermes" | "manual",
	): Promise<void> {
		await holdSettings(server, who, workspace, thing, context, async (ref, call) => {
			await ref.set!({ mode }, call);
		});
	}
	const FAILED = (error: unknown, code: string): boolean =>
		typeof error === "object" && error !== null && (error as { code?: unknown }).code === code;

	it("starts, serves the seeded Pi settings thing off, and saves an approved memory change", async () => {
		const seeded = await waitFor(
			async () => (await things.placesIn(things.pi, context)).filter((row) => row.kind === SettingsKind.name),
			(rows) => rows.length > 0,
			"the seeded settings thing",
		);
		const seedThing = seeded[0]!.thing as SettingsId;
		const initial = await holdSettings(server, admin, things.pi, seedThing, context, async (ref, call) => ({
			backend: await until(ref.backend!, (value) => value !== undefined, call),
			profile: await until(ref.profile!, (value) => value !== undefined, call),
		}));
		assert.deepEqual(initial, { backend: "off", profile: "" });

		const ws = await place("smoke");
		const thing = await settings(ws, { backend: "hermes", profile: "smoke" });
		backend.reset();
		const answer = await workerCall(server, sessionOf(ws), context, (remote, call) =>
			remote.memoryChange(
				{
					conversation: "c1",
					toolCall: "t1",
					origin: "agent",
					target: "memory",
					changes: [{ do: "add", text: "remember the milk" }],
				},
				call,
			),
		);
		assert.equal(answer.ok, true);
		assert.equal((answer as { kind: string }).kind, "waiting");
		const id = (answer as { id: string }).id;
		const rows = await changesOf(ws, thing);
		assert.equal(rows.length, 1);
		assert.equal(rows[0]!.status, "waiting");
		assert.equal(rows[0]!.part, "memory");
		await holdSettings(server, admin, ws, thing, context, async (ref, call) => {
			await ref.approve!({ id }, call);
		});
		assert.deepEqual(backend.inner.profile("smoke").memory.memory, ["remember the milk"]);
		const saved = await waitFor(
			() => changesOf(ws, thing),
			(list) => list.some((change) => change.id === id && change.status === "saved"),
			"the saved change",
		);
		assert.equal(saved.find((change) => change.id === id)!.status, "saved");
	});

	it("keeps the worker remote's answers off for a place whose settings are off", async () => {
		const ws = await place("off");
		await settings(ws, { backend: "off" });
		backend.reset();
		const answer = await workerCall(server, sessionOf(ws), context, (remote, call) =>
			remote.offer({ conversation: "c1" }, call),
		);
		assert.deepEqual(answer, {
			ok: true,
			state: "off",
			mode: "ask-first",
			files: [],
			skills: false,
			search: false,
			providerTools: [],
		});
		const prompt = await workerCall(server, sessionOf(ws), context, (remote, call) =>
			remote.prompt({ conversation: "c1", tools: [] }, call),
		);
		assert.deepEqual(prompt, { ok: true, text: "" });
		assert.deepEqual(backend.log, []);
		assert.deepEqual(backend.opens, []);
	});

	it("lets an editor set, approve, reject and undo; a viewer never gets those members", async () => {
		const ws = await place("rights");
		const thing = await settings(ws, { backend: "hermes", profile: "rights" });
		const viewer = await person(server, { name: uniqueName("Viewer"), in: [ws], role: "viewer" }, context);
		const editor = await editorIn(ws);

		// Viewer: read only.
		await holdSettings(server, viewer, ws, thing, context, async (ref, call) => {
			assert.equal(await until(ref.backend!, (value) => value !== undefined, call), "hermes");
			for (const denied of [
				"set",
				"approve",
				"reject",
				"undo",
				"removeCreated",
				"changes",
				"profiles",
				"skillsOf",
				"connection",
			] as const) {
				assert.equal(ref[denied], undefined, `a viewer must not get ${denied}`);
			}
		});

		// Editor: set.
		await holdSettings(server, editor, ws, thing, context, async (ref, call) => {
			await ref.set!({ mode: "manual" }, call);
			assert.equal(await until(ref.mode!, (value) => value !== undefined, call), "manual");
		});
		await setMode(ws, thing, editor, "ask-first");

		// Approve.
		const waiting1 = await workerAs(sessionOf(ws), (remote, call) =>
			remote.memoryChange(
				{
					conversation: "c1",
					toolCall: "rights-1",
					origin: "agent",
					target: "memory",
					changes: [{ do: "add", text: "rights one" }],
				},
				call,
			),
		);
		assert.equal((waiting1 as { kind: string }).kind, "waiting");
		const id1 = (waiting1 as { id: string }).id;
		await holdSettings(server, editor, ws, thing, context, async (ref, call) => {
			await ref.approve!({ id: id1 }, call);
		});
		assert.deepEqual(backend.inner.profile("rights").memory.memory, ["rights one"]);

		// Reject.
		const waiting2 = await workerAs(sessionOf(ws), (remote, call) =>
			remote.memoryChange(
				{
					conversation: "c1",
					toolCall: "rights-2",
					origin: "agent",
					target: "memory",
					changes: [{ do: "add", text: "rights two" }],
				},
				call,
			),
		);
		const id2 = (waiting2 as { id: string }).id;
		await holdSettings(server, editor, ws, thing, context, async (ref, call) => {
			await ref.reject!({ id: id2 }, call);
		});
		const rows = await changesOf(ws, thing, editor);
		assert.equal(rows.find((row) => row.id === id1)!.status, "saved");
		assert.equal(rows.find((row) => row.id === id1)!.by, editor.name);
		assert.equal(rows.find((row) => row.id === id2)!.status, "rejected");
		assert.equal(rows.find((row) => row.id === id2)!.by, editor.name);
		assert.deepEqual(backend.inner.profile("rights").memory.memory, ["rights one"]);

		// Undo.
		await holdSettings(server, editor, ws, thing, context, async (ref, call) => {
			await ref.undo!({ id: id1 }, call);
		});
		assert.deepEqual(backend.inner.profile("rights").memory.memory, []);
		const afterUndo = await changesOf(ws, thing, editor);
		assert.equal(afterUndo.find((row) => row.id === id1)!.status, "undone");
		const undoRow = afterUndo.find((row) => row.key === `undo/${id1}`);
		assert.ok(undoRow, "the undo row exists");
		assert.equal(undoRow!.origin, "person");
		assert.equal(undoRow!.by, editor.name);
	});

	it("keeps an agent and another session's worker out of edit, approve, reject and undo", async () => {
		const ws = await place("agents");
		const thing = await settings(ws, { backend: "hermes", profile: "agents" });
		const session = sessionOf(ws);
		await giveAgentRole(ws, session, "editor");
		const waiting = await workerAs(session, (remote, call) =>
			remote.memoryChange(
				{
					conversation: "c1",
					toolCall: "ag-1",
					origin: "agent",
					target: "memory",
					changes: [{ do: "add", text: "agent made" }],
				},
				call,
			),
		);
		const id = (waiting as { id: string }).id;

		// The session's own agent (worker principal): read only on the settings kind.
		await holdSettings(server, { kind: "worker", session }, ws, thing, context, async (ref, call) => {
			assert.equal(await until(ref.backend!, (value) => value !== undefined, call), "hermes");
			for (const denied of [
				"set",
				"approve",
				"reject",
				"undo",
				"removeCreated",
				"changes",
				"profiles",
				"skillsOf",
				"connection",
			] as const) {
				assert.equal(ref[denied], undefined, `an agent must not get ${denied}`);
			}
		});

		// Another session's worker (present in its own session with an editor role): read only here.
		const other = await place("agents-other");
		const otherSession = sessionOf(other);
		await giveAgentRole(other, otherSession, "editor");
		await assert.rejects(
			holdSettings(server, { kind: "worker", session: otherSession }, ws, thing, context, async (ref) => {
				assert.equal(ref.set, undefined);
				assert.equal(ref.approve, undefined);
				assert.equal(ref.reject, undefined);
				assert.equal(ref.undo, undefined);
				assert.equal(ref.changes, undefined);
			}),
			(error: unknown) => FAILED(error, "forbidden"),
		);

		// A person cannot get the worker remote at all, and a worker cannot name another session in its arguments.
		await assert.rejects(
			asPrincipal(server, admin, context, async (call) => {
				const remote = await call.get(HermesBridgeWorker, {});
				try {
					return await remote.offer({ conversation: "c1" }, call);
				} finally {
					remote.release();
				}
			}),
			(error: unknown) => FAILED(error, "forbidden") || FAILED(error, "invalid"),
		);
		await assert.rejects(
			workerCall(server, session, context, (remote, call) =>
				remote.offer({ conversation: "c1", session: otherSession } as never, call),
			),
		);

		const unchanged = await changesOf(ws, thing);
		assert.equal(unchanged.find((row) => row.id === id)!.status, "waiting");
	});

	it("refuses making settings with a profile or a listed profile without the machine right", async () => {
		const ws = await place("make");
		const nobody = await person(server, { name: uniqueName("Nobody"), in: [] }, context);
		const author = { kind: "person", person: nobody.person } as const;
		await assert.rejects(
			things.make(
				{
					kind: SettingsKind.name,
					workspace: ws,
					name: "L",
					input: { backend: "hermes", profile: "mainx" },
					by: author,
				},
				context,
			),
			(error) => FAILED(error, "forbidden"),
		);
		await assert.rejects(
			things.make(
				{
					kind: SettingsKind.name,
					workspace: ws,
					name: "L",
					input: { skills: { choose: "listed", listed: [{ profile: "beta", name: "s" }] } },
					by: author,
				},
				context,
			),
			(error) => FAILED(error, "forbidden"),
		);
		// With defaults only (no profile), no machine right is needed.
		const fine = await things.make(
			{ kind: SettingsKind.name, workspace: ws, name: "L", input: {}, by: author },
			context,
		);
		assert.ok(fine);
	});

	it("lets an editor without the machine right change the mode but not name a new profile", async () => {
		const ws = await place("mnoright");
		const thing = await settings(ws, { backend: "hermes", profile: "mainused" });
		const ed = await person(server, { name: uniqueName("NoRightEd"), in: [] }, context);
		await roleOnThing(things, context, ws, thing, ed.person, "editor");

		await holdSettings(server, ed, ws, thing, context, async (ref, call) => {
			// Mode change: allowed.
			await ref.set!({ mode: "manual" }, call);
			assert.equal(await until(ref.mode!, (value) => value !== undefined, call), "manual");
			// Main profile change: refused.
			await assert.rejects(ref.set!({ profile: "otherprof" }, call), (error) => FAILED(error, "forbidden"));
			// A new listed profile: refused.
			await assert.rejects(
				ref.set!({ skills: { choose: "listed", listed: [{ profile: "otherprof", name: "s" }] } }, call),
				(error) => FAILED(error, "forbidden"),
			);
			// Listing a skill of the profile this place already uses: allowed.
			await ref.set!({ skills: { choose: "listed", listed: [{ profile: "mainused", name: "s" }] } }, call);
		});
		// Page data without the machine right.
		const profiles = await holdSettings(server, ed, ws, thing, context, async (ref, call) => {
			return await ref.profiles!(call);
		});
		assert.deepEqual(profiles, { profiles: ["mainused"], suggested: [], canConnect: false, problem: null });
		const allowed = await holdSettings(server, ed, ws, thing, context, async (ref, call) => {
			return await ref.skillsOf!({ profile: "mainused" }, call);
		});
		assert.equal(allowed.ok, true);
		const refused = await holdSettings(server, ed, ws, thing, context, async (ref, call) => {
			return await ref.skillsOf!({ profile: "otherprof" }, call);
		});
		assert.equal(refused.ok, false);
		assert.equal((refused as { reason: string }).reason, "refused");
	});

	it("refuses switching the main profile to a listed profile without the machine right", async () => {
		const ws = await place("becomesmain");
		const thing = await settings(ws, {
			backend: "hermes",
			profile: "alpha",
			skills: { choose: "listed", listed: [{ profile: "beta", name: "s" }] },
		});
		const ed = await person(server, { name: uniqueName("BecomesMain"), in: [] }, context);
		await roleOnThing(things, context, ws, thing, ed.person, "editor");
		await holdSettings(server, ed, ws, thing, context, async (ref, call) => {
			await assert.rejects(ref.set!({ profile: "beta" }, call), (error) => FAILED(error, "forbidden"));
		});
		// The editor with the machine right may.
		const withRight = await editorIn(ws);
		await holdSettings(server, withRight, ws, thing, context, async (ref, call) => {
			await ref.set!({ profile: "beta" }, call);
			assert.equal(await until(ref.profile!, (value) => value !== undefined, call), "beta");
		});
	});

	it("lets a guest of a session and an agent read settings at Pi but not changes or page methods", async () => {
		const seeded = (await things.placesIn(things.pi, context)).find((row) => row.kind === SettingsKind.name);
		assert.ok(seeded, "the seeded Pi settings thing exists");
		const seedThing = seeded!.thing as SettingsId;
		const guestWs = await place("guest-session");
		const guest = await person(server, { name: uniqueName("Guest"), in: [guestWs], role: "participant" }, context);
		const session = sessionOf(guestWs);
		await giveAgentRole(guestWs, session, "editor");

		// Guest: read at a place below Pi; read only.
		await holdSettings(server, guest, guestWs, seedThing, context, async (ref, call) => {
			assert.equal(await until(ref.backend!, (value) => value !== undefined, call), "off");
			for (const denied of [
				"set",
				"approve",
				"reject",
				"undo",
				"removeCreated",
				"changes",
				"profiles",
				"skillsOf",
				"connection",
			] as const) {
				assert.equal(ref[denied], undefined, `a guest must not get ${denied}`);
			}
		});
		// Agent: read only too; changes not granted.
		await holdSettings(server, { kind: "worker", session }, guestWs, seedThing, context, async (ref, call) => {
			assert.equal(await until(ref.backend!, (value) => value !== undefined, call), "off");
			for (const denied of [
				"set",
				"approve",
				"reject",
				"undo",
				"removeCreated",
				"changes",
				"profiles",
				"skillsOf",
				"connection",
			] as const) {
				assert.equal(ref[denied], undefined, `an agent must not get ${denied}`);
			}
		});
	});

	it("keeps the same task id to one change and two task ids to two", async () => {
		const ws = await place("keys");
		const thing = await settings(ws, { backend: "hermes", profile: "keys" });
		const ed = await editorIn(ws);
		const session = sessionOf(ws);
		const call = (toolCall: string, text = "key text") =>
			workerAs(session, (remote, ctx) =>
				remote.memoryChange(
					{ conversation: "c1", toolCall, origin: "agent", target: "memory", changes: [{ do: "add", text }] },
					ctx,
				),
			);

		const first = (await call("task-1")) as { kind: string; id: string };
		assert.equal(first.kind, "waiting");
		const firstRow = (await changesOf(ws, thing, ed)).find((row) => row.id === first.id)!;
		assert.equal(
			firstRow.key,
			`${session}/c1/task-1`,
			"the key follows from the admitted session, conversation and task id",
		);
		const repeat = (await call("task-1")) as { kind: string; id: string };
		assert.deepEqual(repeat, first);
		assert.equal((await changesOf(ws, thing, ed)).length, 1);

		const second = (await call("task-2")) as { kind: string; id: string };
		assert.equal(second.kind, "waiting");
		assert.notEqual(second.id, first.id);
		assert.equal((await changesOf(ws, thing, ed)).length, 2);

		// The same task id with a different change is refused, without a new row.
		const clash = (await call("task-1", "other text")) as { ok: boolean; reason?: string };
		assert.equal(clash.ok, false);
		assert.equal(clash.reason, "invalid");
		assert.equal((await changesOf(ws, thing, ed)).length, 2);

		// The change rows are still waiting.
		assert.equal((await changesOf(ws, thing, ed)).filter((row) => row.status === "waiting").length, 2);
	});

	it("settles a crash during Undo with one look first, then finishes undone exactly once", async () => {
		const ws = await place("undo-crash");
		const thing = await settings(ws, { backend: "hermes", profile: "undoc" });
		const ed = await editorIn(ws);
		const waiting = (await workerAs(sessionOf(ws), (remote, call) =>
			remote.memoryChange(
				{
					conversation: "c1",
					toolCall: "u1",
					origin: "agent",
					target: "memory",
					changes: [{ do: "add", text: "entry one" }],
				},
				call,
			),
		)) as { id: string };
		await holdSettings(server, ed, ws, thing, context, async (ref, call) => {
			await ref.approve!({ id: waiting.id }, call);
		});
		assert.deepEqual(backend.inner.profile("undoc").memory.memory, ["entry one"]);
		backend.reset();
		let applied = 0;
		backend.setIntercept(async (op, run) => {
			if (op === "memory.change") {
				await run();
				applied += 1;
				throw new Error("simulated crash after the reverse was applied");
			}
			return await run();
		});
		await assert.rejects(
			holdSettings(server, ed, ws, thing, context, async (ref, call) => {
				await ref.undo!({ id: waiting.id }, call);
			}),
		);
		assert.equal(applied, 1);
		assert.deepEqual(backend.inner.profile("undoc").memory.memory, []);
		let rows = await changesOf(ws, thing, ed);
		assert.equal(rows.find((row) => row.id === waiting.id)!.status, "saved");
		let undoRow = rows.find((row) => row.key === `undo/${waiting.id}`)!;
		assert.ok(undoRow, "an Undo row exists after the failed Undo");
		assert.equal(undoRow.status, "uncertain");
		assert.equal(undoRow.origin, "person");
		assert.equal(undoRow.by, ed.name);

		// Undo again: looks first, sees the reverse already applied, acts no second time.
		backend.reset();
		let callsOnRetry = 0;
		backend.setIntercept(async (op, run) => {
			if (op === "memory.change") callsOnRetry += 1;
			return await run();
		});
		await holdSettings(server, ed, ws, thing, context, async (ref, call) => {
			await ref.undo!({ id: waiting.id }, call);
		});
		assert.equal(callsOnRetry, 0);
		rows = await changesOf(ws, thing, ed);
		assert.equal(rows.find((row) => row.id === waiting.id)!.status, "undone");
		undoRow = rows.find((row) => row.key === `undo/${waiting.id}`)!;
		assert.equal(undoRow.status, "saved");
		// A third Undo does nothing.
		await holdSettings(server, ed, ws, thing, context, async (ref, call) => {
			await ref.undo!({ id: waiting.id }, call);
		});
		assert.equal(callsOnRetry, 0);
		assert.deepEqual(backend.inner.profile("undoc").memory.memory, []);
		backend.setIntercept(undefined);
	});

	it("retries an Undo that had not reached the backend exactly once", async () => {
		const ws = await place("undo-retry");
		const thing = await settings(ws, { backend: "hermes", profile: "undoretry" });
		const ed = await editorIn(ws);
		const waiting = (await workerAs(sessionOf(ws), (remote, call) =>
			remote.memoryChange(
				{
					conversation: "c1",
					toolCall: "u2",
					origin: "agent",
					target: "memory",
					changes: [{ do: "add", text: "entry two" }],
				},
				call,
			),
		)) as { id: string };
		await holdSettings(server, ed, ws, thing, context, async (ref, call) => {
			await ref.approve!({ id: waiting.id }, call);
		});
		backend.reset();
		backend.setIntercept(async (op, run) => {
			if (op === "memory.change") throw new Error("simulated crash before the reverse reached the backend");
			return await run();
		});
		await assert.rejects(
			holdSettings(server, ed, ws, thing, context, async (ref, call) => {
				await ref.undo!({ id: waiting.id }, call);
			}),
		);
		assert.deepEqual(backend.inner.profile("undoretry").memory.memory, ["entry two"]);
		let rows = await changesOf(ws, thing, ed);
		assert.equal(rows.find((row) => row.id === waiting.id)!.status, "saved");
		assert.equal(rows.find((row) => row.key === `undo/${waiting.id}`)!.status, "uncertain");

		backend.reset();
		let retryApplied = 0;
		backend.setIntercept(async (op, run) => {
			if (op === "memory.change") retryApplied += 1;
			return await run();
		});
		await holdSettings(server, ed, ws, thing, context, async (ref, call) => {
			await ref.undo!({ id: waiting.id }, call);
		});
		assert.equal(retryApplied, 1);
		assert.deepEqual(backend.inner.profile("undoretry").memory.memory, []);
		rows = await changesOf(ws, thing, ed);
		assert.equal(rows.find((row) => row.id === waiting.id)!.status, "undone");
		assert.equal(rows.find((row) => row.key === `undo/${waiting.id}`)!.status, "saved");
		backend.setIntercept(undefined);
	});

	it("runs an approved change once, also with two approvals at the same moment, and shows outdated text", async () => {
		const ws = await place("approve");
		const thing = await settings(ws, { backend: "hermes", profile: "appr" });
		const ed = await editorIn(ws);
		const session = sessionOf(ws);
		const waiting = (await workerAs(session, (remote, call) =>
			remote.memoryChange(
				{
					conversation: "c1",
					toolCall: "once-1",
					origin: "agent",
					target: "memory",
					changes: [{ do: "add", text: "once only" }],
				},
				call,
			),
		)) as { id: string };
		backend.reset();
		const approve = () =>
			holdSettings(server, ed, ws, thing, context, async (ref, call) => {
				await ref.approve!({ id: waiting.id }, call);
			});
		await Promise.all([approve(), approve()]);
		assert.deepEqual(backend.inner.profile("appr").memory.memory, ["once only"]);
		assert.equal(backend.log.filter((entry) => entry === "appr:memory.change").length, 1);
		assert.equal((await changesOf(ws, thing, ed)).find((row) => row.id === waiting.id)!.status, "saved");

		// Text changed since it started to wait: outdated, shown on the row.
		await setMode(ws, thing, ed, "like-hermes");
		const base = (await workerAs(session, (remote, call) =>
			remote.memoryChange(
				{
					conversation: "c1",
					toolCall: "base-1",
					origin: "agent",
					target: "memory",
					changes: [{ do: "add", text: "base entry" }],
				},
				call,
			),
		)) as { kind: string };
		assert.equal(base.kind, "saved");
		await setMode(ws, thing, ed, "ask-first");
		const waitingPatch = (await workerAs(session, (remote, call) =>
			remote.memoryChange(
				{
					conversation: "c1",
					toolCall: "patch-wait",
					origin: "agent",
					target: "memory",
					changes: [{ do: "patch", old: "base entry", text: "patched one" }],
				},
				call,
			),
		)) as { kind: string; id: string };
		assert.equal(waitingPatch.kind, "waiting");
		const stored = (await changesOf(ws, thing, ed)).find((row) => row.id === waitingPatch.id)!;
		assert.notEqual(stored.reverse, null, "a waiting change stores its reverse");
		assert.deepEqual(stored.reverse, {
			target: "memory",
			changes: [{ do: "patch", old: "patched one", text: "base entry" }],
		});
		await setMode(ws, thing, ed, "like-hermes");
		await workerAs(session, (remote, call) =>
			remote.memoryChange(
				{
					conversation: "c1",
					toolCall: "patch-direct",
					origin: "agent",
					target: "memory",
					changes: [{ do: "patch", old: "base entry", text: "patched two" }],
				},
				call,
			),
		);
		assert.deepEqual(backend.inner.profile("appr").memory.memory, ["once only", "patched two"]);
		await assert.rejects(
			holdSettings(server, ed, ws, thing, context, async (ref, call) => {
				await ref.approve!({ id: waitingPatch.id }, call);
			}),
			(error: unknown) =>
				error instanceof Error && error.message.includes("the text changed while this change was waiting"),
		);
		const rows = await changesOf(ws, thing, ed);
		const failed = rows.find((row) => row.id === waitingPatch.id)!;
		assert.equal(failed.status, "failed");
		assert.equal(failed.reason, "outdated");
		assert.deepEqual(failed.result, {
			ok: false,
			reason: "outdated",
			message: "the text changed while this change was waiting",
		});
		assert.deepEqual(backend.inner.profile("appr").memory.memory, ["once only", "patched two"]);
	});

	it("removes a settings thing's rows from all three tables", async () => {
		const ws = await place("remove");
		const thing = await settings(ws, { backend: "hermes", profile: "remove" });
		const ed = await editorIn(ws);
		await workerAs(sessionOf(ws), (remote, call) =>
			remote.memoryChange(
				{
					conversation: "c1",
					toolCall: "rm-1",
					origin: "agent",
					target: "memory",
					changes: [{ do: "add", text: "removed entry" }],
				},
				call,
			),
		);
		await setMode(ws, thing, ed, "like-hermes");
		const made = (await workerAs(sessionOf(ws), (remote, call) =>
			remote.skillChange(
				{
					conversation: "c1",
					toolCall: "rm-2",
					origin: "agent",
					changes: [{ do: "create", name: "made-skill", content: skillContent("made-skill", "Made by a test.") }],
				},
				call,
			),
		)) as { kind: string };
		assert.equal(made.kind, "saved");
		const before = await storedRowsOf(server, context, thing);
		assert.equal(before.settings.length, 1);
		assert.equal(before.created.length, 1);
		assert.equal(before.changes.length, 2);
		// A second settings thing's rows must stay.
		const controlWs = await place("remove-control");
		const control = await settings(controlWs, { backend: "hermes", profile: "control" });
		await workerAs(sessionOf(controlWs), (remote, call) =>
			remote.memoryChange(
				{
					conversation: "c1",
					toolCall: "ctrl-1",
					origin: "agent",
					target: "memory",
					changes: [{ do: "add", text: "control entry" }],
				},
				call,
			),
		);
		await things.remove({ workspace: ws, thing }, context);
		const gone = await waitFor(
			() => storedRowsOf(server, context, thing),
			(rows) => rows.settings.length === 0 && rows.created.length === 0 && rows.changes.length === 0,
			"the removed settings thing's rows",
		);
		assert.deepEqual(gone, { settings: [], created: [], changes: [] });
		const kept = await storedRowsOf(server, context, control);
		assert.equal(kept.settings.length, 1);
		assert.equal(kept.changes.length, 1);
	});

	it("off here below a place where it is on: no process and no answer from the backend", async () => {
		const parent = await place("on-parent");
		await settings(parent, { backend: "hermes", profile: "onprof", mode: "like-hermes" });
		const child = await makePlace(things, context, parent, "off-child");
		await settings(child, { backend: "off" });
		const session = sessionOf(child);
		backend.reset();
		const offer = await workerCall(server, session, context, (remote, call) =>
			remote.offer({ conversation: "c1" }, call),
		);
		assert.deepEqual(offer, {
			ok: true,
			state: "off",
			mode: "ask-first",
			files: [],
			skills: false,
			search: false,
			providerTools: [],
		});
		assert.deepEqual(
			await workerCall(server, session, context, (remote, call) =>
				remote.prompt({ conversation: "c1", tools: [] }, call),
			),
			{
				ok: true,
				text: "",
			},
		);
		assert.deepEqual(
			await workerCall(server, session, context, (remote, call) =>
				remote.recall({ conversation: "c1", message: "anyone?" }, call),
			),
			{
				ok: true,
				text: "",
			},
		);
		const failures = [
			await workerCall(server, session, context, (remote, call) => remote.review({ conversation: "c1" }, call)),
			await workerCall(server, session, context, (remote, call) =>
				remote.memoryChange(
					{
						conversation: "c1",
						toolCall: "off-1",
						origin: "agent",
						target: "memory",
						changes: [{ do: "add", text: "x" }],
					},
					call,
				),
			),
			await workerCall(server, session, context, (remote, call) =>
				remote.providerCall(
					{ conversation: "c1", toolCall: "off-2", origin: "agent", name: "memory_remember", args: { text: "x" } },
					call,
				),
			),
			await workerCall(server, session, context, (remote, call) =>
				remote.skillRead({ conversation: "c1", name: "anything" }, call),
			),
			await workerCall(server, session, context, (remote, call) =>
				remote.skillChange(
					{
						conversation: "c1",
						toolCall: "off-3",
						origin: "agent",
						changes: [{ do: "create", name: "x", content: "y" }],
					},
					call,
				),
			),
			await workerCall(server, session, context, (remote, call) =>
				remote.search({ conversation: "c1", ask: { query: "x" } }, call),
			),
		];
		for (const failure of failures) {
			assert.equal(failure.ok, false);
			assert.equal((failure as { reason: string }).reason, "unavailable");
		}
		assert.deepEqual(backend.opens, []);
		assert.deepEqual(backend.log, []);

		// The parent place works, so the switch is really the nearest settings.
		const up = await workerCall(server, sessionOf(parent), context, (remote, call) =>
			remote.offer({ conversation: "c1" }, call),
		);
		assert.equal(up.ok, true);
		assert.equal((up as { state: string }).state, "ready");
		assert.deepEqual(backend.opens, ["onprof"]);

		// A place below the parent with no settings of its own inherits the parent's.
		const inherits = await makePlace(things, context, parent, "inherit-child");
		backend.reset();
		const below = await workerCall(server, sessionOf(inherits), context, (remote, call) =>
			remote.offer({ conversation: "a-conversation-of-its-own" }, call),
		);
		assert.equal(below.ok, true);
		assert.equal((below as { state: string }).state, "ready");
		assert.equal((below as { mode: string }).mode, "like-hermes");
		assert.deepEqual(backend.opens, ["onprof"]);
	});

	it("lets an agent reach only its own place's profile, whatever the arguments", async () => {
		const wsA = await place("reach-a");
		const wsB = await place("reach-b");
		const thingA = await settings(wsA, {
			backend: "hermes",
			profile: "alpha",
			mode: "like-hermes",
			skills: { choose: "listed", listed: [{ profile: "alpha", name: "alpha-skill" }] },
		});
		await settings(wsB, {
			backend: "hermes",
			profile: "beta",
			mode: "like-hermes",
			skills: { choose: "listed", listed: [{ profile: "beta", name: "beta-skill" }] },
		});
		seedSkill(backend.inner, "alpha", {
			name: "alpha-skill",
			content: skillContent("alpha-skill", "Alpha body."),
		});
		seedSkill(backend.inner, "beta", {
			name: "beta-skill",
			content: skillContent("beta-skill", "Beta body."),
		});
		const sessionA = sessionOf(wsA);
		const sessionB = sessionOf(wsB);
		backend.reset();

		// A cannot read B's skill by name, neither through the place nor with smuggled arguments.
		const denied = await workerCall(server, sessionA, context, (remote, call) =>
			remote.skillRead({ conversation: "c1", name: "beta-skill" }, call),
		);
		assert.equal(denied.ok, false);
		assert.equal((denied as { reason: string }).reason, "refused");
		await assert.rejects(
			workerCall(server, sessionA, context, (remote, call) =>
				remote.skillRead({ conversation: "c1", name: "beta-skill", profile: "beta", thing: thingA } as never, call),
			),
		);
		const own = await workerCall(server, sessionA, context, (remote, call) =>
			remote.skillRead({ conversation: "c1", name: "alpha-skill" }, call),
		);
		assert.equal(own.ok, true);
		assert.ok((own as { content: string }).content.includes("Alpha body."));
		// No agent thing in this plain place: the folder is left out and a note says why.
		assert.equal((own as { folder?: string }).folder, undefined);
		assert.ok((own as { content: string }).content.includes("server's machine"));

		const notAllowed = await workerCall(server, sessionA, context, (remote, call) =>
			remote.providerCall(
				{
					conversation: "c1",
					toolCall: "pc-1",
					origin: "agent",
					name: "memory_shared_remember",
					args: { text: "x" },
				},
				call,
			),
		);
		assert.equal(notAllowed.ok, false);
		assert.equal((notAllowed as { reason: string }).reason, "refused");
		assert.equal(backend.log.filter((entry) => entry === "alpha:memory.call").length, 0);

		const added = await workerCall(server, sessionA, context, (remote, call) =>
			remote.memoryChange(
				{
					conversation: "c1",
					toolCall: "a-1",
					origin: "agent",
					target: "memory",
					changes: [{ do: "add", text: "alpha fact" }],
				},
				call,
			),
		);
		assert.equal((added as { kind: string }).kind, "saved");
		assert.deepEqual(backend.inner.profile("alpha").memory.memory, ["alpha fact"]);
		assert.deepEqual(backend.inner.profile("beta").memory.memory, []);
		assert.equal(backend.log.filter((entry) => entry.startsWith("beta:")).length, 0);
		assert.deepEqual(backend.opens, ["alpha"]);

		// B cannot reach A either.
		backend.reset();
		const deniedB = await workerCall(server, sessionB, context, (remote, call) =>
			remote.skillRead({ conversation: "c1", name: "alpha-skill" }, call),
		);
		assert.equal(deniedB.ok, false);
		assert.equal((deniedB as { reason: string }).reason, "refused");
		const promptB = await workerCall(server, sessionB, context, (remote, call) =>
			remote.prompt({ conversation: "c1", tools: [] }, call),
		);
		assert.equal(promptB.ok, true);
		assert.ok(!(promptB as { text: string }).text.includes("Alpha body."));
		const addedB = await workerCall(server, sessionB, context, (remote, call) =>
			remote.memoryChange(
				{
					conversation: "c1",
					toolCall: "b-1",
					origin: "agent",
					target: "memory",
					changes: [{ do: "add", text: "beta fact" }],
				},
				call,
			),
		);
		assert.equal((addedB as { kind: string }).kind, "saved");
		assert.deepEqual(backend.inner.profile("beta").memory.memory, ["beta fact"]);
		assert.ok(!backend.inner.profile("alpha").memory.memory.includes("beta fact"));
		assert.equal(backend.log.filter((entry) => entry.startsWith("alpha:")).length, 0);
		assert.deepEqual(backend.opens, ["beta"]);
	});

	it("gives a skill's folder while the session works on the server's machine, and leaves it out otherwise", async () => {
		const device = await deviceOf(server, context);
		const folder = join(process.env.TMPDIR ?? "/tmp", "session-work");
		await mkdir(folder, { recursive: true });
		const hereSession = await makeSession(server, context, admin.person, "Here", {
			model: null,
			location: { kind: "folder", location: { machine: device, folder } },
		});
		await settings(hereSession.workspace, {
			backend: "hermes",
			profile: "sess",
			skills: { choose: "listed", listed: [{ profile: "sess", name: "sess-skill" }] },
		});
		seedSkill(backend.inner, "sess", {
			name: "sess-skill",
			content: skillContent("sess-skill", "Session skill body."),
		});
		const here = await workerCall(server, hereSession.session, context, (remote, call) =>
			remote.skillRead({ conversation: "1", name: "sess-skill" }, call),
		);
		assert.equal(here.ok, true);
		assert.equal((here as { folder?: string }).folder, "/memory/sess/skills/sess-skill");
		assert.ok(!(here as { content: string }).content.includes("server's machine"));

		// A conversation whose location is not known to be this machine (here, a session-less place with no agent
		// thing) gets no folder, and a note instead: the same onServerMachine false answer.
		const plain = await place("away");
		await settings(plain, {
			backend: "hermes",
			profile: "away",
			skills: { choose: "listed", listed: [{ profile: "away", name: "away-skill" }] },
		});
		seedSkill(backend.inner, "away", {
			name: "away-skill",
			content: skillContent("away-skill", "Away skill body."),
		});
		const away = await workerCall(server, sessionOf(plain), context, (remote, call) =>
			remote.skillRead({ conversation: "1", name: "away-skill" }, call),
		);
		assert.equal(away.ok, true);
		assert.equal((away as { folder?: string }).folder, undefined);
		assert.ok((away as { content: string }).content.includes("server's machine"));
		assert.ok((away as { content: string }).content.includes("Away skill body."));
	});

	it("answers origin, review and reviewModel as in section 3 and refuses the origin person", async () => {
		const ws = await place("review");
		const reviewModel = { provider: "acme", model: "m1", thinking: "low" } as const;
		const thing = await settings(ws, {
			backend: "hermes",
			profile: "rev",
			mode: "ask-first",
			reviewModel,
		});
		const ed = await editorIn(ws);
		const model = await holdSettings(server, ed, ws, thing, context, async (ref, call) =>
			until(ref.reviewModel!, (value) => value !== undefined, call),
		);
		assert.deepEqual(model, reviewModel);

		const session = sessionOf(ws);
		const automatic = await workerCall(server, session, context, (remote, call) =>
			remote.review({ conversation: "c1" }, call),
		);
		assert.equal(automatic.ok, true);
		assert.equal((automatic as { automatic: boolean }).automatic, true);
		assert.deepEqual((automatic as { model: unknown }).model, reviewModel);
		assert.deepEqual((automatic as { files: string[] }).files, ["memory", "user"]);
		assert.equal((automatic as { remember: unknown }).remember, null);

		await setMode(ws, thing, ed, "manual");
		const manual = await workerCall(server, session, context, (remote, call) =>
			remote.review({ conversation: "c1" }, call),
		);
		assert.equal((manual as { automatic: boolean }).automatic, false);

		// Like Hermes: a review's memory add saves; its memory patch waits; its other provider tools wait.
		await setMode(ws, thing, ed, "like-hermes");
		const added = await workerCall(server, session, context, (remote, call) =>
			remote.memoryChange(
				{
					conversation: "c1",
					toolCall: "rev-add",
					origin: "review",
					target: "memory",
					changes: [{ do: "add", text: "review remembered" }],
				},
				call,
			),
		);
		assert.equal((added as { kind: string }).kind, "saved");
		const patched = await workerCall(server, session, context, (remote, call) =>
			remote.memoryChange(
				{
					conversation: "c1",
					toolCall: "rev-patch",
					origin: "review",
					target: "memory",
					changes: [{ do: "patch", old: "review remembered", text: "review patched" }],
				},
				call,
			),
		);
		assert.equal((patched as { kind: string }).kind, "waiting");
		const remembered = await workerCall(server, session, context, (remote, call) =>
			remote.providerCall(
				{
					conversation: "c1",
					toolCall: "rev-rem",
					origin: "review",
					name: "memory_remember",
					args: { text: "review fact" },
				},
				call,
			),
		);
		assert.deepEqual(remembered, { ok: true, kind: "done", value: { remembered: "review fact" } });
		const updated = await workerCall(server, session, context, (remote, call) =>
			remote.providerCall(
				{
					conversation: "c1",
					toolCall: "rev-upd",
					origin: "review",
					name: "memory_update",
					args: { old: "review fact", text: "review fact two" },
				},
				call,
			),
		);
		assert.equal((updated as { kind: string }).kind, "waiting");
		assert.ok(backend.inner.profile("rev").facts.includes("review fact"));
		assert.ok(!backend.inner.profile("rev").facts.includes("review fact two"));

		const rows = await changesOf(ws, thing, ed);
		for (const key of ["rev-add", "rev-patch", "rev-rem", "rev-upd"]) {
			const row = rows.find((entry) => entry.key.endsWith(`/c1/${key}`));
			assert.ok(row, `a change row for ${key}`);
			assert.equal(row!.origin, "review");
		}
		assert.equal(rows.find((row) => row.key.endsWith("/c1/rev-add"))!.status, "saved");
		assert.equal(rows.find((row) => row.key.endsWith("/c1/rev-patch"))!.status, "waiting");
		assert.equal(rows.find((row) => row.key.endsWith("/c1/rev-rem"))!.part, "provider");
		assert.equal(rows.find((row) => row.key.endsWith("/c1/rev-rem"))!.status, "saved");
		assert.equal(rows.find((row) => row.key.endsWith("/c1/rev-upd"))!.status, "waiting");

		const before = rows.length;
		for (const origin of ["person", "agent"] as const) {
			if (origin === "agent") continue;
			await assert.rejects(
				workerCall(server, session, context, (remote, call) =>
					remote.memoryChange(
						{
							conversation: "c1",
							toolCall: "bad-origin",
							origin: origin as never,
							target: "memory",
							changes: [{ do: "add", text: "no" }],
						},
						call,
					),
				),
				(error: unknown) => FAILED(error, "invalid"),
			);
			await assert.rejects(
				workerCall(server, session, context, (remote, call) =>
					remote.providerCall(
						{
							conversation: "c1",
							toolCall: "bad-origin-p",
							origin: origin as never,
							name: "memory_remember",
							args: { text: "no" },
						},
						call,
					),
				),
				(error: unknown) => FAILED(error, "invalid"),
			);
		}
		assert.equal((await changesOf(ws, thing, ed)).length, before);
	});

	it("lets a settings thing be hidden here, giving the defaults rather than one from further up", async () => {
		const parent = await place("hidden-parent");
		const parentThing = await settings(parent, { backend: "hermes", profile: "hiddenparent" });
		const child = await makePlace(things, context, parent, "hidden-child");
		await things.setSwitch({ workspace: child, item: { kind: "thing", thing: parentThing }, shown: false }, context);
		backend.reset();
		const answer = await workerCall(server, sessionOf(child), context, (remote, call) =>
			remote.offer({ conversation: "c1" }, call),
		);
		assert.deepEqual(answer, {
			ok: true,
			state: "off",
			mode: "ask-first",
			files: [],
			skills: false,
			search: false,
			providerTools: [],
		});
		assert.deepEqual(backend.opens, []);
		// The parent itself still has its settings.
		const atParent = await workerCall(server, sessionOf(parent), context, (remote, call) =>
			remote.offer({ conversation: "c1" }, call),
		);
		assert.equal((atParent as { state: string }).state, "ready");
	});

	it("keeps a removed settings thing's rows gone even when a change finishes afterwards", async () => {
		const ws = await place("remove-live");
		const thing = await settings(ws, { backend: "hermes", profile: "removelive" });
		const ed = await editorIn(ws);
		await setMode(ws, thing, ed, "like-hermes");
		let entered!: () => void;
		const enteredP = new Promise<void>((resolve) => {
			entered = resolve;
		});
		let release!: () => void;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		let held = false;
		backend.setIntercept(async (op, run) => {
			if (op === "memory.change" && !held) {
				held = true;
				const result = await run();
				entered();
				await gate;
				return result;
			}
			return await run();
		});
		const pending = workerCall(server, sessionOf(ws), context, (remote, call) =>
			remote.memoryChange(
				{
					conversation: "c1",
					toolCall: "live-1",
					origin: "agent",
					target: "memory",
					changes: [{ do: "add", text: "live entry" }],
				},
				call,
			),
		);
		await enteredP;
		await waitFor(
			() => storedRowsOf(server, context, thing),
			(rows) => rows.changes.some((row) => row.status === "running"),
			"the running change row",
		);
		await things.remove({ workspace: ws, thing }, context);
		await waitFor(
			() => storedRowsOf(server, context, thing),
			(rows) => rows.settings.length === 0 && rows.created.length === 0 && rows.changes.length === 0,
			"the removed settings thing's rows",
		);
		release();
		const answer = await pending;
		backend.setIntercept(undefined);
		assert.deepEqual(answer, {
			ok: false,
			reason: "not-found",
			message: "the settings thing was removed.",
		});
		const after = await storedRowsOf(server, context, thing);
		assert.deepEqual(after, { settings: [], created: [], changes: [] });
		assert.deepEqual(backend.inner.profile("removelive").memory.memory, ["live entry"]);
	});

	it("does not call the backend when the settings are removed before a change row is written", async () => {
		const ws = await place("remove-before-start");
		const thing = await settings(ws, { backend: "hermes", profile: "drop" });
		const ed = await editorIn(ws);
		await setMode(ws, thing, ed, "like-hermes");
		let entered!: () => void;
		const enteredP = new Promise<void>((resolve) => {
			entered = resolve;
		});
		let release!: () => void;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		let held = false;
		backend.reset();
		backend.setIntercept(async (op, run) => {
			if (op === "memory.read" && !held) {
				held = true;
				const result = await run();
				entered();
				await gate;
				return result;
			}
			return await run();
		});
		const pending = workerCall(server, sessionOf(ws), context, (remote, call) =>
			remote.memoryChange(
				{
					conversation: "c1",
					toolCall: "drop-1",
					origin: "agent",
					target: "memory",
					changes: [{ do: "add", text: "dropped" }],
				},
				call,
			),
		);
		await enteredP;
		await things.remove({ workspace: ws, thing }, context);
		await waitFor(
			() => storedRowsOf(server, context, thing),
			(rows) => rows.settings.length === 0 && rows.created.length === 0 && rows.changes.length === 0,
			"the removed settings thing's rows",
		);
		release();
		const answer = await pending;
		backend.setIntercept(undefined);
		assert.equal(answer.ok, false);
		assert.equal((answer as { reason: string }).reason, "not-found");
		assert.equal(backend.log.filter((entry) => entry === "drop:memory.change").length, 0);
		assert.deepEqual(backend.inner.profile("drop").memory.memory, []);
	});

	it("makes a queued change wait when the mode was tightened to manual while it waited", async () => {
		const ws = await place("queued-mode");
		const thing = await settings(ws, { backend: "hermes", profile: "queued", mode: "like-hermes" });
		const ed = await editorIn(ws);
		let entered!: () => void;
		const enteredP = new Promise<void>((resolve) => {
			entered = resolve;
		});
		let release!: () => void;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		let held = false;
		backend.reset();
		backend.setIntercept(async (op, run) => {
			if (op === "memory.change" && !held) {
				held = true;
				const result = await run();
				entered();
				await gate;
				return result;
			}
			return await run();
		});
		const session = sessionOf(ws);
		const first = workerCall(server, session, context, (remote, call) =>
			remote.memoryChange(
				{
					conversation: "c1",
					toolCall: "qm1",
					origin: "agent",
					target: "memory",
					changes: [{ do: "add", text: "first" }],
				},
				call,
			),
		);
		await enteredP;
		let dispatched!: () => void;
		const dispatchedP = new Promise<void>((resolve) => {
			dispatched = resolve;
		});
		const setter = asPrincipal(server, ed, context, async (call) => {
			const ref = await call.get(SettingsKind.contract, { workspace: ws, thing });
			try {
				const setting = ref.set!({ mode: "manual" }, call);
				dispatched();
				await setting;
			} finally {
				ref.release();
			}
		});
		await dispatchedP;
		const second = workerCall(server, session, context, (remote, call) =>
			remote.memoryChange(
				{
					conversation: "c1",
					toolCall: "qm2",
					origin: "agent",
					target: "memory",
					changes: [{ do: "add", text: "second" }],
				},
				call,
			),
		);
		release();
		const firstAnswer = await first;
		await setter;
		const secondAnswer = await second;
		backend.setIntercept(undefined);
		assert.equal((firstAnswer as { kind: string }).kind, "saved");
		assert.equal(secondAnswer.ok, true);
		assert.equal((secondAnswer as { kind: string }).kind, "waiting");
		assert.deepEqual(backend.inner.profile("queued").memory.memory, ["first"]);
		const rows = await changesOf(ws, thing, ed);
		assert.equal(rows.find((row) => row.key === `${session}/c1/qm2`)!.status, "waiting");
	});

	it("stops a queued change when the backend was turned off while it waited", async () => {
		const ws = await place("queued-off");
		const thing = await settings(ws, { backend: "hermes", profile: "queuedoff", mode: "like-hermes" });
		const ed = await editorIn(ws);
		let entered!: () => void;
		const enteredP = new Promise<void>((resolve) => {
			entered = resolve;
		});
		let release!: () => void;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		let held = false;
		backend.reset();
		backend.setIntercept(async (op, run) => {
			if (op === "memory.change" && !held) {
				held = true;
				const result = await run();
				entered();
				await gate;
				return result;
			}
			return await run();
		});
		const session = sessionOf(ws);
		const first = workerCall(server, session, context, (remote, call) =>
			remote.memoryChange(
				{
					conversation: "c1",
					toolCall: "qo1",
					origin: "agent",
					target: "memory",
					changes: [{ do: "add", text: "first" }],
				},
				call,
			),
		);
		await enteredP;
		let dispatched!: () => void;
		const dispatchedP = new Promise<void>((resolve) => {
			dispatched = resolve;
		});
		const setter = asPrincipal(server, ed, context, async (call) => {
			const ref = await call.get(SettingsKind.contract, { workspace: ws, thing });
			try {
				const setting = ref.set!({ backend: "off" }, call);
				dispatched();
				await setting;
			} finally {
				ref.release();
			}
		});
		await dispatchedP;
		const second = workerCall(server, session, context, (remote, call) =>
			remote.memoryChange(
				{
					conversation: "c1",
					toolCall: "qo2",
					origin: "agent",
					target: "memory",
					changes: [{ do: "add", text: "second" }],
				},
				call,
			),
		);
		release();
		const firstAnswer = await first;
		await setter;
		const secondAnswer = await second;
		backend.setIntercept(undefined);
		assert.equal((firstAnswer as { kind: string }).kind, "saved");
		assert.deepEqual(secondAnswer, {
			ok: false,
			reason: "unavailable",
			message: "Memory is not connected here: no profile is chosen or the backend is off.",
		});
		assert.deepEqual(backend.inner.profile("queuedoff").memory.memory, ["first"]);
		assert.equal(backend.log.filter((entry) => entry === "queuedoff:memory.change").length, 1);
	});

	it("stops using a cached connection once the backend is turned off", async () => {
		const ws = await place("cached-off");
		const thing = await settings(ws, { backend: "hermes", profile: "offcache", mode: "like-hermes" });
		const ed = await editorIn(ws);
		const session = sessionOf(ws);
		const offer = await workerCall(server, session, context, (remote, call) =>
			remote.offer({ conversation: "c1" }, call),
		);
		assert.equal((offer as { state: string }).state, "ready");
		await setMode(ws, thing, ed, "manual"); // still on
		await holdSettings(server, ed, ws, thing, context, async (ref, call) => {
			await ref.set!({ backend: "off" }, call);
		});
		backend.reset();
		const change = await workerCall(server, session, context, (remote, call) =>
			remote.memoryChange(
				{
					conversation: "c1",
					toolCall: "cached-1",
					origin: "agent",
					target: "memory",
					changes: [{ do: "add", text: "after off" }],
				},
				call,
			),
		);
		assert.equal(change.ok, false);
		assert.equal((change as { reason: string }).reason, "unavailable");
		const again = await workerCall(server, session, context, (remote, call) =>
			remote.offer({ conversation: "c1" }, call),
		);
		assert.equal((again as { state: string }).state, "off");
		assert.equal(backend.log.filter((entry) => entry === "offcache:memory.change").length, 0);
		assert.deepEqual(backend.inner.profile("offcache").memory.memory, []);
	});

	it("does not run an approval whose waiting row lost its claim", async () => {
		const ws = await place("claim-lost");
		const thing = await settings(ws, { backend: "hermes", profile: "claimlost" });
		const ed = await editorIn(ws);
		const waiting = (await workerCall(server, sessionOf(ws), context, (remote, call) =>
			remote.memoryChange(
				{
					conversation: "c1",
					toolCall: "cl-1",
					origin: "agent",
					target: "memory",
					changes: [{ do: "add", text: "claimed" }],
				},
				call,
			),
		)) as { id: string };
		let entered!: () => void;
		const enteredP = new Promise<void>((resolve) => {
			entered = resolve;
		});
		let release!: () => void;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		let held = false;
		backend.reset();
		backend.setIntercept(async (op, run) => {
			if (op === "memory.read" && !held) {
				held = true;
				const result = await run();
				entered();
				await gate;
				return result;
			}
			return await run();
		});
		const approving = assert.rejects(
			holdSettings(server, ed, ws, thing, context, async (ref, call) => {
				await ref.approve!({ id: waiting.id }, call);
			}),
			(error: unknown) =>
				error instanceof Error && (error.message.includes("not found") || FAILED(error, "forbidden")),
		);
		await enteredP;
		await things.remove({ workspace: ws, thing }, context);
		await waitFor(
			() => storedRowsOf(server, context, thing),
			(rows) => rows.settings.length === 0 && rows.changes.length === 0,
			"the removed settings thing's rows",
		);
		release();
		await approving;
		backend.setIntercept(undefined);
		assert.equal(backend.log.filter((entry) => entry === "claimlost:memory.change").length, 0);
		assert.deepEqual(backend.inner.profile("claimlost").memory.memory, []);
	});

	it("answers skillsOf for a listed profile when no main profile is chosen", async () => {
		const ws = await place("listed-no-main");
		const thing = await settings(ws, {
			backend: "hermes",
			profile: "",
			skills: { choose: "listed", listed: [{ profile: "listedprof", name: "chosen" }] },
		});
		seedSkill(backend.inner, "listedprof", {
			name: "chosen",
			content: skillContent("chosen", "A chosen skill."),
		});
		const ed = await editorIn(ws);
		const answer = await holdSettings(server, ed, ws, thing, context, async (ref, call) =>
			ref.skillsOf!({ profile: "listedprof" }, call),
		);
		assert.equal(answer.ok, true);
		assert.deepEqual(
			(answer as { skills: Array<{ name: string }> }).skills.map((skill) => skill.name),
			["chosen"],
		);
	});

	it("uses the reported conversation location, else the session's choices", async () => {
		const watch = <T>(value: T) => ({
			watch: async () => ({ value, stop: async () => undefined, closed: new Promise<never>(() => {}) }),
		});
		const works = async (
			reported: unknown[],
			choices: unknown[],
			own: unknown,
			main: string | null,
			conversation: string,
			device = "dev-1",
		) => {
			const root = {
				get: async (contract: unknown) => {
					if (contract === OneThing) return { thing: { value: device } };
					if (contract === ThingsList)
						return {
							list: watch({ rows: [{ thing: "agent-1", kind: AgentKind.name, hidden: false }] }),
							release: () => undefined,
						};
					if (contract === AgentKind.contract)
						return {
							conversations: watch({ rows: reported, moreAfter: false }),
							settings: watch({ rows: choices, moreAfter: false }),
							location: watch(own),
							main: watch(main),
							release: () => undefined,
						};
					throw new Error("unexpected contract");
				},
			};
			return await worksOnServerMachine(root as unknown as Ctx<PiRoamPrincipal>, "s1" as SessionId, conversation);
		};
		const here = { machine: "dev-1", folder: "/here" };
		const away = { machine: "other", folder: "/away" };
		// Reported other machine wins over choices on this machine.
		assert.equal(await works([{ conversation: "c1", location: away }], [], here, "1", "c1"), false);
		// Reported this machine wins over choices elsewhere.
		assert.equal(
			await works(
				[{ conversation: "c1", location: here }],
				[{ conversation: "1", location: away }],
				away,
				"1",
				"c1",
			),
			true,
		);
		// Not reported yet: the session's choices decide.
		assert.equal(await works([], [], here, "1", "1"), true);
		assert.equal(await works([], [{ conversation: "1", location: away }], here, "1", "1"), false);
	});

	it("lists profiles with the project's suggestion, answers skills and connections, and maps problems", async () => {
		const scratch = await mkdtemp(join(tmpdir(), "hermes-bridge-profiles-"));
		const projectDir = join(scratch, "project");
		await mkdir(projectDir, { recursive: true });
		const previous = process.env.HERMES_BRIDGE_HERMES;
		try {
			const table = [
				" Profile          Model                        Gateway      Alias        Distribution",
				" ───────────────    ───────────────────────────    ───────────    ───────────    ────────────────────",
				"  default         fake-model                   stopped      —            —",
				"  projprof        fake-model                   stopped      —            —",
				"  other           fake-model                   stopped      —            —",
				"",
			].join("\n");
			const q = (value: string) => JSON.stringify(value);
			const fake = join(scratch, "fake-hermes");
			await writeFile(
				fake,
				[
					"#!/bin/sh",
					'case "$*" in',
					'  "profile list")',
					"    cat <<'TABLE'",
					table.trimEnd(),
					"TABLE",
					"    ;;",
					'  "-p default project list") echo "No projects yet." ;;',
					'  "-p other project list") echo "No projects yet." ;;',
					'  "-p projprof project list") echo "* proj-a                 Project A  [1 folder(s)]" ;;',
					`  "-p projprof project show proj-a") printf 'proj-a  [p_123]\\n  name: Project A\\n  primary: %s\\n  folders:\\n    * %s\\n' ${q(projectDir)} ${q(projectDir)} ;;`,
					"  *) exit 4 ;;",
					"esac",
					"",
				].join("\n"),
			);
			await chmod(fake, 0o755);
			process.env.HERMES_BRIDGE_HERMES = fake;

			const projectWs = await things.makeWorkspace(
				{
					kind: Project.name,
					workspace: things.pi,
					name: "Proj",
					input: { folder: projectDir },
					by: { kind: "person", person: admin.person },
				},
				context,
			);
			const projectThing = await settings(projectWs, {});
			const projectEd = await editorIn(projectWs);
			const list = await holdSettings(server, projectEd, projectWs, projectThing, context, async (ref, call) =>
				ref.profiles!(call),
			);
			assert.deepEqual(list, {
				profiles: ["default", "projprof", "other"],
				suggested: ["projprof"],
				canConnect: true,
				problem: null,
			});

			// A place below the project uses the project's folder too.
			const child = await makePlace(things, context, projectWs, "proj-child");
			const childThing = await settings(child, {});
			const childEd = await editorIn(child);
			const nested = await holdSettings(server, childEd, child, childThing, context, async (ref, call) =>
				ref.profiles!(call),
			);
			assert.deepEqual((nested as { suggested: string[] }).suggested, ["projprof"]);

			// A place with no project above it gets no suggestion; Pi has none either.
			const plain = await place("no-project");
			const plainThing = await settings(plain, {});
			const plainEd = await editorIn(plain);
			const none = await holdSettings(server, plainEd, plain, plainThing, context, async (ref, call) =>
				ref.profiles!(call),
			);
			assert.deepEqual((none as { suggested: string[] }).suggested, []);
			const atPi = await holdSettings(
				server,
				admin,
				things.pi,
				(await things.placesIn(things.pi, context)).find((row) => row.kind === SettingsKind.name)!
					.thing as SettingsId,
				context,
				async (ref, call) => ref.profiles!(call),
			);
			assert.deepEqual((atPi as { suggested: string[] }).suggested, []);

			// skillsOf with the machine right reaches a profile this place does not use yet; off answers unavailable.
			await holdSettings(server, projectEd, projectWs, projectThing, context, async (ref, call) => {
				await ref.set!({ backend: "hermes", profile: "projmain" }, call);
			});
			const fresh = await holdSettings(server, projectEd, projectWs, projectThing, context, async (ref, call) =>
				ref.skillsOf!({ profile: "newprof" }, call),
			);
			assert.deepEqual(fresh, { ok: true, skills: [] });
			const offWs = await place("off-skills");
			const offThing = await settings(offWs, { backend: "off" });
			const offEd = await editorIn(offWs);
			const unavailable = await holdSettings(server, offEd, offWs, offThing, context, async (ref, call) =>
				ref.skillsOf!({ profile: "x" }, call),
			);
			assert.deepEqual(unavailable, {
				ok: false,
				reason: "unavailable",
				message: "Hermes is off here; no profile is connected.",
			});

			// connection(): used profiles and provider tools with allowed.
			const connWs = await place("connections");
			const connThing = await settings(connWs, {
				backend: "hermes",
				profile: "conn",
				skills: {
					choose: "listed",
					listed: [
						{ profile: "conn", name: "s" },
						{ profile: "extra", name: "t" },
					],
				},
			});
			const connEd = await editorIn(connWs);
			const connections = await holdSettings(server, connEd, connWs, connThing, context, async (ref, call) =>
				ref.connection!(call),
			);
			assert.deepEqual((connections as { profiles: unknown[] }).profiles, [
				{ profile: "conn", state: "ready", message: "" },
				{ profile: "extra", state: "ready", message: "" },
			]);
			const tools = (
				connections as {
					providerTools: Array<{ name: string; allowed: boolean; description: string; parameters: unknown }>;
				}
			).providerTools;
			const byName = Object.fromEntries(tools.map((tool) => [tool.name, tool.allowed]));
			assert.deepEqual(byName, {
				memory_remember: true,
				memory_recall: true,
				memory_update: true,
				memory_forget: true,
				memory_shared_remember: false,
			});
			for (const tool of tools) {
				assert.equal(typeof tool.description, "string");
				assert.ok(tool.parameters !== undefined);
			}

			// Problems: missing command, unreadable output, failed command.
			process.env.HERMES_BRIDGE_HERMES = join(scratch, "not-there");
			const missing = await holdSettings(server, projectEd, projectWs, projectThing, context, async (ref, call) =>
				ref.profiles!(call),
			);
			assert.deepEqual(missing, {
				profiles: [],
				suggested: [],
				canConnect: true,
				problem: "The hermes command was not found on the server's machine.",
			});
			const unreadableScript = join(scratch, "unreadable");
			await writeFile(unreadableScript, "#!/bin/sh\necho not a profile table\n");
			await chmod(unreadableScript, 0o755);
			process.env.HERMES_BRIDGE_HERMES = unreadableScript;
			const unreadable = await holdSettings(server, projectEd, projectWs, projectThing, context, async (ref, call) =>
				ref.profiles!(call),
			);
			assert.equal((unreadable as { problem: string }).problem, "The list of Hermes profiles could not be read.");
			const failingScript = join(scratch, "failing");
			await writeFile(failingScript, "#!/bin/sh\nexit 4\n");
			await chmod(failingScript, 0o755);
			process.env.HERMES_BRIDGE_HERMES = failingScript;
			const failed = await holdSettings(server, projectEd, projectWs, projectThing, context, async (ref, call) =>
				ref.profiles!(call),
			);
			assert.equal((failed as { problem: string }).problem, "Reading the Hermes profiles failed.");
		} finally {
			if (previous === undefined) delete process.env.HERMES_BRIDGE_HERMES;
			else process.env.HERMES_BRIDGE_HERMES = previous;
			await rm(scratch, { recursive: true, force: true });
		}
	});
});

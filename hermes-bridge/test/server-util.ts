// Shared helpers for the server tests (test/server*.test.ts): the in-memory backend installed behind the server's test
// switch (HERMES_BRIDGE_TEST_BACKEND=memory, globalThis[Symbol.for("hermes-bridge.test-backend")]) with a call log
// and a test-controlled intercept, plus ways to make places and settings things and to call the settings kind and the
// worker remote as a principal. The controlled backend keeps the same instance across a `server.restart`.

import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type {
	Context,
	Ctx,
	PersonId,
	PiRoamPrincipal,
	SessionId,
	Source,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { type Reference, sessionOf, until } from "@earendil-works/pi-roam/v1";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { makeWorkspace, OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	Place,
	TEST_PLACES,
	type TestServer,
	type TestThings,
	testServer,
	thingsStore,
} from "@earendil-works/pi-roam/v1/testing";
import {
	type Change,
	type CreatedEntry,
	HermesBridgeWorker,
	type SettingsId,
	SettingsKind,
} from "../plugin/contract.ts";
import type { Connection } from "../plugin/interface.ts";
import { HermesBridgeStore } from "../plugin/server/store.ts";
import { type MemoryBackend, memoryBackend } from "./memory-backend.ts";

// The server facet asks `hermes` for the profile list even with the test backend, and a plain test run has the person's
// PATH and HOME. Outside the sandbox these tests must never reach a real Hermes, so the command points nowhere.
if (!existsSync("/proof/hermes-src")) process.env.HERMES_BRIDGE_HERMES = "/nonexistent/hermes";

/** The plugin folder under test. */
export const ROOT = fileURLToPath(new URL("../plugin/", import.meta.url));
/** The global slot the test switch reads its in-memory backend from (plugin/server/backend.ts). */
export const TEST_BACKEND = Symbol.for("hermes-bridge.test-backend");
/** The test switch's environment variable. */
export const TEST_BACKEND_ENV = "HERMES_BRIDGE_TEST_BACKEND";
/** The maker of test data written as the server. */
export const BY = { kind: "system", as: "owner" } as const;

/** Something run by the test around one backend operation (may hold it, throw after it, or count it). */
export type Intercept = (op: string, run: () => Promise<unknown>) => Promise<unknown>;

/** The in-memory backend wrapped for tests: its state, a log of every backend operation, and one current intercept. */
export type ControlledBackend = {
	/** The backend installed for the server. */
	readonly backend: MemoryBackend;
	/** The raw in-memory backend (state reads and seeding). */
	readonly inner: MemoryBackend;
	/** Every backend operation, in order: `<profile>:<op>`. */
	readonly log: string[];
	/** Every profile opened, in order (a failed open is in `log` only by the operations that followed it). */
	readonly opens: string[];
	/** Runs `fn` around every operation while set. */
	setIntercept(fn: Intercept | undefined): void;
	/** Clears the log, opens and the intercept. */
	reset(): void;
};

function profileName(config: unknown): string {
	if (config !== null && typeof config === "object" && !Array.isArray(config)) {
		const profile = (config as { profile?: unknown }).profile;
		if (typeof profile === "string" && profile !== "") return profile;
	}
	return "default";
}

function controlledConnection(
	inner: Connection,
	profile: string,
	log: string[],
	intercept: () => Intercept | undefined,
): Connection {
	const call = <T>(op: string, run: () => Promise<T>): Promise<T> => {
		log.push(`${profile}:${op}`);
		const now = intercept();
		if (now === undefined) return run();
		return now(op, run) as Promise<T>;
	};
	return {
		close: () => inner.close(),
		memory: {
			read: () => call("memory.read", () => inner.memory.read()),
			change: (target, changes, origin) => call("memory.change", () => inner.memory.change(target, changes, origin)),
			recall: (query) => call("memory.recall", () => inner.memory.recall(query)),
			tools: () => call("memory.tools", () => inner.memory.tools()),
			call: (name, args, origin) => call("memory.call", () => inner.memory.call(name, args, origin)),
		},
		skills: {
			list: (options) => call("skills.list", () => inner.skills.list(options)),
			read: (name, file) =>
				call("skills.read", () => (file === undefined ? inner.skills.read(name) : inner.skills.read(name, file))),
			change: (changes, origin) => call("skills.change", () => inner.skills.change(changes, origin)),
			mark: (name, mark) => call("skills.mark", () => inner.skills.mark(name, mark)),
			maintain: (now) => call("skills.maintain", () => inner.skills.maintain(now)),
		},
		sessions: {
			search: (ask) => call("sessions.search", () => inner.sessions.search(ask)),
			record: (turn) => call("sessions.record", () => inner.sessions.record(turn)),
			forget: (conversation) => call("sessions.forget", () => inner.sessions.forget(conversation)),
		},
	};
}

/** Makes a controlled in-memory backend to install behind the server's test switch. */
export function controlledBackend(): ControlledBackend {
	const inner = memoryBackend();
	const log: string[] = [];
	const opens: string[] = [];
	let intercept: Intercept | undefined;
	const backend: MemoryBackend = {
		name: "memory",
		async open(at) {
			const opened = await inner.open(at);
			if (!opened.ok) return opened;
			const profile = profileName(at.config);
			opens.push(profile);
			return {
				ok: true,
				connection: controlledConnection(opened.connection, profile, log, () => intercept),
				info: opened.info,
			};
		},
		profile: (name) => inner.profile(name),
	};
	return {
		backend,
		inner,
		log,
		opens,
		setIntercept: (fn) => {
			intercept = fn;
		},
		reset: () => {
			log.length = 0;
			opens.length = 0;
			intercept = undefined;
		},
	};
}

/** Installs `backend` behind the test switch (call before starting the server). */
export function installBackend(backend: MemoryBackend): void {
	(globalThis as Record<symbol, unknown>)[TEST_BACKEND] = backend;
	process.env[TEST_BACKEND_ENV] = "memory";
}

/** Turns the test switch off (a server started after uses Hermes and `HERMES_BRIDGE_HERMES`). */
export function uninstallBackend(): void {
	delete (globalThis as Record<symbol, unknown>)[TEST_BACKEND];
	delete process.env[TEST_BACKEND_ENV];
}

/** Starts a test server with the plugin under test. */
export function startServer(ctx: Context): Promise<TestServer> {
	return testServer({ plugins: [ROOT, TEST_PLACES] }, ctx);
}

/** Polls `probe` until `done`; rejects after `ms`. */
export async function waitFor<T>(
	probe: () => T | Promise<T>,
	done: (value: T) => boolean,
	what = "state",
	ms = 20_000,
): Promise<T> {
	const started = Date.now();
	for (;;) {
		const value = await probe();
		if (done(value)) return value;
		if (Date.now() - started > ms) throw new Error(`waitFor: timed out waiting for ${what}`);
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
}

/** The things layer of `server`, as server code. */
export function thingsOf(server: TestServer, ctx: Context): Promise<TestThings> {
	return thingsStore(server.host, ctx);
}

/** Makes a plain place (the test plugin's workspace kind) under `parent`. */
export async function makePlace(
	things: TestThings,
	ctx: Context,
	parent: WorkspaceId,
	name: string,
): Promise<WorkspaceId> {
	return await things.makeWorkspace({ kind: Place.name, workspace: parent, name, input: {}, by: BY }, ctx);
}

/** Makes a settings thing in `workspace` with `input`, by `by`. */
export async function makeSettings(
	things: TestThings,
	ctx: Context,
	workspace: WorkspaceId,
	input: Record<string, unknown> = {},
	by: Source = BY,
): Promise<SettingsId> {
	// A thing of the settings kind: its id is the kind's.
	return (await things.make(
		{
			kind: SettingsKind.name,
			workspace,
			name: "Hermes",
			input,
			by,
		},
		ctx,
	)) as SettingsId;
}

/** Gives `person` `role` on `thing` in `workspace` (by the server). */
export async function roleOnThing(
	things: TestThings,
	ctx: Context,
	workspace: WorkspaceId,
	thing: SettingsId,
	person: PersonId,
	role: "viewer" | "participant" | "editor" = "editor",
): Promise<void> {
	await things.setRole(
		{
			workspace,
			thing,
			party: { kind: "person", person },
			role,
			source: BY,
			by: BY,
		},
		ctx,
	);
}

/** This device's machine thing id. */
export async function deviceOf(server: TestServer, ctx: Context): Promise<string> {
	return await server.host.root(async (root) => {
		const one = await root.get(OneThing, { kind: ThisDevice.name });
		try {
			return await until(one.thing, (value) => typeof value === "string" && value !== "", root);
		} finally {
			one.release();
		}
	}, ctx);
}

/** Makes a real session right below Pi as `maker` with `input` (as testHarness does). */
export async function makeSession(
	server: TestServer,
	ctx: Context,
	ownerPerson: PersonId,
	name: string,
	input: Record<string, unknown> = { model: null, location: null },
	parent?: WorkspaceId,
): Promise<{ workspace: WorkspaceId; session: SessionId }> {
	return await server.host.root(async (root) => {
		const things = await root.get(Things, {});
		const pi = await things.pi({}, root);
		const made = await makeWorkspace(
			things,
			SessionWorkspace,
			{
				workspace: parent ?? pi,
				name,
				input: input as never,
				by: { kind: "person", person: ownerPerson },
			},
			root,
		);
		return { workspace: made.workspace, session: sessionOf(made.workspace) };
	}, ctx);
}

/** Runs `fn` as `principal` (a root of the server host). */
export function asPrincipal<T>(
	server: TestServer,
	principal: PiRoamPrincipal,
	ctx: Context,
	fn: (call: Ctx<PiRoamPrincipal>) => Promise<T>,
): Promise<T> {
	return server.host.root(fn, ctx, { principal });
}

/** Holds settings thing `thing` at `workspace` as `principal` and runs `fn` with its reference. */
export async function holdSettings<T>(
	server: TestServer,
	principal: PiRoamPrincipal,
	workspace: WorkspaceId,
	thing: SettingsId,
	ctx: Context,
	fn: (ref: Reference<typeof SettingsKind.contract>, call: Ctx<PiRoamPrincipal>) => Promise<T>,
): Promise<T> {
	return await asPrincipal(server, principal, ctx, async (call) => {
		const ref = await call.get(SettingsKind.contract, { workspace, thing });
		try {
			return await fn(ref, call);
		} finally {
			ref.release();
		}
	});
}

/** Calls the worker remote as session `session`'s worker. */
export async function workerCall<T>(
	server: TestServer,
	session: SessionId,
	ctx: Context,
	fn: (remote: Reference<typeof HermesBridgeWorker>, call: Ctx<PiRoamPrincipal>) => Promise<T>,
): Promise<T> {
	const principal: PiRoamPrincipal = { kind: "worker", session };
	return await asPrincipal(server, principal, ctx, async (call) => {
		const remote = await call.get(HermesBridgeWorker, {});
		try {
			return await fn(remote, call);
		} finally {
			remote.release();
		}
	});
}

/** A settings thing's rows as the server reads them: its stored settings fields (none: defaults), created names and changes. */
export type StoredThing = {
	readonly settings: readonly unknown[];
	readonly created: readonly CreatedEntry[];
	readonly changes: readonly Change[];
};

/** Reads a settings thing's rows directly from the plugin's tables, as the server (for checks after a delete). */
export async function storedRowsOf(server: TestServer, ctx: Context, thing: string): Promise<StoredThing> {
	return await server.host.root(async (call) => {
		const store = await call.get(HermesBridgeStore, {});
		try {
			const settings = await store.settings.ofThing.page({ thing: thing as SettingsId }, 10, call);
			const created = await store.created.ofThing.page({ thing: thing as SettingsId }, 1000, call);
			const changes = await store.changes.ofThing.page({ thing: thing as SettingsId }, 10_000, call);
			return {
				settings: settings.items as readonly unknown[],
				created: created.items as readonly CreatedEntry[],
				changes: changes.items as readonly Change[],
			};
		} finally {
			store.release();
		}
	}, ctx);
}

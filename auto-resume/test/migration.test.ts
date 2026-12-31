// Stored rows of the installed version (923b818) still load, and old code still opens a store where the new version
// wrote rows beside its own kinds table.

import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import {
	bool,
	BACKGROUND_CONTEXT as context,
	createHost,
	defineFacet,
	EpochMs,
	type Facet,
	int,
	method,
	nul,
	obj,
	openStore,
	type PiRoamPrincipal,
	plugin,
	Server,
	SessionId,
	sqliteBackend,
	str,
	unknown,
	until,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { callerKey, OneThing, openNodeSqliteDatabase, Things, thingServer } from "@earendil-works/pi-roam/v1/server";
import { ids, owner, testServer, thingsStore, within } from "@earendil-works/pi-roam/v1/testing";
import { AutoResumeSettings, AutoResumeSettingsV2 } from "../plugin/contract.ts";
import { autoResumePlugin } from "../plugin/plugin.ts";
import { PausedKinds, PausedV1 } from "../plugin/store.ts";
import { makePluginRepo } from "./fixture.ts";

const testPlugin = plugin("local.auto-resume-migration-test");

/** The paused table exactly as 923b818 declared it, written out here so a shape change cannot go unnoticed. */
const OldPausedV1 = autoResumePlugin.table("paused", {
	version: 1,
	columns: {
		session: SessionId,
		conversation: str<ConversationKey>(),
		task: int(),
		first: int(),
		provider: str(),
		model: str(),
		failedAt: EpochMs,
		resetAt: EpochMs,
		sendAt: EpochMs,
		nextAt: EpochMs,
		seenClosed: bool(),
		attempts: int(),
		throws: int(),
		state: str(),
	},
	key: ["session", "conversation"],
	indexes: { by_state: ["state", "session", "conversation"] },
});

// The old and new facets serve the same local contract name, so both use the same SQL table, as the old and new
// versions of auto-resume's store do.
const TestStore = testPlugin.local("store", {
	version: 1,
	params: {},
	members: {
		put: method(obj({ row: unknown() }), nul()),
		putKind: method(
			obj({ session: SessionId, conversation: str<ConversationKey>(), task: unknown(), kind: unknown() }),
			nul(),
		),
		get: method(obj({ session: SessionId, conversation: str<ConversationKey>() }), unknown()),
		delete: method(obj({ session: SessionId, conversation: str<ConversationKey>() }), nul()),
	},
});

const oldFacet = defineFacet((host) => {
	host.serve(TestStore, (_params, self) => {
		const rows = self.table(OldPausedV1);
		return {
			put: ({ row }, ctx) =>
				self.tx(async (tx) => {
					tx.put(rows, row as never);
					return null;
				}, ctx),
			// The old code has no kinds table; this method only exists so the shared test contract is complete.
			putKind: async () => null,
			get: ({ session, conversation }, ctx) =>
				self.tx(async (tx) => (await tx.get(rows, { session, conversation })) ?? null, ctx),
			delete: ({ session, conversation }, ctx) =>
				self.tx(async (tx) => {
					tx.delete(rows, { session, conversation });
					return null;
				}, ctx),
		};
	});
});

const newFacet = defineFacet((host) => {
	host.serve(TestStore, (_params, self) => {
		const rows = self.table(PausedV1);
		const kinds = self.table(PausedKinds);
		return {
			put: ({ row }, ctx) =>
				self.tx(async (tx) => {
					tx.put(rows, row as never);
					return null;
				}, ctx),
			putKind: ({ session, conversation, task, kind }, ctx) =>
				self.tx(async (tx) => {
					tx.put(kinds, { session, conversation, task, kind } as never);
					return null;
				}, ctx),
			get: ({ session, conversation }, ctx) =>
				self.tx(async (tx) => (await tx.get(rows, { session, conversation })) ?? null, ctx),
			delete: ({ session, conversation }, ctx) =>
				self.tx(async (tx) => {
					tx.delete(rows, { session, conversation });
					return null;
				}, ctx),
		};
	});
});

async function on(
	path: string,
	facet: Facet<PiRoamPrincipal>,
	work: (host: ReturnType<typeof createHost<PiRoamPrincipal>>) => Promise<void>,
): Promise<void> {
	const store = await openStore(sqliteBackend(await openNodeSqliteDatabase(path)), context);
	const host = createHost<PiRoamPrincipal>({
		address: Server(),
		principal: { kind: "server" },
		principalKey: callerKey,
		store,
		onError: (error) => assert.fail(JSON.stringify(error)),
	});
	try {
		await host.load([{ name: "migration-test", facet }], context);
		await work(host);
	} finally {
		await host.close(context);
		await store.close(context);
	}
}

// The previous shipped version's stored definitions as a small server facet: the store object of the same name and
// version 1 owning the setting document, and the setting kind held at AutoResumeSettingsV2 (the version before the
// reserve). Nothing else of the old plugin is needed to open a store the new one wrote.
const OldStoreLocal = autoResumePlugin.local("store", {
	version: 1,
	params: {},
	members: {
		on: bool(),
		set: method(obj({ on: bool() })),
	},
});

const OldSettingDoc = autoResumePlugin.document("setting", {
	schema: obj({ on: bool() }),
	version: 1,
	initial: () => ({ on: true }),
	persist: true,
	checkpointWhen: () => true,
});

const oldAutoResumeFacet = defineFacet((host) => {
	host.serve(OldStoreLocal, (_params, self) => {
		const kept = self.document(OldSettingDoc);
		return {
			on: self.derive([kept], ([{ on }]) => on),
			set: async ({ on }, ctx) => {
				await kept.change((draft) => {
					draft.on = on;
				}, ctx);
				return null;
			},
		};
	});
	thingServer(host, AutoResumeSettingsV2, {
		implement: ({ self }) => {
			const store = self.get(OldStoreLocal, {});
			return {
				on: () => store.on,
				set: async ({ on }, ctx) => {
					await store.set({ on }, ctx);
					return null;
				},
				check: async () => ({ providers: [], other: [] }),
			};
		},
		making: async () => {},
	});
});

let path: string;

beforeEach(async () => {
	path = join(await mkdtemp(join(tmpdir(), "auto-resume-migration-")), "store.db");
});

afterEach(async () => {
	await rm(join(path, ".."), { recursive: true, force: true });
});

const SESSION = "session-1" as SessionId;
const CONVERSATION = "1" as ConversationKey;
const row = (state: string) => ({
	session: SESSION,
	conversation: CONVERSATION,
	task: 7,
	first: 1,
	provider: "provider-1",
	model: "model-1",
	failedAt: 1_800_000_000_000,
	resetAt: 0,
	sendAt: 1_800_000_005_000,
	nextAt: 1_800_000_000_000,
	seenClosed: false,
	attempts: 0,
	throws: 0,
	state,
});

it("loads rows written by the old version, and the old version opens rows and kinds written by the new one", async () => {
	await on(path, oldFacet, async (host) => {
		const old = { row: row("waiting") };
		await host.root(async (ctx) => (await ctx.get(TestStore, {})).put(old as never, ctx), context);
	});
	await on(path, newFacet, async (host) => {
		const loaded = await host.root(
			async (ctx) => (await ctx.get(TestStore, {})).get({ session: SESSION, conversation: CONVERSATION }, ctx),
			context,
		);
		assert.ok(loaded !== null, "the row from the old version is readable");
		assert.equal((loaded as { state?: unknown }).state, "waiting");
		const next = { row: row("sent") };
		await host.root(async (ctx) => {
			const store = await ctx.get(TestStore, {});
			await store.put(next as never, ctx);
			await store.putKind({ session: SESSION, conversation: CONVERSATION, task: 7, kind: "connection" }, ctx);
		}, context);
	});
	await on(path, oldFacet, async (host) => {
		const loaded = await host.root(
			async (ctx) => (await ctx.get(TestStore, {})).get({ session: SESSION, conversation: CONVERSATION }, ctx),
			context,
		);
		assert.ok(loaded !== null, "the old code still opens the store with the kinds table");
		assert.equal((loaded as { state?: unknown }).state, "sent");
		await host.root(async (ctx) => {
			const store = await ctx.get(TestStore, {});
			await store.put({ row: row("waiting") } as never, ctx);
			await store.delete({ session: SESSION, conversation: CONVERSATION }, ctx);
		}, context);
	});
});

it("the previous shipped version starts on a store the new one wrote, settings included, and new-to-old-to-new works", async () => {
	const repo = await makePluginRepo(["auto-resume"]);
	const folder = await mkdtemp(join(tmpdir(), "auto-resume-rollback-"));
	try {
		// 1. The new plugin writes its setting and reserve into a fresh store.
		const t1 = await testServer({ plugins: [repo] }, context);
		let dataDir: string;
		let thing: Awaited<ReturnType<typeof settingOf>>["thing"];
		let pi: Awaited<ReturnType<typeof settingOf>>["pi"];
		let ops: string;
		try {
			dataDir = t1.dataDir;
			const person1 = await owner(t1, context);
			const found = await settingOf(t1);
			thing = found.thing;
			pi = found.pi;
			const store = await thingsStore(t1.host, context);
			await mkdir(join(folder, "Ops"), { recursive: true });
			ops = await store.makeWorkspace(
				{
					kind: Project.name,
					workspace: store.pi,
					name: "Ops",
					input: { folder: ids.folder(join(folder, "Ops")) },
					by: { kind: "person", person: person1.person },
				},
				context,
			);
			const client = await t1.client(person1, context);
			await client.root(async (ctx) => {
				const ref = await ctx.get(AutoResumeSettings.contract, { workspace: pi, thing });
				const edit = withTicks(ref, "edit");
				assert.ok(edit !== undefined);
				await edit.setReserve({ percent: 20 }, ctx);
				await edit.setOperational({ workspace: ops as never, on: true }, ctx);
				await edit.set({ on: false }, ctx);
			}, context);
			assert.deepEqual(t1.errors, []);
		} finally {
			await t1.stop(context);
		}

		// 2. The previous shipped version starts on that store: it reads the setting the new one wrote and writes it.
		const t2 = await testServer(
			{ dataDir, plugins: [], facets: [{ name: "old-auto-resume", facet: oldAutoResumeFacet }] },
			context,
		);
		try {
			const person2 = await owner(t2, context);
			const client = await t2.client(person2, context);
			const read = await client.root(async (ctx) => {
				const ref = await ctx.get(AutoResumeSettingsV2.contract, { workspace: pi, thing });
				const tick = withTicks(ref, "read");
				assert.ok(tick !== undefined, "the old version reads the setting");
				const on = await until(
					(tick as { on: unknown }).on as never,
					(value: unknown) => typeof value === "boolean",
					within("the old version's setting", ctx),
				);
				return on;
			}, context);
			assert.equal(read, false, "the old version reads the switch the new one left");
			await client.root(async (ctx) => {
				const ref = await ctx.get(AutoResumeSettingsV2.contract, { workspace: pi, thing });
				const edit = withTicks(ref, "edit");
				assert.ok(edit !== undefined, "the old version edits the setting");
				await edit.set({ on: true }, ctx);
			}, context);
			assert.deepEqual(t2.errors, []);
		} finally {
			await t2.stop(context);
		}

		// 3. The new plugin starts again: the old version's write shows, and the reserve and marks survived.
		const t3 = await testServer({ dataDir, plugins: [repo] }, context);
		try {
			const person3 = await owner(t3, context);
			const client = await t3.client(person3, context);
			const state = await client.root(async (ctx) => {
				const ref = await ctx.get(AutoResumeSettings.contract, { workspace: pi, thing });
				const tick = withTicks(ref, "read");
				assert.ok(tick !== undefined);
				const on = await until(tick.on as never, (value: unknown) => typeof value === "boolean", within("on", ctx));
				const reserve = await until(
					tick.reserve as never,
					(value: unknown) => typeof value === "number",
					within("reserve", ctx),
				);
				const operational = await until(
					tick.operational as never,
					(value: unknown) => Array.isArray(value),
					within("operational", ctx),
				);
				return { on, reserve, operational };
			}, context);
			assert.equal(state.on, true, "the new version reads what the old one wrote");
			assert.equal(state.reserve, 20, "the reserve survived the old version");
			assert.deepEqual(state.operational, [ops], "the marked place survived the old version");
			// The cycle keeps working: the new version writes again and reads it back.
			await client.root(async (ctx) => {
				const ref = await ctx.get(AutoResumeSettings.contract, { workspace: pi, thing });
				const edit = withTicks(ref, "edit");
				assert.ok(edit !== undefined);
				await edit.set({ on: false }, ctx);
				await edit.setReserve({ percent: 10 }, ctx);
			}, context);
			const after = await client.root(async (ctx) => {
				const ref = await ctx.get(AutoResumeSettings.contract, { workspace: pi, thing });
				const tick = withTicks(ref, "read");
				assert.ok(tick !== undefined);
				const on = await until(tick.on as never, (value: unknown) => typeof value === "boolean", within("on", ctx));
				const reserve = await until(
					tick.reserve as never,
					(value: unknown) => typeof value === "number",
					within("reserve", ctx),
				);
				return { on, reserve };
			}, context);
			assert.deepEqual(after, { on: false, reserve: 10 });
			assert.deepEqual(t3.errors, []);
		} finally {
			await t3.close(context);
		}
	} finally {
		await rm(repo, { recursive: true, force: true });
		await rm(folder, { recursive: true, force: true });
	}
});

/** The seeded Auto-resume setting thing and Pi's workspace on server `t`. */
async function settingOf(t: Awaited<ReturnType<typeof testServer>>) {
	return t.host.root(async (ctx) => {
		const one = await ctx.get(OneThing, { kind: AutoResumeSettings.name as never });
		const thing = await until(one.thing, (value) => value !== "", within("the setting", ctx));
		const pi = await (await ctx.get(Things, {})).pi({}, ctx);
		return { thing: thing as never, pi };
	}, context);
}

// Stored rows of the installed version (923b818) still load, and old code still opens a store where the new version
// wrote rows beside its own kinds table.

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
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
} from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { callerKey, openNodeSqliteDatabase } from "@earendil-works/pi-roam/v1/server";
import { autoResumePlugin } from "../plugin/plugin.ts";
import { PausedKinds, PausedV1 } from "../plugin/store.ts";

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

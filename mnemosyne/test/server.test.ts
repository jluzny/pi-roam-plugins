// The Hermes memory thing and its contracts on a real server: the seeded thing at Pi, a person's settings, the profile
// list (people only), and the bridge contract (a session's worker only). Throwaway Hermes home with invented profiles.

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, type ThingId, until, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import {
	owner,
	type PagePerson,
	TEST_MODEL_PROVIDER,
	type TestServer,
	type TestThings,
	testServer,
	thingsStore,
} from "@earendil-works/pi-roam/v1/testing";
import { stopActiveBridge } from "../plugin/bridge.ts";
import { HermesMemoryBridge, HermesMemoryKind, HermesProfiles } from "../plugin/contract.ts";
import { findHermesPython, type HermesFixture, makeHermesHome } from "./fixture.ts";

const ROOT = fileURLToPath(new URL("../plugin/", import.meta.url));
const KIND = HermesMemoryKind.name;
const python = findHermesPython();

describe(
	"the Hermes memory kind on the server",
	{ skip: python === undefined ? "Hermes not installed" : false },
	() => {
		let fixture: HermesFixture;
		let t: TestServer;
		let me: PagePerson;
		let things: TestThings;
		let pi: WorkspaceId;
		let seed: ThingId;
		const saved = new Map<string, string | undefined>();

		before(async () => {
			fixture = makeHermesHome(python!);
			saved.set("PI_MNEMOSYNE_HERMES_HOME", process.env.PI_MNEMOSYNE_HERMES_HOME);
			saved.set("PI_MNEMOSYNE_PYTHON", process.env.PI_MNEMOSYNE_PYTHON);
			process.env.PI_MNEMOSYNE_HERMES_HOME = fixture.dir;
			delete process.env.PI_MNEMOSYNE_PYTHON;
			t = await testServer({ plugins: [ROOT, TEST_MODEL_PROVIDER] }, context);
			me = await owner(t, context);
			things = await thingsStore(t.host, context);
			pi = things.pi;
			const rows = await things.placesIn(pi, context);
			const found = rows.find((row) => row.kind === KIND);
			assert.ok(found !== undefined, "the seeded Hermes memory thing lives at Pi");
			seed = found.thing;
		});

		after(async () => {
			stopActiveBridge();
			await t?.close(context);
			for (const [key, value] of saved) {
				if (value === undefined) delete process.env[key];
				else process.env[key] = value;
			}
			fixture?.close();
		});

		it("seeds one fixed Hermes memory thing at Pi, with no profile chosen, raw rows off and saving off", async () => {
			const place = await things.placeOf(seed, context);
			assert.equal(place?.workspace, pi);
			assert.equal(place?.name, "Hermes memory");
			const client = await t.client(me, context);
			try {
				const value = await client.root(async (c) => {
					const ref = await c.get(HermesMemoryKind.contract, { workspace: pi, thing: seed });
					const profile = await until(ref.profile!, (v) => v !== undefined, c);
					const includeRaw = await until(ref.includeRaw!, (v) => v !== undefined, c);
					const allowSaving = await until(ref.allowSaving!, (v) => v !== undefined, c);
					return { profile, includeRaw, allowSaving };
				}, context);
				assert.deepEqual(value, { profile: "", includeRaw: false, allowSaving: false });
			} finally {
				await client.close(context);
			}
		});

		it("a person picks a profile and switches raw rows on, one field at a time; a bad name is refused", async () => {
			const client = await t.client(me, context);
			try {
				const afterProfile = await client.root(async (c) => {
					const ref = await c.get(HermesMemoryKind.contract, { workspace: pi, thing: seed });
					await ref.set!({ profile: "alpha" }, c);
					return await until(ref.profile!, (v) => v === "alpha", c);
				}, context);
				assert.equal(afterProfile, "alpha");
				const afterBoth = await client.root(async (c) => {
					const ref = await c.get(HermesMemoryKind.contract, { workspace: pi, thing: seed });
					await ref.set!({ includeRaw: true, allowSaving: true }, c);
					const profile = await until(ref.profile!, (v) => v === "alpha", c);
					const includeRaw = await until(ref.includeRaw!, (v) => v === true, c);
					const allowSaving = await until(ref.allowSaving!, (v) => v === true, c);
					return { profile, includeRaw, allowSaving };
				}, context);
				assert.deepEqual(afterBoth, { profile: "alpha", includeRaw: true, allowSaving: true });
				await assert.rejects(
					client.root(async (c) => {
						const ref = await c.get(HermesMemoryKind.contract, { workspace: pi, thing: seed });
						await ref.set!({ profile: "../etc/passwd" as never }, c);
					}, context),
				);
				// Back to a clean state for later tests.
				await client.root(async (c) => {
					const ref = await c.get(HermesMemoryKind.contract, { workspace: pi, thing: seed });
					await ref.set!({ profile: "", includeRaw: false, allowSaving: false }, c);
				}, context);
			} finally {
				await client.close(context);
			}
		});

		it("lists the Hermes profiles that exist for people only", async () => {
			const client = await t.client(me, context);
			try {
				const listed = await client.root(async (c) => {
					const ref = await c.get(HermesProfiles, {});
					const profiles = await until(ref.profiles!, (v) => v !== undefined, c);
					const problem = await until(ref.problem!, (v) => v !== undefined, c);
					return { profiles, problem };
				}, context);
				assert.deepEqual(listed, { profiles: ["alpha", "beta", "noisy"], problem: null });
			} finally {
				await client.close(context);
			}
			// The server itself (not a person) is refused: the list is people's.
			await assert.rejects(
				t.host.root(async (c) => {
					await c.get(HermesProfiles, {});
				}, context),
			);
		});

		it("serves the bridge contract to a session's worker only, never to a person", async () => {
			const client = await t.client(me, context);
			try {
				await assert.rejects(
					client.root(async (c) => {
						await c.get(HermesMemoryBridge, {});
					}, context),
				);
			} finally {
				await client.close(context);
			}
		});
	},
);

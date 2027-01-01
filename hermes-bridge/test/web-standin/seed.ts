// Seeding the stand-in server for the settings page's full-page test and demo: server code
// that fills one settings thing's stand-in state (fixture, created names, settings, change log) on a test server.

import { BACKGROUND_CONTEXT as context, type KindName, until } from "@earendil-works/pi-roam/v1";
import { OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import { type TestServer, within } from "@earendil-works/pi-roam/v1/testing";
import type { Change, SomeSettings } from "../../plugin/contract.ts";
import { initialStandinState, type StandinFixture, StandinStore } from "./store.ts";

/** What the settings kind's seeded thing is called, as a kind name. */
const SETTINGS_KIND = "hermes-bridge.settings" as KindName;

/** What to fill the settings thing's stand-in state with, in the order it is applied. */
export type StandinSeed = {
	readonly fixture?: Partial<StandinFixture>;
	readonly created?: readonly { readonly profile: string; readonly name: string }[];
	readonly settings?: SomeSettings;
	/** Changes to add to the log, oldest first (the log answers newest first). */
	readonly changes?: readonly Change[];
};

/** Fills the settings thing's stand-in state; answers the settings thing and Pi. */
export async function seedStandin(
	server: Pick<TestServer, "host">,
	seed: StandinSeed = {},
): Promise<{ readonly pi: string; readonly thing: string }> {
	return server.host.root(async (ctx) => {
		const one = await ctx.get(OneThing, { kind: SETTINGS_KIND });
		const thing = await until(one.thing, (id) => id !== "", within("the seeded settings thing", ctx));
		const pi = await (await ctx.get(Things, {})).pi({}, ctx);
		const store = await ctx.get(StandinStore, {});
		const current = (await store.values.get(thing, ctx)) ?? initialStandinState();
		if (seed.fixture !== undefined)
			await store.configure({ thing, fixture: { ...current.fixture, ...seed.fixture } }, ctx);
		for (const entry of seed.created ?? []) await store.addCreated({ thing, ...entry }, ctx);
		if (seed.settings !== undefined) await store.set({ thing, given: seed.settings }, ctx);
		for (const change of seed.changes ?? []) await store.addChange({ thing, change }, ctx);
		return { pi, thing };
	}, context);
}

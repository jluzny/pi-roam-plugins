// Server-side help for the settings page's component tests: the test process' side of the
// page's calls (a `<name>.node.ts` module of the component test). Each function runs on the case's own test server
// against the stand-in store (store.ts), as server code.

import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/pi-roam/v1";
import { caseServer, owner, type TestServer, testModelProvider, thingsStore } from "@earendil-works/pi-roam/v1/testing";
import type { Change, SomeSettings } from "../../plugin/contract.ts";
import { initialStandinState, type StandinFixture, StandinStore } from "./store.ts";

/** The settings kind's name, as the seeded thing's row carries it. */
const KIND = "hermes-bridge.settings";

/** The seeded settings thing in Pi, once the things layer has made it. */
async function seeded(server: TestServer, ctx: Context): Promise<{ readonly pi: string; readonly thing: string }> {
	const things = await thingsStore(server.host, ctx);
	for (;;) {
		const rows = await things.placesIn(things.pi, ctx);
		const found = rows.find((row) => row.kind === KIND);
		if (found !== undefined) return { pi: things.pi, thing: found.thing };
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
}

/** Replaces the fields of `fixture` the stand-in answers `profiles()`, `skillsOf()` and `connection()` from. */
export async function configure(fixture: Partial<StandinFixture>): Promise<void> {
	const server = caseServer();
	await server.host.root(async (ctx) => {
		const { thing } = await seeded(server, ctx);
		const store = await ctx.get(StandinStore, {});
		const current = (await store.values.get(thing, ctx)) ?? initialStandinState();
		await store.configure({ thing, fixture: { ...current.fixture, ...fixture } }, ctx);
	}, BACKGROUND_CONTEXT);
}

/** Prepends `change` to the settings thing's change log. */
export async function addChange(change: Change): Promise<void> {
	const server = caseServer();
	await server.host.root(async (ctx) => {
		const { thing } = await seeded(server, ctx);
		await (await ctx.get(StandinStore, {})).addChange({ thing, change }, ctx);
	}, BACKGROUND_CONTEXT);
}

/** Adds a name that joined the skill choice by creation. */
export async function addCreated(entry: { readonly profile: string; readonly name: string }): Promise<void> {
	const server = caseServer();
	await server.host.root(async (ctx) => {
		const { thing } = await seeded(server, ctx);
		await (await ctx.get(StandinStore, {})).addCreated({ thing, ...entry }, ctx);
	}, BACKGROUND_CONTEXT);
}

/** Applies `given`'s fields to the settings thing, as the page's `set` does. */
export async function setSettings(given: SomeSettings): Promise<void> {
	const server = caseServer();
	await server.host.root(async (ctx) => {
		const { thing } = await seeded(server, ctx);
		await (await ctx.get(StandinStore, {})).set({ thing, given }, ctx);
	}, BACKGROUND_CONTEXT);
}

/** Makes a test model provider in Pi, so the review model picker offers its models (`faux-1`, `faux-thinking`). */
export async function addModelProvider(): Promise<void> {
	const server = caseServer();
	const pi = (await thingsStore(server.host, BACKGROUND_CONTEXT)).pi;
	await testModelProvider(server, { workspace: pi, by: await owner(server, BACKGROUND_CONTEXT) }, BACKGROUND_CONTEXT);
}

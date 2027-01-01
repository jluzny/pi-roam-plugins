// The Node side of the waiting notice's page test (`test/component/notice-page.test.tsx`): the case's own test server, with the
// plugin's real server facet, makes a change wait and reads the person's Inbox (a `.node.ts` module runs in the test's
// process, on the case's server).

import {
	BACKGROUND_CONTEXT,
	type Ctx,
	type PiRoamPrincipal,
	Request,
	RequestInbox,
	sessionOf,
	until,
} from "@earendil-works/pi-roam/v1";
import { RequestOutcomeOf } from "@earendil-works/pi-roam/v1/server";
import { caseServer, type TestServer, thingsStore } from "@earendil-works/pi-roam/v1/testing";
import { HermesBridgeWorker, type SettingsId, SettingsKind, type SomeSettings } from "../../plugin/contract.ts";

/** The settings kind's name, as its thing's row carries it. */
const KIND = "hermes-bridge.settings";

/** The seeded settings thing in Pi, once the things layer has made it. */
export async function seededThing(): Promise<string> {
	const server = caseServer();
	return await server.host.root(async (ctx) => {
		const things = await thingsStore(server.host, ctx);
		for (;;) {
			const rows = await things.placesIn(things.pi, ctx);
			const found = rows.find((row) => row.kind === KIND);
			if (found !== undefined) return found.thing;
			await new Promise((resolve) => setTimeout(resolve, 20));
		}
	}, BACKGROUND_CONTEXT);
}

/** Runs `fn` as `principal` on the case's test server. */
async function as<T>(principal: PiRoamPrincipal, fn: (call: Ctx<PiRoamPrincipal>) => Promise<T>): Promise<T> {
	const server: TestServer = caseServer();
	return await server.host.root(fn, BACKGROUND_CONTEXT, { principal });
}

/**
 * A memory change from a session working at `workspace`: in Ask first it waits for the approvers' approval, and the
 * server raises the place's waiting notice for it. Answers the change's id.
 */
export async function waitingChange(workspace: string, toolCall: string, text: string): Promise<string> {
	return await as({ kind: "worker", session: sessionOf(workspace as never) }, async (call) => {
		const remote = await call.get(HermesBridgeWorker, {});
		try {
			const answer = await remote.memoryChange(
				{ conversation: "c1", toolCall, origin: "agent", target: "memory", changes: [{ do: "add", text }] },
				call,
			);
			if (!answer.ok || answer.kind !== "waiting") throw new Error("the change did not wait");
			return answer.id;
		} finally {
			remote.release();
		}
	});
}

/** Sets `settings` on the place's settings thing, as server code (the machine right is the server's). */
export async function configure(workspace: string, thing: string, settings: SomeSettings): Promise<void> {
	const server = caseServer();
	await server.host.root(async (call) => {
		const ref = await call.get(SettingsKind.contract, { workspace: workspace as never, thing: thing as SettingsId });
		try {
			await ref.set!(settings, call);
		} finally {
			ref.release();
		}
	}, BACKGROUND_CONTEXT);
}

/** The notice requests open in `person`'s Inbox, as the Inbox reads them. */
export async function noticesOf(
	person: string,
	name: string,
): Promise<readonly { readonly request: string; readonly type: string }[]> {
	return await as({ kind: "person", person: person as never, name }, async (call) => {
		const inbox = await call.get(RequestInbox, {});
		try {
			const page = await inbox.actionablePage({ limit: 50 }, call);
			return page.rows.map((row) => ({ request: row.request, type: row.type }));
		} finally {
			inbox.release();
		}
	});
}

/** What a person's page does when the server names the notice to close: answers `request` as that person. */
export async function answerAs(person: string, name: string, request: string): Promise<void> {
	await as({ kind: "person", person: person as never, name }, async (call) => {
		const ref = await call.get(Request, { request: request as never });
		try {
			await ref.answer!({ answer: {} }, call);
		} finally {
			ref.release();
		}
	});
}

/** How notice `request` stands now: `open`, `resolved`, `declined`, `expired`, `closed` or `gone`. */
export async function outcomeOf(request: string): Promise<string> {
	const server = caseServer();
	return await server.host.root(async (ctx) => {
		const { outcome } = await ctx.get(RequestOutcomeOf, { request: request as never });
		const state = await until(outcome, (value) => value !== undefined, ctx);
		return (state as { readonly kind: string } | undefined)?.kind ?? "gone";
	}, BACKGROUND_CONTEXT);
}

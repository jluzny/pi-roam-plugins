// Small reads of a real conversation and its request cards, shared by the server and page tests.

import { fileURLToPath } from "node:url";
import {
	type Ctx,
	idOf,
	type PiRoamPrincipal,
	type SessionId,
	ThingsList,
	until,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { AgentConversation, AgentKind } from "@earendil-works/pi-roam/v1/sessions";
import { within } from "@earendil-works/pi-roam/v1/testing";

/** The plugin's folder, under test. */
export const ROOT = fileURLToPath(new URL("../plugin/", import.meta.url));

export type Entry = { readonly kind: string; readonly data?: unknown; readonly model?: readonly unknown[] };
export type View = { readonly entries: readonly Entry[] } | null;

/** `session`'s main conversation, as the caller of `ctx` holds it. */
export async function mainOf(session: SessionId, ctx: Ctx<PiRoamPrincipal>) {
	const things = await ctx.get(ThingsList, { workspace: session, kind: AgentKind.name, from: "" });
	const [row] = (await until(things.list, (list) => list.rows.length > 0, within("the agent's row", ctx))).rows;
	const agent = await ctx.get(AgentKind.contract, { workspace: session, thing: idOf(AgentKind, row!)! });
	const main = (await until(agent.main, (key) => key !== null, within("the main conversation", ctx)))!;
	return ctx.get(AgentConversation, { session, conversation: main });
}

/** The request ids of the cards placed in the conversation, in order. */
export function requestCards(view: View): readonly string[] {
	return (
		view?.entries
			.filter((entry) => entry.kind === "pi.things.request")
			.map((entry) => (entry.data as { request?: string } | undefined)?.request)
			.filter((id): id is string => id !== undefined) ?? []
	);
}

export type Reply = { readonly request?: string; readonly status?: string; readonly text?: string };

/** The reply entry for `request`, or the last one when none is named. */
export function replyOf(view: View, request?: string): Reply | undefined {
	const entries = view?.entries.filter((entry) => entry.kind === "pi.things.reply") ?? [];
	const found =
		request === undefined
			? entries.at(-1)
			: entries.findLast((entry) => (entry.data as { request?: string } | undefined)?.request === request);
	if (found === undefined) return undefined;
	const data = found.data as { request?: string; status?: string; answer?: { text?: string } };
	return { request: data.request, status: data.status, text: data.answer?.text };
}

/** Waits until the conversation holds `count` request cards and answers their ids. */
export function cardsIn(session: SessionId, ctx: Ctx<PiRoamPrincipal>, count: number): Promise<readonly string[]> {
	return (async () => {
		const read = withTicks(await mainOf(session, ctx), "read")!;
		const view = await until(
			read.view,
			(now) => requestCards(now as View).length >= count,
			within("the request cards", ctx),
		);
		return requestCards(view as View);
	})();
}

/** Waits until the agent has been told how `request` settled. */
export function replyIn(session: SessionId, ctx: Ctx<PiRoamPrincipal>, request: string): Promise<Reply> {
	return (async () => {
		const read = withTicks(await mainOf(session, ctx), "read")!;
		const view = await until(
			read.view,
			(now) => replyOf(now as View, request) !== undefined,
			within("the reply", ctx),
		);
		return replyOf(view as View, request)!;
	})();
}

export type Ask = { readonly question: string; readonly choices?: readonly string[]; readonly why?: string };

/** A codemode call that raises every ask, one after the other, while all stay open. */
export function askCode(asks: readonly Ask[]): string {
	const calls = asks
		.map((ask) => `answers.push(await tools.pi__things__workspace__ask(${JSON.stringify(ask)}));`)
		.join("\n");
	return `const answers = [];\n${calls}\nreturn answers;`;
}

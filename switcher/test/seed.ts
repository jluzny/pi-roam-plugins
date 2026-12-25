// A test Pi with two projects, four sessions and a subagent, for the browser test and for a try by hand.
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Context, idOf, sessionOf, ThingsList, until, uuidv7, withTicks } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { makeWorkspace, Things } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation, AgentKind, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	callAnswer,
	ids,
	type PagePerson,
	TEST_MODEL_PROVIDER,
	type TestServer,
	testModelProvider,
	within,
} from "@earendil-works/pi-roam/v1/testing";

export const PLUGINS = [fileURLToPath(new URL("../plugin/", import.meta.url)), TEST_MODEL_PROVIDER];

const SPAWN = `return await tools.pi__subagents__tools__spawn({ name: "researcher", task: "Look into it.", wait: true });`;
const SLEEP = `return await tools.bash({ command: "sleep 600" });`;

const SESSIONS = [
	["docs", "Write guide", ["Written."]],
	["webshop", "Checkout page", [callAnswer("codemode", { code: SLEEP }), "Slept."]],
	["webshop", "Fix login", [callAnswer("codemode", { code: SPAWN }), "Found the cause.", "Fixed."]],
	["webshop", "Search filters", ["Done."]],
] as const;

export type Scripted = readonly [
	project: string,
	name: string,
	script: readonly (string | ReturnType<typeof callAnswer>)[],
];

export async function seed(t: TestServer, person: PagePerson, context: Context, more: readonly Scripted[] = []) {
	const by = { kind: "person", person: person.person } as const;
	const folder = ids.folder(await mkdtemp(join(tmpdir(), "pi-switcher-")));
	const { pi, projects } = await t.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		const pi = await things.pi({}, ctx);
		const projects = new Map<string, Awaited<ReturnType<typeof makeWorkspace>>["workspace"]>();
		for (const name of new Set(["docs", "webshop", ...more.map(([project]) => project)])) {
			const made = await makeWorkspace(things, Project, { workspace: pi, name, input: { folder }, by }, ctx);
			projects.set(name, made.workspace);
		}
		return { pi, projects };
	}, context);
	const paths = new Map<string, string>();
	for (const [project, name, script] of [...more, ...SESSIONS]) {
		const home = projects.get(project)!;
		const provider = await testModelProvider(t, { workspace: home, by: person, script: [...script] }, context);
		const model = { provider, model: ids.model("faux-1"), thinking: "off" } as const;
		const workspace = await t.host.root(
			async (ctx) =>
				(
					await makeWorkspace(
						await ctx.get(Things, {}),
						SessionWorkspace,
						{ workspace: home, name, input: { model }, by },
						ctx,
					)
				).workspace,
			context,
		);
		paths.set(name, `/w/${pi}/${home}/${workspace}`);
		const session = sessionOf(workspace);
		await (await t.client(person, context)).root(async (ctx) => {
			const things = await ctx.get(ThingsList, { workspace: session, kind: AgentKind.name, from: "" });
			const [row] = (await until(things.list, (list) => list.rows.length > 0, within("the agent", ctx))).rows;
			const agent = await ctx.get(AgentKind.contract, { workspace: session, thing: idOf(AgentKind, row!)! });
			const main = (await until(agent.main, (key) => key !== null, within("the conversation", ctx)))!;
			const feed = await ctx.get(AgentConversation, { session, conversation: main });
			await withTicks(feed, "send")!.submit({ parts: ["Go."], whenBusy: "steer", requestId: uuidv7() }, ctx);
		}, context);
	}
	return { paths };
}

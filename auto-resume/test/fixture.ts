// One server test's throwaway Pi: a temp home, a project, the owner and helpers to report and read rows.
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionId } from "@earendil-works/pi-roam/v1";
import {
	type Ctx,
	BACKGROUND_CONTEXT as context,
	epochNow,
	idOf,
	type PiRoamPrincipal,
	sessionOf,
	type ThingId,
	ThingsList,
	until,
	uuidv7,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import type { ModelId, ProviderId } from "@earendil-works/pi-roam/v1/providers";
import { makeThing, OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation, AgentKind, SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import {
	ids,
	owner as machineOwner,
	type PagePerson,
	TEST_MODEL_PROVIDER,
	type TestServer,
	testServer,
	thingsStore,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { AutoResumeSettings, type FailureReport, Pause, type PausedRow, Reports } from "../plugin/contract.ts";
import type { Reading } from "../plugin/rules.ts";
import type { ProviderUsage, UsageRead } from "../plugin/usage.ts";
import { FAKE_MODEL, FakeModelProvider } from "./fake-model/contract.ts";

export type World = {
	t: TestServer;
	readonly owner: PagePerson;
	readonly home: WorkspaceId;
	readonly folder: string;
	readonly ownRepo?: string;
};

export type RepoPlugin = "alerts" | "auto-resume";

const PLUGIN_DIRS: Readonly<Record<RepoPlugin, URL>> = {
	alerts: new URL("../../alerts/plugin/", import.meta.url),
	"auto-resume": new URL("../plugin/", import.meta.url),
};
const TEST_PLUGIN_DIRS = [
	{ source: new URL("./fake-usage/", import.meta.url), path: "auto-resume/test/fake-usage" },
	{ source: new URL("./fake-model/", import.meta.url), path: "auto-resume/test/fake-model" },
	{ source: new URL("./fake-alerts/", import.meta.url), path: "auto-resume/test/fake-alerts" },
	{ source: new URL("./fake-alerts-missing/", import.meta.url), path: "auto-resume/test/fake-alerts-missing" },
	{ source: new URL("../../alerts/test/fake-push/", import.meta.url), path: "alerts/test/fake-push" },
] as const;

/**
 * A temporary repository holding both plugin folders, as the real repository does; the relative contract import
 * needs both under one repository root. Only the plugins named in `plugins` are listed.
 */
export async function makePluginRepo(plugins: readonly RepoPlugin[] = ["auto-resume"]): Promise<string> {
	const repo = await mkdtemp(join(tmpdir(), "pi-auto-resume-repo-"));
	const noModules = (source: string) => !source.split(/[\\/]/).includes("node_modules");
	for (const name of Object.keys(PLUGIN_DIRS) as RepoPlugin[])
		await cp(PLUGIN_DIRS[name], join(repo, name, "plugin"), { recursive: true, filter: noModules });
	for (const { source, path } of TEST_PLUGIN_DIRS)
		await cp(source, join(repo, path), { recursive: true, filter: noModules });
	await writeFile(
		join(repo, "package.json"),
		JSON.stringify({ private: true, type: "module", chord: { plugins: plugins.map((name) => `${name}/plugin`) } }),
	);
	return repo;
}

const saved = new Map<string, string | undefined>();
const clients = new Map<string, Promise<Awaited<ReturnType<TestServer["client"]>>>>();

export function setEnv(name: string, value: string): void {
	if (!saved.has(name)) saved.set(name, process.env[name]);
	process.env[name] = value;
}

export function restoreEnv(): void {
	for (const [name, value] of saved) {
		if (value === undefined) delete process.env[name];
		else process.env[name] = value;
	}
	saved.clear();
}

/**
 * Starts a server with a home project, made by the machine's owner, and any extra plugins. A test that loads another
 * plugin folder named `plugin` passes its own copy of auto-resume as `options.root`; `options.usage: false` leaves out
 * the usage stand-in.
 */
export async function startWorld(
	extraPlugins: readonly string[] = [],
	options: { readonly root?: string; readonly usage?: boolean } = {},
): Promise<World> {
	setEnv("PI_AUTO_RESUME_MINUTE_MS", "5");
	setEnv("PI_AUTO_RESUME_SECOND_MS", "1");
	const ownRepo = options.root === undefined ? await makePluginRepo(["auto-resume"]) : undefined;
	const repo = options.root ?? ownRepo!;
	const plugins = [repo];
	if (options.usage !== false) plugins.push(join(repo, "auto-resume/test/fake-usage"));
	plugins.push(join(repo, "auto-resume/test/fake-model"), ...extraPlugins, TEST_MODEL_PROVIDER);
	const t = await testServer({ plugins }, context);
	const owner = await machineOwner(t, context);
	const store = await thingsStore(t.host, context);
	const folder = await mkdtemp(join(tmpdir(), "pi-auto-resume-"));
	const home = await store.makeWorkspace(
		{
			kind: Project.name,
			workspace: store.pi,
			name: "Home",
			input: { folder: ids.folder(folder) },
			by: { kind: "person", person: owner.person },
		},
		context,
	);
	return { t, owner, home, folder, ...(ownRepo === undefined ? {} : { ownRepo }) };
}

export async function stopWorld(world: World): Promise<void> {
	clients.clear();
	Reflect.set(globalThis, "autoResumeFakeUsage", undefined);
	try {
		await world.t.close(context);
	} finally {
		await rm(world.folder, { recursive: true, force: true });
		if (world.ownRepo !== undefined) await rm(world.ownRepo, { recursive: true, force: true });
		restoreEnv();
	}
}

export async function as<T>(world: World, who: PagePerson, run: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>): Promise<T> {
	const key = who.person;
	let client = clients.get(key);
	if (client === undefined) {
		client = world.t.client(who, context);
		clients.set(key, client);
	}
	return (await client).root(run, context);
}

export function forgetClients(): void {
	clients.clear();
}

/** A simple reading as provider windows. */
function snapshotOf(reading: Reading): ProviderUsage {
	if (reading.kind === "none") return { kind: "none" };
	if (reading.kind === "unknown") return { kind: "unknown" };
	if (reading.kind === "open") return { kind: "windows", windows: [{ percent: 0, span: "fiveHour" }] };
	return {
		kind: "windows",
		windows: [
			reading.resetAt === undefined
				? { percent: 100, span: "fiveHour" }
				: { percent: 100, reset: reading.resetAt, span: "fiveHour" },
		],
	};
}

/** The usage readings a test's fake source gives from now on; simple readings become provider windows. */
export function setUsage(read: (provider: string, model: string, now: number) => Promise<Reading>): void {
	Reflect.set(globalThis, "autoResumeFakeUsage", async (provider: string, now: number) =>
		snapshotOf(await read(provider, "", now)),
	);
}

/** A test's provider windows or none directly, by provider. */
export function setUsageRaw(read: (provider: string, now: number) => Promise<ProviderUsage>): void {
	Reflect.set(globalThis, "autoResumeFakeUsage", read);
}

/** A test's provider readings with their failure reasons, as the Settings page's check sees them. */
export function setUsageReport(read: (provider: string, now: number) => Promise<UsageRead>): void {
	Reflect.set(globalThis, "autoResumeFakeUsage", read);
}

/** Makes a scripted model provider whose answers are `script`, in the world's home project. */
export async function makeFakeProvider(world: World, script: readonly string[]): Promise<ProviderId> {
	return world.t.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		const { thing } = await makeThing(
			things,
			FakeModelProvider,
			{
				workspace: world.home,
				name: "Scripted",
				input: { script: [...script] },
				by: { kind: "person", person: world.owner.person },
			},
			ctx,
		);
		return thing as ProviderId;
	}, context);
}

/** Makes a session under the world's home project choosing provider thing `provider`. */
export async function makeSessionWith(
	world: World,
	name: string,
	provider: ProviderId,
	model: ModelId = FAKE_MODEL,
): Promise<{ readonly workspace: WorkspaceId; readonly session: SessionId; readonly provider: ProviderId }> {
	const store = await thingsStore(world.t.host, context);
	const workspace = await store.makeWorkspace(
		{
			kind: SessionWorkspace.name,
			workspace: world.home,
			name,
			input: { model: { provider, model, thinking: "off" } },
			by: { kind: "person", person: world.owner.person },
		},
		context,
	);
	return { workspace, session: sessionOf(workspace), provider };
}

/** Makes a session under the world's home project with its own scripted model provider answering `script`. */
export async function makeSession(
	world: World,
	name: string,
	script: readonly string[],
): Promise<{ readonly workspace: WorkspaceId; readonly session: SessionId; readonly provider: ProviderId }> {
	const provider = await makeFakeProvider(world, script);
	return makeSessionWith(world, name, provider);
}

/** Sends a person's message to session `session`'s main conversation, as its composer does. */
export async function sendAsPerson(world: World, who: PagePerson, session: SessionId, text: string): Promise<void> {
	await as(world, who, async (ctx) => {
		const things = await ctx.get(ThingsList, { workspace: session, kind: AgentKind.name, from: "" });
		const [row] = (await until(things.list, (list) => list.rows.length > 0, within("the agent", ctx))).rows;
		const agent = await ctx.get(AgentKind.contract, { workspace: session, thing: idOf(AgentKind, row!)! });
		const main = await until(agent.main, (key) => key !== null, within("the conversation", ctx));
		const feed = await ctx.get(AgentConversation, { session, conversation: main! });
		await withTicks(feed, "send")!.submit({ parts: [text], whenBusy: "steer", requestId: uuidv7() }, ctx);
	});
}

/** Reports a failure as session `session`'s worker. */
export async function reportFailure(world: World, session: SessionId, report: FailureReport): Promise<void> {
	const worker = await world.t.client({ kind: "worker", session }, context);
	await worker.root(async (ctx) => (await ctx.get(Reports, {})).failed(report, ctx), context);
}

/** Conversation 1's row, as the server sees it. */
export function rowOf(
	world: World,
	session: SessionId,
	conversation: ConversationKey = "1" as ConversationKey,
): Promise<PausedRow | null> {
	return world.t.host.root(async (ctx) => {
		const ref = await ctx.get(Pause, { session, conversation });
		const row = await until(ref.row!, (value) => value !== undefined, within("the row", ctx));
		return row ?? null;
	}, context);
}

export function waitRow(
	world: World,
	session: SessionId,
	holds: (row: PausedRow | null) => boolean,
	conversation: ConversationKey = "1" as ConversationKey,
): Promise<PausedRow | null> {
	return world.t.host.root(async (ctx) => {
		const ref = await ctx.get(Pause, { session, conversation });
		return await until(ref.row!, holds, within("the paused row", ctx));
	}, context);
}

/** The seeded Auto-resume setting: its thing and Pi's workspace. */
export async function settingThing(world: World): Promise<{ readonly thing: ThingId; readonly pi: WorkspaceId }> {
	return world.t.host.root(async (ctx) => {
		const one = await ctx.get(OneThing, { kind: AutoResumeSettings.name as never });
		const thing = await until(one.thing, (id) => id !== "", within("the setting", ctx));
		const pi = await (await ctx.get(Things, {})).pi({}, ctx);
		return { thing: thing as ThingId, pi };
	}, context);
}

export async function setSwitch(world: World, who: PagePerson, on: boolean): Promise<void> {
	const { thing, pi } = await settingThing(world);
	await as(world, who, async (ctx) => {
		const ref = await ctx.get(AutoResumeSettings.contract, { workspace: pi, thing });
		const edit = withTicks(ref, "edit");
		if (edit === undefined) throw new Error("no edit tick");
		await edit.set({ on }, ctx);
	});
}

export async function switchOn(world: World): Promise<boolean> {
	const { thing, pi } = await settingThing(world);
	return as(world, world.owner, async (ctx) => {
		const ref = await ctx.get(AutoResumeSettings.contract, { workspace: pi, thing });
		const read = withTicks(ref, "read");
		if (read === undefined) throw new Error("no read tick");
		return read.on.value;
	});
}

/** Restarts the server on the same data directory (rows and settings kept). */
export async function restartWorld(world: World): Promise<void> {
	clients.clear();
	world.t = await world.t.restart(context);
}

/** The transcript entries of conversation `conversation` as a person sees them. */
export async function entriesOf<T = unknown>(
	world: World,
	who: PagePerson,
	session: SessionId,
	conversation: ConversationKey = "1" as ConversationKey,
): Promise<readonly T[]> {
	return as(world, who, async (ctx) => {
		const feed = await ctx.get(AgentConversation, { session, conversation });
		const read = withTicks(feed, "read");
		if (read === undefined) throw new Error("no read tick");
		const page = await read.entries({ limit: 100, order: "ascending" }, ctx);
		return page.items as T[];
	});
}

export function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}
export { context, epochNow };

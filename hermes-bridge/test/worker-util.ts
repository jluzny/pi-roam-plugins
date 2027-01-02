// Shared setup for the worker tests (`test/worker*.test.ts`): the plugin's real server facet (`plugin/server.ts`) in
// a test server, the in-memory backend behind the server's test switch (`server-util.ts`) and the faux model
// provider, and a `testHarness` on it. The session's workspace holds a settings thing: connected with the profile
// `main`, the skill `notes` chosen and Ask first, unless the test says otherwise.

import { fileURLToPath } from "node:url";
import { type Context, type Ctx, type PiRoamPrincipal, ThingsList } from "@earendil-works/pi-roam/v1";
import { AgentKind } from "@earendil-works/pi-roam/v1/sessions";
import {
	owner,
	TEST_MODEL_PROVIDER,
	type TestHarness,
	type TestServer,
	type ToolResultText,
	testHarness,
	testServer,
} from "@earendil-works/pi-roam/v1/testing";
import { type Agent, fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import type { Settings, SettingsId } from "../plugin/contract.ts";
import { skillContent } from "./core-testing.ts";
import type { MemoryBackend } from "./memory-backend.ts";
import { seedSkill } from "./memory-backend.ts";
import {
	asPrincipal,
	type ControlledBackend,
	controlledBackend,
	holdSettings,
	installBackend,
	makeSettings,
	thingsOf,
	waitFor,
} from "./server-util.ts";

export { waitFor };
export const ROOT = fileURLToPath(new URL("../plugin/", import.meta.url));

/** Settings with the backend on, profile `main`, the skill `notes` chosen, in Ask first. */
export const CONNECTED: Settings = {
	backend: "hermes",
	mode: "ask-first",
	profile: "main",
	skills: { choose: "listed", listed: [{ profile: "main", name: "notes" }] },
	providerTools: null,
	reviewModel: null,
	record: true,
};

/** Seeds the skill `notes` in `profile` (`main` by default) with its description. */
export function seedNotes(backend: MemoryBackend, profile = "main", description = "Writes notes."): void {
	seedSkill(backend, profile, {
		name: "notes",
		content: skillContent("notes", "Write short notes.", description),
	});
}

/** One scripted model step calling code mode with `code`. */
export function script(code: string) {
	return fauxAssistantMessage([fauxToolCall("codemode", { code })], { stopReason: "toolUse" });
}

/** One scripted model step with a plain answer. */
export function reply(text = "Done.") {
	return fauxAssistantMessage([fauxText(text)]);
}

/** A running world: the in-memory backend behind the server, the server and the session's harness. */
export type World = {
	readonly backend: ControlledBackend;
	readonly server: TestServer;
	readonly harness: TestHarness;
	/** The settings thing in the session's workspace. */
	readonly settingsThing: SettingsId;
	/** The machine's owner, who may change the settings thing. */
	readonly admin: PiRoamPrincipal;
	/** The root conversation's key (Durable's root conversation id as text). */
	readonly conversation: string;
	/** Changes the settings thing as its owner, through the settings kind's `set`. */
	setSettings(patch: Partial<Settings>): Promise<void>;
	close(): Promise<void>;
};

/**
 * Starts a world. `settings` null makes the settings thing with no fields (backend off); `backend` may wrap the
 * controlled backend the server opens; `prepare` seeds the in-memory backend before the server starts.
 */
export async function startWorld(
	options: {
		readonly settings?: Partial<Settings> | null;
		readonly backend?: (base: MemoryBackend) => MemoryBackend;
		readonly prepare?: (inner: MemoryBackend) => void | Promise<void>;
		readonly location?: Parameters<typeof testHarness>[1]["location"];
	},
	context: Context,
): Promise<World> {
	const controlled = controlledBackend();
	installBackend(options.backend === undefined ? controlled.backend : options.backend(controlled.backend));
	await options.prepare?.(controlled.inner);
	const server = await testServer({ plugins: [ROOT, TEST_MODEL_PROVIDER] }, context);
	let harness: TestHarness;
	try {
		harness = await testHarness(
			server,
			{ plugins: [ROOT], ...(options.location === undefined ? {} : { location: options.location }) },
			context,
		);
	} catch (error) {
		await server.close(context);
		throw error;
	}
	const things = await thingsOf(server, context);
	const admin = await owner(server, context);
	const input = options.settings === null ? {} : { ...CONNECTED, ...(options.settings ?? {}) };
	const settingsThing = await makeSettings(things, context, harness.workspace, input as Record<string, unknown>);
	// The thing reaches the worker's holding a moment after it is made: wait for it, so the first ask sees it.
	await harness.held(settingsThing, (held) => held.granted.has("backend") && held.granted.has("mode"), context);
	const setSettings = async (patch: Partial<Settings>): Promise<void> => {
		await holdSettings(server, admin, harness.workspace, settingsThing, context, async (ref, call) => {
			await ref.set!(patch as never, call);
		});
	};
	return {
		backend: controlled,
		server,
		harness,
		settingsThing,
		admin,
		conversation: "1",
		setSettings,
		close: async () => {
			try {
				await harness.close(context);
			} finally {
				await server.close(context);
			}
		},
	};
}

/** The root conversation's agent as the current worker resolves it. */
export async function agentOf(world: World, context: Context): Promise<Agent> {
	const open = await world.harness.harness(context);
	const root = await open.durable.root(context);
	return await root.agent(context);
}

/** A tool by its installed name among the current agent's callable tools (behind code mode). */
export async function callableTool(world: World, name: string, context: Context) {
	const agent = await agentOf(world, context);
	return agent.callable.find((tool) => tool.name === name);
}

/** The JSON value a code mode script returned: the tool result's text after `Output:`. */
export function outputOf(text: string): unknown {
	const at = text.indexOf("Output:");
	if (at < 0) throw new Error(`no script output in result text: ${text}`);
	return JSON.parse(text.slice(at + "Output:".length).trim());
}

/** Runs one code mode script on the world's harness (the model calls code mode, then answers). */
export async function runScript(
	world: World,
	code: string,
	context: Context,
): Promise<{ result: ToolResultText; value: unknown }> {
	world.harness.respond([script(code), reply()]);
	const record = await world.harness.ask("Go on.", context);
	if (record.status !== "done") throw new Error(`the run did not finish: ${record.status}`);
	const result = world.harness.results().at(-1)!;
	return { result, value: result.isError ? undefined : outputOf(result.text) };
}

/**
 * Moves the session's agent (its main conversation) to `location` through the sessions plugin's own method, as the
 * machine's owner: `null` makes the conversation work nowhere.
 */
export async function moveAgentLocation(
	world: World,
	location: { readonly machine: string; readonly folder: string } | null,
	context: Context,
): Promise<void> {
	const rows = await world.server.host.root(async (root) => {
		const listed = await root.get(ThingsList, {
			workspace: world.harness.workspace,
			kind: AgentKind.name,
			from: "",
		});
		try {
			const watch = await listed.list.watch(root);
			try {
				return watch.value.rows;
			} finally {
				await watch.stop();
			}
		} finally {
			listed.release();
		}
	}, context);
	const agentThing = (rows[0] as { readonly thing?: string } | undefined)?.thing;
	if (agentThing === undefined) throw new Error("moveAgentLocation: no agent thing in the workspace");
	await asPrincipal(world.server, world.admin, context, async (call: Ctx<PiRoamPrincipal>) => {
		const agent = await call.get(AgentKind.contract, {
			workspace: world.harness.workspace,
			thing: agentThing,
		} as never);
		try {
			await (
				agent as unknown as {
					moveLocation: (args: unknown, ctx: Ctx<PiRoamPrincipal>) => Promise<unknown>;
				}
			).moveLocation({ conversation: world.conversation, location }, call);
		} finally {
			agent.release();
		}
	});
}

/** One of the bridge's own tools: the settings kind's three (`hermes_bridge__settings__*`) are in every session. */
export function isBridgeTool(name: string): boolean {
	return name.startsWith("hermes_bridge__") && !name.startsWith("hermes_bridge__settings__");
}

/** Whether a code mode section names the bridge beyond the settings kind's namespace, which is always listed. */
export function namesBridge(section: string): boolean {
	return /hermes_bridge(?!__settings)/.test(section);
}

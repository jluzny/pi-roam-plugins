// Whole-path checks, run inside the sandbox beside its own gateway: the real plugin (its
// server, worker and page facets, no stand-in, no test backend), the real Hermes companion for the default profile
// and for the second profile, the sandbox gateway on its throwaway HERMES_HOME, and a scripted model on both sides
// (the test harness's faux model in Pi Roam, sandbox/fake-model.py for Hermes). Invented data only.
//
// Run with `./sandbox/run.sh` (the sandbox's inside.sh lists this file). Outside the sandbox it is skipped, so it can
// never start or touch a real Hermes.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	type Context,
	type Ctx,
	BACKGROUND_CONTEXT as context,
	NO_TIME,
	type PiRoamPrincipal,
	type Reference,
	sessionOf,
} from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import {
	owner,
	TEST_MODEL_PROVIDER,
	type TestHarness,
	type TestServer,
	testHarness,
	testServer,
} from "@earendil-works/pi-roam/v1/testing";
import {
	type AssistantMessage,
	fauxAssistantMessage,
	fauxText,
	fauxToolCall,
	type Message,
} from "@earendil-works/pi-roam/v1/worker";
import type { Change, Settings, SettingsId, SettingsKind } from "../plugin/contract.ts";
import { LEARN_TOOL } from "../plugin/worker/learn.ts";
import { REVIEW_TASK_NAME, START_REVIEW_TASK_NAME } from "../plugin/worker/review/task.ts";
import { TOOL_NAMES } from "../plugin/worker/tools.ts";
import { skillContent } from "./core-testing.ts";
import {
	eventCount,
	gwChat,
	requestsWithMarker,
	runHermes,
	sandboxEnv,
	scriptMessage,
	toolResultsForMarker,
	uniqueTag,
	waitForScriptEvent,
} from "./hermes-util.ts";
import { BY, holdSettings, makeSettings, storedRowsOf, thingsOf, waitFor, workerCall } from "./server-util.ts";

const ROOT = fileURLToPath(new URL("../plugin/", import.meta.url));
const HERMES_HOME = "/proof/.hermes";
const IN_SANDBOX = existsSync("/proof/hermes-src") && existsSync("/proof/api_key");
const SKIP = IN_SANDBOX ? false : "not run: the whole-path checks run inside sandbox/run.sh only";

/** Where a profile's Hermes home is (the default profile is the root itself, the others live under profiles/). */
function profileHome(profile: string): string {
	return profile === "default" ? HERMES_HOME : join(HERMES_HOME, "profiles", profile);
}

/** Seeds a skill in `profile` on disk, as a new Hermes session will list it. */
function seedSkill(profile: string, name: string, body: string, description: string): string {
	const dir = join(profileHome(profile), "skills", name);
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	writeFileSync(join(dir, "SKILL.md"), skillContent(name, body, description), { mode: 0o600 });
	return dir;
}

function readSkill(profile: string, name: string, category: string | null = null): string {
	const base = join(profileHome(profile), "skills");
	return readFileSync(join(category === null ? base : join(base, category), name, "SKILL.md"), "utf8");
}

function removeSkill(profile: string, name: string): void {
	for (const dir of [join(profileHome(profile), "skills", name), join(profileHome(profile), "skills", "ops", name)]) {
		rmSync(dir, { recursive: true, force: true });
	}
}

/** One scripted model step calling code mode with `code`. */
function script(code: string) {
	return fauxAssistantMessage([fauxToolCall("codemode", { code })], { stopReason: "toolUse" });
}

/** One scripted model step with a plain answer. */
function reply(text = "Done.") {
	return fauxAssistantMessage([fauxText(text)]);
}

/** The JSON value a code mode script returned: the tool result's text after `Output:`. */
function outputOf(text: string): unknown {
	const at = text.indexOf("Output:");
	if (at < 0) throw new Error(`no script output in result text: ${text}`);
	return JSON.parse(text.slice(at + "Output:".length).trim());
}

/** The leading system message text of a request. */
function systemText(messages: readonly Message[]): string {
	const first = messages.find((message) => message.role === "system");
	if (first === undefined) return "";
	if (typeof first.content === "string") return first.content;
	return first.content.map((part) => (part.type === "text" ? part.text : "")).join("");
}

/** Whether a request is the review model's (its system prompt is the review prompt). */
function isReviewRequest(messages: readonly Message[]): boolean {
	return systemText(messages).includes("You review a finished conversation between a person and an agent.");
}

/** The JSON of a request, sections included, for "the request had this text" assertions. */
function requestText(messages: readonly Message[]): string {
	return JSON.stringify(messages);
}

type Recorder = {
	conversation: number;
	review: number;
	requests: Message[][];
	reviewRequests: Message[][];
};

function recorder(): Recorder {
	return { conversation: 0, review: 0, requests: [], reviewRequests: [] };
}

type Scripts = {
	readonly conversation?: (
		request: number,
		messages: readonly Message[],
	) => AssistantMessage | Promise<AssistantMessage>;
	readonly review?: (request: number, messages: readonly Message[]) => AssistantMessage | Promise<AssistantMessage>;
};

/** Installs a scripted model that tells conversation and review requests apart by their system prompt. */
function installModel(harness: TestHarness, scripts: Scripts, rec: Recorder): void {
	const factory = async (ctx: { readonly messages: readonly Message[] }) => {
		if (isReviewRequest(ctx.messages)) {
			rec.review++;
			rec.reviewRequests.push(ctx.messages as Message[]);
			return scripts.review === undefined
				? fauxAssistantMessage("no review script")
				: await scripts.review(rec.review, ctx.messages);
		}
		rec.conversation++;
		rec.requests.push(ctx.messages as Message[]);
		return scripts.conversation === undefined
			? fauxAssistantMessage("ok")
			: await scripts.conversation(rec.conversation, ctx.messages);
	};
	harness.respond(Array.from({ length: 1024 }, () => factory as never));
}

/** The settings every world of these checks starts from. */
const BASE: Settings = {
	backend: "hermes",
	mode: "like-hermes",
	profile: "default",
	skills: { choose: "listed", listed: [] },
	providerTools: null,
	reviewModel: null,
	record: true,
};

type WholeWorld = {
	readonly server: TestServer;
	readonly harness: TestHarness;
	readonly settingsThing: SettingsId;
	readonly admin: PiRoamPrincipal;
	readonly conversation: string;
	close(): Promise<void>;
};

/** Starts a real test server with the real plugin facets and a session harness, and makes its settings thing. */
async function startWholeWorld(settings: Partial<Settings>, ctx: Context): Promise<WholeWorld> {
	const server = await testServer({ plugins: [ROOT, TEST_MODEL_PROVIDER] }, ctx);
	let harness: TestHarness | undefined;
	try {
		harness = await testHarness(server, { plugins: [ROOT] }, ctx);
		const things = await thingsOf(server, ctx);
		const admin = await owner(server, ctx);
		const input = { ...BASE, ...settings };
		const settingsThing = await makeSettings(things, ctx, harness.workspace, input as Record<string, unknown>);
		await harness.held(settingsThing, (held) => held.granted.has("backend") && held.granted.has("mode"), ctx);
		const world: WholeWorld = {
			server,
			harness,
			settingsThing,
			admin: admin as unknown as PiRoamPrincipal,
			conversation: "1",
			close: async () => {
				try {
					await harness?.close(ctx);
				} finally {
					await server.close(ctx);
				}
			},
		};
		return world;
	} catch (error) {
		try {
			await harness?.close(ctx);
		} finally {
			await server.close(ctx);
		}
		throw error;
	}
}

/** Polls the worker remote's `offer` until the real companion is up and the place offers its tools. */
async function waitOfferReady(world: WholeWorld, ctx: Context): Promise<void> {
	await waitFor(
		() =>
			workerCall(world.server, world.harness.session, ctx, (remote, call) =>
				remote.offer({ conversation: world.conversation }, call),
			),
		(answer) => answer.ok && answer.state === "ready",
		"the place's offer ready (the companion started)",
		120_000,
	);
}

/** The tool names the session's root agent has right now. */
async function agentToolNames(world: WholeWorld, ctx: Context): Promise<string[]> {
	const open = await world.harness.harness(ctx);
	const root = await open.durable.root(ctx);
	const agent = await root.agent(ctx);
	return [...new Set([...agent.tools, ...agent.callable].map((tool) => tool.name))];
}

/**
 * Makes sure the worker's offer has been refreshed to "ready" and its tools are installed: the held settings part
 * refreshes the offer before a request, so a plain answered ask does it once the companion is warm.
 */
async function ensureTools(world: WholeWorld, names: readonly string[], ctx: Context): Promise<void> {
	for (let attempt = 0; attempt < 6; attempt++) {
		const have = new Set(await agentToolNames(world, ctx));
		if (names.every((name) => have.has(name))) return;
		world.harness.respond([reply()]);
		const record = await world.harness.ask("Warm up.", ctx);
		assert.equal(record.status, "done");
	}
	const have = new Set(await agentToolNames(world, ctx));
	const missing = names.filter((name) => !have.has(name));
	const offer = await workerCall(world.server, world.harness.session, ctx, (remote, call) =>
		remote.offer({ conversation: world.conversation }, call),
	);
	assert.deepEqual(
		missing,
		[],
		`the worker installed its tools before the scripted calls (have ${[...have].join(", ")}; ` +
			`offer ${offer.ok ? offer.state : "failure"}; errors ${JSON.stringify(world.harness.errors)})`,
	);
}

/** Runs one code mode script on the world's harness (the model calls code mode, then answers). */
async function runWholeScript(
	world: WholeWorld,
	code: string,
	ctx: Context,
): Promise<{ text: string; value: unknown }> {
	world.harness.respond([script(code), reply()]);
	const record = await world.harness.ask("Go on.", ctx);
	assert.equal(record.status, "done", "the run finished");
	const result = world.harness.results().at(-1);
	assert.ok(result !== undefined, "the script's tool result is there");
	assert.equal(result.isError, false, `the script failed: ${result.text.slice(0, 500)}`);
	return { text: result.text, value: outputOf(result.text) };
}

/** The changes of a world's settings thing, as the server stores them. */
async function changesOf(world: WholeWorld, ctx: Context): Promise<readonly Change[]> {
	return (await storedRowsOf(world.server, ctx, world.settingsThing)).changes;
}

type SettingsRef = Reference<typeof SettingsKind.contract>;

/** Calls a method of the settings kind's edit tick as `who`, the way the settings page does. */
async function callSettings<T>(
	world: WholeWorld,
	who: PiRoamPrincipal,
	ctx: Context,
	fn: (ref: SettingsRef, call: Ctx<PiRoamPrincipal>) => Promise<T>,
): Promise<T> {
	return await holdSettings(world.server, who, world.harness.workspace, world.settingsThing, ctx, fn);
}

/** Whether no review or start-review task of the session is live any more. */
async function reviewsIdle(world: WholeWorld, ctx: Context): Promise<boolean> {
	const open = await world.harness.harness(ctx);
	const inspection = await open.durable.inspect(ctx);
	return !inspection.tasks.some(
		(task) =>
			task.record.kind === REVIEW_TASK_NAME ||
			task.record.kind === START_REVIEW_TASK_NAME ||
			task.record.kind === "hermes-bridge.review" ||
			task.record.kind === "hermes-bridge.start-review",
	);
}

/** A new one-shot Hermes session of `profile` answering a scripted request: its model request carries `marker`. */
function hermesSession(profile: string, marker: string): string {
	const message = scriptMessage([{ name: "skill_view", arguments: { name: marker } }]);
	const args = profile === "default" ? ["chat", "-q", message] : ["-p", profile, "chat", "-q", message];
	const result = runHermes(args, sandboxEnv(HERMES_HOME), 120_000);
	assert.equal(
		result.status,
		0,
		`hermes ${args.slice(0, 2).join(" ")} chat -q failed (status ${result.status}): ${result.output.slice(-800)}`,
	);
	return result.output;
}

describe("the whole path in the sandbox", { skip: SKIP }, () => {
	let saved: { HOME?: string; PATH?: string; HERMES_HOME?: string; HERMES_BRIDGE_HERMES?: string };
	const worlds: WholeWorld[] = [];
	const make = async (settings: Partial<Settings>, ctx: Context): Promise<WholeWorld> => {
		const world = await startWholeWorld(settings, ctx);
		worlds.push(world);
		return world;
	};

	before(() => {
		saved = {
			HOME: process.env.HOME,
			PATH: process.env.PATH,
			HERMES_HOME: process.env.HERMES_HOME,
			HERMES_BRIDGE_HERMES: process.env.HERMES_BRIDGE_HERMES,
		};
		// The real server facet finds `hermes` on PATH and the throwaway HERMES_HOME, never the test switch.
		process.env.HOME = "/proof";
		process.env.PATH = "/proof/bin:/usr/bin:/bin";
		process.env.HERMES_HOME = HERMES_HOME;
		delete process.env.HERMES_BRIDGE_HERMES;
		assert.equal(
			process.env.HERMES_BRIDGE_TEST_BACKEND,
			undefined,
			"the whole path runs with the real Hermes backend, not the test backend",
		);
		assert.equal(
			(globalThis as Record<symbol, unknown>)[Symbol.for("hermes-bridge.test-backend")],
			undefined,
			"no in-memory test backend is installed",
		);
	});

	after(async () => {
		for (const world of worlds.splice(0).reverse()) await world.close();
		const restore = (key: string, value: string | undefined) => {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		};
		restore("HOME", saved.HOME);
		restore("PATH", saved.PATH);
		restore("HERMES_HOME", saved.HERMES_HOME);
		restore("HERMES_BRIDGE_HERMES", saved.HERMES_BRIDGE_HERMES);
	});

	it(
		"an agent reads and patches a chosen skill of a second profile, and a new Hermes session of that profile has the patch",
		{ timeout: 180_000 },
		async () => {
			const tag = uniqueTag();
			const skill = `whole-second-${tag}`;
			const oldLine = `stage: draft-${tag}`;
			const newLine = `stage: final-${tag}`;
			seedSkill("second", skill, `# ${skill}\n${oldLine}\n`, "Second profile skill for the whole-path check.");
			const world = await make(
				{ skills: { choose: "listed", listed: [{ profile: "second", name: skill }] } },
				context,
			);
			try {
				await waitOfferReady(world, context);
				await ensureTools(world, [TOOL_NAMES.skillRead, TOOL_NAMES.skillChange], context);

				// 1. The agent reads the chosen skill of the second profile (a real companion process for it).
				const read = await runWholeScript(
					world,
					`return { r: await tools.hermes_bridge.skill_read({ name: ${JSON.stringify(skill)} }) };`,
					context,
				);
				const readValue = (read.value as { r: { content: string; files: string[] } }).r;
				assert.ok(
					readValue.content.includes(oldLine),
					`the read content has the seeded skill: ${readValue.content.slice(0, 200)}`,
				);
				assert.ok(readValue.files.includes("SKILL.md"), `the read lists SKILL.md: ${readValue.files.join(",")}`);

				// 2. The agent patches it; Like Hermes saves it at once, with Undo.
				const patched = await runWholeScript(
					world,
					`return { r: await tools.hermes_bridge.skill_change({ changes: [{ do: "patch", name: ${JSON.stringify(skill)}, old: ${JSON.stringify(oldLine)}, text: ${JSON.stringify(newLine)} }] }) };`,
					context,
				);
				const patchValue = (patched.value as { r: { kind: string; id: string } }).r;
				assert.equal(patchValue.kind, "saved", `the patch saved in Like Hermes: ${JSON.stringify(patchValue)}`);
				const onDisk = readSkill("second", skill);
				assert.ok(onDisk.includes(newLine), "the second profile's skill file has the patch");
				assert.ok(!onDisk.includes(oldLine), "the old line is gone");

				// 3. A new Hermes session of that profile loads the patched skill.
				hermesSession("second", skill);
				const results = toolResultsForMarker(skill);
				assert.ok(
					results.some((text) => text.includes(newLine)),
					"a new Hermes session of the second profile has the patch",
				);
				assert.ok(
					!results.some((text) => text.includes(oldLine)),
					"the new Hermes session does not have the old line",
				);
			} finally {
				await world.close();
				removeSkill("second", skill);
			}
		},
	);

	it("Hermes adds a memory, and a new Pi Roam conversation has it", { timeout: 180_000 }, async () => {
		const tag = uniqueTag();
		const memory = `whole-memory-${tag} the owner prefers short notes`;
		const world = await make({}, context);
		try {
			await waitOfferReady(world, context);

			// Hermes adds the memory through the sandbox gateway's own memory tool.
			const beforeEvents = eventCount();
			const replyFromGateway = await gwChat(
				scriptMessage([
					{
						name: "memory",
						arguments: { target: "memory", operations: [{ action: "add", content: memory }] },
					},
				]),
			);
			assert.equal(
				replyFromGateway.status,
				200,
				`the gateway's memory write answered ${replyFromGateway.status}: ${replyFromGateway.text.slice(0, 300)}`,
			);
			await waitForScriptEvent(beforeEvents);

			// A new Pi Roam conversation in the same session: its prompt section reads memory fresh.
			const open = await world.harness.harness(context);
			const root = await open.durable.root(context);
			const conversationId = await root.commit(
				async (tx) => (await tx.createConversation({ ownership: { kind: "ownerless" } })).id,
				context,
			);
			const conversation = conversationKey(conversationId);
			const prompt = await waitFor(
				() =>
					workerCall(world.server, world.harness.session, context, (remote, call) =>
						remote.prompt({ conversation, tools: ["codemode"] }, call),
					),
				(answer) => answer.ok && answer.text.includes(memory),
				"the new conversation's prompt section has the memory Hermes added",
				120_000,
			);
			assert.ok(
				prompt.ok && prompt.text.includes(`## Memory (profile "default")`),
				"the memory is in the prompt section",
			);

			const seen: Message[][] = [];
			world.harness.respond([
				(async (ctx: { readonly messages: readonly Message[] }) => {
					seen.push(ctx.messages as Message[]);
					return reply("Noted.");
				}) as never,
			]);
			const who = await owner(world.server, context);
			const submitted = await open.submit(
				conversation,
				{
					text: `A message in a new conversation (${tag}).`,
					requestId: `whole-new-conversation-${tag}`,
					author: { kind: "person", person: who.person, name: who.name },
				},
				context,
			);
			const settled = await (await open.durable.submission(submitted, context))?.wait(context);
			assert.equal(settled?.status, "done", "the new conversation's message settled");
			const request = seen.at(-1);
			assert.ok(request !== undefined, "the new conversation made a model request");
			assert.ok(
				requestText(request).includes(memory),
				"the new Pi Roam conversation's model request has the memory Hermes added",
			);
		} finally {
			await world.close();
		}
	});

	it("Ask first: the same patch waits, is approved, and is then in Hermes", { timeout: 180_000 }, async () => {
		const tag = uniqueTag();
		const skill = `whole-askfirst-${tag}`;
		const oldLine = `stage: draft-${tag}`;
		const newLine = `stage: final-${tag}`;
		seedSkill("second", skill, `# ${skill}\n${oldLine}\n`, "Second profile skill for the whole-path check.");
		const world = await make(
			{
				mode: "ask-first",
				skills: { choose: "listed", listed: [{ profile: "second", name: skill }] },
			},
			context,
		);
		try {
			await waitOfferReady(world, context);
			await ensureTools(world, [TOOL_NAMES.skillChange], context);

			const waiting = await runWholeScript(
				world,
				`return { r: await tools.hermes_bridge.skill_change({ changes: [{ do: "patch", name: ${JSON.stringify(skill)}, old: ${JSON.stringify(oldLine)}, text: ${JSON.stringify(newLine)} }] }) };`,
				context,
			);
			const outcome = (waiting.value as { r: { kind: string; id: string } }).r;
			assert.equal(outcome.kind, "waiting", `the patch waits in Ask first: ${JSON.stringify(outcome)}`);
			assert.ok(!readSkill("second", skill).includes(newLine), "nothing reached Hermes while the patch waits");
			const waitingRow = (await changesOf(world, context)).find((change) => change.id === outcome.id);
			assert.ok(waitingRow !== undefined, "the waiting change is stored");
			assert.equal(waitingRow.status, "waiting");
			assert.equal(waitingRow.origin, "agent");
			assert.equal(waitingRow.profile, "second");

			// A person approves it on the settings page.
			await callSettings(world, world.admin, context, async (ref, call) => {
				await ref.approve!({ id: outcome.id }, call);
			});
			await waitFor(
				() => changesOf(world, context),
				(rows) => rows.some((change) => change.id === outcome.id && change.status === "saved"),
				"the approved change saved",
			);
			assert.ok(
				readSkill("second", skill).includes(newLine),
				"the approved patch is in the second profile's skill file",
			);

			// A new Hermes session of that profile has the patch.
			hermesSession("second", skill);
			assert.ok(
				toolResultsForMarker(skill).some((text) => text.includes(newLine)),
				"the approved patch is in Hermes",
			);
		} finally {
			await world.close();
			removeSkill("second", skill);
		}
	});

	it(
		"the tenth message starts a review whose skill patch and memory are in Hermes, and Undo takes the patch back",
		{ timeout: 240_000 },
		async () => {
			const tag = uniqueTag();
			const skill = `whole-review-${tag}`;
			const oldLine = `rule: old-${tag}`;
			const newLine = `rule: new-${tag}`;
			const oldDescription = `Old review skill ${tag}.`;
			const newDescription = `New review skill ${tag}.`;
			const memory = `whole-review-memory-${tag} the review learned this`;
			seedSkill("default", skill, `# ${skill}\n${oldLine}\n`, oldDescription);
			// Like Hermes follows the profile: its own reviews on (the sandbox has them off), both counters due at 10.
			const configPath = join(HERMES_HOME, "config.yaml");
			const config = readFileSync(configPath, "utf8");
			writeFileSync(
				configPath,
				`${config.replace("background_review:\n    enabled: false", "background_review:\n    enabled: true")}` +
					"skills:\n  creation_nudge_interval: 10\n",
			);
			const world = await make(
				{ skills: { choose: "listed", listed: [{ profile: "default", name: skill }] } },
				context,
			);
			try {
				await waitOfferReady(world, context);
				const rec = recorder();
				installModel(
					world.harness,
					{
						conversation: () => reply("ok"),
						review: (request) => {
							if (request === 1) {
								return fauxAssistantMessage([fauxToolCall("skill_read", { name: skill })], {
									stopReason: "toolUse",
								});
							}
							if (request === 2) {
								return fauxAssistantMessage(
									[
										fauxToolCall("skill_change", {
											changes: [
												{
													do: "patch",
													name: skill,
													old: `description: ${oldDescription}`,
													text: `description: ${newDescription}`,
												},
												{ do: "patch", name: skill, old: oldLine, text: newLine },
											],
										}),
										fauxToolCall("memory_add", { text: memory, target: "memory" }),
									],
									{ stopReason: "toolUse" },
								);
							}
							return fauxAssistantMessage([fauxText("Saved the lesson.")]);
						},
					},
					rec,
				);
				for (let turn = 1; turn <= 10; turn++) {
					const record = await world.harness.ask(`Message number ${turn}.`, context);
					assert.equal(record.status, "done", `message ${turn} answered`);
				}
				await waitFor(
					() => rec.review,
					(count) => count >= 1,
					"the automatic review started at the tenth message",
					60_000,
				);
				assert.equal(rec.requests.length, 10, "ten conversation requests, one per message");
				await waitFor(
					() => changesOf(world, context),
					(rows) =>
						rows.some(
							(change) => change.origin === "review" && change.part === "skills" && change.status === "saved",
						) &&
						rows.some(
							(change) => change.origin === "review" && change.part === "memory" && change.status === "saved",
						),
					"the review's skill patch and memory saved",
					120_000,
				);
				await waitFor(
					() => reviewsIdle(world, context),
					(idle) => idle,
					"the review to end",
					60_000,
				);
				const afterReview = readSkill("default", skill);
				assert.ok(afterReview.includes(newLine), "the review's patch is in the default profile's skill file");
				assert.ok(
					afterReview.includes(`description: ${newDescription}`),
					"the review's description is in the skill file",
				);

				// A new Hermes session lists the patched skill and has the review's memory in its system prompt.
				const beforeUndoMarker = `whole-review-session-${tag}`;
				const beforeUndo = await gwChat(`${beforeUndoMarker} say hello`);
				assert.equal(
					beforeUndo.status,
					200,
					`the gateway session answered ${beforeUndo.status}: ${beforeUndo.text.slice(0, 300)}`,
				);
				const beforeUndoRequests = requestsWithMarker(beforeUndoMarker);
				assert.ok(
					beforeUndoRequests.length > 0,
					"the gateway sent the new session's request to the scripted model",
				);
				const beforeUndoText = JSON.stringify(beforeUndoRequests.at(-1));
				assert.ok(
					beforeUndoText.includes(`- ${skill}: ${newDescription}`),
					"a new Hermes session lists the review's skill patch",
				);
				assert.ok(beforeUndoText.includes(memory), "the new Hermes session's prompt has the review's memory");

				// Undo the review's skill patch as a person: the reverse patch reaches Hermes.
				const reviewChange = (await changesOf(world, context)).find(
					(change) => change.origin === "review" && change.part === "skills" && change.status === "saved",
				);
				assert.ok(reviewChange !== undefined, "the review's saved skill change is stored");
				await callSettings(world, world.admin, context, async (ref, call) => {
					await ref.undo!({ id: reviewChange.id }, call);
				});
				await waitFor(
					() => changesOf(world, context),
					(rows) => rows.some((change) => change.id === reviewChange.id && change.status === "undone"),
					"the review's skill change undone",
				);
				const afterUndo = readSkill("default", skill);
				assert.ok(afterUndo.includes(oldLine), "Undo put the old line back");
				assert.ok(!afterUndo.includes(newLine), "the review's line is gone after Undo");
				assert.ok(afterUndo.includes(`description: ${oldDescription}`), "Undo put the old description back");

				// A new Hermes session lists the undone skill again.
				const afterUndoMarker = `whole-review-undone-${tag}`;
				const undone = await gwChat(`${afterUndoMarker} say hello`);
				assert.equal(undone.status, 200, `the gateway session after Undo answered ${undone.status}`);
				const undoneRequests = requestsWithMarker(afterUndoMarker);
				assert.ok(undoneRequests.length > 0, "the gateway sent the session after Undo to the scripted model");
				const undoneText = JSON.stringify(undoneRequests.at(-1));
				assert.ok(
					undoneText.includes(`- ${skill}: ${oldDescription}`),
					"a new Hermes session lists the old description after Undo",
				);
				assert.ok(!undoneText.includes(newDescription), "no new session lists the undone description");
			} finally {
				await world.close();
				removeSkill("default", skill);
				writeFileSync(configPath, config);
			}
		},
	);

	it("/learn creates a skill that a new Hermes session lists", { timeout: 180_000 }, async () => {
		const tag = uniqueTag();
		const skill = `whole-learn-${tag}`;
		const world = await make({}, context);
		try {
			await waitOfferReady(world, context);
			await ensureTools(world, [LEARN_TOOL, TOOL_NAMES.skillChange], context);
			const rec = recorder();
			installModel(
				world.harness,
				{
					conversation: (request) => {
						if (request === 1) {
							return fauxAssistantMessage([fauxToolCall(LEARN_TOOL, {})], { stopReason: "toolUse" });
						}
						if (request === 2) {
							return script(
								`return { r: await tools.hermes_bridge.skill_change({ changes: ${JSON.stringify([
									{
										do: "create",
										name: skill,
										category: "ops",
										content: skillContent(
											skill,
											"A learned skill from the whole-path check.",
											"Learns the whole-path check.",
										),
									},
									{
										do: "write-file",
										name: skill,
										file: "references/notes.md",
										content: "# Notes\n\nA source note.\n",
									},
								])} }) };`,
							);
						}
						return reply("Saved the skill.");
					},
				},
				rec,
			);
			const record = await world.harness.ask(`/learn the whole-path check source (${tag})`, context);
			assert.equal(record.status, "done", "the /learn message settled");
			const saved = await waitFor(
				() => changesOf(world, context),
				(rows) =>
					rows.some(
						(change) => change.origin === "agent" && change.part === "skills" && change.status === "saved",
					),
				"/learn's skill saved in Like Hermes",
			);
			assert.ok(
				saved.some((change) => change.origin === "agent" && change.part === "skills" && change.status === "saved"),
				"the created skill's change is saved",
			);
			assert.ok(
				readSkill("default", skill, "ops").includes("A learned skill from the whole-path check."),
				"the learned skill is in the default profile's skills folder (category ops)",
			);
			assert.ok(
				existsSync(join(profileHome("default"), "skills", "ops", skill, "references", "notes.md")),
				"the support file is there",
			);

			// A new Hermes session lists the skill in its system prompt.
			const marker = `whole-learn-session-${tag}`;
			const gatewayReply = await gwChat(`${marker} say hello`);
			assert.equal(
				gatewayReply.status,
				200,
				`the gateway session answered ${gatewayReply.status}: ${gatewayReply.text.slice(0, 300)}`,
			);
			const requests = requestsWithMarker(marker);
			assert.ok(requests.length > 0, "the gateway sent the request to the scripted model");
			assert.ok(
				requests.some((request) => JSON.stringify(request).includes(`- ${skill}`)),
				"a new Hermes session lists the learned skill",
			);
		} finally {
			await world.close();
			removeSkill("default", skill);
			// The created name also joined the settings thing's choice (throwaway server, closed above).
		}
	});

	it(
		"an agent with Admin adds a second profile's skill read-only beside all, and the real skills stay unchanged",
		{ timeout: 180_000 },
		async () => {
			const tag = uniqueTag();
			const shared = `whole-shared-${tag}`;
			const own = `whole-own-${tag}`;
			const folder = `whole-folder-${tag}`;
			const named = `whole-named-${tag}`;
			seedSkill("second", shared, `# ${shared}\nstage: draft\n`, "A shared skill of the second profile.");
			seedSkill("default", own, `# ${own}\nstage: draft\n`, "A skill of the default profile.");
			// A skill whose folder is not its name: Hermes resolves the folder's name first.
			const dir = join(profileHome("default"), "skills", folder);
			mkdirSync(dir, { recursive: true, mode: 0o700 });
			writeFileSync(join(dir, "SKILL.md"), skillContent(named, "stage: draft", "Named unlike its folder."), {
				mode: 0o600,
			});
			const world = await make({ mode: "ask-first" }, context);
			try {
				await waitOfferReady(world, context);
				const things = await thingsOf(world.server, context);
				await things.elevate(
					{
						workspace: world.harness.workspace,
						party: { kind: "agent", session: sessionOf(world.harness.workspace) },
						until: NO_TIME,
						by: BY,
					},
					context,
				);
				await ensureTools(world, [TOOL_NAMES.skillRead, TOOL_NAMES.skillChange], context);
				const listed = [
					{ profile: "second", name: shared, readOnly: true },
					{ profile: "default", name: named, readOnly: true },
				];
				const done = await runWholeScript(
					world,
					`const before = await tools.hermes_bridge__settings__config({});
const thing = before.thing;
await tools.hermes_bridge__settings__configure({ thing, skills: { choose: "all", listed: ${JSON.stringify(listed)} } });
let unknown;
try { await tools.hermes_bridge__settings__configure({ thing, profile: "nobody" }); } catch (e) { unknown = e.message; }
return { unknown, after: await tools.hermes_bridge__settings__config({ thing }) };`,
					context,
				);
				const value = done.value as {
					unknown: string;
					after: {
						settings: { profile: string; skills: { choose: string; listed: unknown[] } };
						profiles: Array<{ profile: string; companion: string; skills: Array<{ name: string }> }>;
					};
				};
				assert.ok(value.unknown, "an unknown profile is refused");
				assert.equal(value.after.settings.profile, "default");
				assert.deepEqual(value.after.settings.skills, { choose: "all", listed });
				for (const profile of ["default", "second"]) {
					const found = value.after.profiles.find((each) => each.profile === profile);
					assert.equal(found?.companion, "ready", `${profile}'s companion: ${JSON.stringify(found)}`);
				}
				assert.ok(
					value.after.profiles.find((p) => p.profile === "second")!.skills.some((each) => each.name === shared),
				);

				const patch = (name: string) =>
					`await tools.hermes_bridge.skill_change({ changes: [{ do: "patch", name: ${JSON.stringify(name)}, old: "stage: draft", text: "stage: final" }] })`;
				const create = `await tools.hermes_bridge.skill_change({ changes: [{ do: "create", name: ${JSON.stringify(folder)}, content: ${JSON.stringify(skillContent(folder, "Other body.", "Takes the folder's name."))} }] })`;
				const tried = await runWholeScript(
					world,
					`const run = async (call) => { try { return JSON.stringify(await call()); } catch (e) { return e.message; } };
return {
	read: (await tools.hermes_bridge.skill_read({ name: ${JSON.stringify(shared)} })).content,
	shared: await run(async () => ${patch(shared)}),
	named: await run(async () => ${patch(named)}),
	folder: await run(async () => ${patch(folder)}),
	create: await run(async () => ${create}),
	own: await run(async () => ${patch(own)}),
};`,
					context,
				);
				const answers = tried.value as Record<string, string>;
				assert.ok(answers.read!.includes("stage: draft"), "a read-only skill can be read");
				for (const key of ["shared", "named", "create"]) {
					assert.match(answers[key]!, /read-only/i, `${key}: ${answers[key]}`);
				}
				assert.doesNotMatch(answers.folder!, /"(saved|waiting)"/, `by folder name: ${answers.folder}`);
				assert.match(answers.own!, /"waiting"/, `another skill still changes: ${answers.own}`);
				assert.ok(readSkill("second", shared).includes("stage: draft"));
				assert.ok(readFileSync(join(dir, "SKILL.md"), "utf8").includes("stage: draft"));
				const rows = await changesOf(world, context);
				assert.equal(rows.length, 1, `only the other skill's change is recorded: ${JSON.stringify(rows)}`);
			} finally {
				await world.close();
				removeSkill("second", shared);
				removeSkill("default", own);
				removeSkill("default", folder);
			}
		},
	);

	it(
		"the settings page's data methods answer from the real profiles, skills and connections",
		{ timeout: 180_000 },
		async () => {
			const tag = uniqueTag();
			const skill = `whole-page-${tag}`;
			const description = `Page check skill ${tag}.`;
			seedSkill("second", skill, `# ${skill}\nbody\n`, description);
			const world = await make(
				{ skills: { choose: "listed", listed: [{ profile: "second", name: skill }] } },
				context,
			);
			try {
				await waitOfferReady(world, context);
				const page = await callSettings(world, world.admin, context, async (ref, call) => ({
					profiles: await ref.profiles!(call),
					skills: await ref.skillsOf!({ profile: "second" }, call),
					connection: await ref.connection!(call),
				}));
				assert.equal(
					page.profiles.canConnect,
					true,
					`the owner may connect a profile: ${JSON.stringify(page.profiles)}`,
				);
				assert.equal(
					page.profiles.problem,
					null,
					`the profile list has no problem: ${String(page.profiles.problem)}`,
				);
				assert.ok(page.profiles.profiles.includes("default"), `profiles: ${page.profiles.profiles.join(", ")}`);
				assert.ok(page.profiles.profiles.includes("second"), `profiles: ${page.profiles.profiles.join(", ")}`);
				assert.ok(page.skills.ok, `skillsOf failed: ${JSON.stringify(page.skills)}`);
				if (page.skills.ok) {
					const found = page.skills.skills.find((each) => each.name === skill);
					assert.ok(
						found !== undefined,
						`skillsOf lists the seeded skill: ${page.skills.skills.map((each) => each.name).join(", ")}`,
					);
					assert.equal(found.description, description);
				}
				assert.ok(
					page.connection.profiles.some((entry) => entry.profile === "default"),
					`the connection view names the main profile: ${JSON.stringify(page.connection.profiles)}`,
				);
				for (const entry of page.connection.profiles) {
					assert.ok(
						entry.state === "off" || entry.state === "loading" || entry.state === "ready",
						`a connection state: ${entry.state}`,
					);
				}
				for (const tool of page.connection.providerTools) {
					assert.equal(typeof tool.allowed, "boolean", `provider tool ${tool.name} has allowed`);
				}
				// The page's `set` (a settings change) reaches the real store and the worker's held settings thing.
				await callSettings(world, world.admin, context, async (ref, call) => {
					await ref.set!({ mode: "ask-first" }, call);
				});
				const stored = await storedRowsOf(world.server, context, world.settingsThing);
				assert.ok(
					JSON.stringify(stored.settings).includes('"mode":"ask-first"'),
					`the set stored the new mode: ${JSON.stringify(stored.settings)}`,
				);
			} finally {
				await world.close();
				removeSkill("second", skill);
			}
		},
	);
});

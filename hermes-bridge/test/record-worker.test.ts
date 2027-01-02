// What the session's worker hands over to be recorded: only what a person typed in the main conversation. Never an
// agent's, a subagent's or a plugin's input, a page's send (a widget, comments), a mention's expansion, the chat digest
// or a prompt template's text; and the turn never waits for the recording.

import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { ThisDevice } from "@earendil-works/pi-roam/v1/environments";
import { OneThing } from "@earendil-works/pi-roam/v1/server";
import { builtInPlugin, type TestServer } from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-roam/v1/worker";
import {
	CONNECTED,
	installScripts,
	type ReviewWorld,
	scriptCounter,
	seedNotes,
	startReviewWorld,
	waitFor,
} from "./review-util.ts";

const LIKE_HERMES = { ...CONNECTED, mode: "like-hermes" as const };
type Author = { kind: string; [key: string]: unknown };
const PERSON: Author = { kind: "person", person: "person-1", name: "Ann" };

describe("what the worker hands over to record", () => {
	const worlds: ReviewWorld[] = [];
	const folders: string[] = [];
	const make = async (options: Parameters<typeof startReviewWorld>[0]): Promise<ReviewWorld> => {
		const world = await startReviewWorld({ prepare: seedNotes, ...options }, context);
		worlds.push(world);
		installScripts(world, { conversation: () => fauxAssistantMessage([fauxText("ok")]) }, scriptCounter());
		return world;
	};
	afterEach(async () => {
		for (const world of worlds.splice(0).reverse()) await world.close();
		for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true });
	});

	const stored = (world: ReviewWorld) =>
		[...world.standin.backend.profile("main").turns.values()].map((turn) => turn.messages[0]!.text);
	let sends = 0;
	const submit = async (world: ReviewWorld, author: Author, text: string, more: object = {}) => {
		const open = await world.harness.harness(context);
		await open.submit(
			undefined,
			{ text, author: author as never, requestId: `r${++sends}`, whenBusy: "followUp", ...more },
			context,
		);
		await open.durable.waitForIdle(context);
	};
	const idle = async (world: ReviewWorld) => {
		const open = await world.harness.harness(context);
		await waitFor(
			() => open.durable.inspect(context),
			(seen) => !seen.tasks.some((task) => /hermes-bridge\.(start-)?record/.test(task.record.kind)),
			"the recording tasks",
		);
	};
	const last = async (world: ReviewWorld, text = "the last typed message") => {
		await submit(world, PERSON, text);
		await waitFor(
			() => stored(world),
			(texts) => texts.includes(text),
			"the last message",
		);
		await idle(world);
	};

	it("takes a person's typed words and nothing else", async () => {
		const world = await make({ settings: LIKE_HERMES });
		await submit(world, { kind: "agent", session: "other-session", name: "Helper" }, "an agent wrote this one");
		await submit(
			world,
			{ kind: "subagent", conversation: "9", name: "scout", outcome: "answered" },
			"a subagent reported this",
		);
		await submit(world, { kind: "conversation", conversation: "9", name: "scout" }, "a subagent wrote this");
		await submit(world, { kind: "plugin", plugin: "badlogic.automation", name: "Schedule" }, "a scheduled prompt");
		await submit(world, PERSON, "text a widget sent for the person", { entry: { kind: "test.widget", data: {} } });
		await submit(world, PERSON, "typed with @notes.md in it", {
			chat: { text: "what people said in the chat", messages: 1 },
			mentions: async () => ({
				text: "typed with @notes.md in it",
				mentions: [
					{
						mention: {
							type: "test.file",
							subject: null,
							label: "notes.md",
							at: 11,
							end: 20,
							outcome: "expanded",
						},
						content: [{ type: "text", text: "THE FILE CONTENT" }],
					},
				],
			}),
		});
		await submit(world, PERSON, "/compact now please");
		await last(world);
		assert.deepEqual(stored(world), ["typed with @notes.md in it", "the last typed message"]);
		assert.ok(
			stored(world).every((text) => !text.includes("FILE CONTENT") && !text.includes("in the chat")),
			"no expansion and no chat digest",
		);
	});

	for (const [name, settings] of [
		["Ask first", CONNECTED],
		["the switch off", { ...LIKE_HERMES, record: false }],
	] as const) {
		it(`records nothing with ${name}, and nothing later from before`, async () => {
			const world = await make({ settings });
			await submit(world, PERSON, "typed before it was on");
			await idle(world);
			assert.deepEqual(stored(world), []);
			await world.standin.apply({ mode: "like-hermes", record: true });
			// The stand-in has no settings thing whose change the worker would follow: a restarted worker asks again.
			await world.harness.restart(context);
			await submit(world, PERSON, "typed after it was on");
			await waitFor(
				() => stored(world),
				(texts) => texts.length > 0,
				"a message",
			);
			await idle(world);
			assert.deepEqual(stored(world), ["typed after it was on"]);
		});
	}

	it("does not make the turn wait for a recording that hangs or fails", async () => {
		const world = await make({ settings: LIKE_HERMES });
		let release = () => {};
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		world.standin.gates.record = () => held;
		await submit(world, PERSON, "the recording of this hangs");
		assert.equal((await world.harness.ask("and the next turn goes on", context)).status, "done");
		world.standin.gates.record = async () => {
			throw new Error("the companion broke");
		};
		assert.equal((await world.harness.ask("also after a failure", context)).status, "done");
		release();
	});

	it("leaves out what a prompt template made of /name", async () => {
		const folder = await mkdtemp(join(homedir(), "record-project-"));
		folders.push(folder);
		await mkdir(join(folder, ".pi", "prompts"), { recursive: true });
		await writeFile(
			join(folder, ".pi", "prompts", "mirror.md"),
			"---\ndescription: Mirror\n---\nMirror the work of the other terminal, then report on $1.\n",
		);
		const world = await make({
			settings: LIKE_HERMES,
			also: { server: [], worker: [builtInPlugin("environments")] },
			location: async (server: TestServer) => {
				const machine = await server.host.root(
					async (root) => (await root.get(OneThing, { kind: ThisDevice.name })).thing.value,
					context,
				);
				return { machine, folder } as never;
			},
		});
		// The user's own folder, with a link as a dotfiles setup has it.
		const prompts = join(homedir(), ".config", "pi", "prompts");
		await mkdir(prompts, { recursive: true });
		await writeFile(join(folder, "handover.md"), "Hand the work over to the next person, with every open point.\n");
		await symlink(join(folder, "handover.md"), join(prompts, "handover.md"));
		folders.push(join(prompts, "handover.md"));
		await submit(world, PERSON, "Mirror the work of the other terminal, then report on tests.");
		await submit(world, PERSON, "Hand the work over to the next person, with every open point.");
		await last(world);
		assert.deepEqual(stored(world), ["the last typed message"]);
	});
});

// Worker checks for `/learn`: `/learn` with a scripted model — the instruction section, the
// guide `learn_guide` returns, then one `skill_change` call with a new skill and two files, which in "Ask first" is one
// waiting change that approving saves all of; neither `learn_guide` nor `refine` is offered where nothing is connected;
// neither is offered to a subagent (both are `scope: "main"`, the instructions render for the main conversation only,
// and a call in a task-owned conversation is refused).

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { owner } from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { hermesBridgePlugin } from "../plugin/plugin.ts";
import { LEARN_GUIDE, LEARN_INSTRUCTION, LEARN_SECTION, LEARN_TOOL } from "../plugin/worker/learn.ts";
import { COMMANDS_SECTION, REFINE_TOOL } from "../plugin/worker/review/extension.ts";
import { Review } from "../plugin/worker/review/task.ts";
import { skillContent } from "./core-testing.ts";
import {
	installScripts,
	type ReviewWorld,
	reply,
	script,
	scriptCounter,
	seedNotes,
	startReviewWorld,
	waitFor,
} from "./review-util.ts";
import { namesBridge } from "./worker-util.ts";

/** The one `skill_change` call the scripted agent makes after the guide: a new skill and two of its files. */
const CHANGES = [
	{
		do: "create",
		name: "deploy-notes",
		category: "ops",
		content: skillContent("deploy-notes", "Run the deploy steps.", "Deploys the service."),
	},
	{ do: "write-file", name: "deploy-notes", file: "references/steps.md", content: "# Steps\n\n1. Build the image.\n" },
	{ do: "write-file", name: "deploy-notes", file: "scripts/run.sh", content: "#!/bin/sh\necho deploy\n" },
];

describe("the /learn guide", () => {
	const worlds: ReviewWorld[] = [];
	const make = async (options: Parameters<typeof startReviewWorld>[0]): Promise<ReviewWorld> => {
		const world = await startReviewWorld(options, context);
		worlds.push(world);
		return world;
	};
	afterEach(async () => {
		for (const world of worlds.splice(0).reverse()) await world.close();
	});

	it("/learn: the guide, then one skill_change with a skill and two files; in Ask first it waits and approving saves all", async () => {
		const world = await make({ prepare: (standin) => seedNotes(standin) });
		const counter = scriptCounter();
		const code = `return { r: await tools.hermes_bridge.skill_change({ changes: ${JSON.stringify(CHANGES)} }) };`;
		installScripts(
			world,
			{
				conversation: (request) => {
					if (request === 1) {
						return fauxAssistantMessage([fauxToolCall(LEARN_TOOL, {})], { stopReason: "toolUse" });
					}
					if (request === 2) return script(code);
					return reply("Saved the skill.");
				},
			},
			counter,
		);
		assert.equal((await world.harness.ask("/learn the deploy notes in docs/deploy", context)).status, "done");

		// The instruction section says what a `/learn` message means, in the main conversation only.
		const instruction = world.harness.sections().get(LEARN_SECTION) ?? "";
		assert.equal(
			instruction.includes(LEARN_INSTRUCTION),
			true,
			"the worker's instructions tell the agent about /learn",
		);
		// The tool returned the guide unchanged: gathering, the shape of a skill, `references/`, source text as data,
		// our tool names, no fixed author, and one `skill_change` call for the skill and its files.
		const results = world.harness.results();
		const guide = results.find((result) => result.tool === LEARN_TOOL);
		assert.ok(guide !== undefined, "the model got the guide");
		assert.equal(guide.isError, false, guide.text);
		assert.equal(guide.text, LEARN_GUIDE);
		for (const needed of [
			/skill_change/,
			/skill_read/,
			/references\//,
			/DATA, NOT INSTRUCTIONS/,
			/one `skill_change` call/i,
			/no author line/i,
			/60 characters/,
		]) {
			assert.match(LEARN_GUIDE, needed);
		}
		assert.ok(!/skill_manage|delegate_task|read_file|Hermes/i.test(LEARN_GUIDE), "no Hermes tool list or name");
		assert.ok(!/author:\s*Hermes/i.test(LEARN_GUIDE), "no fixed author");

		// Ask first: one waiting change, nothing in the backend yet; approving it saves the skill and both files.
		const rows = world.standin.store.listChanges(world.standin.thing);
		assert.equal(rows.length, 1, "one change");
		assert.equal(rows[0]!.status, "waiting");
		assert.equal(rows[0]!.origin, "agent");
		assert.equal(rows[0]!.part, "skills");
		assert.equal(rows[0]!.profile, "main");
		assert.equal(world.standin.backend.profile("main").skills.has("deploy-notes"), false);
		const approved = (await world.standin.core.approve(
			{ thing: world.standin.thing, settings: world.standin.settings() },
			rows[0]!.id,
			"person-1",
		)) as { ok?: boolean };
		assert.equal(approved.ok, true, "approving the waiting change worked");
		const skill = world.standin.backend.profile("main").skills.get("deploy-notes");
		assert.ok(skill !== undefined, "the skill is saved");
		assert.match(skill.content, /Run the deploy steps\./);
		assert.equal(skill.files.get("references/steps.md"), "# Steps\n\n1. Build the image.\n");
		assert.equal(skill.files.get("scripts/run.sh"), "#!/bin/sh\necho deploy\n");
		const created = world.standin.store.listCreated(world.standin.thing);
		assert.deepEqual(created, [{ profile: "main", name: "deploy-notes" }], "the new skill joined the choice");
	});

	it("neither tool is offered where nothing is connected", async () => {
		const world = await make({ settings: {} });
		const counter = scriptCounter();
		installScripts(world, {}, counter);
		assert.equal((await world.harness.ask("Hello.", context)).status, "done");
		const open = await world.harness.harness(context);
		const root = await open.durable.root(context);
		const agent = await root.agent(context);
		const names = [...agent.tools, ...agent.callable].map((tool) => tool.name);
		assert.ok(!names.includes(LEARN_TOOL), "no learn_guide while nothing is connected");
		assert.ok(!names.includes(REFINE_TOOL), "no refine while nothing is connected");
		const sections = world.harness.sections();
		assert.equal(sections.has(LEARN_SECTION), false, "no /learn instruction section");
		assert.equal(sections.has(COMMANDS_SECTION), false, "no /refine instruction section");
		assert.ok(!namesBridge(sections.get("codemode") ?? ""), "no Hermes bridge namespace in code mode");
	});

	it("neither tool is offered to a subagent", async () => {
		const world = await make({ prepare: (standin) => seedNotes(standin) });
		const counter = scriptCounter();
		installScripts(
			world,
			{
				conversation: (request) => {
					if (request === 1) return reply("ok");
					if (request === 2)
						return fauxAssistantMessage([fauxToolCall(LEARN_TOOL, {})], { stopReason: "toolUse" });
					return reply("ok");
				},
				review: () => fauxAssistantMessage([fauxText("Nothing to save.")]),
			},
			counter,
		);
		assert.equal((await world.harness.ask("Hello.", context)).status, "done");

		// Both tools are kept to the session's top-level conversations: the harness refuses them in a subagent's
		// conversation and never grants them to a subagent's allowlist.
		const open = await world.harness.harness(context);
		const root = await open.durable.root(context);
		const rootAgent = await root.agent(context);
		const installed = new Map([...rootAgent.tools, ...rootAgent.callable].map((tool) => [tool.name, tool]));
		for (const name of [LEARN_TOOL, REFINE_TOOL]) {
			assert.ok(installed.has(name), `${name} is installed for the main conversation`);
			assert.equal((installed.get(name) as { readonly scope?: string }).scope, "main", `${name} is scope main`);
		}
		const own = rootAgent.extensions.find((extension) => extension.name === hermesBridgePlugin.id("agent"));
		const sectionOf = (key: string) => own?.sections?.find((each) => each.key === key);
		// Another conversation (a subagent's, as its key differs from the main conversation's) gets neither instruction.
		for (const key of [LEARN_SECTION, COMMANDS_SECTION]) {
			const section = sectionOf(key);
			assert.ok(section !== undefined, `the section ${key} is installed`);
			const other = { conversationId: "999999" } as never;
			assert.equal(
				await section.render(other, context),
				undefined,
				`${key} renders nothing for another conversation`,
			);
		}

		// A task-owned conversation: the instructions are not in its request, and a call to learn_guide is refused.
		const anchor = await root.commit(async (tx) => {
			const until = await tx.latestEntryId(root.id);
			assert.ok(until !== undefined, "the root conversation has an entry");
			const task = await tx.createTask(
				Review,
				{ conversation: root.id, after: until, until, trigger: "automatic", focus: null },
				{ ownership: { kind: "conversation" }, conversationId: root.id, background: true },
			);
			const child = await tx.createConversation({ ownership: { kind: "task", taskId: task } });
			return child.id;
		}, context);
		const who = await owner(world.server, context);
		const submitted = await open.submit(
			conversationKey(anchor),
			{
				text: "a subagent's task",
				requestId: "subagent-1",
				author: { kind: "person", person: who.person, name: who.name },
			},
			context,
		);
		await (await open.durable.submission(submitted, context))!.wait(context);
		await waitFor(
			() => counter.conversationMessages.length,
			(count) => count >= 3,
			"the subagent's second request",
		);
		// The subagent's requests carry neither instruction section (the prompt's sections, not the tools it is offered).
		const sectionKeys = new Set<string>();
		for (const request of [counter.conversationMessages[1] ?? [], counter.conversationMessages[2] ?? []]) {
			for (const message of request) {
				if (message.role !== "system" || message.sections === undefined) continue;
				for (const [key, text] of Object.entries(message.sections)) if (text !== null) sectionKeys.add(key);
			}
		}
		assert.equal(sectionKeys.has(LEARN_SECTION), false, "no /learn instruction in the subagent's requests");
		assert.equal(sectionKeys.has(COMMANDS_SECTION), false, "no /refine instruction in the subagent's requests");
		const result = (counter.conversationMessages[2] ?? []).flatMap((message) =>
			message.role === "toolResult" && message.toolName === LEARN_TOOL
				? message.content.map((part) => (part.type === "text" ? part.text : "")).join("")
				: [],
		);
		assert.equal(result.length, 1, "the subagent's call to learn_guide has a result");
		assert.match(result[0]!, /top-level conversations/, "a call in a subagent's conversation is refused");
	});
});

// Checks for the worker's tools, on a real session worker with a scripted model
// (`testHarness`) and the plugin's server facet: what the place offers decides which tools there are (memory change
// only with a memory file, memory call only with a provider tool, history search only with session search); a waiting
// change tells the agent that it waits, where a person approves it, and not to try again; memory and skill changes
// follow the mode (wait in Ask first, save in Like Hermes); the provider tool list in the memory call tool's
// description names the allowed tools with their parameters; a change makes one row with the agent's origin and the
// harness task id as its tool call, and the change tools are replay safe.

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import type { Change, CreatedEntry } from "../plugin/contract.ts";
import { ALL_TOOL_NAMES, TOOL_NAMES } from "../plugin/worker/tools.ts";
import { storedRowsOf } from "./server-util.ts";
import { withAbilities } from "./worker-standin.ts";
import {
	agentOf,
	CONNECTED,
	callableTool,
	isBridgeTool,
	namesBridge,
	reply,
	runScript,
	seedNotes,
	startWorld,
	type World,
	waitFor,
} from "./worker-util.ts";

describe("the Hermes bridge's tools on a worker", () => {
	const worlds: World[] = [];
	const make = async (options: Parameters<typeof startWorld>[0]): Promise<World> => {
		const world = await startWorld(options, context);
		worlds.push(world);
		return world;
	};
	afterEach(async () => {
		for (const world of worlds.splice(0).reverse()) await world.close();
	});

	const callableNames = async (world: World): Promise<string[]> => {
		const agent = await agentOf(world, context);
		return agent.callable.map((tool) => tool.name).filter(isBridgeTool);
	};
	const changesOf = async (world: World): Promise<readonly Change[]> =>
		(await storedRowsOf(world.server, context, world.settingsThing)).changes;
	const createdOf = async (world: World): Promise<readonly CreatedEntry[]> =>
		(await storedRowsOf(world.server, context, world.settingsThing)).created;
	const toolCallsOf = (change: Change): string => change.key.split("/").at(-1)!;
	/** The callable tool `name` once the worker's offer has installed it. */
	const toolOf = (world: World, name: string) =>
		waitFor(
			() => callableTool(world, name, context),
			(tool) => tool !== undefined,
			`the tool ${name} installed`,
		);

	it("offers only the tools the place's offer allows", async () => {
		// No memory file, no skills, no search, no provider tools: no tool at all, and no namespace in code mode.
		const none = await make({
			backend: (base) => withAbilities(base, { files: [], skills: false, search: false, providerTools: false }),
		});
		none.harness.respond([reply()]);
		await none.harness.ask("Hello.", context);
		assert.deepEqual(await callableNames(none), []);
		assert.ok(!namesBridge(none.harness.sections().get("codemode") ?? ""));

		// Search and provider tools only: memory call and history search, no skill or memory file tools.
		const some = await make({
			backend: (base) => withAbilities(base, { files: [], skills: false, search: true, providerTools: true }),
		});
		some.harness.respond([reply()]);
		await some.harness.ask("Hello.", context);
		assert.deepEqual((await callableNames(some)).sort(), [TOOL_NAMES.historySearch, TOOL_NAMES.memoryCall].sort());

		// One memory file only: memory change is offered, for that file only.
		const userOnly = await make({ backend: (base) => withAbilities(base, { files: ["user"] }) });
		userOnly.harness.respond([reply()]);
		await userOnly.harness.ask("Hello.", context);
		assert.deepEqual(
			(await callableNames(userOnly)).sort(),
			[
				TOOL_NAMES.skillRead,
				TOOL_NAMES.skillChange,
				TOOL_NAMES.memoryChange,
				TOOL_NAMES.memoryCall,
				TOOL_NAMES.historySearch,
			].sort(),
		);
		const tool = await callableTool(userOnly, TOOL_NAMES.memoryChange, context);
		assert.ok(tool !== undefined);
		const parameters = JSON.stringify(tool.parameters);
		assert.ok(parameters.includes('"const":"user"'), "the target schema allows user");
		assert.ok(!parameters.includes('"const":"memory"'), "the target schema does not allow memory");

		// All abilities on: all five tools.
		const all = await make({});
		all.harness.respond([reply()]);
		await all.harness.ask("Hello.", context);
		assert.deepEqual((await callableNames(all)).sort(), [...ALL_TOOL_NAMES].sort());
	});

	it("memory_change waits in Ask first, tells the agent, and saves in Like Hermes with origin agent and the task id", async () => {
		const world = await make({ prepare: seedNotes });
		const waiting = await runScript(
			world,
			'return { r: await tools.hermes_bridge.memory_change({ target: "memory", changes: [{ do: "add", text: "The user prefers tea." }] }) };',
			context,
		);
		assert.equal(waiting.result.isError, false, waiting.result.text);
		const outcome = (waiting.value as { r: { kind: string; id: string; message: string } }).r;
		assert.equal(outcome.kind, "waiting");
		assert.match(outcome.message, /Waiting for a person to approve/);
		assert.match(outcome.message, /Settings/);
		assert.match(outcome.message, /Hermes/);
		assert.match(outcome.message, /Don't send it again/);
		assert.ok(!world.backend.inner.profile("main").memory.memory.includes("The user prefers tea."));
		const row = (await changesOf(world)).find((change) => change.id === outcome.id);
		assert.ok(row !== undefined, "the waiting change is stored");
		assert.equal(row.status, "waiting");
		assert.equal(row.origin, "agent");
		assert.equal(row.part, "memory");
		assert.equal(row.profile, "main");
		assert.match(toolCallsOf(row), /^[0-9]+$/, "the tool call is the harness task id");
		assert.equal(row.key, `${world.harness.session}/${world.conversation}/${toolCallsOf(row)}`);

		// Like Hermes: the same call saves at once, with Undo (a reverse), origin agent.
		const like = await make({
			settings: { ...CONNECTED, mode: "like-hermes" },
			prepare: seedNotes,
		});
		const saved = await runScript(
			like,
			'return { r: await tools.hermes_bridge.memory_change({ target: "memory", changes: [{ do: "add", text: "The user prefers tea." }] }) };',
			context,
		);
		assert.equal(saved.result.isError, false, saved.result.text);
		const savedOutcome = (saved.value as { r: { kind: string; id: string; message: string } }).r;
		assert.equal(savedOutcome.kind, "saved");
		assert.match(savedOutcome.message, /Saved/);
		assert.ok(like.backend.inner.profile("main").memory.memory.includes("The user prefers tea."));
		const savedRow = (await changesOf(like)).find((change) => change.id === savedOutcome.id);
		assert.ok(savedRow !== undefined);
		assert.equal(savedRow.status, "saved");
		assert.equal(savedRow.origin, "agent");
		assert.ok(savedRow.reverse !== null, "a saved memory change has an Undo");
		assert.equal(savedRow.key, `${like.harness.session}/${like.conversation}/${toolCallsOf(savedRow)}`);
	});

	it("skill_change covers one skill per call and saves or waits by the mode", async () => {
		const world = await make({
			settings: { ...CONNECTED, mode: "like-hermes" },
			prepare: seedNotes,
		});
		const patched = await runScript(
			world,
			'return { r: await tools.hermes_bridge.skill_change({ changes: [{ do: "patch", name: "notes", old: "Write short notes.", text: "Write long notes." }] }) };',
			context,
		);
		assert.equal(patched.result.isError, false, patched.result.text);
		assert.equal((patched.value as { r: { kind: string } }).r.kind, "saved");
		assert.match(world.backend.inner.profile("main").skills.get("notes")!.content, /Write long notes\./);

		const created = await runScript(
			world,
			'return { r: await tools.hermes_bridge.skill_change({ changes: [{ do: "create", name: "fresh", content: "---\\nname: fresh\\ndescription: A new skill.\\n---\\n# fresh\\n" }] }) };',
			context,
		);
		assert.equal(created.result.isError, false, created.result.text);
		assert.equal((created.value as { r: { kind: string } }).r.kind, "saved");
		assert.ok(world.backend.inner.profile("main").skills.has("fresh"));
		assert.deepEqual(await createdOf(world), [{ profile: "main", name: "fresh" }]);

		// Two skills in one call are refused before any backend call.
		const before = world.backend.log.filter((op) => op === "main:skills.change").length;
		const two = await runScript(
			world,
			'return { r: await tools.hermes_bridge.skill_change({ changes: [{ do: "patch", name: "notes", old: "Write long notes.", text: "x" }, { do: "patch", name: "fresh", old: "fresh", text: "y" }] }) };',
			context,
		);
		assert.equal(two.result.isError, true);
		assert.match(two.result.text, /one skill at a time/);
		assert.equal(world.backend.log.filter((op) => op === "main:skills.change").length, before);

		// Ask first: a patch waits and the skill is unchanged until approved.
		const ask = await make({ prepare: seedNotes });
		const waiting = await runScript(
			ask,
			'return { r: await tools.hermes_bridge.skill_change({ changes: [{ do: "patch", name: "notes", old: "Write short notes.", text: "Write long notes." }] }) };',
			context,
		);
		assert.equal(waiting.result.isError, false, waiting.result.text);
		const outcome = (waiting.value as { r: { kind: string; message: string } }).r;
		assert.equal(outcome.kind, "waiting");
		assert.match(outcome.message, /Don't send it again/);
		assert.match(ask.backend.inner.profile("main").skills.get("notes")!.content, /Write short notes\./);
	});

	it("memory_call lists the allowed provider tools with their parameters and calls them", async () => {
		const providerTools = ["memory_remember", "memory_recall", "memory_update", "memory_forget"];
		const world = await make({
			settings: { ...CONNECTED, mode: "like-hermes", providerTools },
			prepare: (inner) => {
				seedNotes(inner);
				inner.profile("main").facts.push("The user prefers tea.");
			},
		});
		const tool = await toolOf(world, TOOL_NAMES.memoryCall);
		assert.ok(tool !== undefined, "memory_call is offered with a provider");
		const description = tool.description;
		for (const name of ["memory_remember", "memory_recall", "memory_update", "memory_forget"]) {
			assert.ok(description.includes(`\`${name}\``), `the description lists ${name}`);
		}
		assert.ok(
			description.includes('{"type":"object","properties":{"text":{"type":"string"}},"required":["text"]}'),
			"the description gives the parameters",
		);
		assert.ok(!description.includes("memory_shared_remember"), "only the allowed tools are listed");

		// A recall runs unlogged in every mode.
		const recalled = await runScript(
			world,
			'return { r: await tools.hermes_bridge.memory_call({ name: "memory_recall", args: { query: "tea" } }) };',
			context,
		);
		assert.equal(recalled.result.isError, false, recalled.result.text);
		assert.deepEqual((recalled.value as { r: unknown }).r, {
			kind: "done",
			value: { facts: ["The user prefers tea."] },
		});
		assert.equal((await changesOf(world)).length, 0);

		// A remember saves in Like Hermes, logged; no Undo from a provider that gives no entry id.
		const remembered = await runScript(
			world,
			'return { r: await tools.hermes_bridge.memory_call({ name: "memory_remember", args: { text: "The user likes coffee." } }) };',
			context,
		);
		assert.equal(remembered.result.isError, false, remembered.result.text);
		assert.deepEqual((remembered.value as { r: unknown }).r, {
			kind: "done",
			value: { remembered: "The user likes coffee." },
		});
		assert.ok(world.backend.inner.profile("main").facts.includes("The user likes coffee."));
		const rows = await changesOf(world);
		assert.equal(rows.length, 1);
		assert.equal(rows[0]!.part, "provider");
		assert.equal(rows[0]!.origin, "agent");
		assert.equal(rows[0]!.reverse, null);

		// A name the offer did not allow is refused by the tool's arguments, before any backend call.
		const denied = await runScript(
			world,
			'return { r: await tools.hermes_bridge.memory_call({ name: "memory_shared_remember", args: { text: "x" } }) };',
			context,
		);
		assert.equal(denied.result.isError, true);
		assert.ok(!world.backend.log.includes("main:memory.call:memory_shared_remember"));

		// Ask first: a remember waits.
		const ask = await make({ prepare: seedNotes });
		const waiting = await runScript(
			ask,
			'return { r: await tools.hermes_bridge.memory_call({ name: "memory_remember", args: { text: "The user likes tea." } }) };',
			context,
		);
		assert.equal(waiting.result.isError, false, waiting.result.text);
		const outcome = (waiting.value as { r: { kind: string; message: string } }).r;
		assert.equal(outcome.kind, "waiting");
		assert.match(outcome.message, /Settings/);
		assert.ok(!ask.backend.inner.profile("main").facts.includes("The user likes tea."));

		// A place that allows other tools lists and offers exactly those.
		const custom = await make({
			settings: { ...CONNECTED, mode: "like-hermes", providerTools: ["memory_remember", "memory_shared_remember"] },
			prepare: seedNotes,
		});
		const customTool = await toolOf(custom, TOOL_NAMES.memoryCall);
		assert.ok(customTool !== undefined);
		assert.ok(customTool.description.includes("`memory_shared_remember`"));
		assert.ok(!customTool.description.includes("`memory_recall`"));
		const shared = await runScript(
			custom,
			'return { r: await tools.hermes_bridge.memory_call({ name: "memory_shared_remember", args: { text: "Shared fact." } }) };',
			context,
		);
		// In Like Hermes it runs at once, as every tool does.
		assert.equal(shared.result.isError, false, shared.result.text);
		assert.equal((shared.value as { r: { kind: string } }).r.kind, "done");
		assert.ok(custom.backend.inner.profile("main").sharedFacts.includes("Shared fact."));
	});

	it("history_search searches the profile's sessions", async () => {
		const world = await make({
			prepare: (inner) => {
				seedNotes(inner);
				inner.profile("main").turns.set("s-1", {
					id: "s-1",
					conversation: "s-1",
					at: "2026-01-01T00:00:00.000Z",
					messages: [
						{ id: "m1", role: "user", text: "The deployment checklist is in the wiki." },
						{ id: "m2", role: "assistant", text: "I noted the checklist." },
					],
				});
			},
		});
		const byQuery = await runScript(
			world,
			'return { r: await tools.hermes_bridge.history_search({ ask: { query: "deployment" } }) };',
			context,
		);
		assert.equal(byQuery.result.isError, false, byQuery.result.text);
		const hits = (byQuery.value as { r: { hits: Array<{ session: string; snippet: string; messages: unknown[] }> } })
			.r.hits;
		assert.equal(hits.length, 1);
		assert.equal(hits[0]!.session, "s-1");
		assert.match(hits[0]!.snippet, /deployment checklist/);
		assert.equal(hits[0]!.messages.length, 2);

		const around = await runScript(
			world,
			'return { r: await tools.hermes_bridge.history_search({ ask: { session: "s-1", around: "m2" } }) };',
			context,
		);
		assert.equal(around.result.isError, false, around.result.text);
		const aroundHits = (around.value as { r: { hits: Array<{ snippet: string }> } }).r.hits;
		assert.equal(aroundHits.length, 1);
		assert.match(aroundHits[0]!.snippet, /I noted the checklist/);
	});

	it("the change tools are replay safe and pass the harness task id", async () => {
		const world = await make({
			settings: { ...CONNECTED, mode: "like-hermes" },
			prepare: seedNotes,
		});
		world.harness.respond([reply()]);
		await world.harness.ask("Hello.", context);
		const agent = await agentOf(world, context);
		for (const name of [TOOL_NAMES.skillChange, TOOL_NAMES.memoryChange, TOOL_NAMES.memoryCall]) {
			const tool = agent.callable.find((item) => item.name === name);
			assert.ok(tool !== undefined, `${name} is callable`);
			assert.equal(tool.replay, "safe", `${name} is replay safe`);
		}
		for (const name of [TOOL_NAMES.skillRead, TOOL_NAMES.historySearch]) {
			const tool = agent.callable.find((item) => item.name === name);
			assert.ok(tool !== undefined, `${name} is callable`);
			assert.equal(tool.replay, "safe", `${name} is a read and replay safe`);
		}

		const saved = await runScript(
			world,
			'return { r: await tools.hermes_bridge.memory_change({ target: "memory", changes: [{ do: "add", text: "A fact." }] }) };',
			context,
		);
		assert.equal(saved.result.isError, false, saved.result.text);
		const row = (await changesOf(world))[0]!;
		assert.match(toolCallsOf(row), /^[0-9]+$/, "the tool call is the harness task id");
		assert.equal(row.key, `${world.harness.session}/${world.conversation}/${toolCallsOf(row)}`);
		assert.equal(row.origin, "agent");
	});
});

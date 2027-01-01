// Checks around a worker restart: a `memory_change` is replay safe and passes
// the harness task id, so when the worker stops during the call and the next worker runs the tool again, the same
// task id meets the core's key rule and the memory gets one entry; a restarted worker offers the tools the place's
// settings allow, and none after the place was turned off.

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { TOOL_NAMES } from "../plugin/worker/tools.ts";
import { storedRowsOf } from "./server-util.ts";
import {
	agentOf,
	CONNECTED,
	isBridgeTool,
	namesBridge,
	outputOf,
	reply,
	script,
	seedNotes,
	startWorld,
	type World,
	waitFor,
} from "./worker-util.ts";

describe("a worker restart with the Hermes bridge", () => {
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
	const changesOf = (world: World) =>
		storedRowsOf(world.server, context, world.settingsThing).then((rows) => rows.changes);

	it("a restart during memory_change gives one entry", async () => {
		const world = await make({
			settings: { ...CONNECTED, mode: "like-hermes" },
			prepare: seedNotes,
		});
		// The first memory change runs on the backend and then waits there: the memory entry is written, the change
		// row still running, and the worker stops before it gets the answer.
		let reached!: () => void;
		const reachedBackend = new Promise<void>((resolve) => {
			reached = resolve;
		});
		let release!: () => void;
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		world.backend.setIntercept(async (op, run) => {
			if (op !== "memory.change") return await run();
			world.backend.setIntercept(undefined);
			const result = await run();
			reached();
			await held;
			return result;
		});
		world.harness.respond([
			script(
				'return { r: await tools.hermes_bridge.memory_change({ target: "memory", changes: [{ do: "add", text: "The user prefers tea." }] }) };',
			),
			reply("Saved."),
		]);
		const asked = world.harness.ask("Please remember that I prefer tea.", context).catch((error: unknown) => error);
		await reachedBackend;
		const before = await changesOf(world);
		assert.equal(before.length, 1, "one change row before the restart");
		assert.equal(before[0]!.status, "running");
		assert.equal(
			world.backend.inner.profile("main").memory.memory.filter((entry) => entry === "The user prefers tea.").length,
			1,
			"the memory entry was written once",
		);

		// The worker stops and a new one starts on the same store; Durable resumes the run and runs the replay-safe
		// tool again, with the same harness task id.
		await world.harness.restart(context);
		release();
		await waitFor(
			() => world.harness.results(),
			(results) => results.length > 0 && results.at(-1)!.text.includes("Output:"),
			"the rerun's tool result",
		);
		await asked;

		assert.equal(
			world.backend.log.filter((op) => op === "main:memory.change").length,
			1,
			"the backend changed the memory once",
		);
		const after = await changesOf(world);
		assert.equal(after.length, 1, "one change row");
		assert.equal(after[0]!.status, "saved");
		assert.equal(
			world.backend.inner.profile("main").memory.memory.filter((entry) => entry === "The user prefers tea.").length,
			1,
			"one memory entry",
		);
		const result = world.harness.results().at(-1)!;
		assert.equal(result.isError, false, result.text);
		const value = outputOf(result.text) as { r: { kind: string; id: string } };
		assert.equal(value.r.kind, "saved");
		assert.equal(value.r.id, after[0]!.id);
		assert.match(after[0]!.key.split("/").at(-1)!, /^[0-9]+$/, "the tool call is the harness task id");
	});

	it("a restart after the place was turned off starts with no tool", async () => {
		const world = await make({ prepare: seedNotes });
		world.harness.respond([reply()]);
		assert.equal((await world.harness.ask("Hello.", context)).status, "done");
		assert.ok((await callableNames(world)).includes(TOOL_NAMES.skillRead), "the tools are offered while connected");

		await world.setSettings({ backend: "off" });
		await world.harness.restart(context);
		assert.deepEqual(await callableNames(world), [], "a restarted worker offers no tool while the place is off");
		world.harness.respond([reply()]);
		assert.equal((await world.harness.ask("Still there?", context)).status, "done");
		const sections = world.harness.sections();
		assert.equal(sections.has("hermes_bridge"), false, "no prompt section while off");
		assert.ok(!namesBridge(sections.get("codemode") ?? ""), "no namespace in code mode while off");
		assert.deepEqual(await callableNames(world), []);
	});
});

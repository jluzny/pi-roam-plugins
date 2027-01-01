// Checks that the worker's tools follow the place's settings thing: turning the
// place off removes the tools and the section on the next request itself; a mode change reaches the next request's
// tool descriptions without a prompt in between; and back on, the tools return on the next request.

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { type SettingsId, SettingsKind } from "../plugin/contract.ts";
import { TOOL_NAMES } from "../plugin/worker/tools.ts";
import { holdSettings, thingsOf } from "./server-util.ts";
import {
	agentOf,
	CONNECTED,
	isBridgeTool,
	namesBridge,
	reply,
	runScript,
	seedNotes,
	startWorld,
	type World,
	waitFor,
} from "./worker-util.ts";

/** The mode's line in the change tools' descriptions (core `modeInstruction`, Manual only). */
const MANUAL_NOTE = "In manual mode, change memory or skills only when a person asks you to.";

describe("the Hermes bridge's tools follow the place's settings", () => {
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
	const descriptionOf = async (world: World, name: string): Promise<string> => {
		const agent = await agentOf(world, context);
		return agent.callable.find((tool) => tool.name === name)?.description ?? "";
	};
	const hermesBridgeListed = (world: World): boolean => namesBridge(world.harness.sections().get("codemode") ?? "");

	it("turning the place off removes the tools and the section on the next request", async () => {
		const world = await make({ settings: { ...CONNECTED, mode: "like-hermes" }, prepare: seedNotes });
		world.harness.respond([reply()]);
		assert.equal((await world.harness.ask("Hello.", context)).status, "done");
		assert.ok(hermesBridgeListed(world), "the first request already has the tools' namespace");
		assert.equal(world.harness.sections().has("hermes_bridge"), true, "the prompt section is there");
		assert.equal((await callableNames(world)).length, 5, "all five tools are offered");

		// Turned off: the next request has no namespace in code mode and no section, without a prompt in between.
		await world.setSettings({ backend: "off" });
		world.harness.respond([reply()]);
		assert.equal((await world.harness.ask("Hello again.", context)).status, "done");
		assert.equal(hermesBridgeListed(world), false, "no hermes_bridge namespace in the next request");
		assert.equal(world.harness.sections().has("hermes_bridge"), false, "no prompt section while off");
		assert.deepEqual(await callableNames(world), [], "no Hermes bridge tool is installed");

		// A script calling one of the tools is refused: none is installed.
		const refused = await runScript(
			world,
			'return { r: await tools.hermes_bridge.skill_read({ name: "notes" }) };',
			context,
		);
		assert.equal(refused.result.isError, true);

		// Back on: the tools return on the next request.
		await world.setSettings({ backend: "hermes" });
		world.harness.respond([reply()]);
		assert.equal((await world.harness.ask("Back on.", context)).status, "done");
		assert.ok(hermesBridgeListed(world), "the namespace is back in the next request");
		assert.equal((await callableNames(world)).length, 5, "all five tools are back");
	});

	it("a mode change reaches the next request's tool descriptions without a prompt", async () => {
		const world = await make({ prepare: seedNotes });
		world.harness.respond([reply()]);
		assert.equal((await world.harness.ask("Hello.", context)).status, "done");
		assert.ok(!(await descriptionOf(world, TOOL_NAMES.memoryChange)).includes(MANUAL_NOTE));

		// Manual: the change tools say so at once, with no prompt rendered in between.
		await world.setSettings({ mode: "manual" });
		await waitFor(
			() => descriptionOf(world, TOOL_NAMES.memoryChange),
			(description) => description.includes(MANUAL_NOTE),
			"the memory change tool's description follows the mode",
			2000,
		);
		assert.ok((await descriptionOf(world, TOOL_NAMES.skillChange)).includes(MANUAL_NOTE));
		assert.ok((await descriptionOf(world, TOOL_NAMES.memoryCall)).includes(MANUAL_NOTE));

		// The next request's agent (and so the next request) has the new descriptions: the tools are still all there.
		world.harness.respond([reply()]);
		assert.equal((await world.harness.ask("Manual now.", context)).status, "done");
		assert.equal((await callableNames(world)).length, 5);
		assert.ok((await descriptionOf(world, TOOL_NAMES.memoryChange)).includes(MANUAL_NOTE));

		// Ask first: the line goes again, without a prompt in between.
		await world.setSettings({ mode: "ask-first" });
		await waitFor(
			() => descriptionOf(world, TOOL_NAMES.memoryChange),
			(description) => !description.includes(MANUAL_NOTE),
			"the manual line goes with Ask first",
			2000,
		);
	});
	it("drops the tools when Inherit things is turned off above the session's setting from Pi", async () => {
		// The setting living in the session is deleted: the Pi one comes down to it.
		const world = await make({ prepare: seedNotes });
		const things = await thingsOf(world.server, context);
		await things.remove({ thing: world.settingsThing, workspace: world.harness.workspace }, context);
		const seeded = (await things.placesIn(things.pi, context)).find((row) => row.kind === SettingsKind.name);
		assert.ok(seeded, "the seeded Pi setting");
		await holdSettings(
			world.server,
			world.admin,
			things.pi,
			seeded.thing as SettingsId,
			context,
			async (ref, call) => {
				await ref.set!({ backend: "hermes", profile: "alpha", skills: CONNECTED.skills }, call);
			},
		);
		const ask = async (text: string): Promise<void> => {
			world.harness.respond([reply()]);
			assert.equal((await world.harness.ask(text, context)).status, "done");
		};
		await ask("Hello.");
		await waitFor(
			async () => {
				await ask("Again.");
				return await callableNames(world);
			},
			(names) => names.length > 0,
			"the tools from the Pi setting",
		);
		await things.setDefaults({ workspace: world.harness.workspace, showsThings: false }, context);
		await ask("Quiet now.");
		// The server decides at once: no section, and a tool still listed would be refused. The list follows.
		assert.equal(world.harness.sections().has("hermes_bridge"), false, "no section where Inherit things is off");
		await waitFor(
			async () => {
				await ask("Still quiet.");
				return await callableNames(world);
			},
			(names) => names.length === 0,
			"the tools gone",
		);
		await things.setDefaults({ workspace: world.harness.workspace, showsThings: true }, context);
		await ask("Back.");
		assert.ok((await callableNames(world)).length > 0, "the tools are back");
	});
});

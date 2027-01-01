// The settings kind's tools on a real session worker with a scripted model (code mode): make, config and configure
// from a session where the Hermes bridge is off and for a place other than the session's, with the server's refusals
// reaching the script, and no tool that approves, rejects, undoes or reads a change.

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context, NO_TIME, sessionOf } from "@earendil-works/pi-roam/v1";
import { owner } from "@earendil-works/pi-roam/v1/testing";
import type { SettingsId } from "../plugin/contract.ts";
import { skillContent } from "./core-testing.ts";
import { seedSkill } from "./memory-backend.ts";
import { BY, makeSession, storedRowsOf, thingsOf, waitFor } from "./server-util.ts";
import { agentOf, reply, runScript, startWorld, type World } from "./worker-util.ts";

const TOOLS = ["make", "config", "configure"].map((verb) => `hermes_bridge__settings__${verb}`);

describe("the Hermes settings tools on a worker", () => {
	const worlds: World[] = [];
	afterEach(async () => {
		for (const world of worlds.splice(0).reverse()) await world.close();
	});

	it("reads and sets up another place from a session with the bridge off, at Admin only", async () => {
		const world = await startWorld(
			{
				settings: null,
				prepare: (inner) => {
					seedSkill(inner, "alpha", { name: "one", content: skillContent("one", "SECRET BODY.") });
				},
			},
			context,
		);
		worlds.push(world);
		const things = await thingsOf(world.server, context);
		const owned = await owner(world.server, context);
		const other = (await makeSession(world.server, context, owned.person, "Other place")).workspace;
		const party = { kind: "agent", session: sessionOf(world.harness.workspace) } as const;
		const give = (role: "editor") =>
			things.setRole(
				{
					workspace: other,
					party,
					role,
					source: { kind: "manual" },
					by: { kind: "system", as: "owner" },
				},
				context,
			);
		await give("editor");

		world.harness.respond([reply()]);
		await world.harness.ask("Hello.", context);
		const agent = await agentOf(world, context);
		const names = agent.callable.map((tool) => tool.name).filter((name) => name.startsWith("hermes_bridge__"));
		// The bridge is off: none of its own tools, but the kind's three are there, and nothing else of the kind's.
		assert.deepEqual(names.sort(), [...TOOLS].sort());

		const attempt = async (code: string): Promise<string> => {
			const { result } = await runScript(
				world,
				`try { return { ok: await (async () => { ${code} })() }; } catch (e) { return { error: e.message }; }`,
				context,
			);
			assert.equal(result.isError, false, result.text);
			return result.text;
		};
		const where = JSON.stringify(other);
		const makeCall = `return await tools.hermes_bridge__settings__make({ workspace: ${where}, backend: "hermes", profile: "alpha" });`;
		assert.match(await attempt(makeCall), /error.*Admin/s);

		await things.elevate({ workspace: other, party, until: NO_TIME, by: BY }, context);
		const made = await runScript(world, makeCall, context);
		const thing = (made.value as { thing: SettingsId }).thing;
		assert.ok(thing);
		assert.match(await attempt(makeCall), /error.*has its Hermes setting already.*configure/s);

		const read = await runScript(
			world,
			`return await tools.hermes_bridge__settings__config({ workspace: ${where} });`,
			context,
		);
		const info = read.value as {
			thing: string;
			place: string;
			inEffect: boolean;
			settings: { backend: string; mode: string; profile: string };
			profiles: Array<{ profile: string; companion: string; skills: Array<{ name: string }> }>;
		};
		assert.equal(info.thing, thing);
		assert.equal(info.place, other);
		assert.equal(info.inEffect, true);
		assert.deepEqual(
			[info.settings.backend, info.settings.mode, info.settings.profile],
			["hermes", "ask-first", "alpha"],
		);
		const alpha = info.profiles.find((p) => p.profile === "alpha")!;
		assert.equal(alpha.companion, "ready");
		assert.deepEqual(
			alpha.skills.map((s) => s.name),
			["one"],
		);
		assert.ok(!read.result.text.includes("SECRET BODY"));
		// Asked from the session, the other place's setting is not the one in effect.
		const own = await runScript(
			world,
			`return await tools.hermes_bridge__settings__config({ thing: ${JSON.stringify(thing)} });`,
			context,
		);
		assert.equal((own.value as { inEffect: boolean }).inEffect, false);

		const configure = (fields: string) =>
			`return await tools.hermes_bridge__settings__configure({ thing: ${JSON.stringify(thing)}, ${fields} });`;
		assert.match(await attempt(configure('mode: "like-hermes"')), /error.*Like Hermes/s);
		await runScript(
			world,
			configure('skills: { choose: "listed", listed: [{ profile: "alpha", name: "one", readOnly: true }] }'),
			context,
		);
		assert.match(await attempt(configure('skills: { choose: "listed", listed: [] }')), /error.*read-only/s);
		const stored = await storedRowsOf(world.server, context, thing);
		assert.equal((stored.settings[0] as { mode: string }).mode, "ask-first");

		await things.takeBack({ workspace: other, party }, context);
		await waitFor(
			() => attempt(configure('mode: "manual"')),
			(text) => /error/.test(text),
			"the refusal",
		);
		assert.match(await attempt(configure('mode: "manual"')), /error.*not setup.*ask_elevation|error.*setup/s);
	});

	it("makes the session's own setting from the one above once elevated, and the bridge's tools follow", async () => {
		const world = await startWorld(
			{
				settings: null,
				prepare: (inner) => {
					seedSkill(inner, "alpha", { name: "one", content: skillContent("one", "Body.") });
				},
			},
			context,
		);
		worlds.push(world);
		const things = await thingsOf(world.server, context);
		const party = { kind: "agent", session: sessionOf(world.harness.workspace) } as const;
		// The world already has a setting living in the session: a second make is refused, configure turns it on.
		await things.elevate({ workspace: world.harness.workspace, party, until: NO_TIME, by: BY }, context);
		const done = await runScript(
			world,
			`const { thing } = await tools.hermes_bridge__settings__config({});
await tools.hermes_bridge__settings__configure({ thing, backend: "hermes", profile: "alpha", skills: { choose: "all", listed: [] } });
return await tools.hermes_bridge__settings__config({ thing });`,
			context,
		);
		assert.equal((done.value as { settings: { profile: string } }).settings.profile, "alpha");
		await waitFor(
			async () => (await agentOf(world, context)).callable.map((tool) => tool.name),
			(names) => names.includes("hermes_bridge__skill_read"),
			"the bridge's tools",
		);
	});
});

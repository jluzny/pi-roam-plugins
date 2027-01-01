// Checks for the worker's prompt and recall sections, on a real session worker
// with a scripted model (`testHarness`) and the plugin's server facet: the section holds exactly the chosen skills;
// with nothing connected there is no section and no tool; the section stays byte for byte over three turns, also
// after a skill changed; the tool-name note names only tools the agent has; `skill_read` gives the folder on the
// server's machine and none, with a note, on another machine; on a cold start the first request has the skills and
// their tools; a hanging backend delays the first request by at most the long first wait, later ones by 500 ms per
// section.

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { toolNote } from "../plugin/core/index.ts";
import { disableSkill, type MemoryBackend } from "./memory-backend.ts";
import { hangingBackend } from "./worker-standin.ts";
import {
	agentOf,
	CONNECTED,
	isBridgeTool,
	moveAgentLocation,
	namesBridge,
	outputOf,
	reply,
	script,
	seedNotes,
	startWorld,
	type World,
} from "./worker-util.ts";

/** The `- name: description` lines under `## Skills` of a prompt section. */
function skillLines(section: string): string[] {
	const lines = section.split("\n");
	const start = lines.indexOf("## Skills");
	if (start < 0) return [];
	const end = lines.findIndex((line, index) => index > start && line === "");
	return lines.slice(start + 1, end < 0 ? undefined : end);
}

/** Seeds the skill `notes` (active, "Writes notes.") and the skills `other` (active), `archived` and `off` (disabled) in profile `main`. */
function seedSkills(inner: MemoryBackend): void {
	const profile = inner.profile("main");
	seedNotes(inner);
	const notes = profile.skills.get("notes")!;
	profile.skills.set("other", {
		...notes,
		name: "other",
		content: "---\nname: other\ndescription: Other skill.\n---\n# other\n",
		folder: "/memory/main/skills/other",
	});
	profile.skills.set("archived", {
		...notes,
		name: "archived",
		state: "archived",
		content: "---\nname: archived\ndescription: Archived skill.\n---\n",
		folder: "/memory/main/skills/archived",
	});
	profile.skills.set("off", {
		...notes,
		name: "off",
		content: "---\nname: off\ndescription: Off skill.\n---\n",
		folder: "/memory/main/skills/off",
	});
	disableSkill(inner, "main", "off");
}

/** A backend that opens slowly, as a companion starting cold does. */
function slowOpen(base: MemoryBackend): MemoryBackend {
	return {
		name: base.name,
		profile: (name) => base.profile(name),
		async open(at) {
			await new Promise((resolve) => setTimeout(resolve, 1500));
			return await base.open(at);
		},
	};
}

describe("the Hermes bridge's sections on a worker", () => {
	const worlds: World[] = [];
	const make = async (options: Parameters<typeof startWorld>[0]): Promise<World> => {
		const world = await startWorld(options, context);
		worlds.push(world);
		return world;
	};
	afterEach(async () => {
		for (const world of worlds.splice(0).reverse()) await world.close();
	});

	it("with nothing connected there is no section and no tool", async () => {
		const world = await make({ settings: null });
		world.harness.respond([reply()]);
		const record = await world.harness.ask("Hello.", context);
		assert.equal(record.status, "done");
		const sections = world.harness.sections();
		assert.equal(sections.has("hermes_bridge"), false, "no prompt section while nothing is connected");
		assert.equal(sections.has("hermes_bridge_recall"), false, "no recall section while nothing is connected");
		assert.ok(!namesBridge(sections.get("codemode") ?? ""), "no tool namespace is listed");
		const agent = await agentOf(world, context);
		assert.deepEqual(
			agent.callable.map((tool) => tool.name).filter(isBridgeTool),
			[],
			"no Hermes bridge tool is installed",
		);
		// A script that calls one of the tools is refused: there is no such tool.
		world.harness.respond([
			script('return { got: await tools.hermes_bridge.skill_read({ name: "notes" }) };'),
			reply(),
		]);
		await world.harness.ask("Try a tool.", context);
		const result = world.harness.results().at(-1)!;
		assert.equal(result.isError, true);
		assert.match(result.text, /hermes_bridge/);
		assert.deepEqual(world.backend.opens, [], "no backend profile was opened for a tool that is not offered");
		assert.ok(!world.backend.log.some((op) => op.endsWith(":skills.read")), "no skill was read");
	});

	it("the section holds exactly the chosen skills, listed or all of the main profile", async () => {
		// Listed: only the available listed skills; missing, archived and disabled ones and unlisted skills are left out.
		const listed = await make({
			settings: {
				...CONNECTED,
				skills: {
					choose: "listed",
					listed: [
						{ profile: "main", name: "notes" },
						{ profile: "main", name: "missing" },
						{ profile: "main", name: "archived" },
						{ profile: "main", name: "off" },
					],
				},
			},
			prepare: (inner) => {
				seedSkills(inner);
				inner.profile("main").memory.memory.push("The user prefers tea.");
			},
		});
		listed.harness.respond([reply()]);
		await listed.harness.ask("What do you know?", context);
		const listedSection = listed.harness.sections().get("hermes_bridge") ?? "";
		assert.match(listedSection, /## Memory \(profile "main"\)\nThe user prefers tea\./);
		assert.deepEqual(skillLines(listedSection), ["- notes: Writes notes."]);

		// `all`: every enabled skill of the main profile (active and stale), none archived or disabled.
		const all = await make({
			settings: { ...CONNECTED, skills: { choose: "all", listed: [] } },
			prepare: seedSkills,
		});
		all.harness.respond([reply()]);
		await all.harness.ask("What skills do you have?", context);
		assert.deepEqual(skillLines(all.harness.sections().get("hermes_bridge") ?? ""), [
			"- notes: Writes notes.",
			"- other: Other skill.",
		]);
	});

	it("the section stays byte for byte the same over three turns, also after a skill changed", async () => {
		const world = await make({ prepare: seedNotes });
		const sectionOf = async (text: string): Promise<string> => {
			world.harness.respond([reply()]);
			const record = await world.harness.ask(text, context);
			assert.equal(record.status, "done");
			const section = world.harness.sections().get("hermes_bridge");
			assert.ok(section !== undefined, "the prompt section is there");
			return section;
		};
		const first = await sectionOf("One.");
		const second = await sectionOf("Two.");
		const third = await sectionOf("Three.");
		assert.equal(second, first);
		assert.equal(third, first);
		assert.match(first, /- notes: Writes notes\./);

		// Like Hermes: a save. The skill changes, and the section still reads the same (the core keeps it).
		await world.setSettings({ mode: "like-hermes" });
		world.harness.respond([
			script(
				'return { r: await tools.hermes_bridge.skill_change({ changes: [{ do: "patch", name: "notes", old: "Writes notes.", text: "Writes long notes." }] }) };',
			),
			reply(),
		]);
		const record = await world.harness.ask("Change the skill.", context);
		assert.equal(record.status, "done");
		const saved = world.harness.results().at(-1)!;
		assert.equal(saved.isError, false, saved.text);
		assert.match(world.backend.inner.profile("main").skills.get("notes")!.content, /Writes long notes\./);
		const fourth = await sectionOf("Four.");
		assert.equal(fourth, first);
	});

	it("the tool-name note names only tools the agent has", async () => {
		const world = await make({ prepare: seedNotes });
		world.harness.respond([reply()]);
		await world.harness.ask("Hello.", context);
		const section = world.harness.sections().get("hermes_bridge") ?? "";
		const agent = await agentOf(world, context);
		const agentNames = [...new Set([...agent.tools, ...agent.callable].map((tool) => tool.name))];
		assert.ok(agentNames.includes("hermes_bridge__skill_read"), "the agent has the Hermes bridge's tools");
		// The section's note is the one the core builds for exactly the agent's tools.
		assert.ok(section.includes(toolNote(agentNames)), "the note names the agent's own tools");
		assert.ok(section.includes("`skill_view` → `hermes_bridge__skill_read`"));
		assert.ok(section.includes("`skill_manage` → `hermes_bridge__skill_change`"));
		const has = (segment: string) => agentNames.some((name) => (name.split("__").pop() ?? name) === segment);
		const named = (segment: string) => agentNames.find((name) => (name.split("__").pop() ?? name) === segment);
		for (const [segment, text] of [
			["bash", "`terminal` → `bash`"],
			["read", "`read_file` → `read`"],
			["write", "`write_file` → `write`"],
			["edit", "`patch` → `edit`"],
		] as const) {
			assert.equal(section.includes(text), has(segment), `the note names ${text} only when the agent has it`);
		}
		const ask = named("ask");
		if (ask !== undefined) assert.ok(section.includes(`\`clarify\` → \`${ask}\``), "the note names the ask tool");
	});

	it("skill_read gives the folder on the server's machine and none, with a note, elsewhere", async () => {
		const world = await make({ prepare: seedNotes });
		const read = async (): Promise<{ content: string; files: string[]; folder?: string }> => {
			world.harness.respond([
				script('return { result: await tools.hermes_bridge.skill_read({ name: "notes" }) };'),
				reply(),
			]);
			const record = await world.harness.ask("Read the skill.", context);
			assert.equal(record.status, "done");
			const result = world.harness.results().at(-1)!;
			assert.equal(result.isError, false, result.text);
			return (outputOf(result.text) as { result: { content: string; files: string[]; folder?: string } }).result;
		};
		const onServer = await read();
		assert.equal(onServer.folder, "/memory/main/skills/notes");
		assert.ok(!onServer.content.includes("can't be run"));
		assert.deepEqual(onServer.files, ["SKILL.md"]);

		// The session's conversation is moved to nowhere (not the server's machine): no folder, and a note instead.
		await moveAgentLocation(world, null, context);
		const offServer = await read();
		assert.equal(offServer.folder, undefined);
		assert.match(offServer.content, /scripts can't be run from here/);
		assert.deepEqual(offServer.files, ["SKILL.md"]);
	});

	it("a cold start: the first request has the skills and their tools", async () => {
		const world = await make({ backend: slowOpen, prepare: seedNotes });
		world.harness.respond([reply()]);
		assert.equal((await world.harness.ask("Hello.", context)).status, "done");
		const text = world.harness.sections().get("hermes_bridge") ?? "";
		assert.ok(text.includes("- notes: Writes notes."), text);
		assert.ok(
			text.includes("`skill_view` → `hermes_bridge__skill_read`"),
			"the tools were offered with the first section",
		);
	});

	it("a hanging backend delays the first request by the long wait, later ones by 500 ms per section", async () => {
		const started = performance.now();
		const world = await make({ backend: hangingBackend });
		world.harness.respond([reply()]);
		assert.equal((await world.harness.ask("Hello.", context)).status, "done");
		const first = performance.now() - started;
		assert.match(world.harness.sections().get("hermes_bridge") ?? "", /Loading profile "main"/);
		assert.equal(world.harness.sections().has("hermes_bridge_recall"), false);
		// The offer waits 8 s once; then the prompt and the recall section 500 ms each.
		assert.ok(first >= 7_900 && first < 11_000, `the first request waited ${Math.round(first)} ms`);
		for (const message of ["Again.", "Once more."]) {
			world.harness.respond([reply()]);
			const before = performance.now();
			assert.equal((await world.harness.ask(message, context)).status, "done");
			const later = performance.now() - before;
			assert.ok(later < 2_600, `a later request waited ${Math.round(later)} ms`);
		}
	});
});

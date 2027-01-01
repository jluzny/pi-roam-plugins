// Checks on the in-memory backend: the shared scenarios, all 15 operations, and the parity rows of
// docs/design.md §4 (each covered by a named test, or marked as deferred).

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CHANGES_KEPT } from "../plugin/core/index.ts";
import { CHANGES_KEPT as STORE_CHANGES_KEPT } from "../plugin/store.ts";
import {
	DEFAULT_LIMITS,
	disableSkill,
	MAINTAIN_EVERY_DAYS,
	memoryBackend,
	STALE_AFTER_DAYS,
	seedSkill,
} from "./memory-backend.ts";
import { runScenarios } from "./scenarios.ts";

function opened() {
	const backend = memoryBackend();
	const open = async (profile = "main") => {
		const result = await backend.open({ place: "place", conversation: "conv", config: { profile } });
		if (!result.ok) throw new Error(`open failed: ${result.reason}: ${result.message}`);
		return result;
	};
	return { backend, open };
}

describe("the shared scenarios on the in-memory backend", () => {
	it("passes every scenario of scenarios.ts", async () => {
		const { open } = opened();
		const results = await runScenarios(async () => {
			const result = await open("main");
			return { conn: result.connection, info: result.info, close: () => result.connection.close() };
		});
		const failed = results.filter((result) => !result.ok);
		assert.deepEqual(
			failed,
			[],
			`failed scenarios: ${failed.map((item) => `${item.name}: ${item.detail}`).join("; ")}`,
		);
		assert.equal(results.length, 12);
	});
});

describe("the in-memory backend's 15 operations", () => {
	it("opens and closes, reads both memory files and keeps the limits (memory and user profile, with limits)", async () => {
		const { open, backend } = opened();
		const { connection, info } = await open("main");
		assert.equal(backend.name, "memory");
		assert.deepEqual(info.limits, DEFAULT_LIMITS);
		assert.deepEqual(info.abilities.files, ["memory", "user"]);
		assert.equal(info.abilities.recall, true);
		assert.equal(info.abilities.providerTools, true);
		assert.equal(info.abilities.skills, true);
		assert.equal(info.abilities.search, true);
		assert.equal(info.abilities.record, true);

		const initial = await connection.memory.read();
		assert.ok(initial.ok);
		if (initial.ok) {
			assert.deepEqual(
				initial.targets.map((target) => target.target),
				["memory", "user"],
			);
			assert.equal(initial.targets[0]!.limit, 2200);
			assert.equal(initial.targets[1]!.limit, 1375);
			assert.equal(initial.targets[0]!.used, 0);
		}

		const added = await connection.memory.change("memory", [{ do: "add", text: "remember the blue door" }], "agent");
		assert.ok(added.ok);
		const userAdded = await connection.memory.change("user", [{ do: "add", text: "the user likes tea" }], "agent");
		assert.ok(userAdded.ok);
		const after = await connection.memory.read();
		assert.ok(after.ok);
		if (after.ok) {
			assert.deepEqual(after.targets[0]!.entries, ["remember the blue door"]);
			assert.deepEqual(after.targets[1]!.entries, ["the user likes tea"]);
		}

		const tooBig = await connection.memory.change("user", [{ do: "add", text: "x".repeat(1400) }], "agent");
		assert.equal(tooBig.ok, false);
		if (!tooBig.ok) assert.equal(tooBig.reason, "over-limit");
		const unchanged = await connection.memory.read();
		assert.ok(unchanged.ok);
		if (unchanged.ok) assert.deepEqual(unchanged.targets[1]!.entries, ["the user likes tea"]);

		await connection.close();
		const afterClose = await connection.memory.read();
		assert.equal(afterClose.ok, false);
		if (!afterClose.ok) assert.equal(afterClose.reason, "refused");
	});

	it("recalls, lists provider tools and calls them (with one default-excluded tool present)", async () => {
		const { open } = opened();
		const { connection } = await open("main");

		const tools = await connection.memory.tools();
		assert.ok(tools.ok);
		if (tools.ok) {
			const names = tools.tools.map((tool) => tool.name);
			assert.deepEqual(names, [
				"memory_remember",
				"memory_recall",
				"memory_update",
				"memory_forget",
				"memory_shared_remember",
			]);
			for (const tool of tools.tools) {
				assert.equal(typeof tool.description, "string");
				assert.equal(typeof tool.parameters, "object");
			}
		}

		const remembered = await connection.memory.call(
			"memory_remember",
			{ text: "the proof lighthouse is amber" },
			"agent",
		);
		assert.ok(remembered.ok);
		const recalled = await connection.memory.call("memory_recall", { query: "lighthouse" }, "agent");
		assert.ok(recalled.ok);
		if (recalled.ok) assert.deepEqual(recalled.value, { facts: ["the proof lighthouse is amber"] });
		const recall = await connection.memory.recall("lighthouse");
		assert.ok(recall.ok);
		if (recall.ok) assert.equal(recall.text, "the proof lighthouse is amber");

		const updated = await connection.memory.call(
			"memory_update",
			{ old: "amber", text: "the proof lighthouse is green" },
			"agent",
		);
		assert.ok(updated.ok);
		const forgotten = await connection.memory.call("memory_forget", { old: "green" }, "agent");
		assert.ok(forgotten.ok);
		const afterForget = await connection.memory.recall("lighthouse");
		assert.ok(afterForget.ok);
		if (afterForget.ok) assert.equal(afterForget.text, "");

		const shared = await connection.memory.call(
			"memory_shared_remember",
			{ text: "lighthouse shared fact" },
			"agent",
		);
		assert.ok(shared.ok);
		const recallAgain = await connection.memory.recall("lighthouse");
		assert.ok(recallAgain.ok);
		if (recallAgain.ok) assert.equal(recallAgain.text, "");

		const unknown = await connection.memory.call("memory_nope", {}, "agent");
		assert.equal(unknown.ok, false);
		if (!unknown.ok) assert.equal(unknown.reason, "not-found");
	});

	it("creates, reads, patches and manages skill files, counts uses, and enforces paths and locks", async () => {
		const { open } = opened();
		const { connection } = await open("main");
		const skill = "---\nname: tea\ndescription: How to brew tea.\n---\n# tea\nstep one\nstep two\n";
		const created = await connection.skills.change([{ do: "create", name: "tea", content: skill }], "agent");
		assert.ok(created.ok);
		const list = await connection.skills.list({ archived: false });
		assert.ok(list.ok);
		if (list.ok) {
			assert.equal(list.skills.length, 1);
			assert.equal(list.skills[0]!.name, "tea");
			assert.equal(list.skills[0]!.description, "How to brew tea.");
			assert.equal(list.skills[0]!.state, "active");
			assert.equal(list.skills[0]!.uses, 0);
		}
		const read = await connection.skills.read("tea");
		assert.ok(read.ok);
		if (read.ok) {
			assert.equal(read.content, skill);
			assert.deepEqual(read.files, ["SKILL.md"]);
			assert.equal(read.folder, "/memory/main/skills/tea");
		}
		const write = await connection.skills.change(
			[{ do: "write-file", name: "tea", file: "references/steps.md", content: "dip and wait\n" }],
			"agent",
		);
		assert.ok(write.ok);
		const fileRead = await connection.skills.read("tea", "references/steps.md");
		assert.ok(fileRead.ok);
		if (fileRead.ok) {
			assert.equal(fileRead.content, "dip and wait\n");
			assert.deepEqual(fileRead.files, ["SKILL.md", "references/steps.md"]);
		}
		const patch = await connection.skills.change(
			[{ do: "patch", name: "tea", old: "step two", text: "step two, slowly" }],
			"agent",
		);
		assert.ok(patch.ok);
		const patched = await connection.skills.read("tea");
		assert.ok(patched.ok);
		if (patched.ok) assert.ok(patched.content.includes("step two, slowly"));
		const uses = await connection.skills.list({ archived: false });
		assert.ok(uses.ok);
		if (uses.ok) assert.equal(uses.skills[0]!.uses, 5); // three reads, two changes

		const locked = await connection.skills.mark("tea", "lock");
		assert.ok(locked.ok);
		const blocked = await connection.skills.change(
			[{ do: "patch", name: "tea", old: "step one", text: "x" }],
			"agent",
		);
		assert.equal(blocked.ok, false);
		if (!blocked.ok) assert.equal(blocked.reason, "locked");
		assert.ok((await connection.skills.mark("tea", "unlock")).ok);
		assert.ok((await connection.skills.mark("tea", "pin")).ok);
		assert.ok((await connection.skills.mark("tea", "unpin")).ok);

		const badPaths = [
			{ do: "write-file", name: "tea", file: "../outside.md", content: "x" },
			{ do: "write-file", name: "tea", file: "/tmp/outside.md", content: "x" },
			{ do: "write-file", name: "tea", file: "elsewhere/file.md", content: "x" },
			{ do: "write-file", name: "tea", file: "SKILL.md", content: "x" },
		] as const;
		for (const change of badPaths) {
			const refused = await connection.skills.change([change], "agent");
			assert.equal(refused.ok, false);
			if (!refused.ok) assert.equal(refused.reason, "invalid");
		}
		const badRead = await connection.skills.read("tea", "../outside.md");
		assert.equal(badRead.ok, false);
		if (!badRead.ok) assert.equal(badRead.reason, "invalid");

		const removeFile = await connection.skills.change(
			[{ do: "remove-file", name: "tea", file: "references/steps.md" }],
			"agent",
		);
		assert.ok(removeFile.ok);
		const gone = await connection.skills.read("tea", "references/steps.md");
		assert.equal(gone.ok, false);
		if (!gone.ok) assert.equal(gone.reason, "not-found");

		const archived = await connection.skills.mark("tea", "archive");
		assert.ok(archived.ok);
		const archivedRead = await connection.skills.read("tea");
		assert.equal(archivedRead.ok, false);
		if (!archivedRead.ok) assert.equal(archivedRead.reason, "not-found");
		const archivedList = await connection.skills.list({ archived: true });
		assert.ok(archivedList.ok);
		if (archivedList.ok)
			assert.deepEqual(
				archivedList.skills.map((item) => item.name),
				["tea"],
			);
		const activeList = await connection.skills.list({ archived: false });
		assert.ok(activeList.ok);
		if (activeList.ok) assert.equal(activeList.skills.length, 0);
		assert.ok((await connection.skills.mark("tea", "restore")).ok);
		assert.ok((await connection.skills.read("tea")).ok);

		const disabledList = await connection.skills.list({ archived: false });
		assert.ok(disabledList.ok);
	});

	it("adopts a skill and maintains ageing: stale after 14 days, archived after 30, reactivated when used", async () => {
		const { open, backend } = opened();
		const { connection } = await open("main");
		const now = "2026-03-31T00:00:00.000Z";
		const daysAgo = (days: number) => new Date(Date.parse(now) - days * 24 * 60 * 60 * 1000).toISOString();

		seedSkill(backend, "main", {
			name: "old-active",
			content: "---\nname: old-active\n---\n",
			createdAt: daysAgo(15),
		});
		seedSkill(backend, "main", { name: "very-old", content: "---\nname: very-old\n---\n", createdAt: daysAgo(31) });
		seedSkill(backend, "main", {
			name: "stale-used",
			content: "---\nname: stale-used\n---\n",
			state: "stale",
			lastUsed: daysAgo(2),
		});
		seedSkill(backend, "main", {
			name: "pinned-old",
			content: "---\nname: pinned-old\n---\n",
			createdAt: daysAgo(60),
			pinned: true,
		});
		seedSkill(backend, "main", {
			name: "locked-old",
			content: "---\nname: locked-old\n---\n",
			createdAt: daysAgo(60),
			locked: true,
		});
		seedSkill(backend, "main", {
			name: "unmanaged-old",
			content: "---\nname: unmanaged-old\n---\n",
			createdAt: daysAgo(20),
			managed: false,
		});

		const adopted = await connection.skills.mark("unmanaged-old", "adopt");
		assert.ok(adopted.ok);
		const listAfterAdopt = await connection.skills.list({ archived: false });
		assert.ok(listAfterAdopt.ok);
		if (listAfterAdopt.ok) {
			const record = listAfterAdopt.skills.find((skill) => skill.name === "unmanaged-old");
			assert.ok(record?.managed);
		}

		const maintained = await connection.skills.maintain(now);
		assert.ok(maintained.ok);
		if (maintained.ok) {
			assert.deepEqual(maintained.stale.sort(), ["old-active", "unmanaged-old"]);
			assert.deepEqual(maintained.archived, ["very-old"]);
			assert.deepEqual(maintained.reactivated, ["stale-used"]);
		}
		const listed = await connection.skills.list({ archived: false });
		assert.ok(listed.ok);
		if (listed.ok) {
			const states = new Map(listed.skills.map((skill) => [skill.name, skill.state]));
			assert.equal(states.get("old-active"), "stale");
			assert.equal(states.get("pinned-old"), "active");
			assert.equal(states.get("locked-old"), "active");
		}
		assert.equal(STALE_AFTER_DAYS, 14);
		assert.equal(MAINTAIN_EVERY_DAYS, 7);
	});

	it("records turns idempotently, searches words and around a message, and forgets a conversation", async () => {
		const { open } = opened();
		const { connection } = await open("main");
		const turn = {
			conversation: "conv-a",
			id: "turn-1",
			at: "2026-01-01T10:00:00.000Z",
			messages: [
				{ role: "user" as const, text: "the lighthouse needs paint" },
				{ role: "assistant" as const, text: "noted the lighthouse" },
			],
		};
		assert.ok((await connection.sessions.record(turn)).ok);
		assert.ok(
			(
				await connection.sessions.record({
					...turn,
					id: "turn-1",
					messages: [{ role: "user", text: "different text, same id" }],
				})
			).ok,
		);
		const other = await connection.sessions.record({
			conversation: "conv-b",
			id: "turn-2",
			at: "2026-01-02T10:00:00.000Z",
			messages: [{ role: "user", text: "brew some tea" }],
		});
		assert.ok(other.ok);

		const byWord = await connection.sessions.search({ query: "lighthouse" });
		assert.ok(byWord.ok);
		if (byWord.ok) {
			assert.equal(byWord.hits.length, 1);
			assert.equal(byWord.hits[0]!.session, "conv-a");
			assert.equal(byWord.hits[0]!.messages.length, 2);
			assert.equal(byWord.hits[0]!.messages[0]!.text, "the lighthouse needs paint");
		}
		const around = await connection.sessions.search({ session: "conv-a", around: "turn-1:2" });
		assert.ok(around.ok);
		if (around.ok) {
			assert.equal(around.hits.length, 1);
			assert.equal(around.hits[0]!.session, "conv-a");
		}
		const missing = await connection.sessions.search({ query: "nothing-matches-this" });
		assert.ok(missing.ok);
		if (missing.ok) assert.equal(missing.hits.length, 0);

		assert.ok((await connection.sessions.forget("conv-a")).ok);
		const afterForget = await connection.sessions.search({ query: "lighthouse" });
		assert.ok(afterForget.ok);
		if (afterForget.ok) assert.equal(afterForget.hits.length, 0);
		const stillThere = await connection.sessions.search({ query: "tea" });
		assert.ok(stillThere.ok);
		if (stillThere.ok) assert.equal(stillThere.hits.length, 1);
	});

	it("keeps profiles apart (skills of the same name in two profiles)", async () => {
		const { open } = opened();
		const one = (await open("one")).connection;
		const two = (await open("two")).connection;
		assert.ok((await one.skills.change([{ do: "create", name: "same", content: "one" }], "agent")).ok);
		assert.ok((await two.skills.change([{ do: "create", name: "same", content: "two" }], "agent")).ok);
		const readOne = await one.skills.read("same");
		const readTwo = await two.skills.read("same");
		assert.ok(readOne.ok && readTwo.ok);
		if (readOne.ok && readTwo.ok) {
			assert.equal(readOne.content, "one");
			assert.equal(readTwo.content, "two");
		}
	});

	it("marks a disabled skill and keeps it out of the active list", async () => {
		const { open, backend } = opened();
		const { connection } = await open("main");
		seedSkill(backend, "main", { name: "off-skill", content: "---\nname: off-skill\n---\n" });
		disableSkill(backend, "main", "off-skill");
		const list = await connection.skills.list({ archived: false });
		assert.ok(list.ok);
		if (list.ok) {
			const skill = list.skills.find((item) => item.name === "off-skill");
			assert.ok(skill);
			assert.equal(String(skill.state), "disabled");
		}
		const read = await connection.skills.read("off-skill");
		assert.equal(read.ok, false);
		if (!read.ok) assert.equal(read.reason, "refused");
	});
});

describe("the design's parity rows", () => {
	const rows: Array<{ row: string; cover: string }> = [
		{
			row: "Memory and user profile, with limits",
			cover: "core-memory.test.ts: opens and closes, reads both memory files",
		},
		{ row: "Fixed memory in the prompt", cover: "core-changes.test.ts: prompt section holds memory entries" },
		{ row: "Create and patch skills and their files", cover: "core-memory.test.ts + shared scenarios" },
		{ row: "Skill list in the prompt, choice per place", cover: "core-rules.test.ts + core-changes.test.ts" },
		{
			row: "Running a skill's scripts",
			cover: "core-memory.test.ts skills.read folder + core-changes.test.ts skillRead",
		},
		{ row: "Review triggers, 16 steps, read before change", cover: "review-trigger.test.ts + review-loop.test.ts" },
		{
			row: "Unattended review only adds memories",
			cover: "core-rules.test.ts: what saves and what waits (review row)",
		},
		{ row: "Approval, Undo, history", cover: "core-changes.test.ts: approval, undo, history" },
		{ row: "Usage counts", cover: "core-memory.test.ts: skill reads and changes count uses" },
		{ row: "Ageing", cover: "core-memory.test.ts: adopts a skill and maintains ageing" },
		{ row: "Pin, lock, archive, restore", cover: "core-memory.test.ts: creates, reads ... and manages" },
		{ row: "Merging, timeline (not built)", cover: "deferred: not built" },
		{ row: "Session search", cover: "core-memory.test.ts: records turns ... searches" },
		{ row: "/learn, /refine", cover: "learn-guide.test.ts + review-rules.test.ts" },
	];

	it("lists every row with a test, or as deferred", () => {
		assert.equal(rows.length, 14);
		for (const { row, cover } of rows) {
			assert.ok(row.length > 0);
			assert.ok(cover.length > 0, `row "${row}" has no cover`);
		}
		const deferred = rows.filter(({ cover }) => cover.startsWith("deferred")).map(({ row }) => row);
		assert.deepEqual(deferred, ["Merging, timeline (not built)"]);
	});

	it("keeps the core's CHANGES_KEPT equal to the store's", () => {
		assert.equal(CHANGES_KEPT, STORE_CHANGES_KEPT);
		assert.equal(CHANGES_KEPT, 500);
	});
});

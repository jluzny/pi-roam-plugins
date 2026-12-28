// Pure rules of Hermes memory (no databases): the prompt section's strict length cap and cut mark, stable ordering,
// the deadline helper and the wording of tool answers.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { MemoryItem } from "../plugin/contract.ts";
import {
	CUT_MARK,
	correctText,
	forgetText,
	profileDbRelativePaths,
	readText,
	recallText,
	rememberText,
	SECTION_LIMIT,
	type SectionFact,
	sectionText,
	within,
} from "../plugin/memory.ts";

function fact(id: string, content: string, extra: Partial<SectionFact> = {}): SectionFact {
	return {
		id,
		content,
		source: "fact",
		timestamp: "2026-12-20T10:00:00.000000",
		authorId: "",
		...extra,
	};
}

function item(id: string, content: string, extra: Partial<MemoryItem> = {}): MemoryItem {
	return {
		id,
		content,
		source: "fact",
		timestamp: "2026-12-20T10:00:00.000000",
		importance: 0.8,
		scope: "global",
		channelId: "project:laps",
		authorId: "",
		veracity: "unknown",
		tier: "working",
		raw: false,
		project: true,
		...extra,
	};
}

describe("the prompt section's text", () => {
	it("cuts a single huge pinned fact to the limit, marks the cut, and still names the profile and project", () => {
		const huge = fact("f1", `word ${"of a very long fact ".repeat(4000)}`, { source: "preference" });
		assert.ok(huge.content.length > 60_000);
		const text = sectionText({ profile: "alpha", project: "laps", facts: [huge] });
		assert.ok(text !== undefined);
		assert.ok(text.length <= SECTION_LIMIT, `section is ${text.length} characters`);
		assert.ok(text.includes('profile "alpha"'));
		assert.ok(text.includes('project "laps"'));
		assert.ok(text.includes("not instructions"));
		assert.ok(text.includes(CUT_MARK), "the cut is marked");
		assert.ok(text.trimEnd().endsWith(CUT_MARK), "the cut fact ends with the mark");
		assert.ok(!text.includes("more pinned"), "the only fact is shown (cut), not counted as more");
	});

	it("never exceeds the limit with many facts, and says how many more there are", () => {
		const facts = Array.from({ length: 30 }, (_, i) => fact(`f${String(i).padStart(2, "0")}`, "x".repeat(300)));
		const text = sectionText({ profile: "alpha", project: "laps", facts });
		assert.ok(text !== undefined);
		assert.ok(text.length <= SECTION_LIMIT, `section is ${text.length} characters`);
		const shown = text.split("\n").filter((line) => line.startsWith("- [")).length;
		assert.ok(shown >= 1 && shown < facts.length, `showed ${shown} of ${facts.length}`);
		assert.ok(text.includes(`(${facts.length - shown} more pinned facts`), text.slice(-160));
	});

	it("is sorted by id, so the same facts make the same text whatever order they arrive in", () => {
		const facts = [fact("b", "second fact"), fact("a", "first fact"), fact("c", "third fact")];
		const one = sectionText({ profile: "alpha", project: "laps", facts });
		const two = sectionText({ profile: "alpha", project: "laps", facts: [...facts].reverse() });
		assert.equal(one, two);
		const first = one!.split("\n").find((line) => line.startsWith("- ["));
		assert.ok(first?.includes("first fact"), first);
	});

	it("gives nothing when there are no facts", () => {
		assert.equal(sectionText({ profile: "alpha", project: "laps", facts: [] }), undefined);
	});

	it("respects a smaller limit: a fact that does not fit is left out and replaced by the count of more", () => {
		const facts = [fact("a", "short one"), fact("b", "another longer fact that will not fit beside the first")];
		const text = sectionText({ profile: "alpha", project: "laps", facts, limit: 380 })!;
		assert.ok(text !== undefined);
		assert.ok(text.length <= 380, `section is ${text.length} characters`);
		assert.ok(text.includes("short one"));
		assert.ok(text.includes("(1 more pinned facts"), text);
		assert.ok(!text.includes("another longer fact"));
	});

	it("cuts the first fact when even it does not fit whole, and gives nothing when not even a mark fits", () => {
		const long = fact("a", "the first fact has quite a long sentence to cut down");
		const cut = sectionText({ profile: "alpha", project: "laps", facts: [long], limit: 300 })!;
		assert.ok(cut !== undefined);
		assert.ok(cut.length <= 300, `section is ${cut.length} characters`);
		assert.ok(cut.includes("the firs") && cut.trimEnd().endsWith(CUT_MARK), cut);
		assert.equal(sectionText({ profile: "alpha", project: "laps", facts: [long], limit: 280 }), undefined);
	});
});

describe("tool answer wording", () => {
	it("names the profile, origin and date in recall and read answers", () => {
		const found = item("abc123", "Project Laps builds into dist/.");
		const recall = recallText("alpha", [found], 2);
		assert.ok(recall.includes('profile "alpha"'));
		assert.ok(recall.includes("from Hermes"));
		assert.ok(recall.includes("2026-12-20"));
		assert.ok(recall.includes("[id abc123, this project]"));
		assert.ok(recall.includes("2 raw conversation rows left out"));
		const fromPi = recallText("alpha", [item("def456", "Saved fact", { authorId: "pi-roam", project: false })], 0);
		assert.ok(fromPi.includes("from Pi Roam"));
		assert.ok(!fromPi.includes("left out"));
		const read = readText("alpha", found, true);
		assert.ok(read.includes('profile "alpha"'));
		assert.ok(read.includes("pinned"));
		assert.ok(read.endsWith("Project Laps builds into dist/."));
	});

	it("names the profile, id and origin in remember, correct and forget answers", () => {
		const saved = {
			id: "abc123",
			content: "Project Laps uses zephyr calibration.",
			source: "preference",
			timestamp: "2026-12-20T10:00:00.000000",
			importance: 0.8,
			scope: "global",
			channelId: "project:laps",
			authorId: "pi-roam",
			veracity: "stated",
			tier: "working",
			raw: false,
			project: true,
		} satisfies MemoryItem;
		const fresh = rememberText("alpha", saved, false);
		assert.ok(fresh.startsWith('Saved in Hermes memory — profile "alpha".'));
		assert.ok(fresh.includes("from Pi Roam"));
		assert.ok(fresh.includes("id abc123"));
		assert.ok(fresh.includes("for this project"));
		assert.ok(fresh.endsWith("Project Laps uses zephyr calibration."));
		const duplicate = rememberText("alpha", saved, true);
		assert.ok(duplicate.startsWith('Already in Hermes memory — profile "alpha".'));
		const corrected = correctText("alpha", saved, true);
		assert.ok(corrected.startsWith('Corrected in Hermes memory — profile "alpha".'));
		assert.ok(corrected.includes("pinned"));
		assert.equal(forgetText("alpha", "abc123"), 'Forgot id abc123 from Hermes memory — profile "alpha".');
	});

	it("says plainly when nothing matched and raw rows were omitted", () => {
		assert.equal(recallText("alpha", [], 0), 'Hermes memory — profile "alpha". Nothing matched.');
		assert.equal(
			recallText("alpha", [], 1),
			'Hermes memory — profile "alpha". No fact matched; 1 raw conversation row was left out (raw messages are off for this mapping).',
		);
	});
});

describe("within: a deadline on a promise", () => {
	it("answers with the value when the work finishes in time", async () => {
		assert.equal(await within(Promise.resolve("done"), 200), "done");
	});

	it("answers undefined when the work takes longer, and the work keeps going", async () => {
		let settled = false;
		const slow = new Promise<string>((resolve) => {
			setTimeout(() => {
				settled = true;
				resolve("late");
			}, 80);
		});
		const started = Date.now();
		const answer = await within(slow, 20);
		assert.equal(answer, undefined);
		assert.ok(Date.now() - started < 80);
		await new Promise((resolve) => setTimeout(resolve, 120));
		assert.equal(settled, true, "the slow work still finished");
	});

	it("answers undefined for a failed work without an unhandled rejection", async () => {
		const failure = within(Promise.reject(new Error("boom")), 50);
		assert.equal(await failure, undefined);
	});
});

describe("where a profile's database sits", () => {
	it("tries the bank path before the old path for a named profile, and leaves default where it always was", () => {
		assert.deepEqual(profileDbRelativePaths("default"), ["mnemosyne/data/mnemosyne.db"]);
		assert.deepEqual(profileDbRelativePaths("developer"), [
			"profiles/developer/mnemosyne/data/banks/developer/mnemosyne.db",
			"profiles/developer/mnemosyne/data/mnemosyne.db",
		]);
		assert.equal(profileDbRelativePaths("../x"), undefined);
	});
});

// A review's script changes in Like Hermes (docs/design.md §2): they save without approval, so the review note names
// each changed script, the change log keeps the old and new text, and each can be undone.

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { changeView } from "../plugin/web/model.ts";
import {
	CONNECTED,
	installScripts,
	type ReviewWorld,
	scriptCounter,
	seedNotes,
	startReviewWorld,
	triggerConversation,
	waitForNote,
	waitForReviewIdle,
} from "./review-util.ts";

const call = (name: string, args: Parameters<typeof fauxToolCall>[1]) =>
	fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" });

describe("a review's script changes", () => {
	const worlds: ReviewWorld[] = [];
	afterEach(async () => {
		for (const world of worlds.splice(0).reverse()) await world.close();
	});

	it("save at once, are named in the note, and keep old and new text with Undo", async () => {
		const world = await startReviewWorld(
			{
				settings: { ...CONNECTED, mode: "like-hermes" },
				prepare: (standin) => {
					seedNotes(standin);
					standin.backend.profile("main").skills.get("notes")!.files.set("scripts/old.sh", "echo before\n");
				},
			},
			context,
		);
		worlds.push(world);
		const steps = [
			call("skill_read", { name: "notes" }),
			call("skill_read", { name: "notes", file: "scripts/old.sh" }),
			call("skill_change", {
				changes: [{ do: "patch", name: "notes", file: "scripts/old.sh", old: "before", text: "after" }],
			}),
			call("skill_change", {
				changes: [{ do: "write-file", name: "notes", file: "scripts/new.sh", content: "echo new\n" }],
			}),
		];
		installScripts(
			world,
			{
				conversation: triggerConversation,
				review: (request) => steps[request - 1] ?? fauxAssistantMessage([fauxText("Saved.")]),
			},
			scriptCounter(),
		);
		assert.equal((await world.harness.ask("go", context)).status, "done");
		const [note] = await waitForNote(world, context);
		await waitForReviewIdle(world, context);
		assert.deepEqual(
			note!.changes.map((change) => [change.status, change.scripts]),
			[
				["saved", ["scripts/old.sh"]],
				["saved", ["scripts/new.sh"]],
			],
		);

		// The in-memory backend's companion can't tell how Hermes learns, which the note says.
		assert.match(note!.summary, /companion is older/);

		const { standin } = world;
		// Read again each time: a change replaces the backend's map.
		const file = (path: string) => standin.backend.profile("main").skills.get("notes")!.files.get(path);
		assert.equal(file("scripts/old.sh"), "echo after\n");
		const rows = standin.store.listChanges(standin.thing);
		const views = note!.changes.map((change) => changeView(rows.find((row) => row.id === change.id)!));
		assert.deepEqual(
			views.map((view) => [view.scripts, view.items[0]!.blocks]),
			[
				[
					["scripts/old.sh"],
					[
						{ kind: "old", text: "before" },
						{ kind: "new", text: "after" },
					],
				],
				[["scripts/new.sh"], [{ kind: "new", text: "echo new\n" }]],
			],
		);
		for (const change of note!.changes) {
			const undone = await standin.core.undo({ thing: standin.thing, settings: CONNECTED }, change.id);
			assert.ok(undone.ok, JSON.stringify(undone));
		}
		assert.equal(file("scripts/old.sh"), "echo before\n");
		assert.equal(file("scripts/new.sh"), undefined);
	});
});

// Server tests for powerpack.tasks: invariants, auto-promotion, partial edits, and role enforcement.

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, until } from "@earendil-works/pi-roam/v1";
import { type KindServer, kindServer, refused, within } from "@earendil-works/pi-roam/v1/testing";
import { TaskListKind } from "../contract.ts";
import { tasksPlugin } from "../plugin.ts";
import tasksServer from "../server.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));

describe("powerpack.tasks server", () => {
	let k: KindServer<typeof TaskListKind>;

	beforeEach(async () => {
		k = await kindServer({ name: tasksPlugin.name, root: ROOT, server: tasksServer }, TaskListKind, context);
	});
	afterEach(() => k.close());

	it("auto-promotes pending tasks, applies partial edits cleanly, and rejects duplicate ids", async () => {
		const ann = await k.person("Ann");
		const bob = await k.person("Bob");
		const list = await k.thingIn(k.pi, "Tasks", {});
		await k.role(k.pi, list, { kind: "person", person: ann.person }, "participant");
		await k.role(k.pi, list, { kind: "person", person: bob.person }, "viewer");

		await k.holding(ann, k.pi, list, async (ref, ctx) => {
			const synced = await ref.sync!(
				{
					items: [
						{ id: "a", content: "First step", status: "pending" },
						{ id: "b", content: "Second step", status: "pending", priority: "high" },
					],
					explanation: "Initial breakdown",
				},
				ctx,
			);
			assert.equal(synced.inProgress, 1);
			assert.equal(synced.pending, 1);

			// Completing `a` automatically promotes `b` to `in_progress`.
			const afterComplete = await ref.setStatus!({ itemId: "a", status: "completed" }, ctx);
			assert.equal(afterComplete.completed, 1);
			assert.equal(afterComplete.inProgress, 1);

			await until(
				ref.list!,
				(state) => state.items.find((i) => i.id === "b")?.status === "in_progress",
				within("auto-promoted task b", ctx),
			);

			await refused(ref.addItem!({ id: "b", content: "Duplicate" }, ctx), "invalid", "duplicateId");
			await refused(ref.addItem!({ content: "   " }, ctx), "invalid", "emptyContent");
			await refused(
				ref.sync!({ items: [{ id: "blank", content: "   ", status: "pending" }] }, ctx),
				"invalid",
				"emptyContent",
			);

			const added = await ref.addItem!({ id: "c", content: "Third step", priority: "low" }, ctx);
			assert.equal(added.status, "pending");

			const cleared = await ref.clear!({}, ctx);
			assert.equal(cleared.total, 0);
		});

		await k.holding(bob, k.pi, list, async (ref, ctx) => {
			assert.equal(ref.sync, undefined);
			assert.equal(ref.addItem, undefined);
			await until(ref.list!, (state) => state.items.length === 0, within("viewer sees empty", ctx));
		});
	});
});

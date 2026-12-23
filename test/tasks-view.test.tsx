// Page stand-ins UI test for powerpack.tasks: renders TaskListView, adds and advances tasks, and respects Read-only grants.

import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context, epochNow } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns, standIn, standInValue } from "@earendil-works/pi-roam/v1/testing/page";
import { PageView, usePageView } from "@earendil-works/pi-roam/v1/web";
import { waitFor } from "@testing-library/dom";
import { summarizeTasks, TaskListKind, type TaskListState, TaskListView } from "../contract.ts";
import tasksWeb from "../web.tsx";

const pi = ids.workspace("pi");
const listId = ids.thing("tl1", TaskListKind);

function Page() {
	return <PageView current page={usePageView()} />;
}

describe("powerpack.tasks TaskListView", () => {
	let page: PageStandIns;
	beforeEach(async () => {
		const state = standInValue<TaskListState>({
			items: [
				{
					id: "t1",
					content: "Write tests",
					status: "in_progress",
					priority: "high",
					updatedAt: epochNow(),
				},
			],
			updatedAt: epochNow(),
		});

		page = await pageStandIns(
			{
				tree: {
					workspace: pi,
					kind: ids.kind("pi.things.pi"),
					name: "Root",
					things: [{ thing: listId, kind: TaskListKind.name, name: "Tasks", ticks: ["read", "write"] }],
				},
				serve: [
					standIn(TaskListKind, ({ self }) => ({
						list: () => state.watch(self),
						setStatus: async ({ itemId, status }) => {
							const nextItems = state.value.items.map((item) =>
								item.id === itemId ? { ...item, status, updatedAt: epochNow() } : item,
							);
							state.set({ ...state.value, items: nextItems, updatedAt: epochNow() });
							return summarizeTasks(nextItems);
						},
						addItem: async ({ content }) => {
							const created = {
								id: `t${state.value.items.length + 1}`,
								content,
								status: "pending" as const,
								priority: "medium" as const,
								updatedAt: epochNow(),
							};
							state.set({ ...state.value, items: [...state.value.items, created], updatedAt: epochNow() });
							return created;
						},
						clear: async () => {
							state.set({ items: [], updatedAt: epochNow() });
							return summarizeTasks([]);
						},
						sync: async () => summarizeTasks(state.value.items),
						setPriority: async () => summarizeTasks(state.value.items),
						removeItem: async () => summarizeTasks(state.value.items),
					})),
				],
				builtIns: ["things", "transcript", "mentions", "preferences"],
				facets: [{ name: "powerpack.tasks", facet: tasksWeb }],
				address: `/w/${pi}/t/${listId}?view=${TaskListView}`,
			},
			context,
		);
		page.render(<Page />);
	});
	afterEach(() => page.close(context));

	it("renders live tasks, advances status, and hides edit buttons when downgraded to Read", async () => {
		await page.screen.findByText("Write tests");
		await page.screen.findByText("0/1 tasks");

		await page.user.click(await page.screen.findByRole("button", { name: "Advance" }));
		await page.screen.findByText("1/1 tasks");

		page.behavior.setTicks(listId, ["read"]);
		await waitFor(() => assert.ok(page.screen.queryByRole("button", { name: "Advance" }) === null));
		assert.deepEqual(page.errors, []);
	});
});

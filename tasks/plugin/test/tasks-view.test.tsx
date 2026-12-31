// Page stand-in tests for powerpack.tasks: the task list's states, actions, keyboard focus and read-only view.

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context, epochNow } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns, standIn, standInValue } from "@earendil-works/pi-roam/v1/testing/page";
import { PageView, usePageView } from "@earendil-works/pi-roam/v1/web";
import type { SidePartProps } from "@earendil-works/pi-roam/v1/web/transcript";
import { waitFor } from "@testing-library/dom";
import {
	summarizeTasks,
	type TaskItem,
	TaskListKind,
	type TaskListState,
	TaskListView,
	type TaskPriority,
	type TaskStatus,
} from "../contract.ts";
import tasksWeb, { countTasks, TasksHeaderPill, TasksSidePane } from "../web.tsx";

const pi = ids.workspace("pi");
const listId = ids.thing("tl1", TaskListKind);

function Page() {
	return <PageView current page={usePageView()} />;
}

function task(
	id: string,
	content: string,
	status: TaskStatus,
	priority: TaskPriority = "medium",
	note?: string,
): TaskItem {
	return {
		id,
		content,
		status,
		priority,
		...(note === undefined ? {} : { note }),
		updatedAt: epochNow(),
	};
}

const HARBOR_EXPLANATION = "Plan for the Harbor user guide";
const HARBOR_ITEMS: readonly TaskItem[] = [
	task("t1", "Outline the user guide", "completed", "high"),
	task("t2", "Write the signing-in and setup steps", "completed", "medium", "Drafted in the shared folder."),
	task("t3", "Write the booking walkthrough", "in_progress", "high"),
	task("t4", "Explain deposits and payments", "blocked", "medium", "Waiting on the accounts team."),
	task(
		"t5",
		"Add a troubleshooting section, covering the harbour office's opening hours, the booking calendar's quiet weeks, and what to do when the manifest check fails at the quay",
		"pending",
		"low",
		"Ask the quay office for the current wording.",
	),
	task("t6", "Draft a press release", "cancelled", "medium"),
];

type MethodName = "addItem" | "setStatus" | "setPriority" | "removeItem" | "clear";
type Call = { readonly method: string; readonly args: Record<string, unknown> };

type ListHarness = {
	readonly page: PageStandIns;
	readonly calls: Call[];
	readonly hold: Partial<Record<MethodName, Promise<void>>>;
	readonly fail: Partial<Record<MethodName, string>>;
};

type OpenOptions = {
	readonly items?: readonly TaskItem[];
	readonly explanation?: string;
	readonly ticks?: readonly string[];
	readonly failHolds?: string;
};

let opened: ListHarness | undefined;

afterEach(async () => {
	const current = opened;
	opened = undefined;
	if (current !== undefined) await current.page.close(context);
});

function deferred() {
	let resolve!: () => void;
	const promise = new Promise<void>((done) => {
		resolve = done;
	});
	return { promise, resolve };
}

async function openList(options: OpenOptions = {}): Promise<ListHarness> {
	const state = standInValue<TaskListState>({
		items: [...(options.items ?? [])],
		...(options.explanation === undefined ? {} : { explanation: options.explanation }),
		updatedAt: epochNow(),
	});
	const calls: Call[] = [];
	const hold: Partial<Record<MethodName, Promise<void>>> = {};
	const fail: Partial<Record<MethodName, string>> = {};
	let nextId = 100;

	const before = async (method: MethodName, args: Record<string, unknown>) => {
		calls.push({ method, args });
		const waiting = hold[method];
		if (waiting !== undefined) await waiting;
		const problem = fail[method];
		if (problem !== undefined) throw new Error(problem);
	};
	const update = (items: readonly TaskItem[], explanation = state.value.explanation) => {
		state.set({
			items: [...items],
			...(explanation === undefined ? {} : { explanation }),
			updatedAt: epochNow(),
		});
	};

	const page = await pageStandIns(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				things: [
					{
						thing: listId,
						kind: TaskListKind.name,
						name: "Tasks",
						ticks: options.ticks ?? ["read", "write"],
					},
				],
			},
			serve: [
				standIn(TaskListKind, ({ self }) => ({
					list: () => state.watch(self),
					addItem: async ({ content, priority, note }) => {
						await before("addItem", { content, priority, note });
						const created: TaskItem = {
							id: `t${nextId++}`,
							content,
							status: "pending",
							priority: priority ?? "medium",
							...(note === undefined ? {} : { note }),
							updatedAt: epochNow(),
						};
						update([...state.value.items, created]);
						return created;
					},
					setStatus: async ({ itemId, status, note }) => {
						await before("setStatus", { itemId, status, note });
						const next = state.value.items.map((item) =>
							item.id === itemId
								? {
										...item,
										status,
										...(note === undefined ? {} : { note }),
										updatedAt: epochNow(),
									}
								: item,
						);
						update(next);
						return summarizeTasks(next);
					},
					setPriority: async ({ itemId, priority }) => {
						await before("setPriority", { itemId, priority });
						const next = state.value.items.map((item) =>
							item.id === itemId ? { ...item, priority, updatedAt: epochNow() } : item,
						);
						update(next);
						return summarizeTasks(next);
					},
					removeItem: async ({ itemId }) => {
						await before("removeItem", { itemId });
						const next = state.value.items.filter((item) => item.id !== itemId);
						update(next);
						return summarizeTasks(next);
					},
					clear: async () => {
						await before("clear", {});
						update([]);
						return summarizeTasks([]);
					},
					sync: async () => summarizeTasks(state.value.items),
				})),
			],
			builtIns: ["things", "transcript", "mentions", "preferences"],
			facets: [{ name: "powerpack.tasks", facet: tasksWeb }],
			address: `/w/${pi}/t/${listId}?view=${TaskListView}`,
		},
		context,
	);
	if (options.failHolds !== undefined) page.behavior.failHolds(TaskListKind, options.failHolds);
	opened = { page, calls, hold, fail };
	page.render(<Page />);
	return opened;
}

function rowOf(id: string): HTMLElement {
	const row = document.querySelector<HTMLElement>(`[data-task-item="${id}"]`);
	assert.notEqual(row, null, `row ${id} is drawn`);
	return row!;
}

function isDisabled(element: HTMLElement): boolean {
	if (element.hasAttribute("disabled")) return true;
	return element.getAttribute("aria-disabled") === "true";
}

/** Focus moves are not DOM mutations, so wait in real time for the element to take it. */
async function expectFocus(element: HTMLElement | null) {
	for (let tries = 0; tries < 50; tries += 1) {
		if (document.activeElement === element) return;
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
	assert.equal(document.activeElement, element);
}

describe("powerpack.tasks TaskListView", () => {
	it("counts only tasks that count toward progress", () => {
		assert.deepEqual(countTasks(HARBOR_ITEMS), { done: 2, total: 5, percent: 40 });
		assert.deepEqual(countTasks([task("a", "Done", "completed"), task("b", "Open", "in_progress")]), {
			done: 1,
			total: 2,
			percent: 50,
		});
		assert.deepEqual(countTasks([task("c", "Dropped", "cancelled")]), { done: 0, total: 0, percent: 0 });
		assert.deepEqual(countTasks([]), { done: 0, total: 0, percent: 0 });
	});

	it("shows the explanation, progress and row states without status words on plain tasks", async () => {
		const { page } = await openList({ items: HARBOR_ITEMS, explanation: HARBOR_EXPLANATION });
		await page.screen.findByText("Outline the user guide");

		assert.notEqual(page.screen.getByText(HARBOR_EXPLANATION).getAttribute("data-task-explanation"), null);
		assert.ok(page.screen.getByText("2 of 5 tasks done"));
		assert.ok(page.screen.getByText("40%"));
		const meter = page.screen.getByRole("meter", { name: "2 of 5 tasks done" });
		assert.equal(meter.getAttribute("aria-valuenow"), "2");

		assert.equal(page.screen.getAllByRole("listitem").length, 6);
		assert.ok(page.screen.getByRole("checkbox", { name: "Outline the user guide", checked: true }));
		assert.ok(page.screen.getByRole("checkbox", { name: "Write the signing-in and setup steps", checked: true }));
		assert.equal(isDisabled(page.screen.getByRole("checkbox", { name: "Draft a press release" })), true);

		// No status words on plain tasks; the special ones carry a label or a mark and hidden words for readers.
		assert.equal(page.screen.queryByText("Pending"), null);
		assert.equal(page.screen.queryByText("Completed"), null);
		const inProgress = rowOf("t3");
		assert.notEqual(inProgress.querySelector("[data-task-in-progress]"), null);
		assert.ok(page.screen.getByText("In progress"));
		const blocked = rowOf("t4");
		assert.equal(blocked.querySelector("[data-task-blocked]")?.textContent, "Blocked");
		const cancelled = rowOf("t6");
		assert.ok(page.screen.getByText("Cancelled"));
		assert.equal(cancelled.getAttribute("data-task-status"), "cancelled");

		// High only on high tasks; notes under their tasks; the long task wraps inside the card.
		assert.equal(page.screen.getAllByText("High").length, 2);
		assert.equal(page.screen.queryByText("Medium"), null);
		assert.equal(page.screen.queryByText("Low"), null);
		assert.ok(page.screen.getByText("Drafted in the shared folder."));
		assert.ok(page.screen.getByText("Waiting on the accounts team."));
		assert.ok(page.screen.getByText(/Add a troubleshooting section/, { exact: false }));

		for (const item of HARBOR_ITEMS) {
			const row = rowOf(item.id);
			const button = row.querySelector("[data-task-more]");
			assert.notEqual(button, null, `row ${item.id} has a menu button`);
			assert.equal(button?.getAttribute("aria-label"), `Actions for “${item.content}”`);
		}
		assert.deepEqual(page.errors, []);
	});

	it("ticks tasks done and back, and shows a pending tick as disabled", async () => {
		const { page, calls, hold } = await openList({ items: HARBOR_ITEMS, explanation: HARBOR_EXPLANATION });
		await page.screen.findByText("Outline the user guide");

		const booking = page.screen.getByRole("checkbox", { name: "Write the booking walkthrough" });
		await page.user.click(booking);
		await page.screen.findByText("3 of 5 tasks done");
		assert.ok(page.screen.getByText("60%"));
		assert.deepEqual(calls.at(-1), {
			method: "setStatus",
			args: { itemId: "t3", status: "completed", note: undefined },
		});

		// A blocked task ticked becomes completed too.
		await page.user.click(page.screen.getByRole("checkbox", { name: "Explain deposits and payments" }));
		await page.screen.findByText("4 of 5 tasks done");
		assert.deepEqual(calls.at(-1)?.args, { itemId: "t4", status: "completed", note: undefined });

		// Unticking a completed task puts it back to pending.
		await page.user.click(page.screen.getByRole("checkbox", { name: "Outline the user guide" }));
		await page.screen.findByText("3 of 5 tasks done");
		assert.deepEqual(calls.at(-1)?.args, { itemId: "t1", status: "pending", note: undefined });

		// A cancelled task cannot be ticked.
		const count = calls.length;
		await page.user.click(page.screen.getByRole("checkbox", { name: "Draft a press release" }));
		assert.equal(calls.length, count);

		// While a tick is out the checkboxes are disabled; done, they are back.
		const gate = deferred();
		hold.setStatus = gate.promise;
		try {
			await page.user.click(page.screen.getByRole("checkbox", { name: "Write the booking walkthrough" }));
			await waitFor(() => assert.equal(isDisabled(booking), true));
			assert.equal(rowOf("t3").getAttribute("aria-busy"), "true");
		} finally {
			gate.resolve();
			hold.setStatus = undefined;
		}
		await page.screen.findByText("2 of 5 tasks done");
		await waitFor(() => assert.equal(isDisabled(booking), false));
		assert.deepEqual(page.errors, []);
	});

	it("marks progress, blocks, cancels and restores, sets priority and removes from the row menu", async () => {
		const { page, calls } = await openList({
			items: [
				task("a", "Write the walkthrough", "pending", "medium"),
				task("b", "Explain deposits", "pending", "low"),
				task("c", "Add a note", "completed", "high"),
			],
		});
		await page.screen.findByText("Write the walkthrough");
		const trigger = page.screen.getByRole("button", { name: "Actions for “Write the walkthrough”" });

		const choose = async (name: string | RegExp) => {
			await page.user.click(trigger);
			const item = await page.screen.findByRole("menuitem", { name });
			await page.user.click(item);
		};
		const waitStatus = async (status: string) => {
			await waitFor(() => assert.equal(rowOf("a").getAttribute("data-task-status"), status));
		};

		await choose("Mark in progress");
		await waitStatus("in_progress");
		assert.deepEqual(calls.at(-1), {
			method: "setStatus",
			args: { itemId: "a", status: "in_progress", note: undefined },
		});
		await expectFocus(trigger);
		assert.notEqual(rowOf("a").querySelector("[data-task-in-progress]"), null);
		assert.equal(rowOf("a").querySelector("[data-task-blocked]"), null);

		// Once in progress there is no Mark in progress item.
		await page.user.click(trigger);
		await page.screen.findByRole("menuitem", { name: "Block" });
		assert.equal(page.screen.queryByRole("menuitem", { name: "Mark in progress" }), null);
		await page.user.click(page.screen.getByRole("menuitem", { name: "Block" }));
		await waitStatus("blocked");
		assert.equal(rowOf("a").querySelector("[data-task-blocked]")?.textContent, "Blocked");
		await expectFocus(trigger);

		await choose("Unblock");
		await waitStatus("pending");
		assert.equal(rowOf("a").querySelector("[data-task-blocked]"), null);

		await choose("Cancel");
		await waitStatus("cancelled");
		assert.equal(isDisabled(page.screen.getByRole("checkbox", { name: "Write the walkthrough" })), true);
		assert.ok(page.screen.getByText("Cancelled"));
		await expectFocus(trigger);

		// Cancelled tasks offer Restore, and no status moves.
		await page.user.click(trigger);
		await page.screen.findByRole("menuitem", { name: "Restore" });
		assert.equal(page.screen.queryByRole("menuitem", { name: "Block" }), null);
		assert.equal(page.screen.queryByRole("menuitem", { name: "Cancel" }), null);
		await page.user.click(page.screen.getByRole("menuitem", { name: "Restore" }));
		await waitStatus("pending");
		await expectFocus(trigger);

		// The current priority is marked in the menu; picking another sets it and labels high only.
		await page.user.click(trigger);
		const medium = await page.screen.findByRole("menuitem", { name: /Medium/ });
		assert.notEqual(medium.getAttribute("data-task-current"), null);
		assert.equal(
			(await page.screen.findByRole("menuitem", { name: /High/ })).getAttribute("data-task-current"),
			null,
		);
		await page.user.click(page.screen.getByRole("menuitem", { name: /High/ }));
		await waitFor(() => assert.equal(rowOf("a").getAttribute("data-task-priority"), "high"));
		assert.equal(rowOf("a").querySelector("[data-task-high]")?.textContent, "High");
		assert.deepEqual(calls.at(-1), { method: "setPriority", args: { itemId: "a", priority: "high" } });
		await expectFocus(trigger);

		// Remove takes the row away and moves the focus to the next row's menu button.
		const next = page.screen.getByRole("button", { name: "Actions for “Explain deposits”" });
		await choose("Remove");
		await waitFor(() => assert.equal(document.querySelector('[data-task-item="a"]'), null));
		assert.deepEqual(calls.at(-1), { method: "removeItem", args: { itemId: "a" } });
		await expectFocus(next);

		// Removing the remaining rows moves the focus on; the last one falls back to the add line.
		const middle = page.screen.getByRole("button", { name: "Actions for “Explain deposits”" });
		await page.user.click(middle);
		await page.user.click(await page.screen.findByRole("menuitem", { name: "Remove" }));
		await waitFor(() => assert.equal(document.querySelector('[data-task-item="b"]'), null));
		const last = page.screen.getByRole("button", { name: "Actions for “Add a note”" });
		await expectFocus(last);
		await page.user.click(last);
		await page.user.click(await page.screen.findByRole("menuitem", { name: "Remove" }));
		await waitFor(() => assert.equal(document.querySelector('[data-task-item="c"]'), null));
		await expectFocus(page.screen.getByRole("textbox", { name: "Add a task" }));
		assert.deepEqual(page.errors, []);
	});

	it("filters to open tasks and says so when everything is hidden", async () => {
		const { page } = await openList({ items: HARBOR_ITEMS, explanation: HARBOR_EXPLANATION });
		await page.screen.findByText("Outline the user guide");

		const toggle = page.screen.getByRole("switch", { name: "Only open tasks" });
		assert.equal(toggle.getAttribute("aria-checked"), "false");
		await page.user.click(toggle);
		await waitFor(() => assert.equal(page.screen.queryByText("Outline the user guide"), null));
		assert.equal(page.screen.queryByText("Draft a press release"), null);
		assert.equal(page.screen.queryByText("Write the signing-in and setup steps"), null);
		assert.notEqual(page.screen.queryByText("Write the booking walkthrough"), null);
		assert.notEqual(page.screen.queryByText("Explain deposits and payments"), null);
		// The numbers are of the whole list, not of what the switch shows.
		assert.ok(page.screen.getByText("2 of 5 tasks done"));
		assert.ok(page.screen.getByText("40%"));
		assert.equal(toggle.getAttribute("aria-checked"), "true");
		assert.deepEqual(page.errors, []);

		await page.close(context);
		opened = undefined;
		const other = await openList({
			items: [task("x", "Done task", "completed"), task("y", "Dropped task", "cancelled")],
		});
		await other.page.screen.findByText("Done task");
		assert.ok(other.page.screen.getByText("1 of 1 tasks done"));
		assert.ok(other.page.screen.getByText("100%"));
		await other.page.user.click(other.page.screen.getByRole("switch", { name: "Only open tasks" }));
		await other.page.screen.findByText("No open tasks.");
		assert.equal(other.page.screen.queryByText("Done task"), null);
		assert.notEqual(other.page.screen.queryByRole("switch", { name: "Only open tasks" }), null);
		await other.page.user.click(other.page.screen.getByRole("switch", { name: "Only open tasks" }));
		await other.page.screen.findByText("Done task");
	});

	it("shows nothing to count when every task is cancelled", async () => {
		const { page } = await openList({ items: [task("c", "Dropped task", "cancelled")] });
		await page.screen.findByText("Dropped task");
		assert.equal(document.querySelector("[data-task-progress]"), null);
		assert.equal(page.screen.queryByText(/tasks done/), null);
		assert.equal(page.screen.queryByRole("meter"), null);
		assert.equal(page.screen.queryByRole("switch", { name: "Only open tasks" }) !== null, true);
		assert.deepEqual(page.errors, []);
	});

	it("adds a task on Enter, keeps the draft on failure and disables the field while pending", async () => {
		const { page, calls, hold, fail } = await openList({ items: [] });
		await page.screen.findByText("No tasks yet.");
		const input = page.screen.getByRole("textbox", { name: "Add a task" }) as HTMLInputElement;

		await page.user.type(input, "Book the ferry");
		await page.user.keyboard("{Enter}");
		await page.screen.findByText("Book the ferry");
		await waitFor(() =>
			assert.equal((page.screen.getByRole("textbox", { name: "Add a task" }) as HTMLInputElement).value, ""),
		);
		assert.deepEqual(
			calls.filter((call) => call.method === "addItem").map((call) => call.args.content),
			["Book the ferry"],
		);
		const added = calls.filter((call) => call.method === "addItem").length;

		// An empty or blank line adds nothing.
		await page.user.type(input, "   ");
		await page.user.keyboard("{Enter}");
		assert.equal(calls.filter((call) => call.method === "addItem").length, added);
		await page.user.clear(input);

		// While the add is out the field is disabled.
		const gate = deferred();
		hold.addItem = gate.promise;
		await page.user.type(input, "Pack the manifest");
		await page.user.keyboard("{Enter}");
		await waitFor(() =>
			assert.equal((page.screen.getByRole("textbox", { name: "Add a task" }) as HTMLInputElement).disabled, true),
		);
		gate.resolve();
		hold.addItem = undefined;
		await page.screen.findByText("Pack the manifest");
		await waitFor(() =>
			assert.equal((page.screen.getByRole("textbox", { name: "Add a task" }) as HTMLInputElement).disabled, false),
		);

		// A failure shows the message and keeps what was typed.
		fail.addItem = "A task list can hold at most 64 items.";
		const field = page.screen.getByRole("textbox", { name: "Add a task" }) as HTMLInputElement;
		await page.user.type(field, "One too many");
		await page.user.keyboard("{Enter}");
		await page.screen.findByText("A task list can hold at most 64 items.");
		assert.equal(
			(page.screen.getByRole("textbox", { name: "Add a task" }) as HTMLInputElement).value,
			"One too many",
		);
		assert.deepEqual(page.errors, []);
	});

	it("asks before clearing the list, and shows a failed clear in the confirmation", async () => {
		const { page, calls, fail } = await openList({ items: HARBOR_ITEMS, explanation: HARBOR_EXPLANATION });
		await page.screen.findByText("Outline the user guide");

		const openClear = async () => {
			await page.user.click(page.screen.getByRole("button", { name: "List actions" }));
			await page.user.click(await page.screen.findByRole("menuitem", { name: "Clear all" }));
			await page.screen.findByText("Clear all tasks?");
		};

		await openClear();
		const cancel = document.querySelector<HTMLElement>("[data-things-confirm-cancel]");
		assert.notEqual(cancel, null);
		await page.user.click(cancel!);
		await waitFor(() => assert.equal(page.screen.queryByText("Clear all tasks?"), null));
		assert.equal(
			calls.some((call) => call.method === "clear"),
			false,
		);
		assert.notEqual(page.screen.queryByText("Outline the user guide"), null);

		// A failed clear says why in the confirmation, which stays open.
		await openClear();
		fail.clear = "Only an owner can clear this list.";
		await page.user.click(document.querySelector<HTMLElement>("[data-things-confirm-go]")!);
		await page.screen.findByText("Only an owner can clear this list.");
		assert.notEqual(page.screen.queryByText("Outline the user guide"), null);
		fail.clear = undefined;
		await page.user.click(
			document.querySelector<HTMLElement>("[data-tasks-clear-confirm] [data-things-confirm-cancel]")!,
		);
		await waitFor(() => assert.equal(page.screen.queryByText("Clear all tasks?"), null));

		// Confirming clears the list to its empty state.
		await openClear();
		await page.user.click(document.querySelector<HTMLElement>("[data-things-confirm-go]")!);
		await page.screen.findByText("No tasks yet.");
		await waitFor(() => assert.equal(document.querySelector("[data-task-progress]"), null));
		assert.equal(page.screen.queryByRole("switch", { name: "Only open tasks" }), null);
		assert.equal(page.screen.queryByRole("button", { name: "List actions" }), null);
		assert.notEqual(page.screen.queryByRole("textbox", { name: "Add a task" }), null);
		assert.equal(calls.at(-1)?.method, "clear");
		assert.deepEqual(page.errors, []);
	});

	it("shows state without edit controls when read-only, and when downgraded live", async () => {
		const { page } = await openList({ items: HARBOR_ITEMS, explanation: HARBOR_EXPLANATION, ticks: ["read"] });
		await page.screen.findByText("Outline the user guide");

		assert.equal(page.screen.queryByRole("textbox", { name: "Add a task" }), null);
		assert.equal(page.screen.queryAllByRole("button", { name: /Actions for/ }).length, 0);
		assert.equal(page.screen.queryByRole("button", { name: "List actions" }), null);
		const done = page.screen.getByRole("checkbox", { name: "Outline the user guide", checked: true });
		assert.equal(isDisabled(done), true);
		const pending = page.screen.getByRole("checkbox", { name: "Write the booking walkthrough" });
		assert.equal(isDisabled(pending), true);
		assert.equal(Math.floor(Number(page.screen.getByRole("meter").getAttribute("aria-valuenow"))), 2);

		// The switch still works.
		await page.user.click(page.screen.getByRole("switch", { name: "Only open tasks" }));
		await waitFor(() => assert.equal(page.screen.queryByText("Outline the user guide"), null));
		assert.deepEqual(page.errors, []);
		await page.close(context);
		opened = undefined;

		// Downgraded while open, the edit controls go and the state stays.
		const live = await openList({ items: HARBOR_ITEMS, explanation: HARBOR_EXPLANATION });
		await live.page.screen.findByRole("textbox", { name: "Add a task" });
		live.page.behavior.setTicks(listId, ["read"]);
		await new Promise((resolve) => setTimeout(resolve, 100));
		assert.equal(live.page.screen.queryByRole("textbox", { name: "Add a task" }), null);
		assert.equal(live.page.screen.queryAllByRole("button", { name: /Actions for/ }).length, 0);
		assert.notEqual(live.page.screen.queryByText("Outline the user guide"), null);
		assert.deepEqual(live.page.errors, []);
	});

	it("shows the empty list with its add line, and a failed load as an error", async () => {
		const { page } = await openList({ items: [], explanation: HARBOR_EXPLANATION });
		await page.screen.findByText("No tasks yet.");
		assert.notEqual(page.screen.getByText(HARBOR_EXPLANATION), null);
		assert.equal(document.querySelector("[data-task-progress]"), null);
		assert.equal(page.screen.queryByRole("switch", { name: "Only open tasks" }), null);
		assert.equal(page.screen.queryByRole("button", { name: "List actions" }), null);
		assert.notEqual(page.screen.queryByRole("textbox", { name: "Add a task" }), null);
		assert.notEqual(document.querySelector("[data-task-card]"), null);
		assert.deepEqual(page.errors, []);
		await page.close(context);
		opened = undefined;

		const failed = await openList({ failHolds: "The task list could not be read." });
		await failed.page.screen.findByText("The task list could not be read.");
		assert.equal(document.querySelector("[data-task-list-view]"), null);
	});
});

const sessionId = ids.session("s1");
const conversation = ids.conversation("1");
const partProps = {
	session: sessionId,
	conversation,
	route: { value: undefined, inner: [], go: () => {}, replace: () => {} },
} as const satisfies SidePartProps<undefined>;

type SessionOptions = {
	readonly items?: readonly TaskItem[];
	readonly explanation?: string;
	readonly hasList?: boolean;
	readonly ticks?: readonly string[];
};

async function openSession(options: SessionOptions = {}) {
	const state = standInValue<TaskListState>({
		items: [...(options.items ?? [])],
		...(options.explanation === undefined ? {} : { explanation: options.explanation }),
		updatedAt: epochNow(),
	});
	const page = await pageStandIns(
		{
			tree: {
				workspace: pi,
				kind: ids.kind("pi.things.pi"),
				name: "Root",
				children: [
					{
						workspace: sessionId,
						kind: ids.kind("sessions.session"),
						name: "Write the user guide",
						makes: [TaskListKind.name],
						things:
							options.hasList === false
								? []
								: [
										{
											thing: listId,
											kind: TaskListKind.name,
											name: "Tasks",
											ticks: options.ticks ?? ["read", "write"],
										},
									],
					},
				],
			},
			serve: [
				standIn(TaskListKind, ({ self }) => ({
					list: () => state.watch(self),
					sync: async () => summarizeTasks(state.value.items),
					addItem: async ({ content }) => ({
						id: "new",
						content,
						status: "pending" as const,
						priority: "medium" as const,
						updatedAt: epochNow(),
					}),
					setStatus: async () => summarizeTasks(state.value.items),
					setPriority: async () => summarizeTasks(state.value.items),
					removeItem: async () => summarizeTasks(state.value.items),
					clear: async () => summarizeTasks(state.value.items),
				})),
			],
			builtIns: ["things", "transcript", "mentions", "preferences"],
			facets: [{ name: "powerpack.tasks", facet: tasksWeb }],
			address: "/",
		},
		context,
	);
	opened = { page, calls: [], hold: {}, fail: {} };
	return opened;
}

describe("powerpack.tasks session parts", () => {
	it("shows the side pane's list and its header badge, agreeing on the numbers", async () => {
		const { page } = await openSession({ items: HARBOR_ITEMS, explanation: HARBOR_EXPLANATION });
		page.render(
			<>
				<TasksHeaderPill conversation={conversation} session={sessionId} />
				<TasksSidePane {...partProps} />
			</>,
		);
		await page.screen.findByText("Outline the user guide");
		assert.equal(document.querySelector("[data-tasks-pane]") !== null, true);
		assert.ok(page.screen.getByText("2 of 5 tasks done"));
		assert.equal(document.querySelector("[data-tasks-header-pill]")?.textContent, "2/5 tasks");
		assert.deepEqual(page.errors, []);
	});

	it("hides the header badge when there is nothing to count", async () => {
		const { page } = await openSession({ items: [task("c", "Dropped task", "cancelled")] });
		page.render(<TasksHeaderPill conversation={conversation} session={sessionId} />);
		await new Promise((resolve) => setTimeout(resolve, 100));
		assert.equal(document.querySelector("[data-tasks-header-pill]"), null);
		assert.deepEqual(page.errors, []);
	});

	it("shows the empty session pane and offers to create the list", async () => {
		const { page } = await openSession({ hasList: false });
		page.render(<TasksSidePane {...partProps} />);
		await page.screen.findByText("No task list in this session yet.");
		assert.notEqual(document.querySelector("[data-tasks-pane-empty]"), null);
		const create = page.screen.getByRole("button", { name: "Create task list" });
		await page.user.click(create);
		await new Promise((resolve) => setTimeout(resolve, 50));
		assert.equal(page.log.calls.length, 1);
		assert.equal(page.log.calls[0]?.method, "makeThing");
		assert.deepEqual(page.log.calls[0]?.args, { kind: TaskListKind.name, name: "Tasks", input: {} });
		assert.deepEqual(page.errors, []);
	});
});

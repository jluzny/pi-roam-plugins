// Page stand-in tests for powerpack.tasks: the task list's states, actions, keyboard focus and read-only view.

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context, epochNow } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { AgentKind } from "@earendil-works/pi-roam/v1/sessions";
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
import styles from "../tasks.module.css";
import tasksWeb, { countTasks, TasksHeaderPill, TasksSidePane } from "../web.tsx";

const pi = ids.workspace("pi");
const listId = ids.thing("tl1", TaskListKind);
const agentId = ids.thing("ag1", AgentKind);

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
	assert.equal(row !== null, true, `row ${id} is drawn`);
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
	assert.equal(element !== null && document.activeElement === element, true);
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

		assert.equal(page.screen.getByText(HARBOR_EXPLANATION).getAttribute("data-task-explanation") !== null, true);
		assert.equal(Boolean(page.screen.getByText("2 of 5 tasks done")), true);
		assert.equal(Boolean(page.screen.getByText("40%")), true);
		const meter = page.screen.getByRole("meter", { name: "2 of 5 tasks done" });
		assert.equal(meter.getAttribute("aria-valuenow"), "2");

		assert.equal(page.screen.getAllByRole("listitem").length, 6);
		assert.equal(Boolean(page.screen.getByRole("checkbox", { name: "Outline the user guide", checked: true })), true);
		assert.equal(
			Boolean(page.screen.getByRole("checkbox", { name: "Write the signing-in and setup steps", checked: true })),
			true,
		);
		assert.equal(isDisabled(page.screen.getByRole("checkbox", { name: "Draft a press release" })), true);

		// No status words on plain tasks; the special ones carry a label or a mark and hidden words for readers.
		assert.equal(page.screen.queryByText("Pending") === null, true);
		assert.equal(page.screen.queryByText("Completed") === null, true);
		const inProgress = rowOf("t3");
		const mark = inProgress.querySelector("[data-task-in-progress]");
		assert.equal(mark !== null, true);
		assert.equal(mark?.getAttribute("data-task-working") === null, true);
		assert.equal(mark?.querySelector("[data-working]") === null, true);
		assert.equal(mark?.querySelector("[data-task-idle-dot]") !== null, true);
		assert.equal(Boolean(page.screen.getByText("In progress")), true);
		const title = inProgress.querySelector("[data-task-text]");
		assert.equal(title !== null, true);
		assert.equal((mark!.compareDocumentPosition(title!) & 4) !== 0, true, "the mark comes before the title");
		assert.equal(rowOf("t4").querySelector("[data-task-in-progress]") === null, true);
		const blocked = rowOf("t4");
		assert.equal(blocked.querySelector("[data-task-blocked]")?.textContent, "Blocked");
		const cancelled = rowOf("t6");
		assert.equal(Boolean(page.screen.getByText("Cancelled")), true);
		assert.equal(cancelled.getAttribute("data-task-status"), "cancelled");

		// High only on high tasks; notes under their tasks; the long task wraps inside the card.
		assert.equal(page.screen.getAllByText("High").length, 2);
		assert.equal(page.screen.queryByText("Medium") === null, true);
		assert.equal(page.screen.queryByText("Low") === null, true);
		assert.equal(Boolean(page.screen.getByText("Drafted in the shared folder.")), true);
		assert.equal(Boolean(page.screen.getByText("Waiting on the accounts team.")), true);
		assert.equal(Boolean(page.screen.getByText(/Add a troubleshooting section/, { exact: false })), true);

		for (const item of HARBOR_ITEMS) {
			const row = rowOf(item.id);
			const button = row.querySelector("[data-task-more]");
			assert.equal(button !== null, true, `row ${item.id} has a menu button`);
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
		assert.equal(Boolean(page.screen.getByText("60%")), true);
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

	it("shows only the short row menu for each status and removes rows with focus moving on", async () => {
		const { page, calls } = await openList({
			items: [
				task("a", "Write the walkthrough", "pending", "medium"),
				task("b", "Explain deposits", "blocked", "low", "Waiting on the accounts team."),
				task("c", "Add a note", "completed", "high"),
				task("d", "Old task", "cancelled", "medium"),
				task("e", "Write the intro", "in_progress", "medium"),
			],
		});
		await page.screen.findByText("Write the walkthrough");
		const openMenu = async (id: string): Promise<HTMLElement> => {
			const trigger = rowOf(id).querySelector<HTMLElement>("[data-task-more]");
			assert.equal(trigger !== null, true);
			await page.user.click(trigger!);
			await page.screen.findByRole("menu");
			return trigger!;
		};
		const menuNames = () => page.screen.getAllByRole("menuitem").map((item) => item.textContent);
		const waitStatus = async (id: string, status: string) => {
			await waitFor(() => assert.equal(rowOf(id).getAttribute("data-task-status"), status));
		};
		const closeMenu = async (trigger: HTMLElement) => {
			await page.user.keyboard("{Escape}");
			await waitFor(() => assert.equal(page.screen.queryByRole("menu") === null, true));
			await expectFocus(trigger);
		};

		// Pending: Cancel and Remove only; no priority or status moves.
		const a = await openMenu("a");
		assert.deepEqual(menuNames(), ["Cancel", "Remove"]);
		assert.equal(page.screen.queryByRole("menuitem", { name: "Mark in progress" }) === null, true);
		assert.equal(page.screen.queryByRole("menuitem", { name: "Block" }) === null, true);
		assert.equal(page.screen.queryByRole("menuitem", { name: /Priority|High|Medium|Low/ }) === null, true);
		await page.user.click(page.screen.getByRole("menuitem", { name: "Cancel" }));
		await waitStatus("a", "cancelled");
		assert.deepEqual(calls.at(-1), {
			method: "setStatus",
			args: { itemId: "a", status: "cancelled", note: undefined },
		});
		assert.equal(isDisabled(page.screen.getByRole("checkbox", { name: "Write the walkthrough" })), true);
		await expectFocus(a);

		// Cancelled: Restore and Remove.
		const restored = await openMenu("a");
		assert.deepEqual(menuNames(), ["Restore", "Remove"]);
		await page.user.click(page.screen.getByRole("menuitem", { name: "Restore" }));
		await waitStatus("a", "pending");
		await expectFocus(restored);

		// Blocked: Unblock, Cancel and Remove.
		const b = await openMenu("b");
		assert.deepEqual(menuNames(), ["Unblock", "Cancel", "Remove"]);
		await page.user.click(page.screen.getByRole("menuitem", { name: "Unblock" }));
		await waitStatus("b", "pending");
		await expectFocus(b);

		// Completed: Remove only, while its High label stays on the row.
		const c = await openMenu("c");
		assert.deepEqual(menuNames(), ["Remove"]);
		assert.equal(rowOf("c").querySelector("[data-task-high]")?.textContent, "High");
		await closeMenu(c);

		// In progress: Cancel and Remove, with no Mark in progress.
		const e = await openMenu("e");
		assert.deepEqual(menuNames(), ["Cancel", "Remove"]);
		assert.equal(page.screen.queryByRole("menuitem", { name: "Mark in progress" }) === null, true);
		await closeMenu(e);

		// Cancelled without other status moves: Restore and Remove.
		const d = await openMenu("d");
		assert.deepEqual(menuNames(), ["Restore", "Remove"]);
		await closeMenu(d);

		// Remove takes the row away and moves the focus to the next row's menu button, to the end and onto the add line.
		const remove = async (id: string) => {
			const trigger = rowOf(id).querySelector<HTMLElement>("[data-task-more]");
			assert.equal(trigger !== null, true);
			await page.user.click(trigger!);
			await page.user.click(await page.screen.findByRole("menuitem", { name: "Remove" }));
			await waitFor(() => assert.equal(document.querySelector(`[data-task-item="${id}"]`) === null, true));
			assert.deepEqual(calls.at(-1), { method: "removeItem", args: { itemId: id } });
		};
		await remove("a");
		await expectFocus(page.screen.getByRole("button", { name: "Actions for “Explain deposits”" }));
		await remove("b");
		await expectFocus(page.screen.getByRole("button", { name: "Actions for “Add a note”" }));
		await remove("c");
		await expectFocus(page.screen.getByRole("button", { name: "Actions for “Old task”" }));
		await remove("d");
		await expectFocus(page.screen.getByRole("button", { name: "Actions for “Write the intro”" }));
		await remove("e");
		await expectFocus(page.screen.getByRole("textbox", { name: "Add a task" }));
		assert.deepEqual(page.errors, []);
	});

	it("filters to open tasks and says so when everything is hidden", async () => {
		const { page } = await openList({ items: HARBOR_ITEMS, explanation: HARBOR_EXPLANATION });
		await page.screen.findByText("Outline the user guide");

		const toggle = page.screen.getByRole("switch", { name: "Only open tasks" });
		assert.equal(toggle.getAttribute("aria-checked"), "false");
		await page.user.click(toggle);
		await waitFor(() => assert.equal(page.screen.queryByText("Outline the user guide") === null, true));
		assert.equal(page.screen.queryByText("Draft a press release") === null, true);
		assert.equal(page.screen.queryByText("Write the signing-in and setup steps") === null, true);
		assert.equal(page.screen.queryByText("Write the booking walkthrough") !== null, true);
		assert.equal(page.screen.queryByText("Explain deposits and payments") !== null, true);
		// The numbers are of the whole list, not of what the switch shows.
		assert.equal(Boolean(page.screen.getByText("2 of 5 tasks done")), true);
		assert.equal(Boolean(page.screen.getByText("40%")), true);
		assert.equal(toggle.getAttribute("aria-checked"), "true");
		assert.deepEqual(page.errors, []);

		await page.close(context);
		opened = undefined;
		const other = await openList({
			items: [task("x", "Done task", "completed"), task("y", "Dropped task", "cancelled")],
		});
		await other.page.screen.findByText("Done task");
		assert.equal(Boolean(other.page.screen.getByText("1 of 1 tasks done")), true);
		assert.equal(Boolean(other.page.screen.getByText("100%")), true);
		await other.page.user.click(other.page.screen.getByRole("switch", { name: "Only open tasks" }));
		await other.page.screen.findByText("No open tasks.");
		assert.equal(other.page.screen.queryByText("Done task") === null, true);
		assert.equal(other.page.screen.queryByRole("switch", { name: "Only open tasks" }) !== null, true);
		await other.page.user.click(other.page.screen.getByRole("switch", { name: "Only open tasks" }));
		await other.page.screen.findByText("Done task");
	});

	it("shows nothing to count when every task is cancelled", async () => {
		const { page } = await openList({ items: [task("c", "Dropped task", "cancelled")] });
		await page.screen.findByText("Dropped task");
		assert.equal(document.querySelector("[data-task-progress]") === null, true);
		assert.equal(page.screen.queryByText(/tasks done/) === null, true);
		assert.equal(page.screen.queryByRole("meter") === null, true);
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
		assert.equal(cancel !== null, true);
		await page.user.click(cancel!);
		await waitFor(() => assert.equal(page.screen.queryByText("Clear all tasks?") === null, true));
		assert.equal(
			calls.some((call) => call.method === "clear"),
			false,
		);
		assert.equal(page.screen.queryByText("Outline the user guide") !== null, true);

		// A failed clear says why in the confirmation, which stays open.
		await openClear();
		fail.clear = "Only an owner can clear this list.";
		await page.user.click(document.querySelector<HTMLElement>("[data-things-confirm-go]")!);
		await page.screen.findByText("Only an owner can clear this list.");
		assert.equal(page.screen.queryByText("Outline the user guide") !== null, true);
		fail.clear = undefined;
		await page.user.click(
			document.querySelector<HTMLElement>("[data-tasks-clear-confirm] [data-things-confirm-cancel]")!,
		);
		await waitFor(() => assert.equal(page.screen.queryByText("Clear all tasks?") === null, true));

		// Confirming clears the list to its empty state.
		await openClear();
		await page.user.click(document.querySelector<HTMLElement>("[data-things-confirm-go]")!);
		await page.screen.findByText("No tasks yet.");
		await waitFor(() => assert.equal(document.querySelector("[data-task-progress]") === null, true));
		assert.equal(page.screen.queryByRole("switch", { name: "Only open tasks" }) === null, true);
		assert.equal(page.screen.queryByRole("button", { name: "List actions" }) === null, true);
		assert.equal(page.screen.queryByRole("textbox", { name: "Add a task" }) !== null, true);
		assert.equal(calls.at(-1)?.method, "clear");
		assert.deepEqual(page.errors, []);
	});

	it("shows state without edit controls when read-only, and when downgraded live", async () => {
		const { page } = await openList({ items: HARBOR_ITEMS, explanation: HARBOR_EXPLANATION, ticks: ["read"] });
		await page.screen.findByText("Outline the user guide");

		assert.equal(page.screen.queryByRole("textbox", { name: "Add a task" }) === null, true);
		assert.equal(page.screen.queryAllByRole("button", { name: /Actions for/ }).length, 0);
		assert.equal(page.screen.queryByRole("button", { name: "List actions" }) === null, true);
		const done = page.screen.getByRole("checkbox", { name: "Outline the user guide", checked: true });
		assert.equal(isDisabled(done), true);
		const pending = page.screen.getByRole("checkbox", { name: "Write the booking walkthrough" });
		assert.equal(isDisabled(pending), true);
		assert.equal(Math.floor(Number(page.screen.getByRole("meter").getAttribute("aria-valuenow"))), 2);

		// The switch still works.
		await page.user.click(page.screen.getByRole("switch", { name: "Only open tasks" }));
		await waitFor(() => assert.equal(page.screen.queryByText("Outline the user guide") === null, true));
		assert.deepEqual(page.errors, []);
		await page.close(context);
		opened = undefined;

		// Downgraded while open, the edit controls go and the state stays.
		const live = await openList({ items: HARBOR_ITEMS, explanation: HARBOR_EXPLANATION });
		await live.page.screen.findByRole("textbox", { name: "Add a task" });
		live.page.behavior.setTicks(listId, ["read"]);
		await new Promise((resolve) => setTimeout(resolve, 100));
		assert.equal(live.page.screen.queryByRole("textbox", { name: "Add a task" }) === null, true);
		assert.equal(live.page.screen.queryAllByRole("button", { name: /Actions for/ }).length, 0);
		assert.equal(live.page.screen.queryByText("Outline the user guide") !== null, true);
		assert.deepEqual(live.page.errors, []);
	});

	it("shows the empty list with its add line, and a failed load as an error", async () => {
		const { page } = await openList({ items: [], explanation: HARBOR_EXPLANATION });
		await page.screen.findByText("No tasks yet.");
		assert.equal(page.screen.getByText(HARBOR_EXPLANATION) !== null, true);
		assert.equal(document.querySelector("[data-task-progress]") === null, true);
		assert.equal(page.screen.queryByRole("switch", { name: "Only open tasks" }) === null, true);
		assert.equal(page.screen.queryByRole("button", { name: "List actions" }) === null, true);
		assert.equal(page.screen.queryByRole("textbox", { name: "Add a task" }) !== null, true);
		assert.equal(document.querySelector("[data-task-card]") !== null, true);
		assert.deepEqual(page.errors, []);
		await page.close(context);
		opened = undefined;

		const failed = await openList({ failHolds: "The task list could not be read." });
		await failed.page.screen.findByText("The task list could not be read.");
		assert.equal(document.querySelector("[data-task-list-view]") === null, true);
	});
});

const sessionId = ids.session("s1");
const conversation = ids.conversation("1");
const partProps = {
	session: sessionId,
	conversation,
	route: { value: undefined, inner: [], go: () => {}, replace: () => {} },
} as const satisfies SidePartProps<undefined>;

type TestAgentRow = {
	readonly conversation: ConversationKey;
	readonly name: string;
	readonly main?: boolean;
	readonly run:
		| { readonly kind: "busy" }
		| { readonly kind: "failed" }
		| { readonly kind: "stopped" }
		| { readonly kind: "idle" };
};

type SessionOptions = {
	readonly items?: readonly TaskItem[];
	readonly explanation?: string;
	readonly hasList?: boolean;
	readonly ticks?: readonly string[];
	readonly working?: boolean;
	readonly agents?: readonly TestAgentRow[];
};

async function openSession(options: SessionOptions = {}) {
	const state = standInValue<TaskListState>({
		items: [...(options.items ?? [])],
		...(options.explanation === undefined ? {} : { explanation: options.explanation }),
		updatedAt: epochNow(),
	});
	const agentRows: readonly TestAgentRow[] = options.agents ?? [
		{
			conversation,
			name: "main",
			main: true,
			run: options.working ? { kind: "busy" } : { kind: "idle" },
		},
	];
	const talk = standInValue({
		rows: agentRows.map((row) => ({
			conversation: row.conversation,
			name: row.name,
			model: null,
			location: null,
			run: row.run,
			lastActivityAt: epochNow(),
		})),
		moreAfter: false,
	});
	const mainKey = agentRows.find((row) => row.main === true)?.conversation ?? null;
	const none = standInValue(null);
	const main = standInValue(mainKey);
	const empty = standInValue({ rows: [], moreAfter: false });
	const noop = async () => null;
	const agent = standIn(
		AgentKind,
		({ self }) =>
			({
				conversations: talk.watch(self),
				model: none.watch(self),
				location: none.watch(self),
				settings: empty.watch(self),
				main: main.watch(self),
				subagents: empty.watch(self),
				archivedSubagents: empty.watch(self),
				setModel: noop,
				setCompaction: noop,
				setMain: noop,
				moveLocation: noop,
				addAgent: noop,
				setTools: noop,
				archiveAgent: noop,
			}) as never,
	);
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
						things: [
							{ thing: agentId, kind: AgentKind.name, name: "Agent", ticks: ["read"] },
							...(options.hasList === false
								? []
								: [
										{
											thing: listId,
											kind: TaskListKind.name,
											name: "Tasks",
											ticks: options.ticks ?? ["read", "write"],
										},
									]),
						],
					},
				],
			},
			serve: [
				agent,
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
		assert.equal(Boolean(page.screen.getByText("2 of 5 tasks done")), true);
		assert.equal(document.querySelector("[data-tasks-header-pill]")?.textContent, "2/5 tasks");
		assert.deepEqual(page.errors, []);
	});

	it("hides the header badge when there is nothing to count", async () => {
		const { page } = await openSession({ items: [task("c", "Dropped task", "cancelled")] });
		page.render(<TasksHeaderPill conversation={conversation} session={sessionId} />);
		await new Promise((resolve) => setTimeout(resolve, 100));
		assert.equal(document.querySelector("[data-tasks-header-pill]") === null, true);
		assert.deepEqual(page.errors, []);
	});

	it("shows the working mark while the session's agent works, and a static dot when idle or standalone", async () => {
		const shown = await openSession({ items: HARBOR_ITEMS, explanation: HARBOR_EXPLANATION, working: true });
		shown.page.render(<TasksSidePane {...partProps} />);
		await shown.page.screen.findByText("Write the booking walkthrough");
		await waitFor(() => assert.equal(rowOf("t3").querySelector("[data-working]") !== null, true));
		const workingMark = rowOf("t3").querySelector("[data-task-in-progress]");
		assert.equal(workingMark !== null, true);
		assert.equal(workingMark?.getAttribute("data-task-working") !== null, true);
		assert.equal(workingMark?.querySelector("[data-working]") !== null, true);
		assert.equal(workingMark?.querySelector("[data-task-idle-dot]") === null, true);
		assert.equal(workingMark?.getAttribute("aria-hidden"), "true");
		assert.equal(document.querySelectorAll("[data-task-in-progress]").length, 1);
		const workingTitle = rowOf("t3").querySelector("[data-task-text]");
		assert.equal(workingTitle !== null, true);
		assert.equal((workingMark!.compareDocumentPosition(workingTitle!) & 4) !== 0, true);
		assert.equal(Boolean(shown.page.screen.getByText("In progress")), true);
		assert.deepEqual(shown.page.errors, []);
		await shown.page.close(context);
		opened = undefined;

		const idle = await openSession({ items: HARBOR_ITEMS, explanation: HARBOR_EXPLANATION });
		idle.page.render(<TasksSidePane {...partProps} />);
		await idle.page.screen.findByText("Write the booking walkthrough");
		const idleMark = rowOf("t3").querySelector("[data-task-in-progress]");
		assert.equal(idleMark !== null, true);
		assert.equal(idleMark?.getAttribute("data-task-working") === null, true);
		assert.equal(idleMark?.querySelector("[data-working]") === null, true);
		assert.equal(idleMark?.querySelector("[data-task-idle-dot]") !== null, true);
		assert.deepEqual(idle.page.errors, []);
		await idle.page.close(context);
		opened = undefined;

		const standalone = await openList({ items: HARBOR_ITEMS, explanation: HARBOR_EXPLANATION });
		await standalone.page.screen.findByText("Write the booking walkthrough");
		const standaloneMark = rowOf("t3").querySelector("[data-task-in-progress]");
		assert.equal(standaloneMark?.querySelector("[data-working]") === null, true);
		assert.equal(standaloneMark?.querySelector("[data-task-idle-dot]") !== null, true);
		assert.deepEqual(standalone.page.errors, []);
	});

	it("lists the session's main agent and its working or failed subagents, not finished ones", async () => {
		const subWork = ids.conversation("2");
		const subIdle = ids.conversation("3");
		const subFailed = ids.conversation("4");
		const subWorkB = ids.conversation("5");
		const { page } = await openSession({
			items: HARBOR_ITEMS,
			explanation: HARBOR_EXPLANATION,
			agents: [
				{ conversation, name: "main", main: true, run: { kind: "idle" } },
				{ conversation: subIdle, name: "finished-helper", run: { kind: "stopped" } },
				{ conversation: subWorkB, name: "booking-calendar-writer", run: { kind: "busy" } },
				{ conversation: subWork, name: "booking-calendar-developer", run: { kind: "busy" } },
				{ conversation: subFailed, name: "reviewer", run: { kind: "failed" } },
			],
		});
		page.render(<TasksSidePane {...partProps} />);
		await page.screen.findByText("Write the booking walkthrough");
		await waitFor(() => assert.equal(document.querySelectorAll("[data-task-agent]").length, 4));
		const section = document.querySelector("[data-task-agents]");
		assert.equal(section !== null, true);
		assert.equal(section?.querySelector("h3")?.textContent, "Agents");
		const lines = [...document.querySelectorAll("[data-task-agent]")];
		assert.deepEqual(
			lines.map((line) => line.getAttribute("data-task-agent")),
			[
				`${sessionId}/${conversation}`,
				`${sessionId}/${subFailed}`,
				`${sessionId}/${subWork}`,
				`${sessionId}/${subWorkB}`,
			],
		);
		assert.deepEqual(
			lines.map((line) => line.getAttribute("data-state")),
			["idle", "failed", "working", "working"],
		);
		assert.equal(
			document.querySelector(`[data-task-agent="${sessionId}/${subIdle}"]`) === null,
			true,
			"finished subagents stay out",
		);
		const mainLine = lines[0]!;
		assert.equal(mainLine.classList.contains(styles.agentLine), true);
		assert.equal(mainLine.classList.contains(styles.agentSub), false, "the main session is not nested under itself");
		assert.equal(mainLine.textContent?.includes("idle"), true, "the idle word stays for screen readers");
		assert.equal(mainLine.textContent?.includes("Subagent"), false);
		assert.equal(mainLine.querySelector("[data-working]") === null, true);
		assert.equal(mainLine.querySelector("[data-task-agent-mark]")?.getAttribute("title"), "idle");
		const mainState = mainLine.querySelector("[data-task-agent-state]");
		assert.equal(mainState?.textContent, "idle");
		assert.equal(mainState?.classList.contains(styles.hidden), true, "the idle word is visually hidden");
		assert.equal(
			mainLine.querySelector("[data-task-open-agent]")?.getAttribute("aria-label"),
			"Open Write the user guide",
		);
		assert.equal(mainLine.textContent?.split("Write the user guide").length, 2, "main names its session once");
		const failedLine = lines[1]!;
		assert.equal(failedLine.classList.contains(styles.agentSub), true, "a subagent is indented under the session");
		assert.equal(
			failedLine.textContent?.includes("Subagent"),
			true,
			"screen readers hear that the row is a subagent",
		);
		assert.equal(failedLine.textContent?.includes("failed"), true);
		assert.equal(failedLine.textContent?.includes("Write the user guide"), false, "no repeated session name");
		assert.equal(failedLine.querySelector("[data-working]") === null, true);
		assert.equal(failedLine.querySelector("[data-task-agent-dot]")?.closest('[aria-hidden="true"]') !== null, true);
		assert.equal(failedLine.querySelector("[data-task-agent-mark]")?.getAttribute("title"), "failed");
		const failedState = failedLine.querySelector("[data-task-agent-state]");
		assert.equal(failedState?.textContent, "failed");
		assert.equal(failedState?.classList.contains(styles.agentFailed), true);
		assert.equal(failedState?.classList.contains(styles.hidden), false, "the failed word stays visible");
		const failedName = failedLine.querySelector("[data-task-agent-name]");
		const failedOpen = failedLine.querySelector("[data-task-open-agent]");
		assert.equal((failedName!.compareDocumentPosition(failedState!) & 4) !== 0, true, "failed comes after the name");
		assert.equal((failedState!.compareDocumentPosition(failedOpen!) & 4) !== 0, true, "failed sits at the end");
		assert.equal(failedOpen?.getAttribute("aria-label"), "Open reviewer");
		const workLine = lines[2]!;
		assert.equal(workLine.classList.contains(styles.agentSub), true);
		assert.equal(workLine.textContent?.includes("Subagent"), true);
		assert.equal(workLine.textContent?.includes("working"), true, "the working word stays for screen readers");
		assert.equal(workLine.textContent?.includes("booking-calendar-developer"), true);
		assert.equal(workLine.textContent?.includes("Write the user guide"), false, "no repeated session name");
		assert.equal(workLine.querySelector("[data-working]") !== null, true);
		assert.equal(workLine.querySelector("[data-working]")?.closest('[aria-hidden="true"]') !== null, true);
		assert.equal(workLine.querySelector("[data-task-agent-mark]")?.getAttribute("title"), "working");
		const workState = workLine.querySelector("[data-task-agent-state]");
		assert.equal(workState?.textContent, "working");
		assert.equal(workState?.classList.contains(styles.hidden), true, "the working word is visually hidden");
		assert.equal(
			workLine.querySelector("[data-task-open-agent]")?.getAttribute("aria-label"),
			"Open booking-calendar-developer",
		);
		assert.equal(lines[3]?.textContent?.includes("booking-calendar-writer"), true);
		assert.deepEqual(page.errors, []);
	});

	it("opens an agent's session or its subagent tab, as Plan & OpenSpec does", async () => {
		const sub = ids.conversation("2");
		const { page } = await openSession({
			items: HARBOR_ITEMS,
			agents: [
				{ conversation, name: "main", main: true, run: { kind: "idle" } },
				{ conversation: sub, name: "helper", run: { kind: "busy" } },
			],
		});
		page.render(<TasksSidePane {...partProps} />);
		await page.screen.findByText("Write the booking walkthrough");
		const subButton = `[data-task-open-agent="${sessionId}/${sub}"]`;
		await waitFor(() => assert.equal(document.querySelector(subButton) !== null, true));
		const beforeSub = page.log.moves.length;
		await page.user.click(document.querySelector(subButton)!);
		await waitFor(() => assert.equal(page.log.moves.length > beforeSub, true));
		const subMove = decodeURIComponent(page.log.moves.at(-1)?.to ?? "");
		assert.equal(subMove.includes(`~side/pi.subagents.pane/${sub}`), true, subMove);
		assert.equal(subMove.includes(`/w/${sessionId}/`), true, subMove);
		const mainButton = `[data-task-open-agent="${sessionId}/${conversation}"]`;
		const mainEl = document.querySelector<HTMLElement>(mainButton)!;
		mainEl.focus();
		assert.equal(document.activeElement === mainEl, true, "an agent's Open button takes focus");
		const beforeMain = page.log.moves.length;
		await page.user.keyboard("{Enter}");
		await waitFor(() => assert.equal(page.log.moves.length > beforeMain, true));
		const mainMove = decodeURIComponent(page.log.moves.at(-1)?.to ?? "");
		assert.equal(mainMove.includes(`/w/${sessionId}?`), true, mainMove);
		assert.equal(mainMove.includes("~side/"), false, mainMove);
		assert.equal(mainMove.includes("app=pi.coding.app"), true, mainMove);
		assert.deepEqual(page.errors, []);
	});

	it("shows no Agents section on a standalone list page", async () => {
		const { page } = await openList({ items: HARBOR_ITEMS });
		await page.screen.findByText("Outline the user guide");
		await new Promise((resolve) => setTimeout(resolve, 50));
		assert.equal(document.querySelector("[data-task-agents]") === null, true);
		assert.deepEqual(page.errors, []);
	});

	it("shows the empty session pane and offers to create the list", async () => {
		const { page } = await openSession({ hasList: false });
		page.render(<TasksSidePane {...partProps} />);
		await page.screen.findByText("No task list in this session yet.");
		assert.equal(document.querySelector("[data-tasks-pane-empty]") !== null, true);
		const create = page.screen.getByRole("button", { name: "Create task list" });
		await page.user.click(create);
		await new Promise((resolve) => setTimeout(resolve, 50));
		assert.equal(page.log.calls.length, 1);
		assert.equal(page.log.calls[0]?.method, "makeThing");
		assert.deepEqual(page.log.calls[0]?.args, { kind: TaskListKind.name, name: "Tasks", input: {} });
		assert.deepEqual(page.errors, []);
	});
});

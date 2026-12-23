// Shared contract for powerpack.tasks: live collaborative task lists with race-free partial mutations.

import {
	arr,
	type EpochMs,
	editor,
	type IdOf,
	int,
	method,
	NO_TIME,
	obj,
	oneOf,
	opt,
	participant,
	type Static,
	str,
	viewer,
} from "@earendil-works/pi-roam/v1";
import { messages } from "./messages.ts";
import { tasksPlugin } from "./plugin.ts";

export { messages } from "./messages.ts";

export const MAX_TASK_ITEMS = 64;
export const TASK_ID_PATTERN = "^[A-Za-z0-9._-]{1,64}$";

export const TaskStatus = oneOf("pending", "in_progress", "completed", "blocked", "cancelled");
export type TaskStatus = Static<typeof TaskStatus>;

export const TaskPriority = oneOf("high", "medium", "low");
export type TaskPriority = Static<typeof TaskPriority>;

export const TaskItem = obj({
	id: str({ pattern: TASK_ID_PATTERN }),
	content: str({ min: 1, max: 2000 }),
	status: TaskStatus,
	priority: TaskPriority,
	note: opt(str({ max: 2000 })),
	updatedAt: int<EpochMs>({ min: 0 }),
});
export type TaskItem = Static<typeof TaskItem>;

export const TaskItemInput = obj({
	id: str({ pattern: TASK_ID_PATTERN }),
	content: str({ min: 1, max: 2000 }),
	status: TaskStatus,
	priority: opt(TaskPriority),
	note: opt(str({ max: 2000 })),
});
export type TaskItemInput = Static<typeof TaskItemInput>;

export const TaskListState = obj({
	items: arr(TaskItem, { max: MAX_TASK_ITEMS }),
	explanation: opt(str({ max: 2000 })),
	updatedAt: int<EpochMs>({ min: 0 }),
});
export type TaskListState = Static<typeof TaskListState>;

export const TaskSummary = obj({
	total: int(),
	pending: int(),
	inProgress: int(),
	completed: int(),
	blocked: int(),
	cancelled: int(),
});
export type TaskSummary = Static<typeof TaskSummary>;

export const EMPTY_TASK_LIST: TaskListState = {
	items: [],
	updatedAt: NO_TIME,
};

/** Computes compact status counts for a task array. */
export function summarizeTasks(items: readonly TaskItem[]): TaskSummary {
	let pending = 0;
	let inProgress = 0;
	let completed = 0;
	let blocked = 0;
	let cancelled = 0;
	for (const item of items) {
		switch (item.status) {
			case "pending":
				pending++;
				break;
			case "in_progress":
				inProgress++;
				break;
			case "completed":
				completed++;
				break;
			case "blocked":
				blocked++;
				break;
			case "cancelled":
				cancelled++;
				break;
		}
	}
	return { total: items.length, pending, inProgress, completed, blocked, cancelled };
}

export const TaskListView = tasksPlugin.view("list");

/**
 * A live collaborative task list (`powerpack.tasks.list`). People and agents share the same list;
 * partial methods (`addItem`, `setStatus`, `setPriority`, `removeItem`) apply inside one transaction so
 * concurrent UI edits and agent updates do not overwrite each other.
 */
export const TaskListKind = tasksPlugin.thing("list", {
	version: 1,
	make: { atLeast: editor },
	state: {
		list: TaskListState,
	},
	methods: {
		sync: method(
			obj({
				items: arr(TaskItemInput, { max: MAX_TASK_ITEMS }),
				explanation: opt(str({ max: 2000 })),
			}),
			TaskSummary,
		),
		addItem: method(
			obj({
				id: opt(str({ pattern: TASK_ID_PATTERN })),
				content: str({ min: 1, max: 2000 }),
				priority: opt(TaskPriority),
				note: opt(str({ max: 2000 })),
			}),
			TaskItem,
		),
		setStatus: method(
			obj({
				itemId: str({ pattern: TASK_ID_PATTERN }),
				status: TaskStatus,
				note: opt(str({ max: 2000 })),
			}),
			TaskSummary,
		),
		setPriority: method(
			obj({
				itemId: str({ pattern: TASK_ID_PATTERN }),
				priority: TaskPriority,
			}),
			TaskSummary,
		),
		removeItem: method(obj({ itemId: str({ pattern: TASK_ID_PATTERN }) }), TaskSummary),
		clear: method(obj({}), TaskSummary),
	},
	ticks: {
		read: { label: messages.message("tickRead"), gives: ["list"], atLeast: viewer },
		write: {
			label: messages.message("tickWrite"),
			gives: ["read", "sync", "addItem", "setStatus", "setPriority", "removeItem", "clear"],
			atLeast: participant,
		},
	},
	input: obj({
		items: opt(arr(TaskItemInput, { max: MAX_TASK_ITEMS })),
		explanation: opt(str({ max: 2000 })),
	}),
});

export type TaskListId = IdOf<typeof TaskListKind>;
export const TaskListId = str<TaskListId>();

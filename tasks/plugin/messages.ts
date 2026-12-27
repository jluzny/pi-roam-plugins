// English UI and refusal texts for Task list.

import { formatNumber } from "@earendil-works/pi-roam/v1";
import { tasksPlugin } from "./plugin.ts";

export const messages = tasksPlugin.messages({
	en: {
		kindTitle: "Task list",
		viewTitle: "Tasks",
		paneTitle: "Tasks",
		openCommand: "Open tasks",
		tickRead: "View tasks",
		tickWrite: "Edit tasks",
		emptyList: "No tasks yet.",
		emptySession: "No task list in this session yet.",
		createList: "Create task list",
		addPlaceholder: "Add a task…",
		addButton: "Add",
		clearList: "Clear all",
		hideDone: "Hide finished",
		showDone: "Show finished",
		statusPending: "Pending",
		statusInProgress: "In progress",
		statusCompleted: "Completed",
		statusBlocked: "Blocked",
		statusCancelled: "Cancelled",
		priorityHigh: "High",
		priorityMedium: "Medium",
		priorityLow: "Low",
		advance: "Advance",
		block: "Block",
		unblock: "Unblock",
		cancel: "Cancel",
		restore: "Restore",
		remove: "Remove",
		headerBadge: (done: number, total: number) => `${formatNumber(done)}/${formatNumber(total)} tasks`,
		emptyContent: "Task content must not be empty.",
		tooManyItems: "A task list can hold at most 64 items.",
		duplicateId: (id: string) => `Duplicate task id “${id}”.`,
		missingItem: (id: string) => `Task “${id}” wasn't found.`,
		cardUpdated: "Updated task list",
		cardRead: "Read task list",
		cardSummary: (count: number, place: "first" | "later") =>
			place === "first"
				? count === 1
					? "Updated task list"
					: `Updated task list ${formatNumber(count)} times`
				: count === 1
					? "updated task list"
					: `updated task list ${formatNumber(count)} times`,
	},
});

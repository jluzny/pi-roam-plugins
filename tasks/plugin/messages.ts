// English UI and refusal texts for Task list.

import { formatNumber } from "@earendil-works/pi-roam/v1";
import { tasksPlugin } from "./plugin.ts";

export const messages = tasksPlugin.messages({
	en: {
		kindTitle: "Task list",
		viewTitle: "Tasks",
		paneTitle: "Tasks",
		openCommand: "Open tasks",
		autoOpenLabel: "Open Tasks in new sessions",
		autoOpenLine:
			"Opens the Tasks pane beside the chat once in each new session on this device. If you close it, it stays closed.",
		preferencesTitle: "Task list",
		tickRead: "View tasks",
		tickWrite: "Edit tasks",
		emptyList: "No tasks yet.",
		emptySession: "No task list in this session yet.",
		createList: "Create task list",
		addLabel: "Add a task",
		addPlaceholder: "Add a task…",
		onlyOpen: "Only open tasks",
		noOpenTasks: "No open tasks.",
		listActions: "List actions",
		clearList: "Clear all",
		clearAsk: "Clear all tasks?",
		clearText: "Every task in this list is removed. This can't be undone.",
		tasksDone: (done: number, total: number) => `${formatNumber(done)} of ${formatNumber(total)} tasks done`,
		percent: (value: number) => `${formatNumber(value)}%`,
		statusInProgress: "In progress",
		statusBlocked: "Blocked",
		statusCancelled: "Cancelled",
		agentsTitle: "Agents",
		subagent: "Subagent",
		agentWorking: "working",
		agentIdle: "idle",
		agentFailed: "failed",
		openAgent: "Open",
		openAgentNamed: (name: string) => `Open ${name}`,
		unnamed: "Unnamed",
		priorityHigh: "High",
		unblock: "Unblock",
		cancel: "Cancel",
		restore: "Restore",
		remove: "Remove",
		taskActions: (content: string) => `Actions for “${content}”`,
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

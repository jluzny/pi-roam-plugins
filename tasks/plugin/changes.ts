// Pure comparison and wording for task list changes made outside `task_list` (for example by a person).

import {
	summarizeTasks,
	type TaskItem,
	type TaskItemInput,
	type TaskListState,
	type TaskStatus,
	type TaskSummary,
} from "./contract.ts";
import { truncateText } from "./text.ts";

export const MAX_PROMPT_CHARS = 10_000;
export const SHORT_TITLE_CHARS = 80;

/** A task as remembered (or shown): id, shortened title and status. */
export type TaskSnapshotItem = {
	id: string;
	title: string;
	status: TaskStatus;
};

export type TaskChangeKind = "added" | "completed" | "cancelled" | "removed" | "blocked" | "unblocked" | "reopened";

export type TaskChange = {
	kind: TaskChangeKind;
	id: string;
	title: string;
	/** The task's current status, for an added item. */
	status?: TaskStatus;
};

const CHANGE_ORDER: readonly TaskChangeKind[] = [
	"added",
	"completed",
	"cancelled",
	"removed",
	"blocked",
	"unblocked",
	"reopened",
];

const CHANGE_NOTICE = "The task list changed outside your task_list, for example by a person or a subagent:";
const KEEP_CHANGES = "Keep these changes unless the person asks otherwise.";

/** Keeps prompt text from closing the section tag early. */
export function sanitizePromptText(value: string): string {
	return value.replaceAll(/<\/powerpack-tasks\s*>/gi, "<\\/powerpack-tasks>");
}

/** A task title on one prompt line: whitespace collapsed, closing tag escaped, bounded length. */
export function shortenTitle(content: string): string {
	const clean = sanitizePromptText(content.replace(/\s+/g, " ").trim());
	const chars = Array.from(clean);
	if (chars.length <= SHORT_TITLE_CHARS) return clean;
	return `${chars.slice(0, SHORT_TITLE_CHARS - 1).join("")}…`;
}

/** The remembered/shown form of the live list. */
export function snapshotOf(items: readonly TaskItem[]): TaskSnapshotItem[] {
	return items.map((item) => ({ id: item.id, title: shortenTitle(item.content), status: item.status }));
}

/** The snapshot of a written task list, with the server's automatic in-progress promotion applied. */
export function writtenSnapshot(inputs: readonly TaskItemInput[]): TaskSnapshotItem[] {
	const hasActive = inputs.some((item) => item.status === "in_progress");
	const firstPending = hasActive ? -1 : inputs.findIndex((item) => item.status === "pending");
	return inputs.map((item, index) => ({
		id: item.id,
		title: shortenTitle(item.content),
		status: index === firstPending ? "in_progress" : item.status,
	}));
}

/** Counts of a snapshot's statuses, as `summarizeTasks` counts a task list. */
export function summarizeSnapshot(items: readonly TaskSnapshotItem[]): TaskSummary {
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

function statusChange(from: TaskStatus, to: TaskStatus): TaskChangeKind | undefined {
	if (from === to) return undefined;
	const isOpen = (status: TaskStatus) => status === "pending" || status === "in_progress";
	if (isOpen(from) && isOpen(to)) return undefined;
	if (to === "completed") return "completed";
	if (to === "cancelled") return "cancelled";
	if (to === "blocked") return "blocked";
	// `to` is pending or in_progress.
	if (from === "blocked") return "unblocked";
	return "reopened";
}

/** Meaningful differences between two snapshots, grouped in a fixed kind order. */
export function changesBetween(before: readonly TaskSnapshotItem[], after: readonly TaskSnapshotItem[]): TaskChange[] {
	const previous = new Map(before.map((item) => [item.id, item]));
	const afterIds = new Set(after.map((item) => item.id));
	const buckets = new Map<TaskChangeKind, TaskChange[]>(CHANGE_ORDER.map((kind) => [kind, []]));
	const push = (change: TaskChange) => buckets.get(change.kind)!.push(change);

	for (const item of after) {
		const old = previous.get(item.id);
		if (old === undefined) {
			push({ kind: "added", id: item.id, title: item.title, status: item.status });
			continue;
		}
		const kind = statusChange(old.status, item.status);
		if (kind !== undefined) push({ kind, id: item.id, title: item.title });
	}
	for (const item of before) {
		if (!afterIds.has(item.id)) push({ kind: "removed", id: item.id, title: item.title });
	}
	return CHANGE_ORDER.flatMap((kind) => buckets.get(kind)!);
}

/** The change lines as the model reads them. */
export function changeLines(changes: readonly TaskChange[]): string[] {
	return changes.map((change) => {
		const status = change.kind === "added" && change.status !== undefined ? ` [${change.status}]` : "";
		return `- ${change.kind}: ${change.id}: ${sanitizePromptText(change.title)}${status}`;
	});
}

/** The prompt section's text (or undefined when there is nothing to say). */
export function renderTaskSection(
	memory: readonly TaskSnapshotItem[] | undefined,
	state: TaskListState,
): string | undefined {
	const live = snapshotOf(state.items);
	const changes = memory === undefined ? [] : changesBetween(memory, live);
	const unfinished = state.items.filter((item) => item.status !== "completed" && item.status !== "cancelled");
	if (changes.length === 0 && unfinished.length === 0) return undefined;

	const lines: string[] = [];
	if (changes.length > 0) {
		lines.push(CHANGE_NOTICE);
		lines.push(...changeLines(changes));
		lines.push(KEEP_CHANGES);
	}
	if (unfinished.length > 0) {
		const summary = summarizeTasks(state.items);
		lines.push(
			`Active session task list (${summary.completed} completed, ${summary.cancelled} cancelled, ${unfinished.length} remaining):`,
		);
		for (const item of unfinished) {
			const note = item.note ? ` — ${sanitizePromptText(item.note)}` : "";
			lines.push(`- [${item.status}] (${item.priority}) ${item.id}: ${sanitizePromptText(item.content)}${note}`);
		}
	}
	return truncateText(lines.join("\n"), MAX_PROMPT_CHARS).text;
}

/** The tool error listing the changes a refused write must keep. */
export function refusalMessage(changes: readonly TaskChange[]): string {
	return [
		"Task list not written: the live list changed after you last saw it. Nothing was changed by this call.",
		CHANGE_NOTICE,
		...changeLines(changes),
		KEEP_CHANGES,
		"Call task_list again with a list that keeps these changes.",
	].join("\n");
}

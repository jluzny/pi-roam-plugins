// Server facet for powerpack.tasks: durable Chord thingValue with invariant enforcement and auto-promotion.

import { defineFacet, epochNow, invalid, uuidv7 } from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import {
	EMPTY_TASK_LIST,
	MAX_TASK_ITEMS,
	summarizeTasks,
	type TaskItem,
	type TaskItemInput,
	TaskListKind,
	TaskListState,
	type TaskSummary,
} from "./contract.ts";
import { messages } from "./messages.ts";
import { tasksPlugin } from "./plugin.ts";

// Value name `"state"` stays distinct from kind name `"list"` to avoid duplicate Chord service registration.
const ListValue = tasksPlugin.thingValue(TaskListKind, "state", {
	version: 1,
	schema: TaskListState,
	empty: EMPTY_TASK_LIST,
});

/** Ensures at least one item is `in_progress` whenever pending items remain. */
function enforceInProgress(items: readonly TaskItem[], now: ReturnType<typeof epochNow>): TaskItem[] {
	const hasActive = items.some((item) => item.status === "in_progress");
	if (hasActive) return [...items];
	const firstPending = items.findIndex((item) => item.status === "pending");
	if (firstPending === -1) return [...items];
	return items.map((item, idx) => (idx === firstPending ? { ...item, status: "in_progress", updatedAt: now } : item));
}

function requireContent(raw: string): string {
	const trimmed = raw.trim();
	if (trimmed === "") {
		throw invalid("args", "tasks: content must not be empty", { message: messages.message("emptyContent") });
	}
	return trimmed;
}

function normalizeInputs(inputs: readonly TaskItemInput[], now: ReturnType<typeof epochNow>): TaskItem[] {
	if (inputs.length > MAX_TASK_ITEMS) {
		throw invalid("args", "tasks: too many items", { message: messages.message("tooManyItems") });
	}
	const seen = new Set<string>();
	const normalized: TaskItem[] = [];
	for (const input of inputs) {
		if (seen.has(input.id)) {
			throw invalid("args", `tasks: duplicate item id ${input.id}`, {
				message: messages.message("duplicateId", input.id),
			});
		}
		seen.add(input.id);
		normalized.push({
			id: input.id,
			content: requireContent(input.content),
			status: input.status,
			priority: input.priority ?? "medium",
			...(input.note === undefined ? {} : { note: input.note }),
			updatedAt: now,
		});
	}
	return enforceInProgress(normalized, now);
}

export default defineFacet((host) => {
	thingServer(host, TaskListKind, {
		values: [ListValue],
		implement: ({ thing, self }) => {
			const list = ListValue.at(self, thing);
			return {
				list: () => list.value,
				sync: async ({ items, explanation }, ctx) => {
					const now = epochNow();
					const normalized = normalizeInputs(items, now);
					const summary = summarizeTasks(normalized);
					await list.update(
						() => ({
							items: normalized,
							...(explanation === undefined ? {} : { explanation }),
							updatedAt: now,
						}),
						ctx,
					);
					return summary;
				},
				addItem: async ({ id, content, priority, note }, ctx) => {
					const trimmedContent = requireContent(content);
					const now = epochNow();
					const itemId = id ?? `t-${uuidv7().slice(-8)}`;
					let created: TaskItem | undefined;
					await list.update((current) => {
						if (current.items.length >= MAX_TASK_ITEMS) {
							throw invalid("args", "tasks: too many items", { message: messages.message("tooManyItems") });
						}
						if (current.items.some((existing) => existing.id === itemId)) {
							throw invalid("args", `tasks: duplicate item id ${itemId}`, {
								message: messages.message("duplicateId", itemId),
							});
						}
						const status = current.items.some((existing) => existing.status === "in_progress")
							? "pending"
							: "in_progress";
						created = {
							id: itemId,
							content: trimmedContent,
							status,
							priority: priority ?? "medium",
							...(note === undefined ? {} : { note }),
							updatedAt: now,
						};
						return {
							...current,
							items: [...current.items, created],
							updatedAt: now,
						};
					}, ctx);
					return created!;
				},
				setStatus: async ({ itemId, status, note }, ctx) => {
					const now = epochNow();
					let summary: TaskSummary = summarizeTasks([]);
					await list.update((current) => {
						const index = current.items.findIndex((item) => item.id === itemId);
						if (index === -1) {
							throw invalid("args", `tasks: item ${itemId} not found`, {
								message: messages.message("missingItem", itemId),
							});
						}
						const updated = current.items.map((item, i) =>
							i === index
								? {
										...item,
										status,
										...(note === undefined ? {} : { note }),
										updatedAt: now,
									}
								: item,
						);
						const finalItems = enforceInProgress(updated, now);
						summary = summarizeTasks(finalItems);
						return { ...current, items: finalItems, updatedAt: now };
					}, ctx);
					return summary;
				},
				setPriority: async ({ itemId, priority }, ctx) => {
					const now = epochNow();
					let summary: TaskSummary = summarizeTasks([]);
					await list.update((current) => {
						const index = current.items.findIndex((item) => item.id === itemId);
						if (index === -1) {
							throw invalid("args", `tasks: item ${itemId} not found`, {
								message: messages.message("missingItem", itemId),
							});
						}
						const updated = current.items.map((item, i) =>
							i === index ? { ...item, priority, updatedAt: now } : item,
						);
						summary = summarizeTasks(updated);
						return { ...current, items: updated, updatedAt: now };
					}, ctx);
					return summary;
				},
				removeItem: async ({ itemId }, ctx) => {
					const now = epochNow();
					let summary: TaskSummary = summarizeTasks([]);
					await list.update((current) => {
						const filtered = enforceInProgress(
							current.items.filter((item) => item.id !== itemId),
							now,
						);
						summary = summarizeTasks(filtered);
						return { ...current, items: filtered, updatedAt: now };
					}, ctx);
					return summary;
				},
				clear: async (_args, ctx) => {
					const now = epochNow();
					await list.update(() => ({ items: [], updatedAt: now }), ctx);
					return summarizeTasks([]);
				},
			};
		},
		making: async ({ thing, input }, ctx) => {
			const now = epochNow();
			const items = input.items === undefined ? [] : normalizeInputs(input.items, now);
			await ListValue.start(
				thing,
				{
					items,
					...(input.explanation === undefined ? {} : { explanation: input.explanation }),
					updatedAt: items.length > 0 ? now : EMPTY_TASK_LIST.updatedAt,
				},
				ctx,
			);
		},
	});
});

// Worker facet for powerpack.tasks: direct model-only `task_list` tool, kind tools, and compaction-resilient prompt section.

import {
	agentTool,
	arr,
	defineFacet,
	described,
	obj,
	opt,
	str,
	Workspace,
	WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { type ConversationId, chord, defineDoc, section } from "@earendil-works/pi-roam/v1/worker";
import {
	answered,
	defineTool,
	getThingWith,
	type HeldThing,
	MAKER_NOTE,
	makeAsAgents,
	type SessionObjects,
	thingHarness,
	thingTools,
	WORKSPACE_FROM,
} from "@earendil-works/pi-roam/v1/worker/harness";
import {
	changesBetween,
	refusalMessage,
	renderTaskSection,
	snapshotOf,
	summarizeSnapshot,
	type TaskSnapshotItem,
	writtenSnapshot,
} from "./changes.ts";
import {
	EMPTY_TASK_LIST,
	MAX_TASK_ITEMS,
	summarizeTasks,
	TASK_ID_PATTERN,
	TaskItemInput,
	TaskListId,
	TaskListKind,
	TaskListState,
	TaskPriority,
	TaskStatus,
	TaskSummary,
} from "./contract.ts";
import { tasksPlugin } from "./plugin.ts";

type Held = HeldThing<typeof TaskListKind>;

const LIST_FROM = `\`list\` from ${agentTool(Workspace.name, "things")}({ kind: "powerpack__tasks__list" }) or a make's answer`;

function formatSummaryLine(summary: TaskSummary): string {
	const parts: string[] = [`${summary.total} total`];
	if (summary.inProgress > 0) parts.push(`${summary.inProgress} in progress`);
	if (summary.pending > 0) parts.push(`${summary.pending} pending`);
	if (summary.completed > 0) parts.push(`${summary.completed} completed`);
	if (summary.blocked > 0) parts.push(`${summary.blocked} blocked`);
	if (summary.cancelled > 0) parts.push(`${summary.cancelled} cancelled`);
	return `Task list updated (${parts.join(", ")}).`;
}

/** The task list last written by task_list in a conversation: its id and its tasks (survives worker restarts). */
type TaskMemory = {
	list: TaskListId | null;
	tasks: TaskSnapshotItem[];
};

/** The list last written by task_list, per conversation; survives worker restarts. */
const TaskMemoryDoc = defineDoc<TaskMemory>({
	kind: tasksPlugin.id("task-memory"),
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "initial",
	initial: () => ({ list: null, tasks: [] }),
	checkpointWhen: () => true,
});

function cloneSnapshot(items: readonly TaskSnapshotItem[]): TaskSnapshotItem[] {
	return items.map((item) => ({ ...item }));
}

/** The status an item ends with after `setStatus` (the server promotes the first pending task when none is in progress). */
function statusAfterSet(
	before: readonly TaskSnapshotItem[],
	itemId: string,
	requested: TaskStatus,
): TaskStatus | undefined {
	const index = before.findIndex((item) => item.id === itemId);
	if (index === -1) return undefined;
	if (requested === "in_progress") return requested;
	const hasActive = before.some((item, at) => (at === index ? requested : item.status) === "in_progress");
	if (hasActive) return requested;
	const firstPending = before.findIndex((item, at) => (at === index ? requested : item.status) === "pending");
	return index === firstPending ? "in_progress" : requested;
}

function formatReadableList(state: TaskListState): string {
	if (state.items.length === 0) return "Task list is empty.";
	const summary = summarizeTasks(state.items);
	const lines = [`Tasks (${summary.completed}/${summary.total} completed):`];
	for (const item of state.items) {
		const note = item.note ? ` — ${item.note}` : "";
		lines.push(`- [${item.status}] (${item.priority}) ${item.id}: ${item.content}${note}`);
	}
	return lines.join("\n");
}

export default defineFacet((_host, self) => {
	let activeHeld: Held | undefined;
	let activeObjects: SessionObjects | undefined;
	let createdId: TaskListId | undefined;
	let creating: Promise<TaskListId> | undefined;
	const shown = new Map<ConversationId, TaskMemory>();

	thingTools(self, TaskListKind, {
		description: "Task list: live collaborative checklist for multi-deliverable work in a session or workspace.",
		instructions:
			"Use the direct `task_list` tool for the session's active checklist, or these kind tools to act on a specific task list thing.",
		tools: ({ here, given }) => [
			defineTool({
				name: "make",
				description: `Creates a new task list in this session or a workspace (${WORKSPACE_FROM}). ${MAKER_NOTE}`,
				parameters: obj({
					workspace: opt(WorkspaceId),
					name: opt(str({ min: 1, max: 120 })),
					items: opt(arr(TaskItemInput, { max: MAX_TASK_ITEMS })),
					explanation: opt(str({ max: 2000 })),
				}),
				structuredOutputSchema: obj({ list: TaskListId }),
				execute: async ({ workspace, name, items, explanation }, api, context) => {
					const list = await chord(
						(ctx) =>
							makeAsAgents(
								here,
								workspace,
								TaskListKind,
								{ name: name ?? "Tasks", input: { items, explanation } },
								ctx,
							),
						context,
					);
					// A new session list is the agent's own, not an outside change: hold it and record what it made as shown.
					if (workspace === undefined || workspace === here.info.value.workspace) {
						await given(TaskListKind, list, context);
						shown.set(api.conversationId, { list, tasks: writtenSnapshot(items ?? []) });
					}
					return answered({ list });
				},
			}),
			defineTool({
				name: "read",
				description: `Reads all items in a task list (${LIST_FROM}).`,
				parameters: obj({ list: TaskListId }),
				structuredOutputSchema: TaskListState,
				replay: "safe",
				execute: async ({ list }, _api, context) =>
					answered(
						await chord(async (ctx) => (await getThingWith(TaskListKind, list, "read", ctx)).list.value, context),
					),
			}),
			defineTool({
				name: "set-status",
				description: `Updates the status of one task item (${LIST_FROM}).`,
				parameters: obj({
					list: TaskListId,
					itemId: str({ pattern: TASK_ID_PATTERN }),
					status: TaskStatus,
					note: opt(str({ max: 2000 })),
				}),
				structuredOutputSchema: TaskSummary,
				execute: async ({ list, itemId, status, note }, api, context) => {
					const { summary, before } = await chord(async (ctx) => {
						const ref = await getThingWith(TaskListKind, list, "write", ctx);
						const before = snapshotOf(ref.list.value.items);
						return { summary: await ref.setStatus({ itemId, status, note }, ctx), before };
					}, context);
					const finalStatus = statusAfterSet(before, itemId, status);
					const shownMemory = shown.get(api.conversationId);
					const stored = await api.snapshot(TaskMemoryDoc, api.conversationId, context);
					let unseenBefore: TaskStatus | undefined;
					if (finalStatus !== undefined && list === (activeHeld?.thing ?? createdId)) {
						const beforeRow = before.find((item) => item.id === itemId);
						const shownRow =
							shownMemory?.list === list ? shownMemory.tasks.find((item) => item.id === itemId) : undefined;
						const storedRow = stored?.list === list ? stored.tasks.find((item) => item.id === itemId) : undefined;
						const baseline = shownRow ?? storedRow;
						// A person (or subagent) may have changed the item since the model last saw it; leave memory old so it is reported.
						const unseen =
							baseline !== undefined &&
							beforeRow !== undefined &&
							changesBetween([baseline], [beforeRow]).length > 0;
						if (unseen && beforeRow !== undefined) unseenBefore = beforeRow.status;
						if (!unseen && stored !== undefined && stored.list === list && storedRow !== undefined) {
							await api.commit(async (tx) => {
								const doc = await tx.doc(TaskMemoryDoc, api.conversationId);
								if (doc.list !== list) return;
								const row = doc.tasks.find((item) => item.id === itemId);
								if (row !== undefined) row.status = finalStatus;
							}, context);
						}
						// Re-read just before writing: a parallel set-status for another item may have updated the shown map.
						const latestShown = shown.get(api.conversationId);
						if (latestShown?.list === list) {
							const row = latestShown.tasks.find((item) => item.id === itemId);
							if (row !== undefined) {
								shown.set(api.conversationId, {
									list,
									tasks: latestShown.tasks.map((item) =>
										item.id === itemId ? { ...item, status: finalStatus } : { ...item },
									),
								});
							}
						}
					}
					const answer = answered(summary);
					if (unseenBefore === undefined || finalStatus === undefined) return answer;
					return {
						...answer,
						output: [
							{
								type: "text" as const,
								text: `Task ${itemId} had been changed outside your task_list to ${unseenBefore} before this call; it is now ${finalStatus}.\n${answer.output[0].text}`,
							},
						],
					};
				},
			}),
			defineTool({
				name: "set-priority",
				description: `Updates the priority of one task item (${LIST_FROM}).`,
				parameters: obj({
					list: TaskListId,
					itemId: str({ pattern: TASK_ID_PATTERN }),
					priority: TaskPriority,
				}),
				structuredOutputSchema: TaskSummary,
				execute: async ({ list, itemId, priority }, _api, context) =>
					answered(
						await chord(
							async (ctx) =>
								(await getThingWith(TaskListKind, list, "write", ctx)).setPriority({ itemId, priority }, ctx),
							context,
						),
					),
			}),
		],
	});

	// Hoisted outside `thingHarness` so task edits read live watchables without reinstalling Durable extensions.
	const promptSection = section("powerpack-tasks", async (input, context) => {
		const memory = await input.read.snapshot(TaskMemoryDoc, input.conversationId, context);
		if (activeHeld === undefined) {
			// A known list that is not held (for example its read tick was removed): say nothing and keep the last shown copy.
			if ((memory?.list ?? createdId ?? null) !== null) return undefined;
			shown.set(input.conversationId, { list: null, tasks: [] });
			return undefined;
		}
		const read = withTicks(activeHeld.ref, "read");
		if (read === undefined) return undefined;
		const state = read.list.value;
		const currentId = activeHeld.thing;
		shown.set(input.conversationId, { list: currentId, tasks: snapshotOf(state.items) });
		// Memory of another list does not describe this one.
		return renderTaskSection(memory?.list === currentId ? memory.tasks : undefined, state);
	});

	const taskListTool = defineTool({
		name: "task_list",
		direct: true,
		callers: ["model"],
		scope: "main",
		// A round with task_list runs in call order, so two writes cannot race each other.
		executionMode: "sequential",
		description:
			"Reads or replaces this session's live task checklist. Use only for requests with several separate deliverables, " +
			"long multi-phase work, or an explicit checklist request; skip for single-objective work. Omit `tasks` to read; " +
			"supply `tasks` with stable ids to replace the list (at least one item stays `in_progress` while pending work remains). " +
			"Call directly, not from Code Mode.",
		parameters: obj({
			tasks: opt(
				described(arr(TaskItemInput, { max: MAX_TASK_ITEMS }), "Full ordered list of tasks; omit to read."),
			),
			explanation: opt(described(str({ max: 2000 }), "Brief note when scope, order, or approach changes.")),
		}),
		execute: async ({ tasks, explanation }, api, context) => {
			if (tasks === undefined) {
				const targetId = activeHeld?.thing ?? createdId;
				if (targetId === undefined) {
					return {
						output: [{ type: "text", text: "No task list exists in this session yet." }],
						details: { mode: "read", total: 0 },
					};
				}
				const state = await chord(
					async (ctx) => (await getThingWith(TaskListKind, targetId, "read", ctx)).list.value,
					context,
				);
				return {
					output: [{ type: "text", text: formatReadableList(state) }],
					details: { mode: "read", total: state.items.length },
				};
			}

			const objects = activeObjects;
			if (objects === undefined) {
				throw new Error("tasks: session is not ready yet");
			}

			const currentId = activeHeld?.thing ?? createdId;
			const liveList = currentId ?? null;
			const liveState = await chord(
				async (ctx) =>
					currentId === undefined
						? EMPTY_TASK_LIST
						: (await getThingWith(TaskListKind, currentId, "read", ctx)).list.value,
				context,
			);
			const liveSnapshot = snapshotOf(liveState.items);
			let baseline = shown.get(api.conversationId);
			if (baseline === undefined) {
				const memory = await api.snapshot(TaskMemoryDoc, api.conversationId, context);
				if (memory !== undefined) baseline = { list: memory.list, tasks: cloneSnapshot(memory.tasks) };
			}
			if (baseline !== undefined && liveList !== null) {
				// A different live list (a new session list) is compared against empty, so its tasks show as added.
				const against = baseline.list === liveList ? baseline.tasks : [];
				const changes = changesBetween(against, liveSnapshot);
				if (changes.length > 0) {
					// The refusal lists these changes, so the model has now seen them: a retry can pass even if no prompt renders.
					shown.set(api.conversationId, { list: liveList, tasks: cloneSnapshot(liveSnapshot) });
					throw new Error(refusalMessage(changes));
				}
			}

			const written = writtenSnapshot(tasks);

			let targetId = currentId;
			let alreadyInitialized = false;
			if (targetId === undefined) {
				// Coalesce concurrent first writes so only one session TaskList thing is created.
				if (creating === undefined) {
					alreadyInitialized = true;
					creating = (async () => {
						const madeId = await chord(
							(ctx) =>
								makeAsAgents(
									objects.here,
									undefined,
									TaskListKind,
									{ name: "Tasks", input: { items: tasks, explanation } },
									ctx,
								),
							context,
						);
						createdId = madeId;
						await objects.given(TaskListKind, madeId, context);
						return madeId;
					})().finally(() => {
						creating = undefined;
					});
				}
				targetId = await creating;
			}

			const summary = alreadyInitialized
				? summarizeSnapshot(written)
				: await chord(async (ctx) => {
						const ref = await getThingWith(TaskListKind, targetId, "write", ctx);
						return ref.sync({ items: tasks, explanation }, ctx);
					}, context);

			// Memory and the shown copy are what task_list wrote, not a later read a person's click could slip into.
			await api.commit(async (tx) => {
				const doc = await tx.doc(TaskMemoryDoc, api.conversationId);
				doc.list = targetId;
				doc.tasks = cloneSnapshot(written);
			}, context);
			shown.set(api.conversationId, { list: targetId, tasks: cloneSnapshot(written) });

			return {
				output: [{ type: "text", text: formatSummaryLine(summary) }],
				details: { mode: "sync", total: summary.total },
			};
		},
	});

	const TOOLS = [taskListTool] as const;
	const PROMPT = [promptSection] as const;

	// Bind strictly to session-local task lists so `task_list` never clobbers a shared ancestor workspace checklist.
	thingHarness(self, TaskListKind, (things, objects) => {
		const sessionId = objects.here.info.value.workspace;
		const sessionList = things.findLast((item) => item.workspace === sessionId);
		activeObjects = objects;
		activeHeld = sessionList;
		if (sessionList !== undefined) createdId = sessionList.thing;
		else if (creating === undefined) createdId = undefined;

		return {
			tools: TOOLS,
			prompt: PROMPT,
		};
	});
});

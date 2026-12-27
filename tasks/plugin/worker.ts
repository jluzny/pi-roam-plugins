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
import { chord, section } from "@earendil-works/pi-roam/v1/worker";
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
import { truncateText } from "../../shared/text.ts";
import {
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

type Held = HeldThing<typeof TaskListKind>;

const MAX_PROMPT_CHARS = 10_000;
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

function sanitizePromptText(value: string): string {
	return value.replaceAll(/<\/powerpack-tasks\s*>/gi, "<\\/powerpack-tasks>");
}

function renderActivePrompt(state: TaskListState): string | undefined {
	const unfinished = state.items.filter((item) => item.status !== "completed" && item.status !== "cancelled");
	if (unfinished.length === 0) return undefined;
	const summary = summarizeTasks(state.items);
	const lines = [
		`Active session task list (${summary.completed} completed, ${summary.cancelled} cancelled, ${unfinished.length} remaining):`,
	];
	for (const item of unfinished) {
		const note = item.note ? ` — ${sanitizePromptText(item.note)}` : "";
		lines.push(`- [${item.status}] (${item.priority}) ${item.id}: ${sanitizePromptText(item.content)}${note}`);
	}
	return truncateText(lines.join("\n"), MAX_PROMPT_CHARS).text;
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

	thingTools(self, TaskListKind, {
		description: "Task list: live collaborative checklist for multi-deliverable work in a session or workspace.",
		instructions:
			"Use the direct `task_list` tool for the session's active checklist, or these kind tools to act on a specific task list thing.",
		tools: ({ here }) => [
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
				execute: async ({ workspace, name, items, explanation }, _api, context) =>
					answered({
						list: await chord(
							(ctx) =>
								makeAsAgents(
									here,
									workspace,
									TaskListKind,
									{ name: name ?? "Tasks", input: { items, explanation } },
									ctx,
								),
							context,
						),
					}),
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
				execute: async ({ list, itemId, status, note }, _api, context) =>
					answered(
						await chord(
							async (ctx) =>
								(await getThingWith(TaskListKind, list, "write", ctx)).setStatus({ itemId, status, note }, ctx),
							context,
						),
					),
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
	const promptSection = section("powerpack-tasks", () => {
		const read = activeHeld === undefined ? undefined : withTicks(activeHeld.ref, "read");
		if (read === undefined) return undefined;
		return renderActivePrompt(read.list.value);
	});

	const taskListTool = defineTool({
		name: "task_list",
		direct: true,
		callers: ["model"],
		scope: "main",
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
		execute: async ({ tasks, explanation }, _api, context) => {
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

			let targetId = activeHeld?.thing ?? createdId;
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

			const summary = await chord(async (ctx) => {
				if (alreadyInitialized) {
					const ref = await getThingWith(TaskListKind, targetId, "read", ctx);
					return summarizeTasks(ref.list.value.items);
				}
				const ref = await getThingWith(TaskListKind, targetId, "write", ctx);
				return ref.sync({ items: tasks, explanation }, ctx);
			}, context);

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

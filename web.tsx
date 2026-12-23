// Page facet for powerpack.tasks: standalone view, live Tasks session side pane, header counter, ⌘K command, and tool card.

import { Button, Chip, Stack, Text } from "@earendil-works/elanor-react";
import { defineFacet, idOf, Translations, Workspace } from "@earendil-works/pi-roam/v1";
import {
	command,
	ErrorLine,
	InputRow,
	NotAvailable,
	RowList,
	RowNote,
	TaskAltIcon,
	type ThingViewProps,
	thingPage,
	useAction,
	useCommand,
	useHeld,
	useMakeIn,
	useMessages,
	useThing,
	useThings,
} from "@earendil-works/pi-roam/v1/web";
import {
	type SessionPartProps,
	SessionParts,
	type SideCommandsProps,
	type SidePartProps,
	sidePart,
	toolCard,
	useSessionSide,
} from "@earendil-works/pi-roam/v1/web/transcript";
import { useState } from "react";
import {
	summarizeTasks,
	type TaskItem,
	type TaskListId,
	TaskListKind,
	TaskListView,
	type TaskPriority,
	type TaskStatus,
} from "./contract.ts";
import { TasksPane } from "./contract.web.ts";
import { messages } from "./messages.ts";
import { tasksPlugin } from "./plugin.ts";

const READ_LIST = ["list"] as const;
type HeldList = ThingViewProps<typeof TaskListKind, typeof READ_LIST>["held"];

const OPEN_TASKS_COMMAND = {
	id: tasksPlugin.id("open-tasks"),
	title: messages.message("openCommand"),
	icon: TaskAltIcon,
};

function nextStatus(status: TaskStatus): TaskStatus {
	if (status === "pending") return "in_progress";
	if (status === "in_progress") return "completed";
	return "pending";
}

function nextPriority(priority: TaskPriority): TaskPriority {
	if (priority === "high") return "medium";
	if (priority === "medium") return "low";
	return "high";
}

function statusLabelKey(status: TaskStatus) {
	switch (status) {
		case "pending":
			return "statusPending" as const;
		case "in_progress":
			return "statusInProgress" as const;
		case "completed":
			return "statusCompleted" as const;
		case "blocked":
			return "statusBlocked" as const;
		case "cancelled":
			return "statusCancelled" as const;
	}
}

function priorityLabelKey(priority: TaskPriority) {
	switch (priority) {
		case "high":
			return "priorityHigh" as const;
		case "medium":
			return "priorityMedium" as const;
		case "low":
			return "priorityLow" as const;
	}
}

function TaskRow({ item, write }: { readonly item: TaskItem; readonly write: HeldList["can"]["write"] }) {
	const action = useAction(write);
	const { t } = useMessages(messages);
	const isBlocked = item.status === "blocked";
	const isCancelled = item.status === "cancelled";

	return (
		<li data-task-item={item.id} data-task-status={item.status}>
			<Stack gap="xxSmall">
				<Stack direction="row" gap="xSmall">
					<Chip.Root density="compact">
						<Chip.Label>{t(statusLabelKey(item.status))}</Chip.Label>
					</Chip.Root>
					<Chip.Root density="compact">
						<Chip.Label>{t(priorityLabelKey(item.priority))}</Chip.Label>
					</Chip.Root>
					<Text>{item.content}</Text>
				</Stack>
				{item.note !== undefined && item.note !== "" && <RowNote>{item.note}</RowNote>}
				{write !== undefined && (
					<Stack direction="row" gap="xxSmall">
						<Button
							density="compact"
							disabled={action.pending}
							hierarchy="secondary"
							onClick={() =>
								action.run((ctx) => write.setStatus({ itemId: item.id, status: nextStatus(item.status) }, ctx))
							}
						>
							{t("advance")}
						</Button>
						<Button
							density="compact"
							disabled={action.pending}
							hierarchy="secondary"
							onClick={() =>
								action.run((ctx) =>
									write.setStatus({ itemId: item.id, status: isBlocked ? "pending" : "blocked" }, ctx),
								)
							}
						>
							{isBlocked ? t("unblock") : t("block")}
						</Button>
						<Button
							density="compact"
							disabled={action.pending}
							hierarchy="secondary"
							onClick={() =>
								action.run((ctx) =>
									write.setStatus({ itemId: item.id, status: isCancelled ? "pending" : "cancelled" }, ctx),
								)
							}
						>
							{isCancelled ? t("restore") : t("cancel")}
						</Button>
						<Button
							density="compact"
							disabled={action.pending}
							hierarchy="secondary"
							onClick={() =>
								action.run((ctx) =>
									write.setPriority({ itemId: item.id, priority: nextPriority(item.priority) }, ctx),
								)
							}
						>
							{t(priorityLabelKey(item.priority))}
						</Button>
						<Button
							density="compact"
							disabled={action.pending}
							hierarchy="secondary"
							onClick={() => action.run((ctx) => write.removeItem({ itemId: item.id }, ctx))}
						>
							{t("remove")}
						</Button>
					</Stack>
				)}
				<ErrorLine text={action.error} />
			</Stack>
		</li>
	);
}

function TaskListBody({ held }: { readonly held: HeldList }) {
	const { list } = held.data;
	const write = held.can.write;
	const addAction = useAction(write);
	const clearAction = useAction(write);
	const [draft, setDraft] = useState("");
	const [hideDone, setHideDone] = useState(false);
	const { t } = useMessages(messages);

	const summary = summarizeTasks(list.items);
	const visible = hideDone
		? list.items.filter((item) => item.status !== "completed" && item.status !== "cancelled")
		: list.items;

	const submitAdd = async () => {
		if (write === undefined || draft.trim() === "") return;
		const res = await addAction.run((ctx) => write.addItem({ content: draft.trim() }, ctx));
		if (res.kind === "done") setDraft("");
	};

	return (
		<Stack data-task-list-view gap="small">
			<Stack direction="row" gap="xSmall">
				<Chip.Root data-task-summary density="compact">
					<Chip.Label>{t("headerBadge", summary.completed, summary.total)}</Chip.Label>
				</Chip.Root>
				<Button density="compact" hierarchy="secondary" onClick={() => setHideDone((v) => !v)}>
					{hideDone ? t("showDone") : t("hideDone")}
				</Button>
				{write !== undefined && list.items.length > 0 && (
					<Button
						density="compact"
						disabled={clearAction.pending}
						hierarchy="secondary"
						onClick={() => clearAction.run((ctx) => write.clear({}, ctx))}
					>
						{t("clearList")}
					</Button>
				)}
			</Stack>

			{list.explanation !== undefined && <RowNote>{list.explanation}</RowNote>}

			{write !== undefined && (
				<RowList>
					<InputRow
						end={
							<Button
								density="compact"
								disabled={draft.trim() === "" || addAction.pending}
								onClick={() => void submitAdd()}
								pending={addAction.pending}
							>
								{t("addButton")}
							</Button>
						}
						label={t("addButton")}
						onChange={setDraft}
						onSubmit={() => void submitAdd()}
						placeholder={t("addPlaceholder")}
						value={draft}
					/>
				</RowList>
			)}

			<ErrorLine text={addAction.error} />
			<ErrorLine text={clearAction.error} />

			{visible.length === 0 ? (
				<RowNote>{t("emptyList")}</RowNote>
			) : (
				<RowList>
					{visible.map((item) => (
						<TaskRow item={item} key={item.id} write={write} />
					))}
				</RowList>
			)}
		</Stack>
	);
}

function TaskListScreen({ held }: ThingViewProps<typeof TaskListKind, typeof READ_LIST>) {
	return <TaskListBody held={held} />;
}

const SESSION_LIST_FILTER = { kind: TaskListKind, from: "here" } as const;
const WORKSPACE_MAKES = ["makes"] as const;

function useSessionTaskList(session: SidePartProps<undefined>["session"]) {
	return useThings(session, SESSION_LIST_FILTER);
}

function TasksSidePane({ session }: SidePartProps<undefined>) {
	const things = useSessionTaskList(session);
	const workspace = useHeld(Workspace, { workspace: session }, WORKSPACE_MAKES);
	const makeIn = useMakeIn();
	const createAction = useAction();
	const { t } = useMessages(messages);

	switch (things.kind) {
		case "loading":
			return null;
		case "unavailable":
			return <NotAvailable />;
		case "failed":
			return <ErrorLine text={things.error} />;
		case "ready": {
			const row = things.rows.at(-1);
			const listId = row === undefined ? undefined : idOf(TaskListKind, row);
			if (listId === undefined) {
				const canCreate = workspace.kind === "ready" && workspace.held.data.makes.includes(TaskListKind.name);
				return (
					<Stack data-tasks-pane-empty gap="small">
						<RowNote>{t("emptySession")}</RowNote>
						{canCreate && (
							<Button
								onClick={() =>
									createAction.run((ctx) => makeIn(session, TaskListKind, { name: "Tasks", input: {} }, ctx))
								}
								pending={createAction.pending}
							>
								{t("createList")}
							</Button>
						)}
						<ErrorLine text={createAction.error} />
					</Stack>
				);
			}
			return <TasksPaneBody session={session} thing={listId} />;
		}
	}
}

function TasksPaneBody({
	session,
	thing,
}: {
	readonly session: SidePartProps<undefined>["session"];
	readonly thing: TaskListId;
}) {
	const hold = useThing(TaskListKind, session, thing, READ_LIST);
	switch (hold.kind) {
		case "loading":
			return null;
		case "unavailable":
			return <NotAvailable />;
		case "failed":
			return <ErrorLine text={hold.error} />;
		case "ready":
			return <TaskListBody held={hold.held} />;
	}
}

function TasksHeaderPill({ session }: SessionPartProps) {
	const things = useSessionTaskList(session);
	if (things.kind !== "ready") return null;
	const row = things.rows.at(-1);
	const listId = row === undefined ? undefined : idOf(TaskListKind, row);
	if (listId === undefined) return null;
	return <TasksHeaderCount session={session} thing={listId} />;
}

function TasksHeaderCount({
	session,
	thing,
}: {
	readonly session: SessionPartProps["session"];
	readonly thing: TaskListId;
}) {
	const hold = useThing(TaskListKind, session, thing, READ_LIST);
	const side = useSessionSide();
	const { t } = useMessages(messages);
	if (hold.kind !== "ready") return null;
	const summary = summarizeTasks(hold.held.data.list.items);
	if (summary.total === 0) return null;
	return (
		<Button
			data-tasks-header-pill
			density="compact"
			hierarchy="secondary"
			onClick={() => side?.open(TasksPane, undefined)}
		>
			{t("headerBadge", summary.completed, summary.total)}
		</Button>
	);
}

function TasksCommands({ open }: SideCommandsProps<undefined>) {
	useCommand(OPEN_TASKS_COMMAND, () => {
		open(undefined);
	});
	return null;
}

export default defineFacet((_host, self) => {
	command(self, OPEN_TASKS_COMMAND);

	thingPage(self, TaskListKind, {
		title: messages.message("kindTitle"),
		icon: TaskAltIcon,
		views: [
			{
				id: TaskListView,
				title: messages.message("viewTitle"),
				area: "main",
				component: TaskListScreen,
				read: READ_LIST,
			},
		],
	});

	self.contribute(SessionParts, [
		{ slot: "header", part: "powerpack.tasks.header", component: TasksHeaderPill },
		sidePart({
			token: TasksPane,
			title: messages.message("paneTitle"),
			icon: TaskAltIcon,
			component: TasksSidePane,
			commands: TasksCommands,
			placement: "beside",
			opens: "menu",
			keepMounted: false,
		}),
	]);

	toolCard(self, "task_list", {
		describe: (call) => ({
			kind: "tool",
			verb:
				call.args.kind === "object" && call.args.value.tasks === undefined
					? messages.message("cardRead")
					: messages.message("cardUpdated"),
		}),
		summary: (count, place) => ({ message: messages.message("cardSummary", count, place), count }),
	});

	self.contribute(Translations, messages.translations);
});

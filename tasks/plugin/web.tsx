// Page facet for powerpack.tasks: standalone view, live Tasks session side pane, header counter, ⌘K command, and tool card.

import { Button, Checkbox, IconButton, Menu, Meter, Switch } from "@earendil-works/elanor-react";
import { defineFacet, idOf, Translations, Workspace } from "@earendil-works/pi-roam/v1";
import {
	AddIcon,
	CheckIcon,
	ConfirmSheet,
	command,
	ErrorLine,
	MoreHorizIcon,
	NotAvailable,
	TaskAltIcon,
	type ThingViewProps,
	thingPage,
	useAction,
	useCommand,
	useHeld,
	useMakeIn,
	useMessages,
	useNarrowViewport,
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
import { type ReactNode, useRef, useState } from "react";
import {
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
import styles from "./tasks.module.css";

const READ_LIST = ["list"] as const;
type HeldList = ThingViewProps<typeof TaskListKind, typeof READ_LIST>["held"];

const OPEN_TASKS_COMMAND = {
	id: tasksPlugin.id("open-tasks"),
	title: messages.message("openCommand"),
	icon: TaskAltIcon,
};

/** Tasks that count toward progress: cancelled tasks leave both the total and the ticks. */
export function countTasks(items: readonly TaskItem[]): {
	readonly done: number;
	readonly total: number;
	readonly percent: number;
} {
	let done = 0;
	let total = 0;
	for (const item of items) {
		if (item.status === "cancelled") continue;
		total += 1;
		if (item.status === "completed") done += 1;
	}
	return { done, total, percent: total === 0 ? 0 : Math.floor((done / total) * 100) };
}

function isOpen(item: TaskItem): boolean {
	return item.status !== "completed" && item.status !== "cancelled";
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

const PRIORITIES: readonly TaskPriority[] = ["high", "medium", "low"];

function TaskProgress({ done, total }: { readonly done: number; readonly total: number }) {
	const { t } = useMessages(messages);
	const percent = Math.floor((done / total) * 100);
	return (
		<div className={styles.progress} data-task-progress={`${done}/${total}`}>
			<Meter.Root
				aria-label={t("tasksDone", done, total)}
				className={styles.bar}
				data-complete={done === total || undefined}
				max={total}
				value={done}
			>
				<Meter.Track className={styles.barTrack}>
					<Meter.Indicator className={styles.barFill} />
				</Meter.Track>
			</Meter.Root>
			<div className={styles.numbers}>
				<span>{t("tasksDone", done, total)}</span>
				<span>{t("percent", percent)}</span>
			</div>
		</div>
	);
}

function TaskRow({
	item,
	write,
	nextFocusId,
	onRemoved,
}: {
	readonly item: TaskItem;
	readonly write: HeldList["can"]["write"];
	readonly nextFocusId: string | undefined;
	readonly onRemoved: (removed: string, next: string | undefined) => void;
}) {
	const action = useAction(write);
	const { t } = useMessages(messages);
	const isBlocked = item.status === "blocked";
	const isCancelled = item.status === "cancelled";
	const isDone = item.status === "completed";

	const setStatus = (status: TaskStatus) => {
		if (write === undefined || action.pending) return;
		void action.run((ctx) => write.setStatus({ itemId: item.id, status }, ctx));
	};
	const setPriority = (priority: TaskPriority) => {
		if (write === undefined || action.pending) return;
		void action.run((ctx) => write.setPriority({ itemId: item.id, priority }, ctx));
	};
	const remove = () => {
		if (write === undefined || action.pending) return;
		void (async () => {
			const result = await action.run((ctx) => write.removeItem({ itemId: item.id }, ctx));
			if (result.kind === "done") onRemoved(item.id, nextFocusId);
		})();
	};

	const tagged = item.status === "in_progress" || isBlocked || isCancelled || item.priority === "high";

	return (
		<li
			aria-busy={action.pending || undefined}
			className={styles.row}
			data-task-item={item.id}
			data-task-priority={item.priority}
			data-task-status={item.status}
		>
			<div className={styles.rowInner}>
				<span className={styles.check}>
					<Checkbox.Root
						aria-label={item.content}
						checked={isDone}
						data-task-check=""
						disabled={write === undefined || isCancelled || action.pending}
						onCheckedChange={(checked) => setStatus(checked ? "completed" : "pending")}
					>
						<Checkbox.Indicator />
					</Checkbox.Root>
				</span>
				<div className={styles.rowMain}>
					<div className={styles.rowLine}>
						<span className={styles.text} data-task-text="">
							{item.content}
						</span>
						{tagged ? (
							<span className={styles.tags}>
								{item.status === "in_progress" ? (
									<>
										<span aria-hidden="true" className={styles.dot} data-task-in-progress="" />
										<span className={styles.hidden}>{t("statusInProgress")}</span>
									</>
								) : null}
								{isBlocked ? (
									<span className={`${styles.tag} ${styles.blocked}`} data-task-blocked="">
										{t("statusBlocked")}
									</span>
								) : null}
								{isCancelled ? <span className={styles.hidden}>{t("statusCancelled")}</span> : null}
								{item.priority === "high" ? (
									<span className={`${styles.tag} ${styles.high}`} data-task-high="">
										{t("priorityHigh")}
									</span>
								) : null}
							</span>
						) : null}
					</div>
					{item.note !== undefined && item.note !== "" ? (
						<p className={styles.note} data-task-note="">
							{item.note}
						</p>
					) : null}
				</div>
				{write === undefined ? null : (
					<span className={styles.more}>
						<Menu.Root>
							<Menu.Trigger
								render={
									<IconButton
										aria-label={t("taskActions", item.content)}
										data-task-more=""
										density="compact"
										hierarchy="tertiary"
									/>
								}
							>
								<MoreHorizIcon />
							</Menu.Trigger>
							<Menu.Portal>
								<Menu.Positioner align="end" sideOffset={4}>
									<Menu.Popup
										finalFocus={() =>
											document.querySelector<HTMLElement>(
												`[data-task-item="${item.id}"] [data-task-more]`,
											) ?? false
										}
									>
										{!isCancelled && item.status !== "in_progress" ? (
											<Menu.Item data-task-action="progress" onClick={() => setStatus("in_progress")}>
												{t("markInProgress")}
											</Menu.Item>
										) : null}
										{isCancelled ? null : isBlocked ? (
											<Menu.Item data-task-action="unblock" onClick={() => setStatus("pending")}>
												{t("unblock")}
											</Menu.Item>
										) : (
											<Menu.Item data-task-action="block" onClick={() => setStatus("blocked")}>
												{t("block")}
											</Menu.Item>
										)}
										{isCancelled ? (
											<Menu.Item data-task-action="restore" onClick={() => setStatus("pending")}>
												{t("restore")}
											</Menu.Item>
										) : (
											<Menu.Item data-task-action="cancel" onClick={() => setStatus("cancelled")}>
												{t("cancel")}
											</Menu.Item>
										)}
										<Menu.Separator />
										<Menu.Group>
											<Menu.GroupLabel>{t("priority")}</Menu.GroupLabel>
											{PRIORITIES.map((priority) => {
												const current = item.priority === priority;
												return (
													<Menu.Item
														data-task-current={current ? "" : undefined}
														data-task-priority-option={priority}
														endAdornment={current ? <CheckIcon aria-hidden="true" /> : undefined}
														key={priority}
														onClick={() => setPriority(priority)}
													>
														{t(priorityLabelKey(priority))}
														{current ? <span className={styles.hidden}> ({t("current")})</span> : null}
													</Menu.Item>
												);
											})}
										</Menu.Group>
										<Menu.Separator />
										<Menu.Item data-task-action="remove" onClick={remove}>
											{t("remove")}
										</Menu.Item>
									</Menu.Popup>
								</Menu.Positioner>
							</Menu.Portal>
						</Menu.Root>
					</span>
				)}
			</div>
			<ErrorLine text={action.error} />
		</li>
	);
}

function ListMenu({ onClear }: { readonly onClear: () => void }) {
	const { t } = useMessages(messages);
	return (
		<Menu.Root>
			<Menu.Trigger
				render={
					<IconButton
						aria-label={t("listActions")}
						data-task-list-more=""
						density="compact"
						hierarchy="tertiary"
					/>
				}
			>
				<MoreHorizIcon />
			</Menu.Trigger>
			<Menu.Portal>
				<Menu.Positioner align="end" sideOffset={4}>
					<Menu.Popup finalFocus={() => document.querySelector<HTMLElement>("[data-task-list-more]") ?? false}>
						<Menu.Item data-task-clear="" onClick={onClear}>
							{t("clearList")}
						</Menu.Item>
					</Menu.Popup>
				</Menu.Positioner>
			</Menu.Portal>
		</Menu.Root>
	);
}

function TaskListBody({ held }: { readonly held: HeldList }) {
	const { list } = held.data;
	const write = held.can.write;
	const addAction = useAction(write);
	const [draft, setDraft] = useState("");
	const [onlyOpen, setOnlyOpen] = useState(false);
	const [askingClear, setAskingClear] = useState(false);
	const root = useRef<HTMLDivElement | null>(null);
	const addInput = useRef<HTMLInputElement | null>(null);
	const { t } = useMessages(messages);

	const counts = countTasks(list.items);
	const visible = onlyOpen ? list.items.filter(isOpen) : list.items;

	// The menu's own focus goes with the row it closed in: once the row is gone, the next row's menu or the add line takes it.
	const focusAfterRemove = (removed: string, next: string | undefined, tries = 0) => {
		if (root.current === null) return;
		if (root.current.querySelector(`[data-task-item="${removed}"]`) !== null && tries < 30) {
			setTimeout(() => focusAfterRemove(removed, next, tries + 1), 16);
			return;
		}
		const target =
			(next === undefined
				? null
				: root.current.querySelector<HTMLElement>(`[data-task-item="${next}"] [data-task-more]`)) ??
			addInput.current ??
			root.current.querySelector<HTMLElement>("[data-task-more]");
		target?.focus();
	};

	const submitAdd = () => {
		if (write === undefined || addAction.pending) return;
		const content = draft.trim();
		if (content === "") return;
		void (async () => {
			const result = await addAction.run((ctx) => write.addItem({ content }, ctx));
			if (result.kind === "done") setDraft("");
		})();
	};

	return (
		<div className={styles.view} data-task-list-view="" ref={root}>
			{list.explanation !== undefined && list.explanation !== "" ? (
				<p className={styles.quiet} data-task-explanation="">
					{list.explanation}
				</p>
			) : null}

			{counts.total > 0 ? <TaskProgress done={counts.done} total={counts.total} /> : null}

			{list.items.length > 0 ? (
				<div className={styles.toolbar} data-task-toolbar="">
					{/* biome-ignore lint/a11y/noLabelWithoutControl: the switch is the label's control. */}
					<label className={styles.switch}>
						<Switch.Root
							checked={onlyOpen}
							data-task-open-only=""
							onCheckedChange={(checked) => setOnlyOpen(checked)}
						>
							<Switch.Thumb />
						</Switch.Root>
						{t("onlyOpen")}
					</label>
					{write === undefined ? null : <ListMenu onClear={() => setAskingClear(true)} />}
				</div>
			) : null}

			<div className={styles.card} data-task-card="">
				{visible.length === 0 ? (
					<p className={`${styles.quiet} ${styles.cardNote}`} data-tasks-empty="">
						{onlyOpen && list.items.length > 0 ? t("noOpenTasks") : t("emptyList")}
					</p>
				) : (
					<ul className={styles.list} data-task-items="">
						{visible.map((item, index) => (
							<TaskRow
								item={item}
								key={item.id}
								nextFocusId={visible[index + 1]?.id ?? visible[index - 1]?.id}
								onRemoved={focusAfterRemove}
								write={write}
							/>
						))}
					</ul>
				)}
				{write === undefined ? null : (
					<>
						<form
							className={styles.add}
							data-task-add=""
							onSubmit={(event) => {
								event.preventDefault();
								submitAdd();
							}}
						>
							<AddIcon aria-hidden="true" className={styles.addIcon} />
							<input
								aria-label={t("addLabel")}
								className={styles.addInput}
								data-task-add-input=""
								disabled={addAction.pending}
								onChange={(event) => setDraft(event.currentTarget.value)}
								onKeyDown={(event) => {
									if (event.key === "Enter" && !event.nativeEvent.isComposing) {
										event.preventDefault();
										submitAdd();
									}
								}}
								placeholder={t("addPlaceholder")}
								ref={addInput}
								type="text"
								value={draft}
							/>
						</form>
						<ErrorLine text={addAction.error} />
					</>
				)}
			</div>

			{askingClear && write !== undefined ? (
				<ConfirmSheet
					act={t("clearList")}
					data={{ "data-tasks-clear-confirm": "" }}
					onClose={() => setAskingClear(false)}
					onConfirm={async (ctx) => {
						await write.clear({}, ctx);
					}}
					text={t("clearText")}
					title={t("clearAsk")}
				/>
			) : null}
		</div>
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

export function TasksSidePane({ session }: SidePartProps<undefined>) {
	const things = useSessionTaskList(session);
	const workspace = useHeld(Workspace, { workspace: session }, WORKSPACE_MAKES);
	const makeIn = useMakeIn();
	const createAction = useAction();
	const narrow = useNarrowViewport();
	const { t } = useMessages(messages);
	// Read what the place offers even when a list already exists, so the hold's members are all used.
	const canCreate = workspace.kind === "ready" && workspace.held.data.makes.includes(TaskListKind.name);

	if (things.kind === "loading") return null;
	let body: ReactNode;
	switch (things.kind) {
		case "unavailable":
			body = <NotAvailable />;
			break;
		case "failed":
			body = <ErrorLine text={things.error} />;
			break;
		case "ready": {
			const row = things.rows.at(-1);
			const listId = row === undefined ? undefined : idOf(TaskListKind, row);
			if (listId === undefined) {
				body = (
					<div className={styles.emptyPane} data-tasks-pane-empty="">
						<p className={styles.quiet}>{t("emptySession")}</p>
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
					</div>
				);
			} else {
				body = <TasksPaneBody session={session} thing={listId} />;
			}
			break;
		}
	}
	return (
		<div className={styles.pane} data-narrow={narrow || undefined} data-tasks-pane="">
			{body}
		</div>
	);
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

export function TasksHeaderPill({ session }: SessionPartProps) {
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
	const { done, total } = countTasks(hold.held.data.list.items);
	if (total === 0) return null;
	return (
		<Button
			data-tasks-header-pill
			density="compact"
			hierarchy="secondary"
			onClick={() => side?.open(TasksPane, undefined)}
		>
			{t("headerBadge", done, total)}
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

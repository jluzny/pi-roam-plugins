// The marks of who works on what: the strip on top of the Plan ("Agents"), the mark on a task row or a change card, and
// the list of agents on a task's or change's page. What they show comes from `WorkingContext` (`working-context.ts`);
// without a provider nobody works, and each draws nothing.

import { Button } from "@earendil-works/elanor-react";
import { useMessages } from "@earendil-works/pi-roam/v1/web";
import { WorkingMark } from "@earendil-works/pi-roam/v1/web/transcript";
import type { ReactNode } from "react";
import { messages } from "./messages.ts";
import styles from "./openspec.module.css";
import { TaskChip } from "./parts.tsx";
import type { SpotValue } from "./spot.ts";
import { bySessions, sortedWorkers, useWorking, type Worker, type WorkState, workersOn } from "./working-context.ts";

/**
 * The mark of a state: `WorkingMark` for working, a dot for the others; decorative. In a list it carries the state
 * word in its tooltip and stable attributes for tests.
 */
export function WorkMark({
	state,
	label,
	listed = false,
}: {
	readonly state: WorkState;
	readonly label?: string | undefined;
	readonly listed?: boolean | undefined;
}): ReactNode {
	return (
		<span
			aria-hidden="true"
			className={styles.workMark}
			data-openspec-worker-mark={listed ? "" : undefined}
			data-state={state}
			title={label}
		>
			{state === "working" ? (
				<WorkingMark working />
			) : (
				<span className={styles.workDot} data-openspec-worker-dot={listed ? "" : undefined} />
			)}
		</span>
	);
}

/** The state in words: shown when it needs you or failed, otherwise only screen readers read it. */
function StateWord({ state, word }: { readonly state: WorkState; readonly word: string }): ReactNode {
	const quiet = state === "working" || state === "idle";
	return (
		<span
			className={quiet ? `${styles.workState} ${styles.hidden}` : styles.workState}
			data-openspec-worker-state=""
			data-state={state}
		>
			{word}
		</span>
	);
}

/** An agent's name, or "Unnamed" for one with none. */
function WorkerName({ worker }: { readonly worker: Worker }): ReactNode {
	const { t } = useMessages(messages);
	return <span className={styles.workName}>{worker.name === "" ? t("unnamed") : worker.name}</span>;
}

/** Opens the agent: its session, or its tab in the session. */
function OpenButton({ worker }: { readonly worker: Worker }): ReactNode {
	const { t } = useMessages(messages);
	const working = useWorking();
	const name = worker.name === "" ? t("unnamed") : worker.name;
	return (
		<Button
			aria-label={t("openAgentNamed", name)}
			className={styles.workOpen}
			data-openspec-open-worker={worker.key}
			density="compact"
			hierarchy="tertiary"
			onClick={() => working.open(worker)}
		>
			{t("openAgent")}
		</Button>
	);
}

/** On a row or card: who is at work on `change`, no link; nothing while nobody is. */
export function WorkBadge({ change }: { readonly change: string | undefined }): ReactNode {
	const { t } = useMessages(messages);
	const working = useWorking();
	if (change === undefined) return null;
	const at = workersOn(working.workers, change).filter(
		({ state, inProject }) => inProject !== false && state !== "idle",
	);
	const [first] = at;
	if (first === undefined) return null;
	return (
		<span className={styles.workBadge} data-openspec-working={change} data-state={first.state}>
			<WorkMark state={first.state} />
			<span className={styles.workBadgeText}>
				{at.length === 1 ? (first.name === "" ? t("unnamed") : first.name) : t("agentsCount", at.length)}
			</span>
			<span className={styles.hidden}>{t(`work_${first.state}`)}</span>
		</span>
	);
}

/** On a change's or task's page: everyone on `change`, each with Open; nothing without any. */
export function WorkList({ change }: { readonly change: string | undefined }): ReactNode {
	const { t } = useMessages(messages);
	const working = useWorking();
	if (change === undefined) return null;
	const onChange = workersOn(working.workers, change);
	if (onChange.length === 0) return null;
	// Session order and the subagents under each come from the agents on this change only; each session's main
	// agent is then put above them, even when idle, outside the project, or not matched to the change itself.
	const grouped = bySessions(sortedWorkers(onChange));
	const sessions: Worker["session"][] = [];
	const groups = new Map<Worker["session"], Worker[]>();
	for (const worker of grouped) {
		const group = groups.get(worker.session);
		if (group === undefined) {
			sessions.push(worker.session);
			groups.set(worker.session, [worker]);
		} else {
			group.push(worker);
		}
	}
	const at: Worker[] = [];
	for (const session of sessions) {
		const group = groups.get(session) ?? [];
		const main = working.workers.find((one) => one.main && one.session === session);
		if (main !== undefined && !group.some((one) => one.key === main.key)) at.push(main);
		at.push(...group);
	}
	return (
		<section className={styles.planSection} data-openspec-agents={change}>
			<h3 className={styles.planSectionTitle}>{t("agentsTitle")}</h3>
			<ul className={styles.workRows}>
				{at.map((worker) => (
					<AgentRow key={worker.key} worker={worker}>
						<OpenButton worker={worker} />
					</AgentRow>
				))}
			</ul>
		</section>
	);
}

/** One agent's row in a list: its mark, hidden Subagent word, name, state word and Open (and chips in the strip). */
function AgentRow({ worker, children }: { readonly worker: Worker; readonly children: ReactNode }): ReactNode {
	const { t } = useMessages(messages);
	const word = t(`work_${worker.state}`);
	return (
		<li
			className={worker.main ? styles.workLine : `${styles.workLine} ${styles.workSub}`}
			data-openspec-worker={worker.key}
			data-state={worker.state}
		>
			<WorkMark label={word} listed state={worker.state} />
			{worker.main ? null : (
				<span className={styles.hidden} data-openspec-worker-subagent="">
					{t("subagent")}
				</span>
			)}
			<WorkerName worker={worker} />
			<StateWord state={worker.state} word={word} />
			<span className={styles.workEnd}>{children}</span>
		</li>
	);
}

/** One change's spot in the strip: its Plan tasks, or the change itself where no task names it. */
function ChangeSpot({
	change,
	tasksOf,
	go,
}: {
	readonly change: string;
	readonly tasksOf: (change: string) => readonly string[];
	readonly go: (spot: SpotValue) => void;
}): ReactNode {
	const tasks = tasksOf(change);
	if (tasks.length === 0) {
		return (
			<button
				className={styles.chip}
				data-openspec-change-link={change}
				onClick={() => go({ list: "active", item: change })}
				type="button"
			>
				{change}
			</button>
		);
	}
	return tasks.map((id) => <TaskChip go={go} id={id} key={id} />);
}

/** One agent's line in the strip: where it works and how to go to it. */
function NowLine({
	worker,
	tasksOf,
	go,
}: {
	readonly worker: Worker;
	readonly tasksOf: (change: string) => readonly string[];
	readonly go: (spot: SpotValue) => void;
}): ReactNode {
	const { t } = useMessages(messages);
	return (
		<AgentRow worker={worker}>
			<span className={styles.workWhere}>
				{worker.changes.length === 0 ? (
					<span className={styles.workNoTask} data-openspec-no-task="">
						{t("noTask")}
					</span>
				) : (
					worker.changes.map((change) => <ChangeSpot change={change} go={go} key={change} tasksOf={tasksOf} />)
				)}
			</span>
			<OpenButton worker={worker} />
		</AgentRow>
	);
}

/** The strip on top of the Plan; `tasksOf`: the plan tasks a change belongs to. */
export function WorkNow({
	tasksOf,
	go,
}: {
	readonly tasksOf: (change: string) => readonly string[];
	readonly go: (spot: SpotValue) => void;
}): ReactNode {
	const { t } = useMessages(messages);
	const working = useWorking();
	const busyWorkers = working.workers.filter(({ state, inProject }) => inProject !== false && state !== "idle");
	if (busyWorkers.length === 0) return null;
	const active = new Set(busyWorkers.map((one) => one.session));
	// Active sessions: each session's main agent (idle, outside the project or not) above its in-project non-idle
	// subagents; idle subagents stay out.
	const shown = bySessions(
		sortedWorkers(working.workers.filter((one) => active.has(one.session) && (one.main || one.state !== "idle"))),
	);
	const count = (state: WorkState) => busyWorkers.filter((one) => one.state === state).length;
	const needsYou = count("needs-you");
	const failed = count("failed");
	const busy = count("working");
	const counts = [
		needsYou === 0 ? undefined : t("needsYouCount", needsYou),
		failed === 0 ? undefined : t("failedCount", failed),
		busy === 0 ? undefined : t("workingCount", busy),
	].filter((line): line is string => line !== undefined);
	return (
		<section className={styles.workNow} data-openspec-now="">
			<div className={styles.workNowHead}>
				<h3 className={styles.planSectionTitle}>{t("now")}</h3>
				<span className={styles.workCount}>{counts.join(" · ")}</span>
			</div>
			<ul className={styles.workRows}>
				{shown.map((worker) => (
					<NowLine go={go} key={worker.key} tasksOf={tasksOf} worker={worker} />
				))}
			</ul>
		</section>
	);
}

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
import { useWorking, type Worker, type WorkState, workersOn } from "./working-context.ts";

/** The mark of a state: `WorkingMark` for working, a dot for the others; decorative. */
export function WorkMark({ state }: { readonly state: WorkState }): ReactNode {
	return (
		<span aria-hidden="true" className={styles.workMark} data-state={state}>
			{state === "working" ? <WorkingMark working /> : <span className={styles.workDot} />}
		</span>
	);
}

/** The state in words. */
function StateWord({ state }: { readonly state: WorkState }): ReactNode {
	const { t } = useMessages(messages);
	return (
		<span className={styles.workState} data-state={state}>
			{t(`work_${state}`)}
		</span>
	);
}

/** An agent's name, or "Unnamed" for one with none. */
function WorkerName({ worker }: { readonly worker: Worker }): ReactNode {
	const { t } = useMessages(messages);
	return <span className={styles.workName}>{worker.name === "" ? t("unnamed") : worker.name}</span>;
}

/** Names the session a subagent works in, quietly, where it has a name. */
function SessionName({ worker }: { readonly worker: Worker }): ReactNode {
	if (worker.main || worker.sessionName === "") return null;
	return <span className={styles.workQuiet}>{worker.sessionName}</span>;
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
	const at = workersOn(working.workers, change).filter(({ state }) => state !== "idle");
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
	const at = workersOn(working.workers, change);
	if (at.length === 0) return null;
	return (
		<section className={styles.planSection} data-openspec-agents={change}>
			<h3 className={styles.planSectionTitle}>{t("agentsTitle")}</h3>
			<ul className={styles.workRows}>
				{at.map((worker) => (
					<li
						className={styles.workLine}
						data-openspec-worker={worker.key}
						data-state={worker.state}
						key={worker.key}
					>
						<WorkMark state={worker.state} />
						<StateWord state={worker.state} />
						<WorkerName worker={worker} />
						<span className={styles.workEnd}>
							<SessionName worker={worker} />
							<OpenButton worker={worker} />
						</span>
					</li>
				))}
			</ul>
		</section>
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

/** One agent's line in the strip: its state, its name, where it works and how to go to it. */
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
		<li className={styles.workLine} data-openspec-worker={worker.key} data-state={worker.state}>
			<WorkMark state={worker.state} />
			<StateWord state={worker.state} />
			<WorkerName worker={worker} />
			<span className={styles.workEnd}>
				<SessionName worker={worker} />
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
			</span>
		</li>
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
	const shown = working.workers.filter(({ state }) => state !== "idle");
	if (shown.length === 0) return null;
	const count = (state: WorkState) => shown.filter((one) => one.state === state).length;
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

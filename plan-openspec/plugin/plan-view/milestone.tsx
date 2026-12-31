// One plan milestone: its header, Status text, progress bar, and task rows.

import { useMessages } from "@earendil-works/pi-roam/v1/web";
import type { ReactNode } from "react";
import { LinkedMarkdown } from "../links.tsx";
import { messages } from "../messages.ts";
import styles from "../openspec.module.css";
import { ProgressBar } from "../parts.tsx";
import type { ChangeMatch, Edges, Milestone, MilestoneProgress, TaskState } from "../plan/index.ts";
import type { Navigate } from "./shared.ts";
import { TaskRow } from "./task.tsx";

export function MilestonePage({
	milestone,
	state,
	statusText,
	progress,
	edges,
	badges,
	ownedByTask,
	states,
	planPath,
	go,
	backButton,
}: {
	readonly milestone: Milestone;
	readonly state: string;
	readonly statusText: string;
	readonly progress: MilestoneProgress | undefined;
	readonly edges: Edges | undefined;
	readonly badges: Readonly<Record<string, string>> | undefined;
	readonly ownedByTask: Readonly<Record<string, ChangeMatch>> | undefined;
	readonly states: Readonly<Record<string, TaskState>> | undefined;
	readonly planPath: string;
	readonly go: Navigate;
	readonly backButton: ReactNode;
}) {
	const { t } = useMessages(messages);
	const mode = progress?.mode ?? "all";
	const done = mode === "done";
	const doneCount = progress?.done ?? 0;
	const total = progress?.total ?? 0;
	return (
		<article className={styles.view} data-openspec-milestone-page={milestone.id}>
			{backButton}
			<header className={styles.planDetailHead}>
				<div className={styles.planTitleRow}>
					<h2 className={styles.title}>{milestone.id}</h2>
					<StateTag state={state} />
				</div>
				<p className={styles.planSubtitle}>{milestone.title}</p>
				{statusText === "" ? null : (
					<p className={styles.quiet} data-openspec-status-text="">
						{statusText}
					</p>
				)}
			</header>
			{milestone.purpose === "" ? null : (
				<div className={styles.markdown} data-openspec-purpose="">
					<LinkedMarkdown from={planPath} text={milestone.purpose} />
				</div>
			)}
			{done || total > 0 ? (
				<div
					className={styles.planBarBlock}
					data-openspec-milestone-progress={done ? "done" : `${doneCount}/${total}`}
				>
					<div className={styles.planProgressHead}>
						<span className={styles.count}>{done ? t("doneLabel") : t("tasks", doneCount, total)}</span>
						{done || progress?.pct == null ? null : (
							<span className={styles.planPercent}>{`${progress.pct}%`}</span>
						)}
					</div>
					<ProgressBar
						done={done ? 1 : doneCount}
						label={
							done ? t("milestoneDoneLabel", milestone.id) : t("milestoneBar", milestone.id, doneCount, total)
						}
						total={done ? 1 : total}
					/>
				</div>
			) : null}
			{milestone.tasks.length === 0 ? (
				<p className={styles.quiet}>{t("noTasksInMilestone")}</p>
			) : (
				<section className={styles.planSection}>
					<h3 className={styles.planSectionTitle}>{t("tasksTitle")}</h3>
					<ul className={styles.planList}>
						{milestone.tasks.map((task) => {
							const owned = ownedByTask?.[task.id];
							return (
								<TaskRow
									badge={badges?.[task.id]}
									change={owned === undefined ? task.id : owned.archived ? undefined : owned.name}
									edges={edges}
									go={go}
									key={task.id}
									state={states?.[task.id]}
									task={task}
								/>
							);
						})}
					</ul>
				</section>
			)}
		</article>
	);
}

export function StateTag({ state }: { readonly state: string }) {
	if (state === "") return null;
	const kind = /^done\b/i.test(state) ? "done" : /^open\b/i.test(state) ? "open" : "other";
	return (
		<span className={styles.planState} data-kind={kind} data-openspec-milestone-state="">
			{state}
		</span>
	);
}

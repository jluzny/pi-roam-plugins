// The Plan overview, its pages, warnings, open work and the strips that link back into the plan.

import { Button } from "@earendil-works/elanor-react";
import { ArrowBackIcon, DescriptionIcon, ErrorLine, useMessages } from "@earendil-works/pi-roam/v1/web";
import type { ReactNode } from "react";
import type { Project } from "../contract.ts";
import { LinkedMarkdown } from "../links.tsx";
import { messages } from "../messages.ts";
import styles from "../openspec.module.css";
import { ProgressBar, TaskChip } from "../parts.tsx";
import {
	type Milestone,
	type MilestoneProgress,
	type OpenWorkRow,
	type PlanWarning,
	warningParts,
} from "../plan/index.ts";
import type { SpotValue } from "../spot.ts";
import { WorkNow } from "../working-view.tsx";
import { MilestonePage, StateTag } from "./milestone.tsx";
import type { Navigate, PlanFacts, PlanState } from "./shared.ts";
import { TaskPage } from "./task.tsx";

/** The Plan index of a project: overall progress, milestones, Open work, what waits, and the raw PLAN.md. */
export function PlanIndex({
	project,
	state,
	facts,
	go,
}: {
	readonly project: Project;
	readonly state: PlanState;
	readonly facts: PlanFacts | undefined;
	readonly go: Navigate;
}) {
	const { t } = useMessages(messages);
	if (state.kind === "none") return <p className={styles.quiet}>{t("noPlan")}</p>;
	if (state.kind === "loading") return <p className={styles.quiet}>{t("loading")}</p>;
	if (state.kind === "failed") return <ErrorLine text={state.error} />;
	if (state.kind === "other") return <p className={styles.quiet}>{t("notText")}</p>;
	if (facts === undefined) return null;
	const planPath = project.plan?.path ?? "";
	const { plan, text } = state;
	const tasksOf = (change: string) =>
		facts.citations.ownersByChange[change] ?? (facts.tasks.has(change) ? [change] : []);
	const knownIds = new Set<string>([...facts.tasks.keys(), ...plan.milestones.map((milestone) => milestone.id)]);
	if (plan.milestones.length === 0) {
		return (
			<>
				<WorkNow go={go} tasksOf={tasksOf} />
				<PlanWarnings go={go} known={knownIds} warnings={plan.warnings} />
				<div className={styles.markdown} data-openspec-plan-raw="">
					<LinkedMarkdown from={planPath} text={text} />
				</div>
			</>
		);
	}
	const overall = facts.progress.overall;
	const waits = facts.edges.waits;
	return (
		<div className={styles.plan} data-openspec-plan="">
			<WorkNow go={go} tasksOf={tasksOf} />
			<PlanWarnings go={go} known={knownIds} warnings={plan.warnings} />
			<section className={styles.planCard} data-openspec-plan-progress={`${overall.done}/${overall.total}`}>
				<div className={styles.planProgressHead}>
					<h3 className={styles.planSectionTitle}>{t("planProgress")}</h3>
					<span className={styles.planLabel}>{t("openWorkOnly")}</span>
					<span className={styles.planSpacer} />
					{overall.pct === null ? null : <span className={styles.planPercent}>{`${overall.pct}%`}</span>}
					<span className={styles.count}>
						{overall.total === 0 ? t("noTasks") : t("tasks", overall.done, overall.total)}
					</span>
				</div>
				<div className={styles.planBar}>
					<ProgressBar
						done={overall.done}
						label={t("openWorkBar", overall.done, overall.total)}
						total={overall.total}
					/>
				</div>
			</section>
			<section className={styles.planSection}>
				<h3 className={styles.planSectionTitle}>{t("milestones")}</h3>
				<ul className={styles.planList}>
					{plan.milestones.map((milestone) => (
						<MilestoneRow
							go={go}
							key={milestone.id}
							milestone={milestone}
							progress={facts.progress.milestones[milestone.id]}
							state={plan.states[milestone.id] ?? ""}
						/>
					))}
				</ul>
			</section>
			<section className={styles.planSection}>
				<h3 className={styles.planSectionTitle}>{t("openWork")}</h3>
				{plan.openWork.length === 0 ? (
					<p className={styles.quiet}>{t("noOpenWork")}</p>
				) : (
					<ul className={styles.planList}>
						{plan.openWork.map((row, index) => (
							<OpenWorkItem
								facts={facts}
								go={go}
								index={index}
								key={`${index}\n${row.who}\n${row.text}`}
								planPath={planPath}
								row={row}
							/>
						))}
					</ul>
				)}
			</section>
			{waits.length === 0 ? null : (
				<section className={styles.planSection} data-openspec-waits={waits.length}>
					<h3 className={styles.planSectionTitle}>{t("waiting")}</h3>
					<ul className={styles.planList}>
						{waits.map(({ from, to }) => (
							<li className={styles.waitRow} data-openspec-wait={`${from}>${to}`} key={`${from}>${to}`}>
								<TaskChip go={go} id={from} /> <span className={styles.planLabel}>{t("waitsFor")}</span>{" "}
								<TaskChip go={go} id={to} />
							</li>
						))}
					</ul>
				</section>
			)}
			<div className={styles.planFoot}>
				<Button
					data-openspec-plan-raw-link=""
					density="compact"
					hierarchy="tertiary"
					iconStart={<DescriptionIcon />}
					onClick={() => go({ list: "plan", item: "PLAN.md" })}
				>
					{t("rawPlan")}
				</Button>
			</div>
		</div>
	);
}

/** PLAN.md's problems: the line and reason of each unread line, unknown dependency or cycle. */
export function PlanWarnings({
	go,
	known,
	warnings,
}: {
	readonly go: (spot: SpotValue) => void;
	readonly known: ReadonlySet<string>;
	readonly warnings: readonly PlanWarning[];
}): ReactNode {
	const { t } = useMessages(messages);
	if (warnings.length === 0) return null;
	return (
		<section className={styles.planWarnings} data-openspec-plan-warnings={warnings.length}>
			<h3 className={styles.planSectionTitle}>{t("planWarnings")}</h3>
			<ul className={styles.planList}>
				{warnings.map((warning, index) => (
					<li
						className={styles.planWarning}
						data-line={warning.line ?? undefined}
						data-openspec-plan-warning=""
						key={`${warning.line ?? ""}\n${warning.reason}\n${index}`}
					>
						{warning.line === null ? null : (
							<span className={styles.planLineNumber}>{t("warningLine", warning.line)}</span>
						)}
						<span className={styles.planWarningText}>
							{warningParts(warning.reason).map((part, partIndex) =>
								part.id !== undefined && known.has(part.id) ? (
									<button
										className={`${styles.chip} ${styles.warningPill}`}
										data-openspec-warning-id={part.id}
										key={`${partIndex}\n${part.id}`}
										onClick={() => go({ list: "plan", item: part.id ?? "" })}
										type="button"
									>
										{part.id}
									</button>
								) : (
									<span key={`${partIndex}\n${part.text}`}>{part.text}</span>
								),
							)}
						</span>
					</li>
				))}
			</ul>
		</section>
	);
}

export function MilestoneRow({
	milestone,
	state,
	progress,
	go,
}: {
	readonly milestone: Milestone;
	readonly state: string;
	readonly progress: MilestoneProgress | undefined;
	readonly go: Navigate;
}) {
	const { t } = useMessages(messages);
	const mode = progress?.mode ?? "all";
	const done = mode === "done";
	const doneCount = progress?.done ?? 0;
	const total = progress?.total ?? 0;
	const showBar = done || total > 0;
	return (
		<li className={styles.planItem}>
			<button
				className={styles.planRow}
				data-openspec-milestone={milestone.id}
				onClick={() => go({ list: "plan", item: milestone.id })}
				type="button"
			>
				<span className={styles.planId}>{milestone.id}</span>
				<StateTag state={state} />
				<span className={styles.planRowMain}>{milestone.title}</span>
				{milestone.tasks.length === 0 ? null : (
					<span className={styles.count}>{t("taskCount", milestone.tasks.length)}</span>
				)}
				{done || total > 0 ? (
					<span className={styles.planCount} data-complete={done || undefined}>
						{done ? t("doneLabel") : t("tasks", doneCount, total)}
					</span>
				) : null}
			</button>
			{showBar ? (
				<div
					className={styles.planBarRow}
					data-openspec-milestone-progress={done ? "done" : `${doneCount}/${total}`}
				>
					<ProgressBar
						done={done ? 1 : doneCount}
						label={
							done ? t("milestoneDoneLabel", milestone.id) : t("milestoneBar", milestone.id, doneCount, total)
						}
						total={done ? 1 : total}
					/>
				</div>
			) : null}
		</li>
	);
}

export function OpenWorkItem({
	row,
	index,
	facts,
	planPath,
	go,
}: {
	readonly row: OpenWorkRow;
	readonly index: number;
	readonly facts: PlanFacts;
	readonly planPath: string;
	readonly go: Navigate;
}) {
	const ids = row.ids.filter((id) => facts.tasks.has(id));
	return (
		<li className={styles.openWork} data-openspec-open-work={row.who} data-openspec-open-work-index={index}>
			<span className={styles.openWorkWho}>{row.who}</span>
			<div className={styles.markdown}>
				<LinkedMarkdown from={planPath} text={row.text} />
			</div>
			{ids.length === 0 ? null : (
				<div className={styles.chipRow}>
					{ids.map((id) => (
						<TaskChip go={go} id={id} key={id} />
					))}
				</div>
			)}
		</li>
	);
}

/** One plan page: a milestone, a task, or the raw PLAN.md. */
export function PlanPage({
	item,
	project,
	state,
	facts,
	go,
	back,
}: {
	readonly item: string;
	readonly project: Project;
	readonly state: PlanState;
	readonly facts: PlanFacts | undefined;
	readonly go: Navigate;
	readonly back: () => void;
}) {
	const { t } = useMessages(messages);
	const backButton = (
		<div>
			<Button
				data-openspec-back=""
				density="compact"
				hierarchy="tertiary"
				iconStart={<ArrowBackIcon />}
				onClick={back}
			>
				{t("backPlan")}
			</Button>
		</div>
	);
	if (state.kind === "none") {
		return (
			<article className={styles.view}>
				{backButton}
				<p className={styles.quiet}>{t("noPlan")}</p>
			</article>
		);
	}
	if (state.kind === "loading") {
		return (
			<article className={styles.view}>
				{backButton}
				<p className={styles.quiet}>{t("loading")}</p>
			</article>
		);
	}
	if (state.kind === "failed") {
		return (
			<article className={styles.view}>
				{backButton}
				<ErrorLine text={state.error} />
			</article>
		);
	}
	if (state.kind === "other") {
		return (
			<article className={styles.view}>
				{backButton}
				<p className={styles.quiet}>{t("notText")}</p>
			</article>
		);
	}
	const planPath = project.plan?.path ?? "";
	if (item.toLowerCase() === "plan.md") {
		return (
			<article className={styles.view} data-openspec-plan-raw="">
				{backButton}
				<h2 className={styles.title}>{t("planFile")}</h2>
				<div className={styles.markdown}>
					<LinkedMarkdown from={planPath} text={state.text} />
				</div>
			</article>
		);
	}
	const milestone = state.plan.milestones.find(({ id }) => id === item);
	if (milestone !== undefined) {
		return (
			<MilestonePage
				backButton={backButton}
				badges={facts?.badges}
				edges={facts?.edges}
				go={go}
				milestone={milestone}
				ownedByTask={facts?.citations.ownedByTask}
				planPath={planPath}
				progress={facts?.progress.milestones[milestone.id]}
				state={state.plan.states[milestone.id] ?? ""}
				states={facts?.states}
				statusText={state.plan.statusText[milestone.id] ?? ""}
			/>
		);
	}
	const hit = facts?.tasks.get(item);
	if (hit !== undefined && facts !== undefined) {
		return <TaskPage backButton={backButton} facts={facts} go={go} hit={hit} planPath={planPath} project={project} />;
	}
	return (
		<article className={styles.view} data-openspec-plan-gone={item}>
			{backButton}
			<p className={styles.quiet}>{t("planItemGone", item)}</p>
		</article>
	);
}

export function unique(ids: readonly string[]): string[] {
	return [...new Set(ids)];
}

/** The `Plan item` and `Cited by` links a change page carries, above the change itself. */
export function PlanStrip({
	folders,
	state,
	facts,
	go,
}: {
	readonly folders: readonly string[];
	readonly state: PlanState;
	readonly facts: PlanFacts | undefined;
	readonly go: Navigate;
}) {
	const { t } = useMessages(messages);
	if (state.kind === "none") return null;
	const owners = unique(folders.flatMap((folder) => facts?.citations.ownersByChange[folder] ?? []));
	const cited = unique(folders.flatMap((folder) => facts?.citations.changes[folder] ?? []));
	return (
		<div className={styles.planStrip} data-openspec-plan-strip="">
			{state.kind === "loading" ? <span className={styles.quiet}>{t("loading")}</span> : null}
			{state.kind === "failed" ? <span className={styles.quiet}>{t("planUnreadable")}</span> : null}
			{state.kind === "other" ? <span className={styles.quiet}>{t("notText")}</span> : null}
			{state.kind === "ready" ? (
				owners.length === 0 && cited.length === 0 ? (
					<span className={styles.quiet}>{t("noPlanLinks")}</span>
				) : (
					<>
						{owners.length === 0 ? null : (
							<div className={styles.planStripGroup} data-openspec-strip="plan-item">
								<span className={styles.planLabel}>{t("planItem")}</span>{" "}
								{owners.map((id) => (
									<TaskChip go={go} id={id} key={id} />
								))}
							</div>
						)}
						{cited.length === 0 ? null : (
							<div className={styles.planStripGroup} data-openspec-strip="cited-by">
								<span className={styles.planLabel}>{t("citedBy")}</span>{" "}
								{cited.map((id) => (
									<TaskChip go={go} id={id} key={id} />
								))}
							</div>
						)}
					</>
				)
			) : null}
		</div>
	);
}

/** The `Cited by` links a main spec's page carries. */
export function CitedBy({
	cap,
	state,
	facts,
	go,
}: {
	readonly cap: string;
	readonly state: PlanState;
	readonly facts: PlanFacts | undefined;
	readonly go: Navigate;
}) {
	const { t } = useMessages(messages);
	const ids = facts?.citations.specs[cap] ?? [];
	return (
		<div className={styles.planStrip} data-openspec-plan-strip="" data-openspec-spec-cited={cap}>
			<span className={styles.planLabel}>{t("citedBy")}</span>
			{state.kind === "none" ? <span className={styles.quiet}>{t("noPlan")}</span> : null}
			{state.kind === "loading" ? <span className={styles.quiet}>{t("loading")}</span> : null}
			{state.kind === "failed" ? <span className={styles.quiet}>{t("planUnreadable")}</span> : null}
			{state.kind === "other" ? <span className={styles.quiet}>{t("notText")}</span> : null}
			{state.kind === "ready" ? (
				ids.length === 0 ? (
					<span className={styles.quiet}>{t("noSpecCitations")}</span>
				) : (
					<div className={styles.chipRow}>
						{ids.map((id) => (
							<TaskChip go={go} id={id} key={id} />
						))}
					</div>
				)
			) : null}
		</div>
	);
}

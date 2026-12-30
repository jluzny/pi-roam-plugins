// The Plan section of a project's view: its index, one milestone, one task, the raw PLAN.md, and the links a change
// and a spec page carry back into the plan. PLAN.md is read once here and parsed by `plan.ts`; everything drawn from
// it is a link to its own page, and every Markdown goes through `LinkedMarkdown`.

import { Button } from "@earendil-works/elanor-react";
import { ArrowBackIcon, DescriptionIcon, ErrorLine, useMessages } from "@earendil-works/pi-roam/v1/web";
import { Marked } from "marked";
import { type ReactNode, useMemo } from "react";
import type { Methods } from "./change-view.tsx";
import type { Archived, Change, Checkout, Project } from "./contract.ts";
import { LinkedMarkdown } from "./links.tsx";
import { useLoad } from "./load.ts";
import { messages } from "./messages.ts";
import styles from "./openspec.module.css";
import { ProgressBar, TaskChip } from "./parts.tsx";
import {
	archiveBase,
	type ChangeIndex,
	type ChangeMatch,
	changeIndex,
	classifyLink,
	dropTrailingLinks,
	type Edges,
	type Milestone,
	type MilestoneProgress,
	matchChangeIn,
	type OpenWorkRow,
	openWorkBadges,
	type Plan,
	type PlanProgress,
	type PlanTask,
	type PlanWarning,
	parsePlan,
	planCitations,
	planEdges,
	planErrorText,
	planProgress,
	planTaskStates,
	type TaskCount,
	type TaskState,
	warningParts,
} from "./plan.ts";
import type { SpotValue } from "./spot.ts";
import { WorkBadge, WorkList, WorkNow } from "./working-view.tsx";

/** Where a plan page went: the same trail navigation the rest of a project's view uses. */
type Navigate = (spot: SpotValue) => void;

const lexPlan = (source: string) => {
	const marked = new Marked();
	const lexer = new marked.Lexer();
	return lexer.blockTokens(source);
};

/** What the Plan pages and the strips on other pages know of PLAN.md. */
export type PlanState =
	| { readonly kind: "none" }
	| { readonly kind: "loading" }
	| { readonly kind: "other" }
	| { readonly kind: "failed"; readonly error: string }
	| { readonly kind: "ready"; readonly text: string; readonly plan: Plan };

const NONE: PlanState = { kind: "none" };
const LOADING: PlanState = { kind: "loading" };
const OTHER: PlanState = { kind: "other" };

/** What `planCitations` made for the plan, with a change match in its maps. */
export type PlanCitations = {
	readonly specs: Record<string, string[]>;
	readonly changes: Record<string, string[]>;
	readonly ownedByTask: Record<string, ChangeMatch>;
	readonly ownersByChange: Record<string, string[]>;
};

/** One task and the milestone it is in. */
export type TaskAt = { readonly milestone: Milestone; readonly task: PlanTask };

/** Everything the Plan pages derive from PLAN.md and the project's change folders, once. */
export type PlanFacts = {
	readonly counts: Readonly<Record<string, TaskCount>>;
	readonly index: ChangeIndex;
	readonly progress: PlanProgress;
	readonly citations: PlanCitations;
	readonly edges: Edges;
	readonly badges: Readonly<Record<string, string>>;
	readonly tasks: ReadonlyMap<string, TaskAt>;
	readonly states: Readonly<Record<string, TaskState>>;
};

/** PLAN.md's text for `project`, loaded through the project's methods when `enabled` (the page showing it needs it). */
export function usePlan(project: Project, methods: Methods, enabled = true): PlanState {
	const file = project.plan;
	const path = file?.path;
	const loaded = useLoad(methods, enabled && path !== undefined ? path : undefined, file?.stamp ?? "", (ctx) =>
		methods.text({ path: path ?? "" }, ctx),
	);
	return useMemo<PlanState>(() => {
		if (file === undefined) return NONE;
		if (!enabled) return LOADING;
		if (loaded.kind === "failed") return { kind: "failed", error: loaded.error };
		if (loaded.kind === "loading") return LOADING;
		if (loaded.value.kind !== "text") return OTHER;
		try {
			return { kind: "ready", text: loaded.value.text, plan: parsePlan(loaded.value.text, lexPlan) };
		} catch (error) {
			return { kind: "failed", error: planErrorText(error) };
		}
	}, [enabled, file, loaded]);
}

/** What the Plan pages derive from `state`'s plan and the project's changes; nothing until the plan is ready. */
export function usePlanFacts(project: Project, state: PlanState): PlanFacts | undefined {
	const plan = state.kind === "ready" ? state.plan : undefined;
	const { changes, archived, checkouts } = project;
	return useMemo(
		() => (plan === undefined ? undefined : factsOf(changes, archived, plan, checkouts)),
		[plan, changes, archived, checkouts],
	);
}

function factsOf(
	changes: readonly Change[],
	archived: readonly Archived[],
	plan: Plan,
	checkouts: readonly Checkout[] | undefined,
): PlanFacts {
	const counts: Record<string, TaskCount> = {};
	for (const change of changes) counts[change.name] = { done: change.done, total: change.total };
	for (const change of archived) counts[change.id] = { done: change.done, total: change.total };
	const index = changeIndex(
		changes.map(({ name }) => name),
		archived.map(({ id }) => id),
	);
	const resolveChange = (id: string) => matchChangeIn(id, index);
	const tasks = new Map<string, TaskAt>();
	for (const milestone of plan.milestones) {
		for (const task of milestone.tasks) tasks.set(task.id, { milestone, task });
	}
	const folders = [
		...changes.map(({ name, done, total }) => ({ name, archived: false, done, total })),
		...archived.map(({ id, done, total }) => ({ name: id, archived: true, done, total })),
	];
	return {
		counts,
		index,
		progress: planProgress(plan, counts, resolveChange),
		citations: planCitations<ChangeMatch>(plan, resolveChange),
		edges: planEdges(plan),
		badges: openWorkBadges(plan),
		tasks,
		states: planTaskStates(plan, folders, checkouts ?? []),
	};
}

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
function PlanWarnings({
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

function MilestoneRow({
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

function OpenWorkItem({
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

function MilestonePage({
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

function TaskRow({
	task,
	badge,
	change,
	edges,
	state,
	go,
}: {
	readonly task: PlanTask;
	readonly badge: string | undefined;
	readonly change: string | undefined;
	readonly edges: Edges | undefined;
	readonly state: TaskState | undefined;
	readonly go: Navigate;
}) {
	const { t } = useMessages(messages);
	const short = plainText(dropTrailingLinks(task.text));
	const dep = depTag(task.id, edges);
	const depText =
		dep === undefined
			? undefined
			: dep.verb === "waitsTag"
				? t("waitsTag", dep.ids)
				: dep.verb === "unblocksTag"
					? t("unblocksTag", dep.ids)
					: dep.verb === "replacedByTag"
						? t("replacedByTag", dep.ids)
						: dep.verb === "replacesTag"
							? t("replacesTag", dep.ids)
							: t("shipsWithTag", dep.ids);
	return (
		<li>
			<button
				className={styles.planRow}
				data-openspec-task={task.id}
				onClick={() => go({ list: "plan", item: task.id })}
				title={plainText(task.text)}
				type="button"
			>
				<span className={styles.planId}>{task.id}</span>
				<span className={styles.planRowText}>
					<span className={styles.planRowWords}>{short === "" ? t("dash") : short}</span>
					<WorkBadge change={change} />
				</span>
				<TaskStateTag state={state} />
				{badge === undefined ? null : (
					<span className={styles.planTag} data-kind="open-work">
						{badge}
					</span>
				)}
				{dep === undefined ? null : (
					<span className={styles.planTag} data-kind={dep.kind}>
						{depText}
					</span>
				)}
			</button>
		</li>
	);
}

function TaskPage({
	hit,
	facts,
	project,
	planPath,
	go,
	backButton,
}: {
	readonly hit: TaskAt;
	readonly facts: PlanFacts;
	readonly project: Project;
	readonly planPath: string;
	readonly go: Navigate;
	readonly backButton: ReactNode;
}) {
	const { t } = useMessages(messages);
	const { milestone, task } = hit;
	const badge = facts.badges[task.id];
	const owned = facts.citations.ownedByTask[task.id];
	// A task with no change folder yet is its own mark; an archived change has none.
	const workingOn = owned === undefined ? task.id : owned.archived ? undefined : owned.name;
	const citedSpecs = specCapsOf(task);
	const otherChanges = Object.keys(facts.citations.changes).filter((name) =>
		facts.citations.changes[name]?.includes(task.id),
	);
	return (
		<article className={styles.view} data-openspec-task-page={task.id}>
			{backButton}
			<header className={styles.planDetailHead}>
				<div className={styles.planTitleRow}>
					<h2 className={styles.title}>{task.id}</h2>
					<TaskStateTag state={facts.states[task.id]} />
					{badge === undefined ? null : (
						<span className={styles.planTag} data-kind="open-work">
							{badge}
						</span>
					)}
				</div>
				<div className={styles.planMeta}>
					<button
						className={styles.chip}
						data-openspec-milestone-link={milestone.id}
						onClick={() => go({ list: "plan", item: milestone.id })}
						type="button"
					>
						{milestone.id}
					</button>
					<span className={styles.planLabel}>{milestone.title}</span>
				</div>
			</header>
			<WorkList change={workingOn} />
			<div className={styles.markdown} data-openspec-task-text="">
				<LinkedMarkdown from={planPath} text={task.text} />
			</div>
			<Dependencies edges={facts.edges} go={go} id={task.id} />
			<section className={styles.planSection}>
				<h3 className={styles.planSectionTitle}>{t("landsIn")}</h3>
				{owned === undefined ? (
					<p className={styles.quiet}>{t("noLandsIn")}</p>
				) : (
					<div className={styles.chipRow} data-openspec-lands-in={owned.name}>
						<ChangeChip counts={facts.counts[owned.name]} go={go} match={owned} />
					</div>
				)}
			</section>
			<section className={styles.planSection} data-openspec-cited-specs={citedSpecs.length}>
				<h3 className={styles.planSectionTitle}>{t("citedSpecs")}</h3>
				{citedSpecs.length === 0 ? (
					<p className={styles.quiet}>{t("noCitedSpecs")}</p>
				) : (
					<div className={styles.chipRow}>
						{citedSpecs.map((cap) =>
							project.specs.some(({ name }) => name === cap) ? (
								<button
									className={styles.chip}
									data-openspec-spec-link={cap}
									key={cap}
									onClick={() => go({ list: "specs", item: cap })}
									type="button"
								>
									{cap}
								</button>
							) : (
								<span className={styles.chip} data-openspec-spec-missing={cap} key={cap}>
									{cap}
								</span>
							),
						)}
					</div>
				)}
			</section>
			{otherChanges.length === 0 ? null : (
				<section className={styles.planSection}>
					<h3 className={styles.planSectionTitle}>{t("otherCitedChanges")}</h3>
					<div className={styles.chipRow}>
						{otherChanges.map((name) => {
							const match = changeMatch(name, project, facts);
							return match === null ? (
								<span className={styles.chip} data-openspec-change-missing={name} key={name}>
									{archiveBase(name)}
								</span>
							) : (
								<ChangeChip counts={facts.counts[match.name]} go={go} key={name} match={match} />
							);
						})}
					</div>
				</section>
			)}
		</article>
	);
}

function specCapsOf(task: PlanTask): string[] {
	const caps: string[] = [];
	for (const link of task.links) {
		const classified = classifyLink(link.href);
		if (classified.kind === "spec" && !caps.includes(classified.cap)) caps.push(classified.cap);
	}
	return caps;
}

function Dependencies({ id, edges, go }: { readonly id: string; readonly edges: Edges; readonly go: Navigate }) {
	const { t } = useMessages(messages);
	const groups: { readonly kind: string; readonly label: string; readonly rows: readonly DepRow[] }[] = [
		{
			kind: "waits",
			label: t("depWaitsFor"),
			rows: edges.waits
				.filter((edge) => edge.from === id)
				.map((edge) => ({ target: edge.to, evidence: edge.evidence })),
		},
		{
			kind: "unblocks",
			label: t("depUnblocks"),
			rows: edges.waits
				.filter((edge) => edge.to === id)
				.map((edge) => ({ target: edge.from, evidence: edge.evidence })),
		},
		{
			kind: "replaced-by",
			label: t("depReplacedBy"),
			rows: edges.replaces
				.filter((edge) => edge.from === id)
				.map((edge) => ({ target: edge.to, evidence: edge.evidence })),
		},
		{
			kind: "replaces",
			label: t("depReplaces"),
			rows: edges.replaces
				.filter((edge) => edge.to === id)
				.map((edge) => ({ target: edge.from, evidence: edge.evidence })),
		},
		{
			kind: "ships-with",
			label: t("depShipsWith"),
			rows: edges.shipsWith
				.filter((edge) => edge.from === id || edge.to === id)
				.map((edge) => ({ target: edge.from === id ? edge.to : edge.from, evidence: edge.evidence })),
		},
	];
	const shown = groups.filter((group) => group.rows.length > 0);
	return (
		<section className={styles.planSection} data-openspec-dependencies="">
			<h3 className={styles.planSectionTitle}>{t("dependencies")}</h3>
			{shown.length === 0 ? (
				<p className={styles.quiet}>{t("noDependencies")}</p>
			) : (
				<div className={styles.depList}>
					{shown.map((group) => (
						<div className={styles.depGroup} data-openspec-edge={group.kind} key={group.kind}>
							<span className={styles.depLabel}>{group.label}</span>
							<div className={styles.depItems}>
								{group.rows.map((row) => (
									<div className={styles.depItem} key={`${row.target}\n${row.evidence}`}>
										<TaskChip go={go} id={row.target} />
										<span className={styles.planEvidence}>{row.evidence}</span>
									</div>
								))}
							</div>
						</div>
					))}
				</div>
			)}
		</section>
	);
}

type DepRow = { readonly target: string; readonly evidence: string };

/** The change folder `name` names: an active name, an archive base name, or an archive folder's own id. */
function changeMatch(name: string, project: Project, facts: PlanFacts): ChangeMatch | null {
	const found = matchChangeIn(name, facts.index);
	if (found !== null) return found;
	const archived = project.archived.find(({ id }) => id === name);
	return archived === undefined ? null : { name: archived.id, archived: true };
}

function unique(ids: readonly string[]): string[] {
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

function ChangeChip({
	match,
	counts,
	go,
}: {
	readonly match: ChangeMatch;
	readonly counts: TaskCount | undefined;
	readonly go: Navigate;
}) {
	const { t } = useMessages(messages);
	const counted = counts === undefined ? "" : counts.total > 0 ? t("tasks", counts.done, counts.total) : t("noTasks");
	return (
		<button
			className={styles.chip}
			data-openspec-change-link={match.name}
			onClick={() => go({ list: match.archived ? "archived" : "active", item: match.name })}
			type="button"
		>
			<span>{archiveBase(match.name)}</span>
			{counted === "" ? null : <span className={styles.chipCount}>{counted}</span>}
		</button>
	);
}

/** A task's computed state: open, in development, done, archived with N boxes unticked, or no folder. */
function TaskStateTag({ state }: { readonly state: TaskState | undefined }): ReactNode {
	const { t } = useMessages(messages);
	if (state === undefined) return null;
	const label =
		state.kind === "open"
			? t("taskState_open")
			: state.kind === "development"
				? t("taskState_development")
				: state.kind === "done"
					? t("taskState_done")
					: state.kind === "archived-unticked"
						? t("taskState_archived", state.unticked)
						: state.kind === "archived-no-tasks"
							? t("taskState_archivedNoTasks")
							: t("taskState_noFolder");
	return (
		<span className={styles.planTag} data-kind={state.kind} data-openspec-task-state={state.kind}>
			{label}
		</span>
	);
}

function StateTag({ state }: { readonly state: string }) {
	const { t } = useMessages(messages);
	const kind = /^done\b/i.test(state) ? "done" : /^open\b/i.test(state) ? "open" : "other";
	return (
		<span className={styles.planState} data-kind={kind}>
			{state === "" ? t("noState") : state}
		</span>
	);
}

type DepVerb = "waitsTag" | "unblocksTag" | "replacedByTag" | "replacesTag" | "shipsWithTag";

/** A task row's compact dependency tag: waits first, then what it unblocks, then related links. */
function depTag(
	id: string,
	edges: Edges | undefined,
): { readonly kind: "waits" | "related"; readonly verb: DepVerb; readonly ids: string } | undefined {
	if (edges === undefined) return undefined;
	const waits = edges.waits.filter((edge) => edge.from === id).map((edge) => edge.to);
	if (waits.length > 0) return { kind: "waits", verb: "waitsTag", ids: waits.join(", ") };
	const unblocks = edges.waits.filter((edge) => edge.to === id).map((edge) => edge.from);
	if (unblocks.length > 0) return { kind: "waits", verb: "unblocksTag", ids: unblocks.join(", ") };
	const replacedBy = edges.replaces.find((edge) => edge.from === id);
	if (replacedBy !== undefined) return { kind: "related", verb: "replacedByTag", ids: replacedBy.to };
	const replaces = edges.replaces.find((edge) => edge.to === id);
	if (replaces !== undefined) return { kind: "related", verb: "replacesTag", ids: replaces.from };
	const ship = edges.shipsWith.find((edge) => edge.from === id || edge.to === id);
	if (ship !== undefined) {
		return { kind: "related", verb: "shipsWithTag", ids: ship.from === id ? ship.to : ship.from };
	}
	return undefined;
}

/** `text` as a row's short plain summary: markdown links by their own words, whitespace collapsed. */
function plainText(text: string): string {
	return text
		.replace(/\[([^\]\n]+)\]\([^()\s]+\)/g, "$1")
		.replace(/\s+/g, " ")
		.trim();
}

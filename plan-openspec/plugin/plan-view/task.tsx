// One plan task: its row in a milestone, its own page, its dependencies and cited changes, and its state pill.

import { useMessages } from "@earendil-works/pi-roam/v1/web";
import type { ReactNode } from "react";
import type { Project } from "../contract.ts";
import { LinkedMarkdown } from "../links.tsx";
import { messages } from "../messages.ts";
import styles from "../openspec.module.css";
import { TaskChip } from "../parts.tsx";
import {
	archiveBase,
	type ChangeMatch,
	classifyLink,
	dropTrailingLinks,
	type Edges,
	matchChangeIn,
	type PlanTask,
	type TaskCount,
	type TaskState,
} from "../plan/index.ts";
import { WorkBadge, WorkList } from "../working-view.tsx";
import type { Navigate, PlanFacts, TaskAt } from "./shared.ts";

export function TaskRow({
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

export function TaskPage({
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

export function specCapsOf(task: PlanTask): string[] {
	const caps: string[] = [];
	for (const link of task.links) {
		const classified = classifyLink(link.href);
		if (classified.kind === "spec" && !caps.includes(classified.cap)) caps.push(classified.cap);
	}
	return caps;
}

export function Dependencies({ id, edges, go }: { readonly id: string; readonly edges: Edges; readonly go: Navigate }) {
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

export type DepRow = { readonly target: string; readonly evidence: string };

/** The change folder `name` names: an active name, an archive base name, or an archive folder's own id. */
export function changeMatch(name: string, project: Project, facts: PlanFacts): ChangeMatch | null {
	const found = matchChangeIn(name, facts.index);
	if (found !== null) return found;
	const archived = project.archived.find(({ id }) => id === name);
	return archived === undefined ? null : { name: archived.id, archived: true };
}

export function ChangeChip({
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
export function TaskStateTag({ state }: { readonly state: TaskState | undefined }): ReactNode {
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

export type DepVerb = "waitsTag" | "unblocksTag" | "replacedByTag" | "replacesTag" | "shipsWithTag";

/** A task row's compact dependency tag: waits first, then what it unblocks, then related links. */
export function depTag(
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
export function plainText(text: string): string {
	return text
		.replace(/\[([^\]\n]+)\]\([^()\s]+\)/g, "$1")
		.replace(/\s+/g, " ")
		.trim();
}

// A project's OpenSpec: its plan, its open changes, archived ones and main specs as lists with a filter, and the one
// opened from them. Used beside a session's chat and in the app; what a button asks for goes where the caller says.
// Every page change goes through the trail, so Back returns to the page that was left.

import { Button, IconButton, SegmentedControl } from "@earendil-works/elanor-react";
import {
	AddIcon,
	ArrowBackIcon,
	DescriptionIcon,
	ErrorLine,
	RefreshIcon,
	useAction,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Action } from "./actions.ts";
import { ChangeView, FileText, Folded, type Methods } from "./change-view.tsx";
import type { Change, Project, ProjectRead, Spec } from "./contract.ts";
import { LinkedMarkdown, LinkScope } from "./links.tsx";
import { useLoad } from "./load.ts";
import { messages } from "./messages.ts";
import styles from "./openspec.module.css";
import { ArchivedCard, ChangeCard, type PinToggle } from "./parts.tsx";
import { parseSpec } from "./plan/index.ts";
import {
	CitedBy,
	type PlanFacts,
	PlanIndex,
	PlanPage,
	type PlanState,
	PlanStrip,
	usePlan,
	usePlanFacts,
} from "./plan-view/index.tsx";
import { type ListName, type SpotValue, START } from "./spot.ts";
import { titleOf } from "./title.ts";
import { useTrail } from "./trail.ts";

/** What a project's view needs around it. */
export type ProjectViewProps = {
	readonly read: ProjectRead;
	readonly folder: string;
	readonly methods: Methods;
	readonly spot: SpotValue | undefined;
	readonly go: (spot: SpotValue | undefined) => void;
	/** Asks the agent for `action` on `change`. */
	readonly onAction: (action: Action, change: Change) => Promise<void>;
	/** Starts the request for a new change. */
	readonly onNew: () => Promise<void>;
	/** Starts a new session that implements `change`; none where one can't be made, or where Implement does so already. */
	readonly onNewSession?: ((change: Change) => Promise<void>) | undefined;
	readonly onFile?: (path: string) => void;
	/** The pin of a change in the chat beside it; none outside one. */
	readonly pinOf?: (change: Change) => PinToggle | undefined;
};

/** The project of a folder, or why there is none (see the file's head). */
export function ProjectView(props: ProjectViewProps) {
	const { read, folder, methods } = props;
	const { t } = useMessages(messages);
	const refreshing = useAction();
	const refresh = (
		<IconButton
			aria-label={t("refresh")}
			data-openspec-refresh=""
			onClick={() => void refreshing.run((ctx) => methods.refresh(ctx))}
			disabled={refreshing.pending}
		>
			<RefreshIcon />
		</IconButton>
	);
	if (read.kind === "ready") return <Ready {...props} project={read} refresh={refresh} />;
	return (
		<div className={styles.view} data-openspec-state={read.kind}>
			<div className={styles.head}>
				<h2 className={styles.title}>
					{t(read.kind === "none" ? "none" : read.kind === "noCli" ? "noCli" : "problem")}
				</h2>
				{refresh}
			</div>
			{read.kind === "none" ? <p className={styles.quiet}>{t("noneHint", folder)}</p> : null}
			{read.kind === "noCli" ? <p className={styles.quiet}>{t("noCliHint")}</p> : null}
			{read.kind === "problem" ? <ProblemText fix={read.fix} message={read.message} /> : null}
			<ErrorLine text={refreshing.error} />
		</div>
	);
}

/** Why the changes can't be read, and what OpenSpec says to do. */
export function ProblemText({ message, fix }: { readonly message: string; readonly fix: string }) {
	return (
		<div className={styles.warning}>
			<p>{message}</p>
			{fix === "" || message.includes(fix) ? null : <p>{fix}</p>}
		</div>
	);
}

function Ready({
	project,
	refresh,
	methods,
	spot = START,
	go,
	onAction,
	onNew,
	onNewSession,
	onFile,
	pinOf,
}: ProjectViewProps & { readonly project: Project; readonly refresh: ReactNode }) {
	const [filter, setFilter] = useState("");
	const root = useRef<HTMLElement | null>(null);
	const attachRoot = useCallback((element: HTMLDivElement | null) => {
		root.current = element;
	}, []);
	const trail = useTrail(spot, go, root);
	const { list, item, part } = spot;
	const open = list === "active" ? project.changes.find(({ name }) => name === item) : undefined;
	// A change archived while it was open here is still shown, from the archive.
	const old =
		list === "specs" || list === "plan"
			? undefined
			: project.archived.find(({ id, name }) => (list === "archived" ? id : name) === item);
	const change = useLingering(open ?? old, `${list} ${item}`);
	// One gone for a moment keeps its buttons too: without them all below would move up.
	const active = change !== undefined && "worktree" in change ? change : undefined;
	const spec = list === "specs" && item !== undefined ? project.specs.find(({ name }) => name === item) : undefined;
	// PLAN.md is read only where it is shown: the Plan section, a change page's strip or a spec page's cited tasks.
	const needsPlan = list === "plan" || spec !== undefined || change !== undefined;
	const planState = usePlan(project, methods, needsPlan);
	const planFacts = usePlanFacts(project, planState);
	let body: ReactNode;
	if (list === "plan" && item !== undefined) {
		body = (
			<PlanPage back={trail.back} facts={planFacts} go={trail.go} item={item} project={project} state={planState} />
		);
	} else if (spec !== undefined) {
		body = (
			<SpecPage
				back={trail.back}
				facts={planFacts}
				go={trail.go}
				methods={methods}
				planState={planState}
				spec={spec}
			/>
		);
	} else if (change !== undefined) {
		const folders = "worktree" in change ? [change.name] : [...new Set([change.id, change.name])];
		body = (
			<ChangeView
				change={change}
				key={`${list} ${item}`}
				methods={methods}
				onAction={active === undefined ? undefined : (action) => onAction(action, active)}
				onBack={trail.back}
				onFile={onFile}
				onNewSession={active === undefined || onNewSession === undefined ? undefined : () => onNewSession(active)}
				onPart={(next) => trail.replace({ list, item, part: next })}
				part={part}
				pin={active === undefined ? undefined : pinOf?.(active)}
				strip={
					planState.kind === "none" ? undefined : (
						<div className={styles.changeStrip}>
							<PlanStrip facts={planFacts} folders={folders} go={trail.go} state={planState} />
						</div>
					)
				}
			/>
		);
	} else {
		body = (
			<ListView
				facts={planFacts}
				filter={filter}
				go={trail.go}
				list={list}
				onFilter={setFilter}
				onNew={onNew}
				pinOf={pinOf}
				planState={planState}
				project={project}
				refresh={refresh}
				replace={trail.replace}
			/>
		);
	}
	return (
		<div className={styles.root} ref={attachRoot}>
			<LinkScope go={trail.go} onFile={onFile} project={project}>
				{body}
			</LinkScope>
		</div>
	);
}

/** The lists of a project: the plan's index, open changes, archived ones and main specs, with a filter. */
function ListView({
	project,
	refresh,
	list,
	filter,
	onFilter,
	onNew,
	pinOf,
	planState,
	facts,
	go,
	replace,
}: {
	readonly project: Project;
	readonly refresh: ReactNode;
	readonly list: ListName;
	readonly filter: string;
	readonly onFilter: (next: string) => void;
	readonly onNew: () => Promise<void>;
	readonly pinOf: ((change: Change) => PinToggle | undefined) | undefined;
	readonly planState: PlanState;
	readonly facts: PlanFacts | undefined;
	readonly go: (spot: SpotValue) => void;
	readonly replace: (spot: SpotValue) => void;
}) {
	const { t } = useMessages(messages);
	const asking = useAction();
	const wanted = list === "plan" ? "" : filter.trim().toLowerCase();
	const found = <T extends { readonly name: string }>(rows: readonly T[]) =>
		wanted === "" ? rows : rows.filter(({ name }) => `${name} ${titleOf(name).text}`.toLowerCase().includes(wanted));
	const all: readonly unknown[] =
		list === "active"
			? project.changes
			: list === "archived"
				? project.archived
				: list === "specs"
					? project.specs
					: [];
	const changes = found(project.changes);
	const archived = found(project.archived);
	const specs = found(project.specs);
	const count = list === "active" ? changes.length : list === "archived" ? archived.length : specs.length;
	return (
		<div className={styles.view} data-openspec-project={project.name} data-openspec-state="ready">
			<div className={styles.head}>
				<h2 className={styles.title}>{project.name}</h2>
				<span className={styles.headEnd}>
					<Button
						data-openspec-new=""
						density="compact"
						hierarchy="secondary"
						iconStart={<AddIcon />}
						onClick={() => void asking.run(() => onNew())}
						pending={asking.pending}
					>
						{t("newChange")}
					</Button>
					{refresh}
				</span>
			</div>
			<ErrorLine text={asking.error} />
			{project.live ? null : (
				<p className={styles.quiet} data-openspec-not-live="">
					{t("notLive")}
				</p>
			)}
			<div className={styles.toolbar}>
				<SegmentedControl.Root
					density="compact"
					onValueChange={([next]) => next !== undefined && replace({ list: next as ListName })}
					value={[list]}
				>
					{project.plan === undefined ? null : (
						<SegmentedControl.Item data-openspec-list="plan" value="plan">
							{t("plan")}
						</SegmentedControl.Item>
					)}
					<SegmentedControl.Item data-openspec-list="active" value="active">
						{t("active", project.changes.length)}
					</SegmentedControl.Item>
					<SegmentedControl.Item data-openspec-list="archived" value="archived">
						{t("archived", project.archived.length)}
					</SegmentedControl.Item>
					<SegmentedControl.Item data-openspec-list="specs" value="specs">
						{t("specs", project.specs.length)}
					</SegmentedControl.Item>
				</SegmentedControl.Root>
				{list !== "plan" && (all.length > 5 || filter !== "") ? (
					<input
						aria-label={t("filter")}
						className={styles.filter}
						data-openspec-filter=""
						onChange={(event) => onFilter(event.currentTarget.value)}
						placeholder={t("filter")}
						type="search"
						value={filter}
					/>
				) : null}
			</div>
			{list === "plan" ? (
				<PlanIndex facts={facts} go={go} project={project} state={planState} />
			) : (
				<>
					{count === 0 ? (
						<p className={styles.quiet}>
							{t(
								all.length > 0
									? "noMatch"
									: list === "active"
										? "noActive"
										: list === "archived"
											? "noArchived"
											: "noSpecs",
							)}
						</p>
					) : null}
					<ul className={list === "specs" ? styles.specs : styles.cards}>
						{list === "active"
							? changes.map((change) => (
									<ChangeCard
										change={change}
										key={change.name}
										onOpen={() => go({ list, item: change.name })}
										pin={pinOf?.(change)}
									/>
								))
							: list === "archived"
								? archived.map((change) => (
										<ArchivedCard
											change={change}
											key={change.id}
											onOpen={() => go({ list, item: change.id })}
										/>
									))
								: specs.map(({ name }) => (
										<li key={name}>
											<button
												className={styles.spec}
												data-openspec-spec={name}
												onClick={() => go({ list, item: name })}
												type="button"
											>
												<DescriptionIcon />
												<span>{name}</span>
											</button>
										</li>
									))}
					</ul>
				</>
			)}
		</div>
	);
}

/** A main spec's page: what cites it, its purpose, and its requirements folded, each with its count. */
function SpecPage({
	spec,
	methods,
	planState,
	facts,
	go,
	back,
}: {
	readonly spec: Spec;
	readonly methods: Methods;
	readonly planState: PlanState;
	readonly facts: PlanFacts | undefined;
	readonly go: (spot: SpotValue) => void;
	readonly back: () => void;
}) {
	const { t } = useMessages(messages);
	const file = useLoad(methods, spec.path, spec.stamp, (ctx) => methods.text({ path: spec.path }, ctx));
	const text = file.kind === "ready" && file.value.kind === "text" ? file.value.text : undefined;
	const parsed = useMemo(() => (text === undefined ? undefined : parseSpec(text)), [text]);
	const hasParsed =
		parsed !== undefined && (parsed.purpose !== "" || parsed.owns !== "" || parsed.requirements.length > 0);
	return (
		<article className={styles.view} data-openspec-spec-page={spec.name}>
			<div>
				<Button
					data-openspec-back=""
					density="compact"
					hierarchy="tertiary"
					iconStart={<ArrowBackIcon />}
					onClick={back}
				>
					{t("backSpecs")}
				</Button>
			</div>
			<h2 className={styles.title}>{spec.name}</h2>
			<CitedBy cap={spec.name} facts={facts} go={go} state={planState} />
			{file.kind === "failed" ? (
				<ErrorLine text={file.error} />
			) : file.kind === "loading" ? (
				<p className={styles.quiet}>{t("loading")}</p>
			) : text === undefined ? (
				<p className={styles.quiet}>{t("notText")}</p>
			) : text.trim() === "" ? (
				<p className={styles.quiet}>{t("isEmpty")}</p>
			) : parsed !== undefined && hasParsed ? (
				<>
					{parsed.purpose === "" && parsed.owns === "" ? null : (
						<section className={styles.planSection} data-openspec-purpose="">
							<h3 className={styles.planSectionTitle}>{t("purpose")}</h3>
							{parsed.purpose === "" ? null : (
								<div className={styles.markdown}>
									<LinkedMarkdown from={spec.path} text={parsed.purpose} />
								</div>
							)}
							{parsed.owns === "" ? null : <p className={styles.quiet}>{t("owns", parsed.owns)}</p>}
						</section>
					)}
					<section className={styles.planSection} data-openspec-requirements={parsed.requirements.length}>
						<h3 className={styles.planSectionTitle}>{t("requirements", parsed.requirements.length)}</h3>
						{parsed.requirements.length === 0 ? (
							<p className={styles.quiet}>{t("noRequirements")}</p>
						) : (
							<div className={styles.requirements}>
								{parsed.requirements.map((requirement, index) => (
									<Folded key={`${index}\n${requirement.title}`} title={requirement.title}>
										<div className={styles.markdown}>
											<LinkedMarkdown from={spec.path} text={requirement.body} />
										</div>
									</Folded>
								))}
							</div>
						)}
					</section>
					<Folded title={t("wholeFile")}>
						<div data-openspec-spec-whole="">
							<FileText methods={methods} path={spec.path} stamp={spec.stamp} />
						</div>
					</Folded>
				</>
			) : (
				<div className={styles.markdown} data-openspec-spec-raw="">
					<LinkedMarkdown from={spec.path} text={text} />
				</div>
			)}
		</article>
	);
}

/** How long a change that is gone still shows. */
const LINGER_MS = 2_000;

/**
 * `change`, and for a moment the one last there under `key` once it is gone: an agent that moves its folder, or git
 * switching branches, takes it away and puts it back, and the view must not leave for that.
 */
function useLingering<T>(change: T | undefined, key: string): T | undefined {
	const [last, setLast] = useState<{ readonly key: string; readonly change: T }>();
	if (change !== undefined && (last?.change !== change || last.key !== key)) setLast({ key, change });
	const gone = change === undefined && last?.key === key;
	useEffect(() => {
		if (!gone) return;
		const timer = setTimeout(() => setLast(undefined), LINGER_MS);
		return () => clearTimeout(timer);
	}, [gone]);
	return change ?? (gone ? last.change : undefined);
}

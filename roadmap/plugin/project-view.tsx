// The project's view: the sections Plan, Changes, Specs and Archive, one page at a time with Back. Lists are short rows;
// a row opens its page, whose text is rendered Markdown. Everything comes from the kind's read-only methods.
import { Markdown } from "@earendil-works/elanor-markdown/react";
import { Button, Heading, Text } from "@earendil-works/elanor-react";
import { type ThingViewProps, useAction, useMessages } from "@earendil-works/pi-roam/v1/web";
import { type CSSProperties, type ReactNode, useEffect, useState } from "react";
import type { ProjectKind } from "./contract.ts";
import type { Change, Roadmap, Task } from "./lib/roadmap.ts";
import { messages } from "./messages.ts";

/** What the view reads: its registration's `read` (`web.tsx`). */
export const PROJECT_READ = ["root"] as const;

type Project = ThingViewProps<typeof ProjectKind, typeof PROJECT_READ>;
type Reader = NonNullable<Project["held"]["can"]["read"]>;
type Tab = "plan" | "changes" | "specs" | "archive";
type Route =
	| { readonly kind: "milestone"; readonly title: string }
	| { readonly kind: "task"; readonly line: number }
	| { readonly kind: "change"; readonly name: string }
	| { readonly kind: "spec"; readonly name: string; readonly path: string }
	| { readonly kind: "section"; readonly title: string };

const TABS = ["plan", "changes", "specs", "archive"] as const;
const PAGE = 40;
const faint = "1px solid color-mix(in srgb, currentColor 14%, transparent)";
const row: CSSProperties = {
	display: "flex",
	gap: 12,
	alignItems: "baseline",
	width: "100%",
	padding: "8px 4px",
	background: "none",
	border: "none",
	borderBottom: faint,
	color: "inherit",
	font: "inherit",
	textAlign: "left",
	cursor: "pointer",
};
const main: CSSProperties = {
	flex: 1,
	minWidth: 0,
	overflow: "hidden",
	textOverflow: "ellipsis",
	whiteSpace: "nowrap",
};
const aside: CSSProperties = { opacity: 0.65, whiteSpace: "nowrap", fontSize: "0.9em" };
const column: CSSProperties = { display: "flex", flexDirection: "column", gap: 16 };
const dot = { open: "#d29922", done: "#3fb950", other: "#8b949e" } as const;

export function ProjectScreen({ held }: Project) {
	const read = held.can.read;
	const { t } = useMessages(messages);
	if (read === undefined) return <Text>{t("notFound")}</Text>;
	return <RoadmapView read={read} root={held.data.root} />;
}

function RoadmapView({ read, root }: { readonly read: Reader; readonly root: string }) {
	const { t } = useMessages(messages);
	const { overlap } = useAction(read);
	const [roadmap, setRoadmap] = useState<Roadmap>();
	const [error, setError] = useState<string>();
	const [reload, setReload] = useState(0);
	const [tab, setTab] = useState<Tab>("plan");
	const [stack, setStack] = useState<readonly Route[]>([]);
	// biome-ignore lint/correctness/useExhaustiveDependencies: a Refresh (`reload`) reads again
	useEffect(() => {
		let live = true;
		void overlap((ctx) => read.roadmap(ctx)).then((result) => {
			if (!live) return;
			if (result.kind === "done") setRoadmap(result.value);
			setError(result.kind === "failed" ? result.error : undefined);
		});
		return () => {
			live = false;
		};
	}, [overlap, read, reload]);

	const route = stack.at(-1);
	const go = (next: Route) => setStack((old) => [...old, next]);
	return (
		<div data-roadmap-root={root} style={{ height: "100%", width: "100%", overflow: "auto" }}>
			<div style={{ maxWidth: 920, margin: "0 auto", padding: "12px 20px 48px" }}>
				<div style={{ display: "flex", gap: 8, flexWrap: "wrap", paddingBottom: 12, borderBottom: faint }}>
					{TABS.map((name) => (
						<Button
							key={name}
							hierarchy={name === tab ? "secondary" : "tertiary"}
							aria-pressed={name === tab}
							onClick={() => {
								setTab(name);
								setStack([]);
							}}
						>
							{t(name)}
						</Button>
					))}
					<span style={{ flex: 1 }} />
					<Button hierarchy="tertiary" data-roadmap-refresh onClick={() => setReload((n) => n + 1)}>
						{t("refresh")}
					</Button>
				</div>
				{error !== undefined && <Text>{error}</Text>}
				{roadmap === undefined ? (
					error === undefined && <Text>{t("loading")}</Text>
				) : (
					<div style={column}>
						{route !== undefined && (
							<div style={{ paddingTop: 8 }}>
								<Button
									hierarchy="tertiary"
									data-roadmap-back
									onClick={() => setStack((old) => old.slice(0, -1))}
								>
									{`‹ ${t("back")}`}
								</Button>
							</div>
						)}
						{route === undefined ? (
							<Index key={tab} tab={tab} roadmap={roadmap} go={go} />
						) : (
							<Page key={JSON.stringify(route)} read={read} roadmap={roadmap} route={route} go={go} />
						)}
					</div>
				)}
			</div>
		</div>
	);
}

type Go = (route: Route) => void;

/** `## Title` and its text, for each second-level heading of the plan. */
function sections(markdown: string): { title: string; text: string }[] {
	return markdown
		.split(/^## /m)
		.slice(1)
		.map((part) => {
			const end = part.indexOf("\n");
			return { title: part.slice(0, end).trim(), text: part.slice(end + 1).trim() };
		});
}

/** A task's whole text: its line and the indented lines below it. */
function taskText(markdown: string, line: number): string {
	const lines = markdown.split("\n");
	let end = line;
	while (end < lines.length && /^\s+\S/.test(lines[end] ?? "")) end++;
	return lines
		.slice(line - 1, end)
		.join("\n")
		.replace(/^[-*] (\[[ xX]\] )?/, "");
}

/** A task's first sentence, without Markdown marks: the row's text. */
const short = (title: string) => (title.split(/(?<=\.) |\s\[/)[0] ?? title).replace(/`|\*\*/g, "");

const progress = (change: Change) => (change.tasks === null ? "" : `${change.tasks.done}/${change.tasks.total}`);

function Row({
	label,
	title,
	note,
	color,
	onClick,
	...data
}: {
	readonly label?: string;
	readonly title: string;
	readonly note?: string;
	readonly color?: string;
	readonly onClick: () => void;
	readonly "data-row"?: string;
}) {
	return (
		<button type="button" style={row} onClick={onClick} {...data}>
			{color !== undefined && (
				<span aria-hidden style={{ color }}>
					●
				</span>
			)}
			{label !== undefined && <strong style={{ whiteSpace: "nowrap" }}>{label}</strong>}
			<span style={main}>{title}</span>
			{note !== undefined && <span style={aside}>{note}</span>}
		</button>
	);
}

/** Rows with a search field, the first `PAGE` shown and more on demand. */
function Searched<T>({
	items,
	name,
	children,
}: {
	readonly items: readonly T[];
	readonly name: (item: T) => string;
	readonly children: (item: T) => ReactNode;
}) {
	const { t } = useMessages(messages);
	const [query, setQuery] = useState("");
	const [shown, setShown] = useState(PAGE);
	const found = items.filter((item) => name(item).toLowerCase().includes(query.toLowerCase()));
	return (
		<div>
			<input
				type="search"
				aria-label={t("search")}
				placeholder={`${t("search")} (${items.length})`}
				value={query}
				onChange={(event) => {
					setQuery(event.target.value);
					setShown(PAGE);
				}}
				style={{
					width: "100%",
					boxSizing: "border-box",
					padding: "8px 10px",
					margin: "8px 0",
					background: "transparent",
					color: "inherit",
					font: "inherit",
					border: faint,
					borderRadius: 8,
				}}
			/>
			{found.length === 0 && <Text>{t("empty")}</Text>}
			{found.slice(0, shown).map(children)}
			{found.length > shown && (
				<Button hierarchy="tertiary" onClick={() => setShown(shown + PAGE)}>
					{`${t("more")} (${found.length - shown})`}
				</Button>
			)}
		</div>
	);
}

function Index({ tab, roadmap, go }: { readonly tab: Tab; readonly roadmap: Roadmap; readonly go: Go }) {
	const { t } = useMessages(messages);
	const changeRow = (change: Change) => (
		<Row
			key={change.name}
			data-row={change.name}
			title={change.name}
			note={progress(change)}
			onClick={() => go({ kind: "change", name: change.name })}
		/>
	);
	if (tab === "changes") {
		const open = roadmap.changes.filter((change) => !change.archived);
		return open.length === 0 ? <Text>{t("noChanges")}</Text> : <div>{open.map(changeRow)}</div>;
	}
	if (tab === "archive") {
		const archived = roadmap.changes.filter((change) => change.archived).reverse();
		return (
			<Searched items={archived} name={(change) => change.name}>
				{changeRow}
			</Searched>
		);
	}
	if (tab === "specs") {
		return (
			<Searched items={roadmap.specs} name={(spec) => spec.name}>
				{(spec) => (
					<Row
						key={spec.path}
						data-row={spec.name}
						title={spec.name}
						onClick={() => go({ kind: "spec", name: spec.name, path: spec.path })}
					/>
				)}
			</Searched>
		);
	}
	if (!roadmap.plan.found) return <Text>{t("noPlan")}</Text>;
	return (
		<div style={column}>
			<div>
				<Heading level={3}>{t("milestones")}</Heading>
				{roadmap.plan.milestones.map((milestone) => {
					const count = (status: Task["status"]) =>
						milestone.tasks.filter((task) => task.status === status).length;
					return (
						<Row
							key={milestone.title}
							data-row={milestone.title}
							title={milestone.title}
							note={`${count("open")} ${t("open")} · ${count("done")} ${t("done")} · ${milestone.tasks.length}`}
							onClick={() => go({ kind: "milestone", title: milestone.title })}
						/>
					);
				})}
			</div>
			<div>
				<Heading level={3}>{t("sections")}</Heading>
				{sections(roadmap.plan.markdown).map((section) => (
					<Row
						key={section.title}
						data-row={section.title}
						title={section.title}
						onClick={() => go({ kind: "section", title: section.title })}
					/>
				))}
			</div>
		</div>
	);
}

function Page({
	read,
	roadmap,
	route,
	go,
}: {
	readonly read: Reader;
	readonly roadmap: Roadmap;
	readonly route: Route;
	readonly go: Go;
}) {
	const { t } = useMessages(messages);
	if (route.kind === "section") {
		const section = sections(roadmap.plan.markdown).find((one) => one.title === route.title);
		return (
			<div>
				<Heading level={2}>{route.title}</Heading>
				<Markdown text={section?.text ?? ""} />
			</div>
		);
	}
	if (route.kind === "milestone") {
		const order = { open: 0, other: 1, done: 2 };
		const tasks = [...(roadmap.plan.milestones.find((one) => one.title === route.title)?.tasks ?? [])].sort(
			(a, b) => order[a.status] - order[b.status],
		);
		return (
			<div>
				<Heading level={2}>{route.title}</Heading>
				{tasks.map((task) => (
					<Row
						key={task.line}
						data-row={task.id}
						color={dot[task.status]}
						label={task.id}
						title={short(task.title)}
						note={t(task.status)}
						onClick={() => go({ kind: "task", line: task.line })}
					/>
				))}
			</div>
		);
	}
	if (route.kind === "task") {
		const task = roadmap.plan.milestones.flatMap((one) => one.tasks).find((one) => one.line === route.line);
		if (task === undefined) return <Text>{t("notFound")}</Text>;
		const id = task.id.toLowerCase();
		const related = roadmap.changes.filter((change) => {
			const name = change.name.replace(/^\d{4}-\d{2}-\d{2}-/, "");
			return (
				name === id || name.startsWith(`${id}-`) || task.links.some((link) => link.includes(`/${change.name}/`))
			);
		});
		const specs = roadmap.specs.filter((spec) => task.links.some((link) => link.includes(spec.path)));
		return (
			<div>
				<Heading level={2}>{`${task.id} · ${t(task.status)}`}</Heading>
				<Markdown text={taskText(roadmap.plan.markdown, task.line)} />
				{related.length > 0 && <Heading level={3}>{t("related")}</Heading>}
				{related.map((change) => (
					<Row
						key={change.name}
						data-row={change.name}
						title={change.name}
						note={progress(change)}
						onClick={() => go({ kind: "change", name: change.name })}
					/>
				))}
				{specs.length > 0 && <Heading level={3}>{t("specs")}</Heading>}
				{specs.map((spec) => (
					<Row
						key={spec.path}
						data-row={spec.name}
						title={spec.name}
						onClick={() => go({ kind: "spec", name: spec.name, path: spec.path })}
					/>
				))}
			</div>
		);
	}
	if (route.kind === "spec") {
		return (
			<div>
				<Heading level={2}>{route.name}</Heading>
				<FileText read={read} path={route.path} />
			</div>
		);
	}
	return <ChangePage read={read} change={roadmap.changes.find((change) => change.name === route.name)} />;
}

/** A change: one button per file (the proposal first), and the chosen file rendered. */
function ChangePage({ read, change }: { readonly read: Reader; readonly change: Change | undefined }) {
	const { t } = useMessages(messages);
	const order = ["proposal.md", "design.md", "tasks.md"];
	const rank = (path: string) => (order.indexOf(path.split("/").at(-1) ?? "") + 4) % 4 || 4;
	const files = [...(change?.files ?? [])].filter((path) => path.endsWith(".md")).sort((a, b) => rank(a) - rank(b));
	const [chosen, setChosen] = useState(files[0]);
	if (change === undefined) return <Text>{t("notFound")}</Text>;
	const label = (path: string) => {
		const parts = path.split("/");
		return parts.at(-3) === "specs" ? `spec: ${parts.at(-2)}` : (parts.at(-1) ?? path).replace(/\.md$/, "");
	};
	return (
		<div>
			<Heading level={2}>{change.name}</Heading>
			<div style={{ display: "flex", gap: 6, flexWrap: "wrap", paddingBottom: 8, borderBottom: faint }}>
				{files.map((path) => (
					<Button
						key={path}
						hierarchy={path === chosen ? "secondary" : "tertiary"}
						aria-pressed={path === chosen}
						onClick={() => setChosen(path)}
					>
						{label(path)}
					</Button>
				))}
			</div>
			{chosen !== undefined && <FileText key={chosen} read={read} path={chosen} />}
		</div>
	);
}

/** One file's text, loaded from the kind's `file` method and rendered. */
function FileText({ read, path }: { readonly read: Reader; readonly path: string }) {
	const { t } = useMessages(messages);
	const { overlap } = useAction(read);
	const [text, setText] = useState<string>();
	useEffect(() => {
		let live = true;
		void overlap((ctx) => read.file({ path }, ctx)).then((result) => {
			if (!live) return;
			setText(result.kind === "done" ? result.value : result.kind === "failed" ? result.error : "");
		});
		return () => {
			live = false;
		};
	}, [overlap, read, path]);
	return (
		<div data-roadmap-file={path}>{text === undefined ? <Text>{t("loading")}</Text> : <Markdown text={text} />}</div>
	);
}

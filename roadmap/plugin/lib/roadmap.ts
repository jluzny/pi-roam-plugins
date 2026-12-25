// The pure reader of a project's PLAN.md and openspec/ tree. It only reads; a missing file or folder is an empty part.
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

export interface Task {
	id: string;
	title: string;
	/** `open`: it has an open change folder; `done`: only an archived one; `other`: the files say neither. */
	status: "done" | "open" | "other";
	/** 1-based line in PLAN.md. */
	line: number;
	links: string[];
}

export interface Change {
	name: string;
	archived: boolean;
	/** Every file of the change, relative to the root. */
	files: string[];
	/** Checkboxes of tasks.md; null without that file. */
	tasks: { done: number; total: number } | null;
	/** The files under the change's specs/, relative to the root. */
	deltaSpecs: string[];
}

export interface Roadmap {
	root: string;
	plan: { found: boolean; markdown: string; milestones: { title: string; tasks: Task[] }[] };
	changes: Change[];
	specs: { name: string; path: string }[];
}

const entries = (path: string) => readdir(path, { withFileTypes: true }).catch(() => []);
const text = (path: string) => readFile(path, "utf8").catch(() => undefined);

async function folders(path: string): Promise<string[]> {
	return (await entries(path))
		.filter((entry) => entry.isDirectory())
		.map((entry) => entry.name)
		.sort();
}

/** The files under `root`/`dir`, as paths relative to `root`. */
async function filesUnder(root: string, dir: string): Promise<string[]> {
	const found: string[] = [];
	for (const entry of await entries(join(root, dir))) {
		const path = `${dir}/${entry.name}`;
		if (entry.isDirectory()) found.push(...(await filesUnder(root, path)));
		else if (entry.isFile()) found.push(path);
	}
	return found.sort();
}

async function readChange(root: string, dir: string, name: string, archived: boolean): Promise<Change> {
	const files = await filesUnder(root, dir);
	const list = await text(join(root, dir, "tasks.md"));
	const boxes = list === undefined ? undefined : [...list.matchAll(/^\s*[-*] \[([ xX])\]/gm)];
	return {
		name,
		archived,
		files,
		tasks: boxes === undefined ? null : { done: boxes.filter((box) => box[1] !== " ").length, total: boxes.length },
		deltaSpecs: files.filter((file) => file.startsWith(`${dir}/specs/`)),
	};
}

/** A task line: a bullet that starts with a bold id (`- **P4-E1** …`), or a checkbox followed by an id. */
const TASK = /^[-*] (?:\[([ xX])\] )?\*\*([A-Za-z][A-Za-z0-9.]*(?:-[A-Za-z0-9.]+)*)\*\*\s*(.*)$/;
/** A heading, or a line that is only bold text (`**P4 tasks**`): where a group of tasks starts. */
const GROUP = /^(?:#{2,4}\s+(.+?)|\*\*([^*]+)\*\*)\s*$/;

const linksIn = (line: string) => [...line.matchAll(/\]\(([^)\s]+)\)/g)].map((match) => match[1] as string);

/** The change folder a link names, if any. */
function linkedChange(link: string): { name: string; archived: boolean } | undefined {
	const match = /openspec\/changes\/(archive\/)?([^/#]+)/.exec(link);
	return match ? { name: match[2] as string, archived: match[1] !== undefined } : undefined;
}

function status(id: string, box: string | undefined, links: string[], changes: Change[]): Task["status"] {
	const key = id.toLowerCase();
	const linked = links.map(linkedChange);
	const named = (change: Change) => {
		const name = change.archived ? change.name.replace(/^\d{4}-\d{2}-\d{2}-/, "") : change.name;
		return name === key || name.startsWith(`${key}-`) || linked.some((link) => link?.name === change.name);
	};
	if (changes.some((change) => !change.archived && named(change))) return "open";
	if (changes.some((change) => change.archived && named(change))) return "done";
	if (box !== undefined) return box === " " ? "open" : "done";
	return "other";
}

function milestones(markdown: string, changes: Change[]): Roadmap["plan"]["milestones"] {
	const groups: Roadmap["plan"]["milestones"] = [];
	let title = "Tasks";
	let group: Roadmap["plan"]["milestones"][number] | undefined;
	/** The task whose indented lines are being read, and its checkbox. */
	let current: { task: Task; box: string | undefined } | undefined;
	const close = () => {
		if (current) current.task.status = status(current.task.id, current.box, current.task.links, changes);
		current = undefined;
	};
	for (const [index, line] of markdown.split("\n").entries()) {
		const heading = GROUP.exec(line);
		if (heading) {
			close();
			title = (heading[1] ?? heading[2]) as string;
			group = undefined;
			continue;
		}
		const match = TASK.exec(line);
		if (match) {
			close();
			if (!group) {
				group = { title, tasks: [] };
				groups.push(group);
			}
			const task: Task = {
				id: match[2] as string,
				title: (match[3] as string).replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").trim(),
				status: "other",
				line: index + 1,
				links: linksIn(line),
			};
			group.tasks.push(task);
			current = { task, box: match[1] };
		} else if (current && /^\s+\S/.test(line)) current.task.links.push(...linksIn(line));
		else close();
	}
	close();
	return groups;
}

export async function readRoadmap(root: string): Promise<Roadmap> {
	const base = "openspec/changes";
	const open = (await folders(join(root, base))).filter((name) => name !== "archive");
	const archived = await folders(join(root, base, "archive"));
	const changes = await Promise.all([
		...open.map((name) => readChange(root, `${base}/${name}`, name, false)),
		...archived.map((name) => readChange(root, `${base}/archive/${name}`, name, true)),
	]);
	const specs: Roadmap["specs"] = [];
	for (const name of await folders(join(root, "openspec", "specs"))) {
		const path = `openspec/specs/${name}/spec.md`;
		if ((await text(join(root, path))) !== undefined) specs.push({ name, path });
	}
	const markdown = await text(join(root, "PLAN.md"));
	return {
		root,
		plan: {
			found: markdown !== undefined,
			markdown: markdown ?? "",
			milestones: markdown === undefined ? [] : milestones(markdown, changes),
		},
		changes,
		specs,
	};
}

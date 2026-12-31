// Open work rows and milestone progress: folder pairings, badges and the bars PLAN.md's folders give.

import { idsIn } from "./ids.ts";
import { classifyLink, linkMatches, type ResolveChange } from "./links.ts";
import type { FolderItem, Milestone, Plan } from "./types.ts";

/**
 * The `ids [folder](openspec/changes/<folder>/)` items of an Open work cell. The ids and the folder they point at are
 * paired inside one `;` segment, so a bare id in another row never becomes a folder: only a stated change link does. A
 * segment without a change link is not a folder item.
 */
export function itemFolders(text: string | null | undefined): FolderItem[] {
	const out: FolderItem[] = [];
	for (const part of String(text ?? "").split(";")) {
		const link = linkMatches(part).find((candidate) => classifyLink(candidate.href).kind === "change");
		if (!link) continue;
		// Only the ids written before the change link belong to the folder; ids after it are prose or other mentions.
		const ids = idsIn(part.slice(0, link.at));
		if (!ids.length) continue;
		const classified = classifyLink(link.href);
		if (classified.kind === "change") out.push({ ids, name: classified.id });
	}
	return out;
}

/**
 * The badge for each task an Open work row names: the row's "Next step by" label. Task text never makes a badge, and
 * PLAN.md carries no other status on task lines, so nothing is guessed.
 */
export function openWorkBadges(plan: Plan | null | undefined): Record<string, string> {
	const out: Record<string, string> = {};
	const taskIds = new Set(
		(plan?.milestones ?? []).flatMap((milestone) => milestone.tasks ?? []).map((task) => task.id),
	);
	for (const row of plan?.openWork ?? []) {
		// The folder row is a mapping, not work. A parenthetical directly after a task id is its dependency note;
		// other parentheses (after words, a milestone, or a comma) still hold the row's work ids.
		if (/^open-work folders$/i.test(String(row.who ?? "").trim())) continue;
		const text = String(row.text ?? "");
		let kept = "";
		let at = 0;
		while (at < text.length) {
			const open = text.indexOf("(", at);
			if (open < 0) {
				kept += text.slice(at);
				break;
			}
			let depth = 0;
			let close = -1;
			for (let i = open; i < text.length; i++) {
				const char = text[i] ?? "";
				if (char === "(") depth++;
				else if (char === ")") {
					depth--;
					if (depth === 0) {
						close = i;
						break;
					}
				}
			}
			if (close < 0) {
				kept += text.slice(at);
				break;
			}
			const before = text.slice(0, open).trimEnd();
			const token = /([A-Za-z0-9][A-Za-z0-9.-]*)$/.exec(before)?.[1]?.replace(/[.-]+$/, "") ?? "";
			if (token !== "" && taskIds.has(token)) kept += `${text.slice(at, open)} `;
			else kept += text.slice(at, close + 1);
			at = close + 1;
		}
		for (const id of idsIn(kept)) {
			if (!(id in out)) out[id] = row.who;
		}
	}
	return out;
}

/** Checkbox counts of one change's `tasks.md`. */
export type TaskCount = { readonly done: number; readonly total: number };

/** The counts `planProgress` reads, keyed by change folder name (null or absent when a folder has no `tasks.md`). */
export type Counts = Readonly<Record<string, TaskCount | null | undefined>>;

/** A bar's numbers: how many boxes are ticked and how many there are, and the folders counted. */
export type Progress = { done: number; total: number; pct: number | null; changes: string[] };

/** How a milestone's bar was chosen: its Done state, its open-work folders, or every linked folder. */
export type ProgressMode = "done" | "open-work" | "all";

/** One milestone's progress: its bar, the mode that chose it, and its normalized Status state. */
export type MilestoneProgress = Progress & { mode: ProgressMode; state: string | null };

/** The plan's progress: the union of open work, and each milestone's own bar. */
export type PlanProgress = {
	overall: Progress & { mode: "open-work" };
	milestones: Record<string, MilestoneProgress>;
};

// One set of change folders -> the checkbox counts they carry. A folder named twice counts once. used/total are 0
// and pct is null when no named folder has a countable tasks.md.
export function aggregateProgress(names: Iterable<string>, counts: Counts | null | undefined): Progress {
	let done = 0;
	let total = 0;
	for (const name of names) {
		const c = counts?.[name];
		if (!c || !(c.total > 0)) continue;
		done += c.done;
		total += c.total;
	}
	return {
		done,
		total,
		pct: total > 0 ? Math.round((100 * done) / total) : null,
		changes: [...names],
	};
}

// The change folders that own a milestone's open work: the Open work row PLAN.md labels "Open-work folders" pairs each
// item id with the folder it points at, and an item id belongs to the milestone its prefix names (`P4-D1` -> P4,
// `P5-L1..L3` -> P5, `P4-R5` -> P4). The prefix is the milestone id itself, never a fixed list.
export function openWorkFolderNames(plan: Plan | null | undefined, milestoneId: string): string[] {
	const names: string[] = [];
	for (const row of plan?.openWork ?? []) {
		if (!/^open-work folders$/i.test(String(row?.who ?? "").trim())) continue;
		for (const item of row.folders ?? []) {
			const mine = item.ids.some((id) => id === milestoneId || id.startsWith(`${milestoneId}-`));
			if (mine && item.name && !names.includes(item.name)) names.push(item.name);
		}
	}
	return names;
}

// Every change folder the plan links to a milestone: a milestone link and every task link to a change, plus a slice
// id's matched folder (`resolveChange(id)` -> {name, archived} | null). This is the fallback for an open milestone
// whose open work has no folder of its own.
export function linkedFolderNames(milestone: Milestone, resolveChange: ResolveChange): Set<string> {
	const names = new Set<string>();
	for (const link of milestone.links ?? []) {
		const classified = classifyLink(link.href);
		if (classified.kind === "change") names.add(classified.id);
	}
	for (const task of milestone.tasks ?? []) {
		for (const link of task.links ?? []) {
			const classified = classifyLink(link.href);
			if (classified.kind === "change") names.add(classified.id);
		}
		const hit = resolveChange(task.id);
		if (hit?.name) names.add(hit.name);
	}
	return names;
}

/**
 * Plan progress from the checkbox counts of the change folders the plan names. Three rules, all derived from
 * PLAN.md:
 *
 * - a milestone whose Status state is Done has a full bar whatever its folders hold (`mode: "done"`, pct 100, no
 *   x/y): archived folders keep unticked boxes, and the state chip is the authority;
 * - otherwise the bar counts only the milestone's open-work folders (`mode: "open-work"`): the "Open-work folders" row
 *   maps each open slice to the folder that holds its work, so a finished history does not hide the open work;
 * - an open milestone with no open-work folder falls back to every linked folder (`mode: "all"`).
 *
 * The overall bar is the union of the non-Done milestones' open-work folders — open work only, never finished
 * history. A Done milestone contributes nothing, and so does a milestone whose bar is the all-linked-folders fallback:
 * it has no open-work folder of its own, so only its page shows that bar. Per milestone a folder named twice counts
 * once, and overall a folder named by several milestones counts once too. Pure: the caller supplies `counts`, keyed by
 * folder name, and the resolver.
 */
export function planProgress(
	plan: Plan | null | undefined,
	counts: Counts | null | undefined,
	resolveChange: ResolveChange = () => null,
): PlanProgress {
	const milestones: Record<string, MilestoneProgress> = {};
	const overallNames = new Set<string>();
	for (const milestone of plan?.milestones ?? []) {
		const state: string | null = plan?.states?.[milestone.id] ?? null;
		if (/^done\b/i.test(String(state ?? ""))) {
			milestones[milestone.id] = {
				done: 0,
				total: 0,
				pct: 100,
				changes: [],
				mode: "done",
				state,
			};
			continue;
		}
		const open = openWorkFolderNames(plan, milestone.id);
		const names = open.length ? new Set(open) : linkedFolderNames(milestone, resolveChange);
		milestones[milestone.id] = {
			...aggregateProgress(names, counts),
			mode: open.length ? "open-work" : "all",
			state,
		};
		if (open.length) for (const name of names) overallNames.add(name);
	}
	return {
		overall: { ...aggregateProgress(overallNames, counts), mode: "open-work" },
		milestones,
	};
}

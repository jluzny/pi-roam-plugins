// Each task's computed state from the project's change folders and worktrees.

import { changeIndex, matchChangeIn } from "./links.ts";
import type { Plan } from "./types.ts";

/**
 * A task's computed state: open (an active change folder or an Open work row), in development (a worktree is for it),
 * done (an archived folder with every box ticked), archived with N boxes unticked, or no folder (never shown as open
 * or blocking by itself). The hand-written Status stays the milestone's state, and Open work keeps its badges.
 */
export type TaskState =
	| { readonly kind: "no-folder" }
	| { readonly kind: "open"; readonly folder: string | null }
	| { readonly kind: "development"; readonly folder: string | null }
	| { readonly kind: "done"; readonly folder: string }
	| { readonly kind: "archived-unticked"; readonly folder: string; readonly unticked: number }
	| { readonly kind: "archived-no-tasks"; readonly folder: string };

/** One change folder `planTaskStates` looks at: its name, whether archived, and its checkbox counts. */
export type FolderState = {
	readonly name: string;
	readonly archived: boolean;
	readonly done: number;
	readonly total: number;
};

/** One worktree as the project lists it: its folder and branch names and the open changes it is for. */
export type WorktreeState = {
	readonly worktree?: string | undefined;
	readonly branch?: string | undefined;
	readonly changes?: readonly string[] | undefined;
};

/** Lower case, every run of other characters one `-`, none at the ends. */
export function foldedId(text: string): string {
	return text
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "");
}

/** Whether `shorter` lies inside `longer` on whole dash-separated words. */
export function withinWords(shorter: string, longer: string): boolean {
	const s = foldedId(shorter);
	const l = foldedId(longer);
	return s !== "" && s !== l && `-${l}-`.includes(`-${s}-`);
}

/** One name a worktree may be named for: a task id or a change folder, folded for comparison. */
export type NameTarget = { key: string };

/** Whether `place` names the current task or folder, with the longest matching name winning as in `working.ts`. */
export function placeMatches(place: string, current: readonly string[], targets: readonly NameTarget[]): boolean {
	const hay = `-${place}-`;
	const hits = targets.filter((target) => /[0-9-]/.test(target.key) && hay.includes(`-${target.key}-`));
	if (hits.length === 0) return false;
	const kept = hits.filter((hit) => !hits.some((other) => other !== hit && withinWords(hit.key, other.key)));
	return kept.some((hit) => current.includes(hit.key));
}

/** Whether a worktree is for a task with ids `current` (its task id and folder) and `folderKey`. */
export function worktreeFor(
	worktree: WorktreeState,
	current: readonly string[],
	folderKey: string,
	targets: readonly NameTarget[],
): boolean {
	const folder = String(worktree.worktree ?? "");
	if (folder === "") return false;
	if (folderKey !== "" && (worktree.changes ?? []).some((name) => foldedId(name) === folderKey)) return true;
	const places = [
		folder,
		String(worktree.branch ?? "")
			.split("/")
			.at(-1) ?? "",
	]
		.map(foldedId)
		.filter((p) => p !== "");
	return places.some((place) => placeMatches(place, current, targets));
}

/**
 * Each task's computed state from the project's change folders and worktrees. Folders match by task ID
 * (`matchChangeIn`: exact, slice prefix, archived base); the `Open-work folders` row adds only the folders named
 * differently. An archived folder with every box ticked is done; boxes left unticked are counted, not called done. An
 * active folder is in development when a worktree is for it, else open. A task with no folder is still open when an
 * Open work row names it (or a worktree is named for it), and never open or blocking otherwise.
 */
export function planTaskStates(
	plan: Plan | null | undefined,
	folders: readonly FolderState[],
	worktrees: readonly WorktreeState[] = [],
): Record<string, TaskState> {
	const index = changeIndex(
		folders.filter((folder) => !folder.archived).map(({ name }) => name),
		folders.filter((folder) => folder.archived).map(({ name }) => name),
	);
	const byName = new Map(folders.map((folder) => [folder.name, folder]));
	const exceptions = new Map<string, string>();
	const openListed = new Set<string>();
	for (const row of plan?.openWork ?? []) {
		if (/^open-work folders$/i.test(String(row.who ?? "").trim())) {
			for (const item of row.folders ?? []) {
				for (const id of item.ids ?? []) {
					openListed.add(id);
					if (!exceptions.has(id) && byName.has(item.name)) exceptions.set(id, item.name);
				}
			}
			continue;
		}
		for (const id of row.ids ?? []) openListed.add(id);
	}
	const tasks = (plan?.milestones ?? []).flatMap((milestone) => milestone.tasks ?? []);
	const rawFolders = new Map<string, string>();
	for (const task of tasks) {
		const match = matchChangeIn(task.id, index);
		if (match !== null) rawFolders.set(task.id, match.name);
	}
	const claimants = new Map<string, string[]>();
	for (const [id, folder] of rawFolders) {
		const list = claimants.get(folder);
		if (list) list.push(id);
		else claimants.set(folder, [id]);
	}
	const beaten = (id: string, folder: string): boolean => {
		const list = claimants.get(folder) ?? [];
		return list.some((other) => other !== id && withinWords(id, other));
	};
	const targets: NameTarget[] = [];
	const seenTargets = new Set<string>();
	const addTarget = (raw: string): void => {
		const key = foldedId(raw);
		if (key === "" || seenTargets.has(key)) return;
		seenTargets.add(key);
		targets.push({ key });
	};
	for (const task of tasks) addTarget(task.id);
	for (const folder of rawFolders.values()) addTarget(folder);
	for (const folder of exceptions.values()) addTarget(folder);
	const states: Record<string, TaskState> = {};
	for (const task of tasks) {
		const id = task.id;
		const matched = rawFolders.get(id);
		const fromId = matched !== undefined && !beaten(id, matched) ? byName.get(matched) : undefined;
		const exceptionName = exceptions.get(id);
		const exceptionFolder = exceptionName === undefined ? undefined : byName.get(exceptionName);
		// An explicit open-folder exception wins over an id match (especially an archived folder of the id).
		const resolved =
			exceptionFolder !== undefined && !exceptionFolder.archived
				? exceptionFolder
				: fromId !== undefined
					? fromId
					: exceptionFolder;
		const folderName = resolved?.name ?? null;
		const folderKey = folderName === null ? "" : foldedId(folderName);
		const current = [foldedId(id), folderKey].filter((name) => name !== "");
		const working = worktrees.some((worktree) => worktreeFor(worktree, current, folderKey, targets));
		if (resolved !== undefined) {
			if (resolved.archived) {
				if (resolved.total <= 0) {
					states[id] = { kind: "archived-no-tasks", folder: resolved.name };
				} else {
					const unticked = Math.max(0, resolved.total - resolved.done);
					states[id] =
						unticked > 0
							? { kind: "archived-unticked", folder: resolved.name, unticked }
							: { kind: "done", folder: resolved.name };
				}
			} else {
				states[id] = working
					? { kind: "development", folder: resolved.name }
					: { kind: "open", folder: resolved.name };
			}
		} else if (working) {
			states[id] = { kind: "development", folder: null };
		} else if (openListed.has(id)) {
			states[id] = { kind: "open", folder: null };
		} else {
			states[id] = { kind: "no-folder" };
		}
	}
	return states;
}

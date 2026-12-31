// What the Plan pages and their strips share: PLAN.md's load, the facts derived once, and the page types.

import { Marked } from "marked";
import { useMemo } from "react";
import type { Methods } from "../change-view.tsx";
import type { Archived, Change, Checkout, Project } from "../contract.ts";
import { useLoad } from "../load.ts";
import {
	type ChangeIndex,
	type ChangeMatch,
	changeIndex,
	type Edges,
	type Milestone,
	matchChangeIn,
	openWorkBadges,
	type Plan,
	type PlanProgress,
	type PlanTask,
	parsePlan,
	planCitations,
	planEdges,
	planErrorText,
	planProgress,
	planTaskStates,
	type TaskCount,
	type TaskState,
} from "../plan/index.ts";
import type { SpotValue } from "../spot.ts";

/** Where a plan page went: the same trail navigation the rest of a project's view uses. */
export type Navigate = (spot: SpotValue) => void;

export const lexPlan = (source: string) => {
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

export const NONE: PlanState = { kind: "none" };
export const LOADING: PlanState = { kind: "loading" };
export const OTHER: PlanState = { kind: "other" };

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

export function factsOf(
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

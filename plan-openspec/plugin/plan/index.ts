// PLAN.md and OpenSpec reading helpers: pure, with no I/O and no React, so the page and its tests agree on one shape.
// Markdown blocks (fences, HTML, sections, tables) come from marked through the PlanLexer the caller passes;
// dependencies, Open work, progress, task states and links are split by responsibility beside this file.

export type { PlanLexer, PlanToken } from "./blocks.ts";
export type { Edge, Edges } from "./dependencies.ts";
export { planEdges } from "./dependencies.ts";
export type { WarningPart } from "./ids.ts";
export { idsIn, warningParts } from "./ids.ts";
export type {
	ChangeIndex,
	ChangeIndexEntry,
	ChangeMatch,
	ClassifiedLink,
	ResolveChange,
	ResolvedChange,
} from "./links.ts";
export {
	archiveBase,
	changeIndex,
	citedBy,
	classifyLink,
	dropTrailingLinks,
	linksIn,
	matchChangeIn,
	planCitations,
	resolveLinkPath,
} from "./links.ts";
export type { Counts, MilestoneProgress, PlanProgress, Progress, ProgressMode, TaskCount } from "./open-work.ts";
export { openWorkBadges, planProgress } from "./open-work.ts";
export type { ParsedSpec, SpecRequirement } from "./parse.ts";
export { parsePlan, parseSpec, planErrorText } from "./parse.ts";
export type { FolderState, TaskState, WorktreeState } from "./task-states.ts";
export { planTaskStates } from "./task-states.ts";
export type { FolderItem, Link, Milestone, OpenWorkRow, Plan, PlanTask, PlanWarning, TaskDependency } from "./types.ts";

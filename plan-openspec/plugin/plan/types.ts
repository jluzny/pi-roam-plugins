// Shared data shapes of PLAN.md and its parsed pages.

/** A markdown link in PLAN.md: its text and its href, as written. */
export type Link = { text: string; href: string };

/** One ID named by a task's `Depends on:` field, with the line it was written on (1-based), or null. */
export type TaskDependency = { id: string; line: number | null };

/** One task bullet of a milestone's task block. `line` is its line in PLAN.md (1-based), or null when unknown. */
export type PlanTask = {
	id: string;
	text: string;
	links: Link[];
	line: number | null;
	dependsOn: TaskDependency[];
};

/** One milestone of PLAN.md, with its tasks. */
export type Milestone = { id: string; title: string; purpose: string; links: Link[]; tasks: PlanTask[] };

/** The ids and the change folder one `;` segment of an Open work cell pairs. */
export type FolderItem = { ids: string[]; name: string };

/** One row of PLAN.md's Open work table. */
export type OpenWorkRow = {
	who: string;
	text: string;
	ids: string[];
	links: Link[];
	folders: FolderItem[];
};

/** One problem PLAN.md has, with its line (1-based) when it has one. */
export type PlanWarning = { line: number | null; reason: string };

/** PLAN.md as `parsePlan` reads it and the warnings it carries. */
export type Plan = {
	milestones: Milestone[];
	states: Record<string, string>;
	statusText: Record<string, string>;
	openWork: OpenWorkRow[];
	sections: string[];
	warnings: PlanWarning[];
};

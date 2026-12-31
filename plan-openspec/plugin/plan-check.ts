// plan-check: the Plan view's one parser and its warnings, from a terminal. Read-only, no network; marked.esm.js sits
// beside it (marked 18.3.0, the same version Pi Roam ships), so plain Node runs it without installed packages.
// Run as `plan-check [--json] <PLAN.md>`: exit 0 clean, 1 problems, 2 usage or an unreadable file.

import { readFileSync } from "node:fs";
import { Marked } from "./marked.esm.js";
import { type Plan, type PlanLexer, parsePlan, planEdges, planErrorText } from "./plan/index.ts";

/** Marked's block tokens, from the marked.esm.js copied beside plan-check. */
const lexPlan: PlanLexer = (source) => {
	const marked = new Marked();
	const lexer = new marked.Lexer();
	return lexer.blockTokens(source);
};

/** Where the command writes: stdout and stderr, replaceable in tests. */
export type PlanCheckIo = { out: (text: string) => void; err: (text: string) => void };

/** The one line of usage printed on a wrong command line. */
export const USAGE = "usage: plan-check [--json] <PLAN.md>";

/** One dependency edge in the JSON output. */
export type JsonEdge = { from: string; to: string; evidence: string; line: number | null };

/** The machine-readable summary of a plan: milestones, tasks, dependencies and warnings. */
export type PlanCheckJson = {
	milestones: { id: string; title: string; tasks: string[] }[];
	tasks: { id: string; milestone: string; line: number | null; text: string; dependsOn: string[] }[];
	dependencies: { waits: JsonEdge[]; replaces: JsonEdge[]; shipsWith: JsonEdge[] };
	warnings: { line: number | null; reason: string }[];
};

function edgeJson(edge: { from: string; to: string; evidence: string; line: number | null }): JsonEdge {
	return { from: edge.from, to: edge.to, evidence: edge.evidence, line: edge.line };
}

/** The plan as stable JSON: same shape for before and after a plan edit. */
export function planCheckJson(plan: Plan): PlanCheckJson {
	const milestones = plan.milestones.map((milestone) => ({
		id: milestone.id,
		title: milestone.title,
		tasks: milestone.tasks.map((task) => task.id),
	}));
	const tasks = plan.milestones.flatMap((milestone) =>
		milestone.tasks.map((task) => ({
			id: task.id,
			milestone: milestone.id,
			line: task.line,
			text: task.text,
			dependsOn: (task.dependsOn ?? []).map((dep) => dep.id),
		})),
	);
	const edges = planEdges(plan);
	const byPair = (a: JsonEdge, b: JsonEdge) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to);
	return {
		milestones,
		tasks,
		dependencies: {
			waits: edges.waits.map(edgeJson).sort(byPair),
			replaces: edges.replaces.map(edgeJson).sort(byPair),
			shipsWith: edges.shipsWith.map(edgeJson).sort(byPair),
		},
		warnings: plan.warnings.map((warning) => ({ line: warning.line, reason: warning.reason })),
	};
}

function plural(count: number, one: string, many: string): string {
	return `${count} ${count === 1 ? one : many}`;
}

/** The short summary line: milestones, tasks and dependency edges. */
export function summaryLine(plan: Plan): string {
	const tasks = plan.milestones.reduce((count, milestone) => count + milestone.tasks.length, 0);
	const edges = planEdges(plan);
	const dependencies = edges.waits.length + edges.replaces.length + edges.shipsWith.length;
	return `${plural(plan.milestones.length, "milestone", "milestones")}, ${plural(tasks, "task", "tasks")}, ${plural(dependencies, "dependency", "dependencies")}`;
}

/**
 * Runs the command. `argv` is what follows `plan-check`. Returns the exit code: 0 clean, 1 the plan has problems, 2
 * usage or unreadable file.
 */
export function runCli(argv: readonly string[], io?: PlanCheckIo): number {
	const out = io?.out ?? ((text: string) => process.stdout.write(text));
	const err = io?.err ?? ((text: string) => process.stderr.write(text));
	let json = false;
	const files: string[] = [];
	for (const arg of argv) {
		if (arg === "--json") json = true;
		else if (arg === "--help" || arg === "-h") {
			out(`${USAGE}\n`);
			return 0;
		} else if (arg.startsWith("-")) {
			err(`plan-check: unknown option ${arg}\n${USAGE}\n`);
			return 2;
		} else files.push(arg);
	}
	if (files.length !== 1) {
		err(`plan-check: needs one PLAN.md\n${USAGE}\n`);
		return 2;
	}
	const path = files[0] ?? "";
	let text: string;
	try {
		text = readFileSync(path, "utf8");
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		err(`plan-check: cannot read ${path}: ${reason}\n`);
		return 2;
	}
	let plan: Plan;
	try {
		plan = parsePlan(text, lexPlan);
	} catch (error) {
		err(`plan-check: cannot read ${path}: ${planErrorText(error)}\n`);
		return 2;
	}
	const warnings = plan.warnings;
	if (json) {
		out(`${JSON.stringify(planCheckJson(plan), null, 2)}\n`);
	} else {
		for (const warning of warnings) {
			out(warning.line === null ? `${path}: ${warning.reason}\n` : `${path}:${warning.line}: ${warning.reason}\n`);
		}
		out(`${summaryLine(plan)}\n`);
	}
	return warnings.length > 0 ? 1 : 0;
}

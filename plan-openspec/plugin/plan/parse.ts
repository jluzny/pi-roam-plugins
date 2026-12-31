// PLAN.md and spec.md parsing: sections, milestones, tasks, Status, Open work, sections and the spec requirements.
// Part of plan/: pure, with no I/O and no React.

import { dependencyWarnings, parseTaskLines } from "./dependencies.ts";
import { type MarkedClass, type PlanToken, planTokens } from "./grammar.ts";
import { idsIn, looksLikeTaskId, TASK_ID } from "./ids.ts";
import { linksIn } from "./links.ts";
import { itemFolders } from "./open-work.ts";
import type { Milestone, OpenWorkRow, Plan, PlanWarning } from "./types.ts";

const OPEN_COMMENT = "HTML comment is never closed; lines below it are read";

export const H2 = /^##\s+(.+?)\s*$/;

/** A readable message when marked cannot read the plan (for very deep nesting, its RangeError is not a stack trace). */
export function planErrorText(error: unknown): string {
	const message = error instanceof Error ? error.message : String(error);
	if (/call stack|stack size/i.test(message)) return "PLAN.md is nested too deeply to read";
	return `PLAN.md could not be read: ${message}`;
}

/**
 * The short label a milestone's pill and bar read: `Done`, `Open` or `Not started`, or a very short one-word custom
 * state such as `Blocked`. Anything else is not a pill and stays only on the milestone's page.
 */
export function stateLabel(value: string | null | undefined): string {
	const text = String(value ?? "").trim();
	if (/^not started\b/i.test(text)) return "Not started";
	if (/^done\b/i.test(text)) return "Done";
	if (/^open\b/i.test(text)) return "Open";
	const word = text.replace(/\.$/, "");
	return /^[A-Za-z0-9][A-Za-z0-9-]{0,11}$/.test(word) ? word : "";
}

/** One token and the 1-based line it starts on. */
type At = { readonly token: PlanToken; readonly line: number };

/** The tokens with their lines: the stream is flat and whole, so a token starts where the raw before it ends. */
function placed(tokens: readonly PlanToken[]): At[] {
	let line = 1;
	return tokens.map((token) => {
		const at = { token, line };
		line += token.raw.split("\n").length - 1;
		return at;
	});
}

/** The first `## <name>` section's tokens, or null; an indented heading is not a section. */
function sectionsOf(all: readonly At[]): { name: string; body: At[] }[] {
	const sections: { name: string; body: At[] }[] = [];
	for (const at of all) {
		const { token } = at;
		if (token.type === "heading" && token.depth === 2 && /^##\s+/.test(token.raw)) {
			sections.push({ name: token.text, body: [] });
		} else sections.at(-1)?.body.push(at);
	}
	return sections;
}

/** Why a bullet that looks like a milestone isn't one, or null when it doesn't look like one. */
function milestoneProblem(token: PlanToken): string | null {
	if (token.type === "paragraph") {
		return /^- [A-Z][A-Z0-9]* — /.test(token.raw)
			? "milestone line needs its id and title in bold: - **ID — Title.**"
			: null;
	}
	if (token.type !== "planBullet") return null;
	const { bold } = token;
	if (!bold.includes("—") && !/\s-\s/.test(bold)) return null;
	if (token.indented) return "milestone bullet is indented; milestones start at the first column";
	if (!bold.includes("—")) {
		return "milestone line needs an em dash (—) with one space on each side: - **ID — Title.**";
	}
	if (!bold.includes(" — ")) return "milestone line needs one space on each side of its em dash: - **ID — Title.**";
	if (!/^[A-Z][A-Z0-9]* — /.test(bold)) return "milestone id must be capital letters and digits: - **ID — Title.**";
	if (!/\.$/.test(bold)) return "milestone line's period goes inside the bold: - **ID — Title.**";
	return "milestone line isn't in the form - **ID — Title.**";
}

/** PLAN.md as the Plan pages read it: milestones with their tasks, Status, Open work, and the section names present. */
export function parsePlan(text: string | null | undefined, Marked: MarkedClass): Plan {
	const source = String(text ?? "")
		.replace(/^\uFEFF/, "")
		.replace(/\r\n?/g, "\n");
	const warnings: PlanWarning[] = [];
	const warned = new Set<number>();
	const warn = (line: number, reason: string): void => {
		warnings.push({ line, reason });
		warned.add(line);
	};
	const all = placed(planTokens(source, Marked));
	for (const { token, line } of all) {
		if (token.type === "planMarkup" && token.open) warn(line, OPEN_COMMENT);
		if (token.type === "planFence" && !token.closed) {
			warn(line, "code fence is never closed; lines inside it are ignored");
		}
		if (token.type !== "planBullet") continue;
		for (const more of token.more) if (more.markup === "open") warn(line + more.at, OPEN_COMMENT);
	}
	const sections = sectionsOf(all);
	const section = (name: string): At[] | null => sections.find((one) => one.name === name)?.body ?? null;
	const milestones: Milestone[] = [];
	const byId = new Map<string, Milestone>();

	const plan = section("Milestones");
	for (const { token, line } of plan ?? []) {
		if (token.type === "planMilestone") {
			const { id, title, purpose } = token;
			const milestone: Milestone = { id, title, purpose, links: linksIn(purpose), tasks: [] };
			milestones.push(milestone);
			byId.set(id, milestone);
			continue;
		}
		const problem = milestoneProblem(token);
		if (problem !== null) warn(line, problem);
	}

	// `**P3 tasks**` and `**OSRS slices**` own the bullets below them until the next one; `gone`: it named no milestone.
	let block: Milestone | null = null;
	let gone = false;
	const firstLine = new Map<string, number>();
	const stray = (line: number): void => {
		if (block !== null) warn(line, "indented line follows no task (a blank line or prose ends a task)");
	};
	for (const { token, line } of plan ?? []) {
		if (token.type === "planTasks") {
			block = token.valid ? (byId.get(token.id) ?? null) : null;
			gone = block === null;
			if (!token.valid) warn(line, "task block heading reads **ID tasks** or **ID slices**");
			else if (gone) warn(line, `task block **${token.id} tasks** names no milestone; its bullets are skipped`);
		} else if (token.type === "planBullet") {
			const { bold } = token;
			const isTask = !token.indented && !warned.has(line) && TASK_ID.test(bold);
			if (isTask && block !== null) {
				const more = token.more
					.filter((one) => one.markup === "")
					.map((one) => ({ text: one.text, line: line + one.at }));
				const { text, depends, notes } = parseTaskLines([{ text: token.rest, line }, ...more]);
				block.tasks.push({ id: bold, text, links: linksIn(text), line, dependsOn: depends });
				warnings.push(...notes);
				const first = firstLine.get(bold);
				if (first === undefined) firstLine.set(bold, line);
				else warnings.push({ line, reason: `duplicate task id ${bold} (first on line ${first})` });
				continue;
			}
			if (!warned.has(line)) {
				if (token.indented) {
					if (looksLikeTaskId(bold)) {
						warn(line, `task bullet ${bold} is indented; task bullets start at the first column`);
					}
				} else if (!isTask) {
					if (/[0-9-]/.test(bold)) {
						warn(line, `task bullet has an invalid id (letters, digits, . and - only): ${bold}`);
					}
				} else if (!gone && looksLikeTaskId(bold)) {
					warn(line, `task bullet ${bold} is outside a **M tasks** block`);
				}
			}
			for (const more of token.more) if (more.markup === "") stray(line + more.at);
		} else if (token.type === "paragraph" || token.type === "table" || token.type === "heading") {
			token.raw.split("\n").forEach((text, at) => {
				if (/^\s+\S/.test(text)) stray(line + at);
			});
		}
	}

	const declared = milestones.map((milestone) => milestone.id).sort((a, b) => b.length - a.length);
	const parsedIds = new Set(milestones.flatMap((milestone) => milestone.tasks.map((task) => task.id)));
	const outsideLooksTask = (bold: string): boolean =>
		looksLikeTaskId(bold) && (parsedIds.has(bold) || declared.some((id) => bold === id || bold.startsWith(`${id}-`)));
	// Task-like bullets outside `## Milestones` are plan content the reader leaves out.
	if (plan !== null) {
		const inside = new Set(plan);
		for (const at of all) {
			const { token, line } = at;
			if (token.type !== "planBullet" || token.indented || !token.spaced) continue;
			if (inside.has(at) || warned.has(line) || !outsideLooksTask(token.bold)) continue;
			warn(line, `task bullet ${token.bold} is outside ## Milestones`);
		}
	}

	// A task whose id names another declared milestone sits in the wrong block.
	for (const milestone of milestones) {
		for (const task of milestone.tasks) {
			const other = declared.find((id) => id !== milestone.id && task.id.startsWith(`${id}-`));
			if (other !== undefined) {
				warnings.push({
					line: task.line,
					reason: `task ${task.id} is in the ${milestone.id} block, but its id starts with ${other}`,
				});
			}
		}
	}

	/** The rows of a table section; its missing `|---|` rule warns. */
	const table = (name: string): TableRow[] => {
		const { rows, missingRuleAt } = tableRows(section(name) ?? []);
		if (missingRuleAt !== null) {
			warnings.push({ line: missingRuleAt, reason: `${name} table has no |---| rule under its header` });
		}
		return rows;
	};
	const states: Record<string, string> = {};
	// The Status cell as PLAN.md writes it (`Done 2026-11-20: the setup ran …`), for the milestone page; `states` stays
	// the one normalized state word the pills and bars compare.
	const statusText: Record<string, string> = {};
	for (const { cells, line } of table("Status")) {
		const [id = "", state = ""] = cells;
		if (cells.length < 2) {
			warnings.push({ line, reason: "Status row needs a milestone id and a state" });
		} else if (!/^[A-Z][A-Z0-9]*$/.test(id)) {
			warnings.push({ line, reason: `Status row's first cell isn't a milestone id: ${id}` });
		} else {
			const label = stateLabel(state);
			if (state !== "" && label === "") {
				warnings.push({ line, reason: "Status state should start with Done, Open or Not started" });
			}
			if (label !== "") states[id] = label;
			statusText[id] = state;
		}
	}

	const openWork: OpenWorkRow[] = [];
	for (const { cells, line } of table("Open work")) {
		const [who = "", ...items] = cells;
		if (who === "") continue;
		if (items.length === 0) {
			warnings.push({ line, reason: "Open work row needs a next-step cell and an items cell" });
			continue;
		}
		const text = items.join(" | ");
		openWork.push({ who, text, ids: idsIn(text), links: linksIn(text), folders: itemFolders(text) });
	}

	const names = sections.map((one) => one.name);
	const read: Plan = { milestones, states, statusText, openWork, sections: names, warnings: [] };
	const last = Number.MAX_SAFE_INTEGER;
	read.warnings = [...warnings, ...dependencyWarnings(read)].sort((a, b) => (a.line ?? last) - (b.line ?? last));
	return read;
}

/** One data row of a pipe table, with the 1-based line it sits on. */
type TableRow = { cells: string[]; line: number };

/** The cells of a `|` line as written (marked pads a short row and drops extra cells); `\\|` stays in its cell. */
function cellsOf(line: string): string[] {
	const cells = [""];
	for (const [part] of line.trim().matchAll(/\\.|\||[^\\|]+|\\$/g)) {
		if (part === "|") cells.push("");
		else cells[cells.length - 1] += part === "\\|" ? "|" : part;
	}
	cells.shift();
	if (cells.length > 1 && cells.at(-1) === "") cells.pop();
	return cells.map((cell) => cell.trim());
}

/**
 * The data rows of a section's pipe tables. marked's table tokens drop their header and rule; a run of `|` lines marked
 * took as no table keeps its rows (all but the one above a rule), and `missingRuleAt` is the first run without a rule.
 */
function tableRows(section: readonly At[]): { rows: TableRow[]; missingRuleAt: number | null } {
	const rows: TableRow[] = [];
	let missingRuleAt: number | null = null;
	let run: TableRow[] = [];
	let runStart: number | null = null;
	let ruled = false;
	const flush = (): void => {
		if (!ruled) missingRuleAt ??= runStart;
		rows.push(...run);
		run = [];
		runStart = null;
		ruled = false;
	};
	for (const { token, line } of section) {
		if (token.type !== "paragraph") flush();
		if (token.type !== "paragraph" && token.type !== "table") continue;
		const lines = token.raw.split("\n");
		let inTable = token.type === "table";
		lines.forEach((text, at) => {
			const piped = text.trimStart().startsWith("|");
			if (inTable && piped) {
				if (at > 1) rows.push({ cells: cellsOf(text), line: line + at });
				return;
			}
			inTable = false;
			if (!piped) {
				if (at < lines.length - 1 || text !== "") flush();
				return;
			}
			runStart ??= line + at;
			const cells = cellsOf(text);
			if (cells.every((cell) => /^:?-{2,}:?$/.test(cell))) {
				ruled = true;
				run.pop();
			} else run.push({ cells, line: line + at });
		});
	}
	flush();
	return { rows, missingRuleAt };
}

/** One requirement a main spec states. */
export type SpecRequirement = { title: string; body: string };

/** A main spec's purpose, what it owns, and its requirements, as `parseSpec` reads it. */
export type ParsedSpec = { purpose: string; owns: string; requirements: SpecRequirement[] };

/** The end of the paragraph starting at `at`: a blank line or the next heading ends it. */
export function paragraphEnd(lines: readonly string[], at: number): number {
	let end = at + 1;
	while (end < lines.length) {
		const line = lines[end] ?? "";
		if (/^\s*$/.test(line) || /^#{1,6}\s/.test(line)) break;
		end++;
	}
	return end;
}

/** The `Owns:` paragraph starting at `at`, without its label. */
export function ownsIn(lines: readonly string[], at: number): string {
	return lines
		.slice(at, paragraphEnd(lines, at))
		.join("\n")
		.replace(/^Owns:\s*/, "")
		.trim();
}

/** A capability's `spec.md`: its Purpose text, its `Owns:` line and each `### Requirement:` block. */
export function parseSpec(md: string | null | undefined): ParsedSpec {
	const lines = String(md ?? "").split(/\r?\n/);
	let purposeLines: string[] = [];
	const purposeAt = lines.findIndex((line) => /^##\s+Purpose\s*$/i.test(line));
	if (purposeAt >= 0) {
		for (let i = purposeAt + 1; i < lines.length; i++) {
			if (H2.test(lines[i] ?? "")) break;
			purposeLines.push(lines[i] ?? "");
		}
	}

	let owns = "";
	const ownsAt = purposeLines.findIndex((line) => /^Owns:\s*/.test(line));
	if (ownsAt >= 0) {
		const end = paragraphEnd(purposeLines, ownsAt);
		owns = ownsIn(purposeLines, ownsAt);
		purposeLines = [...purposeLines.slice(0, ownsAt), ...purposeLines.slice(end)];
	}
	if (!owns) {
		const at = lines.findIndex((line) => /^Owns:\s*/.test(line));
		if (at >= 0) owns = ownsIn(lines, at);
	}
	const purpose = purposeLines.join("\n").trim();

	const requirements: SpecRequirement[] = [];
	for (let i = 0; i < lines.length; i++) {
		const heading = /^###\s+Requirement:\s*(.+?)\s*$/.exec(lines[i] ?? "");
		if (!heading) continue;
		const body: string[] = [];
		let j = i + 1;
		for (; j < lines.length && !/^#{2,3}\s+/.test(lines[j] ?? ""); j++) body.push(lines[j] ?? "");
		requirements.push({ title: heading[1] ?? "", body: body.join("\n").trim() });
		i = j - 1;
	}

	return { purpose, owns, requirements };
}

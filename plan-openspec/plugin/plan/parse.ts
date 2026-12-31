// PLAN.md and spec.md parsing: sections, milestones, tasks, Status, Open work, sections and the spec requirements.
// Part of plan/: pure, with no I/O and no React.

import {
	fenceClosed,
	fenceOpening,
	type PlanLexer,
	prepareBlocks,
	sectionAt,
	sectionHeadings,
	tableRowsAt,
} from "./blocks.ts";
import { dependencyWarnings, parseTaskLines, type TaskLineText } from "./dependencies.ts";
import { idsIn, looksLikeTaskId, TASK_ID } from "./ids.ts";
import { linksIn } from "./links.ts";
import { itemFolders } from "./open-work.ts";
import type { Milestone, OpenWorkRow, Plan, PlanTask, PlanWarning } from "./types.ts";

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

/** PLAN.md as the Plan pages read it: milestones with their tasks, Status, Open work, and the section names present. */
export function parsePlan(text: string | null | undefined, lex: PlanLexer): Plan {
	const source = String(text ?? "")
		.replace(/^\uFEFF/, "")
		.replace(/\r\n?/g, "\n");
	const warnings: PlanWarning[] = [];
	const warnedLines = new Set<number>();
	const skipped = new Set<number>();
	const prepared = prepareBlocks(source, lex, warnings, warnedLines, skipped);
	const lines = prepared.lines;
	for (const span of [...prepared.top, ...prepared.nested]) {
		if (span.token.type !== "code") continue;
		const opening = fenceOpening(span.token.raw);
		if (opening === null) continue;
		for (let at = span.startLine; at <= span.endLine && at < lines.length; at++) lines[at] = "";
		if (!fenceClosed(span.token.raw, opening)) {
			const line = span.startLine + 1;
			if (!warnedLines.has(line)) {
				warnings.push({ line, reason: "code fence is never closed; lines inside it are ignored" });
				warnedLines.add(line);
			}
		}
	}
	const spans = prepared.top;
	const headings = sectionHeadings(spans);
	const sections = headings.map((heading) => heading.name);
	const milestones: Milestone[] = [];
	const byId = new Map<string, Milestone>();

	const milestoneSection = sectionAt(lines, headings, "Milestones");
	const milestoneBody = milestoneSection?.body ?? null;
	const milestoneFirst = milestoneSection?.first ?? 0;
	if (milestoneBody) {
		for (let at = 0; at < milestoneBody.length; at++) {
			if (skipped.has(milestoneFirst + at)) continue;
			const line = milestoneBody[at] ?? "";
			const lineNo = milestoneFirst + at + 1;
			const match = /^- \*\*([A-Z0-9]+) — (.+?)\.\*\*\s*(.*)$/.exec(line);
			if (match) {
				const milestone: Milestone = {
					id: match[1] ?? "",
					title: (match[2] ?? "").trim(),
					purpose: (match[3] ?? "").trim(),
					links: linksIn(match[3]),
					tasks: [],
				};
				milestones.push(milestone);
				byId.set(milestone.id, milestone);
				continue;
			}
			// A line that looks like a milestone bullet but doesn't parse is reported, never silently dropped.
			const indented = /^\s+- \*\*/.test(line) ? line.trim() : null;
			const checking = /^- \*\*/.test(line) ? line : indented !== null && /^- \*\*/.test(indented) ? indented : null;
			if (checking !== null) {
				const bold = /^- \*\*([^*\n]+)\*\*/.exec(checking)?.[1]?.trim() ?? "";
				if (bold.includes("—") || /\s-\s/.test(bold)) {
					let reason = "milestone line isn't in the form - **ID — Title.**";
					if (indented !== null) {
						reason = "milestone bullet is indented; milestones start at the first column";
					} else if (!bold.includes("—")) {
						reason = "milestone line needs an em dash (—) with one space on each side: - **ID — Title.**";
					} else if (!bold.includes(" — ")) {
						reason = "milestone line needs one space on each side of its em dash: - **ID — Title.**";
					} else if (!/^[A-Z][A-Z0-9]* — /.test(bold)) {
						reason = "milestone id must be capital letters and digits: - **ID — Title.**";
					} else if (!/\.$/.test(bold)) {
						reason = "milestone line's period goes inside the bold: - **ID — Title.**";
					}
					warnings.push({ line: lineNo, reason });
					warnedLines.add(lineNo);
				}
			} else if (/^- [A-Z][A-Z0-9]* — /.test(line)) {
				warnings.push({
					line: lineNo,
					reason: "milestone line needs its id and title in bold: - **ID — Title.**",
				});
				warnedLines.add(lineNo);
			}
		}

		// Task blocks: `**P3 tasks**` and `**OSRS slices**` own the bullets below them until the next block heading; any
		// milestone id works. An indented line continues the task above it.
		let block: Milestone | null = null;
		let blockGone = false;
		let pending: { id: string; line: number | null; entries: TaskLineText[] } | null = null;
		const seenTasks = new Map<string, number | null>();
		const finish = (): void => {
			if (pending === null) return;
			const parsed = parseTaskLines(pending.entries);
			const task: PlanTask = {
				id: pending.id,
				text: parsed.text,
				links: linksIn(parsed.text),
				line: pending.line,
				dependsOn: parsed.depends,
			};
			if (block !== null) block.tasks.push(task);
			warnings.push(...parsed.notes);
			if (seenTasks.has(pending.id)) {
				const first = seenTasks.get(pending.id) ?? null;
				warnings.push({
					line: pending.line,
					reason:
						first === null
							? `duplicate task id ${pending.id}`
							: `duplicate task id ${pending.id} (first on line ${first})`,
				});
			} else {
				seenTasks.set(pending.id, pending.line);
			}
			pending = null;
		};
		for (let at = 0; at < milestoneBody.length; at++) {
			if (skipped.has(milestoneFirst + at)) continue;
			const line = milestoneBody[at] ?? "";
			const lineNo = milestoneFirst + at + 1;
			const heading = /^\s*\*\*([^\s*]+)\s+(?:tasks|slices)\*\*/.exec(line);
			if (heading) {
				finish();
				const name = heading[1] ?? "";
				const found = byId.get(name) ?? null;
				if (found === null) {
					warnings.push({
						line: lineNo,
						reason: `task block **${name} tasks** names no milestone; its bullets are skipped`,
					});
					warnedLines.add(lineNo);
				}
				block = found;
				blockGone = found === null;
				continue;
			}
			if (/^\s*\*\*([^\s*]+)\s+(?:tasks?|slices?)\*\*/i.test(line)) {
				finish();
				warnings.push({ line: lineNo, reason: "task block heading reads **ID tasks** or **ID slices**" });
				warnedLines.add(lineNo);
				block = null;
				blockGone = true;
				continue;
			}
			if (/^\s*$/.test(line)) {
				finish();
				continue;
			}
			if (/^- \*\*([A-Z0-9]+) — (.+?)\.\*\*\s*(.*)$/.test(line)) {
				finish();
				continue;
			}
			if (/^\s+- \*\*/.test(line)) {
				finish();
				if (!warnedLines.has(lineNo)) {
					const trimmed = line.trim();
					const bold = /^- \*\*([^*\n]+)\*\*/.exec(trimmed)?.[1]?.trim() ?? "";
					if (looksLikeTaskId(bold)) {
						warnings.push({
							line: lineNo,
							reason: `task bullet ${bold} is indented; task bullets start at the first column`,
						});
						warnedLines.add(lineNo);
					}
				}
				continue;
			}
			const bullet = /^- \*\*([^*\n]+)\*\*\s*(.*)$/.exec(line);
			if (bullet) {
				finish();
				const bold = (bullet[1] ?? "").trim();
				if (!warnedLines.has(lineNo)) {
					if (!TASK_ID.test(bold)) {
						if (/[0-9-]/.test(bold)) {
							warnings.push({
								line: lineNo,
								reason: `task bullet has an invalid id (letters, digits, . and - only): ${bold}`,
							});
						}
						warnedLines.add(lineNo);
						continue;
					}
					if (block === null) {
						if (!blockGone && looksLikeTaskId(bold)) {
							warnings.push({
								line: lineNo,
								reason: `task bullet ${bold} is outside a **M tasks** block`,
							});
							warnedLines.add(lineNo);
						}
						continue;
					}
				}
				if (block === null || warnedLines.has(lineNo)) continue;
				pending = {
					id: bold,
					line: lineNo,
					entries: [{ text: (bullet[2] ?? "").trim(), line: lineNo }],
				};
				continue;
			}
			if (/^\s+\S/.test(line)) {
				if (pending !== null) {
					pending.entries.push({ text: line.trim(), line: lineNo });
					continue;
				}
				if (block !== null) {
					warnings.push({
						line: lineNo,
						reason: "indented line follows no task (a blank line or prose ends a task)",
					});
					warnedLines.add(lineNo);
				}
				continue;
			}
			finish();
		}
		finish();
	}

	const declared = milestones.map((milestone) => milestone.id).sort((a, b) => b.length - a.length);
	const parsedIds = new Set(milestones.flatMap((milestone) => milestone.tasks.map((task) => task.id)));
	const outsideLooksTask = (bold: string): boolean =>
		looksLikeTaskId(bold) && (parsedIds.has(bold) || declared.some((id) => bold === id || bold.startsWith(`${id}-`)));
	// Task-like bullets outside `## Milestones` are plan content the reader leaves out.
	if (milestoneBody) {
		const inSection = new Set<number>();
		for (let at = 0; at < milestoneBody.length; at++) inSection.add(milestoneFirst + at + 1);
		for (let i = 0; i < lines.length; i++) {
			const lineNo = i + 1;
			if (skipped.has(i) || inSection.has(lineNo) || warnedLines.has(lineNo)) continue;
			const bold = /^- \*\*([^*\n]+)\*\*(?:\s|$)/.exec(lines[i] ?? "")?.[1]?.trim() ?? "";
			if (outsideLooksTask(bold)) {
				warnings.push({ line: lineNo, reason: `task bullet ${bold} is outside ## Milestones` });
				warnedLines.add(lineNo);
			}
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

	const states: Record<string, string> = {};
	// The Status cell as PLAN.md writes it (`Done 2026-11-20: the setup ran …`), for the milestone page; `states` stays
	// the one normalized state word the pills and bars compare.
	const statusText: Record<string, string> = {};
	const statusSection = sectionAt(lines, headings, "Status");
	if (statusSection) {
		const { rows, missingRuleAt } = tableRowsAt(statusSection, spans);
		if (missingRuleAt !== null) {
			warnings.push({ line: missingRuleAt, reason: "Status table has no |---| rule under its header" });
		}
		for (const row of rows) {
			const cells = row.cells;
			if (cells.length < 2) {
				warnings.push({ line: row.line, reason: "Status row needs a milestone id and a state" });
				continue;
			}
			const id = cells[0] ?? "";
			if (!/^[A-Z][A-Z0-9]*$/.test(id)) {
				warnings.push({ line: row.line, reason: `Status row's first cell isn't a milestone id: ${id}` });
				continue;
			}
			const text = String(cells[1] ?? "").trim();
			const label = stateLabel(text);
			if (text !== "" && label === "") {
				warnings.push({ line: row.line, reason: "Status state should start with Done, Open or Not started" });
			}
			if (label !== "") states[id] = label;
			statusText[id] = text;
		}
	}

	const openWork: OpenWorkRow[] = [];
	const openSection = sectionAt(lines, headings, "Open work");
	if (openSection) {
		const { rows, missingRuleAt } = tableRowsAt(openSection, spans);
		if (missingRuleAt !== null) {
			warnings.push({ line: missingRuleAt, reason: "Open work table has no |---| rule under its header" });
		}
		for (const row of rows) {
			const cells = row.cells;
			if (cells.length < 2) {
				if ((cells[0] ?? "") !== "") {
					warnings.push({ line: row.line, reason: "Open work row needs a next-step cell and an items cell" });
				}
				continue;
			}
			const who = cells[0] ?? "";
			if (!who) continue;
			const text = cells.slice(1).join(" | ");
			openWork.push({ who, text, ids: idsIn(text), links: linksIn(text), folders: itemFolders(text) });
		}
	}

	const plan: Plan = { milestones, states, statusText, openWork, sections, warnings: [] };
	const last = Number.MAX_SAFE_INTEGER;
	plan.warnings = [...warnings, ...dependencyWarnings(plan)].sort((a, b) => (a.line ?? last) - (b.line ?? last));
	return plan;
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

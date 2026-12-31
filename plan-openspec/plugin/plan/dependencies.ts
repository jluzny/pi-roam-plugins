// Explicit dependencies in PLAN.md: Depends on fields, task-line phrases, Open work notes and their warnings.

import { expandId, ID_IN_TEXT, idAtStart, idsIn } from "./ids.ts";
import type { Plan, PlanTask, PlanWarning, TaskDependency } from "./types.ts";

/** A field's id token: the shared id pattern, read without a backtracking regex. */
export const FIELD_ID = /^[A-Za-z0-9][A-Za-z0-9.-]*/;
export const DEPENDS_WORD = /\bdepends on\b/gi;

/** One line of a task as written: its text and its line in PLAN.md (1-based), or null. */
export type TaskLineText = { text: string; line: number | null };

/** A field's id token at `at`, wrapped in bold, emphasis or backticks when so written. */
export function readFieldId(raw: string, at: number): { id: string; next: number; terminator: boolean } | null {
	let pos = at;
	let close: string | null = null;
	if (raw.startsWith("**", pos)) {
		close = "**";
		pos += 2;
	} else if (raw.startsWith("__", pos)) {
		close = "__";
		pos += 2;
	} else if (raw[pos] === "`") {
		close = "`";
		pos += 1;
	}
	const token = FIELD_ID.exec(raw.slice(pos));
	if (!token) return null;
	const rawId = token[0];
	let after = pos + rawId.length;
	if (close !== null) {
		if (!raw.startsWith(close, after)) return null;
		after += close.length;
	}
	const id = rawId.replace(/[.-]+$/, "");
	if (id === "" || !/^[A-Z0-9]/.test(id) || !/[0-9-]/.test(id)) return null;
	let terminator = rawId.slice(id.length).includes(".");
	let next = after;
	if (close !== null && raw[next] === ".") {
		terminator = true;
		next += 1;
	}
	return { id, next, terminator };
}

/** The next `Depends on:` label in `raw`, and whether it sits at a field position (line start or sentence end). */
export function findDependsField(
	raw: string,
	from: number,
): { start: number; afterColon: number; allowed: boolean } | null {
	DEPENDS_WORD.lastIndex = from;
	let match = DEPENDS_WORD.exec(raw);
	while (match !== null) {
		let pos = match.index + match[0].length;
		while (raw[pos] === "*" || raw[pos] === "_") pos++;
		if (raw[pos] !== ":") {
			match = DEPENDS_WORD.exec(raw);
			continue;
		}
		pos++;
		while (raw[pos] === "*" || raw[pos] === "_") pos++;
		if (pos < raw.length && !/\s/.test(raw[pos] ?? "")) {
			match = DEPENDS_WORD.exec(raw);
			continue;
		}
		let start = match.index;
		while (start > 0 && (raw[start - 1] === "*" || raw[start - 1] === "_")) start--;
		const prevNl = start > 0 ? raw.lastIndexOf("\n", start - 1) : -1;
		const before = raw.slice(prevNl + 1, start).trimEnd();
		const allowed = before === "" || /[.!?;:]$/.test(before);
		let removeStart = start;
		if (allowed) {
			while (removeStart > prevNl + 1 && /[ \t]/.test(raw[removeStart - 1] ?? "")) removeStart--;
		}
		return { start: removeStart, afterColon: pos, allowed };
	}
	return null;
}

/**
 * A task's lines joined and read: its text without any `Depends on:` fields, the ids those fields name (ranges expanded
 * as in Open work) with the line each was written on, and malformed fields that name no id as warnings. Fields may wrap
 * over a continuation line after the colon or a separator; ids may be bold, emphasized or backticked.
 */
export function parseTaskLines(entries: readonly TaskLineText[]): {
	text: string;
	depends: TaskDependency[];
	notes: PlanWarning[];
} {
	if (entries.length === 0) return { text: "", depends: [], notes: [] };
	const raw = entries.map((entry) => entry.text).join("\n");
	const starts: { at: number; line: number | null }[] = [];
	let offset = 0;
	for (const entry of entries) {
		starts.push({ at: offset, line: entry.line });
		offset += entry.text.length + 1;
	}
	const lineAt = (at: number): number | null => {
		let line: number | null = entries[0]?.line ?? null;
		for (const start of starts) {
			if (start.at > at) break;
			line = start.line;
		}
		return line;
	};
	const depends: TaskDependency[] = [];
	const notes: PlanWarning[] = [];
	const spans: { start: number; end: number }[] = [];
	let search = 0;
	for (;;) {
		const label = findDependsField(raw, search);
		if (label === null) break;
		if (!label.allowed) {
			const gap = /^\s+/.exec(raw.slice(label.afterColon))?.[0]?.length ?? 0;
			if (readFieldId(raw, label.afterColon + gap) !== null) {
				notes.push({
					line: lineAt(label.start),
					reason: "Depends on: must start the line or follow a sentence end",
				});
			}
			search = label.afterColon;
			continue;
		}
		let cursor = label.afterColon;
		let first = true;
		let lastEnd = cursor;
		let fieldEnd = -1;
		for (;;) {
			const gap = /^\s+/.exec(raw.slice(cursor))?.[0]?.length ?? 0;
			const at = cursor + gap;
			const id = readFieldId(raw, at);
			if (id === null) {
				if (first) notes.push({ line: lineAt(label.start), reason: "Depends on: names no task id" });
				break;
			}
			for (const one of expandId(id.id)) depends.push({ id: one, line: lineAt(at) });
			first = false;
			lastEnd = id.next;
			if (id.terminator) {
				fieldEnd = id.next;
				break;
			}
			let p = id.next;
			for (;;) {
				while (/\s/.test(raw[p] ?? "")) p++;
				if (raw[p] !== "(") break;
				let depth = 0;
				let close = -1;
				for (let i = p; i < raw.length; i++) {
					const char = raw[i] ?? "";
					if (char === "(") depth++;
					else if (char === ")") {
						depth--;
						if (depth === 0) {
							close = i;
							break;
						}
					}
				}
				if (close < 0) break;
				p = close + 1;
			}
			if (raw[p] === ".") {
				fieldEnd = p + 1;
				break;
			}
			if (raw[p] === "," || raw[p] === ";") {
				const afterSep = p + 1;
				const sepGap = /^\s+/.exec(raw.slice(afterSep))?.[0]?.length ?? 0;
				const nextAt = afterSep + sepGap;
				if (readFieldId(raw, nextAt) !== null) {
					cursor = nextAt;
					continue;
				}
				fieldEnd = lastEnd;
				break;
			}
			if (/^and\b/i.test(raw.slice(p)) && /\s/.test(raw[p + 3] ?? "")) {
				const andGap = /^\s+/.exec(raw.slice(p + 3))?.[0]?.length ?? 0;
				const nextAt = p + 3 + andGap;
				if (readFieldId(raw, nextAt) !== null) {
					cursor = nextAt;
					continue;
				}
				fieldEnd = lastEnd;
				break;
			}
			fieldEnd = lastEnd;
			break;
		}
		if (fieldEnd < 0 || fieldEnd < label.start) {
			search = label.afterColon;
			continue;
		}
		spans.push({ start: label.start, end: fieldEnd });
		search = fieldEnd;
	}
	let rest = raw;
	for (const span of [...spans].sort((a, b) => b.start - a.start)) {
		rest = rest.slice(0, span.start) + rest.slice(span.end);
	}
	const text = rest
		.split("\n")
		.map((line) => line.replace(/\s+/g, " ").trim())
		.filter((line) => line !== "")
		.join(" ");
	return { text, depends, notes };
}

// ---- Explicit dependencies and citations ------------------------------------
// The edges the page may show are the explicit `Depends on:` fields and the phrases a task line (or the Open work table)
// actually states. These helpers keep that extraction conservative and pure so a render never guesses.

/** One explicit dependency or citation edge between two task ids. `line` is the task's line in PLAN.md, or null. */
export type Edge = { from: string; to: string; evidence: string; line: number | null };

/** The three kinds of explicit edges PLAN.md states between tasks. */
export type Edges = { waits: Edge[]; replaces: Edge[]; shipsWith: Edge[] };

export const edgeKey = (from: string, to: string): string => `${from}>${to}`;

/**
 * The explicit waits-for / replaced-by / installs-with links in PLAN.md, limited to task ids that exist in the plan.
 * `after P4-R2`, `needs P3-A19 installed`, `replaced by P4-E1` and `installs with P5-L1` are the whole vocabulary; a
 * generic `after the merge`, `after GO` or `after decision 44` never matches. The Open work table adds its
 * parenthetical form `P4-D2 (P4-D1 data)` and `P4-V2 (needs P3-A19 installed)`; a milestone id inside the parentheses
 * is not a task and is ignored. Duplicates keep the first evidence.
 */
export function planEdges(plan: Plan | null | undefined): Edges {
	const byId = new Map<string, PlanTask>();
	for (const milestone of plan?.milestones ?? []) {
		for (const task of milestone.tasks ?? []) byId.set(task.id, task);
	}
	const waits: Edge[] = [];
	const replaces: Edge[] = [];
	const shipsWith: Edge[] = [];
	const seen = new Set<string>();
	const seenReplace = new Set<string>();
	const seenShip = new Set<string>();
	const addWait = (from: string, to: string, evidence: string, line: number | null): void => {
		if (!from || !to || from === to || !byId.has(from) || !byId.has(to)) return;
		const key = edgeKey(from, to);
		if (seen.has(key)) return;
		seen.add(key);
		waits.push({ from, to, evidence, line: line ?? null });
	};
	const addReplace = (from: string, to: string, evidence: string, line: number | null): void => {
		const key = edgeKey(from, to);
		if (!from || !to || seenReplace.has(key) || !byId.has(from) || !byId.has(to)) return;
		seenReplace.add(key);
		replaces.push({ from, to, evidence, line: line ?? null });
	};
	const addShip = (from: string, to: string, evidence: string, line: number | null): void => {
		const key = edgeKey(from, to);
		if (!from || !to || seenShip.has(key) || !byId.has(from) || !byId.has(to)) return;
		seenShip.add(key);
		shipsWith.push({ from, to, evidence, line: line ?? null });
	};
	const scan = (text: string, from: string, line: number | null): void => {
		const after = (source: string, each: (id: string, evidence: string) => void): void => {
			for (const match of text.matchAll(new RegExp(source, "gi"))) {
				const id = idAtStart(text.slice((match.index ?? 0) + match[0].length));
				if (id !== null) each(id, `${match[0]}${id}`);
			}
		};
		after(String.raw`\bafter\s+`, (id, evidence) => addWait(from, id, evidence, line));
		after(String.raw`\bneeds?\s+`, (id, evidence) => addWait(from, id, evidence, line));
		after(String.raw`\breplaced by\s+`, (id, evidence) => addReplace(from, id, evidence, line));
		after(String.raw`\binstalls? with\s+`, (id, evidence) => addShip(from, id, evidence, line));
	};
	for (const task of byId.values()) {
		for (const dep of task.dependsOn ?? []) {
			addWait(task.id, dep.id, `Depends on: ${dep.id}`, dep.line ?? task.line);
		}
	}
	for (const task of byId.values()) scan(task.text, task.id, task.line);
	for (const row of plan?.openWork ?? []) {
		const text = String(row?.text ?? "");
		if (!/\b(?:blocked|needs?|waits?)\b/i.test(text) && !/^blocked\b/i.test(row?.who ?? "")) continue;
		const groups = new RegExp(String.raw`(${ID_IN_TEXT})\s*\(([^)]*)\)`, "g");
		let group = groups.exec(text);
		while (group !== null) {
			const from = group[1] ?? "";
			if (byId.has(from)) {
				const inner = group[2] ?? "";
				for (const to of idsIn(inner)) if (byId.has(to)) addWait(from, to, text, null);
			}
			group = groups.exec(text);
		}
	}
	waits.sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
	return { waits, replaces, shipsWith };
}

/** The warnings a task's explicit `Depends on:` field makes: unknown ids, itself, and cycles among its waits. */
export function dependencyWarnings(plan: Plan): PlanWarning[] {
	const warnings: PlanWarning[] = [];
	const tasks: PlanTask[] = [];
	const byId = new Map<string, PlanTask>();
	for (const milestone of plan.milestones ?? []) {
		for (const task of milestone.tasks ?? []) {
			tasks.push(task);
			byId.set(task.id, task);
		}
	}
	for (const task of tasks) {
		for (const dep of task.dependsOn ?? []) {
			if (dep.id === task.id) {
				warnings.push({ line: dep.line ?? task.line, reason: `task ${task.id}: Depends on itself` });
			} else if (!byId.has(dep.id)) {
				warnings.push({
					line: dep.line ?? task.line,
					reason: `task ${task.id}: Depends on names unknown task ${dep.id}`,
				});
			}
		}
	}
	warnings.push(...cycleWarnings(tasks, planEdges(plan).waits));
	return warnings;
}

/** The waits cycles among `tasks`, each once, at the first line of its edges (or its first task). */
export function cycleWarnings(tasks: readonly PlanTask[], waits: readonly Edge[]): PlanWarning[] {
	const out: PlanWarning[] = [];
	const adj = new Map<string, Edge[]>();
	for (const edge of waits) {
		const list = adj.get(edge.from);
		if (list) list.push(edge);
		else adj.set(edge.from, [edge]);
	}
	const byId = new Map(tasks.map((task) => [task.id, task]));
	const color = new Map<string, 1 | 2>();
	const stack: string[] = [];
	const stackEdges: Edge[] = [];
	const seen = new Set<string>();
	const report = (cycle: string[], lines: (number | null)[]): void => {
		let best = 0;
		for (let i = 1; i < cycle.length; i++) if ((cycle[i] ?? "") < (cycle[best] ?? "")) best = i;
		const rotated = [...cycle.slice(best), ...cycle.slice(0, best)];
		const key = rotated.join(">");
		if (seen.has(key)) return;
		seen.add(key);
		const fromEdges = lines.filter((n): n is number => n !== null);
		const fromTasks = rotated.map((id) => byId.get(id)?.line).filter((n): n is number => typeof n === "number");
		const numbers = fromEdges.length > 0 ? fromEdges : fromTasks;
		const line = numbers.length > 0 ? Math.min(...numbers) : null;
		out.push({ line, reason: `dependency cycle: ${[...rotated, rotated[0]].join(" → ")}` });
	};
	const visit = (root: string): void => {
		const frames: { id: string; edges: readonly Edge[]; at: number }[] = [
			{ id: root, edges: adj.get(root) ?? [], at: 0 },
		];
		color.set(root, 1);
		stack.push(root);
		while (frames.length > 0) {
			const frame = frames[frames.length - 1]!;
			if (frame.at >= frame.edges.length) {
				frames.pop();
				color.set(frame.id, 2);
				stack.pop();
				stackEdges.pop();
				continue;
			}
			const edge = frame.edges[frame.at++]!;
			const state = color.get(edge.to) ?? 0;
			if (state === 1) {
				const at = stack.indexOf(edge.to);
				if (at >= 0)
					report(
						stack.slice(at),
						[...stackEdges.slice(at), edge].map((one) => one.line),
					);
			} else if (state === 0) {
				color.set(edge.to, 1);
				stack.push(edge.to);
				stackEdges.push(edge);
				frames.push({ id: edge.to, edges: adj.get(edge.to) ?? [], at: 0 });
			}
		}
	};
	for (const task of tasks) if ((color.get(task.id) ?? 0) === 0) visit(task.id);
	return out;
}

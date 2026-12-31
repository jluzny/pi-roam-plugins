// Markdown blocks of PLAN.md through marked's block tokens: fences, HTML, sections, tables and source lines.

import type { PlanWarning } from "./types.ts";

/** The marked token fields the plan reader uses; marked's other fields are left out. */
export type PlanToken = {
	readonly type: string;
	readonly raw: string;
	readonly depth?: number;
	readonly text?: string;
	readonly rows?: readonly (readonly { readonly text?: string }[])[];
	readonly items?: readonly PlanToken[];
	readonly tokens?: readonly PlanToken[];
};

/**
 * The block lexer marked gives (page: "marked"; server: ../v1/server; plan-check: the copied marked.esm.js). Only
 * block tokens are used: links stay the linear scan below, because marked's inline lexer is slow on hostile lines.
 */
export type PlanLexer = (source: string) => readonly PlanToken[];

export type BlockSpan = {
	readonly token: PlanToken;
	readonly startLine: number;
	readonly endLine: number;
};

export function newlineCount(text: string): number {
	let count = 0;
	for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n", at + 1)) count += 1;
	return count;
}

export type BlockTree = { readonly top: BlockSpan[]; readonly nested: BlockSpan[] };

export function spanOf(token: PlanToken, startLine: number): BlockSpan {
	const newlines = newlineCount(token.raw);
	return { token, startLine, endLine: startLine + newlines - (token.raw.endsWith("\n") ? 1 : 0) };
}

/** Nested block tokens inside list items and blockquotes, mapped back to the source lines they came from. */
export function collectNested(token: PlanToken, startLine: number, out: BlockSpan[]): void {
	if (token.type === "list") {
		let line = startLine;
		for (const item of token.items ?? []) {
			const raw = item.raw ?? "";
			if (raw === "") continue;
			collectChildTokens(item.tokens, line, out);
			line += newlineCount(raw);
		}
	} else if (token.type === "blockquote" && token.tokens !== undefined) {
		collectChildTokens(token.tokens, startLine, out);
	}
}

export function collectChildTokens(
	tokens: readonly PlanToken[] | undefined,
	startLine: number,
	out: BlockSpan[],
): void {
	let line = startLine;
	for (const token of tokens ?? []) {
		const raw = token.raw ?? "";
		if (raw === "") continue;
		if (token.type === "code" || token.type === "html") out.push(spanOf(token, line));
		collectNested(token, line, out);
		line += newlineCount(raw);
	}
}

/** Marked's top-level blocks and the code/html blocks nested in them, with 0-based source line ranges. */
export function blockTree(source: string, lex: PlanLexer): BlockTree {
	const top: BlockSpan[] = [];
	const nested: BlockSpan[] = [];
	let line = 0;
	for (const token of lex(source)) {
		const raw = token.raw ?? "";
		if (raw === "") continue;
		top.push(spanOf(token, line));
		collectNested(token, line, nested);
		line += newlineCount(raw);
	}
	return { top, nested };
}

export type FenceOpening = { readonly char: string; readonly length: number };

/** The opening fence of a fenced code token, or null for an indented code block (which PLAN.md reads as before). */
export function fenceOpening(raw: string): FenceOpening | null {
	const first = raw.split("\n", 1)[0] ?? "";
	const match = /^( {0,3})(`{3,}|~{3,})(.*)$/.exec(first);
	if (match === null) return null;
	const run = match[2] ?? "";
	if ((run[0] ?? "") === "`" && (match[3] ?? "").includes("`")) return null;
	return { char: run[0] ?? "", length: run.length };
}

/** Whether a marked fenced code token closed; an open fence runs to its token's last line without a closing fence. */
export function fenceClosed(raw: string, opening: FenceOpening): boolean {
	const lines = raw.split("\n");
	if (lines.at(-1) === "") lines.pop();
	if (lines.length < 2) return false;
	const close = /^( {0,3})(`{3,}|~{3,})[ \t]*$/.exec(lines.at(-1) ?? "");
	const run = close?.[2] ?? "";
	return close !== null && (run[0] ?? "") === opening.char && run.length >= opening.length;
}

/** "closed" or "open" for an HTML comment block, "none" for other HTML blocks. */
export function commentKind(raw: string): "none" | "closed" | "open" {
	const first = raw.split("\n", 1)[0] ?? "";
	if (!/^ {0,3}<!--/.test(first)) return "none";
	const open = raw.indexOf("<!--");
	return raw.indexOf("-->", open + 4) >= 0 ? "closed" : "open";
}

export type PreparedBlocks = {
	readonly top: readonly BlockSpan[];
	readonly nested: readonly BlockSpan[];
	readonly lines: string[];
	readonly skipped: ReadonlySet<number>;
};

/**
 * Marked's blocks with HTML handled as PLAN.md needs: closed comments blanked; every other HTML block (a "<br>" or
 * "<div>" line, or an unclosed "<!--") has only its markup lines blanked and the rest read as before, re-lexed so
 * sections and tables inside it come back. An unclosed comment warns. Marked can throw on very deep nesting, so the
 * caller catches it.
 */
export function prepareBlocks(
	source: string,
	lex: PlanLexer,
	warnings: PlanWarning[],
	warnedLines: Set<number>,
	skipped: Set<number>,
): PreparedBlocks {
	let current = source;
	let top: readonly BlockSpan[] = [];
	let nested: readonly BlockSpan[] = [];
	for (;;) {
		const tree = blockTree(current, lex);
		top = tree.top;
		nested = tree.nested;
		const currentLines = current.split("\n");
		const blank = new Set<number>();
		for (const span of [...tree.top, ...tree.nested]) {
			if (span.token.type !== "html") continue;
			const raw = span.token.raw;
			const kind = commentKind(raw);
			if (kind === "closed") {
				for (let at = span.startLine; at <= span.endLine && at < currentLines.length; at++) blank.add(at);
				continue;
			}
			if (kind === "open") {
				const line = span.startLine + 1;
				if (!warnedLines.has(line)) {
					warnings.push({ line, reason: "HTML comment is never closed; lines below it are read" });
					warnedLines.add(line);
				}
			}
			const rawLines = raw.split("\n");
			let foundMarkup = false;
			for (let at = 0; at < rawLines.length; at++) {
				if (!(rawLines[at] ?? "").trimStart().startsWith("<")) continue;
				blank.add(span.startLine + at);
				foundMarkup = true;
			}
			if (!foundMarkup) blank.add(span.startLine);
		}
		if (blank.size === 0) break;
		let changed = false;
		for (const at of blank) {
			if (at >= 0 && at < currentLines.length && currentLines[at] !== "") {
				// An indented HTML line inside a task is skipped, not turned into a blank line that ends the task.
				if (/^\s/.test(currentLines[at] ?? "")) skipped.add(at);
				currentLines[at] = "";
				changed = true;
			}
		}
		if (!changed) break;
		current = currentLines.join("\n");
	}
	return { top, nested, lines: current.split("\n"), skipped };
}

/** One `## ` section from marked's headings: its body lines and 0-based first/end line indexes. */
export type Section = { body: string[]; first: number; end: number };

/** One marked `## ` heading: its name and source lines. */
export type SectionHeading = { name: string; startLine: number; endLine: number };

/** The ATX `## ` headings marked found, in order; setext headings are not plan sections. */
export function sectionHeadings(spans: readonly BlockSpan[]): SectionHeading[] {
	const out: SectionHeading[] = [];
	for (const span of spans) {
		const { token } = span;
		if (token.type !== "heading" || token.depth !== 2 || !/^##\s+/.test(token.raw)) continue;
		out.push({ name: token.text ?? "", startLine: span.startLine, endLine: span.endLine });
	}
	return out;
}

/** One section by name, or null when it is absent. */
export function sectionAt(lines: readonly string[], headings: readonly SectionHeading[], name: string): Section | null {
	const at = headings.findIndex((heading) => heading.name === name);
	if (at < 0) return null;
	const heading = headings[at] ?? null;
	if (heading === null) return null;
	const first = heading.endLine + 1;
	const next = headings[at + 1] ?? null;
	const end = Math.max(first, Math.min(next?.startLine ?? lines.length, lines.length));
	return { body: lines.slice(first, end), first, end };
}

/** One data row of a pipe table, with the 1-based line it sits on. */
export type TableRow = { cells: string[]; line: number };

/** Splits a pipe-table row marked did not take as a table (or a padded/extra cell), keeping an escaped pipe in one cell. */
export function splitTableCells(trimmed: string): string[] {
	let body = trimmed.replace(/^\|/, "");
	if (body.endsWith("|")) {
		let slashes = 0;
		for (let at = body.length - 2; at >= 0 && body[at] === "\\"; at--) slashes += 1;
		if (slashes % 2 === 0) body = body.slice(0, -1);
	}
	const cells: string[] = [];
	let cell = "";
	for (let at = 0; at < body.length; at++) {
		const char = body[at] ?? "";
		if (char === "\\") {
			let next = at;
			while (body[next] === "\\") next += 1;
			const count = next - at;
			if (body[next] === "|") {
				if (count % 2 === 1) {
					cell += "\\".repeat(count - 1) + "|";
					at = next;
				} else {
					cell += "\\".repeat(count);
					cells.push(cell.trim());
					cell = "";
					at = next;
				}
			} else {
				cell += "\\".repeat(count);
				at = next - 1;
			}
			continue;
		}
		if (char === "|") {
			cells.push(cell.trim());
			cell = "";
			continue;
		}
		cell += char;
	}
	cells.push(cell.trim());
	return cells;
}

/**
 * The data rows of the pipe tables in a section, each with its line. Marked's table tokens give valid tables' rows and
 * cells (the header row above the rule is left out); a run of pipe lines marked did not take as a table is read for
 * the missing-rule warning, with its header row kept as a row. `missingRuleAt` is the first such run's first line.
 */
export function tableRowsAt(
	section: Section,
	spans: readonly BlockSpan[],
): { rows: TableRow[]; missingRuleAt: number | null } {
	const rows: TableRow[] = [];
	const covered = new Set<number>();
	for (const span of spans) {
		if (span.token.type !== "table" || span.startLine < section.first || span.startLine >= section.end) continue;

		const tableRows = span.token.rows ?? [];
		const rawLines = span.token.raw.split("\n");
		if (!(rawLines[0] ?? "").trim().startsWith("|")) continue;
		covered.add(span.startLine);
		covered.add(span.startLine + 1);
		for (let at = 0; at < tableRows.length; at++) {
			const rawLine = (rawLines[2 + at] ?? "").trim();
			// A line without a leading | ends the table, as PLAN.md has always read it (marked takes it as a row).
			if (!rawLine.startsWith("|")) break;
			covered.add(span.startLine + 2 + at);
			const row = tableRows[at] ?? [];
			const rawCells = splitTableCells(rawLine);
			// Marked pads a short row and drops extra cells; keep the cells the line wrote, as PLAN.md read them before.
			const cells = rawCells.length === row.length ? row.map((cell) => String(cell.text ?? "").trim()) : rawCells;
			rows.push({ cells, line: span.startLine + 3 + at });
		}
	}
	let missingRuleAt: number | null = null;
	let block: TableRow[] = [];
	let blockRules = 0;
	let blockStart: number | null = null;
	const flush = (): void => {
		if (block.length > 0 || blockRules > 0) {
			if (blockRules === 0 && blockStart !== null) missingRuleAt ??= blockStart;
			rows.push(...block);
		}
		block = [];
		blockRules = 0;
		blockStart = null;
	};
	for (let at = section.first; at < section.end; at++) {
		const trimmed = (section.body[at - section.first] ?? "").trim();
		if (!trimmed.startsWith("|") || covered.has(at)) {
			flush();
			continue;
		}
		const line = at + 1;
		blockStart ??= line;
		const cells = splitTableCells(trimmed);
		if (cells.every((cell) => /^:?-{2,}:?$/.test(cell))) {
			blockRules += 1;
			block.pop();
			continue;
		}
		block.push({ cells, line });
	}
	flush();
	rows.sort((a, b) => a.line - b.line);
	return { rows, missingRuleAt };
}

/** One source line of a marked block, with its 1-based line and whether a top-level list item starts there. */
export type BlockLine = {
	readonly text: string;
	readonly line: number;
	readonly inList: boolean;
	readonly itemStart: boolean;
};

/** The lines of marked's top-level blocks in order, skipping blanked HTML lines; list items mark their first lines. */
export function blockLines(
	spans: readonly BlockSpan[],
	lines: readonly string[],
	skipped: ReadonlySet<number>,
): BlockLine[] {
	const starts = new Set<number>();
	const listLines = new Set<number>();
	let newlines = 0;
	for (const span of spans) {
		const token = span.token;
		const startLine = newlines + 1;
		if (token.type === "list") {
			const count = token.raw.split("\n").length - (token.raw.endsWith("\n") ? 1 : 0);
			for (let at = 0; at < count; at++) listLines.add(startLine + at);
			let cursor = 0;
			let line = startLine;
			for (const item of token.items ?? []) {
				if (item.raw === "") continue;
				const at = token.raw.indexOf(item.raw, cursor);
				if (at < 0) continue;
				line += newlinesBetween(token.raw, cursor, at);
				starts.add(line);
				line += newlineCount(item.raw);
				cursor = at + item.raw.length;
			}
		}
		newlines += newlineCount(token.raw);
	}
	const out: BlockLine[] = [];
	for (let line = 1; line <= lines.length; line++) {
		if (skipped.has(line - 1)) continue;
		out.push({ text: lines[line - 1] ?? "", line, inList: listLines.has(line), itemStart: starts.has(line) });
	}
	return out;
}

function newlinesBetween(text: string, from: number, to: number): number {
	let count = 0;
	for (let at = from; at < to; at++) if (text.charCodeAt(at) === 10) count++;
	return count;
}

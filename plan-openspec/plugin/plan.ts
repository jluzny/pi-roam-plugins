// PLAN.md and OpenSpec reading helpers: pure, with no I/O and no React, so the page and its tests agree on one shape.
// Markdown blocks (fences, HTML, sections, tables) come from marked through the PlanLexer the caller passes.
//
// A milestone's progress counts the OpenSpec change folders PLAN.md names, explicit dependency edges come only from
// phrases PLAN.md states, and links resolve to paths relative to the project root.

const H2 = /^##\s+(.+?)\s*$/;
// One ID pattern for task bullets, dependency phrases, Open work and warnings: a word of letters, digits, `.` and `-`
// starting with a letter or digit. In running text an ID starts with a capital letter or digit and its trailing sentence
// dots and dashes are left out.
const PLAN_ID = String.raw`[A-Za-z0-9][A-Za-z0-9.-]*`;
const TASK_ID = new RegExp(`^${PLAN_ID}$`);

/** Whether bold text reads as a task id rather than a bold word in prose: an id with a digit or a dash. */
function looksLikeTaskId(text: string): boolean {
	return TASK_ID.test(text) && /[0-9-]/.test(text);
}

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

type BlockSpan = {
	readonly token: PlanToken;
	readonly startLine: number;
	readonly endLine: number;
};

function newlineCount(text: string): number {
	let count = 0;
	for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n", at + 1)) count += 1;
	return count;
}

type BlockTree = { readonly top: BlockSpan[]; readonly nested: BlockSpan[] };

function spanOf(token: PlanToken, startLine: number): BlockSpan {
	const newlines = newlineCount(token.raw);
	return { token, startLine, endLine: startLine + newlines - (token.raw.endsWith("\n") ? 1 : 0) };
}

/** Nested block tokens inside list items and blockquotes, mapped back to the source lines they came from. */
function collectNested(token: PlanToken, startLine: number, out: BlockSpan[]): void {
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

function collectChildTokens(tokens: readonly PlanToken[] | undefined, startLine: number, out: BlockSpan[]): void {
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
function blockTree(source: string, lex: PlanLexer): BlockTree {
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

type FenceOpening = { readonly char: string; readonly length: number };

/** The opening fence of a fenced code token, or null for an indented code block (which PLAN.md reads as before). */
function fenceOpening(raw: string): FenceOpening | null {
	const first = raw.split("\n", 1)[0] ?? "";
	const match = /^( {0,3})(`{3,}|~{3,})(.*)$/.exec(first);
	if (match === null) return null;
	const run = match[2] ?? "";
	if ((run[0] ?? "") === "`" && (match[3] ?? "").includes("`")) return null;
	return { char: run[0] ?? "", length: run.length };
}

/** Whether a marked fenced code token closed; an open fence runs to its token's last line without a closing fence. */
function fenceClosed(raw: string, opening: FenceOpening): boolean {
	const lines = raw.split("\n");
	if (lines.at(-1) === "") lines.pop();
	if (lines.length < 2) return false;
	const close = /^( {0,3})(`{3,}|~{3,})[ \t]*$/.exec(lines.at(-1) ?? "");
	const run = close?.[2] ?? "";
	return close !== null && (run[0] ?? "") === opening.char && run.length >= opening.length;
}

/** "closed" or "open" for an HTML comment block, "none" for other HTML blocks. */
function commentKind(raw: string): "none" | "closed" | "open" {
	const first = raw.split("\n", 1)[0] ?? "";
	if (!/^ {0,3}<!--/.test(first)) return "none";
	const open = raw.indexOf("<!--");
	return raw.indexOf("-->", open + 4) >= 0 ? "closed" : "open";
}

type PreparedBlocks = {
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
function prepareBlocks(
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

const ID_IN_TEXT = String.raw`[A-Z0-9][A-Za-z0-9.-]*`;
const ID_AT_START = new RegExp(String.raw`^${ID_IN_TEXT}`);
const ARCHIVE_DATE = /^\d{4}-\d{2}-\d{2}-/;
/** The most slices one range may expand to; a bigger range stays a literal id rather than run out of memory. */
const RANGE_LIMIT = 1000;
/** A field's id token: the shared id pattern, read without a backtracking regex. */
const FIELD_ID = /^[A-Za-z0-9][A-Za-z0-9.-]*/;
const DEPENDS_WORD = /\bdepends on\b/gi;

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

/** A readable message when marked cannot read the plan (for very deep nesting, its RangeError is not a stack trace). */
export function planErrorText(error: unknown): string {
	const message = error instanceof Error ? error.message : String(error);
	if (/call stack|stack size/i.test(message)) return "PLAN.md is nested too deeply to read";
	return `PLAN.md could not be read: ${message}`;
}

/** PLAN.md as `parsePlan` reads it and the warnings it carries. */
export type Plan = {
	milestones: Milestone[];
	states: Record<string, string>;
	statusText: Record<string, string>;
	openWork: OpenWorkRow[];
	sections: string[];
	warnings: PlanWarning[];
};

/** One markdown link found in text, with where it sits. */
type LinkMatch = { text: string; href: string; at: number; end: number };

/**
 * Markdown links in text, left to right, without a regex that can backtrack on long prose: `[text](href)`, with a
 * non-empty text without `]` or a newline and an href without `(`, `)` or whitespace.
 */
function linkMatches(source: string): LinkMatch[] {
	const out: LinkMatch[] = [];
	let at = 0;
	while (at < source.length) {
		const open = source.indexOf("[", at);
		if (open < 0) break;
		let close = -1;
		let newline = -1;
		for (let i = open + 1; i < source.length; i++) {
			const char = source[i] ?? "";
			if (char === "\n") {
				newline = i;
				break;
			}
			if (char === "]") {
				close = i;
				break;
			}
		}
		if (close < 0) {
			at = newline >= 0 ? newline + 1 : source.length;
			continue;
		}
		if (close === open + 1 || source[close + 1] !== "(") {
			at = close + 1;
			continue;
		}
		let end = close + 2;
		while (end < source.length) {
			const char = source[end] ?? "";
			if (char === ")" || char === "(" || /\s/.test(char)) break;
			end++;
		}
		if (source[end] === ")" && end > close + 2) {
			out.push({
				text: source.slice(open + 1, close),
				href: source.slice(close + 2, end),
				at: open,
				end: end + 1,
			});
			at = end + 1;
		} else {
			at = close + 2;
		}
	}
	return out;
}

/** Markdown links in one line or block, in order; the first href wins. */
export function linksIn(text: string | null | undefined): Link[] {
	const out: Link[] = [];
	const seen = new Set<string>();
	for (const link of linkMatches(String(text ?? ""))) {
		if (seen.has(link.href)) continue;
		seen.add(link.href);
		out.push({ text: link.text, href: link.href });
	}
	return out;
}

/** One `## ` section from marked's headings: its body lines and 0-based first/end line indexes. */
type Section = { body: string[]; first: number; end: number };

/** One marked `## ` heading: its name and source lines. */
type SectionHeading = { name: string; startLine: number; endLine: number };

/** The ATX `## ` headings marked found, in order; setext headings are not plan sections. */
function sectionHeadings(spans: readonly BlockSpan[]): SectionHeading[] {
	const out: SectionHeading[] = [];
	for (const span of spans) {
		const { token } = span;
		if (token.type !== "heading" || token.depth !== 2 || !/^##\s+/.test(token.raw)) continue;
		out.push({ name: token.text ?? "", startLine: span.startLine, endLine: span.endLine });
	}
	return out;
}

/** One section by name, or null when it is absent. */
function sectionAt(lines: readonly string[], headings: readonly SectionHeading[], name: string): Section | null {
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
type TableRow = { cells: string[]; line: number };

/** Splits a pipe-table row marked did not take as a table (or a padded/extra cell), keeping an escaped pipe in one cell. */
function splitTableCells(trimmed: string): string[] {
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
function tableRowsAt(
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

/**
 * The short label a milestone's pill and bar read: `Done`, `Open` or `Not started`, or a very short one-word custom
 * state such as `Blocked`. Anything else is not a pill and stays only on the milestone's page.
 */
function stateLabel(value: string | null | undefined): string {
	const text = String(value ?? "").trim();
	if (/^not started\b/i.test(text)) return "Not started";
	if (/^done\b/i.test(text)) return "Done";
	if (/^open\b/i.test(text)) return "Open";
	const word = text.replace(/\.$/, "");
	return /^[A-Za-z0-9][A-Za-z0-9-]{0,11}$/.test(word) ? word : "";
}

/** The ID-like tokens of running text, in order, with their offsets; trailing `.` and `-` are left out. */
function idTokens(text: string): { id: string; at: number }[] {
	const out: { id: string; at: number }[] = [];
	const re = new RegExp(String.raw`(?<![A-Za-z0-9._-])${ID_IN_TEXT}(?![A-Za-z0-9._-])`, "g");
	let match = re.exec(text);
	while (match !== null) {
		const id = match[0].replace(/[.-]+$/, "");
		if (id !== "") out.push({ id, at: match.index });
		match = re.exec(text);
	}
	return out;
}

/** The ID at the start of `text`, if one is there: the shared ID pattern, trailing sentence dots left out. */
function idAtStart(text: string): string | null {
	const match = ID_AT_START.exec(text);
	if (!match) return null;
	const id = match[0].replace(/[.-]+$/, "");
	return id === "" ? null : id;
}

/** `P5-L1..L3` or `P4-QR5..QR8` taken apart, when the right side names the same letters as the left. */
function rangeOf(id: string): { prefix: string; from: number; to: number } | null {
	const dots = id.indexOf("..");
	if (dots <= 0 || dots + 2 >= id.length) return null;
	const left = id.slice(0, dots);
	const right = id.slice(dots + 2);
	let cut = left.length;
	while (cut > 0 && /[0-9]/.test(left[cut - 1] ?? "")) cut--;
	if (cut === left.length) return null;
	const prefix = left.slice(0, cut);
	const from = Number(left.slice(cut));
	let lettersEnd = 0;
	while (lettersEnd < right.length && /[A-Za-z-]/.test(right[lettersEnd] ?? "")) lettersEnd++;
	if (lettersEnd === 0) return null;
	const rightLetters = right.slice(0, lettersEnd).replace(/-+$/, "");
	const toText = right.slice(lettersEnd);
	if (!/^[0-9]+$/.test(toText)) return null;
	const leftLetters = /([A-Za-z]+)-?$/.exec(prefix)?.[1] ?? "";
	if (rightLetters === "" || rightLetters.toLowerCase() !== leftLetters.toLowerCase()) return null;
	const to = Number(toText);
	if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to)) return null;
	return { prefix, from, to };
}

/** One id or a range expanded to each id; a range past the cap stays one literal id. */
function expandId(id: string): string[] {
	const range = rangeOf(id);
	if (range === null) return [id];
	if (range.from > range.to) return [`${range.prefix}${range.from}`];
	if (range.to - range.from > RANGE_LIMIT) return [id];
	const out: string[] = [];
	for (let n = range.from; n <= range.to; n++) out.push(`${range.prefix}${n}`);
	return out;
}

/**
 * Task IDs in an Open work row or any running text: every shape a task bullet accepts (`P4-D1`, `P4-QR20`, `P4-ZQ9`,
 * `P6-C4d`, `OS-1`, `T-4b`, `P7-KX-1..5`, a bare milestone `P4`) and ranges such as `P5-L1..L3` or `P4-QR5..QR8`
 * expanded to each slice.
 */
export function idsIn(text: string | null | undefined): string[] {
	const out: string[] = [];
	const seen = new Set<string>();
	const add = (id: string): void => {
		if (seen.has(id)) return;
		seen.add(id);
		out.push(id);
	};
	for (const { id } of idTokens(String(text ?? ""))) {
		for (const one of expandId(id)) add(one);
	}
	return out;
}

/** One piece of a warning reason: plain text, or an ID token as written (possibly unknown). */
export type WarningPart = { readonly text: string; readonly id?: string };

/** Splits a warning reason at IDs with the same parser as every other plan ID; punctuation and prose stay text. */
export function warningParts(text: string): WarningPart[] {
	const source = String(text ?? "");
	const out: WarningPart[] = [];
	let at = 0;
	for (const token of idTokens(source)) {
		if (token.at < at) continue;
		const end = token.at + token.id.length;
		if (token.at > at) out.push({ text: source.slice(at, token.at) });
		out.push({ text: token.id, id: token.id });
		at = end;
	}
	if (at < source.length) out.push({ text: source.slice(at) });
	return out;
}

/**
 * The `ids [folder](openspec/changes/<folder>/)` items of an Open work cell. The ids and the folder they point at are
 * paired inside one `;` segment, so a bare id in another row never becomes a folder: only a stated change link does. A
 * segment without a change link is not a folder item.
 */
function itemFolders(text: string | null | undefined): FolderItem[] {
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
 * A task line's text without the citation links that trail it: `… to the broker. [deploy](openspec/specs/deploy/spec.md)`
 * becomes `… to the broker.` The link text is already the page's Cites chip; mid-sentence links stay in the prose. A
 * line that is only a link has no summary.
 */
export function dropTrailingLinks(text: string | null | undefined): string {
	let out = String(text ?? "").trimEnd();
	for (;;) {
		const end = out.length;
		if (end === 0 || out[end - 1] !== ")") break;
		let openParen = -1;
		for (let i = end - 2; i >= 0; i--) {
			const char = out[i] ?? "";
			if (char === "(") {
				openParen = i;
				break;
			}
			if (char === ")" || /\s/.test(char)) break;
		}
		if (openParen < 0 || end - 1 - (openParen + 1) === 0 || out[openParen - 1] !== "]") break;
		let open = -1;
		for (let i = openParen - 2; i >= 0; i--) {
			const char = out[i] ?? "";
			if (char === "[") {
				open = i;
				break;
			}
			if (char === "]" || char === "\n") break;
		}
		if (open < 0 || openParen - 1 - (open + 1) === 0) break;
		out = out.slice(0, open).replace(/\s+$/, "");
	}
	return out.trimEnd();
}

/** One line of a task as written: its text and its line in PLAN.md (1-based), or null. */
type TaskLineText = { text: string; line: number | null };

/** A field's id token at `at`, wrapped in bold, emphasis or backticks when so written. */
function readFieldId(raw: string, at: number): { id: string; next: number; terminator: boolean } | null {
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
function findDependsField(raw: string, from: number): { start: number; afterColon: number; allowed: boolean } | null {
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
function parseTaskLines(entries: readonly TaskLineText[]): {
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

/** The reverse relation from a capability to the tasks that link its spec. */
export function citedBy(plan: Plan | null | undefined): Record<string, string[]> {
	const out: Record<string, string[]> = {};
	for (const milestone of plan?.milestones ?? []) {
		for (const task of milestone.tasks ?? []) {
			for (const link of task.links ?? []) {
				const classified = classifyLink(link.href);
				if (classified.kind !== "spec") continue;
				const cited = out[classified.cap];
				if (cited) cited.push(task.id);
				else out[classified.cap] = [task.id];
			}
		}
	}
	for (const cap of Object.keys(out)) out[cap] = [...new Set(out[cap])];
	return out;
}

// ---- Explicit dependencies and citations ------------------------------------
// The edges the page may show are the explicit `Depends on:` fields and the phrases a task line (or the Open work table)
// actually states. These helpers keep that extraction conservative and pure so a render never guesses.

/** One explicit dependency or citation edge between two task ids. `line` is the task's line in PLAN.md, or null. */
export type Edge = { from: string; to: string; evidence: string; line: number | null };

/** The three kinds of explicit edges PLAN.md states between tasks. */
export type Edges = { waits: Edge[]; replaces: Edge[]; shipsWith: Edge[] };

const edgeKey = (from: string, to: string): string => `${from}>${to}`;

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
function dependencyWarnings(plan: Plan): PlanWarning[] {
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
function cycleWarnings(tasks: readonly PlanTask[], waits: readonly Edge[]): PlanWarning[] {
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

/** A change folder a resolver names for a plan id; `archived` mirrors `matchChangeIn`. */
export type ResolvedChange = { readonly name: string; readonly archived?: boolean } | null;

/** What a resolver says for a plan id, or null when no change folder matches it. */
export type ResolveChange = (id: string) => ResolvedChange;

/**
 * The citations PLAN.md actually carries, both ways: explicit task links to a spec or change folder, and the change
 * folder a task id names by prefix (its `ownedByTask`). A task's link to the folder it itself names is ownership, not
 * a citation, so it is left out of `changes`. `ownersByChange` is the reverse of the id match; nothing is inferred
 * beyond `matchChangeIn`'s prefix rule.
 */
export function planCitations<R extends { readonly name: string } = { readonly name: string }>(
	plan: Plan | null | undefined,
	resolveChange: (id: string) => R | null | undefined = () => null,
): {
	specs: Record<string, string[]>;
	changes: Record<string, string[]>;
	ownedByTask: Record<string, R>;
	ownersByChange: Record<string, string[]>;
} {
	const specs: Record<string, string[]> = {};
	const changes: Record<string, string[]> = {};
	const ownedByTask: Record<string, R> = {};
	const ownersByChange: Record<string, string[]> = {};
	const add = (map: Record<string, string[]>, key: string, id: string): void => {
		if (!key || !id) return;
		let list = map[key];
		if (!list) {
			list = [];
			map[key] = list;
		}
		if (!list.includes(id)) list.push(id);
	};
	for (const milestone of plan?.milestones ?? []) {
		for (const task of milestone.tasks ?? []) {
			for (const link of task.links ?? []) {
				const classified = classifyLink(link.href);
				if (classified.kind === "spec") add(specs, classified.cap, task.id);
				else if (classified.kind === "change") add(changes, classified.id, task.id);
			}
			const hit = resolveChange(task.id);
			if (hit?.name) {
				ownedByTask[task.id] = hit;
				add(ownersByChange, hit.name, task.id);
			}
		}
	}
	for (const name of Object.keys(changes)) {
		changes[name] = changes[name]!.filter((id) => ownedByTask[id]?.name !== name);
		if (!changes[name]!.length) delete changes[name];
	}
	return { specs, changes, ownedByTask, ownersByChange };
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
function aggregateProgress(names: Iterable<string>, counts: Counts | null | undefined): Progress {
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
function openWorkFolderNames(plan: Plan | null | undefined, milestoneId: string): string[] {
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
function linkedFolderNames(milestone: Milestone, resolveChange: ResolveChange): Set<string> {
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

// Only `openspec/` and `PLAN.md` are project-root spellings in any document (links written in the root PLAN.md also
// resolve from the root, since its own folder is the root). Every other path is relative to the document holding it.
const ROOT_PREFIX = /^openspec\//i;
const ROOT_FILE = /^PLAN\.md$/i;

/** Decodes `%XX` escapes in a local href; a malformed escape keeps the text as written. */
function decodeHref(text: string): string {
	try {
		return decodeURIComponent(text);
	} catch {
		return text;
	}
}

/**
 * Resolve one href to a project-root-relative path. `fromPath` is the document (also project-root-relative) the link
 * was rendered from; dot segments are removed here once, so every caller (pane links, chips, breadcrumbs) sees the
 * same identity.
 */
export function resolveLinkPath(href: string | null | undefined, fromPath: string | null = null): string {
	const raw = decodeHref(String(href ?? "").trim());
	if (!raw) return "";
	const rootRelative = raw.startsWith("/") || ROOT_PREFIX.test(raw) || ROOT_FILE.test(raw);
	const path = raw.replace(/^\/+/, "");
	const relative = !rootRelative && (raw.startsWith("./") || raw.startsWith("../") || Boolean(fromPath));
	const base = relative && fromPath ? String(fromPath).split("/").slice(0, -1) : [];
	const out: string[] = [];
	for (const part of [...base, ...path.split("/")]) {
		if (!part || part === ".") continue;
		if (part === "..") {
			out.pop();
			continue;
		}
		out.push(part);
	}
	return out.join("/");
}

// A file inside a change folder names the change page's tab when it is one of the artifacts the page renders; anything
// else stays a document.
function changeTabFor(artifact: string | undefined): string | null {
	if (!artifact) return null;
	const low = String(artifact).toLowerCase();
	if (/^(proposal|design|tasks)\.md$/.test(low)) return low.slice(0, -3);
	if (/^specs\/.+\/spec\.md$/.test(low)) return "specs";
	return null;
}

/** What a link points at, as the page routes it. Paths are project-root-relative. */
export type ClassifiedLink =
	| { kind: "url" }
	| { kind: "other" }
	| { kind: "anchor"; name: string }
	| { kind: "spec"; cap: string }
	| { kind: "change"; id: string; archived: boolean; tab?: string }
	| { kind: "raw"; anchor: string | null }
	| { kind: "doc"; path: string; anchor: string | null };

/** Classify `href`, a link rendered from the document at `fromPath` (both project-root-relative). */
export function classifyLink(href: string | null | undefined, fromPath: string | null = null): ClassifiedLink {
	const raw = String(href ?? "").trim();
	if (/^https?:\/\//i.test(raw)) return { kind: "url" };
	if (/^[a-z][a-z0-9+.-]*:/i.test(raw)) return { kind: "other" };
	if (raw.startsWith("#")) return { kind: "anchor", name: decodeHref(raw.slice(1)) };

	let path = raw;
	let anchor: string | null = null;
	const hash = path.indexOf("#");
	if (hash >= 0) {
		anchor = decodeHref(path.slice(hash + 1)) || null;
		path = path.slice(0, hash);
	}
	const clean = resolveLinkPath(path, fromPath).replace(/\/+$/, "");
	if (!clean) return anchor ? { kind: "anchor", name: anchor } : { kind: "other" };

	let match = /^openspec\/specs\/(.+)\/spec\.md$/i.exec(clean);
	if (match) return { kind: "spec", cap: match[1] ?? "" };
	match = /^openspec\/specs\/(.+)$/i.exec(clean);
	if (match && !/\.[a-z0-9]+$/i.test(match[1] ?? "")) return { kind: "spec", cap: match[1] ?? "" };
	match = /^openspec\/changes\/archive\/([^/]+)(?:\/(.+))?$/.exec(clean);
	if (match) {
		const tab = changeTabFor(match[2]);
		if (!match[2] || tab) {
			return { kind: "change", id: match[1] ?? "", archived: true, ...(tab ? { tab } : {}) };
		}
	}
	match = /^openspec\/changes\/([^/]+)(?:\/(.+))?$/.exec(clean);
	if (match) {
		const tab = changeTabFor(match[2]);
		if (!match[2] || tab) {
			return { kind: "change", id: match[1] ?? "", archived: false, ...(tab ? { tab } : {}) };
		}
	}
	if (clean.toLowerCase() === "plan.md") return { kind: "raw", anchor };
	return { kind: "doc", path: clean, anchor };
}

/** An archive folder's display name: the date prefix is bookkeeping, the rest is the change's id. */
export function archiveBase(name: string | null | undefined): string {
	return String(name ?? "").replace(ARCHIVE_DATE, "");
}

/** One folder list entry prepared for lookups: its folder name, its display base and its lower-case key. */
export type ChangeIndexEntry = { name: string; base: string; key: string };

/** Active and archived change folder names prepared once for many `matchChangeIn` lookups. */
export type ChangeIndex = { active: ChangeIndexEntry[]; archived: ChangeIndexEntry[] };

/**
 * A folder list prepared once for many lookups: each name's display base (archive date stripped) and lower-case key
 * are computed once, so a render that resolves every PLAN.md task never runs the archiveBase regex inside a per-id
 * scan of the archive folder list. Build one per refresh, not per lookup.
 */
export function changeIndex(
	active: readonly string[] | null = [],
	archived: readonly string[] | null = [],
): ChangeIndex {
	const entry = (name: string): ChangeIndexEntry => {
		const base = archiveBase(name);
		return { name, base, key: base.toLowerCase() };
	};
	return { active: (active ?? []).map(entry), archived: (archived ?? []).map(entry) };
}

/** The change folder an id matched: its folder name and whether it is archived. */
export type ChangeMatch = { name: string; archived: boolean };

/**
 * The change folder a plan id names, against a prebuilt changeIndex: `P4-D1` matches `p4-d1-databento` (a slice id is
 * a folder-name prefix), an archived `OS-0` matches through its stripped name, a bare milestone id only matches an
 * exact folder, active wins an equal match, and the shortest folder wins a prefix tie. O(folders) string scans with
 * no regex; memoize per id at the call site.
 */
export function matchChangeIn(
	id: string | null | undefined,
	index: ChangeIndex | null | undefined,
): ChangeMatch | null {
	const want = String(id ?? "")
		.trim()
		.toLowerCase();
	if (!want) return null;
	const prefixed = want.includes("-");
	const find = (entries: readonly ChangeIndexEntry[], archived: boolean): ChangeMatch | null => {
		const exact = entries.find((entry) => entry.key === want);
		if (exact) return { name: exact.name, archived };
		if (!prefixed) return null;
		let best: ChangeIndexEntry | null = null;
		for (const entry of entries) {
			if (!entry.key.startsWith(`${want}-`)) continue;
			if (
				!best ||
				entry.base.length < best.base.length ||
				(entry.base.length === best.base.length && String(entry.name).localeCompare(String(best.name)) < 0)
			) {
				best = entry;
			}
		}
		return best ? { name: best.name, archived } : null;
	};
	return find(index?.active ?? [], false) ?? find(index?.archived ?? [], true);
}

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
function foldedId(text: string): string {
	return text
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "");
}

/** Whether `shorter` lies inside `longer` on whole dash-separated words. */
function withinWords(shorter: string, longer: string): boolean {
	const s = foldedId(shorter);
	const l = foldedId(longer);
	return s !== "" && s !== l && `-${l}-`.includes(`-${s}-`);
}

/** One name a worktree may be named for: a task id or a change folder, folded for comparison. */
type NameTarget = { key: string };

/** Whether `place` names the current task or folder, with the longest matching name winning as in `working.ts`. */
function placeMatches(place: string, current: readonly string[], targets: readonly NameTarget[]): boolean {
	const hay = `-${place}-`;
	const hits = targets.filter((target) => /[0-9-]/.test(target.key) && hay.includes(`-${target.key}-`));
	if (hits.length === 0) return false;
	const kept = hits.filter((hit) => !hits.some((other) => other !== hit && withinWords(hit.key, other.key)));
	return kept.some((hit) => current.includes(hit.key));
}

/** Whether a worktree is for a task with ids `current` (its task id and folder) and `folderKey`. */
function worktreeFor(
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

/** One requirement a main spec states. */
export type SpecRequirement = { title: string; body: string };

/** A main spec's purpose, what it owns, and its requirements, as `parseSpec` reads it. */
export type ParsedSpec = { purpose: string; owns: string; requirements: SpecRequirement[] };

/** The end of the paragraph starting at `at`: a blank line or the next heading ends it. */
function paragraphEnd(lines: readonly string[], at: number): number {
	let end = at + 1;
	while (end < lines.length) {
		const line = lines[end] ?? "";
		if (/^\s*$/.test(line) || /^#{1,6}\s/.test(line)) break;
		end++;
	}
	return end;
}

/** The `Owns:` paragraph starting at `at`, without its label. */
function ownsIn(lines: readonly string[], at: number): string {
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

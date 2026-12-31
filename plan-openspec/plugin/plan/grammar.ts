// The PLAN.md grammar: marked's block lexer with the plan's own blocks as extensions, each a typed token.
// marked drives the scan and reads headings, tables and blank lines; the rules here are where PLAN-SPEC.md differs
// from CommonMark. The token stream is flat: nothing nests, so every token's line follows from the raw before it.

import type { MarkedExtension, Token, Tokens } from "../marked.esm.js";

/** The `Marked` class each host has: "marked" on the page, `/v1/server`'s, and the copied marked.esm.js. */
export type MarkedClass = new () => {
	defaults: object;
	// biome-ignore lint/suspicious/noExplicitAny: the hosts' Marked types are separate copies of one version.
	use(extension: any): unknown;
	Lexer: {
		// biome-ignore lint/suspicious/noExplicitAny: as above.
		new (options: any): { readonly tokens: object[]; blockTokens(source: string, tokens?: object[]): object[] };
		readonly rules: { readonly block: { readonly gfm: { readonly html: RegExp } } };
	};
};

/** A line a task goes on with, `at` lines below its bullet; `markup` lines are skipped and warn when `open`. */
export type TaskLine = { readonly at: number; readonly text: string; readonly markup: "" | "closed" | "open" };

type Block<T extends string, F> = { readonly type: T; readonly raw: string } & F;
export type PlanToken =
	| Block<"planMilestone", { id: string; title: string; purpose: string }>
	| Block<"planTasks", { id: string; valid: boolean }>
	| Block<"planBullet", { indented: boolean; bold: string; rest: string; spaced: boolean; more: TaskLine[] }>
	| Block<"planFence", { closed: boolean }>
	| Block<"planMarkup", { open: boolean }>
	| Block<"heading", { depth: number; text: string }>
	| Block<"table", object>
	| Block<"space", object>
	| Block<"paragraph", { text: string }>;

const MILESTONE = /^- \*\*([A-Z0-9]+) — (.+?)\.\*\*[^\S\n]*(.*)(?:\n|$)/;
const TASKS = /^[^\S\n]*\*\*([^\s*]+)[^\S\n]+(tasks?|slices?)\*\*.*(?:\n|$)/i;
const BULLET = /^([^\S\n]*)- \*\*(?:([^*\n]+)\*\*)?(.*)(?:\n|$)/;
const LIST_MARK = /^([^\S\n]*(?:[*+-]|\d{1,9}[.)]))[^\S\n]/;
const FENCE = /^((?:[^\S\n]*(?:[*+-]|\d{1,9}[.)])[^\S\n])?)([^\S\n]*)(`{3,}(?=[^`\n]*(?:\n|$))|~{3,})/;
const COMMENT = /^((?:[^\S\n]*(?:[*+-]|\d{1,9}[.)])[^\S\n])?[^\S\n]*)<!--/;
const PIPE = /^[^\S\n]*\|/;
/** A quote or a rule ends a list item even with no blank line above. */
const BREAK = /^ {0,3}(?:>|(?:[-*_][ \t]*){3,}$)/;
/** The `<` lines below a markup line belong to it. */
const MARKUP_LINES = /^[^\n]*(?:\n[^\S\n]*<[^\n]*)*(?:\n|$)/;

const lineOf = (src: string): string => {
	const end = src.indexOf("\n");
	return end < 0 ? src : src.slice(0, end + 1);
};
/** The column a line's text starts at, a tab going on to the next multiple of 4. */
const indentOf = (line: string): number => {
	let column = 0;
	for (const char of line) {
		if (char === "\n" || char.trim() !== "") break;
		column += char === "\t" ? 4 - (column % 4) : 1;
	}
	return column;
};
const isBlank = (line: string): boolean => line.trim() === "";
/** Only the consecutive `|` lines from the start: marked's table rule would otherwise take a following prose line. */
const pipeLines = (src: string): string => {
	let end = 0;
	while (end < src.length) {
		const newline = src.indexOf("\n", end);
		const lineEnd = newline < 0 ? src.length : newline + 1;
		if (!PIPE.test(src.slice(end, lineEnd))) break;
		end = lineEnd;
	}
	return src.slice(0, end);
};
/** The first two lines, enough for marked's table rule to accept or reject the header and rule. */
const headLines = (src: string): string => {
	const first = src.indexOf("\n");
	if (first < 0) return src;
	const second = src.indexOf("\n", first + 1);
	return second < 0 ? src : src.slice(0, second + 1);
};

type TableTokenizer = (this: unknown, src: string) => object | undefined;

/** The plan's rules for one read of one file: `section` and `item` say where the scan is. */
function planGrammar(htmlStart: RegExp, builtinTable: TableTokenizer): MarkedExtension {
	let section = "";
	let seen = 0;
	/** The text column of the open outer list item, or 0: a fence or HTML in it may be indented further than 3. */
	let item = 0;
	/** Whether a blank line is just above: text right below an item still belongs to it, as in Markdown. */
	let blankAbove = true;
	/** Whether a `-->` may still come in the rest of the file and in the open item: each is searched for once. */
	let restCloses = true;
	let itemCloses = true;
	/** Whether a plain open comment already warned in the file and in the open item. */
	let restOpenWarned = false;
	let itemOpenWarned = false;

	const follow = (tokens: readonly Token[]): void => {
		blankAbove = /(?:^|\n)\s*\n$/.test(tokens.at(-1)?.raw.slice(-200) ?? "\n");
		for (; seen < tokens.length; seen++) {
			const token = tokens[seen] as Tokens.Generic;
			if (token.type !== "heading") continue;
			item = 0;
			if (token.depth === 2 && /^##\s+/.test(token.raw)) section = token.text;
		}
	};
	const pass = (line: string): void => {
		const mark = LIST_MARK.exec(line);
		if (item > 0 && (indentOf(line) >= item || !(mark || blankAbove || BREAK.test(line.trimEnd())))) return;
		item = mark ? (mark[1] ?? "").length + 1 : 0;
		itemCloses = true;
		itemOpenWarned = false;
	};

	const fence = (src: string): Extract<PlanToken, { type: "planFence" }> | undefined => {
		const match = FENCE.exec(src);
		if (!match) return undefined;
		const [, mark = "", space = "", run = ""] = match;
		const indent = indentOf(space);
		const column = mark === "" ? item : mark.trimEnd().length + 1;
		const nested = mark !== "" || (item > 0 && indent >= item);
		if (!nested && indent > 3) return undefined;
		if (!nested) item = 0;
		let end = lineOf(src).length;
		let closed = false;
		while (end < src.length && !closed) {
			const line = lineOf(src.slice(end));
			const text = line.trim();
			if (nested && text !== "" && indentOf(line) < column) break;
			closed = text.length >= run.length && text === (run[0] ?? "").repeat(text.length);
			if (!nested && indentOf(line) > 3) closed = false;
			end += line.length;
		}
		return { type: "planFence", raw: src.slice(0, end), closed };
	};

	/** Whether an unindented line starts a block that ends a lazy list item continuation. */
	const blockStart = (line: string): boolean => {
		if (indentOf(line) > 3) return false;
		const content = line.trimStart();
		return (
			content.startsWith(">") ||
			content.startsWith("<") ||
			/^#{1,6}(?:\s|$)/.test(content) ||
			/^(`{3,}|~{3,})/.test(content) ||
			/^(?:[-*+]|\d{1,9}[.)])(?:\s|$)/.test(content) ||
			BREAK.test(line.trimEnd())
		);
	};

	/** Where the comment's `-->` is, or -1; one in a list item ends with the item. */
	const commentEnd = (src: string, from: number, column: number | null): number => {
		if (column === null) return src.indexOf("-->", from);
		let indentedSeen = false;
		let blankSeen = false;
		for (let at = 0; at < src.length; ) {
			const newline = src.indexOf("\n", at);
			const lineEnd = newline < 0 ? src.length : newline + 1;
			const line = src.slice(at, lineEnd);
			if (at > 0) {
				if (isBlank(line)) blankSeen = true;
				else if (indentOf(line) < column) {
					if (!indentedSeen || blankSeen || blockStart(line)) return -1;
				} else {
					indentedSeen = true;
					blankSeen = false;
				}
			}
			const close = line.indexOf("-->", Math.max(0, from - at));
			if (close >= 0) return at + close;
			at = lineEnd;
		}
		return -1;
	};

	/** HTML at a line start: a closed comment whole, or only the lines that start with `<`. */
	const markup = (src: string): Extract<PlanToken, { type: "planMarkup" }> | undefined => {
		const comment = COMMENT.exec(src);
		const line = lineOf(src);
		const start = item > 0 && indentOf(line) >= item ? line.trimStart() : line;
		if (comment && (indentOf(line) <= 3 || start !== line)) {
			const from = comment[0].length;
			const nested = start !== line;
			const listMarked = (comment[1] ?? "").trim() !== "";
			const listColumn = listMarked ? (LIST_MARK.exec(line)?.[1]?.length ?? 0) + 1 : 0;
			let close = -1;
			if (/^-?>/.test(src.slice(from, from + 2))) close = from;
			else if (listMarked || (nested ? itemCloses : restCloses)) {
				close = commentEnd(src, from, listMarked ? listColumn : nested ? item : null);
				if (close < 0 && !listMarked) {
					if (nested) itemCloses = false;
					else restCloses = false;
				}
			}
			if (close >= 0)
				return { type: "planMarkup", raw: src.slice(0, close) + lineOf(src.slice(close)), open: false };
			// A list-marked open comment warns on every line, as marked's list items each did; a plain open comment warns
			// once per file or item.
			if (listMarked) return { type: "planMarkup", raw: line, open: true };
			const first = nested ? !itemOpenWarned : !restOpenWarned;
			if (nested) itemOpenWarned = true;
			else restOpenWarned = true;
			return { type: "planMarkup", raw: line, open: first };
		}
		if (!start.trimStart().startsWith("<") || !htmlStart.test(start)) return undefined;
		if (indentOf(line) < item) item = 0;
		return { type: "planMarkup", raw: MARKUP_LINES.exec(src)?.[0] ?? line, open: false };
	};

	/** The indented lines that go on with the bullet above: PLAN-SPEC "A blank or unindented line ends it". */
	const continuation = (src: string): { raw: string; more: TaskLine[] } => {
		const more: TaskLine[] = [];
		let end = 0;
		let at = 1;
		while (end < src.length) {
			const rest = src.slice(end);
			const line = lineOf(rest);
			if (isBlank(line) || indentOf(line) === 0) break;
			const html = markup(rest);
			if (html) {
				if (/\n(?=\S|[^\S\n]*\n)/.test(html.raw)) break;
				more.push({ at, text: "", markup: html.open ? "open" : "closed" });
				end += html.raw.length;
				at += html.raw.split("\n").length - 1;
				continue;
			}
			if (/^\s+- \*\*/.test(line) || TASKS.test(line) || fence(rest)) break;
			pass(line);
			more.push({ at, text: line.trim(), markup: "" });
			end += line.length;
			at += 1;
		}
		return { raw: src.slice(0, end), more };
	};

	const block = (name: string, read: (src: string) => PlanToken | undefined) => ({
		name,
		level: "block" as const,
		tokenizer(src: string, tokens: Token[]) {
			follow(tokens);
			return read(src) as Tokens.Generic | undefined;
		},
	});
	const none = (): undefined => undefined;

	return {
		// marked tries the last one first.
		extensions: [
			block("planBullet", (src) => {
				const match = BULLET.exec(src);
				if (!match) return undefined;
				const [line, indent = "", bold = "", rest = ""] = match;
				if (indent === "" && bold === "") return undefined;
				pass(line);
				const go = indent === "" && section === "Milestones";
				const { raw, more } = go ? continuation(src.slice(line.length)) : { raw: "", more: [] };
				const spaced = rest === "" || /^\s/.test(rest);
				return {
					type: "planBullet",
					raw: line + raw,
					indented: indent !== "",
					bold: bold.trim(),
					rest: rest.trim(),
					spaced,
					more,
				};
			}),
			block("planMilestone", (src) => {
				const match = MILESTONE.exec(src);
				if (!match) return undefined;
				pass(match[0]);
				const [raw, id = "", title = "", purpose = ""] = match;
				return { type: "planMilestone", raw, id, title: title.trim(), purpose: purpose.trim() };
			}),
			block("planTasks", (src) => {
				const match = TASKS.exec(src);
				if (!match) return undefined;
				pass(match[0]);
				return {
					type: "planTasks",
					raw: match[0],
					id: match[1] ?? "",
					valid: /^(?:tasks|slices)$/.test(match[2] ?? ""),
				};
			}),
			block("planMarkup", (src) => markup(src)),
			block("planFence", (src) => fence(src)),
		],
		// PLAN.md has no nested blocks: what marked would nest or join is one line at a time.
		tokenizer: {
			table(src) {
				if (!PIPE.test(src)) return undefined;
				if (builtinTable.call(this, headLines(src)) === undefined) return undefined;
				return builtinTable.call(this, pipeLines(src)) as Tokens.Table | undefined;
			},
			paragraph(src) {
				follow(this.lexer.tokens);
				const raw = lineOf(src);
				pass(raw);
				return { type: "paragraph", raw, text: raw.trim(), tokens: [] };
			},
			code: none,
			fences: none,
			hr: none,
			blockquote: none,
			list: none,
			html: none,
			def: none,
			lheading: none,
		},
	};
}

/** The plan's block tokens. Only marked's block pass runs: its inline pass is slow on hostile lines and not needed. */
export function planTokens(source: string, Marked: MarkedClass): PlanToken[] {
	const marked = new Marked();
	const builtinTable = (marked as unknown as { Tokenizer: { prototype: { table: TableTokenizer } } }).Tokenizer
		.prototype.table;
	marked.use(planGrammar(marked.Lexer.rules.block.gfm.html, builtinTable));
	// Without the instance's own options a Lexer takes marked's global ones, and with them no extension. Its tokens array
	// is passed explicitly: calling blockTokens without one leaves lexer.tokens empty, which the paragraph rule needs.
	const lexer = new marked.Lexer(marked.defaults);
	return lexer.blockTokens(source, lexer.tokens) as unknown as PlanToken[];
}

// Minimal YAML subset for maki memory frontmatter.
//
// The memory plugin only reads frontmatter mappings (to find `tags`) and writes
// `{ tags: string[] }`. This parser covers block mappings/sequences, flow
// collections, quoted and plain scalars, comments and block scalars, matching
// maki's decoded shapes closely enough for that use; anything it cannot decode
// throws, and callers treat that as "this block is body, not metadata".

export type YamlValue = null | boolean | number | string | YamlValue[] | Map<YamlKey, YamlValue>;
export type YamlKey = string | number | boolean | null;

export class YamlError extends Error {}

/** Parse a YAML document. Returns null for an empty or comment-only document. */
export function parseYaml(text: string): YamlValue {
	const lines = text.replace(/\r\n?/g, "\n").split("\n");
	let index = 0;

	const isIgnorable = (line: string): boolean => {
		const trimmed = line.trim();
		return trimmed === "" || trimmed.startsWith("#");
	};
	const skipIgnorable = (): void => {
		while (index < lines.length && isIgnorable(lines[index]!)) index++;
	};
	const leadingSpaces = (line: string): number => {
		let count = 0;
		while (count < line.length && line[count] === " ") count++;
		if (line[count] === "\t") throw new YamlError("tabs cannot indent YAML");
		return count;
	};
	const isSeqLine = (content: string): boolean => content === "-" || content.startsWith("- ");
	const parseKey = (raw: string): YamlKey => {
		const trimmed = raw.trim();
		if (trimmed.startsWith('"') || trimmed.startsWith("'")) {
			const parser = new FlowParser(trimmed);
			const key = parser.parseStandalone();
			if (typeof key !== "string") throw new YamlError("mapping key must be a scalar string");
			return key;
		}
		if (trimmed === "") throw new YamlError("empty mapping key");
		return resolvePlain(trimmed) as YamlKey;
	};

	const parseBlockScalar = (parentIndent: number, header: string): string => {
		const style: "literal" | "folded" = header.startsWith(">") ? "folded" : "literal";
		let chomp: "clip" | "strip" | "keep" = "clip";
		let explicit: number | undefined;
		let rest = header.slice(1).trim();
		if (rest.startsWith("-")) {
			chomp = "strip";
			rest = rest.slice(1);
		} else if (rest.startsWith("+")) {
			chomp = "keep";
			rest = rest.slice(1);
		}
		if (/^[1-9]/.test(rest)) {
			explicit = Number(rest[0]);
			rest = rest.slice(1);
		}
		if (rest.trim() !== "" && !rest.trim().startsWith("#")) throw new YamlError("bad block scalar header");
		const raw: string[] = [];
		while (index < lines.length) {
			const line = lines[index]!;
			if (line.trim() === "") {
				raw.push("");
				index++;
				continue;
			}
			const indent = leadingSpaces(line);
			if (indent <= parentIndent) break;
			raw.push(line);
			index++;
		}
		let contentIndent: number | undefined = explicit === undefined ? undefined : parentIndent + explicit;
		if (contentIndent === undefined) {
			for (const line of raw) {
				if (line.trim() === "") continue;
				contentIndent = leadingSpaces(line);
				break;
			}
		}
		const indent = contentIndent ?? parentIndent + 1;
		const stripped = raw.map((line) => (line.trim() === "" ? "" : line.slice(Math.min(indent, leadingSpaces(line)))));
		// Trailing blank lines belong to chomping, not the content lines.
		let trailingBlank = 0;
		while (stripped.length > 0 && stripped[stripped.length - 1] === "") {
			stripped.pop();
			trailingBlank++;
		}
		let bodyLines: string[];
		if (style === "literal") {
			bodyLines = stripped;
		} else {
			const folded: string[] = [];
			for (let i = 0; i < stripped.length; i++) {
				const line = stripped[i]!;
				if (line === "") {
					folded.push("\n");
					continue;
				}
				if (i > 0 && stripped[i - 1] !== "") {
					const previous = folded[folded.length - 1];
					if (previous !== undefined) folded[folded.length - 1] = `${previous} ${line}`;
					else folded.push(line);
				} else {
					folded.push(line);
				}
			}
			bodyLines = folded;
		}
		let body = bodyLines.join(style === "literal" ? "\n" : "");
		if (bodyLines.length > 0 && style === "literal") body += "\n";
		if (style === "folded" && bodyLines.length > 0 && !body.endsWith("\n")) body += "\n";
		if (chomp === "strip") return body.replace(/\n+$/, "");
		if (chomp === "keep") return body + "\n".repeat(trailingBlank);
		return body.replace(/\n+$/, "") + (body.length > 0 || trailingBlank > 0 ? "\n" : "");
	};

	const splitKeyValue = (content: string): { keyText: string; rest: string } | null => {
		let i = 0;
		if (content.startsWith('"') || content.startsWith("'")) {
			const quote = content[0]!;
			i++;
			while (i < content.length) {
				if (quote === '"' && content[i] === "\\") {
					i += 2;
					continue;
				}
				if (content[i] === quote) {
					if (quote === "'" && content[i + 1] === "'") {
						i += 2;
						continue;
					}
					i++;
					break;
				}
				i++;
			}
		} else {
			while (i < content.length) {
				if (content[i] === ":") {
					const next = content[i + 1];
					if (next === undefined || next === " " || next === "\t") break;
				}
				i++;
			}
		}
		if (i >= content.length) return null;
		if (content[i] !== ":") return null;
		const keyText = content.slice(0, i);
		let rest = content.slice(i + 1);
		rest = rest.replace(/^[ \t]+/, "");
		return { keyText, rest };
	};

	const gatherFlow = (initial: string): string => {
		// A flow collection may continue on following lines while its brackets are open.
		let text = initial;
		while (flowUnbalanced(text)) {
			if (index >= lines.length) throw new YamlError("unterminated flow collection");
			text += `\n${lines[index]!}`;
			index++;
		}
		return text;
	};

	const parseInline = (rest: string, parentIndent: number): YamlValue => {
		const trimmed = rest.trim();
		if (trimmed === "" || trimmed.startsWith("#")) return null;
		if (trimmed.startsWith("|") || trimmed.startsWith(">")) return parseBlockScalar(parentIndent, trimmed);
		if (trimmed.startsWith("[")) return new FlowParser(gatherFlow(trimmed)).parseStandalone();
		if (trimmed.startsWith("{")) return new FlowParser(gatherFlow(trimmed)).parseStandalone();
		if (trimmed.startsWith('"') || trimmed.startsWith("'")) {
			const parser = new FlowParser(trimmed);
			const value = parser.parseStandalone();
			parser.finish();
			return value;
		}
		if (trimmed.startsWith("&") || trimmed.startsWith("*") || trimmed.startsWith("!")) {
			throw new YamlError("YAML anchors, aliases and tags are not supported");
		}
		// Plain scalar: a comment starts after whitespace.
		let text = trimmed;
		const comment = /(^|[ \t])#/.exec(text);
		if (comment) text = text.slice(0, comment.index).trimEnd();
		return resolvePlain(text);
	};

	const parseSeq = (indent: number): YamlValue[] => {
		const out: YamlValue[] = [];
		while (true) {
			skipIgnorable();
			if (index >= lines.length) break;
			const line = lines[index]!;
			const ind = leadingSpaces(line);
			if (ind !== indent) break;
			const content = line.slice(ind);
			if (!isSeqLine(content)) break;
			index++;
			const after = content.slice(1);
			const rest = (after.startsWith(" ") || after.startsWith("\t") ? after.slice(1) : after).trimStart().trimEnd();
			if (rest === "" || rest.startsWith("#")) {
				skipIgnorable();
				if (index < lines.length) {
					const next = lines[index]!;
					const ni = leadingSpaces(next);
					if (ni > indent) out.push(parseBlock(ni));
					else out.push(null);
				} else out.push(null);
			} else if (rest.startsWith("|") || rest.startsWith(">")) {
				out.push(parseBlockScalar(indent, rest));
			} else {
				out.push(parseInline(rest, indent));
			}
		}
		return out;
	};

	const parseMap = (indent: number): Map<YamlKey, YamlValue> => {
		const map = new Map<YamlKey, YamlValue>();
		while (true) {
			skipIgnorable();
			if (index >= lines.length) break;
			const line = lines[index]!;
			const ind = leadingSpaces(line);
			if (ind < indent) break;
			if (ind > indent) throw new YamlError("unexpected indentation");
			const content = line.slice(ind);
			const kv = splitKeyValue(content);
			if (kv === null) throw new YamlError("expected a mapping entry");
			index++;
			const key = parseKey(kv.keyText);
			const rest = kv.rest;
			let value: YamlValue;
			const trimmed = rest.trim();
			if (trimmed === "" || trimmed.startsWith("#")) {
				skipIgnorable();
				if (index >= lines.length) {
					value = null;
				} else {
					const next = lines[index]!;
					const ni = leadingSpaces(next);
					const nextContent = next.slice(ni);
					if (ni > indent) value = parseBlock(ni);
					else if (ni === indent && isSeqLine(nextContent)) value = parseSeq(indent);
					else value = null;
				}
			} else if (trimmed.startsWith("|") || trimmed.startsWith(">")) {
				value = parseBlockScalar(indent, trimmed);
			} else {
				value = parseInline(rest, indent);
			}
			map.set(key, value);
		}
		return map;
	};

	const parseBlock = (minIndent: number): YamlValue => {
		skipIgnorable();
		if (index >= lines.length) return null;
		const line = lines[index]!;
		const indent = leadingSpaces(line);
		if (indent < minIndent) return null;
		const content = line.slice(indent);
		if (isSeqLine(content)) return parseSeq(indent);
		if (splitKeyValue(content) !== null) return parseMap(indent);
		index++;
		return parseInline(content, indent);
	};

	// Skip document markers and directives at the start.
	skipIgnorable();
	while (index < lines.length && /^(?:---|\.\.\.)\s*$/.test(lines[index]!.trim())) {
		index++;
		skipIgnorable();
	}
	return parseBlock(0);
}

function flowUnbalanced(text: string): boolean {
	let depth = 0;
	let quote: string | undefined;
	for (let i = 0; i < text.length; i++) {
		const ch = text[i]!;
		if (quote !== undefined) {
			if (quote === '"' && ch === "\\") {
				i++;
				continue;
			}
			if (ch === quote) {
				if (quote === "'" && text[i + 1] === "'") {
					i++;
					continue;
				}
				quote = undefined;
			}
			continue;
		}
		if (ch === '"' || ch === "'") quote = ch;
		else if (ch === "[" || ch === "{") depth++;
		else if (ch === "]" || ch === "}") depth--;
	}
	return depth > 0 || quote !== undefined;
}

/** Parses a flow value (`[...]`, `{...}`) or a quoted/plain scalar. */
class FlowParser {
	#text: string;
	#i = 0;

	constructor(text: string) {
		this.#text = text;
	}

	parseStandalone(): YamlValue {
		this.#skip();
		const value = this.#value();
		this.#skip();
		return value;
	}

	finish(): void {
		this.#skip();
		const rest = this.#text.slice(this.#i);
		if (rest !== "" && !rest.startsWith("#")) throw new YamlError("unexpected text after value");
	}

	#skip(): void {
		while (this.#i < this.#text.length) {
			const ch = this.#text[this.#i];
			if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
				this.#i++;
			} else break;
		}
	}

	#value(): YamlValue {
		this.#skip();
		const ch = this.#text[this.#i];
		if (ch === undefined) return null;
		if (ch === "[") return this.#seq();
		if (ch === "{") return this.#map();
		if (ch === '"') return this.#double();
		if (ch === "'") return this.#single();
		return this.#plain();
	}

	#seq(): YamlValue[] {
		this.#i++; // [
		const out: YamlValue[] = [];
		this.#skip();
		if (this.#text[this.#i] === "]") {
			this.#i++;
			return out;
		}
		while (true) {
			this.#skip();
			if (this.#text[this.#i] === "]") {
				this.#i++;
				break;
			}
			out.push(this.#value());
			this.#skip();
			const ch = this.#text[this.#i];
			if (ch === ",") {
				this.#i++;
				continue;
			}
			if (ch === "]") {
				this.#i++;
				break;
			}
			throw new YamlError("expected ',' or ']' in flow sequence");
		}
		return out;
	}

	#map(): Map<YamlKey, YamlValue> {
		this.#i++; // {
		const out = new Map<YamlKey, YamlValue>();
		this.#skip();
		if (this.#text[this.#i] === "}") {
			this.#i++;
			return out;
		}
		while (true) {
			this.#skip();
			if (this.#text[this.#i] === "}") {
				this.#i++;
				break;
			}
			const key = this.#value();
			if (key !== null && typeof key === "object") throw new YamlError("complex mapping key");
			this.#skip();
			if (this.#text[this.#i] !== ":") throw new YamlError("expected ':' in flow mapping");
			this.#i++;
			const value = this.#value();
			out.set(key, value);
			this.#skip();
			const ch = this.#text[this.#i];
			if (ch === ",") {
				this.#i++;
				continue;
			}
			if (ch === "}") {
				this.#i++;
				break;
			}
			throw new YamlError("expected ',' or '}' in flow mapping");
		}
		return out;
	}

	#double(): string {
		this.#i++; // "
		let out = "";
		while (this.#i < this.#text.length) {
			const ch = this.#text[this.#i++]!;
			if (ch === '"') return out;
			if (ch !== "\\") {
				out += ch;
				continue;
			}
			const esc = this.#text[this.#i++];
			if (esc === undefined) throw new YamlError("unterminated escape");
			switch (esc) {
				case "0":
					out += "\0";
					break;
				case "a":
					out += "\x07";
					break;
				case "b":
					out += "\b";
					break;
				case "t":
				case "\t":
					out += "\t";
					break;
				case "n":
					out += "\n";
					break;
				case "v":
					out += "\v";
					break;
				case "f":
					out += "\f";
					break;
				case "r":
					out += "\r";
					break;
				case "e":
					out += "\x1b";
					break;
				case " ":
					out += " ";
					break;
				case '"':
				case "/":
				case "\\":
					out += esc;
					break;
				case "N":
					out += "\u0085";
					break;
				case "_":
					out += "\u00a0";
					break;
				case "L":
					out += "\u2028";
					break;
				case "P":
					out += "\u2029";
					break;
				case "x": {
					const hex = this.#text.slice(this.#i, this.#i + 2);
					if (!/^[0-9a-fA-F]{2}$/.test(hex)) throw new YamlError("bad \\x escape");
					this.#i += 2;
					out += String.fromCharCode(Number.parseInt(hex, 16));
					break;
				}
				case "u":
				case "U": {
					const length = esc === "u" ? 4 : 8;
					const hex = this.#text.slice(this.#i, this.#i + length);
					if (!new RegExp(`^[0-9a-fA-F]{${length}}$`).test(hex)) throw new YamlError("bad unicode escape");
					this.#i += length;
					out += String.fromCodePoint(Number.parseInt(hex, 16));
					break;
				}
				case "\n":
					// Escaped line break: continuation indentation is trimmed by YAML; keep simple.
					this.#skip();
					break;
				default:
					throw new YamlError("unknown escape");
			}
		}
		throw new YamlError("unterminated double-quoted string");
	}

	#single(): string {
		this.#i++; // '
		let out = "";
		while (this.#i < this.#text.length) {
			const ch = this.#text[this.#i++]!;
			if (ch === "'") {
				if (this.#text[this.#i] === "'") {
					out += "'";
					this.#i++;
					continue;
				}
				return out;
			}
			out += ch;
		}
		throw new YamlError("unterminated single-quoted string");
	}

	#plain(): YamlValue {
		const start = this.#i;
		let text = "";
		while (this.#i < this.#text.length) {
			const ch = this.#text[this.#i]!;
			if (ch === "," || ch === "]" || ch === "}") break;
			if (ch === ":") {
				const next = this.#text[this.#i + 1];
				if (
					next === undefined ||
					next === " " ||
					next === "\t" ||
					next === "\n" ||
					next === "," ||
					next === "]" ||
					next === "}"
				)
					break;
			}
			if (ch === "#" && (this.#i === start || /\s/.test(this.#text[this.#i - 1] ?? ""))) break;
			text += ch;
			this.#i++;
		}
		text = text.trim();
		if (text === "") return null;
		return resolvePlain(text);
	}
}

function resolvePlain(text: string): YamlValue {
	if (text === "null" || text === "Null" || text === "NULL" || text === "~") return null;
	if (text === "true" || text === "True" || text === "TRUE") return true;
	if (text === "false" || text === "False" || text === "FALSE") return false;
	if (/^[+-]?(?:0|[1-9][0-9_]*)$/.test(text)) {
		const value = Number(text.replaceAll("_", ""));
		if (Number.isFinite(value)) return value;
	}
	if (/^0o[0-7_]+$/.test(text)) {
		const value = Number.parseInt(text.slice(2).replaceAll("_", ""), 8);
		if (Number.isFinite(value)) return value;
	}
	if (/^0x[0-9a-fA-F_]+$/.test(text)) {
		const value = Number.parseInt(text.slice(2).replaceAll("_", ""), 16);
		if (Number.isFinite(value)) return value;
	}
	if (/^[+-]?(?:\.[0-9][0-9_]*|[0-9][0-9_]*(?:\.[0-9_]*)?)(?:[eE][+-]?[0-9][0-9_]*)?$/.test(text)) {
		const value = Number(text.replaceAll("_", ""));
		if (Number.isFinite(value)) return value;
	}
	if (
		text === ".inf" ||
		text === ".Inf" ||
		text === ".INF" ||
		text === "+.inf" ||
		text === "+.Inf" ||
		text === "+.INF"
	)
		return Number.POSITIVE_INFINITY;
	if (text === "-.inf" || text === "-.Inf" || text === "-.INF") return Number.NEGATIVE_INFINITY;
	if (text === ".nan" || text === ".NaN" || text === ".NAN") return Number.NaN;
	return text;
}

const RESERVED = new Set(["true", "false", "null", "yes", "no", "on", "off", "y", "n", "nan", "inf"]);

/** Whether a normalized tag must be quoted in YAML to stay a string in every reader. */
export function yamlTagNeedsQuote(tag: string): boolean {
	const lower = tag.toLowerCase();
	if (RESERVED.has(lower)) return true;
	// Numeric-looking scalars (YAML 1.1/1.2 ints, floats and exponents, with underscores).
	if (/^[0-9][0-9_]*$/.test(tag)) return true;
	if (/^0[xX][0-9a-fA-F_]+$/.test(tag)) return true;
	if (/^0[bB][01_]+$/.test(tag)) return true;
	if (/^0[oO][0-7_]+$/.test(tag)) return true;
	if (/^[0-9][0-9_]*(?:\.[0-9_]*)?(?:[eE][+-]?[0-9_]+)?$/.test(tag)) return true;
	return false;
}

/** `maki.yaml.encode({ tags = tags })` for the normalized tag list maki memory writes. */
export function encodeTagsYaml(tags: readonly string[]): string {
	const lines = ["tags:"];
	for (const tag of tags) {
		lines.push(yamlTagNeedsQuote(tag) ? `- "${tag}"` : `- ${tag}`);
	}
	return `${lines.join("\n")}\n`;
}

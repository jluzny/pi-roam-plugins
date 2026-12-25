// Maki's memory behaviour in TypeScript: paths, frontmatter, caps, tagging,
// validation, listing and the note file operations. Filesystem access goes
// through MemoryFs so tests can inject read failures; the default NodeFs
// implementation uses synchronous node:fs calls.

import {
	appendFileSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	rmSync,
	type Stats,
	statSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve as resolvePath } from "node:path";
import { encodeTagsYaml, parseYaml } from "./yaml.ts";

export const MAX_TAGS = 50;
export const MAX_FILE_BYTES = 20 * 1024;
export const CAP_HINT_REWRITE = "rewrite the memory to fit under the cap";
export const CAP_HINT_NARROW = "narrow tags or read files by path";
export const CAP_HINT_FILTER = "filter `list` by `tags`";
export const NO_MEMORIES_MSG = "No memories yet.";
export const TAGS_FROM_STEM = "none, indexed under the filename stem";
export const REPLACE_GATED_FMT =
	"memory already holds %d bytes: use append to add to it or edit to change part of it, or pass force = true to replace the whole memory";
const MAX_TAG_LEN = 64;
const MAX_REJECT_DISPLAY = 64;
const SIZE_UNIT = 1024;
const DETAIL_SEP = "·";
const TAG_STYLE = "keybind_section";
const SIZE_STYLE = "dim";
const WRITE_REJECT_PREFIX = "invalid tag(s) rejected: ";
const READ_REJECT_PREFIX = "warning: ignored invalid tag(s): ";
const UNREADABLE_PREFIX = "warning: unreadable memory files: ";
const EDIT_HINT = "Notes are plain files; to change one, use `edit` on ";
const NO_MATCH_MSG = "no memory files matched any of the given tags; use `list` to see available tags";
const PRUNE_ADVISORY = `Consider removing or consolidating stale memories to stay under ${MAX_TAGS} tags.`;
const APPEND_TAGS_KEPT =
	"kept the tags the memory already has: `tags` and any frontmatter in `content` only head a new memory, and `write` retags one";

function appendOverCap(path: string, size: number): string {
	return (
		`appending to ${path} would make it ${size} bytes, over the ${MAX_FILE_BYTES} byte cap: ` +
		"condense it with `write` using `force = true` or start a new memory"
	);
}

const COMMANDS = ["list", "read", "write", "append", "delete"] as const;
const VALID_COMMANDS = new Set<string>(COMMANDS);

/** Byte length of `text` in UTF-8, as Lua `#text` counts bytes. */
export function byteLength(text: string): number {
	return Buffer.byteLength(text, "utf8");
}

/** 64-bit FNV-1a, as 16 lowercase hex digits (big-endian, hi then lo). */
export function fnv1a64(data: string | Uint8Array): string {
	const bytes = typeof data === "string" ? Buffer.from(data, "utf8") : data;
	let hash = 0xcbf29ce484222325n;
	for (const byte of bytes) {
		hash ^= BigInt(byte);
		hash = BigInt.asUintN(64, hash * 0x100000001b3n);
	}
	return hash.toString(16).padStart(16, "0");
}

/** Maki's project folder id: basename of `path` (or `root`), dash, FNV-1a 64 hex. */
export function projectId(path: string): string {
	const base = basename(path) || "root";
	return `${base}-${fnv1a64(path)}`;
}

/** Absolute, lexically normalized path with `..` and `.` resolved (no filesystem). */
export function normalizeLexical(path: string): string {
	return resolvePath(path);
}

function luaToString(value: unknown): string {
	if (value === undefined || value === null) return "nil";
	if (typeof value === "string") return value;
	if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") return String(value);
	return "table: 0x0";
}

/** Coerces a tag value the way normalize_tag does: lower-case, non-alnum runs to `_`, trim, at most 64. */
export function normalizeTag(raw: unknown): string | null {
	if (raw === undefined || raw === null) return null;
	const lowered = luaToString(raw).toLowerCase();
	let s = lowered
		.replace(/[^a-z0-9]+/g, "_")
		.replace(/^_+/, "")
		.replace(/_+$/, "");
	if (s === "") return null;
	s = s.slice(0, MAX_TAG_LEN);
	return s;
}

export function normalizeTags(list: readonly unknown[]): {
	normalized: string[];
	rejected: string[];
	coerced: string[];
} {
	const seen = new Set<string>();
	const normalized: string[] = [];
	const rejected: string[] = [];
	const coerced: string[] = [];
	for (const t of list) {
		const n = normalizeTag(t);
		if (n !== null) {
			if (!seen.has(n)) {
				seen.add(n);
				normalized.push(n);
			}
			const raw = luaToString(t);
			if (n !== raw) coerced.push(`${raw} -> ${n}`);
		} else {
			rejected.push(luaToString(t));
		}
	}
	return { normalized, rejected, coerced };
}

export function formatRejected(rejected: readonly string[] | null | undefined): string | null {
	if (!rejected || rejected.length === 0) return null;
	const out = rejected.map((value) =>
		value.length > MAX_REJECT_DISPLAY ? `${value.slice(0, MAX_REJECT_DISPLAY)}...` : value,
	);
	return out.join(", ");
}

function stemTag(path: string): string {
	const base = basename(path) || path;
	let stem = base.replace(/\.[^.]*$/, "");
	if (stem === "") stem = base;
	return normalizeTag(stem) ?? "untagged";
}

export function validateInput(input: Record<string, unknown>, dir?: string | null): string | null {
	const cmd = input.command;
	const hasPath = input.path !== undefined && input.path !== null && input.path !== "";
	if (typeof cmd !== "string" || !VALID_COMMANDS.has(cmd)) {
		let msg = `unknown command '${luaToString(cmd)}'. Valid commands: ${COMMANDS.join(", ")}`;
		if (dir) msg += `. ${EDIT_HINT}${join(dir, hasPath ? String(input.path) : "<name>")}`;
		return msg;
	}
	if (input.tags !== undefined && input.tags !== null && !Array.isArray(input.tags)) {
		return "'tags' must be an array";
	}
	const hasTags = Array.isArray(input.tags) && input.tags.length > 0;
	if (cmd === "read") {
		if (hasPath && hasTags) return "provide 'path' or 'tags', not both";
		if (!hasPath && !hasTags) return "'path' or 'tags' is required for read";
	} else if (cmd === "write" || cmd === "append") {
		if (!hasPath) return `'path' is required for ${cmd}`;
		const content = input.content as unknown;
		// Lua truthiness: nil and false are falsy; empty string and 0 are truthy.
		if (content === undefined || content === null || content === false) {
			return `'content' is required for ${cmd}`;
		}
	} else if (cmd === "delete") {
		if (!hasPath) return "'path' is required for delete";
	}
	return null;
}

function mergeAdvisory(parts: string[], note: string | null | undefined, stripped: boolean, adopted: boolean): string {
	if (note) parts.push(note);
	if (stripped) {
		if (adopted) parts.push("used the tags from the frontmatter in `content`. Pass `tags` instead");
		else parts.push("removed the frontmatter from `content`. The `tags` argument is what tags a note");
	}
	return parts.length > 0 ? `. ${parts.join(". ")}` : "";
}

function normalizeToWant(rawTags: readonly unknown[]): {
	want: Set<string> | null;
	warning: string | null;
	error: string | null;
} {
	const { normalized, rejected } = normalizeTags(rawTags);
	const r = formatRejected(rejected);
	if (normalized.length === 0) {
		return {
			want: null,
			warning: null,
			error: `no valid tags after normalization${r ? `; rejected: ${r}` : ""}`,
		};
	}
	return {
		want: new Set(normalized),
		warning: r ? READ_REJECT_PREFIX + r : null,
		error: null,
	};
}

export function validateWriteTags(rawTags: readonly unknown[]): {
	normalized: string[];
	error: string | null;
	note: string | null;
} {
	const { normalized, rejected, coerced } = normalizeTags(rawTags);
	const r = formatRejected(rejected);
	if (r) return { normalized: [], error: WRITE_REJECT_PREFIX + r, note: null };
	return {
		normalized,
		error: null,
		note: coerced.length > 0 ? `normalized: ${coerced.join(", ")}` : null,
	};
}

function isMapping(value: unknown): value is Map<unknown, unknown> {
	if (!(value instanceof Map)) return false;
	for (const key of value.keys()) if (typeof key === "string") return true;
	return false;
}

/** Maki's parse_frontmatter: returns [frontmatter mapping or null, body]. */
export function parseFrontmatter(content: string): [Map<unknown, unknown> | null, string] {
	const open = /^[ \t\n\v\f\r]*---\n([\s\S]*)$/.exec(content);
	if (!open) return [null, content];
	const rest = open[1]!;
	const endPos = rest.indexOf("\n---");
	if (endPos < 0) return [null, content];
	let fm: unknown;
	try {
		fm = parseYaml(rest.slice(0, endPos));
	} catch {
		return [null, content];
	}
	if (!isMapping(fm)) return [null, content];
	const after = rest.slice(endPos + 4);
	const trimmed = after.replace(/^[ \t\n\v\f\r]*/, "").replace(/[ \t\n\v\f\r]*$/, "");
	return [fm, trimmed];
}

export function extractTags(frontmatter: unknown): string[] | null {
	if (!(frontmatter instanceof Map)) return null;
	const rawValue = frontmatter.get("tags");
	const raw: unknown = typeof rawValue === "string" ? [rawValue] : rawValue;
	if (!Array.isArray(raw)) return null;
	const out = normalizeTags(raw).normalized;
	return out.length > 0 ? out : null;
}

export function tagsForFile(
	path: string,
	content: string | null | undefined,
	readErr?: string | null,
): [string[], string | null] {
	if (content !== null && content !== undefined) {
		const tags = takeFrontmatter(content).tags;
		if (tags !== null) return [tags, null];
	}
	const fallback =
		readErr != null && readErr !== "" ? readErr : content === null || content === undefined ? "read error" : null;
	return [[stemTag(path)], fallback];
}

export function encodeFrontmatter(tags: readonly string[]): string {
	if (tags.length === 0) return "";
	return `---\n${encodeTagsYaml(tags)}---\n`;
}

/** Peels every leading YAML frontmatter block; tags are the normalized union in order. */
export function takeFrontmatter(content: string): {
	tags: string[] | null;
	body: string;
	stripped: boolean;
} {
	const raw: unknown[] = [];
	let body = content;
	let stripped = false;
	for (;;) {
		const [fm, rest] = parseFrontmatter(body);
		if (!isMapping(fm) || fm.size === 0) {
			if (raw.length === 0) return { tags: null, body, stripped };
			return { tags: normalizeTags(raw).normalized, body, stripped };
		}
		stripped = true;
		const tags = extractTags(fm);
		if (tags) raw.push(...tags);
		body = rest;
	}
}

export function advisorySuffix(note: string | null | undefined, stripped: boolean, adopted: boolean): string {
	return mergeAdvisory([], note, stripped, adopted);
}

function bytesOf(text: string): Buffer {
	return Buffer.from(text, "utf8");
}

export function capReadOutput(s: string, hint: string, ctx?: { output_mode?: () => string } | null): string {
	if ((ctx?.output_mode && ctx.output_mode() === "full") || byteLength(s) <= MAX_FILE_BYTES) {
		return s;
	}
	const bytes = bytesOf(s);
	let cut = MAX_FILE_BYTES;
	while (cut > 0) {
		const b = bytes[cut];
		if (b === undefined || b < 0x80 || b >= 0xc0) break;
		cut--;
	}
	return `${bytes.subarray(0, cut).toString("utf8")}\n... (output truncated at ${MAX_FILE_BYTES} bytes; ${hint})`;
}

export function validateWriteSize(content: string): string | null {
	const size = byteLength(content);
	if (size > MAX_FILE_BYTES) {
		return `content exceeds ${MAX_FILE_BYTES} bytes (got ${size}); split the memory or trim to stay under the cap`;
	}
	return null;
}

export function checkReplaceGate(existing: { size: number } | null | undefined, force: unknown): string | null {
	if (existing && existing.size > 0 && !force) {
		return REPLACE_GATED_FMT.replace("%d", String(existing.size));
	}
	return null;
}

export function formatSize(bytes: number): string {
	return bytes < SIZE_UNIT ? `${bytes}B` : `${(bytes / SIZE_UNIT).toFixed(1)}K`;
}

export function detailParts(
	size: number,
	tags: readonly string[] | null | undefined,
): Array<[string, string] & { elastic?: boolean }> {
	const sizeText = formatSize(size);
	if (!tags || tags.length === 0) return [[sizeText, SIZE_STYLE]];
	const tagPart: [string, string] & { elastic?: boolean } = [tags.join(", "), TAG_STYLE];
	tagPart.elastic = true;
	return [tagPart, [` ${DETAIL_SEP} ${sizeText}`, SIZE_STYLE]];
}

export function groupByTag(
	files: readonly { name: string; size: number; tags: readonly string[] }[],
): Array<{ tag: string; files: Array<{ name: string; size: number }> }> {
	const byTag = new Map<string, { tag: string; files: Array<{ name: string; size: number }> }>();
	const groups: Array<{ tag: string; files: Array<{ name: string; size: number }> }> = [];
	for (const f of files) {
		for (const t of f.tags) {
			let g = byTag.get(t);
			if (!g) {
				g = { tag: t, files: [] };
				byTag.set(t, g);
				groups.push(g);
			}
			g.files.push({ name: f.name, size: f.size });
		}
	}
	groups.sort((a, b) => {
		if (a.files.length === b.files.length) return a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0;
		return b.files.length - a.files.length;
	});
	return groups;
}

export function formatTagLineFromGroups(
	groups: readonly { tag: string; files: readonly unknown[] }[],
	warnings: readonly string[],
	maxTags: number,
): string | null {
	if (groups.length === 0 && warnings.length === 0) return null;
	const tags = groups.map((g) => g.tag);
	let line = tags.slice(0, Math.min(tags.length, maxTags)).join(", ");
	if (tags.length > maxTags) {
		line += ` ... (${tags.length - maxTags} tags omitted; use \`list\` to see all)`;
	}
	if (warnings.length > 0) {
		line = `${line.length > 0 ? `${line} ` : ""}(unreadable: ${warnings.length})`;
	}
	return line;
}

function joinParts(sep: string, ...values: Array<string | null | undefined>): string {
	return values.filter((v): v is string => v !== null && v !== undefined).join(sep);
}

function combineUnreadable(warnings: readonly string[]): string | null {
	if (warnings.length === 0) return null;
	return UNREADABLE_PREFIX + warnings.join(", ");
}

function hasWantedTag(tags: readonly string[], want: ReadonlySet<string>): boolean {
	for (const t of tags) if (want.has(t)) return true;
	return false;
}

// --- filesystem abstraction -------------------------------------------------

export type DirEntry = { name: string; file: boolean; directory?: boolean };
export type FileMeta = { size: number; mtime: string };

export interface MemoryFs {
	read(path: string): { ok: true; content: string } | { ok: false; error: string };
	readdir(dir: string): DirEntry[] | null;
	metadata(path: string): FileMeta | null;
	write(path: string, content: string): string | null;
	append(path: string, content: string): string | null;
	mkdir(path: string): string | null;
	rm(path: string): string | null;
	exists(path: string): boolean;
	isFile(path: string): boolean;
}

function errorText(error: unknown): string {
	if (error instanceof Error) return error.message;
	return String(error);
}

export class NodeFs implements MemoryFs {
	read(path: string): { ok: true; content: string } | { ok: false; error: string } {
		try {
			return { ok: true, content: readFileSync(path, "utf8") };
		} catch (error) {
			return { ok: false, error: errorText(error) };
		}
	}

	readdir(dir: string): DirEntry[] | null {
		try {
			return readdirSync(dir, { withFileTypes: true }).map((entry) => ({
				name: entry.name,
				file: entry.isFile(),
				directory: entry.isDirectory(),
			}));
		} catch {
			return null;
		}
	}

	metadata(path: string): FileMeta | null {
		try {
			const st = statSync(path, { bigint: true });
			return { size: Number(st.size), mtime: st.mtimeNs.toString() };
		} catch {
			return null;
		}
	}

	write(path: string, content: string): string | null {
		try {
			writeFileSync(path, content, "utf8");
			return null;
		} catch (error) {
			return errorText(error);
		}
	}

	append(path: string, content: string): string | null {
		try {
			appendFileSync(path, content, "utf8");
			return null;
		} catch (error) {
			return errorText(error);
		}
	}

	mkdir(path: string): string | null {
		try {
			mkdirSync(path, { recursive: true });
			return null;
		} catch (error) {
			return errorText(error);
		}
	}

	rm(path: string): string | null {
		try {
			rmSync(path);
			return null;
		} catch (error) {
			return errorText(error);
		}
	}

	exists(path: string): boolean {
		try {
			statSync(path);
			return true;
		} catch {
			return false;
		}
	}

	isFile(path: string): boolean {
		try {
			return statSync(path).isFile();
		} catch {
			return false;
		}
	}
}

// --- symlink-aware path resolution -----------------------------------------

/**
 * Resolves every existing component through symlinks, following a dangling
 * symlink by hand (writes follow it too) and leaving a non-existent tail
 * lexically. Returns null for a loop or unreadable link.
 */
export function canonicalizePath(path: string, hops = 0): string | null {
	if (hops > 40) return null;
	const parts = path.split("/");
	const current: string[] = [];
	let missing = false;
	let i = 0;
	while (i < parts.length) {
		const part = parts[i++]!;
		if (part === "" || part === ".") continue;
		if (part === "..") {
			if (current.length > 0) current.pop();
			continue;
		}
		if (missing) {
			current.push(part);
			continue;
		}
		const next = `/${[...current, part].join("/")}`;
		let st: Stats;
		try {
			st = lstatSync(next);
		} catch {
			missing = true;
			current.push(part);
			continue;
		}
		if (st.isSymbolicLink()) {
			let target: string;
			try {
				target = readlinkSync(next);
			} catch {
				return null;
			}
			const remaining = parts.slice(i).join("/");
			const combined = target.startsWith("/")
				? remaining === ""
					? target
					: `${target}/${remaining}`
				: `/${[...current, target, remaining].filter((p) => p !== "").join("/")}`;
			return canonicalizePath(combined, hops + 1);
		}
		current.push(part);
	}
	return `/${current.join("/")}`;
}

/** Maki's safe_resolve plus symlink resolution: refuses anything leaving the memory folder. */
export function safeResolve(memoriesDir: string, relative: string | null | undefined): [string | null, string | null] {
	if (relative === null || relative === undefined || relative === "") return [null, "path is required"];
	if (typeof relative !== "string") return [null, "path is required"];
	const first = relative.slice(0, 1);
	if (relative.includes("\0") || first === "/" || first === "\\" || /^[A-Za-z]:/.test(relative)) {
		return [null, "path must be relative"];
	}
	const normBase = normalizeLexical(memoriesDir);
	const joined = join(memoriesDir, relative);
	const resolved = normalizeLexical(joined);
	const sep = normBase.includes("\\") ? "\\" : "/";
	const prefix = normBase.endsWith(sep) ? normBase : normBase + sep;
	if (!resolved.startsWith(prefix)) {
		return [null, "path traversal outside memories directory is not allowed"];
	}
	// Resolve symlinks before trusting the containment check: a link inside
	// the folder must not let reads, writes or deletes leave it.
	const canonBase = canonicalizePath(normBase);
	const canonTarget = canonicalizePath(resolved);
	if (canonBase === null || canonTarget === null) {
		return [null, "path traversal outside memories directory is not allowed"];
	}
	const canonPrefix = canonBase.endsWith("/") ? canonBase : `${canonBase}/`;
	if (!canonTarget.startsWith(canonPrefix)) {
		return [null, "path traversal outside memories directory is not allowed"];
	}
	return [canonTarget, null];
}

/** Maki's state directory (`~/.local/state/maki`, or `$XDG_STATE_HOME/maki`). */
export function makiStateDir(env: NodeJS.ProcessEnv = process.env): string | null {
	const home = env.HOME || homedir();
	if (!home) return null;
	const xdg = env.XDG_STATE_HOME;
	const stateHome = xdg?.startsWith("/") ? xdg : join(home, ".local", "state");
	return join(stateHome, "maki");
}

/** Nearest ancestor of `folder` holding `.git` (file or directory), else the folder. */
export function findGitRoot(folder: string, fs: MemoryFs): string {
	const absolute = resolvePath(folder);
	let start = absolute;
	if (fs.isFile(absolute) || !fs.exists(absolute)) start = dirname(absolute) || absolute;
	let dir = start;
	for (;;) {
		if (fs.exists(join(dir, ".git"))) return dir;
		const parent = dirname(dir);
		if (parent === dir) return start;
		dir = parent;
	}
}

export function projectMemoryDir(folder: string, stateDir: string, fs: MemoryFs): string {
	const root = findGitRoot(folder, fs);
	return join(stateDir, "projects", projectId(root), "memories");
}

export const NOT_ON_THIS_DEVICE = "memory is not available there: this tool only works on This device";

/** Resolve the memory folder for a conversation's location, with maki's error order and the device check. */
export function resolveMemoryForLocation(
	location: { readonly machine: string; readonly folder: string } | undefined,
	device: string | null,
	stateDir: string | null,
	fs: MemoryFs,
): { dir: string | null; err: string | null } {
	if (stateDir === null) return { dir: null, err: "cannot resolve state dir" };
	if (location === undefined) return { dir: null, err: "cannot resolve project dir" };
	if (device === null || location.machine !== device) return { dir: null, err: NOT_ON_THIS_DEVICE };
	return { dir: projectMemoryDir(location.folder, stateDir, fs), err: null };
}

// --- memory store -----------------------------------------------------------

export type ListContext = { output_mode?: () => string } | null | undefined;

export class MemoryStore {
	readonly fs: MemoryFs;
	readonly cache: boolean;
	#tagCache = new Map<string, { mtime: string; size: number; tags: string[] }>();

	constructor(fs: MemoryFs = new NodeFs(), options: { cache?: boolean } = {}) {
		this.fs = fs;
		this.cache = options.cache !== false;
	}

	fileEntries(dir: string): Array<{ name: string; size: number; mtime: string }> {
		const files: Array<{ name: string; size: number; mtime: string }> = [];
		const entries = this.fs.readdir(dir) ?? [];
		for (const entry of entries) {
			if (!entry.file) continue;
			const meta = this.fs.metadata(join(dir, entry.name));
			if (meta) files.push({ name: entry.name, size: meta.size, mtime: meta.mtime });
		}
		files.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
		return files;
	}

	readTags(dir: string, name: string): [string[], string | null] {
		const read = this.fs.read(join(dir, name));
		const content = read.ok ? read.content : null;
		const warn = read.ok ? null : read.error;
		return tagsForFile(name, content, warn);
	}

	cachedTags(dir: string, name: string, size: number, mtime: string): [string[], string | null] {
		const key = join(dir, name);
		const cached = this.#tagCache.get(key);
		if (cached && cached.mtime === mtime && cached.size === size) {
			return [cached.tags, null];
		}
		const [tags, warn] = this.readTags(dir, name);
		if (!warn && this.cache) this.#tagCache.set(key, { mtime, size, tags });
		return [tags, warn];
	}

	/** Name-sorted files with tags in frontmatter order; unreadable files become warnings. */
	filesWithTags(dir: string): [Array<{ name: string; size: number; tags: string[] }>, string[]] {
		const files: Array<{ name: string; size: number; tags: string[] }> = [];
		const warnings: string[] = [];
		for (const f of this.fileEntries(dir)) {
			const [tags, warn] = this.cachedTags(dir, f.name, f.size, f.mtime);
			if (warn) warnings.push(`${f.name}: ${warn}`);
			else files.push({ name: f.name, size: f.size, tags });
		}
		return [files, warnings];
	}

	groupedTags(dir: string): [Array<{ tag: string; files: Array<{ name: string; size: number }> }>, string[]] {
		const [files, warnings] = this.filesWithTags(dir);
		return [groupByTag(files), warnings];
	}

	formatTagLine(dir: string, maxTags: number): string | null {
		const [groups, warnings] = this.groupedTags(dir);
		return formatTagLineFromGroups(groups, warnings, maxTags);
	}

	matchingEntries(
		dir: string,
		want: ReadonlySet<string>,
	): [Array<{ name: string; content: string; size: number }>, string[]] {
		const matches: Array<{ name: string; content: string; size: number }> = [];
		const warnings: string[] = [];
		for (const f of this.fileEntries(dir)) {
			const [tags, warn] = this.cachedTags(dir, f.name, f.size, f.mtime);
			if (warn) warnings.push(`${f.name}: ${warn}`);
			else if (hasWantedTag(tags, want)) {
				const read = this.fs.read(join(dir, f.name));
				if (read.ok) matches.push({ name: f.name, content: read.content, size: f.size });
				else warnings.push(`${f.name}: ${read.error}`);
			}
		}
		return [matches, warnings];
	}

	formatList(dir: string, rawTags?: readonly unknown[] | null, ctx?: ListContext): [string | null, string | null] {
		let want: Set<string> | null = null;
		let warning: string | null = null;
		if (rawTags && rawTags.length > 0) {
			const result = normalizeToWant(rawTags);
			if (result.error) return [null, result.error];
			want = result.want;
			warning = result.warning;
		}
		const [groups, readWarnings] = this.groupedTags(dir);
		const unreadable = combineUnreadable(readWarnings);
		if (groups.length === 0 && !want) {
			return [joinParts("\n", unreadable, NO_MEMORIES_MSG), null];
		}
		const lines: string[] = [];
		let matched = 0;
		for (const g of groups) {
			if (!want || want.has(g.tag)) {
				matched++;
				lines.push(`${g.tag} (${g.files.length})`);
				for (const f of g.files) lines.push(`  - ${f.name} (${f.size} bytes)`);
				lines.push("");
			}
		}
		if (matched === 0) {
			return [joinParts("\n", warning, unreadable, NO_MATCH_MSG), null];
		}
		let body = capReadOutput(lines.join("\n"), CAP_HINT_FILTER, ctx);
		if (!want && groups.length > MAX_TAGS) body += `\n${PRUNE_ADVISORY}`;
		return [joinParts("\n", warning, unreadable, body), null];
	}

	formatRead(dir: string, rawTags: readonly unknown[], ctx?: ListContext): [string | null, string | null] {
		const wantResult = normalizeToWant(rawTags);
		if (wantResult.error) return [null, wantResult.error];
		const [matches, readWarnings] = this.matchingEntries(dir, wantResult.want!);
		const parts = matches.map((m) => formatReadEntry(m.name, m.size, m.content));
		const hint = parts.length <= 1 ? CAP_HINT_REWRITE : CAP_HINT_NARROW;
		const body = parts.length > 0 ? capReadOutput(parts.join("\n\n"), hint, ctx) : NO_MATCH_MSG;
		return [joinParts("\n\n", wantResult.warning, combineUnreadable(readWarnings), body), null];
	}

	readNote(
		dir: string,
		path: string | null | undefined,
		ctx?: ListContext,
	): [string | null, string | null, (string | null)?] {
		const [filePath, err] = safeResolve(dir, path);
		if (!filePath) return [null, err, null];
		const read = this.fs.read(filePath);
		if (!read.ok) return [null, `read error: ${read.error}`, null];
		const formatted = capReadOutput(
			formatReadEntry(path as string, byteLength(read.content), read.content),
			CAP_HINT_REWRITE,
			ctx,
		);
		return [formatted, null, formatted];
	}

	writeNote(
		dir: string,
		path: string | null | undefined,
		content: string,
		tags: readonly unknown[] | null | undefined,
		force: unknown,
		ctx?: ListContext,
	): [{ llm_output: string; body: string } | null, string | null] {
		void ctx;
		const [filePath, err] = safeResolve(dir, path);
		if (!filePath) return [null, err];
		const pathText = path as string;
		const peeled = takeFrontmatter(content);
		const body = peeled.body;
		const sizeErr = validateWriteSize(body);
		if (sizeErr) return [null, sizeErr];
		const explicit = Array.isArray(tags) && tags.length > 0;
		const adopted = !explicit && peeled.tags !== null;
		const tagInput = explicit ? tags : (peeled.tags ?? []);
		const { normalized, error: tagErr, note } = validateWriteTags(tagInput);
		if (tagErr) return [null, tagErr];
		const full = encodeFrontmatter(normalized) + body;
		const mkdirErr = this.fs.mkdir(dir);
		if (mkdirErr) return [null, `write error: ${mkdirErr}`];
		const existing = this.fs.metadata(filePath);
		const gateErr = checkReplaceGate(existing, force);
		if (gateErr) return [null, gateErr];
		const writeErr = this.fs.write(filePath, full);
		if (writeErr) return [null, `write error: ${writeErr}`];
		const head = existing
			? `replaced ${pathText} (${existing.size} -> ${byteLength(full)} bytes, tags: `
			: `wrote ${pathText} (tags: `;
		const tagText = normalized.length > 0 ? normalized.join(", ") : TAGS_FROM_STEM;
		const output = `${head + tagText})${advisorySuffix(note, peeled.stripped, adopted)}`;
		return [{ llm_output: output, body }, null];
	}

	appendNote(
		dir: string,
		path: string | null | undefined,
		content: string,
		tags: readonly unknown[] | null | undefined,
	): [{ llm_output: string; body: string } | null, string | null] {
		const [filePath, err] = safeResolve(dir, path);
		if (!filePath) return [null, err];
		const pathText = path as string;
		const peeled = takeFrontmatter(content);
		const body = peeled.body;
		const stripped = peeled.stripped;
		const sizeErr = validateWriteSize(body);
		if (sizeErr) return [null, sizeErr];
		const mkdirErr = this.fs.mkdir(dir);
		if (mkdirErr) return [null, `append error: ${mkdirErr}`];

		const read = this.fs.read(filePath);
		const onDisk = read.ok ? read.content : null;
		const explicit = Array.isArray(tags) && tags.length > 0;
		const wanted = explicit ? tags : peeled.tags;
		let head = "";
		let note: string | null = null;
		let tagstr = "";
		let chunk = body;
		let strippedOut = stripped;
		if (onDisk !== null) {
			const kept = takeFrontmatter(onDisk).tags;
			tagstr = kept && kept.length > 0 ? kept.join(", ") : TAGS_FROM_STEM;
			if (wanted !== null && wanted !== undefined) {
				note = APPEND_TAGS_KEPT;
				strippedOut = false;
			}
			if (!onDisk.endsWith("\n")) chunk = `\n${chunk}`;
		} else {
			const validated = validateWriteTags(wanted ?? []);
			if (validated.error) return [null, validated.error];
			head = encodeFrontmatter(validated.normalized);
			note = validated.note;
			tagstr = validated.normalized.length > 0 ? validated.normalized.join(", ") : TAGS_FROM_STEM;
		}
		if (!chunk.endsWith("\n")) chunk += "\n";
		const size = (onDisk !== null ? byteLength(onDisk) : 0) + byteLength(head) + byteLength(chunk);
		if (size > MAX_FILE_BYTES) return [null, appendOverCap(pathText, size)];
		const appendErr = this.fs.append(filePath, head + chunk);
		if (appendErr) return [null, `append error: ${appendErr}`];
		const out = `appended ${pathText} (${onDisk !== null ? "now " : "created, "}${size} bytes; tags: ${tagstr})`;
		const adopted = !explicit && peeled.tags !== null;
		return [
			{
				llm_output: out + advisorySuffix(note, strippedOut, adopted),
				body,
			},
			null,
		];
	}

	deleteNote(dir: string, path: string | null | undefined): [string | null, string | null] {
		const [filePath, err] = safeResolve(dir, path);
		if (!filePath) return [null, err];
		if (!this.fs.metadata(filePath)) return [null, `'${path}' does not exist`];
		const rmErr = this.fs.rm(filePath);
		if (rmErr) return [null, `delete error: ${rmErr}`];
		return [`deleted ${path}`, null];
	}
}

export function formatReadEntry(name: string, size: number, content: string): string {
	const peeled = takeFrontmatter(content);
	let header = `${name} (${size} bytes)`;
	if (peeled.tags) header += ` [${peeled.tags.join(", ")}]`;
	return `${header}\n\n${peeled.body}`;
}

export function formatReadEntryFor(_store: MemoryStore, name: string, content: string): string {
	return formatReadEntry(name, byteLength(content), content);
}

/** Runs the memory tool dispatch once the directory has been resolved (or its error). */
export function executeMemory(
	input: Record<string, unknown>,
	dir: string | null,
	dirErr: string | null,
	store: MemoryStore,
	ctx?: ListContext,
): { llm_output: string; is_error?: boolean; body?: string } {
	let normalizedInput = input;
	if (typeof input.tags === "string") normalizedInput = { ...input, tags: [input.tags] };
	const verr = validateInput(normalizedInput, dir);
	if (verr) return { llm_output: `error: ${verr}`, is_error: true };
	if (!dir) return { llm_output: `error: ${dirErr ?? "cannot resolve project dir"}`, is_error: true };
	const cmd = normalizedInput.command as string;
	const tags = normalizedInput.tags as unknown[] | undefined;
	let result: { llm_output: string; body?: string } | string | null = null;
	let err: string | null = null;
	if (cmd === "list") {
		const [out, e] = store.formatList(dir, tags, ctx);
		result = out;
		err = e;
	} else if (cmd === "read") {
		if (tags && tags.length > 0) {
			const [out, e] = store.formatRead(dir, tags, ctx);
			result = out;
			err = e;
		} else {
			const [out, e, body] = store.readNote(dir, normalizedInput.path as string, ctx);
			result = out !== null ? { llm_output: out, body: body ?? undefined } : null;
			err = e;
		}
	} else if (cmd === "write") {
		const [out, e] = store.writeNote(
			dir,
			normalizedInput.path as string,
			normalizedInput.content as string,
			tags,
			normalizedInput.force,
			ctx,
		);
		result = out;
		err = e;
	} else if (cmd === "append") {
		const [out, e] = store.appendNote(dir, normalizedInput.path as string, normalizedInput.content as string, tags);
		result = out;
		err = e;
	} else if (cmd === "delete") {
		const [out, e] = store.deleteNote(dir, normalizedInput.path as string);
		result = out;
		err = e;
	}
	if (err) return { llm_output: `error: ${err}`, is_error: true };
	if (cmd === "list" || cmd === "read") {
		const prefix = `dir: ${dir}\n\n`;
		if (typeof result === "string") return { llm_output: prefix + result };
		if (result && typeof result === "object") {
			return { ...result, llm_output: prefix + result.llm_output };
		}
		return { llm_output: prefix, body: undefined };
	}
	if (typeof result === "string") return { llm_output: result };
	if (result && typeof result === "object") return result;
	return { llm_output: "" };
}

/** Tool description, schema, and constants shared by the worker and the page/server. */
export const MEMORY_TOOL_DESCRIPTION =
	"Persistent, project-scoped scratchpad for learnings, patterns, decisions, and gotchas across sessions.\n\n" +
	"- Notes are retrieved by tag; reuse the tags from your system prompt when they fit.\n" +
	"- Save important context before compaction or to build up project knowledge.\n" +
	"- Keep entries concise and current. Delete outdated information.\n" +
	"- Notes are plain files, and `list` and `read` report the dir.\n" +
	"- To update a note, use `append` to add to the end without reading it first, or the `edit` tool on `<dir>/<name>` for targeted changes. `write` replaces the whole note and discards everything not in `content`; an existing note needs `force = true` to be replaced, so reserve it for new notes and deliberate rewrites.";

export const MEMORY_TOOL_SCHEMA = {
	type: "object",
	properties: {
		command: {
			type: "string",
			enum: ["list", "read", "write", "append", "delete"],
			description:
				"- `list`: tag-grouped index, no bodies; optional `tags`.\n" +
				"- `read`: one body by `path`, or collated bodies by `tags`.\n" +
				"- `write`: create `path` with `content`, or replace its whole body and discard what was there. An existing note needs `force = true` to be replaced. Optional `tags`.\n" +
				"- `append`: add `content` to the end of `path`, creating it with `tags` when missing. Refused when the note would pass the read cap, condense it with `write` using `force = true`.\n" +
				"- `delete`: `path`.",
		},
		path: {
			type: "string",
			description: "Relative path, e.g. 'architecture.md'.",
		},
		content: {
			type: "string",
			description:
				"Body for write or append. For `write` this is the whole note and everything not in it is discarded. Tags go in `tags`. Never include frontmatter.",
		},
		tags: {
			type: "array",
			items: { type: "string" },
			description:
				"snake_case tags. Filter for list/read; assigned on write, or on append when the memory is new (defaults to the filename stem).",
		},
		force: {
			type: "boolean",
			description:
				"Replace an existing memory, discarding what it holds. Updates go through append or edit; force is for deliberate rewrites.",
		},
	},
	additionalProperties: false,
	required: ["command"],
} as const;

export const MEMORY_USAGE_HINT =
	"- Proactively save non-obvious project gotchas and architecture decisions to **memory**.";

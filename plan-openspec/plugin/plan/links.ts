// Links in PLAN.md and OpenSpec documents: what they point at, why they resolve, and the citations they carry.

import type { Link, Plan } from "./types.ts";

export const ARCHIVE_DATE = /^\d{4}-\d{2}-\d{2}-/;

/** One markdown link found in text, with where it sits. */
export type LinkMatch = { text: string; href: string; at: number; end: number };

/**
 * Markdown links in text, left to right, without a regex that can backtrack on long prose: `[text](href)`, with a
 * non-empty text without `]` or a newline and an href without `(`, `)` or whitespace.
 */
export function linkMatches(source: string): LinkMatch[] {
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

// Only `openspec/` and `PLAN.md` are project-root spellings in any document (links written in the root PLAN.md also
// resolve from the root, since its own folder is the root). Every other path is relative to the document holding it.
export const ROOT_PREFIX = /^openspec\//i;
export const ROOT_FILE = /^PLAN\.md$/i;

/** Decodes `%XX` escapes in a local href; a malformed escape keeps the text as written. */
export function decodeHref(text: string): string {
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
export function changeTabFor(artifact: string | undefined): string | null {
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

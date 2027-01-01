// Exact snapshots of the touched entries or files (`Change.after`) and pure simulations of memory and skill changes.
// The core compares these snapshots instead of guessing from substrings: a repeat or approval must match the
// snapshot exactly, and a reverse is kept only when applying it to `after` restores the previous state exactly.

import type { Connection, Failure, Json, MemoryChange, Result, Skill, SkillChange, Target } from "../interface.ts";
import { failure } from "../interface.ts";
import { isArchiveReverse, sameJson, skillFilePath } from "./changes.ts";
import { classifySkill } from "./skills.ts";

export type MemoryEntry = { before: string | null; after: string | null };
export type MemoryState = { target: Target; entries: MemoryEntry[] };
export type SkillExistence = "present" | "archived" | "missing";
export type SkillState = {
	name: string;
	existence?: SkillExistence;
	files?: { [path: string]: string | null };
};
export type Snapshot = MemoryState | SkillState;
export type Presence = "available" | "archived" | "disabled" | "missing";
type Failed = { ok: false; failure: Failure };

export const isMemoryState = (state: Snapshot): state is MemoryState => "target" in state;
export const isSkillState = (state: Snapshot): state is SkillState => "name" in state;

export function memoryState(target: Target, entries: readonly MemoryEntry[]): MemoryState {
	return { target, entries: entries.map((entry) => ({ before: entry.before, after: entry.after })) };
}

/** Whether the touched entries of `shape` match the `before` or `after` side of the current entries. */
export function memorySideMatches(entries: readonly string[], shape: MemoryState, side: "before" | "after"): boolean {
	return shape.entries.every((entry) => {
		const expected = entry[side];
		if (expected !== null) return entries.includes(expected);
		const other = side === "before" ? entry.after : entry.before;
		return other === null || !entries.includes(other);
	});
}

/** Approval for memory: only patch/remove old entries must still be present unchanged; adds never go outdated. */
export function memoryApprovalMatches(entries: readonly string[], shape: MemoryState): boolean {
	return shape.entries.every((entry) => entry.before === null || entries.includes(entry.before));
}

/** The state an Undo leaves: the before and after sides of every touched entry swapped. */
export function memorySwapped(state: MemoryState): MemoryState {
	return memoryState(
		state.target,
		state.entries.map((entry) => ({ before: entry.after, after: entry.before })),
	);
}

export function skillFilesState(name: string, files: { readonly [path: string]: string | null }): SkillState {
	const sorted: { [path: string]: string | null } = {};
	for (const key of Object.keys(files).sort()) sorted[key] = files[key]!;
	return { name, files: sorted };
}

/** Whether `current` matches the fields `expected` pins (existence and/or files; an expected may pin only existence). */
export function snapshotMatches(current: SkillState, expected: SkillState): boolean {
	if (expected.existence !== undefined && current.existence !== expected.existence) return false;
	if (expected.files !== undefined) {
		if (current.files === undefined) return false;
		for (const path of Object.keys(expected.files)) {
			if (current.files[path] !== expected.files[path]) return false;
		}
	}
	return true;
}

/** The file a skill change touches: `SKILL.md` for create and for a patch without a file, else the support path. */
export function touchedFile(change: SkillChange): string | null {
	if (change.do === "create") return "SKILL.md";
	if (change.do === "patch") {
		if (change.file === undefined || change.file === null) return "SKILL.md";
		return skillFilePath(change.file, true);
	}
	return skillFilePath(change.file, false);
}

export function touchedFiles(changes: readonly SkillChange[]): string[] {
	const paths = new Set<string>();
	for (const change of changes) {
		const path = touchedFile(change);
		if (path !== null) paths.add(path);
	}
	return [...paths].sort();
}

function patchFor(name: string, path: string, old: string, text: string): SkillChange {
	return path === "SKILL.md" ? { do: "patch", name, old, text } : { do: "patch", name, file: path, old, text };
}

const occurrences = (text: string, part: string): number => (part === "" ? 0 : text.split(part).length - 1);
const replaceFirst = (text: string, old: string, next: string): string => {
	const at = text.indexOf(old);
	return text.slice(0, at) + next + text.slice(at + old.length);
};

/** Replaces `old` with `text` when it occurs exactly once; otherwise reports the occurrence count. */
function patchOnce(
	content: string,
	old: string,
	text: string,
): { ok: true; patched: string } | { ok: false; count: number } {
	const count = occurrences(content, old);
	return count === 1 ? { ok: true, patched: replaceFirst(content, old, text) } : { ok: false, count };
}

function locateEntry(
	entries: readonly string[],
	old: string,
): { index: number } | { reason: "outdated" | "ambiguous" } {
	const exact: number[] = [];
	for (let i = 0; i < entries.length; i++) if (entries[i] === old) exact.push(i);
	const matches = exact.length > 0 ? exact : entries.flatMap((entry, i) => (entry.includes(old) ? [i] : []));
	if (matches.length === 0) return { reason: "outdated" };
	if (new Set(matches.map((i) => entries[i])).size > 1) return { reason: "ambiguous" };
	return { index: matches[0]! };
}

const locateFailure = (reason: "outdated" | "ambiguous", old: string): Failure =>
	reason === "ambiguous"
		? failure("ambiguous", `old text matches more than one entry: '${old}'`)
		: failure("outdated", `old text not found: '${old}'`);

type MemoryToken = { text: string; initial: string | null; touched: boolean };

function memorySimulate(
	entries: readonly string[],
	changes: readonly MemoryChange[],
): { ok: true; active: MemoryToken[]; all: MemoryToken[]; reverse: MemoryChange[] } | Failed {
	const active: MemoryToken[] = entries.map((text) => ({ text, initial: text, touched: false }));
	const all = [...active];
	const reverse: MemoryChange[] = [];
	for (const [i, change] of changes.entries()) {
		const bad = (message: string): Failed => ({
			ok: false,
			failure: failure("invalid", `change ${i + 1}: ${message}`),
		});
		if (change.do === "add") {
			if (typeof change.text !== "string" || change.text.trim() === "") return bad("text cannot be empty");
			const text = change.text.trim();
			if (active.some((token) => token.text === text)) continue;
			const token: MemoryToken = { text, initial: null, touched: true };
			active.push(token);
			all.push(token);
			reverse.push({ do: "remove", old: text });
			continue;
		}
		if (change.do === "remove") {
			if (typeof change.old !== "string" || change.old.trim() === "") return bad("remove needs non-empty old");
			const found = locateEntry(
				active.map((token) => token.text),
				change.old.trim(),
			);
			if ("reason" in found) return { ok: false, failure: locateFailure(found.reason, change.old) };
			const [removed] = active.splice(found.index, 1);
			removed!.touched = true;
			reverse.push({ do: "add", text: removed!.text });
			continue;
		}
		if (change.do !== "patch") return bad(`unknown change '${String((change as { do?: unknown }).do)}'`);
		if (
			typeof change.old !== "string" ||
			change.old.trim() === "" ||
			typeof change.text !== "string" ||
			change.text.trim() === ""
		) {
			return bad("patch needs non-empty old and text");
		}
		const found = locateEntry(
			active.map((token) => token.text),
			change.old,
		);
		if ("reason" in found) return { ok: false, failure: locateFailure(found.reason, change.old) };
		const token = active[found.index]!;
		const patched = patchOnce(token.text, change.old, change.text);
		if (!patched.ok) {
			return {
				ok: false,
				failure: failure("ambiguous", `old text occurs ${patched.count} times in the matched entry`),
			};
		}
		if (patched.patched === token.text) return bad("patch changes nothing");
		token.text = patched.patched;
		token.touched = true;
		reverse.push({ do: "patch", old: change.text, text: change.old });
	}
	return { ok: true, active, all, reverse };
}

export function applyMemory(
	entries: readonly string[],
	changes: readonly MemoryChange[],
): { ok: true; entries: string[] } | Failed {
	const sim = memorySimulate(entries, changes);
	return sim.ok ? { ok: true, entries: sim.active.map((token) => token.text) } : sim;
}

/** Applies memory changes to `entries`, returning the touched entries and a reverse only if it inverts them. */
export function planMemory(
	target: Target,
	entries: readonly string[],
	changes: readonly MemoryChange[],
): { ok: true; after: MemoryState; reverse: MemoryChange[] | null } | Failed {
	const sim = memorySimulate(entries, changes);
	if (!sim.ok) return sim;
	const working = sim.active.map((token) => token.text);
	const pairs: MemoryEntry[] = [];
	for (const token of sim.all) {
		if (!token.touched) continue;
		const after = sim.active.includes(token) ? token.text : null;
		if (token.initial === null && after === null) continue;
		pairs.push({ before: token.initial, after });
	}
	const after = memoryState(target, pairs);
	if (sim.reverse.length === 0) return { ok: true, after, reverse: null };
	const ordered = [...sim.reverse].reverse();
	const back = applyMemory(working, ordered);
	if (!back.ok || !memorySideMatches(back.entries, after, "before")) return { ok: true, after, reverse: null };
	return { ok: true, after, reverse: ordered };
}

/** Applies one skill change to `working` files (the backend's rules) and returns the change that reverses it. */
function skillStep(
	working: { [path: string]: string | null | undefined },
	change: SkillChange,
	i: number,
): { ok: true; reverse: SkillChange | null } | Failed {
	const bad = (message: string): Failed => ({
		ok: false,
		failure: failure("invalid", `change ${i + 1}: ${message}`),
	});
	if (change.do === "create") {
		if (typeof change.content !== "string" || change.content.trim() === "")
			return bad("create needs non-empty content");
		working["SKILL.md"] = change.content;
		return { ok: true, reverse: null };
	}
	const path = touchedFile(change);
	if (path === null) return { ok: false, failure: failure("invalid", `invalid file path: ${String(change.file)}`) };
	if (change.do === "patch") {
		if (typeof change.old !== "string" || change.old.trim() === "" || typeof change.text !== "string") {
			return bad("patch needs non-empty old and text");
		}
		const content = working[path];
		if (content === undefined || content === null) {
			return { ok: false, failure: failure("not-found", `file not found for patch: ${path}`) };
		}
		const patched = patchOnce(content, change.old, change.text);
		if (!patched.ok) {
			return {
				ok: false,
				failure:
					patched.count === 0
						? failure("outdated", `old text not found: '${change.old}'`)
						: failure("ambiguous", `old text matches ${patched.count} times`),
			};
		}
		if (patched.patched === content) return bad("patch changes nothing");
		working[path] = patched.patched;
		if (change.text.trim() === "") return { ok: true, reverse: null };
		return { ok: true, reverse: patchFor(change.name, path, change.text, change.old) };
	}
	if (change.do === "write-file") {
		if (typeof change.content !== "string") return bad("write-file needs content");
		const previous = working[path] ?? null;
		working[path] = change.content;
		return {
			ok: true,
			reverse:
				previous === null
					? { do: "remove-file", name: change.name, file: path }
					: { do: "write-file", name: change.name, file: path, content: previous },
		};
	}
	const previous = working[path] ?? null;
	if (previous === null) return { ok: false, failure: failure("not-found", `file not found: ${path}`) };
	working[path] = null;
	return { ok: true, reverse: { do: "write-file", name: change.name, file: path, content: previous } };
}

export function applySkillFiles(
	files: { readonly [path: string]: string | null },
	changes: readonly SkillChange[],
): { ok: true; files: { [path: string]: string | null } } | Failed {
	const working: { [path: string]: string | null | undefined } = { ...files };
	for (const [i, change] of changes.entries()) {
		const step = skillStep(working, change, i);
		if (!step.ok) return step;
	}
	const result: { [path: string]: string | null } = {};
	for (const key of Object.keys(working).sort()) result[key] = working[key] ?? null;
	return { ok: true, files: result };
}

/** Applies skill file changes to `pre`, returning the exact `after` files and a reverse only if it inverts them. */
export function planSkillFiles(
	pre: { readonly [path: string]: string | null },
	changes: readonly SkillChange[],
): { ok: true; after: { [path: string]: string | null }; reverse: SkillChange[] | null } | Failed {
	const working: { [path: string]: string | null | undefined } = { ...pre };
	const reverse: SkillChange[] = [];
	for (const [i, change] of changes.entries()) {
		const step = skillStep(working, change, i);
		if (!step.ok) return step;
		if (step.reverse !== null) reverse.push(step.reverse);
	}
	const after: { [path: string]: string | null } = {};
	for (const key of Object.keys(working).sort()) after[key] = working[key] ?? null;
	if (reverse.length === 0) return { ok: true, after, reverse: null };
	const ordered = reverse.reverse();
	const back = applySkillFiles(after, ordered);
	if (!back.ok || !sameJson(back.files, pre)) return { ok: true, after, reverse: null };
	return { ok: true, after, reverse: ordered };
}

/**
 * Whether a skill change takes something away: it removes a file, leaves a file that had text empty, or changes an
 * existing skill in a way that can't be undone (text patched away). A new skill takes nothing away.
 */
export function takesAway(
	changes: readonly SkillChange[],
	pre: { readonly [path: string]: string | null },
	after: { readonly [path: string]: string | null },
	reverse: readonly SkillChange[] | null,
): boolean {
	if (changes.some((change) => change.do === "remove-file")) return true;
	if (changes.some((change) => change.do === "create")) return false;
	if (reverse === null) return true;
	return Object.keys(after).some((path) => (pre[path] ?? "").trim() !== "" && (after[path] ?? "").trim() === "");
}

/** The state just before a skill change: `after` undone by its stored `reverse`; undefined when there is none. */
export function reversedState(after: Snapshot, reverse: Json | null): SkillState | undefined {
	if (reverse === null || !isSkillState(after)) return undefined;
	if (isArchiveReverse(reverse)) return { name: after.name, existence: "missing" };
	if (after.files === undefined) return undefined;
	const rev = reverse as { changes?: SkillChange[] };
	if (!Array.isArray(rev.changes)) return undefined;
	const res = applySkillFiles(after.files, rev.changes);
	return res.ok ? skillFilesState(after.name, res.files) : undefined;
}

function thrown(what: string, error: unknown): Failed {
	return {
		ok: false,
		failure: failure("refused", `${what} failed: ${error instanceof Error ? error.message : String(error)}`),
	};
}

export async function readMemoryEntries(
	conn: Connection,
	target: Target,
): Promise<{ ok: true; entries: string[] } | Failed> {
	let read: Result<{ targets: Array<{ target: Target; entries: string[]; used: number; limit: number }> }>;
	try {
		read = await conn.memory.read();
	} catch (error) {
		return thrown("memory read", error);
	}
	if (!read.ok) return { ok: false, failure: read };
	const found = read.targets.find((item) => item.target === target);
	if (found === undefined)
		return { ok: false, failure: failure("unsupported", `memory file "${target}" is not available`) };
	return { ok: true, entries: [...found.entries] };
}

export async function readPresence(conn: Connection, name: string): Promise<{ ok: true; presence: Presence } | Failed> {
	let active: Result<{ skills: Skill[] }>;
	try {
		active = await conn.skills.list({ archived: false });
	} catch (error) {
		return thrown("skill list", error);
	}
	if (!active.ok) return { ok: false, failure: active };
	const found = active.skills.find((skill) => skill.name === name);
	if (found !== undefined) return { ok: true, presence: classifySkill(found) };
	let archived: Result<{ skills: Skill[] }>;
	try {
		archived = await conn.skills.list({ archived: true });
	} catch (error) {
		return thrown("skill list", error);
	}
	if (!archived.ok) {
		if (archived.reason === "unsupported") return { ok: true, presence: "missing" };
		return { ok: false, failure: archived };
	}
	return { ok: true, presence: archived.skills.some((skill) => skill.name === name) ? "archived" : "missing" };
}

const toExistence = (presence: Presence): SkillExistence =>
	presence === "archived" ? "archived" : presence === "missing" ? "missing" : "present";

export async function readSkillFile(
	conn: Connection,
	name: string,
	path: string,
): Promise<{ ok: true; content: string | null } | Failed> {
	let result: Result<{ content: string; files: string[]; folder?: string }>;
	try {
		result = path === "SKILL.md" ? await conn.skills.read(name) : await conn.skills.read(name, path);
	} catch (error) {
		return thrown("skill read", error);
	}
	if (result.ok) return { ok: true, content: result.content };
	if (result.reason === "not-found") return { ok: true, content: null };
	return { ok: false, failure: result };
}

/** Reads the current state in the shape of a skill snapshot: its existence and/or its touched files. */
export async function readSnapshot(
	conn: Connection,
	shape: SkillState,
): Promise<{ ok: true; state: SkillState } | Failed> {
	const state: SkillState = { name: shape.name };
	if (shape.existence !== undefined) {
		const presence = await readPresence(conn, shape.name);
		if (!presence.ok) return presence;
		state.existence = toExistence(presence.presence);
	}
	if (shape.files !== undefined) {
		const files: { [path: string]: string | null } = {};
		for (const path of Object.keys(shape.files)) {
			const read = await readSkillFile(conn, shape.name, path);
			if (!read.ok) return read;
			files[path] = read.content;
		}
		state.files = files;
	}
	return { ok: true, state };
}

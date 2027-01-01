// Pure helpers of the change log (docs/design.md §4): the keep rule, JSON comparison, skill file paths and
// the JSON shapes a change's `forward` and `reverse` take. No I/O.

import type { Change } from "../contract.ts";
import type { Json, MemoryChange, SkillChange, Target } from "../interface.ts";

/** Same number as `CHANGES_KEPT` in `store.ts` (not imported: that file pulls in Pi Roam's runtime). */
export const CHANGES_KEPT = 500;

const ALLOWED_SUBDIRS = new Set(["references", "templates", "scripts", "assets"]);

export type MemoryForward = { readonly target: Target; readonly changes: MemoryChange[] };
export type SkillChangesForward = { readonly changes: SkillChange[] };
/** `archive`: a deleted skill, or the Undo of a created one; `restore`: the Undo of a delete. */
export type SkillMark = { readonly mark: "archive" | "restore"; readonly name: string };
export type ProviderForward = { readonly name: string; readonly args: Json };

/** A stored `forward`/`reverse` read as its shape; the core wrote it, so it is cast rather than validated again. */
export function shapeOf<T>(value: Json | null): T {
	return value as unknown as T;
}

/** A change's key: a session's conversation and tool call, or `undo/<change id>` for a person's Undo row. */
export function changeKey(session: string, conversation: string, toolCall: string): string {
	return `${session}/${conversation}/${toolCall}`;
}

/** Whether `value` is the reverse marker of a skill create (`{ mark: "archive", name }`). */
export function isArchiveReverse(value: Json | null): value is SkillMark {
	if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
	return (value as { mark?: Json }).mark === "archive" && typeof (value as { name?: Json }).name === "string";
}

/** Whether `value` is the reverse marker of a skill delete (`{ mark: "restore", name }`). */
export function isRestoreReverse(value: Json | null): value is SkillMark {
	if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
	return (value as { mark?: Json }).mark === "restore" && typeof (value as { name?: Json }).name === "string";
}

/**
 * The changes kept and shown: every `running` and `waiting` one, and the newest `CHANGES_KEPT` (500) finished ones
 * (finished = saved, rejected, failed, uncertain, undone), newest first by `at`.
 */
export function keepChanges(changes: readonly Change[]): Change[] {
	const byNewest = (a: Change, b: Change) => (a.at !== b.at ? (a.at < b.at ? 1 : -1) : a.id.localeCompare(b.id) * -1);
	const waiting = changes.filter((change) => change.status === "running" || change.status === "waiting");
	const finished = changes
		.filter((change) => change.status !== "running" && change.status !== "waiting")
		.sort(byNewest)
		.slice(0, CHANGES_KEPT);
	return [...waiting, ...finished].sort(byNewest);
}

function canonical(value: unknown): string {
	if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
	if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
	const record = value as { [key: string]: unknown };
	const keys = Object.keys(record)
		.filter((key) => record[key] !== undefined)
		.sort();
	return `{${keys.map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`).join(",")}}`;
}

/** Whether two JSON values are the same (object key order ignored). */
export function sameJson(a: unknown, b: unknown): boolean {
	return canonical(a) === canonical(b);
}

/**
 * A supporting-file path inside a skill (`references/a.md`): a plain relative path under `references/`,
 * `templates/`, `scripts/` or `assets/`; `SKILL.md` at the top only where `allowSkillMd` (patch, read). `null` when
 * the path is invalid (outside the skill, a traversal, absolute, or a bare file where only a supporting file is
 * allowed).
 */
export function skillFilePath(file: unknown, allowSkillMd: boolean): string | null {
	if (typeof file !== "string" || file === "" || file.includes("\\") || file.includes("\0") || file.startsWith("/")) {
		return null;
	}
	const parts = file.split("/");
	if (parts.some((part) => part === "" || part === "." || part === "..")) return null;
	if (parts.length === 1) return allowSkillMd && parts[0] === "SKILL.md" ? "SKILL.md" : null;
	return ALLOWED_SUBDIRS.has(parts[0]!) ? parts.join("/") : null;
}

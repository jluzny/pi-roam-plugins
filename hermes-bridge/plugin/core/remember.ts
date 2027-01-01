// The Undo of a saved remember (docs/design.md §4) deletes by id, so it is offered only for an entry this call is
// proved to have made. A provider that finds the same text already answers that entry's id as if it had stored it:
// Mnemosyne keeps the entry's `created_at` and renews its `timestamp`. So the call starts in a second of its own, and
// only an entry born in that second or later, and not renewed, is new. Pure, but for the wait.

import type { Json } from "../interface.ts";

/** What a saved remember keeps for its Undo (`Change.after`): the tool that reads the entry, its id and its text. */
export type Remembered = { get: string; memory_id: string; content: string };

/** A new entry's `timestamp` and `created_at` are this close; an older entry that was renewed differs by its age. */
const SAME_WRITE_MS = 2_000;

const recordOf = (value: unknown): Record<string, unknown> =>
	value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

/** The id of the entry a remember says it stored, or `null`. */
export function storedId(value: unknown): string | null {
	const answer = recordOf(value);
	const id = answer.memory_id;
	return answer.status === "stored" && typeof id === "string" && id !== "" ? id : null;
}

/** The entry a `get` answered: its fields, `"gone"`, or `null` when the answer can't be read. */
export function entryOf(value: Json): Record<string, unknown> | "gone" | null {
	const answer = recordOf(value);
	if (answer.status === "not_found") return "gone";
	return answer.status === "ok" && typeof recordOf(answer.memory).content === "string"
		? recordOf(answer.memory)
		: null;
}

/** A provider's time in milliseconds: UTC, with or without a zone written. */
const timeOf = (value: unknown): number => {
	if (typeof value !== "string") return Number.NaN;
	const iso = value.replace(" ", "T");
	return Date.parse(/(?:Z|[+-]\d\d:?\d\d)$/.test(iso) ? iso : `${iso}Z`);
};

/**
 * Whether `value`, a `get` answer, is an entry with `content` made after the second `since` and never renewed. Anything
 * that can't be read is not proved new.
 */
export function provenNew(value: Json, content: string, since: number): boolean {
	const entry = entryOf(value);
	if (entry === "gone" || entry === null || entry.content !== content) return false;
	const created = timeOf(entry.created_at);
	return Math.floor(created / 1000) > since && Math.abs(timeOf(entry.timestamp) - created) < SAME_WRITE_MS;
}

/** Waits for the next second and gives the one before it: what was there at the call has at most that `created_at`. */
export async function nextSecond(): Promise<number> {
	const before = Math.floor(Date.now() / 1000);
	while (Math.floor(Date.now() / 1000) <= before) {
		await new Promise((resolve) => setTimeout(resolve, 1000 - (Date.now() % 1000)));
	}
	return before;
}

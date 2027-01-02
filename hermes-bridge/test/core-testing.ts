// Test helpers for the core tests : an in-memory `CoreStore`, settings and call builders,
// and a way to stop the core between storing a change and calling the backend (to test repeated keys).

import type { Change, ChangeStatus, CreatedEntry, Settings, SomeSettings } from "../plugin/contract.ts";
import {
	CORE_DEFAULTS,
	Core,
	type CoreOptions,
	type CoreStore,
	type RecordedRow,
	type WorkerCall,
} from "../plugin/core/index.ts";
import type { Backend, Connection, Result } from "../plugin/interface.ts";

/** A small in-memory store matching the tables of `store.ts`. */
const recordedKey = (row: RecordedRow) => JSON.stringify([row.thing, row.profile, row.session, row.conversation]);

export class MemoryStore implements CoreStore {
	readonly settings = new Map<string, Settings>();
	readonly created = new Map<string, CreatedEntry[]>();
	readonly changes = new Map<string, Change>();
	readonly puts: Change[] = [];
	/** When true, writes answer `false` without storing (simulates removed settings or a lost race). */
	refusePut = false;
	/** Every claimChange asked for, for tests of guarded transitions. */
	readonly claims: Array<{ key: string; from: ChangeStatus; to: ChangeStatus }> = [];
	/** Called before a change is stored; `before`/`after` throws (after storing, for `after`) to simulate a stop. */
	interceptPut?: (change: Change) => "before" | "after" | undefined;

	getSettings(thing: string): Settings | undefined {
		const value = this.settings.get(thing);
		return value === undefined ? undefined : structuredClone(value);
	}

	saveSettings(thing: string, settings: Settings): void {
		this.settings.set(thing, structuredClone(settings));
	}

	readonly conversations = new Map<string, RecordedRow>();

	listRecorded(thing: string): RecordedRow[] {
		return [...this.conversations.values()].filter((row) => row.thing === thing).map((row) => structuredClone(row));
	}

	putRecorded(row: RecordedRow): void {
		this.conversations.set(recordedKey(row), structuredClone(row));
	}

	deleteRecorded(row: RecordedRow): void {
		this.conversations.delete(recordedKey(row));
	}

	listCreated(thing: string): CreatedEntry[] {
		return (this.created.get(thing) ?? []).map((entry) => ({ ...entry }));
	}

	addCreated(thing: string, entry: CreatedEntry): void {
		const list = this.created.get(thing) ?? [];
		if (!list.some((item) => item.profile === entry.profile && item.name === entry.name)) {
			list.push({ ...entry });
			this.created.set(thing, list);
		}
	}

	removeCreated(thing: string, entry: CreatedEntry): void {
		const list = (this.created.get(thing) ?? []).filter(
			(item) => !(item.profile === entry.profile && item.name === entry.name),
		);
		if (list.length === 0) this.created.delete(thing);
		else this.created.set(thing, list);
	}

	changeByKey(key: string): Change | undefined {
		const value = this.changes.get(key);
		return value === undefined ? undefined : structuredClone(value);
	}

	changeById(id: string): Change | undefined {
		for (const change of this.changes.values()) if (change.id === id) return structuredClone(change);
		return undefined;
	}

	private write(change: Change): void {
		const mode = this.interceptPut?.(change);
		if (mode === "before") throw new Error("stop before storing the change");
		this.changes.set(change.key, structuredClone(change));
		this.puts.push(structuredClone(change));
		if (mode === "after") throw new Error("stop after storing the change");
	}

	putChange(change: Change): boolean {
		if (this.refusePut || !this.settings.has(change.thing)) return false;
		this.write(change);
		return true;
	}

	claimChange(change: Change, from: ChangeStatus): boolean {
		this.claims.push({ key: change.key, from, to: change.status });
		if (this.refusePut || !this.settings.has(change.thing)) return false;
		const existing = this.changes.get(change.key);
		if (existing === undefined || existing.status !== from) return false;
		this.write(change);
		return true;
	}

	listChanges(thing: string): Change[] {
		return [...this.changes.values()]
			.filter((change) => change.thing === thing)
			.map((change) => structuredClone(change));
	}
}

/** A Core over `store` and `backend`. */
export function makeCore(
	store: MemoryStore,
	backend: Backend,
	options?: Pick<CoreOptions, "sectionWaitMs" | "firstWaitMs">,
): Core {
	return new Core({ store, backend, sectionWaitMs: options?.sectionWaitMs, firstWaitMs: options?.firstWaitMs });
}

/** Settings with the backend on and `main` as profile, unless overridden. */
export function settingsOn(partial?: Partial<Settings>): Settings {
	return {
		...CORE_DEFAULTS,
		backend: "hermes",
		profile: "main",
		...(partial ?? {}),
	};
}

/** A worker call for a conversation. */
export function workerCall(
	thing: string,
	settings: Settings,
	conversation: string,
	extra?: Partial<Pick<WorkerCall, "session" | "onServerMachine">>,
): WorkerCall {
	return {
		thing,
		settings,
		session: extra?.session ?? "session-1",
		conversation,
		...(extra?.onServerMachine === undefined ? {} : { onServerMachine: extra.onServerMachine }),
	};
}

/** A change call for a tool call id. */
export function changeCall(
	thing: string,
	settings: Settings,
	conversation: string,
	toolCall: string,
	extra?: Partial<Pick<WorkerCall, "session" | "onServerMachine">>,
) {
	return { ...workerCall(thing, settings, conversation, extra), toolCall };
}

/**
 * The answer of a change, approved by a person where it waits: Like Hermes saves only what adds, so a test of what a
 * patch or removal does once it runs goes this way.
 */
export async function andApproved<A extends { readonly ok: boolean }>(
	core: Core,
	thing: string,
	settings: Settings,
	answer: Promise<A>,
): Promise<A> {
	const first = await answer;
	const waiting = first as { readonly kind?: unknown; readonly id?: unknown };
	if (waiting.kind !== "waiting" || typeof waiting.id !== "string") return first;
	return (await core.approve({ thing, settings }, waiting.id)) as unknown as A;
}

/** Applies a settings patch through the core (so validation runs). */
export async function useSettings(
	core: Core,
	thing: string,
	patch: SomeSettings,
): Promise<Result<{ settings: Settings }>> {
	return await core.setSettings(thing, patch);
}

/** Opens a direct backend connection for seeding and checking backend state. */
export async function direct(backend: Backend, profile: string): Promise<Connection> {
	const opened = await backend.open({ place: "test", conversation: `direct-${profile}`, config: { profile } });
	if (!opened.ok) throw new Error(`direct open failed: ${opened.reason}: ${opened.message}`);
	return opened.connection;
}

/** A skill's SKILL.md content with frontmatter `name` and `description`. */
export function skillContent(name: string, body: string, description = "A test skill."): string {
	return `---\nname: ${name}\ndescription: ${description}\n---\n# ${name}\n${body}\n`;
}

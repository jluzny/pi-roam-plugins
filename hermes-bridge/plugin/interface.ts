// The types of docs/design.md section 3 (backend interface). Plain JSON in and out.

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

export type Origin = "agent" | "review" | "person";
export type Target = "memory" | "user";

export type Reason =
	| "unavailable"
	| "unsupported"
	| "not-found"
	| "exists"
	| "outdated" // the old text is no longer there
	| "ambiguous" // the old text matches more than once
	| "locked"
	| "pinned"
	| "over-limit"
	| "refused"
	| "invalid"
	| "held" // the backend itself keeps it for approval
	| "uncertain"; // timed out: it may or may not have happened; read before trying again

export type Failure = { ok: false; reason: Reason; message: string };
export type Result<T = {}> = ({ ok: true } & T) | Failure;

export type Backend = {
	name: string;
	open(at: {
		place: string;
		conversation: string;
		config: Json;
	}): Promise<Result<{ connection: Connection; info: Info }>>;
};

export type Info = {
	version: string;
	abilities: {
		files: Target[]; // which of the two memory files can be read and changed
		recall: boolean; // automatic recall for a message
		providerTools: boolean; // extra memory tools
		skills: boolean;
		ageing: "backend" | "core-calls-maintain";
		search: boolean;
		record: boolean; // wants conversations for its own index
	};
	limits: { memory: number; user: number }; // characters
};

/** How Hermes itself learns with this profile, as its companion reads it: what Like Hermes copies. */
export type Learning = {
	/** Hermes's review prompts; `null` when the companion could not read them. */
	prompts: { memory: string; skill: string; combined: string } | null;
	/** Person messages between memory reviews, and model responses between skill reviews; `0`: never. */
	memoryEvery: number;
	skillEvery: number;
	/** Whether Hermes reviews by itself (`auxiliary.background_review.enabled`). */
	reviews: boolean;
	/** Whether Hermes holds skill writes for approval (`skills.write_approval`). */
	skillApproval: boolean;
	/** What Hermes puts into an agent's prompt: the memory provider's block and the line about recording skills. */
	memoryGuidance: string;
	skillGuidance: string;
};

export type Connection = {
	close(): Promise<void>;

	/** Absent, or `unsupported`, where the companion is older than this. */
	learning?(): Promise<Result<{ learning: Learning }>>;

	memory: {
		read(): Promise<Result<{ targets: Array<{ target: Target; entries: string[]; used: number; limit: number }> }>>;
		// One target per batch; all or nothing; the limit counts for the end result.
		change(target: Target, changes: MemoryChange[], origin: Origin): Promise<Result<{ used: number }>>;
		recall(query: string): Promise<Result<{ text: string }>>;
		tools(): Promise<Result<{ tools: Array<{ name: string; description: string; parameters: Json }> }>>;
		call(name: string, args: Json, origin: Origin): Promise<Result<{ value: Json }>>;
	};

	skills: {
		list(options: { archived: boolean }): Promise<Result<{ skills: Skill[] }>>;
		read(name: string, file?: string): Promise<Result<{ content: string; files: string[]; folder?: string }>>; // counts as a use
		change(changes: SkillChange[], origin: Origin): Promise<Result>; // all or nothing
		mark(name: string, mark: "pin" | "unpin" | "lock" | "unlock" | "adopt" | "archive" | "restore"): Promise<Result>;
		maintain(now: string): Promise<Result<{ stale: string[]; archived: string[]; reactivated: string[] }>>;
	};

	sessions: {
		search(ask: { query: string } | { session: string; around: string }): Promise<Result<{ hits: Hit[] }>>;
		/** Records one message a person typed; `recorded: false`: left out (it holds a secret). `turn` counts a conversation's. */
		record(turn: {
			conversation: string;
			id: string;
			at: string;
			turn?: number;
			messages: Array<{ role: "user" | "assistant"; text: string }>;
		}): Promise<Result<{ recorded?: boolean }>>;
		forget(conversation: string): Promise<Result>;
	};
};

export type MemoryChange =
	| { do: "add"; text: string }
	| { do: "patch"; old: string; text: string } // replaces `old`, which occurs once in one entry
	| { do: "remove"; old: string }; // removes the one entry containing `old`

export type SkillChange =
	| { do: "create"; name: string; category?: string; content: string }
	| { do: "patch"; name: string; file?: string; old: string; text: string }
	| { do: "write-file"; name: string; file: string; content: string }
	| { do: "remove-file"; name: string; file: string }
	| { do: "delete"; name: string }; // the whole skill; the core archives it (a `mark`), a backend never gets it

export type Skill = {
	name: string;
	description: string;
	category?: string;
	state: "active" | "stale" | "archived" | "disabled";
	pinned: boolean;
	locked: boolean;
	managed: boolean; // the ageing rules apply to it
	uses: number;
	lastUsed?: string;
};

export type Hit = {
	session: string;
	title?: string;
	at: string;
	snippet: string;
	messages: Array<{ id: string; role: string; text: string }>;
};

export function failure(reason: Reason, message: string): Failure {
	return { ok: false, reason, message };
}

export function isOk<T>(r: Result<T>): r is { ok: true } & T {
	return r.ok === true;
}

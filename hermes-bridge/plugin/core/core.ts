// The Core: backend-independent rules over the interface (`interface.ts`) and a small store interface (`CoreStore`):
// skill choice, save/wait decisions, text check, approval, Undo, the change log, the prompt, recall and review texts
// (docs/design.md §2, §4). No Pi Roam imports; the store and the backend are given in.
//
// The backend is opened per profile: `backend.open({ place: thing, conversation, config: { profile } })` with the
// conversation scoped by session (`<session>/<conversation>`), cached per (thing, session, conversation, profile);
// open failures are not cached, so the next message tries again. Opening a cached connection and loading the prompt
// section go on after the call that started them (`detach`): a real backend takes seconds, longer than a call waits.

import type {
	Change,
	ChangePart,
	ChangeStatus,
	Choices,
	ConnectionState,
	CreatedEntry,
	Settings,
	SomeSettings,
	WorkerOrigin,
} from "../contract.ts";
import type {
	Backend,
	Connection,
	Failure,
	Hit,
	Info,
	Json,
	Learning,
	MemoryChange,
	Result,
	Skill,
	SkillChange,
	Target,
} from "../interface.ts";
import { failure } from "../interface.ts";
import { toolWidening } from "./agent.ts";
import {
	changeKey,
	isArchiveReverse,
	isRestoreReverse,
	keepChanges,
	type MemoryForward,
	type ProviderForward,
	type SkillChangesForward,
	type SkillMark,
	sameJson,
	shapeOf,
} from "./changes.ts";
import { decideChange } from "./decision.ts";
import { buildPromptSection, buildReviewText, loadingLine, recallSection } from "./prompt.ts";
import { type ProtectedSkill, protectedByFolder, protectedByName, readOnlyText } from "./readonly.ts";
import { notRecorded, withheld } from "./record.ts";
import { entryOf, nextSecond, provenNew, type Remembered, storedId } from "./remember.ts";
import { mergeSettings } from "./settings.ts";
import {
	chosenEntries,
	chosenProblem,
	chosenProfiles,
	chosenSkills,
	classifySkill,
	isReadOnly,
	type ResolvedSkill,
	usableSkills,
} from "./skills.ts";
import {
	applySkillFiles,
	isMemoryState,
	isSkillState,
	memoryApprovalMatches,
	memorySideMatches,
	memorySwapped,
	planMemory,
	planSkillFiles,
	readMemoryEntries,
	readPresence,
	readSkillFile,
	readSnapshot,
	reversedState,
	type SkillState,
	type Snapshot,
	skillFilesState,
	snapshotMatches,
	touchedFile,
	touchedFiles,
} from "./state.ts";
import { checkJsonText, checkText } from "./text.ts";
import {
	allowedProviderTools,
	besideRemember,
	declares,
	forWholeProfile,
	isRecallTool,
	isRememberTool,
	type ProviderTool,
	textArgument,
} from "./tools.ts";

/** The settings a place starts with when its store has no row (same values as `DEFAULT_SETTINGS` in `contract.ts`). */
export const CORE_DEFAULTS: Settings = {
	backend: "off",
	mode: "ask-first",
	profile: "",
	skills: { choose: "listed", listed: [] },
	providerTools: null,
	reviewModel: null,
	record: true,
};

/** A conversation whose messages were recorded: how many may be stored, when the last, and the entries handled. */
export type RecordedRow = {
	readonly thing: string;
	readonly profile: string;
	readonly session: string;
	readonly conversation: string;
	readonly count: number;
	readonly lastAt: string;
	readonly entries: readonly string[];
};

/** Which of a place's recorded conversations. */
export type RecordedAt = Pick<RecordedRow, "profile" | "session" | "conversation">;

/** One message a person typed, with its entry's id. */
export type Typed = { readonly entry: string; readonly text: string };

/** The handled entries kept per conversation: enough for a run's retries. */
const ENTRIES_KEPT = 200;

const sameRecorded = (a: RecordedAt, b: RecordedAt): boolean =>
	a.profile === b.profile && a.session === b.session && a.conversation === b.conversation;

/** The small store the core keeps its settings, created names and change log in (the Chord tables in `store.ts`). */
export type CoreStore = {
	getSettings(thing: string): Settings | undefined | Promise<Settings | undefined>;
	saveSettings(thing: string, settings: Settings): void | Promise<void>;
	listCreated(thing: string): CreatedEntry[] | Promise<CreatedEntry[]>;
	addCreated(thing: string, entry: CreatedEntry): void | Promise<void>;
	removeCreated(thing: string, entry: CreatedEntry): void | Promise<void>;
	changeByKey(key: string): Change | undefined | Promise<Change | undefined>;
	changeById(id: string): Change | undefined | Promise<Change | undefined>;
	/** Writes the row; `false` when it was not written (e.g. the settings thing was removed). */
	putChange(change: Change): boolean | Promise<boolean>;
	/** In one store transaction writes `change` only if the stored row still has status `from`; `false` otherwise. */
	claimChange(change: Change, from: ChangeStatus): boolean | Promise<boolean>;
	listChanges(thing: string): Change[] | Promise<Change[]>;
	listRecorded(thing: string): RecordedRow[] | Promise<RecordedRow[]>;
	putRecorded(row: RecordedRow): void | Promise<void>;
	deleteRecorded(row: RecordedRow): void | Promise<void>;
};

export type CoreOptions = {
	readonly store: CoreStore;
	readonly backend: Backend;
	/** How long recall, connection checks, and prompt and offer while the place is down, wait (500 ms, docs/design.md §4). */
	readonly sectionWaitMs?: number;
	/**
	 * How long the prompt section (counted from the start of its load) and the offer wait while the place has had no
	 * failed or timed-out attempt: long enough for a cold start (8 s by default). After one, they wait `sectionWaitMs`
	 * until a load of the place succeeds, or its settings change.
	 */
	readonly firstWaitMs?: number;
	/** Runs work that goes on after the call that started it: the server gives it a context of its own. */
	readonly detach?: <T>(run: () => Promise<T>) => Promise<T>;
	/** Takes one line for the server's log: why a section is not ready. Never content. */
	readonly log?: (line: string) => void;
};

/** A settings-page call: the place and the settings in effect for it. */
export type PlaceCall = { readonly thing: string; readonly settings: Settings };
/** A worker call: the place, the caller's session and conversation, and whether the session works on this machine. */
export type WorkerCall = PlaceCall & {
	readonly session: string;
	readonly conversation: string;
	/** `false` when the conversation works on another machine (no skill `folder`, a note instead); default `true`. */
	readonly onServerMachine?: boolean;
};
/** A worker call that makes or repeats a change: the harness task id (`api.taskId`) makes the key unique. */
export type ChangeCall = WorkerCall & { readonly toolCall: string };

export type PromptAnswer = { ok: true; text: string } | Failure;
export type RecallAnswer = { ok: true; text: string } | Failure;
export type OfferAnswer =
	| {
			ok: true;
			state: ConnectionState;
			mode: Settings["mode"];
			files: Target[];
			skills: boolean;
			search: boolean;
			providerTools: ProviderTool[];
			/** Like Hermes: when Hermes's reviews come due; absent with an older companion. */
			learning?: Pick<Learning, "memoryEvery" | "skillEvery" | "reviews">;
	  }
	| Failure;
export type ReviewAnswer =
	| {
			ok: true;
			automatic: boolean;
			model: Settings["reviewModel"];
			text: string;
			files: Target[];
			remember: string | null;
			recall: string | null;
			like: boolean;
			prompts: Learning["prompts"];
			fallback: string | null;
	  }
	| Failure;
export type ChangeAnswer = { ok: true; kind: "saved" | "waiting" | "rejected"; id: string } | Failure;
export type CallAnswer =
	| { ok: true; kind: "done"; value: Json }
	| { ok: true; kind: "waiting" | "rejected"; id: string }
	| Failure;
export type SkillReadAnswer = { ok: true; content: string; files: string[]; folder?: string } | Failure;
export type SearchAnswer = { ok: true; hits: Hit[] } | Failure;
export type SkillsOfAnswer = { ok: true; skills: Skill[] } | Failure;
export type ConnectionsAnswer = {
	profiles: Array<{ profile: string; state: ConnectionState; message: string }>;
	providerTools: Array<ProviderTool & { allowed: boolean }>;
};

type Conn = { ok: true; connection: Connection; info: Info };
type ConnEntry = {
	thing: string;
	session: string;
	conversation: string;
	promise: Promise<Conn | Failure>;
	/** Whether the open has answered. */
	opened: boolean;
};
/**
 * What a profile said about Hermes's learning. Neither: its companion is older than the question; `failed`: it could
 * not be asked, or not answer.
 */
type Asked = { readonly learning: Learning | null; readonly failed: Failure | null };
const NOT_ASKED: Asked = { learning: null, failed: null };
const unread = (failed: Failure): string => `Hermes's learning settings could not be read: ${failed.message}`;
type Gathered = { memory: string[]; user: string[]; skills: ResolvedSkill[] } & Asked;
type SectionGather = { ok: true; data: Gathered } | { ok: false; failure: Failure; notReady: boolean };
/** What a load tells and asks while it runs: the operation it is at, and whether nobody wants it any more. */
type GatherWatch = { readonly step: (step: string) => void; readonly dropped: () => boolean };
/** One conversation's load of its prompt section: one at a time, kept until a request used it. */
type Loading = {
	/** The settings it loads for (`sectionShape`). */
	readonly shape: string;
	readonly startedAt: number;
	step: string;
	/** Set when its conversation's settings or connections went: its result is never used. */
	dropped: boolean;
	/** Whether a request was already answered without it. */
	late: boolean;
	result: SectionGather | undefined;
	done: Promise<void>;
};
type ForwardResult = { ok: true; result: Json } | { ok: false; failure: Failure };
type Failed = { ok: false; failure: Failure };
/** What the Undo of a remember needs, taken before the call (`beforeRemember`). */
type Remembering = { conn: Conn; get: string; forget: string; content: string; since: number };
type RowState = { kind: "memory"; entries: string[] } | { kind: "skill"; state: SkillState };

const TIMEOUT: unique symbol = Symbol("timeout");
const CHOSEN_PROFILE_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

async function within<T>(promise: Promise<T>, ms: number): Promise<T | typeof TIMEOUT> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeout = new Promise<typeof TIMEOUT>((resolve) => {
		timer = setTimeout(() => resolve(TIMEOUT), ms);
	});
	try {
		return await Promise.race([promise, timeout]);
	} finally {
		if (timer !== undefined) clearTimeout(timer);
	}
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));
const clashText = (name: string, main: string, other: string): string =>
	`Two chosen skills share the name "${name}" (profiles "${main}" and "${other}"); skills are used by plain name, so ` +
	"neither is used until the listed one is unticked.";
/** A lane of its own: recording may wait on the provider, and no change waits for it. */
const recordLane = (thing: string): string => `${thing}\0record`;
const scopedConversation = (session: string, conversation: string): string =>
	`${encodeURIComponent(session)}/${encodeURIComponent(conversation)}`;
/** The conversation name of the settings page's temporary connections (the companion refuses an empty one). */
const PAGE_CONVERSATION = "settings-page";
const conversationKey = (thing: string, session: string, conversation: string): string =>
	`${thing}\0${session}\0${conversation}`;
/** The settings a prompt section's content depends on. */
const sectionShape = (settings: Settings): string => JSON.stringify([settings.profile, settings.skills, settings.mode]);

/** What is said where Like Hermes can't copy Hermes's own way of learning. */
export const OLD_COMPANION =
	"The profile's pi-roam-bridge companion is older than this plugin, so Like Hermes uses the plugin's own review " +
	"instructions and timing, and can't delete skills. Update the companion in the profile.";
/** What is said where the companion can't record. */
export const NO_RECORDING =
	"The profile's pi-roam-bridge companion is older than this plugin, so your messages are not recorded. Update " +
	"the companion in the profile.";
const failureFields = (value: Failure): Pick<Change, "reason" | "result"> => ({ reason: value.reason, result: value });

const NO_PROMPTS =
	"Hermes's review prompts could not be read from the profile, so this review used the plugin's own instructions.";

/** The Core class (one per server): see the file comment. */
export class Core {
	readonly store: CoreStore;
	readonly backend: Backend;
	private readonly sectionWaitMs: number;
	private readonly firstWaitMs: number;
	private readonly detach: <T>(run: () => Promise<T>) => Promise<T>;
	private readonly log: (line: string) => void;
	private readonly loading = new Map<string, Loading>();
	/** What each connection's profile answered about Hermes's learning, asked once. */
	private readonly learned = new WeakMap<Connection, Learning>();
	/** What was logged per conversation since its section last loaded, so a line is written once. */
	private readonly logged = new Map<string, Set<string>>();
	/** Places where an attempt failed or did not come in time: they wait `sectionWaitMs` until a load succeeds. */
	private readonly down = new Set<string>();
	private readonly conns = new Map<string, ConnEntry>();
	private readonly queues = new Map<string, Promise<void>>();
	/** Each conversation's built section, with the settings it was built for (`sectionShape`). */
	private readonly promptCache = new Map<string, { shape: string; text: string }>();
	private readonly lastRecall = new Map<string, string>();

	constructor(options: CoreOptions) {
		this.store = options.store;
		this.backend = options.backend;
		this.sectionWaitMs = options.sectionWaitMs ?? 500;
		this.firstWaitMs = options.firstWaitMs ?? 8_000;
		this.detach = options.detach ?? ((run) => run());
		this.log = options.log ?? (() => {});
	}

	// ---- lifecycle -------------------------------------------------------------------

	/** Closes one session's conversation of `thing`: its connections, prompt and recall caches. */
	async closeConversation(thing: string, session: string, conversation: string): Promise<void> {
		await this.drop(thing, session, conversation);
	}

	/** Closes every cached connection and drops the prompt/recall caches of `thing` (used when it is removed). */
	async closeThing(thing: string): Promise<void> {
		await this.drop(thing);
	}

	/** At start: settles every `running` change row of `thing` by the look-first rule (see README.md here). */
	async settleRunning(thing: string): Promise<void> {
		const rows = (await this.store.listChanges(thing)).filter((row) => row.status === "running");
		for (const row of rows) {
			await this.serial(thing, async () => {
				const current = await this.store.changeById(row.id);
				if (current !== undefined && current.status === "running") await this.settle(current);
			});
		}
	}

	/** Closes every backend connection and drops the caches. */
	async close(): Promise<void> {
		await this.drop();
	}

	/** Drops prompt/recall caches and closes connections matching thing/session/conversation (all when omitted). */
	private async drop(thing?: string, session?: string, conversation?: string): Promise<void> {
		const matches = (t: string, s: string, c: string): boolean =>
			(thing === undefined || thing === t) &&
			(session === undefined || session === s) &&
			(conversation === undefined || conversation === c);
		const matchesKey = (key: string): boolean => {
			const [t, s, c] = key.split("\0");
			return t !== undefined && s !== undefined && c !== undefined && matches(t, s, c);
		};
		// A load still running must not be used: its result is for what is dropped here.
		for (const [key, loading] of this.loading) if (matchesKey(key)) loading.dropped = true;
		for (const map of [this.promptCache, this.lastRecall, this.loading, this.logged]) {
			for (const key of [...map.keys()]) if (matchesKey(key)) map.delete(key);
		}
		// New settings get the long wait again; closing one conversation says nothing about the place.
		if (session === undefined) {
			if (thing === undefined) this.down.clear();
			else this.down.delete(thing);
		}
		const closing: ConnEntry[] = [];
		for (const [key, entry] of [...this.conns]) {
			if (!matches(entry.thing, entry.session, entry.conversation)) continue;
			this.conns.delete(key);
			closing.push(entry);
		}
		// A connection still opening is closed when it arrives: a slow start holds nobody here.
		await Promise.allSettled(
			closing.map((entry) => {
				const closed = entry.promise.then(async (opened) => {
					if (opened.ok) await opened.connection.close();
				});
				if (entry.opened) return closed;
				void closed.catch(() => undefined);
				return undefined;
			}),
		);
	}

	// ---- settings, history and the settings page ---------------------------------------

	/** The stored settings of `thing` (or the defaults when it has no row). */
	async getSettings(thing: string): Promise<Settings> {
		return (await this.store.getSettings(thing)) ?? CORE_DEFAULTS;
	}

	/** Applies `patch` to `thing`'s settings; refuses two chosen skills with one name. A read-only flag left out stays. */
	async setSettings(thing: string, patch: SomeSettings): Promise<Result<{ settings: Settings }>> {
		return this.serial(thing, async () => {
			const current = await this.getSettings(thing);
			const next = mergeSettings(current, patch);
			const problem = chosenProblem(next, await this.store.listCreated(thing));
			if (problem !== null) return failure("invalid", problem);
			if (next.profile !== current.profile || !sameJson(next.skills, current.skills)) {
				const clash = await this.clashWithMain(thing, next);
				if (clash !== null) return failure("invalid", clash);
			}
			await this.store.saveSettings(thing, next);
			const refresh =
				next.backend === "off" ||
				next.backend !== current.backend ||
				next.profile !== current.profile ||
				!sameJson(next.skills, current.skills);
			if (refresh) await this.drop(thing);
			return { ok: true, settings: next };
		});
	}

	/**
	 * Under `all`: why a listed skill of another profile can't be chosen (the main profile has one of the name), or
	 * `null`. Not checked while the backend is off, nor when the main profile's list can't be read: the name is then
	 * used by neither (`chosenSkills`, `chosenProfile`).
	 */
	private async clashWithMain(thing: string, settings: Settings): Promise<string | null> {
		if (settings.backend === "off" || settings.profile === "" || settings.skills.choose !== "all") return null;
		const extra = chosenEntries(settings, []);
		if (extra.length === 0) return null;
		const list = await within(
			this.withConnection(thing, settings.profile, (conn) => conn.connection.skills.list({ archived: false })),
			this.firstWaitMs,
		);
		if (list === TIMEOUT || !list.ok) return null;
		const main = new Set(list.skills.filter((s) => classifySkill(s) === "available").map((s) => s.name));
		const clash = extra.find((entry) => main.has(entry.name));
		return clash === undefined ? null : clashText(clash.name, settings.profile, clash.profile);
	}

	/** Runs `run` on a temporary connection of `profile`, also while this place's backend is (still) off. */
	private async withConnection<T>(
		thing: string,
		profile: string,
		run: (conn: Conn) => Promise<T>,
	): Promise<T | Failure> {
		const conn = await this.open(thing, null, PAGE_CONVERSATION, profile, true);
		if (!conn.ok) return conn;
		try {
			return await run(conn);
		} catch (error) {
			return failure("refused", `profile "${profile}" could not be read: ${messageOf(error)}`);
		} finally {
			await conn.connection.close();
		}
	}

	// ---- an agent's changes to the settings ----------------------------------------------

	/**
	 * What an agent's choice must pass beyond `agentLoosening` (the caller's rights are checked before this runs
	 * anything): every newly connected profile answers, every newly listed skill is one of its profile's, and the
	 * provider tools are no wider. `undefined` when it does.
	 */
	async checkAgentChoice(thing: string, base: Settings, next: Settings): Promise<Failure | undefined> {
		const added = next.skills.listed.filter(
			(e) => !base.skills.listed.some((b) => b.profile === e.profile && b.name === e.name),
		);
		const profiles = new Set(added.map((entry) => entry.profile));
		const connects = next.profile !== base.profile || (next.backend === "hermes" && base.backend !== "hermes");
		if (next.profile !== "" && connects) profiles.add(next.profile);
		for (const profile of profiles) {
			const names = added.filter((entry) => entry.profile === profile).map((entry) => entry.name);
			const problem = await this.withConnection(thing, profile, async (conn): Promise<Failure | undefined> => {
				if (names.length === 0) return undefined;
				const known = await this.skillNames(conn);
				if (!known.ok) return known;
				const unknown = names.find((name) => !known.names.has(name));
				return unknown === undefined
					? undefined
					: failure("not-found", `profile "${profile}" has no skill "${unknown}".`);
			});
			if (problem !== undefined) {
				return failure(problem.reason, `profile "${profile}" can't be chosen: ${problem.message}`);
			}
		}
		return await this.checkAgentTools(thing, base, next);
	}

	private async checkAgentTools(thing: string, base: Settings, next: Settings): Promise<Failure | undefined> {
		let widening = toolWidening(base, next, null);
		if (widening !== null && next.profile !== "") {
			const tools = await this.withConnection(thing, next.profile, async (conn) =>
				conn.info.abilities.providerTools ? await this.allTools(conn) : { ok: true as const, tools: [] },
			);
			if (tools.ok) widening = toolWidening(base, next, tools.tools);
		}
		return widening === null ? undefined : failure("refused", widening);
	}

	/** Every skill name of a connection's profile, archived ones too. */
	private async skillNames(conn: Conn): Promise<{ ok: true; names: Set<string> } | Failure> {
		const active = await conn.connection.skills.list({ archived: false });
		if (!active.ok) return active;
		const archived = await conn.connection.skills.list({ archived: true });
		if (!archived.ok && archived.reason !== "unsupported") return archived;
		return {
			ok: true,
			names: new Set([...active.skills, ...(archived.ok ? archived.skills : [])].map((skill) => skill.name)),
		};
	}

	/**
	 * What an agent can choose from: each of `profiles` with its companion's state and skill names, and the main
	 * profile's provider tool names with whether the place allows them. With `probe` false nothing is started.
	 */
	async choices(
		place: PlaceCall,
		profiles: readonly string[],
		probe: boolean,
	): Promise<Pick<Choices, "profiles" | "providerTools">> {
		const settings = place.settings;
		const created = await this.store.listCreated(place.thing);
		const used = new Set([settings.profile, ...chosenEntries(settings, created).map((entry) => entry.profile)]);
		let providerTools: Choices["providerTools"] = [];
		const one = async (profile: string): Promise<Choices["profiles"][number]> => {
			const row = { profile, used: used.has(profile), message: "", skills: [] };
			if (!probe) return { ...row, companion: "not-checked" };
			const read = this.withConnection(place.thing, profile, async (conn) => {
				const list = await conn.connection.skills.list({ archived: false });
				if (profile === settings.profile && conn.info.abilities.providerTools) {
					const tools = await this.allTools(conn);
					if (tools.ok) {
						const allowed = new Set(
							allowedProviderTools(tools.tools, settings.providerTools, settings.mode).map((tool) => tool.name),
						);
						providerTools = tools.tools.map((tool) => ({ name: tool.name, allowed: allowed.has(tool.name) }));
					}
				}
				return list;
			});
			const list = await within(read, this.firstWaitMs);
			if (list === TIMEOUT) return { ...row, companion: "loading" };
			if (!list.ok) return { ...row, companion: "unavailable", message: list.message };
			return {
				...row,
				companion: "ready",
				skills: list.skills.map((skill) => ({ name: skill.name, state: skill.state })),
			};
		};
		const rows = await Promise.all([...new Set(profiles)].filter((p) => p !== "").map(one));
		return { profiles: rows, providerTools };
	}

	/** Removes a name that joined the skill choice by creation. */
	async removeCreated(thing: string, entry: CreatedEntry): Promise<Result> {
		await this.store.removeCreated(thing, entry);
		this.dropLoads(thing);
		return { ok: true };
	}

	/** The changes to show: running and waiting always, the newest 500 finished ones, newest first by `at`. */
	async recentChanges(thing: string): Promise<Change[]> {
		return keepChanges(await this.store.listChanges(thing));
	}

	/** A profile's skills for the settings page: active/stale/disabled and archived, by name. */
	async skillsOf(place: PlaceCall, profile: string): Promise<SkillsOfAnswer> {
		if (typeof profile !== "string" || !CHOSEN_PROFILE_RE.test(profile)) {
			return failure("invalid", `"${String(profile)}" is not a profile name`);
		}
		const opened = await this.open(place.thing, null, PAGE_CONVERSATION, profile);
		if (!opened.ok) return opened;
		try {
			const active = await opened.connection.skills.list({ archived: false });
			if (!active.ok) return active;
			const archived = await opened.connection.skills.list({ archived: true });
			if (!archived.ok && archived.reason !== "unsupported") return archived;
			const skills = [...active.skills];
			if (archived.ok) {
				const seen = new Set(skills.map((skill) => skill.name));
				skills.push(...archived.skills.filter((skill) => !seen.has(skill.name)));
			}
			skills.sort((a, b) => a.name.localeCompare(b.name));
			return { ok: true, skills };
		} finally {
			await opened.connection.close();
		}
	}

	/** The page's connection view: each used profile's state and message, and all provider tools with `allowed`. */
	async connectionInfo(place: PlaceCall): Promise<ConnectionsAnswer> {
		const settings = place.settings;
		const created = await this.store.listCreated(place.thing);
		const used = [settings.profile, ...chosenEntries(settings, created).map((entry) => entry.profile)].filter(
			(profile, index, all) => profile !== "" && all.indexOf(profile) === index,
		);
		const profiles: ConnectionsAnswer["profiles"] = [];
		let providerTools: ConnectionsAnswer["providerTools"] = [];
		let mainConn: Conn | undefined;
		for (const profile of used) {
			if (settings.backend === "off") {
				profiles.push({ profile, state: "off", message: "" });
				continue;
			}
			const probe = await this.probe(place.thing, profile);
			profiles.push({ profile, state: probe.state, message: probe.message });
			if (probe.conn === undefined) continue;
			if (profile === settings.profile) mainConn = probe.conn;
			else await probe.conn.connection.close();
		}
		if (mainConn !== undefined) {
			try {
				if (settings.mode === "like-hermes") {
					const asked = await within(this.learningOf(mainConn), this.sectionWaitMs);
					const row = profiles.find((each) => each.profile === settings.profile);
					if (asked !== TIMEOUT && asked.learning === null && row !== undefined) {
						row.message = asked.failed === null ? OLD_COMPANION : unread(asked.failed);
					}
				}
				const { abilities } = mainConn.info;
				const row = profiles.find((each) => each.profile === settings.profile);
				const records = settings.mode === "like-hermes" && settings.record && abilities.providerTools;
				if (records && !abilities.record && row !== undefined) {
					row.message = [row.message, NO_RECORDING].filter(Boolean).join(" ");
				}
				if (mainConn.info.abilities.providerTools) {
					const tools = await within(this.allTools(mainConn), this.sectionWaitMs);
					if (tools !== TIMEOUT && tools.ok) {
						const names = allowedProviderTools(tools.tools, settings.providerTools, settings.mode);
						const allowed = new Set(names.map((tool) => tool.name));
						providerTools = tools.tools.map((tool) => ({ ...tool, allowed: allowed.has(tool.name) }));
					}
				}
			} finally {
				await mainConn.connection.close();
			}
		}
		return { profiles, providerTools };
	}

	// ---- recording a person's typed messages -----------------------------------------

	/**
	 * Records what a person typed in a conversation, in Like Hermes with the switch on: each entry once, a message with
	 * a key or a sign-in link not at all. A failure stops at that message; only `unavailable` is certain not to have
	 * stored it, so only then is it handed in again. The settings are read for each message as its turn comes, not
	 * taken from `call`: switching off also stops what is waiting.
	 */
	record(call: WorkerCall, messages: readonly Typed[]): Promise<Result<{ recorded: number }>> {
		const { thing, session, conversation } = call;
		return this.serial(recordLane(thing), async () => {
			let recorded = 0;
			for (const { entry, text } of messages) {
				const { backend, profile, mode, record } = await this.getSettings(thing);
				if (backend === "off" || profile === "" || mode !== "like-hermes" || !record) break;
				if (notRecorded(text)) continue;
				const why = withheld(text);
				if (why !== undefined) {
					this.log(`hermes-bridge: a message was not recorded: it ${why}`);
					continue;
				}
				const at = { thing, profile, session, conversation };
				const row = (await this.store.listRecorded(thing)).find((each) => sameRecorded(each, at)) ?? {
					...at,
					count: 0,
					lastAt: "",
					entries: [],
				};
				if (row.entries.includes(entry)) continue;
				const conn = await this.openFor(thing, session, conversation, profile);
				if (!conn.ok) return conn;
				if (!conn.info.abilities.record) return failure("unsupported", NO_RECORDING);
				const now = new Date().toISOString();
				const handled = [...row.entries, entry].slice(-ENTRIES_KEPT);
				const claimed = { ...row, count: row.count + 1, lastAt: now, entries: handled };
				// Noted before it is sent: whatever may be stored is listed, and so can be deleted.
				await this.store.putRecorded(claimed);
				const answer = await conn.connection.sessions.record({
					conversation: scopedConversation(session, conversation),
					id: entry,
					at: now,
					turn: claimed.count,
					messages: [{ role: "user", text }],
				});
				if (answer.ok && answer.recorded !== false) recorded++;
				else if (answer.ok) await this.store.putRecorded({ ...row, entries: handled });
				else if (answer.reason !== "uncertain") {
					await this.store.putRecorded(row);
					return answer;
				}
			}
			return { ok: true as const, recorded };
		});
	}

	/** The conversations of `thing` with recorded messages; no text. */
	async recorded(thing: string): Promise<Array<RecordedAt & { count: number; lastAt: string }>> {
		return (await this.store.listRecorded(thing))
			.filter((row) => row.count > 0)
			.map(({ profile, session, conversation, count, lastAt }) => ({
				profile,
				session,
				conversation,
				count,
				lastAt,
			}));
	}

	/** Removes the recorded messages of one conversation, or of every one this place recorded. */
	deleteRecorded(thing: string, only?: RecordedAt): Promise<Result> {
		return this.serial(recordLane(thing), async (): Promise<Result> => {
			for (const row of await this.store.listRecorded(thing)) {
				if (only !== undefined && !sameRecorded(row, only)) continue;
				if (row.count > 0) {
					const conn = await this.open(thing, row.session, row.conversation, row.profile, true);
					if (!conn.ok) return conn;
					try {
						const answer = await conn.connection.sessions.forget(
							scopedConversation(row.session, row.conversation),
						);
						if (!answer.ok) return answer;
					} finally {
						await conn.connection.close();
					}
				}
				await this.store.deleteRecorded(row);
			}
			return { ok: true };
		});
	}

	// ---- worker-facing reads ---------------------------------------------------------

	/** What this place offers the agent: state, mode, memory files, skills, search and allowed provider tools. */
	async offer(call: WorkerCall): Promise<OfferAnswer> {
		const settings = call.settings;
		const empty: OfferAnswer = {
			ok: true,
			state: "off",
			mode: settings.mode,
			files: [],
			skills: false,
			search: false,
			providerTools: [],
		};
		if (settings.backend === "off" || settings.profile === "") return empty;
		const ready = await within(
			(async () => {
				const conn = await this.openFor(call.thing, call.session, call.conversation, settings.profile);
				if (!conn.ok) return conn;
				const tools = conn.info.abilities.providerTools ? await this.allowedTools(conn, settings) : undefined;
				const { learning } = settings.mode === "like-hermes" ? await this.learningOf(conn) : NOT_ASKED;
				return { ok: true as const, info: conn.info, providerTools: tools?.ok ? tools.tools : [], learning };
			})(),
			// The tools come with the first section, also on a cold start: the section's tool note names them.
			this.down.has(call.thing) ? this.sectionWaitMs : this.firstWaitMs,
		);
		if (ready === TIMEOUT || !ready.ok) this.down.add(call.thing);
		if (ready === TIMEOUT) return { ...empty, state: "loading" };
		if (!ready.ok) return empty;
		return {
			ok: true,
			state: "ready",
			mode: settings.mode,
			files: [...ready.info.abilities.files],
			skills: ready.info.abilities.skills && settings.profile !== "",
			search: ready.info.abilities.search,
			providerTools: ready.providerTools,
			...(ready.learning === null
				? {}
				: {
						learning: {
							memoryEvery: ready.learning.memoryEvery,
							skillEvery: ready.learning.skillEvery,
							reviews: ready.learning.reviews,
						},
					}),
		};
	}

	/**
	 * The prompt section, built once per conversation and kept byte for byte; the loading line while not ready. A load
	 * that takes longer than the wait goes on, and a later request uses it.
	 */
	async prompt(call: WorkerCall, tools: readonly string[]): Promise<PromptAnswer> {
		const settings = call.settings;
		if (settings.backend === "off" || settings.profile === "") return { ok: true, text: "" };
		const key = conversationKey(call.thing, call.session, call.conversation);
		const shape = sectionShape(settings);
		const cached = this.promptCache.get(key);
		if (cached?.shape === shape) return { ok: true, text: cached.text };
		let loading = this.loading.get(key);
		if (loading?.shape !== shape) loading = this.load(key, call, shape);
		const long = this.down.has(call.thing) ? 0 : loading.startedAt + this.firstWaitMs - Date.now();
		if (loading.result === undefined) await within(loading.done, Math.max(this.sectionWaitMs, long));
		const notYet: PromptAnswer = { ok: true, text: loadingLine(settings.profile) };
		const ready = loading.result;
		if (ready === undefined) {
			if (!loading.dropped) {
				this.down.add(call.thing);
				loading.late = true;
				const ms = Date.now() - loading.startedAt;
				this.note(
					key,
					`waiting:${loading.step}`,
					`prompt section not ready after ${ms} ms (waiting for ${loading.step}); it loads in the background`,
				);
			}
			return notYet;
		}
		// A request that waited beside this one may have built it already.
		const built = this.promptCache.get(key);
		if (built?.shape === shape) return { ok: true, text: built.text };
		if (loading.dropped) return notYet;
		if (!ready.ok) return ready.notReady ? notYet : ready.failure;
		this.loading.delete(key);
		const text = buildPromptSection({
			profile: settings.profile,
			memoryEntries: ready.data.memory,
			userEntries: ready.data.user,
			skills: ready.data.skills.map((entry) => ({
				name: entry.name,
				description: entry.skill?.description ?? "",
				readOnly: isReadOnly(settings, entry.profile, entry.name),
			})),
			tools,
			...(ready.data.learning === null
				? {}
				: {
						memoryGuidance: ready.data.learning.memoryGuidance,
						skillGuidance: ready.data.learning.skillGuidance,
					}),
		});
		this.promptCache.set(key, { shape, text });
		return { ok: true, text };
	}

	/** Starts the load of a conversation's prompt section; a load for other settings is given up. */
	private load(key: string, call: WorkerCall, shape: string): Loading {
		const previous = this.loading.get(key);
		if (previous !== undefined) previous.dropped = true;
		const loading: Loading = {
			shape,
			startedAt: Date.now(),
			step: "settings",
			dropped: false,
			late: false,
			result: undefined,
			done: Promise.resolve(),
		};
		this.loading.set(key, loading);
		const watch: GatherWatch = {
			step: (step) => {
				loading.step = step;
			},
			dropped: () => loading.dropped,
		};
		loading.done = this.detach(() => this.gather(call, watch))
			.catch((error): SectionGather => {
				const value = failure("refused", `the section could not be loaded: ${messageOf(error)}`);
				return { ok: false, failure: value, notReady: true };
			})
			.then((result) => {
				loading.result = result;
				if (loading.dropped) return;
				const ms = Date.now() - loading.startedAt;
				if (result.ok) {
					if (loading.late) this.log(`hermes-bridge: prompt section ready after ${ms} ms`);
					this.logged.delete(key);
					this.down.delete(call.thing);
					return;
				}
				// A failure is not kept: the next request loads again.
				this.loading.delete(key);
				this.down.add(call.thing);
				const reason = result.failure.reason;
				this.note(
					key,
					`failed:${loading.step}:${reason}`,
					`prompt section not ready: ${loading.step} failed (${reason}) after ${ms} ms; tried again on the next request`,
				);
			});
		return loading;
	}

	/** A load that read the created names before they changed would list the wrong skills: it is given up. */
	private dropLoads(thing: string): void {
		for (const [key, loading] of this.loading) {
			if (!key.startsWith(`${thing}\0`)) continue;
			loading.dropped = true;
			this.loading.delete(key);
		}
	}

	/** Logs `line` unless the same was logged for this conversation since its section last loaded. */
	private note(key: string, what: string, line: string): void {
		const seen = this.logged.get(key) ?? new Set<string>();
		if (seen.has(what)) return;
		this.logged.set(key, seen.add(what));
		this.log(`hermes-bridge: ${line}`);
	}

	/** Reads fresh what the prompt section and a review need: memory entries and the chosen, usable skills. */
	private async gather(call: WorkerCall, watch?: GatherWatch): Promise<SectionGather> {
		const settings = call.settings;
		const created = await this.store.listCreated(call.thing);
		const problem = chosenProblem(settings, created);
		if (problem !== null) return { ok: false, failure: failure("invalid", problem), notReady: false };
		const notReady = (value: Failure): SectionGather => ({ ok: false, failure: value, notReady: true });
		// A load given up opens no connection: its conversation's connections were closed.
		const gaveUp = (): SectionGather => notReady(failure("unavailable", "the settings changed while loading"));
		if (watch?.dropped()) return gaveUp();
		watch?.step("open");
		const main = await this.openFor(call.thing, call.session, call.conversation, settings.profile);
		if (!main.ok) return { ok: false, failure: main, notReady: true };
		let data: Gathered = { memory: [], user: [], skills: [], ...NOT_ASKED };
		if (settings.mode === "like-hermes") {
			watch?.step("learning");
			data = { ...data, ...(await this.learningOf(main)) };
		}
		if (main.info.abilities.files.length > 0) {
			watch?.step("memory.read");
			const read = await main.connection.memory.read();
			if (!read.ok && read.reason !== "unsupported") return notReady(read);
			if (read.ok) {
				for (const target of read.targets) {
					if (!main.info.abilities.files.includes(target.target)) continue;
					if (target.target === "memory") data.memory = target.entries;
					else data.user = target.entries;
				}
			}
		}
		const byProfile = new Map<string, Skill[]>();
		for (const profile of chosenProfiles(settings, created)) {
			const isMain = profile === settings.profile;
			if (watch?.dropped()) return gaveUp();
			if (!isMain) watch?.step("open");
			const conn = isMain ? main : await this.openFor(call.thing, call.session, call.conversation, profile);
			if (!conn.ok) {
				if (isMain) return notReady(conn);
				continue;
			}
			watch?.step("skills.list");
			const list = await conn.connection.skills.list({ archived: false });
			if (!list.ok) {
				if (isMain && settings.skills.choose === "all") return notReady(list);
				continue;
			}
			byProfile.set(profile, list.skills);
		}
		const resolved = chosenSkills(settings, created, byProfile);
		if (resolved.problem !== null) {
			return { ok: false, failure: failure("invalid", resolved.problem), notReady: false };
		}
		data.skills = usableSkills(resolved.entries);
		return { ok: true, data };
	}

	/** The recall section for a person's `message`: notes, not instructions; empty, unchanged or not ready -> "". */
	async recall(call: WorkerCall, message: string): Promise<RecallAnswer> {
		const settings = call.settings;
		if (settings.backend === "off" || settings.profile === "" || message.trim() === "") return { ok: true, text: "" };
		const raw = await within(
			(async (): Promise<Result<{ text: string }>> => {
				const conn = await this.openFor(call.thing, call.session, call.conversation, settings.profile);
				if (!conn.ok) return conn;
				if (!conn.info.abilities.recall) {
					return failure("unsupported", "recall is not available for this profile");
				}
				try {
					return await conn.connection.memory.recall(message);
				} catch (error) {
					return failure("refused", `recall failed: ${messageOf(error)}`);
				}
			})(),
			this.sectionWaitMs,
		);
		if (raw === TIMEOUT || !raw.ok) return { ok: true, text: "" };
		const text = raw.text.trim();
		const key = conversationKey(call.thing, call.session, call.conversation);
		if (text === "") {
			this.lastRecall.delete(key);
			return { ok: true, text: "" };
		}
		if (this.lastRecall.get(key) === text) return { ok: true, text: "" };
		this.lastRecall.set(key, text);
		return { ok: true, text: recallSection(text) };
	}

	/**
	 * What a review needs, read fresh (not from the prompt's cache): automatic (false in Manual), its model, the
	 * chosen skills, memory entries and this conversation's changes as text, the memory files, and `remember` (the
	 * allowed `_remember` tool) only when the profile has no memory file.
	 */
	async review(call: WorkerCall): Promise<ReviewAnswer> {
		const settings = call.settings;
		if (settings.backend === "off" || settings.profile === "") {
			return failure("unavailable", "Review is not connected here: no profile is chosen or the backend is off.");
		}
		const gathered = await this.gather(call);
		if (!gathered.ok) return gathered.failure;
		const main = await this.openFor(call.thing, call.session, call.conversation, settings.profile);
		if (!main.ok) return main;
		const files = [...main.info.abilities.files];
		// As Hermes, a review in Like Hermes has the memory files and the skills, never the provider's tools.
		const like = settings.mode === "like-hermes";
		let remember: string | null = null;
		let recall: string | null = null;
		if (!like && main.info.abilities.providerTools) {
			const tools = await this.allTools(main);
			if (tools.ok) {
				// A review looks for what is known before it saves, whatever the agents may call.
				recall = tools.tools.find((tool) => isRecallTool(tool.name))?.name ?? null;
				const allowed = allowedProviderTools(tools.tools, settings.providerTools, settings.mode);
				if (files.length === 0) remember = allowed.find((tool) => isRememberTool(tool.name))?.name ?? null;
			}
		}
		const changes = (await this.store.listChanges(call.thing)).filter(
			(change) => change.session === call.session && change.conversation === call.conversation,
		);
		const text = buildReviewText({
			profile: settings.profile,
			skills: gathered.data.skills.map((entry) => ({
				name: entry.name,
				description: entry.skill?.description ?? "",
				locked: (entry.skill?.locked ?? false) || isReadOnly(settings, entry.profile, entry.name),
			})),
			memoryEntries: gathered.data.memory,
			userEntries: gathered.data.user,
			changes,
		});
		const { learning, failed } = gathered.data;
		const why =
			failed === null ? OLD_COMPANION : `${unread(failed)}, so this review used the plugin's own instructions.`;
		return {
			ok: true,
			automatic: settings.mode !== "manual" && (learning?.reviews ?? true),
			model: settings.reviewModel,
			text,
			files,
			remember,
			recall,
			like,
			prompts: learning?.prompts ?? null,
			fallback: !like || learning?.prompts ? null : learning === null ? why : NO_PROMPTS,
		};
	}

	/** Session search on the main profile. */
	async search(call: WorkerCall, ask: { query: string } | { session: string; around: string }): Promise<SearchAnswer> {
		const settings = call.settings;
		if (settings.backend === "off" || settings.profile === "") {
			return failure("unavailable", "Session search is not connected here: no profile is chosen.");
		}
		const conn = await this.openFor(call.thing, call.session, call.conversation, settings.profile);
		if (!conn.ok) return conn;
		if (!conn.info.abilities.search)
			return failure("unsupported", "Session search is not available for this profile.");
		try {
			return await conn.connection.sessions.search(ask);
		} catch (error) {
			return failure("refused", `session search failed: ${messageOf(error)}`);
		}
	}

	/** Reads a chosen skill or one of its files; gives `folder` only when the conversation works on this machine. */
	async skillRead(call: WorkerCall, name: string, file?: string): Promise<SkillReadAnswer> {
		const settings = call.settings;
		if (settings.backend === "off" || settings.profile === "") {
			return failure("unavailable", "Skills are not connected here: no profile is chosen.");
		}
		const created = await this.store.listCreated(call.thing);
		const problem = chosenProblem(settings, created);
		if (problem !== null) return failure("invalid", problem);
		const resolved = await this.chosenProfile(call, settings, created, name);
		if (!resolved.ok) return resolved;
		const conn = await this.openFor(call.thing, call.session, call.conversation, resolved.profile);
		if (!conn.ok) return conn;
		let result: Result<{ content: string; files: string[]; folder?: string }>;
		try {
			result = await conn.connection.skills.read(name, file);
		} catch (error) {
			return failure("refused", `skill read failed: ${messageOf(error)}`);
		}
		if (!result.ok) return result;
		if (call.onServerMachine === false) {
			return {
				ok: true,
				content: `${result.content}\n\nNote: this skill's folder is on the server's machine, so its scripts can't be run from here. You can still read a text file from the skill.`,
				files: result.files,
			};
		}
		const answer: SkillReadAnswer = { ok: true, content: result.content, files: result.files };
		if (result.folder !== undefined) answer.folder = result.folder;
		return answer;
	}

	/**
	 * The profile a chosen skill comes from by plain name; `all` takes the main profile's enabled skills and the
	 * listed skills of other profiles, and refuses a name both have.
	 */
	private async chosenProfile(
		call: WorkerCall,
		settings: Settings,
		created: readonly CreatedEntry[],
		name: string,
	): Promise<{ ok: true; profile: string } | Failure> {
		if (settings.skills.choose === "all") {
			const main = await this.openFor(call.thing, call.session, call.conversation, settings.profile);
			if (!main.ok) return main;
			const list = await main.connection.skills.list({ archived: false });
			if (!list.ok) return list;
			const skill = list.skills.find((item) => item.name === name);
			const inMain = skill !== undefined && classifySkill(skill) === "available";
			const extra = chosenEntries(settings, created).find((entry) => entry.name === name);
			if (extra !== undefined) {
				return inMain
					? failure("invalid", clashText(name, settings.profile, extra.profile))
					: { ok: true, profile: extra.profile };
			}
			if (!inMain) return failure("refused", `skill "${name}" is not chosen for this place`);
			return { ok: true, profile: settings.profile };
		}
		const entries = chosenEntries(settings, created).filter((entry) => entry.name === name);
		if (entries.length === 0) return failure("refused", `skill "${name}" is not chosen for this place`);
		if (entries.length > 1) {
			return failure("invalid", `Two chosen skills share the name "${name}"; skills are used by plain name.`);
		}
		return { ok: true, profile: entries[0]!.profile };
	}

	// ---- changes ---------------------------------------------------------------------

	/** Changes one memory file (`target`), all or nothing: saved, waiting, rejected, or a Failure. */
	async memoryChange(
		call: ChangeCall,
		target: Target,
		changes: MemoryChange[],
		origin: WorkerOrigin,
	): Promise<ChangeAnswer> {
		return this.serial(call.thing, async (): Promise<ChangeAnswer> => {
			const key = changeKey(call.session, call.conversation, call.toolCall);
			const forward: MemoryForward = { target, changes };
			const existing = await this.store.changeByKey(key);
			if (existing !== undefined) {
				if (existing.part !== "memory" || !sameJson(existing.forward, forward)) {
					return failure("invalid", "This tool call id was already used for a different change.");
				}
				return (await this.repeat(existing)) as ChangeAnswer;
			}
			const admitted = call.settings;
			const settings = await this.currentSettings(call.thing);
			const blocked = this.mainRefusal(admitted, settings, "Memory");
			if (blocked) return blocked;
			if (target !== "memory" && target !== "user") return failure("invalid", "target must be memory or user");
			if (!Array.isArray(changes) || changes.length === 0) {
				return failure("invalid", "changes must be a non-empty array");
			}
			const refused = this.refusedText(changes.map((change) => (change.do === "remove" ? undefined : change.text)));
			if (refused) return refused;
			const conn = await this.openFor(call.thing, call.session, call.conversation, settings.profile);
			if (!conn.ok) return conn;
			if (!conn.info.abilities.files.includes(target)) {
				return failure("unsupported", `Memory file "${target}" is not available for this profile.`);
			}
			const read = await readMemoryEntries(conn.connection, target);
			if (!read.ok) {
				const failed = await this.store.putChange(
					this.newRow(call, {
						key,
						origin,
						part: "memory",
						profile: settings.profile,
						forward,
						status: "failed",
						result: read.failure,
						reason: read.failure.reason,
					}),
				);
				return failed ? read.failure : failure("not-found", "the settings thing was removed.");
			}
			const planned = planMemory(target, read.entries, changes);
			if (!planned.ok) {
				const failed = await this.store.putChange(
					this.newRow(call, {
						key,
						origin,
						part: "memory",
						profile: settings.profile,
						forward,
						status: "failed",
						result: planned.failure,
						reason: planned.failure.reason,
					}),
				);
				return failed ? planned.failure : failure("not-found", "the settings thing was removed.");
			}
			const reverse: MemoryForward | null = planned.reverse === null ? null : { target, changes: planned.reverse };
			const wait = decideChange({ part: "memory", mode: settings.mode, origin, changes }) === "wait";
			return (await this.startChange(
				this.newRow(call, {
					key,
					origin,
					part: "memory",
					profile: settings.profile,
					forward,
					reverse,
					after: planned.after as unknown as Json,
					status: wait ? "waiting" : "running",
				}),
			)) as ChangeAnswer;
		});
	}

	/** Changes one chosen skill's text or files (one skill per call): saved, waiting, rejected, or a Failure. */
	async skillChange(call: ChangeCall, changes: SkillChange[], origin: WorkerOrigin): Promise<ChangeAnswer> {
		return this.serial(call.thing, async (): Promise<ChangeAnswer> => {
			const key = changeKey(call.session, call.conversation, call.toolCall);
			const forward: SkillChangesForward = { changes };
			const existing = await this.store.changeByKey(key);
			if (existing !== undefined) {
				const mark: SkillMark = { mark: "archive", name: changes[0]?.name ?? "" };
				const deleted = changes[0]?.do === "delete" && sameJson(existing.forward, mark);
				if (existing.part !== "skills" || !(deleted || sameJson(existing.forward, forward))) {
					return failure("invalid", "This tool call id was already used for a different change.");
				}
				return (await this.repeat(existing)) as ChangeAnswer;
			}
			const admitted = call.settings;
			const settings = await this.currentSettings(call.thing);
			if (settings.backend === "off" || settings.profile === "") {
				return failure("unavailable", "Skills are not connected here: no profile is chosen or the backend is off.");
			}
			if (!Array.isArray(changes) || changes.length === 0) {
				return failure("invalid", "changes must be a non-empty array");
			}
			const names = new Set(changes.map((change) => change.name));
			if (names.size !== 1) {
				return failure("invalid", "A skill change covers one skill at a time; several names were given.");
			}
			const name = [...names][0]!;
			if (changes.filter((change) => change.do === "create").length > 1) {
				return failure("invalid", "Only one create per skill change is allowed.");
			}
			const deletes = changes.some((change) => change.do === "delete");
			if (deletes) {
				if (settings.mode !== "like-hermes")
					return failure("unsupported", "A skill is deleted in Like Hermes only.");
				if (origin !== "agent") return failure("refused", "A review never deletes a skill.");
				if (changes.length !== 1) return failure("invalid", "Delete one skill in a call of its own.");
			}
			const refused = this.refusedText(
				changes.map((change) =>
					"content" in change ? change.content : change.do === "patch" ? change.text : undefined,
				),
			);
			if (refused) return refused;
			const created = await this.store.listCreated(call.thing);
			const choiceProblem = chosenProblem(settings, created);
			if (choiceProblem !== null) return failure("invalid", choiceProblem);
			const chosen = chosenEntries(settings, created);
			const isCreate = changes.some((change) => change.do === "create");
			let profile: string;
			let conn: Conn;
			if (isCreate) {
				profile = settings.profile;
				const refusal = this.profileRefusal(admitted, settings, created, profile);
				if (refusal) return refusal;
				const main = await this.openFor(call.thing, call.session, call.conversation, profile);
				if (!main.ok) return main;
				const presence = await readPresence(main.connection, name);
				if (!presence.ok) return presence.failure;
				if (presence.presence !== "missing") {
					const inMain =
						settings.skills.choose === "all"
							? presence.presence === "available"
							: chosen.some((entry) => entry.profile === profile && entry.name === name);
					return failure(
						"exists",
						inMain
							? `skill "${name}" already exists in profile "${profile}".`
							: `skill "${name}" already exists in profile "${profile}" but is not chosen for this place; a person has to choose it first.`,
					);
				}
				const other = chosen.find((entry) => entry.name === name && entry.profile !== profile);
				if (other !== undefined) {
					return failure(
						"exists",
						`skill "${name}" is already chosen from profile "${other.profile}"; skills are used by plain name, so choose one.`,
					);
				}
				conn = main;
			} else {
				if (settings.skills.choose === "all") {
					const refusal = this.profileRefusal(admitted, settings, created, settings.profile);
					if (refusal) return refusal;
				}
				const resolved = await this.chosenProfile(call, settings, created, name);
				if (!resolved.ok) return resolved;
				profile = resolved.profile;
				const refusal = this.profileRefusal(admitted, settings, created, profile);
				if (refusal) return refusal;
				const opened = await this.openFor(call.thing, call.session, call.conversation, profile);
				if (!opened.ok) return opened;
				conn = opened;
			}
			const guarded = await this.readOnlyRefusal(call, settings, profile, changes);
			if (guarded !== undefined) return guarded;
			if (deletes) {
				const refused = await this.deleteRefusal(conn, name);
				if (refused !== undefined) return refused;
				return (await this.startChange(
					this.newRow(call, {
						key,
						origin,
						part: "skills",
						profile,
						forward: { mark: "archive", name } satisfies SkillMark,
						reverse: { mark: "restore", name } satisfies SkillMark,
						after: { name, existence: "archived" } satisfies SkillState,
					}),
				)) as ChangeAnswer;
			}
			const planned = await this.planSkills(conn, name, changes, isCreate);
			if (!planned.ok) {
				const failed = await this.store.putChange(
					this.newRow(call, {
						key,
						origin,
						part: "skills",
						profile,
						forward,
						status: "failed",
						result: planned.failure,
						reason: planned.failure.reason,
					}),
				);
				return failed ? planned.failure : failure("not-found", "the settings thing was removed.");
			}
			const wait = decideChange({ part: "skills", mode: settings.mode, origin }) === "wait";
			return (await this.startChange(
				this.newRow(call, {
					key,
					origin,
					part: "skills",
					profile,
					forward,
					folder: planned.folder,
					reverse: planned.reverse,
					after: planned.after as unknown as Json,
					status: wait ? "waiting" : "running",
				}),
			)) as ChangeAnswer;
		});
	}

	/**
	 * Why a skill can't be deleted: Hermes refuses a pinned or locked one, and a delete its settings hold for approval
	 * can't be staged, since it is an archive here. A companion that can't tell is older than deleting.
	 */
	private async deleteRefusal(conn: Conn, name: string): Promise<Failure | undefined> {
		const { learning, failed } = await this.learningOf(conn);
		if (failed !== null) return failure(failed.reason, `The skill was not deleted. ${unread(failed)}`);
		if (learning === null) return failure("unsupported", OLD_COMPANION);
		if (learning.skillApproval) {
			return failure("held", "Hermes holds skill writes for approval, so a skill can't be deleted from here.");
		}
		const list = await conn.connection.skills.list({ archived: false });
		if (!list.ok) return list;
		const skill = list.skills.find((each) => each.name === name);
		if (skill === undefined) return failure("not-found", `skill "${name}" was not found.`);
		if (skill.pinned) return failure("pinned", `skill "${name}" is pinned; a person unpins it in Hermes first.`);
		if (skill.locked) return failure("locked", `skill "${name}" is locked by the user.`);
		return undefined;
	}

	/** What the profile says about Hermes's learning (`Asked`), asked once per connection. */
	private async learningOf(conn: Conn): Promise<Asked> {
		const known = this.learned.get(conn.connection);
		if (known !== undefined) return { learning: known, failed: null };
		try {
			const answer = await conn.connection.learning?.();
			// A companion older than the question doesn't know it.
			if (answer === undefined || (!answer.ok && answer.reason === "unsupported")) return NOT_ASKED;
			if (!answer.ok) return { learning: null, failed: answer };
			this.learned.set(conn.connection, answer.learning);
			return { learning: answer.learning, failed: null };
		} catch (error) {
			return { learning: null, failed: failure("refused", messageOf(error)) };
		}
	}

	/**
	 * The refusal of a change that would reach a skill marked read-only, by name or by folder; also when that can't
	 * be told (a read-only skill, or the changed one, can't be read). `undefined`: the change may go on.
	 */
	private async readOnlyRefusal(
		at: { thing: string; session: string; conversation: string },
		settings: Settings,
		profile: string,
		changes: readonly SkillChange[],
	): Promise<Failure | undefined> {
		const marked = settings.skills.listed.filter((entry) => entry.readOnly === true);
		if (marked.length === 0) return undefined;
		const refused = (name: string): Failure => failure("refused", readOnlyText(name));
		const named: ProtectedSkill[] = marked.map((e) => ({ profile: e.profile, name: e.name }));
		const byName = protectedByName(named, profile, changes);
		if (byName !== null) return refused(byName);
		const unknown = (name: string, why: string): Failure =>
			failure("refused", `skills can't be changed while read-only skill "${name}" can't be checked: ${why}`);
		const read = async (of: string, name: string): Promise<Result<{ folder?: string }>> => {
			const conn = await this.openFor(at.thing, at.session, at.conversation, of);
			if (!conn.ok) return conn;
			try {
				return await conn.connection.skills.read(name);
			} catch (error) {
				return failure("refused", messageOf(error));
			}
		};
		const folders: ProtectedSkill[] = [];
		for (const entry of marked) {
			const found = await read(entry.profile, entry.name);
			if (found.ok) folders.push({ profile: entry.profile, name: entry.name, folder: found.folder });
			// A skill that isn't there, or that Hermes has switched off, has no folder to reach: its name is checked.
			else if (found.reason !== "not-found" && !/disabled/i.test(found.message)) {
				return unknown(entry.name, found.message);
			}
		}
		const byFolderName = protectedByName(folders, profile, changes);
		if (byFolderName !== null) return refused(byFolderName);
		if (changes.some((change) => change.do === "create")) return undefined;
		const target = await read(profile, changes[0]!.name);
		// The change itself fails on a skill that can't be read (`planSkills`, the backend).
		if (!target.ok || target.folder === undefined) return undefined;
		const byFolder = protectedByFolder(folders, target.folder, changes);
		return byFolder === null ? undefined : refused(byFolder);
	}

	/** The same for a stored change (approve, redo): its forward's skill changes under the settings in effect now. */
	private async storedReadOnlyRefusal(change: Change): Promise<Failure | undefined> {
		if (change.part !== "skills" || change.key.startsWith("undo/")) return undefined;
		const forward = shapeOf<SkillChangesForward | SkillMark>(change.forward);
		const changes: readonly SkillChange[] =
			"mark" in forward ? [{ do: "delete", name: forward.name }] : forward.changes;
		return await this.readOnlyRefusal(change, await this.currentSettings(change.thing), change.profile, changes);
	}

	/** Reads the touched files and plans `after`, the reverse (only when invertible) and the folder. */
	private async planSkills(
		conn: Conn,
		name: string,
		changes: SkillChange[],
		isCreate: boolean,
	): Promise<{ ok: true; after: SkillState; reverse: Json | null; folder: string | null } | Failed> {
		if (isCreate) {
			const planned = planSkillFiles({}, changes);
			if (!planned.ok) return planned;
			const after: SkillState = { ...skillFilesState(name, planned.after), existence: "present" };
			return { ok: true, after, reverse: { mark: "archive", name } satisfies SkillMark, folder: null };
		}
		for (const change of changes) {
			if (touchedFile(change) === null) {
				return {
					ok: false,
					failure: failure("invalid", `invalid file path: ${String("file" in change ? change.file : "")}`),
				};
			}
		}
		let root: Result<{ content: string; files: string[]; folder?: string }>;
		try {
			root = await conn.connection.skills.read(name);
		} catch (error) {
			return { ok: false, failure: failure("refused", `skill read failed: ${messageOf(error)}`) };
		}
		if (!root.ok) return { ok: false, failure: root };
		const pre: { [path: string]: string | null } = {};
		for (const path of touchedFiles(changes)) {
			if (path === "SKILL.md") {
				pre[path] = root.content;
				continue;
			}
			const read = await readSkillFile(conn.connection, name, path);
			if (!read.ok) return read;
			pre[path] = read.content;
		}
		const planned = planSkillFiles(pre, changes);
		if (!planned.ok) return planned;
		const reverse: SkillChangesForward | null = planned.reverse === null ? null : { changes: planned.reverse };
		return { ok: true, after: skillFilesState(name, planned.after), reverse, folder: root.folder ?? null };
	}

	/**
	 * Calls one allowed provider tool: `_recall` unlogged (a review also one that isn't allowed to agents), others by
	 * the table (waiting or saved). A review's remember is stored for the whole profile; an agent's says its scope.
	 */
	async providerCall(call: ChangeCall, name: string, args: Json, origin: WorkerOrigin): Promise<CallAnswer> {
		return this.serial(call.thing, async (): Promise<CallAnswer> => {
			const key = changeKey(call.session, call.conversation, call.toolCall);
			const existing = await this.store.changeByKey(key);
			if (existing !== undefined) {
				// A review's stored arguments carry the scope added below.
				const sent: ProviderForward = { name, args };
				const added: ProviderForward = { name, args: { ...(args as object), scope: "global" } as Json };
				const same = sameJson(existing.forward, sent) || (origin === "review" && sameJson(existing.forward, added));
				if (existing.part !== "provider" || !same) {
					return failure("invalid", "This tool call id was already used for a different change.");
				}
				return (await this.repeat(existing)) as CallAnswer;
			}
			const admitted = call.settings;
			const settings = await this.currentSettings(call.thing);
			const blocked = this.mainRefusal(admitted, settings, "Provider tools", "are");
			if (blocked) return blocked;
			const conn = await this.openFor(call.thing, call.session, call.conversation, settings.profile);
			if (!conn.ok) return conn;
			if (!conn.info.abilities.providerTools) {
				return failure("unsupported", "This profile has no memory provider tools.");
			}
			const tools = await this.allTools(conn);
			if (!tools.ok) return tools;
			// A review looks up what is known with the recall tool, allowed to agents or not.
			const reads = origin === "review" && isRecallTool(name);
			const offered = reads ? tools.tools : allowedProviderTools(tools.tools, settings.providerTools, settings.mode);
			const tool = offered.find((each) => each.name === name);
			if (tool === undefined) {
				return failure("refused", `provider tool "${name}" is not allowed for this place`);
			}
			const { parameters } = tool;
			const decision = decideChange({ part: "provider", mode: settings.mode, origin, tool: name });
			if (!isRecallTool(name)) {
				const finding = checkJsonText(args);
				if (finding !== undefined) return failure("refused", `Refused: ${finding.reason}.`);
			}
			if (decision === "run-unlogged") {
				try {
					const result = await conn.connection.memory.call(name, args, origin);
					return result.ok ? { ok: true, kind: "done", value: result.value } : result;
				} catch (error) {
					return failure("refused", `provider call failed: ${messageOf(error)}`);
				}
			}
			const whole = origin === "review" && isRememberTool(name);
			const forward: ProviderForward = { name, args: whole ? forWholeProfile(args, parameters) : args };
			return (await this.startChange(
				this.newRow(call, {
					key,
					origin,
					part: "provider",
					profile: settings.profile,
					forward,
					status: decision === "wait" ? "waiting" : "running",
				}),
			)) as CallAnswer;
		});
	}

	// ---- approval, rejection and Undo (people) ---------------------------------------

	/** Approves the waiting change `id`: settings, old-text check, fresh memory plan, then run (claimed atomically). */
	async approve(place: PlaceCall, id: string, by: string | null = null): Promise<Json> {
		return this.serial(place.thing, async (): Promise<Json> => {
			const change = await this.store.changeById(id);
			if (change === undefined || change.thing !== place.thing)
				return failure("not-found", `change "${id}" not found`);
			if (change.status === "saved" || change.status === "failed") return this.finished(change);
			if (change.status === "waiting") {
				const refusal =
					(await this.rowRefusal(place.thing, change.part, change.profile)) ??
					(await this.storedReadOnlyRefusal(change));
				if (refusal) return refusal;
				let memoryEntries: string[] | undefined;
				if (change.after !== null) {
					const check = await this.checkWaiting(change);
					if (!check.ok) return check.failure;
					if (!check.matches) {
						const outdated = failure("outdated", "the text changed while this change was waiting");
						const failedRow = { ...change, status: "failed" as const, by, ...failureFields(outdated) };
						if (!(await this.store.claimChange(failedRow, "waiting"))) {
							return await this.lostClaim(place, id, "failed");
						}
						return outdated;
					}
					if (check.row.kind === "memory") memoryEntries = check.row.entries;
				}
				let plannedFields: Partial<Pick<Change, "reverse" | "after" | "forward">> = await this.wholeProfile(change);
				if (memoryEntries !== undefined) {
					const forward = shapeOf<MemoryForward>(change.forward);
					const planned = planMemory(forward.target, memoryEntries, forward.changes);
					if (!planned.ok) {
						const failedRow = { ...change, status: "failed" as const, by, ...failureFields(planned.failure) };
						if (!(await this.store.claimChange(failedRow, "waiting"))) {
							return await this.lostClaim(place, id, "failed");
						}
						return planned.failure;
					}
					plannedFields = {
						reverse: planned.reverse === null ? null : { target: forward.target, changes: planned.reverse },
						after: planned.after as unknown as Json,
					};
					if (planned.after.entries.length === 0) {
						const stored = await this.markSaved(
							change,
							{ ok: true, kind: "saved", id: change.id },
							{ ...plannedFields, by },
						);
						if (stored === undefined) return await this.lostClaim(place, id, "saved");
						return stored.result!;
					}
				}
				const running: Change = { ...change, ...plannedFields, status: "running", by, result: null, reason: null };
				if (!(await this.store.claimChange(running, "waiting"))) return await this.lostClaim(place, id, "approved");
				return await this.performAndStore(running);
			}
			if (change.status === "running" || change.status === "uncertain") return await this.settle(change);
			return failure("refused", `this change is ${change.status} and cannot be approved`);
		});
	}

	/** Rejects the waiting change `id`: it never runs (claimed atomically from `waiting`). */
	async reject(place: PlaceCall, id: string, by: string | null = null): Promise<Result> {
		return this.serial(place.thing, async (): Promise<Result> => {
			const change = await this.store.changeById(id);
			if (change === undefined || change.thing !== place.thing)
				return failure("not-found", `change "${id}" not found`);
			if (change.status === "rejected") return { ok: true };
			if (change.status !== "waiting") {
				return failure("refused", `only a waiting change can be rejected; this one is ${change.status}`);
			}
			const rejected: Change = {
				...change,
				status: "rejected",
				by,
				result: { ok: true, kind: "rejected", id },
			};
			if (!(await this.store.claimChange(rejected, "waiting"))) {
				const now = await this.store.changeById(id);
				if (now === undefined || now.thing !== place.thing) return failure("not-found", `change "${id}" not found`);
				if (now.status === "rejected") return { ok: true };
				return failure("refused", `only a waiting change can be rejected; this one is ${now.status}`);
			}
			return { ok: true };
		});
	}

	/**
	 * Undoes the saved change `id`: its reverse becomes an Undo row (key `undo/<id>`, origin `person`) sent to the same
	 * backend and profile. Safe to repeat (an existing Undo row is compared exactly and never run twice); the original
	 * becomes `undone` only when the Undo succeeded; text changed since fails `outdated` and changes nothing.
	 * Transient read or backend failures stay retryable; only a real content mismatch is `outdated`.
	 */
	async undo(place: PlaceCall, id: string, by: string | null = null): Promise<Result<{ id?: string }>> {
		return this.serial(place.thing, async (): Promise<Result<{ id?: string }>> => {
			const original = await this.store.changeById(id);
			if (original === undefined || original.thing !== place.thing)
				return failure("not-found", `change "${id}" not found`);
			if (original.reverse === null) return failure("unsupported", "This change cannot be undone.");
			const existing = await this.store.changeByKey(`undo/${original.id}`);
			if (existing !== undefined) {
				if (existing.status !== "saved") {
					const refusal = await this.rowRefusal(place.thing, original.part, original.profile);
					if (refusal) return refusal;
				}
				return await this.resumeUndo(original, existing);
			}
			if (original.status === "undone") return { ok: true };
			if (original.status !== "saved") {
				return failure("refused", `Only a saved change can be undone; this one is ${original.status}.`);
			}
			const refusal = await this.rowRefusal(place.thing, original.part, original.profile);
			if (refusal) return refusal;
			const undoAfter = this.undoAfter(original);
			if (undoAfter === undefined) return failure("unsupported", "This change cannot be undone.");
			const undoRow: Change = {
				...original,
				id: globalThis.crypto.randomUUID(),
				key: `undo/${original.id}`,
				at: new Date().toISOString(),
				origin: "person",
				forward: original.reverse,
				reverse: null,
				after: undoAfter,
				result: null,
				status: "running",
				reason: null,
				by,
			};
			if (!(await this.store.putChange(undoRow))) return failure("not-found", "the settings thing was removed.");
			return await this.undoOutcome(original, undoRow, false);
		});
	}

	/**
	 * The state an Undo should leave: the original's pre-state, archived for a created skill; for a saved remember the
	 * entry it will delete.
	 */
	private undoAfter(original: Change): Snapshot | Remembered | undefined {
		if (original.part === "provider") return (original.after as unknown as Remembered | null) ?? undefined;
		const after = original.after as Snapshot | null;
		if (after === null) return undefined;
		if (isMemoryState(after)) return memorySwapped(after);
		if (isArchiveReverse(original.reverse) || isRestoreReverse(original.reverse)) {
			const existence = isArchiveReverse(original.reverse) ? "archived" : "present";
			return isSkillState(after) ? { name: after.name, existence } : undefined;
		}
		return reversedState(after, original.reverse);
	}

	/** The forward changes when a skill change is patches only (the lenient old/reverse-once rules apply). */
	private skillPatches(change: Change): SkillChange[] | undefined {
		if (change.part !== "skills") return undefined;
		const forward = shapeOf<SkillChangesForward | SkillMark>(change.forward);
		if (!("changes" in forward) || !Array.isArray(forward.changes) || forward.changes.length === 0) return undefined;
		return forward.changes.every((item) => item.do === "patch") ? forward.changes : undefined;
	}

	private async resumeUndo(original: Change, undoRow: Change): Promise<Result<{ id?: string }>> {
		if (undoRow.status === "saved") {
			const failureValue = await this.markUndone(original, undoRow);
			if (failureValue) return failureValue;
			return { ok: true, id: undoRow.id };
		}
		if (undoRow.status === "failed") {
			const stored = this.failureOf(undoRow);
			if (stored?.reason === "outdated") return stored;
		}
		return await this.undoOutcome(original, undoRow, true);
	}

	private failureOf(change: Change): Failure | undefined {
		const result = change.result;
		if (result === null || typeof result !== "object" || Array.isArray(result)) return undefined;
		if ((result as { ok?: Json }).ok !== false) return undefined;
		const reason = (result as { reason?: Json }).reason;
		const message = (result as { message?: Json }).message;
		if (typeof reason !== "string" || typeof message !== "string") return undefined;
		return result as unknown as Failure;
	}

	/** One read of the current row state for approval, repeat look-first and Undo. */
	private async readRowState(conn: Conn, shape: Snapshot): Promise<{ ok: true; row: RowState } | Failed> {
		if (isMemoryState(shape)) {
			const read = await readMemoryEntries(conn.connection, shape.target);
			return read.ok
				? { ok: true, row: { kind: "memory", entries: read.entries } }
				: { ok: false, failure: read.failure };
		}
		const read = await readSnapshot(conn.connection, shape);
		return read.ok ? { ok: true, row: { kind: "skill", state: read.state } } : { ok: false, failure: read.failure };
	}

	/** The shared state matcher: memory touched entries by side, skills by the snapshot fields expected pins. */
	private rowMatches(row: RowState, expected: Snapshot, side: "before" | "after"): boolean {
		if (isMemoryState(expected)) return row.kind === "memory" && memorySideMatches(row.entries, expected, side);
		return row.kind === "skill" && snapshotMatches(row.state, expected);
	}

	/** Whether the skill patches/whole changes apply to the current skill files of `row`. */
	private changesApply(row: RowState, changes: readonly SkillChange[]): boolean {
		return row.kind === "skill" && row.state.files !== undefined && applySkillFiles(row.state.files, changes).ok;
	}

	/** Decides what an Undo should do from one row read: already done, apply the reverse, or outdated. */
	private async undoAction(
		original: Change,
		undoRow: Change,
		recovery: boolean,
	): Promise<{ ok: true; action: "done" | "apply" | "outdated" } | Failed> {
		const conn = await this.openFor(undoRow.thing, undoRow.session, undoRow.conversation, undoRow.profile);
		if (!conn.ok) return { ok: false, failure: conn };
		if (original.part === "provider") return await this.undoRemember(conn, original.after as unknown as Remembered);
		const after = original.after as Snapshot | null;
		const undoAfter = undoRow.after as Snapshot | null;
		if (after === null || undoAfter === null) return { ok: true, action: "outdated" };
		const read = await this.readRowState(conn, after);
		if (!read.ok) return { ok: false, failure: read.failure };
		const row = read.row;
		if (isMemoryState(after)) {
			if (recovery && this.rowMatches(row, undoAfter, "after")) return { ok: true, action: "done" };
			return { ok: true, action: this.rowMatches(row, after, "after") ? "apply" : "outdated" };
		}
		const patches = this.skillPatches(original);
		if (patches !== undefined) {
			const reverse = shapeOf<SkillChangesForward | null>(original.reverse);
			if (reverse === null || !("changes" in reverse)) {
				return { ok: false, failure: failure("unsupported", "This change cannot be undone.") };
			}
			if (recovery) {
				if (this.rowMatches(row, undoAfter, "after")) return { ok: true, action: "done" };
				if (this.rowMatches(row, after, "after") || this.changesApply(row, reverse.changes)) {
					return { ok: true, action: "apply" };
				}
				if (this.changesApply(row, patches)) return { ok: true, action: "done" };
				return { ok: true, action: "outdated" };
			}
			return { ok: true, action: this.changesApply(row, reverse.changes) ? "apply" : "outdated" };
		}
		if (recovery && this.rowMatches(row, undoAfter, "after")) return { ok: true, action: "done" };
		return { ok: true, action: this.rowMatches(row, after, "after") ? "apply" : "outdated" };
	}

	/** What Undo of a remember does: delete the entry only while it still holds the saved text. */
	private async undoRemember(
		conn: Conn,
		kept: Remembered,
	): Promise<{ ok: true; action: "done" | "apply" | "outdated" } | Failed> {
		let read: Result<{ value: Json }>;
		try {
			read = await conn.connection.memory.call(kept.get, { memory_id: kept.memory_id }, "person");
		} catch (error) {
			return { ok: false, failure: failure("refused", `memory read failed: ${messageOf(error)}`) };
		}
		if (!read.ok) return { ok: false, failure: read };
		const entry = entryOf(read.value);
		if (entry === "gone") return { ok: true, action: "done" };
		if (entry === null) {
			return { ok: false, failure: failure("refused", "the memory provider's entry could not be read") };
		}
		return { ok: true, action: entry.content === kept.content ? "apply" : "outdated" };
	}

	private async undoOutcome(original: Change, undoRow: Change, recovery: boolean): Promise<Result<{ id?: string }>> {
		const decision = await this.undoAction(original, undoRow, recovery);
		if (!decision.ok) return await this.failUndo(undoRow, decision.failure);
		if (decision.action === "outdated") {
			return await this.failUndo(undoRow, failure("outdated", "the text changed after this change was made"));
		}
		if (decision.action === "done") return await this.finishUndo(original, undoRow);
		const applied = await this.callForward(undoRow);
		if (!applied.ok) return await this.failUndo(undoRow, applied.failure);
		if (
			original.part === "provider" &&
			(applied.result as { value?: { status?: Json } }).value?.status !== "deleted"
		) {
			return await this.failUndo(undoRow, failure("refused", "the memory provider did not delete the entry"));
		}
		return await this.finishUndo(original, undoRow);
	}

	private async finishUndo(original: Change, undoRow: Change): Promise<Result<{ id?: string }>> {
		const saved = await this.markSaved(undoRow, { ok: true });
		if (saved === undefined) return await this.unpersisted(undoRow);
		const failureValue = await this.markUndone(original, saved);
		if (failureValue) return failureValue;
		return { ok: true, id: saved.id };
	}

	private async failUndo(undoRow: Change, value: Failure): Promise<Failure> {
		const status = value.reason === "uncertain" ? "uncertain" : "failed";
		const next: Change = { ...undoRow, status, ...failureFields(value) };
		if (!(await this.store.claimChange(next, undoRow.status))) return await this.unpersisted(undoRow);
		return value;
	}

	private async markUndone(original: Change, undoRow: Change): Promise<Failure | undefined> {
		if (isArchiveReverse(original.reverse) && original.part === "skills") {
			await this.store.removeCreated(original.thing, { profile: original.profile, name: original.reverse.name });
			this.dropLoads(original.thing);
		}
		if (original.status === "undone") return undefined;
		const next: Change = { ...original, status: "undone", by: undoRow.by };
		if (await this.store.claimChange(next, original.status)) return undefined;
		const now = await this.store.changeById(original.id);
		return now?.status === "undone" ? undefined : await this.unpersisted(original);
	}

	// ---- internals: execution-time settings and store guards --------------------------

	/** The settings in effect now (a store read inside the per-thing queue for execution checks). */
	private async currentSettings(thing: string): Promise<Settings> {
		return (await this.store.getSettings(thing)) ?? CORE_DEFAULTS;
	}

	/** The profiles a place allows: its main profile and its chosen entries' ones. */
	private allowedProfiles(settings: Settings, created: readonly CreatedEntry[]): Set<string> {
		const profiles = new Set<string>();
		if (settings.profile !== "") profiles.add(settings.profile);
		for (const entry of chosenEntries(settings, created)) profiles.add(entry.profile);
		return profiles;
	}

	/** Refuses when `profile` was not allowed before the queue and is not allowed now. */
	private profileRefusal(
		admitted: Settings,
		current: Settings,
		created: readonly CreatedEntry[],
		profile: string,
	): Failure | undefined {
		const allowedBefore = this.allowedProfiles(admitted, created);
		const allowedNow = this.allowedProfiles(current, created);
		if (profile === "" || !allowedBefore.has(profile) || !allowedNow.has(profile)) {
			return failure("refused", `profile "${profile || "(none)"}" is no longer allowed here.`);
		}
		return undefined;
	}

	/** Execution-time check for a main-profile change queued with `admitted` settings. */
	private mainRefusal(
		admitted: Settings,
		current: Settings,
		what: string,
		verb: "is" | "are" = "is",
	): Failure | undefined {
		if (current.backend === "off" || current.profile === "") {
			return failure(
				"unavailable",
				`${what} ${verb} not connected here: no profile is chosen or the backend is off.`,
			);
		}
		if (current.profile !== admitted.profile) {
			return failure("refused", `profile "${admitted.profile || "(none)"}" is no longer allowed here.`);
		}
		return undefined;
	}

	/** Execution-time check for a stored row (approve/undo/settle): backend on and its profile still allowed. */
	private async rowRefusal(thing: string, part: ChangePart, profile: string): Promise<Failure | undefined> {
		const current = await this.currentSettings(thing);
		if (current.backend === "off") return failure("unavailable", "Hermes is off here.");
		const created = await this.store.listCreated(thing);
		const allowed =
			part === "skills"
				? this.allowedProfiles(current, created)
				: new Set(current.profile === "" ? [] : [current.profile]);
		if (profile === "" || !allowed.has(profile)) {
			return failure("refused", `profile "${profile}" is no longer allowed here.`);
		}
		return undefined;
	}

	/** A Failure when a row write did not land (settings removed or another caller moved the row). */
	private async unpersisted(change: Change): Promise<Failure> {
		const row = await this.store.changeById(change.id);
		return row === undefined
			? failure("not-found", "the settings thing was removed.")
			: failure("refused", `this change is ${row.status} and could not be updated.`);
	}

	/** What an approve that lost its transition claim answers from the stored row now. */
	private async lostClaim(place: PlaceCall, id: string, action: string): Promise<Json> {
		const row = await this.store.changeById(id);
		if (row === undefined || row.thing !== place.thing) return failure("not-found", `change "${id}" not found`);
		if (row.status === "saved" || row.status === "failed") return this.finished(row);
		if (row.status === "rejected") return { ok: true, kind: "rejected", id: row.id };
		return failure("refused", `this change is ${row.status} and cannot be ${action}`);
	}

	// ---- internals: change lifecycle -------------------------------------------------

	/** The base row for a new call; fields override the defaults (status `running`, nulls). */
	private newRow(
		call: ChangeCall,
		fields: Pick<Change, "key" | "origin" | "part" | "profile" | "forward"> & Partial<Change>,
	): Change {
		return {
			id: globalThis.crypto.randomUUID(),
			key: fields.key,
			thing: call.thing,
			conversation: call.conversation,
			session: call.session,
			at: new Date().toISOString(),
			origin: fields.origin,
			profile: fields.profile,
			part: fields.part,
			forward: fields.forward,
			folder: fields.folder ?? null,
			reverse: fields.reverse ?? null,
			after: fields.after ?? null,
			result: fields.result ?? null,
			status: fields.status ?? "running",
			reason: fields.reason ?? null,
			by: fields.by ?? null,
		};
	}

	private async startChange(change: Change): Promise<Json> {
		if (!(await this.store.putChange(change))) return failure("not-found", "the settings thing was removed.");
		if (change.status === "waiting") return { ok: true, kind: "waiting", id: change.id };
		return await this.performAndStore(change);
	}

	/** Marks a change saved with its persisted result and finalization reason (created name, adopt). */
	private async markSaved(
		change: Change,
		result: Json,
		fields: Partial<Pick<Change, "reverse" | "after" | "by">> = {},
	): Promise<Change | undefined> {
		const saved: Change = { ...change, ...fields, status: "saved", result, reason: null };
		const stored: Change = { ...saved, reason: await this.finalizeSaved(saved) };
		return (await this.store.claimChange(stored, change.status)) ? stored : undefined;
	}

	private async performAndStore(change: Change): Promise<Json> {
		const remembering = await this.beforeRemember(change);
		const outcome = await this.callForward(change);
		if (!outcome.ok) {
			const status = outcome.failure.reason === "uncertain" ? "uncertain" : "failed";
			const next: Change = { ...change, status, ...failureFields(outcome.failure) };
			if (!(await this.store.claimChange(next, change.status))) return await this.unpersisted(change);
			return outcome.failure;
		}
		const undo = remembering === undefined ? {} : await this.rememberUndo(change, remembering, outcome.result);
		if ((await this.markSaved(change, outcome.result, undo)) === undefined) return await this.unpersisted(change);
		return outcome.result;
	}

	/** A review's remember that waits from before it was stored for the whole profile: with that scope now. */
	private async wholeProfile(change: Change): Promise<Partial<Pick<Change, "forward">>> {
		if (change.part !== "provider" || change.origin !== "review") return {};
		const { name, args } = shapeOf<ProviderForward>(change.forward);
		if (!isRememberTool(name)) return {};
		const conn = await this.openFor(change.thing, change.session, change.conversation, change.profile);
		if (!conn.ok) return {};
		const tools = await this.allTools(conn);
		const tool = tools.ok ? tools.tools.find((each) => each.name === name) : undefined;
		if (tool === undefined) return {};
		const forward: ProviderForward = { name, args: forWholeProfile(args, tool.parameters) };
		return { forward };
	}

	/**
	 * Before a remember, what its Undo will need, and a second of its own (`remember.ts`). `undefined`, so no Undo:
	 * another call, or a provider that can't read and delete an entry by its id.
	 */
	private async beforeRemember(change: Change): Promise<Remembering | undefined> {
		if (change.part !== "provider" || change.key.startsWith("undo/")) return undefined;
		const { name, args } = shapeOf<ProviderForward>(change.forward);
		if (!isRememberTool(name)) return undefined;
		const conn = await this.openFor(change.thing, change.session, change.conversation, change.profile);
		if (!conn.ok) return undefined;
		const tools = await this.allTools(conn);
		if (!tools.ok) return undefined;
		const get = besideRemember(name, "get");
		const forget = besideRemember(name, "forget");
		const byId = (wanted: string) =>
			tools.tools.some((tool) => tool.name === wanted && declares(tool.parameters, "memory_id"));
		const remember = tools.tools.find((tool) => tool.name === name);
		if (remember === undefined || !byId(get) || !byId(forget)) return undefined;
		const content = (args as { [key: string]: Json } | null)?.[textArgument(remember.parameters)];
		if (typeof content !== "string") return undefined;
		return { conn, get, forget, content, since: await nextSecond() };
	}

	/** The Undo of a remember that answered `result`: only when the entry is proved to be the one this call made. */
	private async rememberUndo(
		change: Change,
		remembering: Remembering,
		result: Json,
	): Promise<Partial<Pick<Change, "reverse" | "after">>> {
		const { conn, get, forget, content, since } = remembering;
		const idOf = (answer: Json | null) => storedId((answer as { value?: Json } | null)?.value);
		const id = idOf(result);
		if (id === null) return {};
		const earlier = await this.store.listChanges(change.thing);
		if (earlier.some((row) => row.id !== change.id && row.profile === change.profile && idOf(row.result) === id)) {
			return {};
		}
		try {
			const read = await conn.connection.memory.call(get, { memory_id: id }, change.origin);
			if (!read.ok || !provenNew(read.value, content, since)) return {};
		} catch {
			return {};
		}
		const reverse: ProviderForward = { name: forget, args: { memory_id: id } };
		const after: Remembered = { get, memory_id: id, content };
		return { reverse, after };
	}

	/** Calls the backend operation of `change.forward`; returns the answer to store and hand back. */
	private async callForward(change: Change): Promise<ForwardResult> {
		const conn = await this.openFor(change.thing, change.session, change.conversation, change.profile);
		if (!conn.ok) return { ok: false, failure: conn };
		try {
			if (change.part === "memory") {
				const forward = shapeOf<MemoryForward>(change.forward);
				const result = await conn.connection.memory.change(forward.target, forward.changes, change.origin);
				return result.ok
					? { ok: true, result: { ok: true, kind: "saved", id: change.id } }
					: { ok: false, failure: result };
			}
			if (change.part === "skills") {
				const forward = shapeOf<SkillChangesForward | SkillMark>(change.forward);
				const result =
					"mark" in forward
						? await conn.connection.skills.mark(forward.name, forward.mark)
						: await conn.connection.skills.change(forward.changes, change.origin);
				if (!result.ok) return { ok: false, failure: result };
				// A delete is a change like any other; the Undo's own mark answers nothing more.
				const undoing = "mark" in forward && change.key.startsWith("undo/");
				return { ok: true, result: undoing ? { ok: true } : { ok: true, kind: "saved", id: change.id } };
			}
			const forward = shapeOf<ProviderForward>(change.forward);
			const result = await conn.connection.memory.call(forward.name, forward.args, change.origin);
			return result.ok
				? { ok: true, result: { ok: true, kind: "done", value: result.value } }
				: { ok: false, failure: result };
		} catch (error) {
			return { ok: false, failure: failure("uncertain", `the backend call failed: ${messageOf(error)}`) };
		}
	}

	/**
	 * After a saved change: a created skill joins the choice; a review's created skill is handed to the curator with
	 * `adopt` (a failure leaves the skill saved and returns the reason for `Change.reason`).
	 */
	private async finalizeSaved(change: Change): Promise<string | null> {
		if (change.part !== "skills") return null;
		const forward = shapeOf<SkillChangesForward | SkillMark>(change.forward);
		if ("mark" in forward) return null;
		const create = forward.changes.find((item) => item.do === "create");
		if (create === undefined) return null;
		const entry: CreatedEntry = { profile: change.profile, name: create.name };
		const created = await this.store.listCreated(change.thing);
		if (!created.some((item) => item.profile === entry.profile && item.name === entry.name)) {
			await this.store.addCreated(change.thing, entry);
			this.dropLoads(change.thing);
		}
		if (change.origin !== "review") return null;
		const conn = await this.openFor(change.thing, change.session, change.conversation, change.profile);
		if (!conn.ok) return conn.reason;
		try {
			const outcome = await conn.connection.skills.mark(create.name, "adopt");
			return outcome.ok ? null : outcome.reason;
		} catch {
			return "refused";
		}
	}

	/** The stored result of a finished row; every finished row persists one. */
	private finished(change: Change): Json {
		return change.result ?? failure("uncertain", "This change has no stored answer.");
	}

	/** The stored answer of a repeated key; `running`/`uncertain` compare the exact state snapshot instead. */
	private async repeat(existing: Change): Promise<Json> {
		if (existing.status === "waiting") return { ok: true, kind: "waiting", id: existing.id };
		if (existing.status === "running" || existing.status === "uncertain") return await this.settle(existing);
		return this.finished(existing);
	}

	/** Settles a `running` or `uncertain` change (or Undo row): applied -> saved, before -> redo once, else uncertain. */
	private async settle(change: Change): Promise<Json> {
		const refusal = await this.rowRefusal(change.thing, change.part, change.profile);
		if (refusal) return refusal;
		if (change.key.startsWith("undo/")) {
			const original = await this.store.changeById(change.key.slice("undo/".length));
			if (original === undefined) {
				return await this.markUncertain(change, failure("uncertain", "the change this undo belongs to is gone"));
			}
			return (await this.undoOutcome(original, change, true)) as unknown as Json;
		}
		const conn = await this.openFor(change.thing, change.session, change.conversation, change.profile);
		if (!conn.ok) return await this.markUncertain(change, conn);
		const look = await this.inspect(conn, change);
		if (!look.ok) return await this.markUncertain(change, look.failure);
		if (look.state === "applied") {
			const stored = await this.markSaved(change, { ok: true, kind: "saved", id: change.id });
			return stored === undefined ? await this.unpersisted(change) : stored.result!;
		}
		if (look.state === "not-applied") {
			const guarded = await this.storedReadOnlyRefusal(change);
			if (guarded !== undefined) {
				const failed: Change = { ...change, status: "failed", ...failureFields(guarded) };
				return (await this.store.claimChange(failed, change.status)) ? guarded : await this.unpersisted(change);
			}
			const running: Change = { ...change, status: "running", result: null, reason: null };
			if (!(await this.store.claimChange(running, change.status))) return await this.unpersisted(change);
			return await this.performAndStore(running);
		}
		return await this.markUncertain(
			change,
			failure(
				"uncertain",
				"Could not tell whether the earlier attempt reached the profile; check before trying again.",
			),
		);
	}

	private async markUncertain(change: Change, value: Failure): Promise<Json> {
		const next: Change = { ...change, status: "uncertain", ...failureFields(value) };
		if (!(await this.store.claimChange(next, change.status))) return await this.unpersisted(change);
		return value;
	}

	/** Whether a waiting change is still based on its old text; returns the state read for memory re-planning. */
	private async checkWaiting(change: Change): Promise<{ ok: true; matches: boolean; row: RowState } | Failed> {
		const conn = await this.openFor(change.thing, change.session, change.conversation, change.profile);
		if (!conn.ok) return { ok: false, failure: conn };
		const after = change.after as Snapshot;
		const read = await this.readRowState(conn, after);
		if (!read.ok) return { ok: false, failure: read.failure };
		const row = read.row;
		if (isMemoryState(after)) {
			return { ok: true, matches: row.kind === "memory" && memoryApprovalMatches(row.entries, after), row };
		}
		const patches = this.skillPatches(change);
		if (patches !== undefined) return { ok: true, matches: this.changesApply(row, patches), row };
		const before = reversedState(after, change.reverse);
		return { ok: true, matches: before !== undefined && this.rowMatches(row, before, "before"), row };
	}

	/** Look-first for a running/uncertain change: `applied`, `not-applied` or `unknown` (never guessed). */
	private async inspect(
		conn: Conn,
		change: Change,
	): Promise<{ ok: true; state: "applied" | "not-applied" | "unknown" } | Failed> {
		const after = change.after as Snapshot | null;
		if (after === null) return { ok: true, state: "unknown" };
		const read = await this.readRowState(conn, after);
		if (!read.ok) return { ok: false, failure: read.failure };
		if (this.rowMatches(read.row, after, "after")) return { ok: true, state: "applied" };
		if (isMemoryState(after)) {
			return { ok: true, state: this.rowMatches(read.row, after, "before") ? "not-applied" : "unknown" };
		}
		const before = reversedState(after, change.reverse);
		return {
			ok: true,
			state: before !== undefined && this.rowMatches(read.row, before, "before") ? "not-applied" : "unknown",
		};
	}

	private refusedText(texts: readonly (string | undefined)[]): Failure | undefined {
		for (const text of texts) {
			const finding = text === undefined ? undefined : checkText(text);
			if (finding) return failure("refused", `Refused: ${finding.reason}.`);
		}
		return undefined;
	}

	// ---- internals: connections and serialization ------------------------------------

	/** Opens a fresh backend connection; a worker connection passes a session-scoped conversation id to the backend. */
	private async open(
		thing: string,
		session: string | null,
		conversation: string,
		profile: string,
		evenIfOff = false,
	): Promise<Conn | Failure> {
		const scope = session === null ? conversation : scopedConversation(session, conversation);
		try {
			const config: Json = evenIfOff ? { profile, evenIfOff } : { profile };
			const result = await this.backend.open({ place: thing, conversation: scope, config });
			return result.ok ? { ok: true, connection: result.connection, info: result.info } : result;
		} catch (error) {
			return failure("refused", `the backend could not open profile "${profile}": ${messageOf(error)}`);
		}
	}

	private async openFor(
		thing: string,
		session: string,
		conversation: string,
		profile: string,
	): Promise<Conn | Failure> {
		const key = `${conversationKey(thing, session, conversation)}\0${profile}`;
		const cached = this.conns.get(key);
		if (cached) return cached.promise;
		// The connection is the conversation's, not this call's: ending the call does not cancel its opening.
		const entry: ConnEntry = {
			thing,
			session,
			conversation,
			opened: false,
			promise: this.detach(() => this.open(thing, session, conversation, profile)).catch((error) =>
				failure("refused", `the backend could not open profile "${profile}": ${messageOf(error)}`),
			),
		};
		this.conns.set(key, entry);
		void entry.promise.then((opened) => {
			entry.opened = true;
			if (!opened.ok && this.conns.get(key) === entry) this.conns.delete(key);
		});
		return entry.promise;
	}

	/** Opens a temporary connection for the settings page's connection state, within the section wait. */
	private async probe(
		thing: string,
		profile: string,
	): Promise<{ state: ConnectionState; message: string; conn?: Conn }> {
		const pending = this.open(thing, null, PAGE_CONVERSATION, profile);
		const result = await within(pending, this.sectionWaitMs);
		if (result === TIMEOUT) {
			void pending.then(async (opened) => {
				if (opened.ok) await opened.connection.close();
			});
			return { state: "loading", message: "" };
		}
		return result.ok ? { state: "ready", message: "", conn: result } : { state: "off", message: result.message };
	}

	private async allTools(conn: Conn): Promise<Result<{ tools: ProviderTool[] }>> {
		try {
			const result = await conn.connection.memory.tools();
			return result.ok ? { ok: true, tools: result.tools as ProviderTool[] } : result;
		} catch (error) {
			return failure("refused", `provider tools failed: ${messageOf(error)}`);
		}
	}

	private async allowedTools(conn: Conn, settings: Settings): Promise<Result<{ tools: ProviderTool[] }>> {
		const all = await this.allTools(conn);
		if (!all.ok) return all;
		return { ok: true, tools: allowedProviderTools(all.tools, settings.providerTools, settings.mode) };
	}

	/** Runs `run` after earlier calls for the same thing, so two approvals or changes never run twice at once. */
	private serial<T>(thing: string, run: () => Promise<T>): Promise<T> {
		const previous = this.queues.get(thing) ?? Promise.resolve();
		const next = previous.then(run, run);
		const tail = next.then(
			() => undefined,
			() => undefined,
		);
		this.queues.set(thing, tail);
		void tail.then(() => {
			if (this.queues.get(thing) === tail) this.queues.delete(thing);
		});
		return next;
	}
}

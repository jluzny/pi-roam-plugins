// The plugin's declarations, imported by every facet.

import {
	admin,
	bool,
	EpochMs,
	int,
	method,
	nul,
	obj,
	oneOf,
	opt,
	Server,
	Session,
	SessionId,
	type Static,
	union,
	viewer,
} from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { ModelId, ProviderId } from "@earendil-works/pi-roam/v1/providers";
import { messages } from "./messages.ts";
import { autoResumePlugin } from "./plugin.ts";

/** The one setting in Pi: on once installed. */
export const AutoResumeSettings = autoResumePlugin.thing("settings", {
	version: 1,
	state: { on: bool() },
	methods: { set: method(obj({ on: bool() })) },
	ticks: {
		read: { label: messages.message("tickRead"), gives: ["on"], atLeast: viewer },
		edit: { label: messages.message("tickEdit"), for: "people", gives: ["read", "set"], atLeast: admin },
	},
	input: obj({}),
	seed: { name: "Auto-resume", input: {} },
});

/** What a paused conversation is doing: waiting for its window, sending, sent (kept 24 hours for the count), or stopped. */
export const PausedState = oneOf("waiting", "sending", "sent", "blocked");
export type PausedState = Static<typeof PausedState>;

/** One paused conversation, keyed by session and conversation. Never holds an error text, prompt or token. */
export const PausedRow = obj({
	session: SessionId,
	conversation: ConversationKey,
	task: int({ min: 1 }),
	first: int({ min: 0 }),
	provider: ProviderId,
	model: ModelId,
	failedAt: EpochMs,
	resetAt: EpochMs,
	sendAt: EpochMs,
	nextAt: EpochMs,
	seenClosed: bool(),
	attempts: int({ min: 0 }),
	throws: int({ min: 0 }),
	state: PausedState,
});
export type PausedRow = Static<typeof PausedRow>;

/** A failed run as its worker reports it. */
export const FailureReport = obj({
	conversation: ConversationKey,
	task: int({ min: 1 }),
	first: int({ min: 0 }),
	byPerson: bool(),
	provider: ProviderId,
	model: ModelId,
	failedAt: EpochMs,
	resetAt: opt(EpochMs),
});
export type FailureReport = Static<typeof FailureReport>;

/** How a call to resume a conversation's failed run went. */
export const ResumeOutcome = oneOf("sent", "superseded", "model", "notready");
export type ResumeOutcome = Static<typeof ResumeOutcome>;

/** What a worker's `go` is asked: whose failed task, which lane, and when the work stopped. */
export const GoArgs = obj({
	conversation: ConversationKey,
	task: int({ min: 1 }),
	provider: ProviderId,
	model: ModelId,
	from: EpochMs,
});
export type GoArgs = Static<typeof GoArgs>;

/** The note a resumed conversation carries, without an author: see `worker.ts`. */
export const NoteData = obj({ from: EpochMs, now: EpochMs });
export type NoteData = Static<typeof NoteData>;
export const ResumeNote = autoResumePlugin.entry<NoteData>("note");

/** Workers report failed runs; the session comes from the caller's identity. */
export const Reports = autoResumePlugin.remote("reports", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: {},
	methods: { failed: method(FailureReport, nul()) },
});

/** The server resumes a session's conversation on its worker; holding it starts a stopped worker. */
export const Resume = autoResumePlugin.remote("resume", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	state: {},
	methods: { go: method(GoArgs, ResumeOutcome) },
});

/** A conversation's pause for its page: the row, and the two acts of a holder of Send. */
export const Pause = autoResumePlugin.remote("pause", {
	version: 1,
	params: { session: SessionId, conversation: ConversationKey },
	hostAddress: () => Server(),
	admission: obj({}),
	state: { row: union([PausedRow, nul()]) },
	methods: { resumeNow: method(), cancel: method() },
	ticks: {
		read: { gives: ["row"] },
		send: { gives: ["resumeNow", "cancel"] },
	},
});

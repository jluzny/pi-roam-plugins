// The plugin's declarations, imported by every facet.

import {
	admin,
	arr,
	bool,
	EpochMs,
	evolve,
	int,
	lit,
	method,
	nul,
	num,
	obj,
	oneOf,
	opt,
	Server,
	Session,
	SessionId,
	type Static,
	str,
	union,
	viewer,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { ModelId, ProviderId } from "@earendil-works/pi-roam/v1/providers";
import { messages } from "./messages.ts";
import { autoResumePlugin } from "./plugin.ts";
import { MAX_RESERVE_PERCENT } from "./rules.ts";

/**
 * Why a provider's usage could not be read; never a body, a token or an account id. `piRefused` holds only Pi's own
 * error code; `noLimits` only sanitized names of the answer's top-level fields.
 */
export const UsageProblem = union([
	obj({ kind: lit("refused"), status: opt(int({ min: 100, max: 999 })) }),
	obj({ kind: lit("timedOut") }),
	obj({ kind: lit("notSignedIn") }),
	obj({ kind: lit("customAddress") }),
	obj({ kind: lit("piRefused"), code: str({ min: 1, max: 100 }) }),
	obj({ kind: lit("notJson") }),
	obj({ kind: lit("tooLarge") }),
	obj({ kind: lit("noLimits"), fields: arr(str({ max: 40 }), { max: 12 }) }),
	obj({ kind: lit("couldntOpen") }),
]);
export type UsageProblem = Static<typeof UsageProblem>;

/** One usage window as the Settings page shows it. */
export const UsageWindowView = obj({
	label: str(),
	percent: opt(num()),
	blocked: bool(),
	resetAt: opt(EpochMs),
});
export type UsageWindowView = Static<typeof UsageWindowView>;

/** One connected provider's usage check. */
export const ProviderUsageView = obj({
	provider: ProviderId,
	label: str(),
	checkedAt: EpochMs,
	state: union([
		obj({ kind: lit("read"), windows: arr(UsageWindowView) }),
		obj({ kind: lit("unreadable"), problem: UsageProblem }),
	]),
});
export type ProviderUsageView = Static<typeof ProviderUsageView>;

/** What the Settings page's check answers: the providers it can read and the names of the others. */
export const UsageReport = obj({ providers: arr(ProviderUsageView), other: arr(str()) });
export type UsageReport = Static<typeof UsageReport>;

/** A reserve kept for operational work, in percent of a provider's 5-hour window: 0 is off. */
export const ReservePercent = int({ min: 0, max: MAX_RESERVE_PERCENT });
export type ReservePercent = Static<typeof ReservePercent>;

const AutoResumeSettingsV1 = autoResumePlugin.thing("settings", {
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

/** Version 2 of the setting: the usage check for an editor. Kept so a test can hold the version before the reserve. */
export const AutoResumeSettingsV2 = AutoResumeSettingsV1.evolve((e) =>
	e.addMethod("check", obj({}), UsageReport).changeTick("edit", { gives: ["read", "set", "check"] }),
);

/**
 * The one setting in Pi: on once installed, its check reads every connected provider's usage for an editor, and it keeps
 * a reserve for operational work: the percent of the 5-hour window kept (`reserve`) and the places marked
 * (`operational`, any workspace id).
 */
export const AutoResumeSettings = AutoResumeSettingsV2.evolve((e) =>
	e
		.addMembers({
			state: { reserve: ReservePercent, operational: arr(WorkspaceId) },
			methods: {
				setReserve: method(obj({ percent: ReservePercent })),
				setOperational: method(obj({ workspace: WorkspaceId, on: bool() })),
			},
		})
		.changeTick("read", { gives: ["on", "reserve", "operational"] })
		.changeTick("edit", { gives: ["read", "set", "check", "setReserve", "setOperational"] }),
);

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

/** A failed run as its worker reports it, up to version 1 of the reports contract. */
const FailureReportV1 = obj({
	conversation: ConversationKey,
	task: int({ min: 1 }),
	first: int({ min: 0 }),
	byPerson: bool(),
	provider: ProviderId,
	model: ModelId,
	failedAt: EpochMs,
	resetAt: opt(EpochMs),
	/** What the error text was: a usage limit or an overload; absent in older test reports means limit. */
	verdict: opt(oneOf("limit", "overload")),
	/** True when this is auto-resume's own automatic continue failing again with no work done. */
	silent: opt(bool()),
});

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
	/** What the error text was: a limit, an overload or server/connection trouble; absent means limit. */
	verdict: opt(oneOf("limit", "overload", "trouble")),
	/** For trouble: whether the connection failed or the provider had a server error. */
	cause: opt(oneOf("connection", "server")),
	/** True when this is auto-resume's own automatic continue failing again with no work done. */
	silent: opt(bool()),
});
export type FailureReport = Static<typeof FailureReport>;

/** How a call to resume a conversation's failed run went. */
export const ResumeOutcome = oneOf("sent", "superseded", "model", "notready");
export type ResumeOutcome = Static<typeof ResumeOutcome>;

/** What a worker's `go` was asked, up to version 1 of the resume contract. */
const GoArgsV1 = obj({
	conversation: ConversationKey,
	task: int({ min: 1 }),
	provider: ProviderId,
	model: ModelId,
	from: EpochMs,
	automatic: opt(bool()),
});

/** What a worker's `go` is asked: whose failed task, which lane, when the work stopped, and whether the timer sent it. */
export const GoArgs = obj({
	conversation: ConversationKey,
	task: int({ min: 1 }),
	provider: ProviderId,
	model: ModelId,
	from: EpochMs,
	automatic: opt(bool()),
	/** For a trouble row: whether the connection failed or the provider had a server error. */
	cause: opt(oneOf("connection", "server")),
});
export type GoArgs = Static<typeof GoArgs>;

/** The note a resumed conversation carries, without an author: see `worker.ts`. */
export const NoteData = obj({
	from: EpochMs,
	now: EpochMs,
	automatic: opt(bool()),
	cause: opt(oneOf("connection", "server")),
});
export type NoteData = Static<typeof NoteData>;
export const ResumeNote = autoResumePlugin.entry<NoteData>("note");

/** Workers report failed runs; the session comes from the caller's identity. */
const ReportsV1 = autoResumePlugin.remote("reports", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: {},
	methods: { failed: method(FailureReportV1, nul()) },
});
export const Reports = evolve(ReportsV1, (e) => e.args("failed", FailureReport));

/** What a worker's `ask` answers: the request may go, or wait `forMs` and ask again. */
export const AskAnswer = union([obj({ kind: lit("go") }), obj({ kind: lit("hold"), forMs: int({ min: 0 }) })]);
export type AskAnswer = Static<typeof AskAnswer>;

/**
 * A worker's gate, one object per worker with the session taken from the caller's identity: whether a hold is possible
 * for that session at all (`active`: the switch is on, the reserve is above 0, a place is marked, and neither the
 * session nor a place above it is marked), and its Resume-now pass (`pass`; 0 for none), which ends with its window.
 */
export const Gate = autoResumePlugin.remote("gate", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: { active: bool(), pass: EpochMs },
	methods: {
		ask: method(obj({ conversation: ConversationKey, provider: ProviderId, model: ModelId }), AskAnswer),
		/** The conversation no longer waits: a hold it asked for is over. */
		left: method(obj({ conversation: ConversationKey }), nul()),
	},
});

/** The server resumes a session's conversation on its worker; holding it starts a stopped worker. */
const ResumeV1 = autoResumePlugin.remote("resume", {
	version: 1,
	params: { session: SessionId },
	hostAddress: ({ session }) => Session({ session }),
	admission: obj({}),
	state: {},
	methods: { go: method(GoArgsV1, ResumeOutcome) },
});
export const Resume = evolve(ResumeV1, (e) => e.args("go", GoArgs));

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

/**
 * A session held back for the reserve: `until` is when the hold ends (the reading's reset plus the margin, the end the
 * worker gets as `forMs`), and `percent` is the reserve kept for operational work.
 */
export const HeldView = obj({ until: EpochMs, percent: ReservePercent });
export type HeldView = Static<typeof HeldView>;

/** A held session for its page: until when, the reserve kept, and Resume now for a holder of Send. */
export const Held = autoResumePlugin.remote("held", {
	version: 1,
	params: { session: SessionId },
	hostAddress: () => Server(),
	admission: obj({}),
	state: { held: union([HeldView, nul()]) },
	methods: { resumeNow: method() },
	ticks: {
		read: { gives: ["held"] },
		send: { gives: ["resumeNow"] },
	},
});

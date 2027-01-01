// The switch, the paused table, the timer and sending: everything the server keeps for auto-resume.

import {
	and,
	awaitWithContext,
	BACKGROUND_CONTEXT as background,
	bool,
	type Context,
	type Ctx,
	EpochMs,
	epochNow,
	epochOf,
	epochPlus,
	eq,
	type FacetHost,
	int,
	isChordError,
	type KindName,
	lit,
	method,
	NO_TIME,
	nul,
	obj,
	PI_WORKSPACE,
	type PiRoamPrincipal,
	queries,
	query,
	reportError,
	SessionId,
	str,
	type ThingId,
	ThingsList,
	type Tx,
	union,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { builtInKindOf, ModelId, ModelProvider, ProviderId } from "@earendil-works/pi-roam/v1/providers";
import { ServerRuntime, Things, thingAs } from "@earendil-works/pi-roam/v1/server";
import { CheckSchedule } from "@earendil-works/pi-roam/v1/server/providers";
// A copy of Alerts' notice contract inside this folder, so it stands alone; contracts bind by name and version.
import { ALERTS_PLUGIN_NAME, Notice } from "./alerts-notice.ts";
import { parseTimeValue } from "./classify.ts";
import { UsageSources } from "./contract.server.ts";
import {
	FailureReport,
	PausedRow,
	type PausedState,
	ReservePercent,
	Resume,
	type ResumeOutcome,
	UsageReport,
	type UsageWindowView,
} from "./contract.ts";
import { autoResumePlugin } from "./plugin.ts";
import { clampPercent, fiveHourReading, ReserveReading, ReserveReadings } from "./reserve.ts";
import {
	causeOfKind,
	GO_TIMEOUT_MS,
	gaveBackRow,
	isTroubleKind,
	keepMs,
	keptOut,
	kindOfReport,
	laneMs,
	MAX_ATTEMPTS,
	movedInLane,
	nextLook,
	oldestFirst,
	onReading,
	onReport,
	type PausedKind,
	READ_TIMEOUT_MS,
	type Reading,
	retriedRow,
	retryMs,
	sameLane,
	timeoutFromEnv,
	timerCapMs,
	timingFromEnv,
	usageMs,
} from "./rules.ts";
import {
	evaluateUsage,
	isTimeoutError,
	type LiveProviderRef,
	type ProviderUsage,
	readProviderUsageReport,
	type UsageRead,
	windowResetPassedSince,
} from "./usage.ts";

/** How a shared provider read went for the reserve: the new 5-hour reading, or null when the read gave none. */
export const SharedReading = union([ReserveReading, nul()]);
export type SharedReading = ReserveReading | null;

/** How taking a lane slot went: claimed at `at`, or busy until `until` (last taken at `at`). */
export const LaneSlot = union([
	obj({ kind: lit("claimed"), at: EpochMs }),
	obj({ kind: lit("busy"), until: EpochMs, at: EpochMs }),
]);
export type LaneSlot =
	| { readonly kind: "claimed"; readonly at: EpochMs }
	| { readonly kind: "busy"; readonly until: EpochMs; readonly at: EpochMs };

/** The server's internal store: the switch, the rows, the shared usage reads and lanes, and what the remotes call.
 * Trusted code only. */
export const AutoResumeStore = autoResumePlugin.local("store", {
	version: 2,
	params: {},
	members: {
		on: bool(),
		/** Each provider's last good 5-hour reading, shared with the reserve. */
		readings: ReserveReadings,
		row: queries(PausedRow, { one: obj({ session: SessionId, conversation: str<ConversationKey>() }) }),
		/** A worker's report of a failed run of `session`. */
		failed: method(obj({ session: SessionId, report: FailureReport })),
		/** Sends now, skipping wait, lane and cap (but not the worker's checks). */
		resumeNow: method(obj({ session: SessionId, conversation: str<ConversationKey>() })),
		/** Drops the row. */
		cancel: method(obj({ session: SessionId, conversation: str<ConversationKey>() })),
		/** Turns the switch; off drops every row. */
		set: method(obj({ on: bool() })),
		/** Drops every row of a removed session. */
		forgetSession: method(obj({ session: SessionId })),
		/** What each connected provider answered, through the same reader and cache a resume uses. */
		usage: method(obj({}), UsageReport),
		/** The reserve's current percentage, told by the reserve object (0 until it does: nothing is written then). */
		setReserveKeep: method(obj({ percent: ReservePercent }), nul()),
		/** One shared provider read: cached for `maxAge` ms, one read under way per provider, and a success updates
		 * the reserve's reading while the reserve is above 0. Answers the provider's 5-hour reading, or null when the
		 * read gave none. */
		readShared: method(obj({ provider: ProviderId, maxAge: int({ min: 0 }) }), SharedReading),
		/** Takes the reserve's release slot now if neither a resume's lane nor a release's is busy, else says when it
		 * frees (one held session per provider and model, every 60 s). */
		claimLane: method(obj({ provider: ProviderId, model: ModelId }), LaneSlot),
		/** When a resume last took the lane of `provider` and `model` (`NO_TIME`: never). */
		laneAt: method(obj({ provider: ProviderId, model: ModelId }), EpochMs),
	},
});

/** The one persisted setting, on at first install. */
const Setting = autoResumePlugin.document("setting", {
	schema: obj({ on: bool() }),
	version: 1,
	initial: () => ({ on: true }),
	persist: true,
	checkpointWhen: () => true,
});

/** Each provider's last good 5-hour reading; every shared read's success updates it, so a restart keeps a hold. */
const ReserveReadingsDoc = autoResumePlugin.document("reserve-readings", {
	schema: ReserveReadings,
	version: 1,
	initial: () => ({}),
	persist: true,
	checkpointWhen: () => true,
});

/** One row per paused conversation: no error text, prompt or token is ever put here. Version 1 is the 923b818 shape. */
export const PausedV1 = autoResumePlugin.table("paused", {
	version: 1,
	columns: {
		session: SessionId,
		conversation: str<ConversationKey>(),
		task: int(),
		first: int(),
		provider: str<ProviderId>(),
		model: str<ModelId>(),
		failedAt: EpochMs,
		resetAt: EpochMs,
		sendAt: EpochMs,
		nextAt: EpochMs,
		seenClosed: bool(),
		attempts: int(),
		throws: int(),
		state: str<PausedState>(),
	},
	key: ["session", "conversation"],
	indexes: { by_state: ["state", "session", "conversation"] },
});
const Paused = PausedV1;

/** Beside the unchanged paused table, what each row's failure was; old rows without one count as a limit. */
export const PausedKinds = autoResumePlugin.table("paused-kinds", {
	version: 1,
	columns: {
		session: SessionId,
		conversation: str<ConversationKey>(),
		task: int(),
		kind: str<PausedKind>(),
	},
	key: ["session", "conversation"],
});

/** A stopped alert saved with its blocked row: still owed when the server stops before sending it. */
const OwedStops = autoResumePlugin.table("owed-stops", {
	version: 1,
	columns: { session: SessionId, conversation: str<ConversationKey>(), task: int() },
	key: ["session", "conversation"],
});

const keyOf = (row: { readonly session: SessionId; readonly conversation: ConversationKey }) => ({
	session: row.session,
	conversation: row.conversation,
});

/** Serves the store and its timer on `host`. */
export function serveStore(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(AutoResumeStore, (_params, self) => {
		const kept = self.document(Setting);
		const readingsDoc = self.document(ReserveReadingsDoc);
		const table = self.table(Paused);
		const kinds = self.table(PausedKinds);
		const owed = self.table(OwedStops);
		const things = self.get(Things, {});
		let reserveKeep = 0;
		const runtime = self.registry(ServerRuntime);
		const asProvider = thingAs(self, ModelProvider);
		const override = self.registry(UsageSources);
		const schedule = new CheckSchedule();
		const usageCache = new Map<string, { at: EpochMs; doneAt: EpochMs; read: UsageRead }>();
		const inFlightReads = new Map<string, Promise<SharedRead>>();
		const laneAt = new Map<string, EpochMs>();
		// The reserve's release lane is separate from resumes' lanes: a resume never waits for a held release.
		const releaseAt = new Map<string, EpochMs>();
		const inFlight = new Map<string, { readonly session: SessionId; readonly controller: AbortController }>();
		const lastTasks = new Map<string, number>();
		let wakeRequested = false;
		const ALERT_CALL_MS = 30_000;
		const ALERT_READY_MS = 1_000;

		/** Whether alerts is installed and switched on here; checked at each notice, never kept. */
		const alertsHere = (): boolean => {
			const view = runtime.value;
			const found = view.plugins
				.rows()
				.all.some((row) => row.manifest?.name === ALERTS_PLUGIN_NAME && row.verdict.kind === "chosen");
			if (!found) return false;
			return !view.excluded().some((name) => (name as string) === ALERTS_PLUGIN_NAME);
		};

		type AlertEvent = {
			readonly kind: "failed";
			readonly event: string;
			readonly at: EpochMs;
			readonly reason: string;
			readonly pausedUntil?: EpochMs;
		};

		/** Sends one event through alerts; true when alerts took the call (any failure here is reported, never thrown on). */
		const sendAlert = async (
			session: SessionId,
			event: AlertEvent,
			ctx: Ctx<PiRoamPrincipal>,
			also?: string,
		): Promise<boolean> => {
			if (!alertsHere()) return false;
			const timed = withAbortSignal(AbortSignal.timeout(ALERT_CALL_MS), ctx);
			try {
				const notice = await ctx.get(Notice, {}, { readyTimeout: ALERT_READY_MS });
				await awaitWithContext(
					notice.send({ session, event, ...(also === undefined ? {} : { also }) }, timed),
					timed,
				);
				return true;
			} catch (error) {
				if (ctx.abortSignal?.aborted === true) throw error;
				reportError("auto-resume: could not tell alerts", error, ctx);
				return false;
			}
		};

		/** Keeps one event key from alerting later, when a retry fails at the limit again. */
		const silenceAlert = async (session: SessionId, event: string, ctx: Ctx<PiRoamPrincipal>): Promise<boolean> => {
			if (!alertsHere()) return false;
			const timed = withAbortSignal(AbortSignal.timeout(ALERT_CALL_MS), ctx);
			try {
				const notice = await ctx.get(Notice, {}, { readyTimeout: ALERT_READY_MS });
				await awaitWithContext(notice.silence({ session, event }, timed), timed);
				return true;
			} catch (error) {
				if (ctx.abortSignal?.aborted === true) throw error;
				reportError("auto-resume: could not tell alerts", error, ctx);
				return false;
			}
		};

		type OwedStop = { readonly session: SessionId; readonly conversation: ConversationKey; readonly task: number };

		const owedKeyOf = (row: { readonly session: SessionId; readonly conversation: ConversationKey }) => ({
			session: row.session,
			conversation: row.conversation,
		});

		/** Saves a stop alert owed with a blocked row, in the same transaction that saves the row. */
		const oweStop = (tx: Tx, row: PausedRow): void => {
			tx.put(owed, { ...owedKeyOf(row), task: row.task });
		};

		const allOwed = async (tx: Tx): Promise<OwedStop[]> => {
			const rows: OwedStop[] = [];
			for await (const row of tx.rows(owed, query(OwedStops))) rows.push(row);
			return rows;
		};

		const clearOwedOne = (stop: OwedStop, ctx: Ctx<PiRoamPrincipal>) =>
			self.tx(async (tx) => {
				const current = await tx.get(owed, owedKeyOf(stop));
				if (current?.task === stop.task) tx.delete(owed, owedKeyOf(stop));
				return null;
			}, ctx);

		/** Sends stop with the run key recorded with it before pushing, and clears the debt once alerts accepted it. */
		const deliverStop = async (stop: OwedStop, ctx: Ctx<PiRoamPrincipal>): Promise<boolean> => {
			const sent = await sendAlert(
				stop.session,
				{ kind: "failed", event: `stop:${stop.task}`, at: epochNow(), reason: "resume_stopped" },
				ctx,
				`run:${stop.task}`,
			);
			if (!sent) return false;
			await clearOwedOne(stop, ctx);
			return true;
		};

		let sendingStops = false;
		let stopsAgain = false;
		let stopsTimer: ReturnType<typeof setTimeout> | undefined;
		let closed = false;
		let armStopRetry: () => void = () => {};
		/** Sends owed stops in the background: never awaited by the timer or a resume, and retried while still owed. */
		const dispatchStops = (): void => {
			if (closed) return;
			if (sendingStops) {
				stopsAgain = true;
				return;
			}
			if (stopsTimer !== undefined) {
				clearTimeout(stopsTimer);
				stopsTimer = undefined;
			}
			sendingStops = true;
			void asServer(async (root) => {
				try {
					for (;;) {
						const rows = await self.tx((tx) => allOwed(tx), root);
						if (rows.length === 0) return;
						let moved = false;
						let retry = false;
						for (const stop of rows) {
							if (!alertsHere()) {
								await clearOwedOne(stop, root);
								moved = true;
								continue;
							}
							if (await deliverStop(stop, root)) moved = true;
							else retry = true;
						}
						if (retry) {
							if (!closed) armStopRetry();
							return;
						}
						if (!moved) return;
					}
				} finally {
					sendingStops = false;
					if (stopsAgain && !closed) {
						stopsAgain = false;
						dispatchStops();
					}
				}
			}, background).catch((error: unknown) => {
				if (background.abortSignal?.aborted !== true && !isChordError(error, "released"))
					reportError("auto-resume: sending a stopped alert", error, background);
			});
		};
		armStopRetry = () => {
			if (closed || stopsTimer !== undefined) return;
			stopsTimer = setTimeout(() => {
				stopsTimer = undefined;
				if (!closed) dispatchStops();
			}, retryMs(timings()));
			stopsTimer.unref?.();
		};

		/**
		 * What alerts should hear about one failure report: a first limit, a silent retry, or giving up. A blocked row
		 * always gets its stopped alert (owed in the report's transaction); an overload non-blocked lets alerts' own
		 * report speak.
		 */
		const notifyFailure = async (
			row: PausedRow,
			prev: PausedRow | undefined,
			session: SessionId,
			report: FailureReport,
			ctx: Ctx<PiRoamPrincipal>,
		): Promise<void> => {
			if (row.state === "blocked") {
				dispatchStops();
				return;
			}
			const verdict = report.verdict ?? "limit";
			// A non-person run hitting the same limit of the same model while this row waits is the same pause.
			const sameLimitWaiting =
				prev?.state === "waiting" &&
				!report.byPerson &&
				verdict === "limit" &&
				prev.resetAt !== 0 &&
				prev.resetAt === row.resetAt &&
				prev.provider === row.provider &&
				prev.model === row.model;
			const farReset = prev !== undefined && prev.resetAt !== 0 && row.resetAt > prev.resetAt + 60 * 60 * 1000;
			if ((report.silent === true && prev !== undefined && !farReset) || sameLimitWaiting) {
				await silenceAlert(session, `run:${row.task}`, ctx);
				return;
			}
			if (verdict === "limit") {
				await sendAlert(
					session,
					{
						kind: "failed",
						event: `limit:${row.task}`,
						at: row.failedAt,
						reason: "model_error",
						...(row.resetAt === 0 ? {} : { pausedUntil: row.resetAt }),
					},
					ctx,
					`run:${row.task}`,
				);
			}
		};

		const flightKey = (session: SessionId, conversation: ConversationKey) => `${session}\u0000${conversation}`;
		const abortFlight = (session: SessionId, conversation: ConversationKey) => {
			const key = flightKey(session, conversation);
			const found = inFlight.get(key);
			if (found === undefined) return;
			inFlight.delete(key);
			found.controller.abort(new Error("auto-resume: the resume was cancelled"));
		};
		const abortFlights = (where: (session: SessionId) => boolean) => {
			for (const [key, found] of inFlight) {
				if (!where(found.session)) continue;
				inFlight.delete(key);
				found.controller.abort(new Error("auto-resume: the resume was cancelled"));
			}
		};
		/** Registers a call before the row is claimed, so cancel, switch-off and archive can abort the whole gap. */
		const beginFlight = (session: SessionId, conversation: ConversationKey) => {
			const key = flightKey(session, conversation);
			if (inFlight.has(key)) return null;
			const controller = new AbortController();
			inFlight.set(key, { session, controller });
			return {
				controller,
				endFlight: () => {
					const current = inFlight.get(key);
					if (current?.controller === controller) inFlight.delete(key);
				},
			};
		};

		const timings = () => timingFromEnv();
		const wake = () => {
			wakeRequested = true;
			schedule.dueIn(0);
		};
		const asServer = <T>(fn: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>, ctx: Context) =>
			runtime.value.host.root(fn, ctx);

		const allRows = async (tx: Tx): Promise<PausedRow[]> => {
			const rows: PausedRow[] = [];
			for await (const row of tx.rows(table, query(Paused))) rows.push(row);
			return rows;
		};
		type StoredKind = { readonly task: number; readonly kind: PausedKind };
		const allKinds = async (tx: Tx): Promise<Map<string, StoredKind>> => {
			const found = new Map<string, StoredKind>();
			for await (const row of tx.rows(kinds, query(PausedKinds)))
				found.set(flightKey(row.session, row.conversation), { task: row.task, kind: row.kind as PausedKind });
			return found;
		};
		const kindFor = (stored: ReadonlyMap<string, StoredKind>, row: PausedRow): PausedKind => {
			const found = stored.get(flightKey(row.session, row.conversation));
			return found !== undefined && found.task === row.task ? found.kind : "limit";
		};
		const clearRows = (ctx: Context) =>
			self.tx(async (tx) => {
				const rows = await allRows(tx);
				for (const row of rows) tx.delete(table, keyOf(row));
				for await (const kind of tx.rows(kinds, query(PausedKinds))) tx.delete(kinds, keyOf(kind));
				for (const stop of await allOwed(tx)) tx.delete(owed, owedKeyOf(stop));
				return null;
			}, ctx);
		/** Replaces a waiting row, unless it was cancelled, sent or changed concurrently meanwhile. */
		const replaceRow = (row: PausedRow, next: PausedRow | null, ctx: Context) =>
			self.tx(async (tx) => {
				const current = await tx.get(table, keyOf(row));
				if (current === undefined || current.task !== row.task || current.state !== "waiting") return false;
				if (
					current.sendAt !== row.sendAt ||
					current.nextAt !== row.nextAt ||
					current.attempts !== row.attempts ||
					current.throws !== row.throws ||
					current.seenClosed !== row.seenClosed ||
					current.resetAt !== row.resetAt ||
					current.failedAt !== row.failedAt ||
					current.provider !== row.provider ||
					current.model !== row.model
				)
					return false;
				if (next === null) {
					tx.delete(table, keyOf(row));
					tx.delete(kinds, keyOf(row));
					tx.delete(owed, keyOf(row));
				} else {
					tx.put(table, next);
					if (next.state === "blocked") oweStop(tx, next);
					else tx.delete(owed, keyOf(row));
				}
				return true;
			}, ctx);
		/** Deletes a row unchanged since `row` was read. */
		const dropRow = (row: PausedRow, ctx: Context) =>
			self.tx(async (tx) => {
				const current = await tx.get(table, keyOf(row));
				if (current !== undefined && current.task === row.task) {
					tx.delete(table, keyOf(row));
					tx.delete(kinds, keyOf(row));
					tx.delete(owed, keyOf(row));
				}
				return null;
			}, ctx);

		type Claimed = { readonly row: PausedRow; readonly previous: PausedRow };
		type Claim = (Claimed & { readonly kind: "claimed" }) | { readonly kind: "blocked"; readonly row: PausedRow };

		/**
		 * Claims `expected` in one transaction just before a call to the worker: the switch is on, the row exists, has the
		 * same task and may be claimed. An automatic claim counts its attempt here; Resuming now never counts one.
		 */
		const claimRow = (expected: PausedRow, manual: boolean, ctx: Ctx<PiRoamPrincipal>): Promise<Claim | null> =>
			self.tx(async (tx) => {
				const setting = await tx.draft(kept);
				if (!setting.on) return null;
				const current = await tx.get(table, keyOf(expected));
				if (current === undefined || current.task !== expected.task) return null;
				if (manual) {
					if (current.state === "sent" || current.state === "sending") return null;
				} else {
					if (current.state !== "waiting") return null;
					if (current.attempts >= MAX_ATTEMPTS) {
						const blocked: PausedRow = { ...current, state: "blocked", nextAt: epochOf(0) };
						tx.put(table, blocked);
						oweStop(tx, blocked);
						return { kind: "blocked", row: blocked };
					}
				}
				const claimed: PausedRow = {
					...current,
					attempts: manual ? current.attempts : current.attempts + 1,
					state: "sending",
					nextAt: epochPlus(epochNow(), keepMs(timings())),
				};
				tx.put(table, claimed);
				tx.delete(owed, keyOf(expected));
				return { kind: "claimed", row: claimed, previous: current };
			}, ctx);

		/** Puts `next` back if the row is still this claim (same task, marked sending). */
		const replaceClaim = async (claimed: Claimed, next: PausedRow, ctx: Ctx<PiRoamPrincipal>) => {
			const changed = await self.tx(async (tx) => {
				const current = await tx.get(table, keyOf(claimed.row));
				if (current === undefined || current.task !== claimed.row.task || current.state !== "sending") return false;
				tx.put(table, next);
				if (next.state === "blocked") oweStop(tx, next);
				else tx.delete(owed, keyOf(claimed.row));
				return true;
			}, ctx);
			if (changed && next.state === "blocked") dispatchStops();
			return changed;
		};

		/** The worker was never reached: no resume could have been sent, so give an automatic attempt back. */
		const restoreUnreached = (claimed: Claimed, counted: boolean, ctx: Ctx<PiRoamPrincipal>) => {
			const now = epochNow();
			const next = counted ? gaveBackRow(claimed.previous, now, timings()) : claimed.previous;
			return replaceClaim(claimed, next, ctx);
		};

		/** The call was started and its answer lost: the attempt stands; the row waits again, spaced out. */
		const restoreLost = (claimed: Claimed, counted: boolean, ctx: Ctx<PiRoamPrincipal>) => {
			const now = epochNow();
			let next: PausedRow;
			if (!counted) {
				next = claimed.previous;
			} else if (claimed.row.attempts >= MAX_ATTEMPTS) {
				next = { ...claimed.previous, attempts: claimed.row.attempts, state: "blocked", nextAt: epochOf(0) };
			} else {
				next = {
					...retriedRow({ ...claimed.previous, attempts: claimed.row.attempts }, now, timings()),
					state: "waiting",
				};
			}
			return replaceClaim(claimed, next, ctx);
		};

		type Attempt =
			| { readonly kind: "outcome"; readonly outcome: ResumeOutcome }
			| { readonly kind: "unreached" }
			| { readonly kind: "lost" }
			| { readonly kind: "aborted"; readonly error: unknown };

		/** Holds the session's worker, then asks it to resume `row`; tells a hold that failed from a lost answer. */
		const attemptGo = async (
			row: PausedRow,
			automatic: boolean,
			controller: AbortController,
			ctx: Ctx<PiRoamPrincipal>,
			cause?: "connection" | "server",
		): Promise<Attempt> => {
			const timeout = timeoutFromEnv("PI_AUTO_RESUME_GO_MS", GO_TIMEOUT_MS);
			const timeoutSignal = AbortSignal.timeout(timeout);
			const signal =
				ctx.abortSignal === undefined
					? AbortSignal.any([controller.signal, timeoutSignal])
					: AbortSignal.any([controller.signal, timeoutSignal, ctx.abortSignal]);
			const waiting = withAbortSignal(signal, ctx);
			const calling = waiting;
			const aborted = (error: unknown): Attempt => ({
				kind: "aborted",
				error: error ?? ctx.abortSignal?.reason ?? new Error("auto-resume: the resume call was aborted"),
			});
			const holding = ctx.get(Resume, { session: row.session }, { readyTimeout: timeout });
			const held = await awaitWithContext(holding, waiting).then(
				(worker) => ({ ok: true as const, worker }),
				(error: unknown) => ({ ok: false as const, error }),
			);
			if (!held.ok) {
				void holding.then(
					(ref) => ref.release(),
					() => {},
				);
				if (ctx.abortSignal?.aborted === true) return aborted(held.error);
				return { kind: "unreached" };
			}
			try {
				if (signal.aborted) {
					if (ctx.abortSignal?.aborted === true) return aborted(ctx.abortSignal.reason);
					return { kind: "unreached" };
				}
				try {
					const outcome = await held.worker.go(
						{
							conversation: row.conversation,
							task: row.task,
							provider: row.provider,
							model: row.model,
							from: row.failedAt,
							automatic,
							...(cause === undefined ? {} : { cause }),
						},
						calling,
					);
					return { kind: "outcome", outcome };
				} catch (error) {
					if (ctx.abortSignal?.aborted === true) return aborted(error);
					return { kind: "lost" };
				}
			} finally {
				held.worker.release();
			}
		};

		/** Makes a claimed row stay sent for its 24 hours, if it is still this claim. */
		const keepClaim = (claimed: Claimed, ctx: Ctx<PiRoamPrincipal>) =>
			replaceClaim(
				claimed,
				{ ...claimed.row, state: "sent", throws: 0, nextAt: epochPlus(epochNow(), keepMs(timings())) },
				ctx,
			);

		/** Reads a provider's usage windows, from a test's source or the live endpoints, within its read deadline. */
		const readUsageLive = async (
			provider: ProviderId,
			now: EpochMs,
			ctx: Ctx<PiRoamPrincipal>,
		): Promise<UsageRead> => {
			const timeout = AbortSignal.timeout(timeoutFromEnv("PI_AUTO_RESUME_READ_MS", READ_TIMEOUT_MS));
			const signal = ctx.abortSignal === undefined ? timeout : AbortSignal.any([ctx.abortSignal, timeout]);
			const calling = withAbortSignal(signal, ctx);
			const source = override.value;
			if (source !== undefined) {
				const answer = await awaitWithContext(source(provider, now, ctx), calling);
				return isRead(answer) ? answer : { usage: answer };
			}
			// A thing's params take a real workspace, and holding it needs the call's own ctx (with get), never a
			// withAbortSignal copy; the read deadline bounds each wait.
			const pi = await awaitWithContext(things.pi({}, ctx), calling);
			return awaitWithContext(
				readProviderUsageReport({
					provider,
					now,
					fetch: (url, init) => globalThis.fetch(url, init),
					context: calling,
					lookup: {
						kindOf: (p) => things.kindOf({ thing: p as unknown as ThingId }, ctx),
						hold: async (p) => (await asProvider({ workspace: pi, thing: p }, ctx)) as unknown as LiveProviderRef,
					},
				}),
				calling,
			);
		};

		type Found =
			| { readonly kind: "read"; readonly reading: Reading }
			| { readonly kind: "wait"; readonly at: EpochMs };
		type SharedRead = { readonly at: EpochMs; readonly doneAt: EpochMs; readonly read: UsageRead };

		/** The cached read of `provider`, while it is younger than `maxAge` and no window of it reset since it was taken. */
		const freshShared = (provider: ProviderId, maxAge: number, now: EpochMs): SharedRead | undefined => {
			const cached = usageCache.get(provider);
			if (cached === undefined) return undefined;
			if (now - cached.at >= maxAge) return undefined;
			if (windowResetPassedSince(cached.read.usage, cached.at, now)) return undefined;
			return cached;
		};

		/** The 5-hour reading a read gives against what is stored: a reading with no usable reset never replaces a stored
		 * one whose reset is still ahead. The answer is stamped with this read's time, while the stored document stays
		 * unchanged, so the reserve's cadence sees a fresh attempt. */
		const keptReading = (
			provider: ProviderId,
			five: { readonly percent: number; readonly resetAt: EpochMs },
			at: EpochMs,
		): ReserveReading => {
			const saved = readingsDoc.value[provider];
			const kept = five.resetAt === NO_TIME && saved !== undefined && saved.resetAt > at ? saved : five;
			return { percent: kept.percent, resetAt: kept.resetAt, readAt: at };
		};

		/** Keeps a successful read's 5-hour window in `reserve-readings` while the reserve is above 0; a failure changes
		 * nothing there, and with the reserve off nothing is written at all. */
		const rememberFiveHour = async (provider: ProviderId, read: UsageRead, at: EpochMs, ctx: Context) => {
			if (read.usage.kind !== "windows") return;
			const five = fiveHourReading(read.usage.windows);
			if (five === undefined) return;
			if (reserveKeep <= 0) return;
			try {
				await readingsDoc.change((draft) => {
					const before = draft[provider];
					if (five.resetAt === NO_TIME && before !== undefined && before.resetAt > at) return;
					draft[provider] = { percent: five.percent, resetAt: five.resetAt, readAt: at };
				}, ctx);
			} catch (error) {
				if (ctx.abortSignal?.aborted !== true && !isChordError(error, "released"))
					reportError("auto-resume: keeping a reserve reading", error, ctx);
			}
		};

		/**
		 * One provider's read, shared by resumes, the Settings check and the reserve: a cached answer younger than `maxAge`,
		 * or the one read under way for that provider. Every success updates `reserve-readings` while the reserve is on.
		 */
		const readSharedCore = (provider: ProviderId, maxAge: number): Promise<SharedRead> => {
			const now = epochNow();
			const cached = freshShared(provider, maxAge, now);
			if (cached !== undefined) return Promise.resolve(cached);
			const pending = inFlightReads.get(provider);
			if (pending !== undefined) return pending;
			// A read counts as new only from its start: one begun before a failure is not newer than that failure.
			const startedAt = epochNow();
			// The read runs under the server's background context: one caller ending never cuts another's read.
			const run = asServer(async (root): Promise<SharedRead> => {
				let read: UsageRead;
				try {
					read = await readUsageLive(provider, startedAt, root);
				} catch (error) {
					if (root.abortSignal?.aborted === true) throw error;
					read = {
						usage: { kind: "unknown" },
						problem: isTimeoutError(error) ? { kind: "timedOut" } : { kind: "couldntOpen" },
					};
				}
				const entry = { at: startedAt, doneAt: epochNow(), read };
				usageCache.set(provider, entry);
				await rememberFiveHour(provider, read, startedAt, root);
				return entry;
			}, background);
			inFlightReads.set(provider, run);
			const clear = () => {
				if (inFlightReads.get(provider) === run) inFlightReads.delete(provider);
			};
			void run.then(clear, clear);
			return run;
		};

		/** A row's reading: one read's windows are shared by failures older than it and evaluated for each model. */
		const lookup = async (row: PausedRow, now: EpochMs, ctx: Ctx<PiRoamPrincipal>): Promise<Found> => {
			const t = timings();
			const cached = freshShared(row.provider, usageMs(t), now);
			let forceFresh = false;
			if (cached !== undefined) {
				if (cached.read.usage.kind === "none" || row.failedAt < cached.at) {
					return { kind: "read", reading: evaluateUsage(cached.read.usage, row.model, now) };
				}
				// A read that finished after this failure but began before it is not newer by its start: read afresh for
				// this row, as an unshared read did. One finished before the failure waits for its cache to expire.
				if (cached.doneAt > row.failedAt) forceFresh = true;
				else return { kind: "wait", at: epochOf(cached.at + usageMs(t)) };
			}
			let shared: SharedRead;
			try {
				shared = await awaitWithContext(readSharedCore(row.provider, forceFresh ? 0 : usageMs(t)), ctx);
				if (shared.read.usage.kind !== "none" && !(row.failedAt < shared.at) && shared.doneAt > row.failedAt) {
					// A shared read that began before this failure and finished after it is not newer than the failure.
					shared = await awaitWithContext(readSharedCore(row.provider, 0), ctx);
				}
			} catch (error) {
				if (ctx.abortSignal?.aborted === true) throw error;
				const at = epochNow();
				shared = {
					at,
					doneAt: at,
					read: {
						usage: { kind: "unknown" },
						problem: isTimeoutError(error) ? { kind: "timedOut" } : { kind: "couldntOpen" },
					},
				};
			}
			const at = shared.at;
			if (shared.read.usage.kind === "none" || row.failedAt < at) {
				return { kind: "read", reading: evaluateUsage(shared.read.usage, row.model, now) };
			}
			return { kind: "wait", at: epochOf(at + usageMs(t)) };
		};

		const check = async (ctx: Ctx<PiRoamPrincipal>) => {
			wakeRequested = false;
			const t = timings();
			if (!kept.value.on) {
				await clearRows(ctx);
				schedule.dueAt(Number.POSITIVE_INFINITY);
				return;
			}
			const now0 = epochNow();
			const loaded = await self.tx(async (tx) => ({ rows: await allRows(tx), kinds: await allKinds(tx) }), ctx);
			let rows = loaded.rows;
			const kindsAtStart = loaded.kinds;
			const goneSessions = new Set<string>();
			const sessions = [...new Set(rows.map((r) => r.session))];
			if (sessions.length > 0) {
				const states = await things.archivedOf({ workspaces: sessions }, ctx);
				const archived = new Map(states.map((s) => [s.workspace as string, s.archived]));
				for (const s of sessions) {
					const a = archived.get(s);
					if (a === undefined || a) goneSessions.add(s);
				}
			}
			const gone = rows.filter((r) => goneSessions.has(r.session) || keptOut(r, now0));
			if (gone.length > 0) {
				const drop = new Set(gone.map((r) => `${r.session}/${r.conversation}/${r.task}`));
				await self.tx(async (tx) => {
					for (const row of gone) {
						const current = await tx.get(table, keyOf(row));
						if (current !== undefined && current.task === row.task) {
							tx.delete(table, keyOf(row));
							tx.delete(kinds, keyOf(row));
						}
					}
				}, ctx);
				rows = rows.filter((r) => !drop.has(`${r.session}/${r.conversation}/${r.task}`));
			}
			const due = rows.filter((r) => r.state === "waiting" && r.nextAt <= now0).sort(oldestFirst);
			const lanes = new Map<string, PausedRow[]>();
			for (const row of due) {
				const key = `${row.provider}\u0000${row.model}`;
				const list = lanes.get(key);
				if (list === undefined) lanes.set(key, [row]);
				else list.push(row);
			}
			const ordered = [...lanes.entries()].sort((a, b) => oldestFirst(a[1][0]!, b[1][0]!));
			for (const [laneKey, laneRows] of ordered) {
				const first = laneRows[0]!;
				const last = laneAt.get(laneKey);
				const interval = laneMs(t);
				if (last !== undefined) {
					const until = epochOf(last + interval);
					if (until > epochNow()) {
						for (const row of laneRows) {
							if (row.nextAt < until) await replaceRow(row, { ...row, nextAt: until }, ctx);
						}
						continue;
					}
				}
				const now = epochNow();
				const kind = kindFor(kindsAtStart, first);
				const found: Found = isTroubleKind(kind)
					? { kind: "read", reading: { kind: "none" } }
					: await lookup(first, now, ctx);
				if (found.kind === "wait") {
					await replaceRow(first, { ...first, nextAt: found.at }, ctx);
					continue;
				}
				const answer = onReading(first, found.reading, now, t);
				if (!answer.send) {
					const changed = await replaceRow(first, answer.row, ctx);
					if (changed && answer.row.state === "blocked") dispatchStops();
					continue;
				}
				// Archive may have landed while the look was waiting: do not claim a row of an archived session.
				const archived = await things.archivedOf({ workspaces: [first.session] }, ctx);
				if (archived[0] === undefined || archived[0].archived) {
					await dropRow(first, ctx);
					continue;
				}
				const flight = beginFlight(first.session, first.conversation);
				if (flight === null) continue;
				try {
					const claimed = await claimRow(first, false, ctx);
					if (claimed === null) continue;
					if (claimed.kind === "blocked") {
						dispatchStops();
						continue;
					}
					const attempted = epochNow();
					laneAt.set(laneKey, attempted);
					const laneUntil = epochOf(attempted + interval);
					for (const other of laneRows.slice(1)) {
						if (other.nextAt <= attempted) await replaceRow(other, { ...other, nextAt: laneUntil }, ctx);
					}
					if (flight.controller.signal.aborted) continue;
					const result = await attemptGo(claimed.row, true, flight.controller, ctx, causeOfKind(kind));
					if (result.kind === "aborted") {
						await asServer((root) => restoreLost(claimed, true, root), background);
						throw result.error;
					}
					if (result.kind === "outcome") {
						if (result.outcome === "sent") await keepClaim(claimed, ctx);
						else if (result.outcome === "notready") await restoreUnreached(claimed, true, ctx);
						else await dropRow(claimed.row, ctx);
					} else if (result.kind === "unreached") {
						await restoreUnreached(claimed, true, ctx);
					} else {
						await restoreLost(claimed, true, ctx);
					}
				} finally {
					flight.endFlight();
				}
			}
			dispatchStops();
			const latest = await self.tx((tx) => allRows(tx), ctx);
			const now1 = epochNow();
			if (wakeRequested) schedule.dueAt(now1);
			else schedule.dueAt(nextLook(latest, now1, t));
		};

		/** Rows left in `sending` by a stopped server have no call under way: let the timer try again. */
		const recoverSending = (ctx: Ctx<PiRoamPrincipal>) =>
			self.tx(async (tx) => {
				const rows = await allRows(tx);
				const now = epochNow();
				for (const row of rows) {
					if (row.state !== "sending") continue;
					tx.put(table, { ...row, state: "waiting", nextAt: epochOf(now) });
				}
				return null;
			}, ctx);

		self.onLive(async (context) => {
			closed = false;
			context.abortSignal?.addEventListener(
				"abort",
				() => {
					closed = true;
					stopsAgain = false;
					if (stopsTimer !== undefined) {
						clearTimeout(stopsTimer);
						stopsTimer = undefined;
					}
				},
				{ once: true },
			);
			try {
				await asServer((root) => recoverSending(root), context);
			} catch (error) {
				if (context.abortSignal?.aborted === true) throw error;
				reportError("auto-resume: recovering sending rows", error, context);
			}
			schedule.dueAt(0);
			dispatchStops();
			await schedule.run(async (ctx) => {
				try {
					await asServer((root) => check(root), ctx);
				} catch (error) {
					if (ctx.abortSignal?.aborted === true) throw error;
					reportError("auto-resume: its timer check", error, ctx);
					schedule.dueIn(timerCapMs(timings()));
				}
			}, context);
		});

		return {
			on: self.derive([kept], ([{ on }]) => on),
			readings: self.derive([readingsDoc], ([value]) => value),
			row: self.queries(
				table,
				{
					map: (row) => row,
					reads: [
						"session",
						"conversation",
						"task",
						"first",
						"provider",
						"model",
						"failedAt",
						"resetAt",
						"sendAt",
						"nextAt",
						"seenClosed",
						"attempts",
						"throws",
						"state",
					],
				},
				{
					one: ({ session, conversation }) =>
						query(Paused).where((row) => and(eq(row.session, session), eq(row.conversation, conversation))),
				},
			),
			failed: ({ session, report }, ctx) =>
				asServer(async (root) => {
					if (!kept.value.on) return null;
					const taskKey = flightKey(session, report.conversation);
					const now = epochNow();
					const t = timings();
					const accepted = await self.tx(async (tx) => {
						const rows = await allRows(tx);
						const prev = rows.find((r) => r.session === session && r.conversation === report.conversation);
						const newest = prev?.task ?? lastTasks.get(taskKey);
						if (newest !== undefined && report.task <= newest) return null;
						lastTasks.set(taskKey, report.task);
						abortFlight(session, report.conversation);
						const row = onReport(
							prev,
							{
								conversation: report.conversation,
								task: report.task,
								first: report.first,
								byPerson: report.byPerson,
								provider: report.provider,
								model: report.model,
								failedAt: report.failedAt,
								verdict: report.verdict ?? "limit",
								...(report.resetAt === undefined ? {} : { resetAt: report.resetAt }),
							},
							now,
							session,
							t,
						);
						tx.put(table, row);
						tx.put(kinds, {
							session,
							conversation: report.conversation,
							task: report.task,
							kind: kindOfReport(report.verdict ?? "limit", report.cause),
						});
						if (row.state === "blocked") {
							if (prev?.state !== "blocked" || prev.task !== row.task) oweStop(tx, row);
						} else {
							tx.delete(owed, keyOf(row));
						}
						for (const other of rows) {
							if (other.session === session && other.conversation === report.conversation) continue;
							if (!sameLane(other, row)) continue;
							const moved = movedInLane(other, row.sendAt, now, t);
							if (moved !== undefined) tx.put(table, moved);
						}
						return { row, prev };
					}, root);
					if (accepted === null) return null;
					wake();
					await notifyFailure(accepted.row, accepted.prev, session, report, root);
					return null;
				}, ctx),
			resumeNow: ({ session, conversation }, ctx) =>
				asServer(async (root) => {
					const flight = beginFlight(session, conversation);
					if (flight === null) return null;
					try {
						const looked = await self.tx(async (tx) => {
							const row = await tx.get(table, keyOf({ session, conversation }));
							if (row === undefined) return { row: undefined, kind: "limit" as PausedKind };
							const kindRow = await tx.get(kinds, keyOf({ session, conversation }));
							const kind: PausedKind =
								kindRow !== undefined && kindRow.task === row.task ? (kindRow.kind as PausedKind) : "limit";
							return { row, kind };
						}, root);
						const row = looked.row;
						if (row === undefined || row.state === "sent" || row.state === "sending") return null;
						const claimed = await claimRow(row, true, root);
						if (claimed === null) return null;
						if (claimed.kind === "blocked") {
							dispatchStops();
							return null;
						}
						if (flight.controller.signal.aborted) return null;
						const result = await attemptGo(claimed.row, false, flight.controller, root, causeOfKind(looked.kind));
						if (result.kind === "aborted") {
							await asServer((cleanup) => restoreLost(claimed, false, cleanup), background);
							throw result.error;
						}
						if (result.kind !== "outcome") {
							if (result.kind === "unreached") await restoreUnreached(claimed, false, root);
							else await restoreLost(claimed, false, root);
							throw new Error("auto-resume: the resume call failed");
						}
						if (result.outcome === "sent") {
							await keepClaim(claimed, root);
							wake();
						} else if (result.outcome === "notready") {
							await restoreUnreached(claimed, false, root);
							throw new Error("auto-resume: the worker is not ready");
						} else {
							await dropRow(claimed.row, root);
							wake();
						}
						return null;
					} finally {
						flight.endFlight();
						wake();
					}
				}, ctx),
			cancel: ({ session, conversation }, ctx) =>
				asServer(async (root) => {
					abortFlight(session, conversation);
					await self.tx(async (tx) => {
						tx.delete(table, keyOf({ session, conversation }));
						tx.delete(kinds, { session, conversation });
						tx.delete(owed, { session, conversation });
					}, root);
					wake();
					return null;
				}, ctx),
			usage: (_args, ctx) =>
				asServer(async (root) => {
					const listed = await ctx.get(ThingsList, {
						workspace: PI_WORKSPACE,
						kind: "" as KindName,
						from: "here",
					});
					const watch = await listed.list.watch(ctx);
					let rows: readonly (typeof watch.value.rows)[number][];
					try {
						rows = watch.value.rows;
					} finally {
						await watch.stop();
					}
					const t = timings();
					const providers: UsageReport["providers"] = [];
					const other: string[] = [];
					for (const row of rows) {
						if (row.implements !== ModelProvider.name || !row.letIn || row.hidden) continue;
						const label = providerLabel(row.kind, row.name);
						const provider = row.thing as unknown as ProviderId;
						let shared: SharedRead;
						try {
							shared = await awaitWithContext(readSharedCore(provider, usageMs(t)), root);
						} catch (error) {
							if (root.abortSignal?.aborted === true) throw error;
							const at = epochNow();
							shared = {
								at,
								doneAt: at,
								read: {
									usage: { kind: "unknown" },
									problem: isTimeoutError(error) ? { kind: "timedOut" } : { kind: "couldntOpen" },
								},
							};
						}
						const at = shared.at;
						const read = shared.read;
						if (read.usage.kind === "none" && read.problem === undefined) {
							if (!other.includes(row.name === "" ? label : row.name))
								other.push(row.name === "" ? label : row.name);
							continue;
						}
						if (read.problem !== undefined) {
							providers.push({
								provider,
								label,
								checkedAt: at,
								state: { kind: "unreadable", problem: read.problem },
							});
							continue;
						}
						if (read.usage.kind === "windows") {
							const windows = usageWindows(read.usage.windows);
							if (windows !== undefined) {
								providers.push({ provider, label, checkedAt: at, state: { kind: "read", windows } });
								continue;
							}
						}
						providers.push({
							provider,
							label,
							checkedAt: at,
							state: { kind: "unreadable", problem: { kind: "noLimits", fields: [] } },
						});
					}
					providers.sort(
						(a, b) =>
							providerOrder(a.label) - providerOrder(b.label) ||
							a.label.localeCompare(b.label) ||
							a.provider.localeCompare(b.provider),
					);
					other.sort((a, b) => providerOrder(a) - providerOrder(b) || a.localeCompare(b));
					return { providers, other };
				}, ctx),
			set: ({ on }, ctx) =>
				asServer(async (root) => {
					await kept.change((draft) => {
						draft.on = on;
					}, root);
					if (!on) {
						abortFlights(() => true);
						await clearRows(root);
						schedule.dueAt(Number.POSITIVE_INFINITY);
					} else wake();
					return null;
				}, ctx),
			forgetSession: ({ session }, ctx) =>
				asServer(async (root) => {
					abortFlights((s) => s === session);
					for (const key of lastTasks.keys()) if (key.startsWith(`${session}\u0000`)) lastTasks.delete(key);
					await self.tx(async (tx) => {
						for await (const row of tx.rows(table, query(Paused))) {
							if (row.session === session) tx.delete(table, keyOf(row));
						}
						for await (const kind of tx.rows(kinds, query(PausedKinds))) {
							if (kind.session === session) tx.delete(kinds, keyOf(kind));
						}
						for (const stop of await allOwed(tx)) if (stop.session === session) tx.delete(owed, owedKeyOf(stop));
					}, root);
					return null;
				}, ctx),
			setReserveKeep: async ({ percent }) => {
				reserveKeep = clampPercent(percent);
				return null;
			},
			readShared: async ({ provider, maxAge }) => {
				const shared = await readSharedCore(provider, maxAge);
				if (shared.read.usage.kind !== "windows") return null;
				const five = fiveHourReading(shared.read.usage.windows);
				if (five === undefined) return null;
				return keptReading(provider, five, shared.at);
			},
			claimLane: async ({ provider, model }) => {
				const key = `${provider}\u0000${model}`;
				const now = epochNow();
				const interval = laneMs(timings());
				let busy: { readonly until: EpochMs; readonly at: EpochMs } | undefined;
				for (const map of [laneAt, releaseAt]) {
					const last = map.get(key);
					if (last === undefined) continue;
					const until = epochPlus(last, interval);
					if (until > now && (busy === undefined || until > busy.until)) busy = { until, at: last };
				}
				if (busy !== undefined) return { kind: "busy" as const, until: busy.until, at: busy.at };
				releaseAt.set(key, now);
				return { kind: "claimed" as const, at: now };
			},
			laneAt: async ({ provider, model }) => laneAt.get(`${provider}\u0000${model}`) ?? NO_TIME,
		};
	});
}

/** Whether a test's usage source already answers a read with its failure's reason. */
function isRead(answer: ProviderUsage | UsageRead): answer is UsageRead {
	return typeof answer === "object" && answer !== null && "usage" in answer;
}

/** Claude, Codex and OpenCode Go first, in that order, then every other provider by name. */
function providerOrder(label: string): number {
	if (label === "Claude") return 0;
	if (label === "Codex") return 1;
	if (label === "OpenCode Go") return 2;
	return 3;
}

/** The label people read for a provider: the three the plugin reads, else its own name. */
function providerLabel(kind: KindName, name: string): string {
	if (kind === builtInKindOf("anthropic")?.name) return "Claude";
	if (kind === builtInKindOf("opencode-go")?.name) return "OpenCode Go";
	if (kind === builtInKindOf("openai-codex")?.name) return "Codex";
	return name === "" ? "Provider" : name;
}

/**
 * A provider's read windows as the Settings page shows them: a window without a usable percent is skipped, except one
 * marked blocked (never shown as open); `undefined` when no window is usable.
 */
function usageWindows(windows: readonly import("./usage.ts").UsageWindow[]): UsageWindowView[] | undefined {
	const views: UsageWindowView[] = [];
	for (const window of windows) {
		const blocked = window.blocked === true;
		let percent: number | undefined;
		if (typeof window.percent === "number" && Number.isFinite(window.percent) && window.percent >= 0)
			percent = Math.round(window.percent * 10) / 10;
		else if (!blocked) continue;
		const resetAt = parseTimeValue(window.reset);
		views.push({
			label: typeof window.label === "string" && window.label !== "" ? window.label : "limit",
			...(percent === undefined ? {} : { percent }),
			blocked,
			...(resetAt === undefined ? {} : { resetAt }),
		});
	}
	return views.length === 0 ? undefined : views;
}

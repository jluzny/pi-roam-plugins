// The switch, the paused table, the timer and sending: everything the server keeps for auto-resume.

import {
	and,
	awaitWithContext,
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
	method,
	obj,
	PI_WORKSPACE,
	type PiRoamPrincipal,
	queries,
	query,
	reportError,
	SessionId,
	str,
	type ThingId,
	type Tx,
	withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { builtInKindOf, type ModelId, ModelProvider, type ProviderId } from "@earendil-works/pi-roam/v1/providers";
import { ServerRuntime, Things, thingAs } from "@earendil-works/pi-roam/v1/server";
import { CheckSchedule } from "@earendil-works/pi-roam/v1/server/providers";
import { UsageSources } from "./contract.server.ts";
import { FailureReport, PausedRow, type PausedState, Resume, type ResumeOutcome } from "./contract.ts";
import { autoResumePlugin } from "./plugin.ts";
import {
	GO_TIMEOUT_MS,
	keepMs,
	keptOut,
	laneMs,
	MAX_ATTEMPTS,
	movedInLane,
	nextLook,
	oldestFirst,
	onReading,
	onReport,
	READ_TIMEOUT_MS,
	type Reading,
	retriedRow,
	sameLane,
	timeoutFromEnv,
	timerCapMs,
	timingFromEnv,
	usageMs,
} from "./rules.ts";
import {
	evaluateUsage,
	type FetchLike,
	type ProviderUsage,
	readClaudeUsageSnapshot,
	readCodexUsageSnapshot,
	readOpenCodeGoUsageSnapshot,
} from "./usage.ts";

/** The server's internal store: the switch, the rows, and what the remotes call. Trusted code only. */
export const AutoResumeStore = autoResumePlugin.local("store", {
	version: 1,
	params: {},
	members: {
		on: bool(),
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

/** One row per paused conversation: no error text, prompt or token is ever put here. */
const Paused = autoResumePlugin.table("paused", {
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

const keyOf = (row: { readonly session: SessionId; readonly conversation: ConversationKey }) => ({
	session: row.session,
	conversation: row.conversation,
});

/** Serves the store and its timer on `host`. */
export function serveStore(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(AutoResumeStore, (_params, self) => {
		const kept = self.document(Setting);
		const table = self.table(Paused);
		const things = self.get(Things, {});
		const runtime = self.registry(ServerRuntime);
		const asProvider = thingAs(self, ModelProvider);
		const override = self.registry(UsageSources);
		const schedule = new CheckSchedule();
		const usageCache = new Map<string, { at: EpochMs; usage: ProviderUsage }>();
		const laneAt = new Map<string, EpochMs>();
		const inFlight = new Map<string, { readonly session: SessionId; readonly controller: AbortController }>();
		const lastTasks = new Map<string, number>();
		let wakeRequested = false;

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
		const clearRows = (ctx: Context) =>
			self.tx(async (tx) => {
				const rows = await allRows(tx);
				for (const row of rows) tx.delete(table, keyOf(row));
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
				if (next === null) tx.delete(table, keyOf(row));
				else tx.put(table, next);
				return true;
			}, ctx);
		/** Deletes a row unchanged since `row` was read. */
		const dropRow = (row: PausedRow, ctx: Context) =>
			self.tx(async (tx) => {
				const current = await tx.get(table, keyOf(row));
				if (current !== undefined && current.task === row.task) tx.delete(table, keyOf(row));
				return null;
			}, ctx);

		type Claimed = { readonly row: PausedRow; readonly previous: PausedRow };

		/**
		 * Claims `expected` in one transaction just before a call to the worker: the switch is on, the row exists, has the
		 * same task and may be claimed. An automatic claim counts its attempt here; Resuming now never counts one.
		 */
		const claimRow = (expected: PausedRow, manual: boolean, ctx: Ctx<PiRoamPrincipal>): Promise<Claimed | null> =>
			self.tx(async (tx) => {
				const setting = await tx.draft(kept);
				if (!setting.on) return null;
				const current = await tx.get(table, keyOf(expected));
				if (current === undefined || current.task !== expected.task) return null;
				if (manual) {
					if (current.state === "sent") return null;
				} else {
					if (current.state !== "waiting") return null;
					if (current.attempts >= MAX_ATTEMPTS) {
						tx.put(table, { ...current, state: "blocked", nextAt: epochOf(0) });
						return null;
					}
				}
				const claimed: PausedRow = {
					...current,
					attempts: manual ? current.attempts : current.attempts + 1,
					state: "sent",
					nextAt: epochPlus(epochNow(), keepMs(timings())),
				};
				tx.put(table, claimed);
				return { row: claimed, previous: current };
			}, ctx);

		/** Puts `next` back if the row is still this claim (same task, marked sent). */
		const replaceClaim = (claimed: Claimed, next: PausedRow, ctx: Ctx<PiRoamPrincipal>) =>
			self.tx(async (tx) => {
				const current = await tx.get(table, keyOf(claimed.row));
				if (current === undefined || current.task !== claimed.row.task || current.state !== "sent") return false;
				tx.put(table, next);
				return true;
			}, ctx);

		/** The worker was never reached: no resume could have been sent, so give an automatic attempt back. */
		const restoreUnreached = (claimed: Claimed, counted: boolean, ctx: Ctx<PiRoamPrincipal>) => {
			const now = epochNow();
			const next = counted
				? retriedRow(claimed.previous, now, timings())
				: { ...claimed.previous, state: claimed.previous.state };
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
			| { readonly kind: "lost" };

		/** Holds the session's worker, then asks it to resume `row`; tells a hold that failed from a lost answer. */
		const attemptGo = async (row: PausedRow, ctx: Ctx<PiRoamPrincipal>): Promise<Attempt> => {
			const key = flightKey(row.session, row.conversation);
			const controller = new AbortController();
			inFlight.set(key, { session: row.session, controller });
			const timeout = timeoutFromEnv("PI_AUTO_RESUME_GO_MS", GO_TIMEOUT_MS);
			const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(timeout)]);
			const waiting = withAbortSignal(signal, ctx);
			const calling = withAbortSignal(signal, ctx) as typeof ctx;
			try {
				const holding = ctx.get(Resume, { session: row.session }, { readyTimeout: timeout });
				const held = await awaitWithContext(holding, waiting).then(
					(worker) => ({ ok: true as const, worker }),
					(error: unknown) => {
						if (ctx.abortSignal?.aborted === true) throw error;
						return { ok: false as const };
					},
				);
				if (!held.ok) {
					void holding.then(
						(ref) => ref.release(),
						() => {},
					);
					return { kind: "unreached" };
				}
				try {
					if (signal.aborted) return { kind: "unreached" };
					try {
						const outcome = await held.worker.go(
							{
								conversation: row.conversation,
								task: row.task,
								provider: row.provider,
								model: row.model,
								from: row.failedAt,
							},
							calling,
						);
						return { kind: "outcome", outcome };
					} catch (error) {
						if (ctx.abortSignal?.aborted === true) throw error;
						return { kind: "lost" };
					}
				} finally {
					held.worker.release();
				}
			} finally {
				const current = inFlight.get(key);
				if (current?.controller === controller) inFlight.delete(key);
			}
		};

		/** Makes a claimed row stay sent for its 24 hours, if it is still this claim. */
		const keepClaim = (claimed: Claimed, ctx: Ctx<PiRoamPrincipal>) =>
			replaceClaim(claimed, { ...claimed.row, nextAt: epochPlus(epochNow(), keepMs(timings())) }, ctx);

		/** Reads a provider's usage windows, from a test's source or the live endpoints, within its read deadline. */
		const readUsageLive = async (
			provider: ProviderId,
			now: EpochMs,
			ctx: Ctx<PiRoamPrincipal>,
		): Promise<ProviderUsage> => {
			const timeout = AbortSignal.timeout(timeoutFromEnv("PI_AUTO_RESUME_READ_MS", READ_TIMEOUT_MS));
			const signal = ctx.abortSignal === undefined ? timeout : AbortSignal.any([ctx.abortSignal, timeout]);
			const calling = withAbortSignal(signal, ctx) as typeof ctx;
			const source = override.value;
			if (source !== undefined) return awaitWithContext(source(provider, now, ctx), withAbortSignal(signal, ctx));
			const kind = await things.kindOf({ thing: provider as unknown as ThingId }, ctx);
			if (kind === null) return { kind: "none" };
			const type =
				kind === builtInKindOf("anthropic")?.name
					? "anthropic"
					: kind === builtInKindOf("opencode-go")?.name
						? "opencode-go"
						: kind === builtInKindOf("openai-codex")?.name
							? "openai-codex"
							: undefined;
			if (type === undefined) return { kind: "none" };
			const ref = await asProvider({ workspace: PI_WORKSPACE, thing: provider }, ctx);
			try {
				const info = ref.info.value;
				if (info.status !== "signedIn") return { kind: "unknown" };
				const rightMethod = type === "opencode-go" ? "api_key" : "oauth";
				if (info.method !== rightMethod) return { kind: "none" };
				if (ref.authorize === undefined) return { kind: "unknown" };
				const auth = await ref.authorize({}, calling);
				if (auth.auth.baseUrl !== undefined) return { kind: "none" };
				const key = auth.auth.apiKey;
				if (key === undefined || key === "") return { kind: "unknown" };
				const fetch: FetchLike = (url, init) => globalThis.fetch(url, init);
				if (type === "anthropic") return readClaudeUsageSnapshot({ access: key, now, fetch, signal });
				if (type === "opencode-go") return readOpenCodeGoUsageSnapshot({ apiKey: key, now, fetch, signal });
				return readCodexUsageSnapshot({ access: key, now, fetch, signal });
			} finally {
				ref.release();
			}
		};

		type Found =
			| { readonly kind: "read"; readonly reading: Reading }
			| { readonly kind: "wait"; readonly at: EpochMs };
		/** A row's reading: one read's windows are shared by failures older than it and evaluated for each model. */
		const lookup = async (row: PausedRow, now: EpochMs, ctx: Ctx<PiRoamPrincipal>): Promise<Found> => {
			const t = timings();
			const cached = usageCache.get(row.provider);
			if (cached !== undefined && now - cached.at < usageMs(t)) {
				if (cached.usage.kind === "none" || row.failedAt < cached.at) {
					return { kind: "read", reading: evaluateUsage(cached.usage, row.model, now) };
				}
				return { kind: "wait", at: epochOf(cached.at + usageMs(t)) };
			}
			let usage: ProviderUsage;
			try {
				usage = await readUsageLive(row.provider, now, ctx);
			} catch (error) {
				if (ctx.abortSignal?.aborted === true) throw error;
				usage = { kind: "unknown" };
			}
			const at = epochNow();
			usageCache.set(row.provider, { at, usage });
			if (usage.kind === "none" || row.failedAt < at) {
				return { kind: "read", reading: evaluateUsage(usage, row.model, now) };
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
			let rows = await self.tx((tx) => allRows(tx), ctx);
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
						if (current !== undefined && current.task === row.task) tx.delete(table, keyOf(row));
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
				const found = await lookup(first, now, ctx);
				if (found.kind === "wait") {
					await replaceRow(first, { ...first, nextAt: found.at }, ctx);
					continue;
				}
				const answer = onReading(first, found.reading, now, t);
				if (!answer.send) {
					await replaceRow(first, answer.row, ctx);
					continue;
				}
				// Archive may have landed while the look was waiting: do not claim a row of an archived session.
				const archived = await things.archivedOf({ workspaces: [first.session] }, ctx);
				if (archived[0] === undefined || archived[0].archived) {
					await dropRow(first, ctx);
					continue;
				}
				const claimed = await claimRow(first, false, ctx);
				if (claimed === null) continue;
				const attempted = epochNow();
				laneAt.set(laneKey, attempted);
				const laneUntil = epochOf(attempted + interval);
				for (const other of laneRows.slice(1)) {
					if (other.nextAt <= attempted) await replaceRow(other, { ...other, nextAt: laneUntil }, ctx);
				}
				const result = await attemptGo(claimed.row, ctx);
				if (result.kind === "outcome") {
					if (result.outcome === "sent") await keepClaim(claimed, ctx);
					else await dropRow(claimed.row, ctx);
				} else if (result.kind === "unreached") {
					await restoreUnreached(claimed, true, ctx);
				} else {
					await restoreLost(claimed, true, ctx);
				}
			}
			const latest = await self.tx((tx) => allRows(tx), ctx);
			const now1 = epochNow();
			if (wakeRequested) schedule.dueAt(now1);
			else schedule.dueAt(nextLook(latest, now1, t));
		};

		self.onLive(async (context) => {
			schedule.dueAt(0);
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
						if (newest !== undefined && report.task <= newest) return false;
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
								...(report.resetAt === undefined ? {} : { resetAt: report.resetAt }),
							},
							now,
							session,
							t,
						);
						tx.put(table, row);
						for (const other of rows) {
							if (other.session === session && other.conversation === report.conversation) continue;
							if (!sameLane(other, row)) continue;
							const moved = movedInLane(other, row.sendAt, now, t);
							if (moved !== undefined) tx.put(table, moved);
						}
						return true;
					}, root);
					if (!accepted) return null;
					wake();
					return null;
				}, ctx),
			resumeNow: ({ session, conversation }, ctx) =>
				asServer(async (root) => {
					const row = await self.tx((tx) => tx.get(table, keyOf({ session, conversation })), root);
					if (row === undefined || row.state === "sent") return null;
					const claimed = await claimRow(row, true, root);
					if (claimed === null) return null;
					const result = await attemptGo(claimed.row, root);
					if (result.kind !== "outcome") {
						if (result.kind === "unreached") await restoreUnreached(claimed, false, root);
						else await restoreLost(claimed, false, root);
						throw new Error("auto-resume: the resume call failed");
					}
					if (result.outcome === "sent") {
						await keepClaim(claimed, root);
						wake();
					} else {
						await dropRow(claimed.row, root);
						wake();
					}
					return null;
				}, ctx),
			cancel: ({ session, conversation }, ctx) =>
				asServer(async (root) => {
					abortFlight(session, conversation);
					await self.tx(async (tx) => {
						tx.delete(table, keyOf({ session, conversation }));
					}, root);
					wake();
					return null;
				}, ctx),
			set: ({ on }, ctx) =>
				asServer(async (root) => {
					if (!on) abortFlights(() => true);
					await kept.change((draft) => {
						draft.on = on;
					}, root);
					if (!on) {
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
					}, root);
					return null;
				}, ctx),
		};
	});
}

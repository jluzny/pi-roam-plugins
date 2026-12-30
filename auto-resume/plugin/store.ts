// The switch, the paused table, the timer and sending: everything the server keeps for auto-resume.

import {
	and,
	bool,
	type Context,
	type Ctx,
	EpochMs,
	epochNow,
	epochOf,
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
} from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { builtInKindOf, type ModelId, ModelProvider, type ProviderId } from "@earendil-works/pi-roam/v1/providers";
import { ServerRuntime, Things, thingAs } from "@earendil-works/pi-roam/v1/server";
import { CheckSchedule } from "@earendil-works/pi-roam/v1/server/providers";
import { UsageSources } from "./contract.server.ts";
import { FailureReport, PausedRow, type PausedState, Resume, type ResumeOutcome } from "./contract.ts";
import { autoResumePlugin } from "./plugin.ts";
import {
	keptOut,
	laneMs,
	movedInLane,
	nextLook,
	oldestFirst,
	onReading,
	onReport,
	type Reading,
	retriedRow,
	sameLane,
	sentRow,
	timerCapMs,
	timingFromEnv,
	usageMs,
} from "./rules.ts";
import { type FetchLike, readClaudeUsage, readCodexUsage, readOpenCodeGoUsage } from "./usage.ts";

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
		const usageCache = new Map<string, { at: EpochMs; reading: Reading }>();
		const laneAt = new Map<string, EpochMs>();
		let wakeRequested = false;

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
		/** Replaces a waiting row, unless it was cancelled, sent or replaced by a newer failure meanwhile. */
		const replaceRow = (row: PausedRow, next: PausedRow | null, ctx: Context) =>
			self.tx(async (tx) => {
				const current = await tx.get(table, keyOf(row));
				if (current === undefined || current.task !== row.task || current.state !== "waiting") return false;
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

		/** Reads a provider's usage for `model`, from a test's source or the live endpoints. */
		const readUsageLive = async (
			provider: ProviderId,
			model: ModelId,
			now: EpochMs,
			ctx: Ctx<PiRoamPrincipal>,
		): Promise<Reading> => {
			const source = override.value;
			if (source !== undefined) return source(provider, model, now, ctx);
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
				const auth = await ref.authorize({}, ctx);
				if (auth.auth.baseUrl !== undefined) return { kind: "none" };
				const key = auth.auth.apiKey;
				if (key === undefined || key === "") return { kind: "unknown" };
				const fetch: FetchLike = (url, init) => globalThis.fetch(url, init);
				const signal = ctx.abortSignal;
				if (type === "anthropic") return readClaudeUsage({ access: key, model, now, fetch, signal });
				if (type === "opencode-go") return readOpenCodeGoUsage({ apiKey: key, now, fetch, signal });
				return readCodexUsage({ access: key, now, fetch, signal });
			} finally {
				ref.release();
			}
		};

		type Found =
			| { readonly kind: "read"; readonly reading: Reading }
			| { readonly kind: "wait"; readonly at: EpochMs };
		/** A row's reading: one read is shared by failures older than it; a newer failure waits for the next read. */
		const lookup = async (row: PausedRow, now: EpochMs, ctx: Ctx<PiRoamPrincipal>): Promise<Found> => {
			const t = timings();
			const cached = usageCache.get(row.provider);
			if (cached !== undefined && now - cached.at < usageMs(t)) {
				if (cached.reading.kind === "none" || row.failedAt < cached.at) {
					return { kind: "read", reading: cached.reading };
				}
				return { kind: "wait", at: epochOf(cached.at + usageMs(t)) };
			}
			let reading: Reading;
			try {
				reading = await readUsageLive(row.provider, row.model, now, ctx);
			} catch (error) {
				if (ctx.abortSignal?.aborted === true) throw error;
				reading = { kind: "unknown" };
			}
			const at = epochNow();
			usageCache.set(row.provider, { at, reading });
			if (reading.kind === "none" || row.failedAt < at) return { kind: "read", reading };
			return { kind: "wait", at: epochOf(at + usageMs(t)) };
		};

		const go = (row: PausedRow, ctx: Ctx<PiRoamPrincipal>): Promise<ResumeOutcome> => {
			return ctx.get(Resume, { session: row.session }).then((worker) =>
				worker.go(
					{
						conversation: row.conversation,
						task: row.task,
						provider: row.provider,
						model: row.model,
						from: row.failedAt,
					},
					ctx,
				),
			);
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
				const attempted = epochNow();
				laneAt.set(laneKey, attempted);
				const laneUntil = epochOf(attempted + interval);
				for (const other of laneRows.slice(1)) {
					if (other.nextAt <= attempted) await replaceRow(other, { ...other, nextAt: laneUntil }, ctx);
				}
				let outcome: ResumeOutcome;
				try {
					outcome = await go(first, ctx);
				} catch (error) {
					if (ctx.abortSignal?.aborted === true) throw error;
					await replaceRow(first, retriedRow(first, epochNow(), t), ctx);
					continue;
				}
				if (outcome === "sent") await replaceRow(first, sentRow(first, epochNow(), true, t), ctx);
				else await dropRow(first, ctx);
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
					const now = epochNow();
					const t = timings();
					await self.tx(async (tx) => {
						const rows = await allRows(tx);
						const prev = rows.find((r) => r.session === session && r.conversation === report.conversation);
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
					}, root);
					wake();
					return null;
				}, ctx),
			resumeNow: ({ session, conversation }, ctx) =>
				asServer(async (root) => {
					const t = timings();
					const row = await self.tx((tx) => tx.get(table, keyOf({ session, conversation })), root);
					if (row === undefined || row.state === "sent") return null;
					const outcome = await go(row, root);
					if (outcome === "sent") {
						await self.tx(async (tx) => {
							const current = await tx.get(table, keyOf({ session, conversation }));
							if (current !== undefined && current.task === row.task) {
								tx.put(table, sentRow(current, epochNow(), false, t));
							}
						}, root);
						wake();
					} else {
						await dropRow(row, root);
						wake();
					}
					return null;
				}, ctx),
			cancel: ({ session, conversation }, ctx) =>
				asServer(async (root) => {
					await self.tx(async (tx) => {
						tx.delete(table, keyOf({ session, conversation }));
					}, root);
					wake();
					return null;
				}, ctx),
			set: ({ on }, ctx) =>
				asServer(async (root) => {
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

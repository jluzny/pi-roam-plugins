// Pure: the next step for a paused row, attempts, and lanes.

import { type EpochMs, epochOf, epochPlus, type SessionId } from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import type { ModelId, ProviderId } from "@earendil-works/pi-roam/v1/providers";
import { RESET_AHEAD_MS } from "./classify.ts";
import type { PausedRow } from "./contract.ts";

/** Automatic tries before a row stops trying. */
export const MAX_ATTEMPTS = 8;

/** Fixed intervals in minutes, by attempt (the last one repeats). */
export const FIXED_MINUTES = [5, 15, 30, 60] as const;

/** Fixed intervals in minutes for server errors and dropped connections (the last one repeats). */
export const TROUBLE_MINUTES = [1, 5, 15, 30, 60] as const;

/** How long after a reset to wait before sending. */
export const MARGIN_SECONDS = 30;

/** How often to look while waiting (early opening and the timer's longest sleep). */
export const LOOK_MINUTES = 60;

/** A timer may sleep at most this long: clocks stand still while a machine sleeps. */
export const TIMER_CAP_SECONDS = 60;

/** How often a provider's usage endpoint is read. */
export const USAGE_SECONDS = 60;

/** How long between automatic resumes in one lane. */
export const LANE_SECONDS = 60;

/** How long to wait after a failed go, without counting an attempt. */
export const RETRY_SECONDS = 30;

/** The longest wait between repeated throws, in seconds. */
export const RETRY_MAX_SECONDS = 600;

/** Consecutive unreached or not-ready tries before a row stops: about a day at the 10-minute back-off. */
export const UNREACHED_LIMIT = 150;

/** The wait after `throws` consecutive throws: 30 s doubling to 10 minutes. */
export function retryDelayMs(throws: number, t: Timing): number {
	return Math.min(RETRY_SECONDS * 2 ** Math.min(Math.max(throws, 1) - 1, 6), RETRY_MAX_SECONDS) * t.secondMs;
}

/** Recheck a closed window whose reset is unknown after this long, counting an attempt. */
export const RECHECK_MINUTES = 60;

/** Keep a sent row this long, so a short success doesn't clear the count. */
export const KEEP_MINUTES = 24 * 60;

/** Reset the count after a previous failure this old. */
export const RESET_MINUTES = 4 * 60;

/** The most a reserve may keep, in percent of a window: the wire's bound (the Settings page offers up to 50). */
export const MAX_RESERVE_PERCENT = 90;

/** The reserve percentages the Settings page offers: Off, then 5 to 50. */
export const RESERVE_CHOICES = [0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50] as const;

/** How far ahead a 5-hour window's reset may be for a hold: 5 h 15 min keeps a misread weekly window from holding
 * work for days. */
export const RESERVE_AHEAD_MINUTES = 5 * 60 + 15;

/** How often the reserve reads a provider again while its reading is below the line. */
export const RESERVE_BELOW_MINUTES = 3;

/** How often the reserve reads a provider again while its reading is at or over the line. */
export const RESERVE_OVER_MINUTES = 10;

/** How often the reserve reads a provider again after a failed read. */
export const RESERVE_FAILED_MINUTES = 10;

/** The span over which reserve reads per provider are counted. */
export const RESERVE_HOUR_MINUTES = 60;

/** At most this many reserve reads per provider in an hour. */
export const RESERVE_READS_PER_HOUR = 20;

/** How long a hook waits for the gate's `active` to be known at all; unknown when it runs out is go. */
export const GATE_KNOWN_SECONDS = 3;

/** How long a worker's ask may take: a slow or unreachable server holds nothing. */
export const GATE_ASK_SECONDS = 5;

/** The longest a held worker waits between asks. */
export const GATE_WAIT_SECONDS = 60;

/** How long a hook whose gate object ended waits for a stopping worker to abort its run before letting it go. */
export const GATE_STOP_SECONDS = 1.5;

/** How long a worker's last `left` may take; it is never waited for. */
export const GATE_LEFT_SECONDS = 2;

/** A positive timeout from `env[name]`, or `fallback`. */
export function timeoutFromEnv(
	name: string,
	fallback: number,
	env: Readonly<Record<string, string | undefined>> = process.env,
): number {
	const raw = env[name]?.trim();
	if (raw === undefined || raw === "") return fallback;
	const value = Number(raw);
	return Number.isFinite(value) && value > 0 ? value : fallback;
}

/** Default deadline for holding and calling a session's worker. */
export const GO_TIMEOUT_MS = 30_000;

/** Default deadline for one live provider usage read. */
export const READ_TIMEOUT_MS = 20_000;

/** The two units test timings scale: minutes and seconds. */
export type Timing = { readonly minuteMs: number; readonly secondMs: number };

export const DEFAULT_TIMING: Timing = { minuteMs: 60_000, secondMs: 1_000 };

/** Timings from `PI_AUTO_RESUME_MINUTE_MS` and `PI_AUTO_RESUME_SECOND_MS`, when positive finite numbers. */
export function timingFromEnv(env: Readonly<Record<string, string | undefined>> = process.env): Timing {
	const read = (name: string, fallback: number): number => {
		const raw = env[name]?.trim();
		if (raw === undefined || raw === "") return fallback;
		const value = Number(raw);
		return Number.isFinite(value) && value > 0 ? value : fallback;
	};
	return {
		minuteMs: read("PI_AUTO_RESUME_MINUTE_MS", DEFAULT_TIMING.minuteMs),
		secondMs: read("PI_AUTO_RESUME_SECOND_MS", DEFAULT_TIMING.secondMs),
	};
}

export const fixedMs = (attempts: number, t: Timing): number =>
	FIXED_MINUTES[Math.min(Math.max(attempts, 0), FIXED_MINUTES.length - 1)]! * t.minuteMs;
export const troubleMs = (attempts: number, t: Timing): number =>
	TROUBLE_MINUTES[Math.min(Math.max(attempts, 0), TROUBLE_MINUTES.length - 1)]! * t.minuteMs;
export const marginMs = (t: Timing): number => MARGIN_SECONDS * t.secondMs;
export const lookMs = (t: Timing): number => LOOK_MINUTES * t.minuteMs;
export const recheckMs = (t: Timing): number => RECHECK_MINUTES * t.minuteMs;
export const timerCapMs = (t: Timing): number => TIMER_CAP_SECONDS * t.secondMs;
export const usageMs = (t: Timing): number => USAGE_SECONDS * t.secondMs;
export const laneMs = (t: Timing): number => LANE_SECONDS * t.secondMs;
export const retryMs = (t: Timing): number => RETRY_SECONDS * t.secondMs;
export const keepMs = (t: Timing): number => KEEP_MINUTES * t.minuteMs;
export const resetAgeMs = (t: Timing): number => RESET_MINUTES * t.minuteMs;
export const reportTimeoutMs = (t: Timing): number => RETRY_SECONDS * 2 * t.secondMs;
export const reserveAheadMs = (t: Timing): number => RESERVE_AHEAD_MINUTES * t.minuteMs;
export const reserveBelowMs = (t: Timing): number => RESERVE_BELOW_MINUTES * t.minuteMs;
export const reserveOverMs = (t: Timing): number => RESERVE_OVER_MINUTES * t.minuteMs;
export const reserveFailedMs = (t: Timing): number => RESERVE_FAILED_MINUTES * t.minuteMs;
export const reserveHourMs = (t: Timing): number => RESERVE_HOUR_MINUTES * t.minuteMs;
export const gateKnownMs = (t: Timing): number => GATE_KNOWN_SECONDS * t.secondMs;
export const gateAskMs = (t: Timing): number => GATE_ASK_SECONDS * t.secondMs;
export const gateWaitMs = (t: Timing): number => GATE_WAIT_SECONDS * t.secondMs;
export const gateStopMs = (t: Timing): number => GATE_STOP_SECONDS * t.secondMs;
export const gateLeftMs = (t: Timing): number => GATE_LEFT_SECONDS * t.secondMs;

/** Whether stated reset `resetAt` counts: after both the failure and now, and at most 32 days ahead. */
export function acceptReset(resetAt: EpochMs, failedAt: EpochMs, now: EpochMs): boolean {
	return Number.isFinite(resetAt) && resetAt > failedAt && resetAt > now && resetAt <= now + RESET_AHEAD_MS;
}

/** What a failure report carries besides the session. */
export type ReportInput = {
	readonly conversation: ConversationKey;
	readonly task: number;
	readonly first: number;
	readonly byPerson: boolean;
	readonly provider: ProviderId;
	readonly model: ModelId;
	readonly failedAt: EpochMs;
	readonly resetAt?: EpochMs;
	readonly verdict?: "limit" | "overload" | "trouble";
};

/** What a paused row's failure was: a limit, an overload, or which kind of trouble. */
export type PausedKind = "limit" | "overload" | "connection" | "server";

/** The stored kind of a report's verdict and trouble cause. */
export function kindOfReport(verdict: "limit" | "overload" | "trouble", cause?: "connection" | "server"): PausedKind {
	if (verdict !== "trouble") return verdict;
	return cause === "server" ? "server" : "connection";
}

/** Whether a stored kind is a server error or dropped connection. */
export function isTroubleKind(kind: PausedKind): boolean {
	return kind === "connection" || kind === "server";
}

/** The trouble cause of a stored kind, if it is one. */
export function causeOfKind(kind: PausedKind): "connection" | "server" | undefined {
	return kind === "connection" || kind === "server" ? kind : undefined;
}

/** The row a report makes, taking over the count a previous row of the same conversation had. */
export function onReport(
	prev: PausedRow | undefined,
	report: ReportInput,
	now: EpochMs,
	session: SessionId,
	t: Timing,
): PausedRow {
	let attempts = prev?.attempts ?? 0;
	const anchor = prev === undefined ? 0 : prev.resetAt === 0 ? Math.max(prev.failedAt, prev.sendAt) : prev.failedAt;
	if (prev !== undefined && ((report.byPerson && report.first !== prev.first) || now - anchor > resetAgeMs(t))) {
		attempts = 0;
	}
	const failedAt = epochOf(Math.min(report.failedAt, now));
	const trouble = report.verdict === "trouble";
	const resetAt =
		!trouble && report.resetAt !== undefined && acceptReset(report.resetAt, failedAt, now)
			? report.resetAt
			: epochOf(0);
	const sendAt =
		resetAt !== 0
			? epochPlus(resetAt, marginMs(t))
			: epochPlus(now, trouble ? troubleMs(attempts, t) : fixedMs(attempts, t));
	return {
		session,
		conversation: report.conversation,
		task: report.task,
		first: report.first,
		provider: report.provider,
		model: report.model,
		failedAt,
		resetAt,
		sendAt,
		nextAt: now,
		seenClosed: false,
		attempts,
		throws: 0,
		state: attempts >= MAX_ATTEMPTS ? "blocked" : "waiting",
	};
}

/**
 * A waiting row of the same lane moved by a new failure in it: its send time is at least the new row's, and its
 * next look follows. `undefined` when it needs no change.
 */
export function movedInLane(row: PausedRow, newSendAt: EpochMs, now: EpochMs, t: Timing): PausedRow | undefined {
	if (row.state !== "waiting" || row.sendAt >= newSendAt) return undefined;
	const nextAt = epochOf(Math.max(row.nextAt, Math.min(newSendAt, now + lookMs(t))));
	return { ...row, sendAt: newSendAt, nextAt };
}

/** What a usage endpoint answered: open, closed (with its reset if known), unknown, or no endpoint at all. */
export type Reading =
	| { readonly kind: "open" }
	| { readonly kind: "closed"; readonly resetAt?: EpochMs }
	| { readonly kind: "unknown" }
	| { readonly kind: "none" };

/** The next state of a row at its `nextAt`, and whether it should send now. */
export function onReading(
	row: PausedRow,
	reading: Reading,
	now: EpochMs,
	t: Timing,
): { readonly row: PausedRow; readonly send: boolean } {
	if (row.state !== "waiting") return { row, send: false };
	if (reading.kind === "none") {
		if (now >= row.sendAt) return { row, send: true };
		return { row: { ...row, nextAt: row.sendAt }, send: false };
	}
	if (reading.kind === "closed") {
		const resetAt = reading.resetAt;
		// A window whose reset has passed counts as open.
		if (resetAt !== undefined && resetAt <= now && resetAt > 0) return onReading(row, { kind: "open" }, now, t);
		if (resetAt !== undefined && acceptReset(resetAt, row.failedAt, now)) {
			const sendAt = epochPlus(resetAt, marginMs(t));
			return {
				row: {
					...row,
					resetAt,
					sendAt,
					nextAt: epochOf(Math.min(sendAt, now + lookMs(t))),
					seenClosed: true,
				},
				send: false,
			};
		}
		// The error text stated a reset still ahead: keep it, look hourly and count no attempt.
		if (row.resetAt !== 0 && row.resetAt > now) {
			return {
				row: {
					...row,
					seenClosed: true,
					nextAt: epochOf(Math.min(row.sendAt, now + lookMs(t))),
				},
				send: false,
			};
		}
		const attempts = row.attempts + 1;
		if (attempts >= MAX_ATTEMPTS)
			return {
				row: { ...row, resetAt: epochOf(0), attempts, state: "blocked", nextAt: epochOf(0) },
				send: false,
			};
		return {
			row: { ...row, resetAt: epochOf(0), attempts, nextAt: epochPlus(now, recheckMs(t)) },
			send: false,
		};
	}
	if (reading.kind === "open" && row.seenClosed) return { row, send: true };
	// Open or unknown.
	if (now < row.sendAt)
		return { row: { ...row, nextAt: epochOf(Math.min(row.sendAt, now + lookMs(t))) }, send: false };
	return { row, send: true };
}

/** The row after `go` threw: tried again, spaced out by consecutive throws, without counting another attempt. */
export function retriedRow(row: PausedRow, now: EpochMs, t: Timing): PausedRow {
	const throws = row.throws + 1;
	return { ...row, throws, nextAt: epochPlus(now, retryDelayMs(throws, t)) };
}

/** The row after a go never reached the worker (unreachable or not ready): the attempt is given back, the next try
 * is spaced like a throw, and after enough consecutive tries the row is marked blocked so a person sees it. */
export function gaveBackRow(row: PausedRow, now: EpochMs, t: Timing): PausedRow {
	const next = retriedRow(row, now, t);
	if (next.throws >= UNREACHED_LIMIT) return { ...next, state: "blocked", nextAt: epochOf(0) };
	return next;
}

/** Oldest failure first in a lane; ties by session then conversation. */
export function oldestFirst(a: PausedRow, b: PausedRow): number {
	if (a.failedAt !== b.failedAt) return a.failedAt - b.failedAt;
	if (a.session !== b.session) return a.session < b.session ? -1 : 1;
	return a.conversation < b.conversation ? -1 : a.conversation > b.conversation ? 1 : 0;
}

/** Whether two rows share one provider and model. */
export function sameLane(
	a: { readonly provider: string; readonly model: string },
	b: { readonly provider: string; readonly model: string },
): boolean {
	return a.provider === b.provider && a.model === b.model;
}

/** A sent row kept its 24 hours: time to remove it. */
export function keptOut(row: PausedRow, now: EpochMs): boolean {
	return row.state === "sent" && row.nextAt <= now;
}

/** The next time the timer should look: the earliest of the rows' next looks, at most the cap ahead. */
export function nextLook(rows: readonly PausedRow[], now: EpochMs, t: Timing): number {
	let earliest = Number.POSITIVE_INFINITY;
	for (const row of rows) {
		if (row.state === "waiting" || row.state === "sending" || row.state === "sent")
			earliest = Math.min(earliest, row.nextAt);
	}
	return Number.isFinite(earliest) ? Math.min(earliest, now + timerCapMs(t)) : Number.POSITIVE_INFINITY;
}

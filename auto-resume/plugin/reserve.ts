// Pure: the reserve rule (whether a session waits for a provider's 5-hour window to open again, keeping the last part
// of it for marked places), and the shapes the plugin's own two documents keep.

import {
	arr,
	EpochMs,
	epochPlus,
	int,
	map,
	NO_TIME,
	num,
	obj,
	type Static,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { parseTimeValue } from "./classify.ts";
import {
	MAX_RESERVE_PERCENT,
	marginMs,
	RESERVE_READS_PER_HOUR,
	reserveAheadMs,
	reserveBelowMs,
	reserveFailedMs,
	reserveHourMs,
	reserveOverMs,
	type Timing,
} from "./rules.ts";
import type { UsageWindow } from "./usage.ts";

/** The 5-hour window's key in a reserve's keep map; a weekly reserve is one more key, with no new version. */
export const FIVE_HOUR = "fiveHour" as const;

/**
 * The `reserve` document: the percent kept per window (0 by default), the marked places (workspace ids; the server
 * accepts any, and version 1's page marks places only), and each session's Resume-now pass (`NO_TIME`: none).
 */
export const ReserveValue = obj({
	keep: map(int()),
	places: arr(WorkspaceId),
	passes: map(EpochMs),
});
export type ReserveValue = Static<typeof ReserveValue>;

/**
 * One provider's last good 5-hour reading, as `reserve-readings` keeps it: the percent used, when its window resets
 * (`NO_TIME`: no usable reset, so it never holds), and when it was read. A failed read changes nothing here.
 */
export const ReserveReading = obj({ percent: num(), resetAt: EpochMs, readAt: EpochMs });
export type ReserveReading = Static<typeof ReserveReading>;

/** The `reserve-readings` document: each provider's last good 5-hour reading, by provider id. */
export const ReserveReadings = map(ReserveReading);
export type ReserveReadings = Static<typeof ReserveReadings>;

/** What the reserve rule reads of the setting: the switch, the percent kept for the 5-hour window, and the marked
 * places. */
export type ReserveRule = {
	readonly on: boolean;
	readonly keep: number;
	readonly places: readonly WorkspaceId[];
};

/** A stored reserve percentage clamped to the wire's bounds (0..90), rounded; 0 for anything unusable. */
export function clampPercent(value: number | undefined): number {
	if (typeof value !== "number" || !Number.isFinite(value)) return 0;
	return Math.min(MAX_RESERVE_PERCENT, Math.max(0, Math.round(value)));
}

/** The percentage used at which unmarked sessions wait: `100 - N`. */
export function reserveLine(keep: number): number {
	return 100 - clampPercent(keep);
}

/**
 * A session's place path from the answers `Gives` gave the server for its session: the session itself, then every
 * workspace above it (`undefined` when the answers name no such place, so the session is unknown).
 */
export function pathOf(
	answers: Readonly<Record<string, { readonly above?: readonly WorkspaceId[] }>>,
	session: WorkspaceId,
): WorkspaceId[] | undefined {
	if (!Object.hasOwn(answers, session)) return undefined;
	return [session, ...(answers[session]?.above ?? [])];
}

/**
 * Whether a session at `path` (itself, then the places above it) may be held at all: the switch is on, the reserve is
 * above 0, at least one place is marked, and neither the session nor a place above it is marked. Anything unknown is
 * false: a session that cannot be placed is never held.
 */
export function activeFor(rule: ReserveRule, path: readonly WorkspaceId[] | undefined): boolean {
	if (path === undefined || path.length === 0) return false;
	if (!rule.on) return false;
	if (clampPercent(rule.keep) <= 0) return false;
	if (rule.places.length === 0) return false;
	return !path.some((id) => rule.places.includes(id));
}

/**
 * When `reading` alone holds a session, keeping `keep` percent: the window's reset plus the margin. `undefined` when
 * the reading does not hold it: no reading, below the line (`100 - N`), a reset that has passed or is none, or a reset
 * further ahead than 5 h 15 min.
 */
export function heldUntil(
	reading: ReserveReading | undefined,
	keep: number,
	now: EpochMs,
	t: Timing,
): EpochMs | undefined {
	const percent = clampPercent(keep);
	if (percent <= 0 || reading === undefined) return undefined;
	if (!Number.isFinite(reading.percent) || reading.percent < 100 - percent) return undefined;
	const resetAt = reading.resetAt;
	if (!Number.isFinite(resetAt) || resetAt === NO_TIME || resetAt <= now) return undefined;
	if (resetAt - now > reserveAheadMs(t)) return undefined;
	return epochPlus(resetAt, marginMs(t));
}

/** What the reserve rule reads of one session: the rule, its place path, its Resume-now pass and its provider's last
 * good 5-hour reading. */
export type ReserveLook = {
	readonly rule: ReserveRule;
	readonly path: readonly WorkspaceId[] | undefined;
	readonly pass: EpochMs;
	readonly reading: ReserveReading | undefined;
};

/** When a session is held, from all four lines of the rule: the hold's end (the reading's reset plus the margin), or
 * `undefined` when it may go. Unknown and failing readings mean go. */
export function holdUntil(look: ReserveLook, now: EpochMs, t: Timing): EpochMs | undefined {
	if (!activeFor(look.rule, look.path)) return undefined;
	if (look.pass > now) return undefined;
	return heldUntil(look.reading, look.rule.keep, now, t);
}

/** A provider's 5-hour window as the reserve reads it. */
export type FiveHour = { readonly percent: number; readonly resetAt: EpochMs };

function usablePercent(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

/**
 * The 5-hour window's reading from a provider's windows: the window marked `span: "fiveHour"` with a usable percent
 * (a window marked blocked counts as spent, 100%, even without one). The highest percent wins when there are several.
 * `undefined` when no 5-hour window carries a usable reading; a failed read changes nothing.
 */
export function fiveHourReading(windows: readonly UsageWindow[]): FiveHour | undefined {
	let best: FiveHour | undefined;
	for (const window of windows) {
		if (typeof window !== "object" || window === null) continue;
		if (window.span !== FIVE_HOUR) continue;
		const percent = usablePercent(window.percent);
		const blocked = window.blocked === true;
		if (percent === undefined && !blocked) continue;
		const used = blocked ? Math.max(percent ?? 0, 100) : (percent as number);
		const resetAt = parseTimeValue(window.reset) ?? NO_TIME;
		if (best === undefined || used > best.percent || (used === best.percent && resetAt > best.resetAt))
			best = { percent: used, resetAt };
	}
	return best;
}

/** What the reserve knows of a provider's reads: when the last attempt was (`NO_TIME`: never), whether it failed (it
 * gave no usable 5-hour reading), and the last good reading's percent. */
export type ReadState = {
	readonly lastAt: EpochMs;
	readonly failed: boolean;
	readonly percent: number | undefined;
};

/** How long after an attempt a read is next due: 10 minutes after a failure, else 3 minutes while the last good
 * reading is below the line and 10 minutes at or over it; none yet read is due at once. */
export function readIntervalMs(state: ReadState, keep: number, t: Timing): number {
	if (state.failed) return reserveFailedMs(t);
	if (state.percent === undefined) return 0;
	return state.percent >= reserveLine(keep) ? reserveOverMs(t) : reserveBelowMs(t);
}

/**
 * Whether a provider's read is due now: the reserve is above 0, the interval since the last attempt has passed, and
 * fewer than 20 reads were started in the last hour (`attempts`: their start times).
 */
export function readDue(
	state: ReadState,
	keep: number,
	attempts: readonly EpochMs[],
	now: EpochMs,
	t: Timing,
): boolean {
	if (clampPercent(keep) <= 0) return false;
	const interval = readIntervalMs(state, keep, t);
	if (state.lastAt !== NO_TIME && now - state.lastAt < interval) return false;
	const hour = reserveHourMs(t);
	let recent = 0;
	for (const at of attempts) if (at > now - hour && at <= now) recent++;
	return recent < RESERVE_READS_PER_HOUR;
}

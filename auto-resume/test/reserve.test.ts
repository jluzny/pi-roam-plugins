// Pure: the reserve rule (a session held when the 5-hour reading is at or over the line and its reset is near), the
// read cadence, the 5-hour window of each of the three providers, and a failed read after a good one.

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { type EpochMs, epochOf, epochPlus, NO_TIME, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import {
	activeFor,
	clampPercent,
	fiveHourReading,
	heldUntil,
	holdUntil,
	pathOf,
	type ReadState,
	readDue,
	readIntervalMs,
	reserveLine,
} from "../plugin/reserve.ts";
import { DEFAULT_TIMING, marginMs } from "../plugin/rules.ts";
import {
	type FetchLike,
	readClaudeUsageSnapshot,
	readCodexUsageSnapshot,
	readOpenCodeGoUsageSnapshot,
	type UsageWindow,
} from "../plugin/usage.ts";

const NOW = epochOf(Date.parse("2026-01-01T12:00:00Z"));
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const plus = (ms: number): EpochMs => epochOf(NOW + ms);
const T = DEFAULT_TIMING;

const SESSION = "session-1" as WorkspaceId;
const HOME = "home-1" as WorkspaceId;
const PLACE = "place-1" as WorkspaceId;
const PI = "pi-1" as WorkspaceId;

const rule = (over: Partial<{ on: boolean; keep: number; places: readonly WorkspaceId[] }> = {}) => ({
	on: true,
	keep: 20,
	places: [PLACE] as readonly WorkspaceId[],
	...over,
});

describe("the reserve percentage", () => {
	it("clamps stored values to 0..90, rounding, and 0 for unusable ones", () => {
		assert.equal(clampPercent(20), 20);
		assert.equal(clampPercent(0), 0);
		assert.equal(clampPercent(90), 90);
		assert.equal(clampPercent(120), 90);
		assert.equal(clampPercent(-5), 0);
		assert.equal(clampPercent(Number.NaN), 0);
		assert.equal(clampPercent(Number.POSITIVE_INFINITY), 0);
		assert.equal(clampPercent(undefined), 0);
		assert.equal(clampPercent(20.6), 21);
		assert.equal(reserveLine(20), 80);
		assert.equal(reserveLine(150), 10, "a stored 150% is clamped to 90% first");
		assert.equal(reserveLine(-1), 100);
	});
});

describe("who may be held (rules 1 and 2)", () => {
	const path = [SESSION, HOME, PI];

	it("holds an unmarked session when the switch is on, the reserve above 0 and a place marked", () => {
		assert.equal(activeFor(rule(), path), true);
		assert.equal(activeFor(rule({ keep: 1 }), path), true);
		assert.equal(activeFor(rule({ keep: 90 }), path), true);
		assert.equal(activeFor(rule({ keep: 120 }), path), true, "stored 120 clamps to 90, still above 0");
	});

	it("never holds with the switch off, the reserve 0, or no place marked", () => {
		assert.equal(activeFor(rule({ on: false }), path), false);
		assert.equal(activeFor(rule({ keep: 0 }), path), false);
		assert.equal(activeFor(rule({ keep: -10 }), path), false);
		assert.equal(activeFor(rule({ places: [] }), path), false);
	});

	it("never holds a session marked itself, or below a marked place", () => {
		assert.equal(activeFor(rule({ places: [SESSION] }), path), false);
		assert.equal(activeFor(rule({ places: [HOME] }), path), false);
		assert.equal(activeFor(rule({ places: [PI] }), path), false);
		assert.equal(activeFor({ ...rule(), places: [PLACE, HOME] }, path), false);
	});

	it("takes the path from the Gives answer: the session, then every place above it", () => {
		assert.deepEqual(pathOf({ [SESSION]: { above: [HOME, PI] } }, SESSION), [SESSION, HOME, PI]);
		assert.deepEqual(pathOf({ [SESSION]: {} }, SESSION), [SESSION]);
		assert.equal(pathOf({}, SESSION), undefined, "unknown session");
		assert.equal(pathOf({ [HOME]: { above: [PI] } }, SESSION), undefined, "an inherited name is no row");
		assert.equal(activeFor(rule(), undefined), false);
		assert.equal(activeFor(rule(), []), false);
	});
});

describe("the hold (rules 3 and 4)", () => {
	const reset = plus(2 * HOUR);
	const reading = { percent: 85, resetAt: reset, readAt: NOW };
	const look = (over: Partial<Parameters<typeof holdUntil>[0]> = {}) => ({
		rule: rule(),
		path: [SESSION, HOME, PI],
		pass: NO_TIME,
		reading,
		...over,
	});

	it("holds at or over 100 - N, not below: 79/80/100%", () => {
		assert.equal(heldUntil({ ...reading, percent: 79 }, 20, NOW, T), undefined);
		assert.equal(heldUntil({ ...reading, percent: 79.9 }, 20, NOW, T), undefined);
		assert.equal(heldUntil({ ...reading, percent: 80 }, 20, NOW, T), epochPlus(reset, marginMs(T)));
		assert.equal(heldUntil({ ...reading, percent: 100 }, 20, NOW, T), epochPlus(reset, marginMs(T)));
		assert.equal(heldUntil({ ...reading, percent: 120 }, 20, NOW, T), epochPlus(reset, marginMs(T)));
		assert.equal(heldUntil({ ...reading, percent: 80 }, 0, NOW, T), undefined, "0% holds nothing");
		assert.equal(heldUntil({ ...reading, percent: 95 }, 5, NOW, T), epochPlus(reset, marginMs(T)));
		assert.equal(heldUntil({ ...reading, percent: 94.9 }, 5, NOW, T), undefined);
		assert.equal(heldUntil({ ...reading, percent: 10 }, 90, NOW, T), epochPlus(reset, marginMs(T)));
		assert.equal(heldUntil({ ...reading, percent: 9.9 }, 90, NOW, T), undefined);
	});

	it("ends the hold at the reset plus the 30 s margin", () => {
		const end = heldUntil(reading, 20, NOW, T);
		assert.ok(end !== undefined);
		assert.equal(end - reset, 30_000);
	});

	it("does not hold when the reset has passed or is no reset", () => {
		assert.equal(heldUntil({ ...reading, resetAt: NOW }, 20, NOW, T), undefined, "reset now is passed");
		assert.equal(heldUntil({ ...reading, resetAt: plus(-1) }, 20, NOW, T), undefined);
		assert.equal(heldUntil({ ...reading, resetAt: NO_TIME }, 20, NOW, T), undefined, "no reset");
	});

	it("does not hold a reset more than 5 h 15 min ahead", () => {
		assert.notEqual(heldUntil({ ...reading, resetAt: plus(5 * HOUR + 15 * MINUTE) }, 20, NOW, T), undefined);
		assert.equal(heldUntil({ ...reading, resetAt: plus(5 * HOUR + 15 * MINUTE + 1) }, 20, NOW, T), undefined);
		assert.equal(heldUntil({ ...reading, resetAt: plus(5 * HOUR + 16 * MINUTE) }, 20, NOW, T), undefined);
	});

	it("never holds without a good reading, or with an unusable percent", () => {
		assert.equal(heldUntil(undefined, 20, NOW, T), undefined);
		assert.equal(heldUntil({ ...reading, percent: Number.NaN }, 20, NOW, T), undefined);
	});

	it("a Resume-now pass holds nothing while in force, and past its end it does again", () => {
		assert.equal(holdUntil(look({ pass: NOW }), NOW, T), epochPlus(reset, marginMs(T)), "pass now is not in force");
		assert.equal(holdUntil(look({ pass: plus(1) }), NOW, T), undefined);
		assert.equal(holdUntil(look({ pass: reset }), NOW, T), undefined);
		assert.equal(holdUntil(look({ pass: plus(-1) }), NOW, T), epochPlus(reset, marginMs(T)), "ended pass");
	});

	it("needs rules 1 and 2 too", () => {
		assert.equal(holdUntil(look({ rule: rule({ places: [HOME] }) }), NOW, T), undefined);
		assert.equal(holdUntil(look({ rule: rule({ on: false }) }), NOW, T), undefined);
		assert.equal(holdUntil(look({ path: undefined }), NOW, T), undefined);
	});
});

describe("the 5-hour reading from windows", () => {
	it("reads only the window marked fiveHour, the highest percent winning", () => {
		assert.deepEqual(
			fiveHourReading([
				{ percent: 99, reset: plus(HOUR), label: "weekly" },
				{ percent: 85, reset: plus(HOUR), span: "fiveHour" },
				{ percent: 40, reset: plus(HOUR), span: "fiveHour" },
			]),
			{ percent: 85, resetAt: plus(HOUR) },
		);
	});

	it("counts a blocked 5-hour window as spent (100%) even without a percent", () => {
		assert.deepEqual(fiveHourReading([{ blocked: true, span: "fiveHour", reset: plus(HOUR) }]), {
			percent: 100,
			resetAt: plus(HOUR),
		});
		assert.deepEqual(fiveHourReading([{ blocked: true, percent: 30, span: "fiveHour" }]), {
			percent: 100,
			resetAt: NO_TIME,
		});
	});

	it("gives none for a window without a usable percent or without the fiveHour span", () => {
		assert.equal(fiveHourReading([]), undefined);
		assert.equal(fiveHourReading([{ percent: 85, reset: plus(HOUR) }]), undefined);
		assert.equal(fiveHourReading([{ percent: null, span: "fiveHour" }]), undefined);
		assert.equal(fiveHourReading([{ percent: "high", span: "fiveHour" }]), undefined);
		assert.equal(fiveHourReading([{ percent: Number.NaN, span: "fiveHour" }]), undefined);
	});

	it("parses ISO strings and epoch seconds, and keeps NO_TIME for no reset", () => {
		assert.equal(fiveHourReading([{ percent: 50, span: "fiveHour" }])?.resetAt, NO_TIME);
		const iso = new Date(plus(HOUR)).toISOString();
		assert.equal(fiveHourReading([{ percent: 50, span: "fiveHour", reset: iso }])?.resetAt, plus(HOUR));
		const seconds = Math.floor(plus(2 * HOUR) / 1000);
		assert.equal(fiveHourReading([{ percent: 50, span: "fiveHour", reset: seconds }])?.resetAt, plus(2 * HOUR));
	});
});

describe("the read cadence", () => {
	const below: ReadState = { lastAt: NOW, failed: false, percent: 50 };
	const over: ReadState = { lastAt: NOW, failed: false, percent: 85 };
	const failed: ReadState = { lastAt: NOW, failed: true, percent: 85 };
	const none: ReadState = { lastAt: NO_TIME, failed: false, percent: undefined };

	it("is 3 min below the line, 10 min at or over it, 10 min after a failure, 0 with no reading", () => {
		assert.equal(readIntervalMs(below, 20, T), 3 * MINUTE);
		assert.equal(readIntervalMs({ ...below, percent: 79.9 }, 20, T), 3 * MINUTE);
		assert.equal(readIntervalMs(over, 20, T), 10 * MINUTE);
		assert.equal(readIntervalMs({ ...over, percent: 80 }, 20, T), 10 * MINUTE);
		assert.equal(readIntervalMs(failed, 20, T), 10 * MINUTE);
		assert.equal(readIntervalMs(none, 20, T), 0);
	});

	it("is due at the interval, not a moment before", () => {
		assert.equal(readDue(none, 20, [], NOW, T), true);
		assert.equal(readDue({ ...below, lastAt: plus(-3 * MINUTE + 1) }, 20, [], NOW, T), false);
		assert.equal(readDue({ ...below, lastAt: plus(-3 * MINUTE) }, 20, [], NOW, T), true);
		assert.equal(readDue({ ...over, lastAt: plus(-3 * MINUTE) }, 20, [], NOW, T), false);
		assert.equal(readDue({ ...over, lastAt: plus(-10 * MINUTE) }, 20, [], NOW, T), true);
		assert.equal(readDue({ ...failed, lastAt: plus(-5 * MINUTE) }, 20, [], NOW, T), false);
		assert.equal(readDue({ ...failed, lastAt: plus(-10 * MINUTE) }, 20, [], NOW, T), true);
	});

	it("is never due at 0% or with the switch's reserve off", () => {
		assert.equal(readDue(none, 0, [], NOW, T), false);
		assert.equal(readDue(none, -5, [], NOW, T), false);
	});

	it("allows at most 20 reads per provider in an hour, the oldest aging out", () => {
		const times = Array.from({ length: 20 }, (_, i) => plus(-i * MINUTE));
		const due: ReadState = { lastAt: plus(-10 * MINUTE), failed: false, percent: 85 };
		assert.equal(readDue(due, 20, times, NOW, T), false);
		assert.equal(readDue(due, 20, repeated(19), NOW, T), true);
		// 19 reads in the hour and one exactly an hour old: the old one no longer counts.
		assert.equal(readDue(due, 20, [...repeated(19), plus(-HOUR)], NOW, T), true);
		assert.equal(readDue(due, 20, [...repeated(19), plus(-HOUR + 1)], NOW, T), false);
	});

	it("a failed read after a good one leaves the good reading holding until its reset", () => {
		const reset = plus(HOUR);
		const good = { percent: 90, resetAt: reset, readAt: NOW };
		const afterFailure: ReadState = { lastAt: plus(11 * MINUTE), failed: true, percent: good.percent };
		assert.equal(readIntervalMs(afterFailure, 20, T), 10 * MINUTE);
		// The good reading still holds on the way to its reset, and its hold ends at reset + margin.
		assert.equal(heldUntil(good, 20, plus(11 * MINUTE), T), epochPlus(reset, marginMs(T)));
		assert.equal(heldUntil(good, 20, plus(HOUR + 1), T), undefined, "and never past the reset");
	});

	function repeated(count: number): EpochMs[] {
		return Array.from({ length: count }, (_, i) => plus(-i * MINUTE));
	}
});

describe("the 5-hour span of the three providers", () => {
	const json = (body: unknown): Response =>
		new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
	const fetchOf =
		(body: unknown): FetchLike =>
		async () =>
			json(body);
	const windowsOf = (usage: { readonly kind: string; readonly windows?: readonly UsageWindow[] }) =>
		usage.kind === "windows"
			? (usage as { readonly windows: readonly UsageWindow[] }).windows.map((window) => ({
					span: window.span,
					percent: window.percent,
					label: window.label,
				}))
			: [];

	it("Claude: an unscoped five_hour or session limit is the 5-hour window, never a model's or weekly one", async () => {
		const reset = new Date(plus(2 * HOUR)).toISOString();
		const found = await readClaudeUsageSnapshot({
			access: "token",
			now: NOW,
			fetch: fetchOf({
				limits: [
					{ kind: "session", percent: 40, resets_at: reset, scope: null },
					{ kind: "five_hour", percent: 50, resets_at: reset, scope: { model: { display_name: "Opus" } } },
					{ kind: "weekly_all", percent: 60, resets_at: reset, scope: null },
				],
			}),
		});
		assert.deepEqual(
			windowsOf(found).map((window) => window.span),
			["fiveHour", undefined, undefined],
		);

		const legacy = await readClaudeUsageSnapshot({
			access: "token",
			now: NOW,
			fetch: fetchOf({
				five_hour: { utilization: 30, resets_at: reset },
				seven_day: { utilization: 70, resets_at: reset },
			}),
		});
		assert.deepEqual(
			windowsOf(legacy).map((window) => window.span),
			["fiveHour", undefined],
		);
	});

	it("Codex: the window whose length is about 5 hours, else the primary window", async () => {
		const claim = `h.${Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "acct" } })).toString("base64url")}.s`;
		const reset = Math.floor(plus(2 * HOUR) / 1000);
		const snapshot = (primary: unknown, secondary: unknown) =>
			readCodexUsageSnapshot({
				access: claim,
				now: NOW,
				fetch: fetchOf({ rate_limit: { primary_window: primary, secondary_window: secondary } }),
			});

		const byLength = await snapshot(
			{ used_percent: 30, reset_at: reset, limit_window_seconds: 18_000 },
			{ used_percent: 70, reset_at: reset, limit_window_seconds: 604_800 },
		);
		assert.deepEqual(
			windowsOf(byLength).map((window) => window.span),
			["fiveHour", undefined],
		);

		const swapped = await snapshot(
			{ used_percent: 30, reset_at: reset, limit_window_seconds: 604_800 },
			{ used_percent: 70, reset_at: reset, limit_window_seconds: 17_000 },
		);
		assert.deepEqual(
			windowsOf(swapped).map((window) => window.span),
			[undefined, "fiveHour"],
		);

		const unstated = await snapshot({ used_percent: 30, reset_at: reset }, { used_percent: 70, reset_at: reset });
		assert.deepEqual(
			windowsOf(unstated).map((window) => window.span),
			["fiveHour", undefined],
		);
	});

	it("OpenCode Go: rolling is the 5-hour window, weekly and monthly are not", async () => {
		const reset = new Date(plus(2 * HOUR)).toISOString();
		const found = await readOpenCodeGoUsageSnapshot({
			apiKey: "key",
			now: NOW,
			fetch: fetchOf({
				usage: {
					rolling: { percent: 30, resetsAt: reset },
					weekly: { percent: 60, resetsAt: reset },
					monthly: { percent: 10, resetsAt: reset },
				},
			}),
		});
		assert.deepEqual(
			windowsOf(found).map((window) => window.span),
			["fiveHour", undefined, undefined],
		);
	});
});

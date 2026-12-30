// Pure: the next step for a paused row, attempts and lanes.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { type EpochMs, epochOf } from "@earendil-works/pi-roam/v1";
import type { PausedRow } from "../plugin/contract.ts";
import {
	fixedMs,
	gaveBackRow,
	laneMs,
	MAX_ATTEMPTS,
	movedInLane,
	nextLook,
	oldestFirst,
	onReading,
	onReport,
	type Reading,
	retriedRow,
	retryMs,
	type Timing,
	timingFromEnv,
} from "../plugin/rules.ts";

const T: Timing = { minuteMs: 60_000, secondMs: 1_000 };
const NOW = epochOf(1_800_000_000_000);
const MIN = 60_000;
const SEC = 1_000;
const at = (ms: number): EpochMs => epochOf(ms as number);

const base = (over: Record<string, unknown> = {}): PausedRow =>
	({
		session: "s1",
		conversation: "1",
		task: 10,
		first: 3,
		provider: "p",
		model: "m",
		failedAt: NOW,
		resetAt: at(0),
		sendAt: at(NOW + 5 * MIN),
		nextAt: NOW,
		seenClosed: false,
		attempts: 0,
		throws: 0,
		state: "waiting",
		...over,
	}) as unknown as PausedRow;

describe("a report", () => {
	const report = (over: Record<string, unknown> = {}) => ({
		conversation: "1" as never,
		task: 11,
		first: 3,
		byPerson: false,
		provider: "p" as never,
		model: "m" as never,
		failedAt: NOW,
		...over,
	});

	it("waits the fixed interval by attempt, 5, 15, 30 then 60 minutes", () => {
		assert.equal(fixedMs(0, T), 5 * MIN);
		assert.equal(fixedMs(1, T), 15 * MIN);
		assert.equal(fixedMs(2, T), 30 * MIN);
		assert.equal(fixedMs(3, T), 60 * MIN);
		assert.equal(fixedMs(9, T), 60 * MIN);
		const fresh = onReport(undefined, report() as never, NOW, "s1" as never, T);
		assert.deepEqual(
			[fresh.sendAt, fresh.attempts, fresh.nextAt, fresh.seenClosed, fresh.state],
			[at(NOW + 5 * MIN), 0, NOW, false, "waiting"],
		);
		for (const [attempts, wait] of [
			[1, 15],
			[2, 30],
			[3, 60],
		] as const) {
			const prev = base({ attempts, failedAt: at(NOW - 10 * MIN) });
			const next = onReport(prev, report({ failedAt: at(NOW - 10 * MIN) }) as never, NOW, "s1" as never, T);
			assert.equal(next.sendAt, at(NOW + wait * MIN));
			assert.equal(next.attempts, attempts);
		}
	});

	it("waits from the stated reset plus the margin", () => {
		const reset = at(NOW + 2 * 60 * MIN);
		const row = onReport(undefined, report({ resetAt: reset }) as never, NOW, "s1" as never, T);
		assert.equal(row.resetAt, reset);
		assert.equal(row.sendAt, at(reset + 30 * SEC));
	});

	it("keeps the count for the same first and for a person's message with the same first", () => {
		const prev = base({ attempts: 3, failedAt: at(NOW - 30 * MIN) });
		const same = onReport(prev, report({ byPerson: false, first: 3 }) as never, NOW, "s1" as never, T);
		assert.equal(same.attempts, 3);
		const personAgain = onReport(prev, report({ byPerson: true, first: 3 }) as never, NOW, "s1" as never, T);
		assert.equal(personAgain.attempts, 3);
		const personNew = onReport(prev, report({ byPerson: true, first: 9 }) as never, NOW, "s1" as never, T);
		assert.equal(personNew.attempts, 0);
		assert.equal(personNew.first, 9);
	});

	it("resets the count after a previous failure over four hours old", () => {
		const old = base({
			attempts: 5,
			failedAt: at(NOW - 4 * 60 * MIN - 1),
			sendAt: at(NOW - 4 * 60 * MIN - 1),
		});
		assert.equal(onReport(old, report() as never, NOW, "s1" as never, T).attempts, 0);
		const recent = base({
			attempts: 5,
			failedAt: at(NOW - 4 * 60 * MIN + 1),
			sendAt: at(NOW - 4 * 60 * MIN + 1),
		});
		assert.equal(onReport(recent, report() as never, NOW, "s1" as never, T).attempts, 5);
	});

	it("keeps the count when a queued row waits past four hours without a known reset", () => {
		for (const verdict of ["trouble", "overload", "limit"] as const) {
			const queued = base({
				attempts: 5,
				failedAt: at(NOW - 5 * 60 * MIN),
				sendAt: at(NOW + 60 * MIN),
				resetAt: at(0),
			});
			const next = onReport(queued, report({ verdict }) as never, NOW, "s1" as never, T);
			assert.equal(next.attempts, 5, verdict);
		}
	});

	it("keeps measuring a known reset from the failure, so a new window resumes", () => {
		const known = base({
			attempts: 5,
			failedAt: at(NOW - 5 * 60 * MIN),
			sendAt: at(NOW + 60 * MIN),
			resetAt: at(NOW + 60 * MIN),
		});
		assert.equal(onReport(known, report({ resetAt: known.resetAt }) as never, NOW, "s1" as never, T).attempts, 0);
	});

	it("stops at 8, and does not accept a reset before its failure or too far ahead", () => {
		const stopped = onReport(base({ attempts: MAX_ATTEMPTS }), report() as never, NOW, "s1" as never, T);
		assert.equal(stopped.state, "blocked");
		const early = onReport(
			undefined,
			report({ failedAt: at(NOW - MIN), resetAt: at(NOW - 30 * SEC) }) as never,
			NOW,
			"s1" as never,
			T,
		);
		assert.equal(early.resetAt, 0, "a reset before now");
		const beforeFailure = onReport(
			undefined,
			report({ failedAt: at(NOW + 0), resetAt: at(NOW + 1) }) as never,
			at(NOW + 5),
			"s1" as never,
			T,
		);
		assert.equal(beforeFailure.resetAt, 0, "a reset before its failure");
		const far = onReport(
			undefined,
			report({ resetAt: at(NOW + 40 * 24 * 60 * MIN) }) as never,
			NOW,
			"s1" as never,
			T,
		);
		assert.equal(far.resetAt, 0, "beyond 32 days");
	});
});

describe("a reading at nextAt", () => {
	const read = (row: PausedRow, reading: Reading, now = NOW): ReturnType<typeof onReading> =>
		onReading(row, reading, now, T);

	it("takes the reset a closed window gives, without counting an attempt", () => {
		const reset = at(NOW + 2 * 60 * MIN);
		const { row, send } = read(base(), { kind: "closed", resetAt: reset });
		assert.equal(send, false);
		assert.equal(row.resetAt, reset);
		assert.equal(row.sendAt, at(reset + 30 * SEC));
		assert.equal(row.seenClosed, true);
		assert.equal(row.attempts, 0);
		assert.equal(row.nextAt, at(NOW + 60 * MIN));
	});

	it("keeps a stated reset still ahead while closed unknown, looking hourly without an attempt", () => {
		const reset = at(NOW + 2 * 60 * MIN);
		const row = base({
			resetAt: reset,
			sendAt: at(reset + 30 * SEC),
			seenClosed: false,
			attempts: 2,
			nextAt: NOW,
		});
		const { row: next, send } = read(row, { kind: "closed" });
		assert.equal(send, false);
		assert.equal(next.resetAt, reset);
		assert.equal(next.attempts, 2);
		assert.equal(next.seenClosed, true);
		assert.equal(next.nextAt, at(NOW + 60 * MIN));
	});

	it("looks again in an hour and counts an attempt when closed with no reset", () => {
		const { row, send } = read(base(), { kind: "closed" });
		assert.equal(send, false);
		assert.equal(row.attempts, 1);
		assert.equal(row.nextAt, at(NOW + 60 * MIN));
		const stopped = read(base({ attempts: MAX_ATTEMPTS - 1 }), { kind: "closed" });
		assert.equal(stopped.row.state, "blocked");
		assert.equal(stopped.row.attempts, MAX_ATTEMPTS);
	});

	it("sends at once when the window opened early, before sendAt", () => {
		const row = base({ seenClosed: true, sendAt: at(NOW + 5 * 60 * MIN), nextAt: NOW });
		const { send } = read(row, { kind: "open" });
		assert.equal(send, true);
		// Not when it never saw the window closed: it waits its fixed interval.
		assert.equal(read(base({ sendAt: at(NOW + 5 * 60 * MIN) }), { kind: "open" }).send, false);
	});

	it("waits until sendAt for an open or unknown reading, then sends", () => {
		for (const reading of [{ kind: "open" }, { kind: "unknown" }] as const) {
			const before = read(base({ sendAt: at(NOW + 4 * MIN) }), reading);
			assert.equal(before.send, false);
			assert.equal(before.row.nextAt, at(NOW + 4 * MIN));
			const due = read(base({ sendAt: NOW }), reading);
			assert.equal(due.send, true);
		}
	});

	it("never treats an unknown reading as open: after a closed window it waits for its interval", () => {
		const row = base({ seenClosed: true, sendAt: at(NOW + 4 * MIN), nextAt: NOW });
		const before = read(row, { kind: "unknown" });
		assert.equal(before.send, false, "open would send at once; unknown keeps the interval");
		assert.equal(before.row.nextAt, at(NOW + 4 * MIN));
		assert.equal(before.row.attempts, 0);
		assert.equal(read(row, { kind: "open" }).send, true);
	});

	it("counts a closed window whose reset has passed as open", () => {
		const passed = { kind: "closed", resetAt: at(NOW - 1) } as const;
		assert.equal(read(base({ sendAt: at(NOW + 5 * MIN) }), passed).send, false);
		assert.equal(read(base({ seenClosed: true, sendAt: at(NOW + 5 * MIN) }), passed).send, true);
	});

	it("sends from sendAt on when the provider has no endpoint", () => {
		const before = read(base({ sendAt: at(NOW + 3 * MIN) }), { kind: "none" });
		assert.equal(before.send, false);
		assert.equal(before.row.nextAt, at(NOW + 3 * MIN));
		assert.equal(read(base({ sendAt: NOW }), { kind: "none" }).send, true);
	});
});

describe("sending, lanes and the timer", () => {
	it("gives back a not-ready attempt and spaces it 30 s to 10 min", () => {
		let row = base({ attempts: 2, throws: 0, failedAt: at(NOW - 1_000) });
		const waits: number[] = [];
		for (let i = 0; i < 7; i++) {
			row = gaveBackRow(row, NOW, T);
			waits.push((row.nextAt - NOW) / SEC);
		}
		assert.deepEqual(waits, [30, 60, 120, 240, 480, 600, 600]);
		assert.equal(row.attempts, 2, "the attempt was given back");
		assert.equal(row.state, "waiting");
	});

	it("keeps an 18-day-old row waiting and sendable after one unreached try", () => {
		const old = base({
			attempts: 0,
			throws: 0,
			failedAt: at(NOW - 18 * 24 * 60 * MIN),
			sendAt: at(NOW - 1),
			nextAt: NOW,
		});
		const after = gaveBackRow(old, NOW, T);
		assert.deepEqual([after.state, after.attempts, after.throws], ["waiting", 0, 1]);
		assert.equal(onReading(after, { kind: "open" }, after.nextAt, T).send, true);
	});

	it("blocks a worker never reachable after enough tries, and resets throws on a new failure", () => {
		let row = base({ attempts: 2, throws: 0 });
		let tries = 0;
		while (row.state !== "blocked" && tries < 400) {
			row = gaveBackRow(row, NOW, T);
			tries++;
		}
		assert.equal(row.state, "blocked");
		assert.ok(tries >= 140 && tries <= 160, `about 150 tries, got ${tries}`);
		assert.equal(row.throws, tries);
		assert.equal(row.attempts, 2);
		assert.equal(row.nextAt, 0);
		const fresh = onReport(
			row,
			{
				conversation: "1" as never,
				task: 11,
				first: 3,
				byPerson: false,
				provider: "p" as never,
				model: "m" as never,
				failedAt: NOW,
			} as never,
			NOW,
			"s1" as never,
			T,
		);
		assert.equal(fresh.throws, 0, "a new failure resets throws");
	});

	it("tries again soon without counting after a failed go", () => {
		const row = retriedRow(base({ attempts: 1, nextAt: at(NOW + 5 * MIN) }), NOW, T);
		assert.equal(row.attempts, 1);
		assert.equal(row.state, "waiting");
		assert.equal(row.nextAt, at(NOW + retryMs(T)));
	});

	it("spaces repeated throws out from 30 seconds to 10 minutes and keeps the row", () => {
		let row = base({ attempts: 1, throws: 0 });
		const waits: number[] = [];
		for (let i = 0; i < 7; i++) {
			row = retriedRow(row, NOW, T);
			waits.push((row.nextAt - NOW) / SEC);
		}
		assert.deepEqual(waits, [30, 60, 120, 240, 480, 600, 600]);
		assert.equal(row.attempts, 1);
		assert.equal(row.state, "waiting");
	});

	it("moves waiting rows of a lane to at least a new failure's sendAt", () => {
		const rows = [
			base({ sendAt: at(NOW + 5 * MIN), nextAt: NOW }),
			base({ sendAt: at(NOW + 30 * MIN), nextAt: at(NOW + 20 * MIN), conversation: "2" }),
			base({ sendAt: at(NOW + 5 * MIN), state: "sent", conversation: "3" }),
		];
		const newSendAt = at(NOW + 15 * MIN);
		const moved = movedInLane(rows[0]!, newSendAt, NOW, T);
		assert.equal(moved?.sendAt, newSendAt);
		assert.equal(moved?.nextAt, newSendAt, "the earlier of sendAt and the next look");
		assert.equal(movedInLane(rows[1]!, newSendAt, NOW, T), undefined, "already later");
		assert.equal(movedInLane(rows[2]!, newSendAt, NOW, T), undefined, "a sent row");
	});

	it("picks the oldest failure first and caps the next look", () => {
		const rows = [
			base({ failedAt: at(NOW - 10), conversation: "2" }),
			base({ failedAt: at(NOW - 20), conversation: "1" }),
			base({ state: "blocked", nextAt: NOW, conversation: "3" }),
		];
		assert.equal([...rows].sort(oldestFirst)[0]?.conversation, "1");
		assert.equal(nextLook([], NOW, T), Number.POSITIVE_INFINITY);
		assert.equal(nextLook([base({ nextAt: at(NOW + 5 * MIN) })], NOW, T), at(NOW + 60 * SEC));
		assert.equal(nextLook([base({ nextAt: at(NOW + 10_000) })], NOW, T), at(NOW + 10_000));
		assert.equal(nextLook([base({ state: "blocked", nextAt: NOW })], NOW, T), Number.POSITIVE_INFINITY);
		assert.equal(nextLook([base({ state: "sent", nextAt: at(NOW + 24 * 60 * MIN) })], NOW, T), at(NOW + 60 * SEC));
		assert.equal(nextLook([base({ state: "sending", nextAt: at(NOW + 24 * 60 * MIN) })], NOW, T), at(NOW + 60 * SEC));
	});

	it("scales minutes and seconds from the environment, ignoring bad values", () => {
		assert.deepEqual(timingFromEnv({ PI_AUTO_RESUME_MINUTE_MS: "5", PI_AUTO_RESUME_SECOND_MS: "2" }), {
			minuteMs: 5,
			secondMs: 2,
		});
		assert.deepEqual(timingFromEnv({ PI_AUTO_RESUME_MINUTE_MS: "0", PI_AUTO_RESUME_SECOND_MS: "no" }), {
			minuteMs: 60_000,
			secondMs: 1_000,
		});
	});
});

describe("a trouble report", () => {
	const report = (over: Record<string, unknown> = {}) => ({
		conversation: "1" as never,
		task: 11,
		first: 3,
		byPerson: false,
		provider: "p" as never,
		model: "m" as never,
		failedAt: NOW,
		verdict: "trouble" as const,
		...over,
	});

	it("waits 1, 5, 15, 30 then 60 minutes and stops at 8", () => {
		const fresh = onReport(undefined, report() as never, NOW, "s1" as never, T);
		assert.equal(fresh.sendAt, at(NOW + 1 * MIN));
		for (const [attempts, wait] of [
			[1, 5],
			[2, 15],
			[3, 30],
			[4, 60],
			[7, 60],
		] as const) {
			const prev = base({ attempts, failedAt: at(NOW - MIN) });
			const next = onReport(prev, report({ failedAt: at(NOW - MIN) }) as never, NOW, "s1" as never, T);
			assert.equal(next.sendAt, at(NOW + wait * MIN), `attempt ${attempts}`);
			assert.equal(next.attempts, attempts);
		}
		const blocked = onReport(base({ attempts: MAX_ATTEMPTS }), report() as never, NOW, "s1" as never, T);
		assert.equal(blocked.state, "blocked");
		// The waits of 8 automatic tries cover 1 + 5 + 15 + 30 + 60 + 60 + 60 + 60 minutes.
		assert.equal(
			[1, 5, 15, 30, 60, 60, 60, 60].reduce((a, b) => a + b, 0),
			291,
		);
	});

	it("ignores a reset time and keeps no usage window", () => {
		const reset = at(NOW + 4 * 60 * MIN);
		const row = onReport(undefined, report({ resetAt: reset }) as never, NOW, "s1" as never, T);
		assert.equal(row.resetAt, 0);
		assert.equal(row.sendAt, at(NOW + 1 * MIN));
	});

	it("keeps limits and overloads on 5, 15, 30 then 60 minutes", () => {
		for (const verdict of ["limit", "overload"] as const) {
			const fresh = onReport(undefined, report({ verdict }) as never, NOW, "s1" as never, T);
			assert.equal(fresh.sendAt, at(NOW + 5 * MIN), verdict);
		}
	});
});

describe("five sessions offline in one lane", () => {
	it("blocks all five after 40 tries in 48 hours", () => {
		const T: Timing = { minuteMs: 60_000, secondMs: 1_000 };
		const end = NOW + 48 * 60 * MIN;
		const make = (session: string) => ({
			conversation: "1" as never,
			task: 1,
			first: 1,
			byPerson: false,
			provider: "p" as never,
			model: "m" as never,
			failedAt: NOW,
			verdict: "trouble" as const,
			session: session as never,
		});
		const sessions = ["s1", "s2", "s3", "s4", "s5"];
		let rows: PausedRow[] = sessions.map((session) => {
			const { session: who, ...input } = make(session);
			return onReport(undefined, input as never, NOW, who, T);
		});
		let laneFree = Number.NEGATIVE_INFINITY;
		let tries = 0;
		for (;;) {
			const waiting = rows.filter((row) => row.state === "waiting");
			if (waiting.length === 0) break;
			const earliest = Math.min(...waiting.map((row) => row.sendAt));
			const at = Math.max(earliest, laneFree);
			if (at > end) break;
			const pick = waiting.filter((row) => row.sendAt <= at).sort(oldestFirst)[0];
			assert.ok(pick !== undefined, "a waiting row is due when the lane frees");
			tries++;
			const nowAt = epochOf(at);
			const prev = { ...pick, attempts: pick.attempts + 1, nextAt: nowAt };
			const { session: who, ...input } = make(pick.session as unknown as string);
			const next = onReport(prev as never, { ...input, failedAt: nowAt } as never, nowAt, who, T);
			rows = rows.map((row) => (row === pick ? next : row));
			laneFree = at + laneMs(T);
			rows = rows.map((row) => (row === next ? row : (movedInLane(row, next.sendAt, nowAt, T) ?? row)));
			assert.ok(tries <= 100, "the simulation ends");
		}
		assert.equal(tries, 40, "five sessions, eight tries each");
		for (const row of rows) {
			assert.equal(row.state, "blocked");
			assert.equal(row.attempts, MAX_ATTEMPTS);
		}
	});
});

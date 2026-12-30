// On a real server with a real session worker: the timer resumes a failed run after a limit, early when the window
// opens early, a person's Resume now skips the wait, and a row survives a server restart.

import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	BACKGROUND_CONTEXT as context,
	epochNow,
	epochOf,
	type SessionId,
	type WorkspaceId,
	withAbortSignal,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { thingsStore, within } from "@earendil-works/pi-roam/v1/testing";
import { Pause, Reports, ResumeNote } from "../plugin/contract.ts";

const SLOW_WORKER = fileURLToPath(new URL("./slow-worker/", import.meta.url));

import {
	as,
	entriesOf,
	makeFakeProvider,
	makeSession,
	makeSessionWith,
	reportFailure,
	restartWorld,
	rowOf,
	sendAsPerson,
	setEnv,
	setSwitch,
	setUsage,
	setUsageRaw,
	sleep,
	startWorld,
	stopWorld,
	switchOn,
	type World,
	waitRow,
} from "./fixture.ts";

let world: World;

beforeEach(async () => {
	world = await startWorld();
});

afterEach(async () => {
	await stopWorld(world);
});

const failure = (errorMessage: string) => `!error ${errorMessage}`;
const say = (text: string) => text;
const LIMIT_SECONDS = (seconds: number) =>
	`429 GoUsageLimitError: You have reached your monthly usage limit. Limit: monthly, resets_in_seconds: ${seconds}. Use balance to continue.`;

it("resumes at the reset after the worker stopped", async () => {
	setUsage(async () => ({ kind: "open" }));
	const { session } = await makeSession(world, "Work", [failure(LIMIT_SECONDS(1)), say("Continuing.")]);
	await sendAsPerson(world, world.owner, session, "Do the work.");
	const row = await waitRow(world, session, (r) => r != null);
	assert.ok(row !== null);
	assert.equal(row.state, "waiting");
	const sent = await waitRow(world, session, (r) => r?.state === "sent");
	assert.ok(sent !== null);
	assert.equal(sent.attempts, 1, "an automatic resume counts one attempt");
	let entries = await entriesOf<{ kind?: string }>(world, world.owner, session);
	const deadline = Date.now() + 15_000;
	while (
		(!entries.some((entry) => entry.kind === ResumeNote.kind) ||
			!entries.some((entry) => JSON.stringify(entry).includes("Continuing."))) &&
		Date.now() < deadline
	) {
		await sleep(100);
		entries = await entriesOf<{ kind?: string }>(world, world.owner, session);
	}
	assert.ok(
		entries.some((entry) => entry.kind === ResumeNote.kind),
		"the note was placed",
	);
	assert.ok(
		entries.some((entry) => JSON.stringify(entry).includes("Continuing.")),
		"the continued run answered",
	);
});

it("resumes early at the next look when the window opens early", async () => {
	let open = false;
	let reads = 0;
	setUsage(async () => {
		reads++;
		return open ? { kind: "open" } : { kind: "closed", resetAt: (epochNow() + 30_000) as never };
	});
	const { session } = await makeSession(world, "Work", [failure(LIMIT_SECONDS(30)), say("Continuing.")]);
	await sendAsPerson(world, world.owner, session, "Do the work.");
	const row = await waitRow(world, session, (r) => r?.seenClosed === true);
	assert.ok(row !== null);
	assert.ok(row.resetAt > epochNow() + 20_000, "the reset is far ahead");
	open = true;
	const sent = await waitRow(world, session, (r) => r?.state === "sent");
	assert.ok(sent !== null);
	assert.ok(sent.resetAt > epochNow() + 10_000, "sent before the reset");
	assert.ok(reads >= 2);
});

it("reads again after a window reset that passed since the cached reading before sending", async () => {
	setEnv("PI_AUTO_RESUME_MINUTE_MS", "1");
	setEnv("PI_AUTO_RESUME_SECOND_MS", "1000");
	let firstAt: number | undefined;
	let reset: number | undefined;
	const reads: number[] = [];
	setUsageRaw(async (_provider, now) => {
		reads.push(now);
		if (firstAt === undefined) {
			firstAt = now;
			reset = now + 2_000;
			return { kind: "windows", windows: [{ percent: 100, reset }] };
		}
		return { kind: "windows", windows: [{ percent: 0 }] };
	});
	const { session } = await makeSession(world, "Work", [failure(LIMIT_SECONDS(30)), say("Continuing.")]);
	await sendAsPerson(world, world.owner, session, "Do the work.");
	const closed = await waitRow(world, session, (row) => row?.seenClosed === true);
	assert.ok(closed !== null);
	assert.equal(closed.resetAt, reset);
	const sent = await waitRow(world, session, (row) => row?.state === "sent");
	assert.ok(sent !== null, "the row resumed after the reset");
	assert.equal(sent.attempts, 1);
	assert.equal(reads.length, 2, "one cached reading and one fresh check after the reset");
	assert.ok((reads[0] ?? 0) < reset!, "the cached reading was taken before the reset");
	assert.ok(
		reads.some((at) => at >= reset!),
		"a read after the reset preceded the send",
	);
});

it("uses no attempt when the fresh reading after the reset is still closed with a new reset", async () => {
	setEnv("PI_AUTO_RESUME_MINUTE_MS", "1");
	setEnv("PI_AUTO_RESUME_SECOND_MS", "1000");
	let reset: number | undefined;
	let newReset: number | undefined;
	const reads: number[] = [];
	setUsageRaw(async (_provider, now) => {
		reads.push(now);
		if (reset === undefined) {
			reset = now + 2_000;
			return { kind: "windows", windows: [{ percent: 100, reset }] };
		}
		newReset = now + 30_000;
		return { kind: "windows", windows: [{ percent: 100, reset: newReset }] };
	});
	const { session } = await makeSession(world, "Work", [failure(LIMIT_SECONDS(30)), say("Continuing.")]);
	await sendAsPerson(world, world.owner, session, "Do the work.");
	const closed = await waitRow(world, session, (row) => row?.seenClosed === true);
	assert.ok(closed !== null);
	const deadline = Date.now() + 5_000;
	let row = await rowOf(world, session);
	while (Date.now() < deadline && row?.state !== "sent" && row?.resetAt !== newReset) {
		await sleep(20);
		row = await rowOf(world, session);
	}
	assert.notEqual(row?.state, "sent", "a closed fresh reading must not send");
	assert.equal(row?.resetAt, newReset, "the new reset is kept");
	assert.equal(row?.attempts, 0, "a closed fresh reading counts no attempt");
	assert.equal(reads.length, 2, "one fresh read only");
	await sleep(200);
	const still = await rowOf(world, session);
	assert.equal(still?.state, "waiting");
	assert.equal(still?.attempts, 0);
	assert.equal(reads.length, 2, "no further read until the new reset or the cache expires");
});

it("does not reuse a stale cached reading for another session of the same lane", async () => {
	setEnv("PI_AUTO_RESUME_MINUTE_MS", "1");
	setEnv("PI_AUTO_RESUME_SECOND_MS", "1000");
	const provider = await makeFakeProvider(world, [failure(LIMIT_SECONDS(30)), say("Continuing.")]);
	const a = await makeSessionWith(world, "A", provider);
	const b = await makeSessionWith(world, "B", provider);
	let release!: () => void;
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	let reset2: number | undefined;
	const reads: number[] = [];
	setUsageRaw(async (_provider, now) => {
		reads.push(now);
		if (reads.length === 1) {
			await gate;
			const firstReset = epochNow() + 2_000;
			return { kind: "windows", windows: [{ percent: 100, reset: firstReset }] };
		}
		reset2 = now + 30_000;
		return { kind: "windows", windows: [{ percent: 100, reset: reset2 }] };
	});
	await sendAsPerson(world, world.owner, a.session, "Do the work.");
	await sendAsPerson(world, world.owner, b.session, "Do the work.");
	const firstA = await waitRow(world, a.session, (row) => row != null);
	const firstB = await waitRow(world, b.session, (row) => row != null);
	assert.ok(firstA !== null && firstB !== null);
	release();
	const deadline = Date.now() + 8_000;
	let rowA = await rowOf(world, a.session);
	let rowB = await rowOf(world, b.session);
	while (
		Date.now() < deadline &&
		(rowA?.state !== "sent" || rowB?.state !== "sent") &&
		(rowA?.resetAt !== reset2 || rowB?.resetAt !== reset2) &&
		rowA?.attempts === 0 &&
		rowB?.attempts === 0
	) {
		await sleep(20);
		rowA = await rowOf(world, a.session);
		rowB = await rowOf(world, b.session);
	}
	assert.notEqual(rowA?.state, "sent", "A must not send on the stale reading");
	assert.notEqual(rowB?.state, "sent", "B must not send on the stale reading");
	assert.equal(rowA?.resetAt, reset2, "A keeps the new reset");
	assert.equal(rowB?.resetAt, reset2, "B keeps the new reset");
	assert.equal(rowA?.attempts, 0);
	assert.equal(rowB?.attempts, 0);
	assert.equal(reads.length, 2, "one fresh read after the reset serves the lane");
});

it("Resume now sends at once, without counting an attempt", async () => {
	setUsage(async () => ({ kind: "closed", resetAt: (epochNow() + 30_000) as never }));
	const { session } = await makeSession(world, "Work", [failure(LIMIT_SECONDS(30)), say("Continuing.")]);
	await sendAsPerson(world, world.owner, session, "Do the work.");
	const row = await waitRow(world, session, (r) => r != null);
	assert.ok(row !== null);
	await as(world, world.owner, async (ctx) => {
		const ref = await ctx.get(Pause, { session, conversation: row.conversation });
		const send = withTicks(ref, "send");
		assert.ok(send !== undefined);
		await send.resumeNow(ctx);
	});
	const sent = await waitRow(world, session, (r) => r?.state === "sent");
	assert.ok(sent !== null);
	assert.equal(sent.attempts, 0, "a person's Resume now counts no attempt");
});

it("keeps waiting after a server restart, then resumes", async () => {
	setUsage(async () => ({ kind: "open" }));
	const { session } = await makeSession(world, "Work", [failure(LIMIT_SECONDS(2)), say("Continuing.")]);
	await sendAsPerson(world, world.owner, session, "Do the work.");
	const row = await waitRow(world, session, (r) => r != null);
	assert.ok(row !== null);
	await restartWorld(world);
	const survived = await rowOf(world, session);
	assert.ok(survived !== null, "the row survives the restart");
	const sent = await waitRow(world, session, (r) => r?.state === "sent");
	assert.ok(sent !== null);
	assert.equal(sent.attempts, 1);
});

it("one session probes in a lane; if it fails, both wait", async () => {
	setEnv("PI_AUTO_RESUME_SECOND_MS", "50");
	setUsage(async () => ({ kind: "open" }));
	const limit = "429 GoUsageLimitError: You have reached your monthly usage limit. Limit: monthly.";
	const provider = await makeFakeProvider(world, [failure(limit), failure(limit)]);
	const a = await makeSessionWith(world, "A", provider);
	const b = await makeSessionWith(world, "B", provider);
	await sendAsPerson(world, world.owner, a.session, "Do A.");
	const rowA = await waitRow(world, a.session, (r) => r != null);
	await sendAsPerson(world, world.owner, b.session, "Do B.");
	const rowB = await waitRow(world, b.session, (r) => r != null);
	assert.ok(rowA !== null && rowB !== null);
	// A (the older failure) probes; its continued run fails again, and both wait for the lane.
	const nextA = await waitRow(
		world,
		a.session,
		(r) => r?.state === "waiting" && r.task !== rowA.task && r.attempts === 1,
	);
	assert.ok(nextA !== null);
	const afterB = await waitRow(world, b.session, (r) => r != null && r.sendAt >= nextA.sendAt);
	assert.ok(afterB !== null);
	assert.equal(afterB.attempts, 0, "the second session has not been sent");
	assert.equal(afterB.state, "waiting");
});

it("recovers a row the server restarted in the middle of a go, resuming once", async () => {
	await stopWorld(world);
	world = await startWorld([SLOW_WORKER]);
	setUsage(async () => ({ kind: "open" }));
	const { session } = await makeSession(world, "Work", [failure(LIMIT_SECONDS(2)), say("Continuing.")]);
	await sendAsPerson(world, world.owner, session, "Do the work.");
	const row = await waitRow(world, session, (r) => r != null);
	assert.equal(row?.state, "waiting");
	setEnv("PI_AUTO_RESUME_SLOW_WORKER_MS", "1500");
	await restartWorld(world);
	let claimed = null;
	const claimBy = Date.now() + 5_000;
	while (Date.now() < claimBy) {
		const current = await rowOf(world, session);
		if (current !== null && current.state !== "waiting") {
			claimed = current;
			break;
		}
		await sleep(20);
	}
	assert.ok(claimed !== null, "the timer claimed the row");
	assert.notEqual(claimed.state, "waiting");
	setEnv("PI_AUTO_RESUME_SLOW_WORKER_MS", "0");
	await restartWorld(world);
	const deadline = Date.now() + 8_000;
	let entries: readonly unknown[] = [];
	for (;;) {
		entries = await entriesOf(world, world.owner, session);
		const notes = entries.filter((entry) => (entry as { kind?: string }).kind === ResumeNote.kind).length;
		const text = JSON.stringify(entries);
		if (notes >= 1 && text.includes("Continuing.") && (await rowOf(world, session))?.state === "sent") break;
		if (Date.now() >= deadline) break;
		await sleep(50);
	}
	const finalRow = await rowOf(world, session);
	assert.equal(finalRow?.state, "sent", "the restarted row resumed");
	assert.equal(finalRow?.attempts, 2, "the recovered attempt and its retry are counted");
	const notes = entries.filter((entry) => (entry as { kind?: string }).kind === ResumeNote.kind);
	assert.equal(notes.length, 1, "the session resumed once, not twice and not never");
	assert.equal(JSON.stringify(entries).split("Continuing.").length - 1, 1, "one continued answer");
});

it("does not resume when a row is cancelled in the gap after it is claimed", async () => {
	setUsage(async () => ({ kind: "open" }));
	const limit =
		"429 GoUsageLimitError: You have reached your monthly usage limit. Limit: monthly, resets_in_seconds: 3.";
	const { session } = await makeSession(world, "Work", [failure(limit), say("Continuing.")]);
	await sendAsPerson(world, world.owner, session, "Do the work.");
	const row = await waitRow(world, session, (r) => r != null);
	assert.ok(row !== null);
	const others = await makeSession(world, "Others", []);
	const worker = await world.t.client({ kind: "worker", session: others.session }, context);
	await Promise.all(
		Array.from({ length: 500 }, (_, index) =>
			worker.root(async (ctx) => {
				const reports = await ctx.get(Reports, {});
				await reports.failed(
					{
						conversation: `${index + 2}` as never,
						task: 1,
						first: 0,
						byPerson: false,
						provider: row.provider,
						model: row.model,
						failedAt: row.failedAt,
						resetAt: row.resetAt,
					},
					ctx,
				);
			}, context),
		),
	);
	await waitRow(world, session, (r) => r != null && r.state !== "waiting");
	await world.t.host.root(async (ctx) => {
		const ref = await ctx.get(Pause, { session, conversation: row.conversation });
		await withTicks(ref, "send")!.cancel(ctx);
	}, context);
	await waitRow(world, session, (r) => r === null);
	await sleep(1500);
	const entries = await entriesOf<{ kind?: string }>(world, world.owner, session);
	assert.equal(
		entries.some((entry) => entry.kind === ResumeNote.kind),
		false,
		"the cancelled claim placed no note",
	);
	assert.equal(JSON.stringify(entries).includes("Continuing."), false, "the cancelled claim ran nothing");
});

it("puts a row back to waiting when its resume call is aborted", async () => {
	await stopWorld(world);
	world = await startWorld([SLOW_WORKER]);
	setUsage(async () => ({ kind: "closed", resetAt: (epochNow() + 30_000) as never }));
	const { session } = await makeSession(world, "Work", [failure(LIMIT_SECONDS(30)), say("Continuing.")]);
	await sendAsPerson(world, world.owner, session, "Do the work.");
	const row = await waitRow(world, session, (r) => r != null);
	assert.equal(row?.state, "waiting");
	await restartWorld(world);
	const controller = new AbortController();
	const call = (async () => {
		const client = await world.t.client(world.owner, context);
		return client.root(
			async (ctx) => {
				const ref = await ctx.get(Pause, { session, conversation: row.conversation });
				await withTicks(ref, "send")!.resumeNow!(ctx);
			},
			withAbortSignal(controller.signal, context),
		);
	})();
	const claimBy = Date.now() + 2_000;
	let claimed = null;
	while (Date.now() < claimBy) {
		const current = await rowOf(world, session);
		if (current !== null && current.state !== "waiting") {
			claimed = current;
			break;
		}
		await sleep(10);
	}
	assert.ok(claimed !== null, "the manual resume claimed the row");
	controller.abort();
	await assert.rejects(call);
	const restoredBy = Date.now() + 2_000;
	let restored = await rowOf(world, session);
	while (restored?.state !== "waiting" && Date.now() < restoredBy) {
		await sleep(20);
		restored = await rowOf(world, session);
	}
	assert.equal(restored?.state, "waiting", "an aborted call puts the row back waiting");
	assert.equal(restored?.attempts, 0, "a manual resume never counted an attempt");
});

it("does not block an 18-day-old row after one unreached try, and then resumes it", async () => {
	setEnv("PI_AUTO_RESUME_SECOND_MS", "20");
	setEnv("PI_AUTO_RESUME_GO_MS", "5");
	setUsage(async () => ({ kind: "open" }));
	const { session } = await makeSession(world, "Work", [failure(LIMIT_SECONDS(30)), say("Continuing.")]);
	await sendAsPerson(world, world.owner, session, "Do the work.");
	const row = await waitRow(world, session, (r) => r != null);
	assert.ok(row !== null);
	await as(world, world.owner, async (ctx) => {
		const ref = await ctx.get(Pause, { session, conversation: row.conversation });
		await withTicks(ref, "send")!.cancel(ctx);
	});
	await waitRow(world, session, (r) => r === null);
	await restartWorld(world);
	await reportFailure(world, session, {
		conversation: row.conversation,
		task: row.task,
		first: row.first,
		byPerson: true,
		provider: row.provider,
		model: row.model,
		failedAt: epochOf(epochNow() - 18 * 24 * 60 * 60 * 1000),
	});
	const seenBy = Date.now() + 3_000;
	let after = null;
	while (Date.now() < seenBy) {
		const current = await rowOf(world, session);
		if (current !== null && (current.state === "blocked" || current.throws >= 1)) {
			after = current;
			break;
		}
		await sleep(20);
	}
	assert.ok(after !== null, "the first attempt came back unreached");
	assert.equal(after.state, "waiting", "an old row is not blocked after one unreached try");
	assert.equal(after.throws, 1);
	assert.equal(after.attempts, 0);
	setEnv("PI_AUTO_RESUME_GO_MS", "5000");
	const deadline = Date.now() + 8_000;
	let entries: readonly unknown[] = [];
	for (;;) {
		entries = await entriesOf(world, world.owner, session);
		const sent = await rowOf(world, session);
		if (sent?.state === "sent" && JSON.stringify(entries).includes("Continuing.")) break;
		if (Date.now() >= deadline) break;
		await sleep(50);
	}
	const finalRow = await rowOf(world, session);
	assert.equal(finalRow?.state, "sent", "the row resumed by itself later");
	assert.equal(finalRow?.throws, 0, "a worker answering resets throws");
	assert.equal(finalRow?.attempts, 1);
	assert.equal(entries.filter((entry) => (entry as { kind?: string }).kind === ResumeNote.kind).length, 1);
	assert.equal(JSON.stringify(entries).includes("Continuing."), true);
});

it("wakes the timer when Resume now fails while holding the only row", async () => {
	await stopWorld(world);
	world = await startWorld([SLOW_WORKER]);
	setEnv("PI_AUTO_RESUME_SLOW_WORKER_MS", "1500");
	setEnv("PI_AUTO_RESUME_GO_MS", "200");
	// The reset is far enough ahead that the timer cannot resume the row before Resume now under parallel load.
	const reset = epochOf(epochNow() + 8_000);
	setUsage(async () => ({ kind: "closed", resetAt: reset }));
	const { session } = await makeSession(world, "Work", [failure(LIMIT_SECONDS(30)), say("Continuing.")]);
	await sendAsPerson(world, world.owner, session, "Do the work.");
	const row = await waitRow(world, session, (r) => r?.seenClosed === true);
	assert.ok(row !== null);
	await restartWorld(world);
	await as(world, world.owner, async (ctx) => {
		const ref = await ctx.get(Pause, { session, conversation: row.conversation });
		await assert.rejects(withTicks(ref, "send")!.resumeNow!(ctx));
	});
	setEnv("PI_AUTO_RESUME_GO_MS", "5000");
	const deadline = Date.now() + 15_000;
	let entries: readonly unknown[] = [];
	for (;;) {
		entries = await entriesOf(world, world.owner, session);
		const sent = await rowOf(world, session);
		if (sent?.state === "sent" && JSON.stringify(entries).includes("Continuing.")) break;
		if (Date.now() >= deadline) break;
		await sleep(50);
	}
	const finalRow = await rowOf(world, session);
	assert.equal(finalRow?.state, "sent", "the row resumed by itself later");
	assert.equal(entries.filter((entry) => (entry as { kind?: string }).kind === ResumeNote.kind).length, 1);
	assert.equal(JSON.stringify(entries).includes("Continuing."), true);
});

it("does not resume when two Resume now calls overlap and the row is cancelled", async () => {
	await stopWorld(world);
	world = await startWorld([SLOW_WORKER]);
	setEnv("PI_AUTO_RESUME_SLOW_WORKER_MS", "800");
	setUsage(async () => ({ kind: "closed", resetAt: (epochNow() + 30_000) as never }));
	const { session } = await makeSession(world, "Work", [failure(LIMIT_SECONDS(30)), say("Continuing.")]);
	await sendAsPerson(world, world.owner, session, "Do the work.");
	const row = await waitRow(world, session, (r) => r != null);
	assert.ok(row !== null);
	await restartWorld(world);
	const call = async () => {
		const client = await world.t.client(world.owner, context);
		return client.root(async (ctx) => {
			const ref = await ctx.get(Pause, { session, conversation: row.conversation });
			await withTicks(ref, "send")!.resumeNow!(ctx);
		}, context);
	};
	const first = call().catch((error: unknown) => error);
	const sendingBy = Date.now() + 2_000;
	while (Date.now() < sendingBy) {
		const current = await rowOf(world, session);
		if (current?.state === "sending") break;
		await sleep(10);
	}
	assert.ok((await call()) == null, "the second Resume now returns without taking over the flight");
	await as(world, world.owner, async (ctx) => {
		const ref = await ctx.get(Pause, { session, conversation: row.conversation });
		await withTicks(ref, "send")!.cancel(ctx);
	});
	await waitRow(world, session, (r) => r === null);
	await first;
	await sleep(1_200);
	const entries = await entriesOf<{ kind?: string }>(world, world.owner, session);
	assert.equal(
		entries.some((entry) => entry.kind === ResumeNote.kind),
		false,
		"nothing resumed",
	);
	assert.equal(JSON.stringify(entries).includes("Continuing."), false, "no continued answer");
});

it("resumes exactly once when two Resume now calls overlap", async () => {
	await stopWorld(world);
	world = await startWorld([SLOW_WORKER]);
	setEnv("PI_AUTO_RESUME_SLOW_WORKER_MS", "800");
	setUsage(async () => ({ kind: "closed", resetAt: (epochNow() + 30_000) as never }));
	const { session } = await makeSession(world, "Work", [failure(LIMIT_SECONDS(30)), say("Continuing.")]);
	await sendAsPerson(world, world.owner, session, "Do the work.");
	const row = await waitRow(world, session, (r) => r != null);
	assert.ok(row !== null);
	await restartWorld(world);
	const call = async () => {
		const client = await world.t.client(world.owner, context);
		return client.root(async (ctx) => {
			const ref = await ctx.get(Pause, { session, conversation: row.conversation });
			await withTicks(ref, "send")!.resumeNow!(ctx);
		}, context);
	};
	const first = call();
	const sendingBy = Date.now() + 2_000;
	while (Date.now() < sendingBy) {
		const current = await rowOf(world, session);
		if (current?.state === "sending") break;
		await sleep(10);
	}
	assert.ok((await call()) == null, "the second Resume now returns without taking over the flight");
	await first;
	const deadline = Date.now() + 4_000;
	let entries: readonly { kind?: string }[] = [];
	for (;;) {
		entries = await entriesOf<{ kind?: string }>(world, world.owner, session);
		if (entries.some((entry) => entry.kind === ResumeNote.kind) && JSON.stringify(entries).includes("Continuing."))
			break;
		if (Date.now() >= deadline) break;
		await sleep(50);
	}
	assert.equal(entries.filter((entry) => entry.kind === ResumeNote.kind).length, 1, "one note");
	assert.equal(JSON.stringify(entries).split("Continuing.").length - 1, 1, "one continued answer");
});

it("starts its timer by itself after a restart with no pause held", async () => {
	setUsage(async () => ({ kind: "open" }));
	const { session } = await makeSession(world, "Work", [failure(LIMIT_SECONDS(1)), say("Continuing.")]);
	await sendAsPerson(world, world.owner, session, "Do the work.");
	const row = await waitRow(world, session, (r) => r != null);
	assert.ok(row !== null);
	await restartWorld(world);
	// Nothing holds Pause (nor any other object of the plugin) since the restart.
	await sleep(2_200);
	const entries = await entriesOf<{ kind?: string }>(world, world.owner, session);
	assert.ok(
		entries.some((entry) => entry.kind === ResumeNote.kind),
		"the timer resumed on its own after the restart",
	);
	assert.ok(entries.some((entry) => JSON.stringify(entry).includes("Continuing.")));
});

it("stops a resume whose look was waiting when it is cancelled, switched off or archived", async () => {
	setEnv("PI_AUTO_RESUME_MINUTE_MS", "1");
	setEnv("PI_AUTO_RESUME_SECOND_MS", "1");
	const limit = "429 GoUsageLimitError: You have reached your monthly usage limit. Limit: monthly.";
	const scenarios = [
		{
			name: "Cancel",
			stop: async (session: SessionId, _workspace: WorkspaceId) => {
				await as(world, world.owner, async (ctx) => {
					const ref = await ctx.get(Pause, { session, conversation: "1" as never });
					await withTicks(ref, "send")!.cancel(ctx);
				});
			},
		},
		{
			name: "switching off",
			stop: async (_session: SessionId, _workspace: WorkspaceId) => {
				await setSwitch(world, world.owner, false);
			},
		},
		{
			name: "archiving",
			stop: async (_session: SessionId, workspace: WorkspaceId) => {
				await (await thingsStore(world.t.host, context)).setArchived(
					{ parent: world.home, workspace, archived: true },
					context,
				);
			},
		},
	];
	for (const scenario of scenarios) {
		const made = await makeSession(world, scenario.name, [failure(limit), say("Continuing.")]);
		const started = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		let reads = 0;
		setUsage(async (provider) => {
			if (provider !== made.provider) return { kind: "none" };
			reads++;
			if (reads === 1) return { kind: "closed", resetAt: (epochNow() + 500) as never };
			started.resolve();
			await release.promise;
			return { kind: "open" };
		});
		await sendAsPerson(world, world.owner, made.session, "Do the work.");
		await started.promise;
		const waiting = await rowOf(world, made.session);
		assert.ok(waiting !== null, `${scenario.name}: the row is waiting while the look is blocked`);
		await scenario.stop(made.session, made.workspace);
		release.resolve();
		await sleep(1200);
		assert.equal(await rowOf(world, made.session), null, `${scenario.name}: the waiting row is dropped`);
		if (scenario.name === "archiving") {
			await (await thingsStore(world.t.host, context)).setArchived(
				{ parent: world.home, workspace: made.workspace, archived: false },
				context,
			);
		}
		const entries = await entriesOf<{ kind?: string }>(world, world.owner, made.session);
		assert.equal(
			entries.some((entry) => entry.kind === ResumeNote.kind),
			false,
			`${scenario.name}: no note`,
		);
		assert.equal(JSON.stringify(entries).includes("Continuing."), false, `${scenario.name}: no continued run`);
		if (scenario.name === "switching off") {
			await setSwitch(world, world.owner, true);
			assert.equal(await switchOn(world), true);
		}
	}
});

void within;
void (null as unknown as SessionId);

it("resumes after a dropped connection without reading usage and says so truthfully", async () => {
	let reads = 0;
	setUsage(async () => {
		reads++;
		return { kind: "closed" };
	});
	const { session } = await makeSession(world, "Work", [failure("the link closed"), say("Continuing.")]);
	await sendAsPerson(world, world.owner, session, "Do the work.");
	const row = await waitRow(world, session, (r) => r != null);
	assert.ok(row !== null);
	assert.equal(row.state, "waiting");
	assert.equal(row.resetAt, 0);
	const sent = await waitRow(world, session, (r) => r?.state === "sent");
	assert.ok(sent !== null);
	assert.equal(sent.attempts, 1);
	assert.equal(reads, 0, "a connection failure needs no usage read");
	const deadline = Date.now() + 8_000;
	let entries: readonly { kind?: string; data?: unknown }[] = [];
	while (Date.now() < deadline) {
		entries = await entriesOf(world, world.owner, session);
		if (entries.some((entry) => entry.kind === ResumeNote.kind) && JSON.stringify(entries).includes("Continuing."))
			break;
		await sleep(50);
	}
	const note = entries.find((entry) => entry.kind === ResumeNote.kind) as
		| { readonly data?: { readonly cause?: unknown }; readonly model?: readonly { readonly content?: unknown }[] }
		| undefined;
	assert.ok(note !== undefined, "the note was placed");
	assert.equal(note.data?.cause, "connection");
	const content = note.model?.[0]?.content;
	const words =
		typeof content === "string"
			? content
			: Array.isArray(content)
				? content.flatMap((part) => (part.type === "text" && "text" in part ? [part.text] : [])).join("\n")
				: "";
	assert.match(words ?? "", /because the connection to the model provider failed/);
	assert.match(words ?? "", /A tool call that was under way may or may not have run: check before repeating it\./);
	assert.equal(reads, 0, "no usage endpoint was contacted");
});

it("resumes after a server error", async () => {
	let reads = 0;
	setUsage(async () => {
		reads++;
		return { kind: "closed" };
	});
	const { session } = await makeSession(world, "Work", [failure("bad gateway"), say("Continuing.")]);
	await sendAsPerson(world, world.owner, session, "Do the work.");
	const sent = await waitRow(world, session, (r) => r?.state === "sent");
	assert.ok(sent !== null);
	assert.equal(reads, 0);
	const deadline = Date.now() + 8_000;
	let entries: readonly { kind?: string; data?: unknown }[] = [];
	while (Date.now() < deadline) {
		entries = await entriesOf(world, world.owner, session);
		if (entries.some((entry) => entry.kind === ResumeNote.kind)) break;
		await sleep(50);
	}
	const note = entries.find((entry) => entry.kind === ResumeNote.kind) as
		| { readonly data?: { readonly cause?: unknown } }
		| undefined;
	assert.equal(note?.data?.cause, "server");
});

it("keeps a lane of dropped connections calm: one session probes while the others wait", async () => {
	// A long minute keeps the first probe from firing while the three sessions are still being set up.
	setEnv("PI_AUTO_RESUME_MINUTE_MS", "5000");
	setEnv("PI_AUTO_RESUME_SECOND_MS", "50");
	const dropped = "the link closed";
	const provider = await makeFakeProvider(world, [
		failure(dropped),
		failure(dropped),
		failure(dropped),
		failure(dropped),
		say("Continuing."),
	]);
	const a = await makeSessionWith(world, "A", provider);
	const b = await makeSessionWith(world, "B", provider);
	const c = await makeSessionWith(world, "C", provider);
	for (const made of [a, b, c]) await sendAsPerson(world, world.owner, made.session, "Do the work.");
	const rows = await Promise.all(
		[a, b, c].map((made) => waitRow(world, made.session, (r) => r !== null && r.state === "waiting")),
	);
	assert.ok(rows.every((row) => row !== null && row.attempts === 0));
	const first = rows[0]!;
	// The oldest failure probes once; the other two stay untouched until the lane's minute has passed.
	const probed = await waitRow(world, a.session, (r) => r !== null && r.task !== first.task);
	assert.ok(probed !== null);
	const bRow = await rowOf(world, b.session);
	const cRow = await rowOf(world, c.session);
	assert.equal(bRow?.attempts, 0, "B has not been probed yet");
	assert.equal(cRow?.attempts, 0, "C has not been probed yet");
	assert.equal(bRow?.state, "waiting");
	assert.equal(cRow?.state, "waiting");
	assert.ok((bRow?.nextAt ?? 0) > epochNow(), "B is delayed until the lane is free");
	assert.ok((cRow?.nextAt ?? 0) > epochNow(), "C is delayed until the lane is free");
});

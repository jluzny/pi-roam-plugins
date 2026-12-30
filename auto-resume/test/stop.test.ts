// What auto-resume tells alerts when it gives up or sends its first alert: stop first, silence only after it went
// out, an owed stop survives a restart and goes once, and a chosen alerts with no server never delays a resume or the timer.

import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import { epochNow, withTicks } from "@earendil-works/pi-roam/v1";
import { Pause } from "../plugin/contract.ts";
import {
	as,
	makePluginRepo,
	makeSession,
	reportFailure,
	restartWorld,
	rowOf,
	sendAsPerson,
	setEnv,
	setUsage,
	sleep,
	startWorld,
	stopWorld,
	type World,
	waitRow,
} from "./fixture.ts";

type Call = {
	readonly kind: "send" | "silence";
	readonly session: string;
	readonly event: string;
	readonly also?: string;
	readonly failed?: boolean;
};

const calls = (): Call[] => {
	const found = Reflect.get(globalThis, "autoResumeFakeAlertsCalls");
	return Array.isArray(found) ? (found as Call[]) : [];
};
const recorded = (): string[] => {
	const found = Reflect.get(globalThis, "autoResumeFakeAlertsRecorded");
	return Array.isArray(found) ? (found as string[]) : [];
};
const wasRecorded = (session: string, event: string): boolean => recorded().includes(`${session}/${event}`);
const resetFake = (): void => {
	Reflect.set(globalThis, "autoResumeFakeAlertsCalls", []);
	Reflect.set(globalThis, "autoResumeFakeAlertsRecorded", []);
	Reflect.deleteProperty(globalThis, "autoResumeFakeAlertsFail");
	Reflect.deleteProperty(globalThis, "autoResumeFakeAlertsFailAfterRecord");
	Reflect.deleteProperty(globalThis, "autoResumeFakeAlertsFailStopSession");
	Reflect.deleteProperty(globalThis, "autoResumeFakeAlertsFailLookup");
	Reflect.deleteProperty(globalThis, "autoResumeFakeAlertsDelayMs");
	Reflect.deleteProperty(globalThis, "autoResumeFakeAlertsReadyAt");
};

const failure = (errorMessage: string) => `!error ${errorMessage}`;
const LIMIT = "429 GoUsageLimitError: You have reached your monthly usage limit. Limit: monthly.";
const RESET_LATER = (ms: number) => {
	const reset = new Date(epochNow() + ms).toISOString();
	return `429 GoUsageLimitError: You have reached your monthly usage limit. Limit: monthly. resets_at: "${reset}".`;
};

async function poll(done: () => boolean, ms = 8_000): Promise<void> {
	const deadline = Date.now() + ms;
	while (!done()) {
		if (Date.now() >= deadline) assert.fail("nothing came");
		await sleep(20);
	}
}

let world: World;
let repo: string;
let served = true;

beforeEach(async () => {
	resetFake();
	repo = await makePluginRepo(["auto-resume"]);
	world = await startWorld(
		[join(repo, served ? "auto-resume/test/fake-alerts" : "auto-resume/test/fake-alerts-missing")],
		{ root: repo, usage: true },
	);
	setEnv("PI_AUTO_RESUME_MINUTE_MS", "1");
	setEnv("PI_AUTO_RESUME_SECOND_MS", "1");
});

afterEach(async () => {
	await stopWorld(world);
	await rm(repo, { recursive: true, force: true });
	resetFake();
	Reflect.deleteProperty(globalThis, "autoResumeFakeUsage");
	served = true;
});

it("sends stop before silencing the run, only after stop succeeded, and sends an owed stop once across a restart", async () => {
	served = true;
	await stopWorld(world);
	await rm(repo, { recursive: true, force: true });
	repo = await makePluginRepo(["auto-resume"]);
	world = await startWorld([join(repo, "auto-resume/test/fake-alerts")], { root: repo, usage: true });
	setEnv("PI_AUTO_RESUME_MINUTE_MS", "1");
	setEnv("PI_AUTO_RESUME_SECOND_MS", "1");
	Reflect.set(globalThis, "autoResumeFakeAlertsCalls", []);
	Reflect.set(globalThis, "autoResumeFakeAlertsRecorded", []);
	Reflect.set(globalThis, "autoResumeFakeAlertsFail", "stop");
	setUsage(async () => ({ kind: "closed" }));
	const { session } = await makeSession(world, "Work", [failure(LIMIT)]);
	await sendAsPerson(world, world.owner, session, "Do the work.");
	const blocked = await waitRow(world, session, (row) => row?.state === "blocked");
	assert.ok(blocked !== null);
	await poll(() =>
		calls().some((call) => call.kind === "send" && call.failed === true && call.event === `stop:${blocked.task}`),
	);
	await sleep(150);
	const failedStop = calls().findIndex((call) => call.kind === "send" && call.failed === true);
	assert.ok(failedStop >= 0);
	assert.equal(
		wasRecorded(session, `stop:${blocked.task}`),
		false,
		"a failed stop send records nothing, so the retry can still alert",
	);
	Reflect.deleteProperty(globalThis, "autoResumeFakeAlertsFail");
	await restartWorld(world);
	await poll(
		() =>
			calls().filter((call) => call.kind === "send" && call.event === `stop:${blocked.task}`).length >= 2 &&
			calls().some((call) => call.kind === "send" && call.failed !== true && call.event === `stop:${blocked.task}`),
	);
	const sentStop = calls().find(
		(call, index) =>
			index > failedStop && call.kind === "send" && call.failed !== true && call.event === `stop:${blocked.task}`,
	);
	assert.ok(sentStop !== undefined);
	assert.equal(sentStop.also, `run:${blocked.task}`, "the run key is recorded with the stop before pushing");
	await poll(() => wasRecorded(session, `stop:${blocked.task}`));
	assert.equal(
		calls().some((call) => call.kind === "silence" && call.event === `run:${blocked.task}`),
		false,
		"the run is silenced through the stop, not after it",
	);
	const stops = calls().filter((call) => call.kind === "send" && call.event === `stop:${blocked.task}`).length;
	await restartWorld(world);
	await sleep(300);
	assert.equal(
		calls().filter((call) => call.kind === "send" && call.event === `stop:${blocked.task}`).length,
		stops,
		"the owed stop was sent once and cleared",
	);
});

it("retries an owed stop later when Alerts becomes ready late, without a restart", async () => {
	served = true;
	await stopWorld(world);
	await rm(repo, { recursive: true, force: true });
	repo = await makePluginRepo(["auto-resume"]);
	world = await startWorld([join(repo, "auto-resume/test/fake-alerts")], { root: repo, usage: true });
	setEnv("PI_AUTO_RESUME_MINUTE_MS", "1");
	setEnv("PI_AUTO_RESUME_SECOND_MS", "20");
	Reflect.set(globalThis, "autoResumeFakeAlertsCalls", []);
	Reflect.set(globalThis, "autoResumeFakeAlertsRecorded", []);
	// Not ready until this test says so: no wall-clock window that a slow machine can overrun before the row blocks.
	Reflect.set(globalThis, "autoResumeFakeAlertsReadyAt", Date.now() + 60_000);
	setUsage(async () => ({ kind: "closed" }));
	const { session } = await makeSession(world, "Work", [failure(LIMIT)]);
	await sendAsPerson(world, world.owner, session, "Do the work.");
	const blocked = await waitRow(world, session, (row) => row?.state === "blocked");
	assert.ok(blocked !== null);
	await poll(
		() =>
			calls().filter((call) => call.kind === "send" && call.failed === true && call.event === `stop:${blocked.task}`)
				.length >= 2,
	);
	assert.equal(
		calls().some((call) => call.kind === "send" && call.failed !== true && call.event === `stop:${blocked.task}`),
		false,
		"Alerts is not ready yet",
	);
	// Now Alerts answers: the next retry delivers the stop.
	Reflect.set(globalThis, "autoResumeFakeAlertsReadyAt", 0);
	await poll(() =>
		calls().some((call) => call.kind === "send" && call.failed !== true && call.event === `stop:${blocked.task}`),
	);
	await poll(() => wasRecorded(session, `stop:${blocked.task}`));
	await sleep(150);
	assert.equal(
		calls().filter((call) => call.kind === "send" && call.failed !== true && call.event === `stop:${blocked.task}`)
			.length,
		1,
		"the stop is sent once after Alerts becomes ready",
	);
});

it("leaves the worker's own run event unsilenced when auto-resume's alert send is lost", async () => {
	served = true;
	await stopWorld(world);
	await rm(repo, { recursive: true, force: true });
	repo = await makePluginRepo(["auto-resume"]);
	world = await startWorld([join(repo, "auto-resume/test/fake-alerts")], { root: repo, usage: true });
	Reflect.set(globalThis, "autoResumeFakeAlertsCalls", []);
	Reflect.set(globalThis, "autoResumeFakeAlertsRecorded", []);
	Reflect.set(globalThis, "autoResumeFakeAlertsFail", "all");
	const { session } = await makeSession(world, "Work", [failure(RESET_LATER(60_000))]);
	await sendAsPerson(world, world.owner, session, "Do the work.");
	const row = await waitRow(world, session, (value) => value?.state === "waiting");
	assert.ok(row !== null);
	await poll(() =>
		calls().some((call) => call.kind === "send" && call.failed === true && call.event.startsWith("limit:")),
	);
	assert.equal(wasRecorded(session, `run:${row.task}`), false, "the run event is still open for its own report");
	assert.equal(
		calls().some((call) => call.kind === "silence" && call.event === `run:${row.task}`),
		false,
		"no separate silence call is made",
	);
});

it("does not delay Resume now on a stopped row when alerts is chosen but its notice is not served", async () => {
	served = false;
	await stopWorld(world);
	await rm(repo, { recursive: true, force: true });
	repo = await makePluginRepo(["auto-resume"]);
	world = await startWorld([join(repo, "auto-resume/test/fake-alerts-missing")], { root: repo, usage: true });
	setEnv("PI_AUTO_RESUME_MINUTE_MS", "1");
	setEnv("PI_AUTO_RESUME_SECOND_MS", "1");
	setUsage(async () => ({ kind: "closed" }));
	const { session } = await makeSession(world, "Work", [failure(LIMIT)]);
	await sendAsPerson(world, world.owner, session, "Do the work.");
	const blocked = await waitRow(world, session, (row) => row?.state === "blocked");
	assert.ok(blocked !== null);
	const started = Date.now();
	const outcome = await as(world, world.owner, async (ctx) => {
		const ref = await ctx.get(Pause, { session, conversation: blocked.conversation });
		const send = withTicks(ref, "send");
		assert.ok(send !== undefined);
		return await Promise.race([send.resumeNow(ctx).then(() => "done"), sleep(800).then(() => "timeout")]);
	});
	assert.equal(outcome, "done", `Resume now answered in ${Date.now() - started} ms`);
	assert.ok(Date.now() - started < 800);
});

it("does not delay the timer for other rows when alerts is chosen but its notice is not served", async () => {
	served = false;
	await stopWorld(world);
	await rm(repo, { recursive: true, force: true });
	repo = await makePluginRepo(["auto-resume"]);
	world = await startWorld([join(repo, "auto-resume/test/fake-alerts-missing")], { root: repo, usage: true });
	setEnv("PI_AUTO_RESUME_MINUTE_MS", "1");
	setEnv("PI_AUTO_RESUME_SECOND_MS", "1");
	setUsage(async () => ({ kind: "closed" }));
	const a = await makeSession(world, "A", [failure(LIMIT)]);
	const b = await makeSession(world, "B", [failure(LIMIT)]);
	await sendAsPerson(world, world.owner, a.session, "Do A.");
	await sendAsPerson(world, world.owner, b.session, "Do B.");
	const deadline = Date.now() + 2_000;
	let blocked = 0;
	while (Date.now() < deadline) {
		if ((await rowOf(world, a.session))?.state === "blocked") blocked |= 1;
		if ((await rowOf(world, b.session))?.state === "blocked") blocked |= 2;
		if (blocked === 3) break;
		await sleep(30);
	}
	assert.equal(blocked, 3, "both rows stopped within the deadline; one missing notice did not stall the timer");
});

it("records the run event with the limit event before the push, so a lost push leaves one alert", async () => {
	served = true;
	await stopWorld(world);
	await rm(repo, { recursive: true, force: true });
	repo = await makePluginRepo(["auto-resume"]);
	world = await startWorld([join(repo, "auto-resume/test/fake-alerts")], { root: repo, usage: true });
	Reflect.set(globalThis, "autoResumeFakeAlertsCalls", []);
	Reflect.set(globalThis, "autoResumeFakeAlertsRecorded", []);
	Reflect.set(globalThis, "autoResumeFakeAlertsFail", "all");
	Reflect.set(globalThis, "autoResumeFakeAlertsFailAfterRecord", true);
	const { session } = await makeSession(world, "Work", [failure(RESET_LATER(60_000))]);
	await sendAsPerson(world, world.owner, session, "Do the work.");
	const row = await waitRow(world, session, (value) => value?.state === "waiting");
	assert.ok(row !== null);
	await poll(() =>
		calls().some((call) => call.kind === "send" && call.failed === true && call.event === `limit:${row.task}`),
	);
	assert.ok(wasRecorded(session, `limit:${row.task}`), "the limit event was recorded");
	assert.ok(wasRecorded(session, `run:${row.task}`), "the run event was recorded with it before the push failed");
});

it("drops an owed stop when its blocked row is resumed now", async () => {
	served = true;
	await stopWorld(world);
	await rm(repo, { recursive: true, force: true });
	repo = await makePluginRepo(["auto-resume"]);
	world = await startWorld([join(repo, "auto-resume/test/fake-alerts")], { root: repo, usage: true });
	setEnv("PI_AUTO_RESUME_MINUTE_MS", "1");
	setEnv("PI_AUTO_RESUME_SECOND_MS", "1");
	Reflect.set(globalThis, "autoResumeFakeAlertsCalls", []);
	Reflect.set(globalThis, "autoResumeFakeAlertsRecorded", []);
	Reflect.set(globalThis, "autoResumeFakeAlertsFail", "stop");
	setUsage(async () => ({ kind: "closed" }));
	const { session } = await makeSession(world, "Work", [failure(LIMIT), "Continuing."]);
	await sendAsPerson(world, world.owner, session, "Do the work.");
	const blocked = await waitRow(world, session, (row) => row?.state === "blocked");
	assert.ok(blocked !== null);
	await poll(() =>
		calls().some((call) => call.kind === "send" && call.failed === true && call.event === `stop:${blocked.task}`),
	);
	await as(world, world.owner, async (ctx) => {
		const ref = await ctx.get(Pause, { session, conversation: blocked.conversation });
		const send = withTicks(ref, "send");
		assert.ok(send !== undefined);
		await send.resumeNow(ctx);
	});
	await waitRow(world, session, (row) => row?.state !== "blocked" && row !== null);
	Reflect.deleteProperty(globalThis, "autoResumeFakeAlertsFail");
	await restartWorld(world);
	await sleep(300);
	assert.equal(
		calls().some((call) => call.kind === "send" && call.failed !== true && call.event === `stop:${blocked.task}`),
		false,
		"a resumed row no longer owes its stop",
	);
});

it("drops an owed stop when its blocked row is replaced", async () => {
	served = true;
	await stopWorld(world);
	await rm(repo, { recursive: true, force: true });
	repo = await makePluginRepo(["auto-resume"]);
	world = await startWorld([join(repo, "auto-resume/test/fake-alerts")], { root: repo, usage: true });
	setEnv("PI_AUTO_RESUME_MINUTE_MS", "1");
	setEnv("PI_AUTO_RESUME_SECOND_MS", "1");
	Reflect.set(globalThis, "autoResumeFakeAlertsCalls", []);
	Reflect.set(globalThis, "autoResumeFakeAlertsRecorded", []);
	Reflect.set(globalThis, "autoResumeFakeAlertsFail", "stop");
	setUsage(async () => ({ kind: "closed" }));
	const { session } = await makeSession(world, "Work", [failure(LIMIT)]);
	await sendAsPerson(world, world.owner, session, "Do the work.");
	const blocked = await waitRow(world, session, (row) => row?.state === "blocked");
	assert.ok(blocked !== null);
	await poll(() =>
		calls().some((call) => call.kind === "send" && call.failed === true && call.event === `stop:${blocked.task}`),
	);
	await reportFailure(world, session, {
		conversation: blocked.conversation,
		task: blocked.task + 1,
		first: blocked.first + 1,
		byPerson: true,
		provider: blocked.provider,
		model: blocked.model,
		failedAt: epochNow() as never,
		resetAt: (epochNow() + 60_000) as never,
		verdict: "limit",
	});
	await waitRow(world, session, (row) => row?.state === "waiting" && row.task === blocked.task + 1);
	Reflect.deleteProperty(globalThis, "autoResumeFakeAlertsFail");
	await restartWorld(world);
	await sleep(300);
	assert.equal(
		calls().some((call) => call.kind === "send" && call.failed !== true && call.event === `stop:${blocked.task}`),
		false,
		"a replaced row no longer owes the old stop",
	);
});

it("sends another owed stop even when one row's stop fails", async () => {
	served = true;
	await stopWorld(world);
	await rm(repo, { recursive: true, force: true });
	repo = await makePluginRepo(["auto-resume"]);
	world = await startWorld([join(repo, "auto-resume/test/fake-alerts")], { root: repo, usage: true });
	setEnv("PI_AUTO_RESUME_MINUTE_MS", "1");
	setEnv("PI_AUTO_RESUME_SECOND_MS", "1");
	Reflect.set(globalThis, "autoResumeFakeAlertsCalls", []);
	Reflect.set(globalThis, "autoResumeFakeAlertsRecorded", []);
	setUsage(async () => ({ kind: "closed" }));
	const a = await makeSession(world, "A", [failure(LIMIT)]);
	const b = await makeSession(world, "B", [failure(LIMIT)]);
	Reflect.set(globalThis, "autoResumeFakeAlertsFailStopSession", a.session);
	await sendAsPerson(world, world.owner, a.session, "Do A.");
	await sendAsPerson(world, world.owner, b.session, "Do B.");
	const aRow = await waitRow(world, a.session, (row) => row?.state === "blocked");
	const bRow = await waitRow(world, b.session, (row) => row?.state === "blocked");
	assert.ok(aRow !== null && bRow !== null);
	await poll(
		() =>
			calls().some(
				(call) =>
					call.kind === "send" &&
					call.failed !== true &&
					call.session === b.session &&
					call.event === `stop:${bRow.task}`,
			),
		4_000,
	);
	await poll(
		() =>
			calls().some(
				(call) =>
					call.kind === "send" &&
					call.failed === true &&
					call.session === a.session &&
					call.event === `stop:${aRow.task}`,
			),
		4_000,
	);
	assert.equal(
		calls().some(
			(call) =>
				call.kind === "send" &&
				call.failed !== true &&
				call.session === a.session &&
				call.event === `stop:${aRow.task}`,
		),
		false,
		"A's stop is still owed",
	);
	Reflect.deleteProperty(globalThis, "autoResumeFakeAlertsFailStopSession");
	Reflect.deleteProperty(globalThis, "autoResumeFakeAlertsFailLookup");
	Reflect.deleteProperty(globalThis, "autoResumeFakeAlertsDelayMs");
	await poll(
		() =>
			calls().some(
				(call) =>
					call.kind === "send" &&
					call.failed !== true &&
					call.session === a.session &&
					call.event === `stop:${aRow.task}`,
			),
		4_000,
	);
});

it("clears a stop debt when Alerts recorded the stop key but the push failed, and does not retry", async () => {
	served = true;
	await stopWorld(world);
	await rm(repo, { recursive: true, force: true });
	repo = await makePluginRepo(["auto-resume"]);
	world = await startWorld([join(repo, "auto-resume/test/fake-alerts")], { root: repo, usage: true });
	setEnv("PI_AUTO_RESUME_MINUTE_MS", "1");
	setEnv("PI_AUTO_RESUME_SECOND_MS", "1");
	Reflect.set(globalThis, "autoResumeFakeAlertsCalls", []);
	Reflect.set(globalThis, "autoResumeFakeAlertsRecorded", []);
	Reflect.set(globalThis, "autoResumeFakeAlertsFail", "stop");
	Reflect.set(globalThis, "autoResumeFakeAlertsFailAfterRecord", true);
	setUsage(async () => ({ kind: "closed" }));
	const { session } = await makeSession(world, "Work", [failure(LIMIT)]);
	await sendAsPerson(world, world.owner, session, "Do the work.");
	const blocked = await waitRow(world, session, (row) => row?.state === "blocked");
	assert.ok(blocked !== null);
	await poll(() =>
		calls().some(
			(call) =>
				call.kind === "send" &&
				call.failed === true &&
				call.session === session &&
				call.event === `stop:${blocked.task}`,
		),
	);
	assert.ok(wasRecorded(session, `stop:${blocked.task}`));
	assert.ok(wasRecorded(session, `run:${blocked.task}`));
	await sleep(200);
	assert.equal(
		calls().filter(
			(call) => call.kind === "send" && call.session === session && call.event === `stop:${blocked.task}`,
		).length,
		1,
		"the recorded stop key is accepted on the retry, with no push again",
	);
	await restartWorld(world);
	await sleep(300);
	assert.equal(
		calls().filter(
			(call) => call.kind === "send" && call.session === session && call.event === `stop:${blocked.task}`,
		).length,
		1,
		"the debt was cleared",
	);
});

it("does not set a stop retry timer after teardown while a drain is still running", async () => {
	served = true;
	await stopWorld(world);
	await rm(repo, { recursive: true, force: true });
	repo = await makePluginRepo(["auto-resume"]);
	world = await startWorld([join(repo, "auto-resume/test/fake-alerts")], { root: repo, usage: true });
	setEnv("PI_AUTO_RESUME_MINUTE_MS", "1");
	setEnv("PI_AUTO_RESUME_SECOND_MS", "1");
	Reflect.set(globalThis, "autoResumeFakeAlertsCalls", []);
	Reflect.set(globalThis, "autoResumeFakeAlertsFail", "all");
	Reflect.set(globalThis, "autoResumeFakeAlertsDelayMs", 200);
	setUsage(async () => ({ kind: "closed" }));
	const { session } = await makeSession(world, "Work", [failure(LIMIT)]);
	await sendAsPerson(world, world.owner, session, "Do the work.");
	const blocked = await waitRow(world, session, (row) => row?.state === "blocked");
	assert.ok(blocked !== null);
	await poll(() =>
		calls().some(
			(call) =>
				call.kind === "send" &&
				call.failed === true &&
				call.session === session &&
				call.event === `stop:${blocked.task}`,
		),
	);
	const original = globalThis.setTimeout;
	let retryTimers = 0;
	globalThis.setTimeout = ((fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
		if (ms === 30 && new Error().stack?.includes("auto-resume/plugin/store.ts")) retryTimers++;
		return original(fn, ms, ...args);
	}) as typeof setTimeout;
	try {
		await stopWorld(world);
		await sleep(350);
		assert.equal(retryTimers, 0, "the stopped plugin armed no retry timer");
	} finally {
		globalThis.setTimeout = original;
		Reflect.deleteProperty(globalThis, "autoResumeFakeAlertsDelayMs");
		Reflect.deleteProperty(globalThis, "autoResumeFakeAlertsFail");
		world = await startWorld([join(repo, "auto-resume/test/fake-alerts")], { root: repo, usage: true });
	}
});

it("leaves the run key open when a lookup fails after the stop key is recorded", async () => {
	served = true;
	await stopWorld(world);
	await rm(repo, { recursive: true, force: true });
	repo = await makePluginRepo(["auto-resume"]);
	world = await startWorld([join(repo, "auto-resume/test/fake-alerts")], { root: repo, usage: true });
	setEnv("PI_AUTO_RESUME_MINUTE_MS", "1");
	setEnv("PI_AUTO_RESUME_SECOND_MS", "1");
	Reflect.set(globalThis, "autoResumeFakeAlertsCalls", []);
	Reflect.set(globalThis, "autoResumeFakeAlertsRecorded", []);
	Reflect.set(globalThis, "autoResumeFakeAlertsFailLookup", true);
	setUsage(async () => ({ kind: "closed" }));
	const { session } = await makeSession(world, "Work", [failure(LIMIT)]);
	await sendAsPerson(world, world.owner, session, "Do the work.");
	const blocked = await waitRow(world, session, (row) => row?.state === "blocked");
	assert.ok(blocked !== null);
	await poll(() =>
		calls().some(
			(call) =>
				call.kind === "send" &&
				call.failed === true &&
				call.session === session &&
				call.event === `stop:${blocked.task}`,
		),
	);
	assert.ok(wasRecorded(session, `stop:${blocked.task}`), "the stop key was recorded before the lookup");
	assert.equal(
		wasRecorded(session, `run:${blocked.task}`),
		false,
		"the run key is still open, so the worker's own alert can arrive",
	);
	await sleep(200);
	assert.equal(
		calls().filter(
			(call) => call.kind === "send" && call.session === session && call.event === `stop:${blocked.task}`,
		).length,
		1,
		"the recorded stop key is accepted on the retry",
	);
});

it("gives an owed stop back when Resume now cannot reach the worker and the row stays blocked", async () => {
	const slow = fileURLToPath(new URL("./slow-worker/", import.meta.url));
	served = true;
	await stopWorld(world);
	await rm(repo, { recursive: true, force: true });
	repo = await makePluginRepo(["auto-resume"]);
	world = await startWorld([join(repo, "auto-resume/test/fake-alerts"), slow], { root: repo, usage: true });
	setEnv("PI_AUTO_RESUME_MINUTE_MS", "1");
	setEnv("PI_AUTO_RESUME_SECOND_MS", "1");
	Reflect.set(globalThis, "autoResumeFakeAlertsCalls", []);
	Reflect.set(globalThis, "autoResumeFakeAlertsRecorded", []);
	Reflect.set(globalThis, "autoResumeFakeAlertsFail", "stop");
	setUsage(async () => ({ kind: "closed" }));
	const { session } = await makeSession(world, "Work", [failure(LIMIT)]);
	await sendAsPerson(world, world.owner, session, "Do the work.");
	const blocked = await waitRow(world, session, (row) => row?.state === "blocked");
	assert.ok(blocked !== null);
	await poll(() =>
		calls().some(
			(call) =>
				call.kind === "send" &&
				call.failed === true &&
				call.session === session &&
				call.event === `stop:${blocked.task}`,
		),
	);
	setEnv("PI_AUTO_RESUME_SLOW_WORKER_MS", "1500");
	setEnv("PI_AUTO_RESUME_GO_MS", "100");
	await restartWorld(world);
	await as(world, world.owner, async (ctx) => {
		const ref = await ctx.get(Pause, { session, conversation: blocked.conversation });
		const send = withTicks(ref, "send");
		assert.ok(send !== undefined);
		await assert.rejects(send.resumeNow(ctx));
	});
	const after = await waitRow(world, session, (row) => row?.state === "blocked" && row.task === blocked.task);
	assert.ok(after !== null, "the row is still blocked after the unreached Resume now");
	Reflect.deleteProperty(globalThis, "autoResumeFakeAlertsFail");
	await poll(
		() =>
			calls().some(
				(call) =>
					call.kind === "send" &&
					call.failed !== true &&
					call.session === session &&
					call.event === `stop:${blocked.task}`,
			),
		6_000,
	);
});

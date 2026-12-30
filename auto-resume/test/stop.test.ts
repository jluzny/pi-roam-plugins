// What auto-resume tells alerts when it gives up or sends its first alert: stop first, silence only after it went
// out, an owed stop survives a restart and goes once, and a chosen alerts with no server never delays a resume or the timer.

import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import { epochNow, withTicks } from "@earendil-works/pi-roam/v1";
import { Pause } from "../plugin/contract.ts";
import {
	as,
	makePluginRepo,
	makeSession,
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
	readonly failed?: boolean;
};

const calls = (): Call[] => {
	const found = Reflect.get(globalThis, "autoResumeFakeAlertsCalls");
	return Array.isArray(found) ? (found as Call[]) : [];
};
const resetFake = (): void => {
	Reflect.set(globalThis, "autoResumeFakeAlertsCalls", []);
	Reflect.deleteProperty(globalThis, "autoResumeFakeAlertsFail");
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
		calls()
			.slice(failedStop + 1)
			.some((call) => call.kind === "silence" && call.event === `run:${blocked.task}`),
		false,
		"the run is not silenced after a failed stop send",
	);
	Reflect.deleteProperty(globalThis, "autoResumeFakeAlertsFail");
	await restartWorld(world);
	await poll(
		() =>
			calls().filter((call) => call.kind === "send" && call.event === `stop:${blocked.task}`).length >= 2 &&
			calls().some((call) => call.kind === "send" && call.failed !== true && call.event === `stop:${blocked.task}`),
	);
	const sentStop = calls().findIndex(
		(call, index) =>
			index > failedStop && call.kind === "send" && call.failed !== true && call.event === `stop:${blocked.task}`,
	);
	assert.ok(sentStop >= 0);
	await poll(() =>
		calls()
			.slice(sentStop + 1)
			.some((call) => call.kind === "silence" && call.event === `run:${blocked.task}`),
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
	Reflect.set(globalThis, "autoResumeFakeAlertsReadyAt", Date.now() + 1_500);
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
	await poll(() =>
		calls().some((call) => call.kind === "send" && call.failed !== true && call.event === `stop:${blocked.task}`),
	);
	await poll(() => calls().some((call) => call.kind === "silence" && call.event === `run:${blocked.task}`));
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
	Reflect.set(globalThis, "autoResumeFakeAlertsFail", "all");
	const { session } = await makeSession(world, "Work", [failure(RESET_LATER(60_000))]);
	await sendAsPerson(world, world.owner, session, "Do the work.");
	const row = await waitRow(world, session, (value) => value?.state === "waiting");
	assert.ok(row !== null);
	await poll(() =>
		calls().some((call) => call.kind === "send" && call.failed === true && call.event.startsWith("limit:")),
	);
	assert.equal(
		calls().some((call) => call.kind === "silence" && call.event === `run:${row.task}`),
		false,
		"the worker's run event is still open for its own report",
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
	const deadline = Date.now() + 3_000;
	let blocked = 0;
	while (Date.now() < deadline) {
		if ((await rowOf(world, a.session))?.state === "blocked") blocked |= 1;
		if ((await rowOf(world, b.session))?.state === "blocked") blocked |= 2;
		if (blocked === 3) break;
		await sleep(30);
	}
	assert.equal(blocked, 3, "both rows stopped within the deadline; one missing notice did not stall the timer");
});

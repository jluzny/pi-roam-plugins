// Alerts together with auto-resume, in a real session worker: one alert for a limit, silence on a retry that fails at
// the limit again, one alert when auto-resume gives up, and today's alerts for everything else.

import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import { webSocketLink } from "@earendil-works/chord";
import {
	BACKGROUND_CONTEXT as context,
	createHost,
	epochNow,
	type Host,
	type PiRoamPrincipal,
	type SignInId,
	until,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { OneThing, Things, WebSocket } from "@earendil-works/pi-roam/v1/server";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import { type PagePerson, within } from "@earendil-works/pi-roam/v1/testing";
import { Alerts } from "../../alerts/plugin/contract.ts";
import { type PushService, pushService, testBrowser } from "../../alerts/test/push-service.ts";
import { AutoResumeSettings, Pause } from "../plugin/contract.ts";
import {
	as,
	makePluginRepo,
	makeSession,
	reportFailure,
	rowOf,
	sendAsPerson,
	setEnv,
	sleep,
	startWorld,
	stopWorld,
	type World,
	waitRow,
} from "./fixture.ts";

const failure = (errorMessage: string) => `!error ${errorMessage}`;
const LIMIT = (extra = "") =>
	`429 GoUsageLimitError: You have reached your monthly usage limit. Limit: monthly.${extra} Use balance to continue.`;
const RESET_IN = (ms: number) => ` resets_at: "${new Date(epochNow() + ms).toISOString()}".`;

let world: World;
let service: PushService;
let phone: ReturnType<typeof testBrowser>;
let repo: string;
let pageSignIn: { readonly host: Host<PiRoamPrincipal>; readonly signIn: SignInId } | undefined;

async function signedIn(who: PagePerson): Promise<Host<PiRoamPrincipal>> {
	const { token, signIn } = await world.t.host.root(
		async (ctx) =>
			(await ctx.get(SignIns, {})).issue(
				{ person: who.person, name: who.name, provider: "test", subject: who.person, label: "", kind: "browser" },
				ctx,
			),
		context,
	);
	const socket = new WebSocket(`ws://127.0.0.1:${world.t.port}/chord`, {
		headers: { authorization: `Bearer ${token}` },
	});
	const page = createHost<PiRoamPrincipal>({ onError: () => {} });
	page.connect(webSocketLink(socket), { principal: { kind: "server" } }, context);
	await page.load([], context);
	pageSignIn = { host: page, signIn };
	return page;
}

async function startBoth(): Promise<void> {
	const start = Date.now();
	service = await pushService();
	// Both plugins come from one temporary repository, as auto-resume imports alerts' contract by relative path.
	repo = await makePluginRepo(["auto-resume", "alerts"]);
	world = await startWorld([join(repo, "alerts/test/fake-push")], { root: repo, usage: false });
	setEnv("PI_AUTO_RESUME_MINUTE_MS", "20");
	// Auto-resume's worker report timeout (60 × SECOND_MS) must outlast Alerts' own report (150 ms), as on a Pi
	// (60 s against 1.5 s); at SECOND_MS = 1 the test's 60 ms timeout cancelled the report under load.
	setEnv("PI_AUTO_RESUME_SECOND_MS", "10");
	setEnv("PI_ALERTS_SETTLE_MS", "150");
	setEnv("PI_ALERTS_FINISHED_AFTER_MS", "1");
	phone = testBrowser(service, "/phone", "Chrome · Android");
	const host = await signedIn(world.owner);
	for (;;) {
		try {
			await host.root(async (ctx) => {
				const alerts = await ctx.get(Alerts, {});
				await alerts.key({}, ctx);
				await alerts.add(phone.device, ctx);
			}, context);
			break;
		} catch (error) {
			if ((error as { code?: string }).code !== "pi.secrets.vault-failed" || Date.now() > start + 3_000) throw error;
			await sleep(50);
		}
	}
}

async function poll(done: () => boolean | Promise<boolean>, ms = 30_000): Promise<void> {
	const deadline = Date.now() + ms;
	for (;;) {
		if (await done()) return;
		if (Date.now() >= deadline) assert.fail("nothing came");
		await sleep(20);
	}
}

async function quiet(): Promise<void> {
	await sleep(500);
}

beforeEach(startBoth);

afterEach(async () => {
	await pageSignIn?.host.close(context);
	pageSignIn = undefined;
	await stopWorld(world);
	await service.close();
	await rm(repo, { recursive: true, force: true });
});

it("alerts once at a limit with when it resumes, and says nothing when a retry fails at the limit again", async () => {
	const { session } = await makeSession(world, "Work", [
		failure(LIMIT(RESET_IN(3000))),
		failure(LIMIT(RESET_IN(60_000))),
		"Never reached in this test.",
	]);
	await sendAsPerson(world, world.owner, session, "Do the work.");
	const firstRow = await waitRow(world, session, (row) => row?.state === "waiting");
	assert.ok(firstRow !== null);
	await poll(() => phone.alerts().some((alert) => alert.body?.includes("Paused until ") === true));
	const [first] = phone.alerts();
	assert.match(first!.body!, /^Failed: the model didn't answer\. Paused until /);
	assert.equal(service.got.length, 1, "one alert for the limit");
	const retryRow = await waitRow(
		world,
		session,
		(row) => row !== null && row.task !== firstRow.task && row.state === "waiting",
	);
	assert.ok(retryRow !== null && retryRow.task > firstRow.task, "the automatic retry failed at the limit again");
	await quiet();
	assert.equal(service.got.length, 1, "no alert for the retry's failure at the limit");
});

it("alerts as today for another reason, also in a run auto-resume resumed", async () => {
	const { session } = await makeSession(world, "Work", [
		failure(LIMIT(RESET_IN(3000))),
		failure("something else went wrong"),
	]);
	await sendAsPerson(world, world.owner, session, "Do the work.");
	await poll(() => phone.alerts().length >= 1);
	assert.match(phone.alerts()[0]!.body!, /Paused until /);
	await poll(() => phone.alerts().length >= 2);
	assert.equal(phone.alerts()[1]!.body, "Failed: the model didn't answer");
	await quiet();
	assert.equal(service.got.length, 2);
});

it("sends the normal finished alert after a resume", async () => {
	const { session } = await makeSession(world, "Work", [failure(LIMIT(RESET_IN(3000))), "All done."]);
	await sendAsPerson(world, world.owner, session, "Do the work.");
	await poll(() => phone.alerts().length >= 1);
	assert.match(phone.alerts()[0]!.body!, /Paused until /);
	await poll(() => phone.alerts().length >= 2);
	assert.equal(phone.alerts()[1]!.body, "Finished: All done.");
	await quiet();
	assert.equal(service.got.length, 2);
});

it("alerts once when auto-resume gives up after 8 automatic tries", async () => {
	const started = epochNow();
	const { session } = await makeSession(world, "Work", [
		...Array.from({ length: 9 }, (_, i) =>
			failure(LIMIT(` resets_at: "${new Date(started + 3000 + i * 600).toISOString()}".`)),
		),
		"Never reached in this test.",
	]);
	await sendAsPerson(world, world.owner, session, "Do the work.");
	await poll(() => phone.alerts().length >= 1);
	assert.match(phone.alerts()[0]!.body!, /^Failed: the model didn't answer\. Paused until /);
	const deadline = Date.now() + 180_000;
	let row = await rowOf(world, session);
	while (row?.state !== "blocked" && Date.now() < deadline) {
		await sleep(50);
		row = await rowOf(world, session);
	}
	assert.equal(row?.state, "blocked");
	assert.equal(row?.attempts, 8);
	await poll(() => phone.alerts().length >= 2);
	assert.equal(phone.alerts()[1]!.body, "Stopped: couldn't resume; needs you");
	await quiet();
	assert.equal(service.got.length, 2, "one alert for the failure and one for stopping");
});

it("alerts again when a new limit hits within 4 hours after a successful resume", async () => {
	const { session } = await makeSession(world, "Work", [failure(LIMIT(RESET_IN(1500))), "All done."]);
	await sendAsPerson(world, world.owner, session, "Do the work.");
	await poll(() => phone.alerts().length >= 2);
	assert.equal(phone.alerts()[1]!.body, "Finished: All done.");
	const sent = await waitRow(world, session, (row) => row?.state === "sent");
	assert.ok(sent !== null);
	await reportFailure(world, session, {
		conversation: sent.conversation,
		task: sent.task + 1,
		first: sent.first,
		byPerson: false,
		provider: sent.provider,
		model: sent.model,
		failedAt: epochNow(),
		resetAt: (epochNow() + 60_000) as never,
		verdict: "limit",
	});
	await poll(() => phone.alerts().length >= 3);
	assert.match(phone.alerts()[2]!.body!, /^Failed: the model didn't answer\. Paused until /);
	await quiet();
	assert.equal(service.got.length, 3, "the later limit alerted");
});

it("alerts when a resumed run worked and then hits the next limit", async () => {
	const { session } = await makeSession(world, "Work", [
		// Relative to the failure, so a busy machine cannot deliver the report after the reset has passed.
		failure(LIMIT(" resets_in_seconds: 3.")),
		'!call codemode {"code":"return 1;"}',
		failure(LIMIT(RESET_IN(60_000))),
	]);
	await sendAsPerson(world, world.owner, session, "Do the work.");
	await poll(() => phone.alerts().length >= 1);
	assert.match(phone.alerts()[0]!.body!, /Paused until /);
	await poll(() => phone.alerts().length >= 2);
	assert.match(phone.alerts()[1]!.body!, /^Failed: the model didn't answer\. Paused until /);
	await quiet();
	assert.equal(service.got.length, 2, "the resumed run's later limit alerted once");
});

it("alerts when Resume now hits the limit", async () => {
	const { session } = await makeSession(world, "Work", [
		failure(LIMIT(RESET_IN(60_000))),
		failure(LIMIT(RESET_IN(60_000))),
	]);
	await sendAsPerson(world, world.owner, session, "Do the work.");
	await poll(() => phone.alerts().length >= 1);
	const row = await waitRow(world, session, (r) => r?.state === "waiting");
	assert.ok(row !== null);
	await as(world, world.owner, async (ctx) => {
		const ref = await ctx.get(Pause, { session, conversation: row.conversation });
		const send = withTicks(ref, "send");
		assert.ok(send !== undefined);
		await send.resumeNow(ctx);
	});
	await poll(() => phone.alerts().length >= 2);
	assert.match(phone.alerts()[1]!.body!, /^Failed: the model didn't answer\. Paused until /);
	await quiet();
	assert.equal(service.got.length, 2, "Resume now counts as a person's own try and alerted");
});

it("alerts when Resume now hits the limit after earlier automatic tries", async () => {
	const { session } = await makeSession(world, "Work", [
		failure(LIMIT(RESET_IN(1500))),
		failure(LIMIT(RESET_IN(60_000))),
		failure(LIMIT(RESET_IN(60_000))),
	]);
	await sendAsPerson(world, world.owner, session, "Do the work.");
	await poll(() => phone.alerts().length >= 1);
	const retried = await waitRow(world, session, (r) => r?.state === "waiting" && r.attempts === 1);
	assert.ok(retried !== null);
	await as(world, world.owner, async (ctx) => {
		const ref = await ctx.get(Pause, { session, conversation: retried.conversation });
		const send = withTicks(ref, "send");
		assert.ok(send !== undefined);
		await send.resumeNow(ctx);
	});
	await poll(() => phone.alerts().length >= 2);
	assert.match(phone.alerts()[1]!.body!, /^Failed: the model didn't answer\. Paused until /);
	await quiet();
	assert.equal(service.got.length, 2, "the person's Resume now alerted");
});

it("sends one stopped alert when an overload gives up, not a failed and a stopped", async () => {
	const overload = "HTTP 529 from the gateway";
	const { session } = await makeSession(world, "Work", [
		...Array.from({ length: 9 }, () => failure(overload)),
		"Never reached in this test.",
	]);
	// Reset-age (4 h in minute units) stays well above both the timer cap and a slow full-suite retry.
	setEnv("PI_AUTO_RESUME_MINUTE_MS", "30");
	await sendAsPerson(world, world.owner, session, "Do the work.");
	await poll(() => phone.alerts().length >= 1);
	assert.equal(phone.alerts()[0]!.body, "Failed: the model didn't answer");
	const deadline = Date.now() + 180_000;
	let row = await rowOf(world, session);
	while (row?.state !== "blocked" && Date.now() < deadline) {
		await sleep(50);
		row = await rowOf(world, session);
	}
	assert.equal(row?.state, "blocked");
	await poll(() => phone.alerts().length >= 2);
	assert.equal(phone.alerts()[1]!.body, "Stopped: couldn't resume; needs you");
	await quiet();
	assert.equal(service.got.length, 2, "one failed alert for the first overload and one stopped alert");
});

it("sends the stopped alert, never Paused until, when a run fails on an already blocked row", async () => {
	const started = epochNow();
	const { session } = await makeSession(world, "Work", [
		...Array.from({ length: 9 }, (_, i) =>
			failure(LIMIT(` resets_at: "${new Date(started + 3000 + i * 600).toISOString()}".`)),
		),
		"Never reached in this test.",
	]);
	await sendAsPerson(world, world.owner, session, "Do the work.");
	await poll(() => phone.alerts().length >= 2);
	const deadline = Date.now() + 180_000;
	let row = await rowOf(world, session);
	while (row?.state !== "blocked" && Date.now() < deadline) {
		await sleep(50);
		row = await rowOf(world, session);
	}
	assert.equal(row?.state, "blocked");
	await reportFailure(world, session, {
		conversation: row.conversation,
		task: row.task + 1,
		first: row.first,
		byPerson: false,
		provider: row.provider,
		model: row.model,
		failedAt: epochNow(),
		resetAt: (epochNow() + 60_000) as never,
		verdict: "limit",
	});
	await poll(() => phone.alerts().length >= 3);
	assert.equal(phone.alerts()[2]!.body, "Stopped: couldn't resume; needs you");
	await quiet();
	assert.equal(service.got.length, 3);
});

it("sends no extra alert when a non-person run hits the same limit while the row waits", async () => {
	const { session } = await makeSession(world, "Work", [failure(LIMIT(RESET_IN(60_000)))]);
	await sendAsPerson(world, world.owner, session, "Do the work.");
	await poll(() => phone.alerts().length >= 1);
	const row = await waitRow(world, session, (value) => value?.state === "waiting" && value.resetAt !== 0);
	assert.ok(row !== null);
	await reportFailure(world, session, {
		conversation: row.conversation,
		task: row.task + 1,
		first: row.first,
		byPerson: false,
		provider: row.provider,
		model: row.model,
		failedAt: epochNow(),
		resetAt: row.resetAt,
		verdict: "limit",
	});
	await quiet();
	assert.equal(service.got.length, 1, "the waiting row's alert covers the same limit");
});

it("alerts for a different model's limit while the row waits", async () => {
	const { session } = await makeSession(world, "Work", [failure(LIMIT())]);
	await sendAsPerson(world, world.owner, session, "Do the work.");
	await poll(() => phone.alerts().length >= 1);
	const row = await waitRow(world, session, (value) => value?.state === "waiting" && value.resetAt === 0);
	assert.ok(row !== null);
	await reportFailure(world, session, {
		conversation: row.conversation,
		task: row.task + 1,
		first: row.first,
		byPerson: false,
		provider: row.provider,
		model: `${row.model}-other` as never,
		failedAt: epochNow(),
		verdict: "limit",
	});
	await poll(() => phone.alerts().length >= 2);
	assert.equal(phone.alerts()[1]!.body, "Failed: the model didn't answer");
	await quiet();
	assert.equal(service.got.length, 2);
});

it("alerts when another run hits the same model's limit with no stated reset", async () => {
	const { session } = await makeSession(world, "Work", [failure(LIMIT())]);
	await sendAsPerson(world, world.owner, session, "Do the work.");
	await poll(() => phone.alerts().length >= 1);
	const row = await waitRow(world, session, (value) => value?.state === "waiting" && value.resetAt === 0);
	assert.ok(row !== null);
	await reportFailure(world, session, {
		conversation: row.conversation,
		task: row.task + 1,
		first: row.first,
		byPerson: false,
		provider: row.provider,
		model: row.model,
		failedAt: epochNow(),
		verdict: "limit",
	});
	await poll(() => phone.alerts().length >= 2);
	assert.equal(phone.alerts()[1]!.body, "Failed: the model didn't answer");
	await quiet();
	assert.equal(service.got.length, 2, "a reset of 0 is no proof it is the same limit");
});

it("alerts when an automatic retry fails after its row was gone", async () => {
	const { session } = await makeSession(world, "Work", []);
	await reportFailure(world, session, {
		conversation: "1" as never,
		task: 1,
		first: 1,
		byPerson: true,
		provider: "provider-gone" as never,
		model: "model-1" as never,
		failedAt: epochNow(),
		resetAt: (epochNow() + 60_000) as never,
		verdict: "limit",
		silent: true,
	});
	await poll(() => phone.alerts().length >= 1);
	assert.match(phone.alerts()[0]!.body!, /Paused until /);
	await quiet();
	assert.equal(service.got.length, 1);
});

it("alerts when an automatic retry hits the other kind of failure", async () => {
	const overload = "HTTP 529 from the gateway";
	const { session } = await makeSession(world, "Work", [failure(LIMIT(RESET_IN(1500))), failure(overload)]);
	await sendAsPerson(world, world.owner, session, "Do the work.");
	await poll(() => phone.alerts().length >= 1);
	await poll(() => phone.alerts().length >= 2);
	assert.equal(phone.alerts()[1]!.body, "Failed: the model didn't answer");
	await quiet();
	assert.equal(service.got.length, 2, "limit then overload alerts again");
});

it("alerts when an overload retry hits a limit", async () => {
	const overload = "HTTP 529 from the gateway";
	const { session } = await makeSession(world, "Work", [failure(overload), failure(LIMIT(RESET_IN(60_000)))]);
	await sendAsPerson(world, world.owner, session, "Do the work.");
	await poll(() => phone.alerts().length >= 2);
	const bodies = phone.alerts().map((alert) => alert.body ?? "");
	assert.ok(bodies.includes("Failed: the model didn't answer"), "the overload alerted");
	assert.ok(
		bodies.some((body) => /^Failed: the model didn't answer\. Paused until /.test(body)),
		"the later limit alerted too",
	);
	await quiet();
	assert.equal(service.got.length, 2, "overload then limit alerts again");
});

it("alerts again when a retry lands on a reset more than an hour later", async () => {
	const { session } = await makeSession(world, "Work", [
		failure(LIMIT(RESET_IN(1500))),
		failure(LIMIT(RESET_IN(2 * 60 * 60 * 1000))),
	]);
	await sendAsPerson(world, world.owner, session, "Do the work.");
	await poll(() => phone.alerts().length >= 1);
	await poll(() => phone.alerts().length >= 2);
	assert.match(phone.alerts()[1]!.body!, /^Failed: the model didn't answer\. Paused until /);
	await quiet();
	assert.equal(service.got.length, 2, "the far later reset is announced again");
});

it("does not send a second alert while the push is slow", async () => {
	service.delay(1_200);
	const { session } = await makeSession(world, "Work", [failure(LIMIT(RESET_IN(60_000)))]);
	await sendAsPerson(world, world.owner, session, "Do the work.");
	const deadline = Date.now() + 4_000;
	while (service.got.length === 0 && Date.now() < deadline) await sleep(20);
	assert.equal(service.got.length, 1);
	await sleep(2_000);
	assert.equal(service.got.length, 1, "the worker's own report did not send a second alert");
	assert.match(phone.alerts()[0]!.body!, /Paused until /);
});

async function autoResumeOn(on: boolean): Promise<void> {
	const { thing, pi } = await world.t.host.root(async (ctx) => {
		const one = await ctx.get(OneThing, { kind: AutoResumeSettings.name as never });
		const thing = await until(one.thing, (id) => id !== "", within("the setting", ctx));
		const pi = await (await ctx.get(Things, {})).pi({}, ctx);
		return { thing, pi };
	}, context);
	await as(world, world.owner, async (ctx) => {
		const ref = await ctx.get(AutoResumeSettings.contract, { workspace: pi, thing });
		const edit = withTicks(ref, "edit");
		assert.ok(edit !== undefined);
		await edit.set({ on }, ctx);
	});
}

it("keeps today's alerts when the auto-resume switch is off", async () => {
	await autoResumeOn(false);
	const { session } = await makeSession(world, "Work", [failure(LIMIT(RESET_IN(10_000)))]);
	await sendAsPerson(world, world.owner, session, "Do the work.");
	await poll(() => phone.alerts().length >= 1);
	assert.equal(phone.alerts()[0]!.body, "Failed: the model didn't answer");
	await quiet();
	assert.equal(service.got.length, 1);
});

it("alerts once for a dropped connection, stays silent on the same kind, and finishes as today", async () => {
	setEnv("PI_AUTO_RESUME_MINUTE_MS", "300");
	setEnv("PI_AUTO_RESUME_SECOND_MS", "10");
	const dropped = "the link closed";
	const { session } = await makeSession(world, "Work", [failure(dropped), failure(dropped), "All done."]);
	await sendAsPerson(world, world.owner, session, "Do the work.");
	await poll(() => phone.alerts().length >= 1);
	assert.equal(phone.alerts()[0]!.body, "Failed: the model didn't answer");
	assert.doesNotMatch(phone.alerts()[0]!.body!, /Paused until /);
	const firstRow = await waitRow(world, session, (row) => row?.state === "waiting");
	assert.ok(firstRow !== null);
	const retried = await waitRow(
		world,
		session,
		(row) => row !== null && row.task > firstRow.task && row.state === "waiting",
	);
	assert.ok(retried !== null, "the automatic retry failed at the connection again");
	await quiet();
	assert.equal(service.got.length, 1, "no alert for the same kind of trouble again");
	await poll(() => phone.alerts().length >= 2);
	assert.equal(phone.alerts()[1]!.body, "Finished: All done.");
	await quiet();
	assert.equal(service.got.length, 2);
});

it("alerts when a trouble retry hits another kind of failure", async () => {
	setEnv("PI_AUTO_RESUME_MINUTE_MS", "400");
	setEnv("PI_AUTO_RESUME_SECOND_MS", "10");
	const dropped = "the link closed";
	const overload = "HTTP 529 from the gateway";
	const { session } = await makeSession(world, "Work", [failure(dropped), failure(overload), "Never reached."]);
	await sendAsPerson(world, world.owner, session, "Do the work.");
	await poll(() => phone.alerts().length >= 1);
	assert.equal(phone.alerts()[0]!.body, "Failed: the model didn't answer");
	await poll(() => phone.alerts().length >= 2);
	assert.equal(phone.alerts()[1]!.body, "Failed: the model didn't answer");
	await quiet();
	assert.equal(service.got.length, 2, "trouble then overload alerts again");
});

it("sends one stopped alert when a dropped connection gives up after 8 tries", async () => {
	const dropped = "the link closed";
	const { session } = await makeSession(world, "Work", [
		...Array.from({ length: 9 }, () => failure(dropped)),
		"Never reached in this test.",
	]);
	setEnv("PI_AUTO_RESUME_MINUTE_MS", "30");
	await sendAsPerson(world, world.owner, session, "Do the work.");
	await poll(() => phone.alerts().length >= 1);
	assert.equal(phone.alerts()[0]!.body, "Failed: the model didn't answer");
	const deadline = Date.now() + 180_000;
	let row = await rowOf(world, session);
	while (row?.state !== "blocked" && Date.now() < deadline) {
		await sleep(50);
		row = await rowOf(world, session);
	}
	assert.equal(row?.state, "blocked");
	assert.equal(row?.attempts, 8);
	await poll(() => phone.alerts().length >= 2);
	assert.equal(phone.alerts()[1]!.body, "Stopped: couldn't resume; needs you");
	await quiet();
	assert.equal(service.got.length, 2, "one failed alert for the first connection failure and one stopped alert");
});

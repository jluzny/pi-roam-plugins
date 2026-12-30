// Alerts together with auto-resume, in a real session worker: one alert for a limit, silence on a retry that fails at
// the limit again, one alert when auto-resume gives up, and today's alerts for everything else.

import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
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
import { AutoResumeSettings } from "../../auto-resume/plugin/contract.ts";
import {
	as,
	makeSession,
	rowOf,
	sendAsPerson,
	setEnv,
	sleep,
	startWorld,
	stopWorld,
	type World,
	waitRow,
} from "../../auto-resume/test/fixture.ts";
import { Alerts } from "../plugin/contract.ts";
import { type PushService, pushService, testBrowser } from "./push-service.ts";

const ALERTS_ROOT = fileURLToPath(new URL("../plugin/", import.meta.url));
const ALERTS_FAKE_PUSH = fileURLToPath(new URL("./fake-push/", import.meta.url));
const AUTO_ROOT = fileURLToPath(new URL("../../auto-resume/plugin/", import.meta.url));

const failure = (errorMessage: string) => `!error ${errorMessage}`;
const LIMIT = (extra = "") =>
	`429 GoUsageLimitError: You have reached your monthly usage limit. Limit: monthly.${extra} Use balance to continue.`;
const RESET_IN = (ms: number) => ` resets_at: "${new Date(epochNow() + ms).toISOString()}".`;

let world: World;
let service: PushService;
let phone: ReturnType<typeof testBrowser>;
let copiedAuto: string;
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
	// Two plugin folders cannot both be named `plugin` in one test server; the copy gives auto-resume a name of its own.
	copiedAuto = await mkdtemp(join(tmpdir(), "auto-resume-loaded-"));
	await cp(AUTO_ROOT, copiedAuto, { recursive: true });
	await rm(join(copiedAuto, "node_modules"), { recursive: true, force: true });
	await mkdir(join(copiedAuto, "node_modules"), { recursive: true });
	await cp(join(AUTO_ROOT, "node_modules", "pi-alerts"), join(copiedAuto, "node_modules", "pi-alerts"), {
		recursive: true,
	});
	world = await startWorld([ALERTS_ROOT, ALERTS_FAKE_PUSH], { root: copiedAuto, usage: false });
	setEnv("PI_AUTO_RESUME_MINUTE_MS", "20");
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

async function poll(done: () => boolean | Promise<boolean>, tries = 500): Promise<void> {
	for (let i = 0; i < tries; i++) {
		if (await done()) return;
		await sleep(20);
	}
	assert.fail("nothing came");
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
	await rm(copiedAuto, { recursive: true, force: true });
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
	const deadline = Date.now() + 12_000;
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

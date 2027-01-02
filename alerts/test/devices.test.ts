// Devices and the server itself: endpoints refused or gone, what survives a restart, and the worker's script.
import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import { Alerts, SessionEvents } from "../plugin/contract.ts";
import { WORKER_PATH } from "../plugin/service-worker.ts";
import {
	alertsIn,
	as,
	closePages,
	devicesOf,
	finished,
	h,
	holding,
	mine,
	owner,
	phone,
	report,
	restartServer,
	service,
	setUp,
	signedIn,
	t,
	tearDown,
} from "./fixture.ts";
import { checkVapid, testBrowser } from "./push-service.ts";

beforeEach(setUp);
afterEach(tearDown);

it("drops a device its service or its sign-in gave up, and says why one failed", async () => {
	const other = await signedIn(owner);
	const laptop = testBrowser(service, "/laptop", "Edge · Windows");
	await other.host.root(async (ctx) => (await alertsIn(ctx)).add(laptop.device, ctx), context);
	service.answer("/phone", 403);
	await report(finished("one"));
	assert.equal(laptop.alerts().length, 1);
	const failed = (await devicesOf(owner)).find(({ name }) => name === phone.device.name)!;
	assert.equal(failed.problem, "403");
	service.answer("/phone", 410);
	assert.deepEqual(await mine(owner, (alerts, ctx) => alerts.test({ device: failed.device }, ctx)), { kind: "gone" });
	assert.deepEqual(
		(await devicesOf(owner)).map(({ name }) => name),
		["Edge · Windows"],
	);
	await t.host.root(
		async (ctx) => (await ctx.get(SignIns, {})).revoke({ person: owner.person, signIn: other.signIn }, ctx),
		context,
	);
	await report(finished("two"));
	assert.equal(laptop.alerts().length, 1, "signed out");
	await other.host.close(context);
	assert.deepEqual(await devicesOf(owner), []);
});

it("refuses endpoints on this machine or network, and callers of the wrong kind", async () => {
	for (const endpoint of [
		"http://127.0.0.1:1/x",
		"https://127.0.0.1/x",
		"https://router.lan/x",
		"http://push.example.net/x",
	])
		await assert.rejects(
			mine(owner, (alerts, ctx) => alerts.add({ ...phone.device, endpoint }, ctx)),
			endpoint,
		);
	await assert.rejects(mine(owner, (alerts, ctx) => alerts.add({ ...phone.device, p256dh: "AAAA" }, ctx)));
	assert.equal((await devicesOf(owner)).length, 1);
	await assert.rejects(
		as(owner, async (ctx) => (await ctx.get(SessionEvents, {})).report(finished("one"), ctx)),
		"a person reports nothing",
	);
	await assert.rejects(
		h.host.root(async (ctx) => (await ctx.get(Alerts, {})).key({}, ctx), context),
		"nor an agent",
	);
});

it("keeps its key, its devices and what it told over a restart, the key only in the vault", async () => {
	const key = await mine(owner, (alerts, ctx) => alerts.key({}, ctx));
	await report(finished("one"));
	const { session } = h;
	await h.close(context);
	await closePages();
	const next = await restartServer();
	const worker = await next.client({ kind: "worker", session } as never, context);
	await worker.root(async (ctx) => (await ctx.get(SessionEvents, {})).report(finished("one"), ctx), context);
	assert.equal(service.got.length, 1, "told before the restart");
	await worker.root(async (ctx) => (await ctx.get(SessionEvents, {})).report(finished("two"), ctx), context);
	assert.equal(service.got.length, 2);
	assert.equal(await mine(owner, (alerts, ctx) => alerts.key({}, ctx)), key);
	assert.equal(checkVapid(service.got[1]!.headers.authorization!).key, key);
	// The public key is stored in the open; a private key's JWK is nowhere.
	assert.notDeepEqual(await holding(t.dataDir, key), []);
	assert.deepEqual(await holding(t.dataDir, '"d":"'), []);
});

it("serves the worker's script to anyone, as a script no sandbox confines", async () => {
	const answer = await fetch(`http://127.0.0.1:${t.port}${WORKER_PATH}`);
	assert.equal(answer.status, 200);
	assert.match(answer.headers.get("content-type") ?? "", /^text\/javascript/);
	assert.doesNotMatch(answer.headers.get("content-security-policy") ?? "", /sandbox/);
	assert.match(await answer.text(), /showNotification/);
});

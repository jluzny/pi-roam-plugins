// Alerts for what an agent does in a run: a question it asks, and work long enough that a person would leave it.
import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { BACKGROUND_CONTEXT as context, epochNow, RequestInbox, type SessionId } from "@earendil-works/pi-roam/v1";
import { Notice } from "../plugin/contract.server.ts";
import { AlertStore } from "../plugin/store.ts";
import {
	ASK,
	as,
	call,
	came,
	h,
	mine,
	owner,
	phone,
	quiet,
	report,
	say,
	service,
	setUp,
	TEST_FINISHED_AFTER_MS,
	t,
	tearDown,
} from "./fixture.ts";
import { checkVapid } from "./push-service.ts";

beforeEach(setUp);
afterEach(tearDown);

it("alerts once when an agent asks, and not again when it ends its turn or the worker restarts", async () => {
	h.respond([
		call(`return await tools.${ASK}({ question: "Which **branch** should I use?\\nMore below." });`),
		say("I asked."),
	]);
	assert.equal((await h.ask("Go.", context)).status, "done");
	await came(1);
	const [alert] = phone.alerts();
	// The words themselves come from the worker that made the call: here the test's, while the server forks its own to
	// place the card. `browser.test.ts` has them from one real worker.
	assert.match(alert!.body!, /^Has a question/);
	assert.equal(alert!.path, `/at/w/${h.session}`);
	assert.notEqual(alert!.title, "Pi", "the session's name");
	const { headers } = service.got[0]!;
	assert.equal(headers["content-encoding"], "aes128gcm");
	assert.equal(headers.urgency, "high");
	assert.ok(Number(headers.ttl) > 0);
	assert.match(String(headers.topic), /^[\w-]{1,32}$/);
	const { key, claims } = checkVapid(headers.authorization!);
	assert.equal(claims.aud, service.origin);
	assert.equal(key, await mine(owner, (alerts, ctx) => alerts.key({}, ctx)));
	await h.restart(context);
	await h.harness(context);
	await quiet();
	assert.equal(service.got.length, 1);
	const [row] = await as(
		owner,
		async (ctx) => (await (await ctx.get(RequestInbox, {})).actionablePage({ limit: 5 }, ctx)).rows,
	);
	await report({ kind: "needsYou", event: `request:${row!.request}`, at: epochNow() });
	assert.equal(service.got.length, 1, "the same event told again");
});

it("alerts for a finish only after work a person would leave", async () => {
	h.respond([say("Quick.")]);
	await h.ask("Go.", context);
	await quiet();
	assert.equal(service.got.length, 0);
	h.respond([
		async () => {
			await new Promise((resolve) => setTimeout(resolve, TEST_FINISHED_AFTER_MS + 300));
			return say("## Done: all tests pass\n\nDetails.");
		},
	]);
	await h.ask("Take your time.", context);
	await came(1);
	assert.equal(phone.alerts()[0]!.body, "Finished: Done: all tests pass");
});

it("keeps the other event key open when the session lookup fails before pushing", async () => {
	const session = "missing-session" as SessionId;
	const event = { kind: "failed" as const, event: "limit:1", at: epochNow(), reason: "model_error" };
	await t.host.root(async (ctx) => {
		const notice = await ctx.get(Notice, {});
		await notice.send({ session, event, also: "run:1" }, ctx);
	}, context);
	const used = await t.host.root(async (ctx) => {
		const store = await ctx.get(AlertStore, {});
		return {
			event: !(await store.first({ key: `${session}/${event.event}` }, ctx)),
			also: !(await store.first({ key: `${session}/run:1` }, ctx)),
		};
	}, context);
	assert.equal(service.got.length, 0, "nothing was pushed");
	assert.equal(used.event, true, "the event key was recorded before the lookup");
	assert.equal(used.also, false, "the other event key is still open for its own alert");
});

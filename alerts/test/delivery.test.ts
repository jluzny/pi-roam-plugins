// Which alerts go out and to whom: failures, what a person chose and may read, an open session, an agent's own message.
import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { BACKGROUND_CONTEXT as context, epochNow, until } from "@earendil-works/pi-roam/v1";
import { person, within } from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage } from "@earendil-works/pi-roam/v1/worker";
import { Watching } from "../plugin/contract.ts";
import {
	as,
	call,
	came,
	devicesOf,
	finished,
	h,
	mine,
	owner,
	phone,
	poll,
	quiet,
	report,
	SPAWN,
	say,
	service,
	setUp,
	t,
	tearDown,
} from "./fixture.ts";
import { testBrowser } from "./push-service.ts";

beforeEach(setUp);
afterEach(tearDown);

it("alerts for a failure, not for a subagent's", async () => {
	const failure = () => fauxAssistantMessage([], { stopReason: "error", errorMessage: "secret-in-an-error" });
	// The helper starts fresh, without the main conversation's words. A failed request is tried again, so it always fails.
	const step = (request: unknown) => {
		const text = JSON.stringify(request);
		if (!text.includes("MAIN")) return failure();
		return text.includes("helper")
			? say("The helper failed.")
			: call(`return await tools.${SPAWN}({ name: "helper", task: "Fail.", once: true }).catch(String);`);
	};
	h.respond(Array.from({ length: 12 }, () => step));
	await h.ask("MAIN: go.", context);
	const answers = h.results().map(({ text }) => text);
	assert.match(answers.join("\n"), /fail|error/i, "the subagent failed");
	await quiet();
	assert.equal(service.got.length, 0, "a subagent's failure");
	h.respond(Array.from({ length: 12 }, failure));
	await h.ask("Fail.", context);
	await came(1);
	assert.equal(phone.alerts()[0]!.body, "Failed: the model didn't answer");
});

it("alerts for a usage limit as today when auto-resume is not loaded", async () => {
	const limit = fauxAssistantMessage([], {
		stopReason: "error",
		errorMessage:
			"429 GoUsageLimitError: You have reached your monthly usage limit. Limit: monthly. Use balance to continue.",
	});
	h.respond([limit]);
	await h.ask("Fail at the limit.", context);
	await came(1);
	assert.equal(phone.alerts()[0]!.body, "Failed: the model didn't answer");
	await quiet();
	assert.equal(service.got.length, 1);
});

it("keeps to what a person chose, and to who may read", async () => {
	const eve = await person(t, { name: "Eve" }, context);
	const hers = testBrowser(service, "/eve", "Firefox");
	await mine(eve, (alerts, ctx) => alerts.add(hers.device, ctx));
	await report(finished("one", "The answer"));
	assert.equal(phone.alerts().length, 1);
	assert.deepEqual(hers.alerts(), [], "no access to the session");

	await mine(owner, (alerts, ctx) => alerts.choose({ hideDetails: true }, ctx));
	await report(finished("two", "The answer"));
	const last = phone.alerts().at(-1)!;
	assert.deepEqual([last.title, last.body], ["Pi", "Finished"]);

	await mine(owner, (alerts, ctx) => alerts.choose({ finished: false }, ctx));
	await report(finished("three"));
	assert.equal(phone.alerts().length, 2, "switched off");
	await report({ kind: "failed", event: "four", at: epochNow(), reason: "model_error" });
	assert.equal(phone.alerts().length, 3);
	await report({ ...finished("five"), kind: "failed", at: (epochNow() - 60 * 60 * 1000) as never });
	assert.equal(phone.alerts().length, 3, "no news");

	// Another person's device is nobody else's to remove or test.
	const [device] = await devicesOf(eve);
	await mine(owner, (alerts, ctx) => alerts.remove({ device: device!.device }, ctx));
	assert.equal((await devicesOf(eve)).length, 1);
	await assert.rejects(mine(owner, (alerts, ctx) => alerts.test({ device: device!.device }, ctx)));
	assert.ok(!JSON.stringify(await devicesOf(eve)).includes(service.origin), "no endpoint in a page");
	await assert.rejects(
		mine(eve, (alerts, ctx) => alerts.add({ ...hers.device, endpoint: phone.device.endpoint }, ctx)),
		"an endpoint without its keys",
	);
});

it("says nothing about a session its person looks at", async () => {
	await as(owner, async (ctx) => {
		const held = await ctx.get(Watching, { workspace: h.session });
		await until(held.state, ({ kind }) => kind === "live", within("the hold", ctx));
		await report(finished("one"));
		assert.equal(service.got.length, 0);
	});
	// The hold ends with its page's link a moment later.
	await poll(async () => {
		await report(finished(`after-${epochNow()}`));
		return service.got.length > 0;
	});
});

it("sends an agent's own message, also to who looks at the session, ten at most", async () => {
	const eve = await person(t, { name: "Eve" }, context);
	const other = testBrowser(service, "/eve", "Safari · Mac");
	await mine(eve, (alerts, ctx) => alerts.add(other.device, ctx));
	const send = "return await tools.jluzny__alerts__tools__send";
	await as(owner, async (ctx) => {
		const held = await ctx.get(Watching, { workspace: h.session });
		await until(held.state, ({ kind }) => kind === "live", within("the hold", ctx));
		h.respond([call(`${send}({ title: "Build", text: "It is green." });`), say("Sent.")]);
		await h.ask("Alert me.", context);
		await came(1);
	});
	const [alert] = phone.alerts();
	assert.equal(alert!.title, "Build");
	assert.equal(alert!.body, "It is green.");
	assert.equal(alert!.path, `/at/w/${h.session}`);
	assert.match(
		h
			.results()
			.map(({ text }) => text)
			.join(),
		/Chrome · Android/,
	);
	h.respond([
		call(`for (let i = 0; i < 10; i++) await tools.jluzny__alerts__tools__send({ text: "Again " + i });`),
		say("Done."),
	]);
	await h.ask("More.", context);
	assert.match(
		h
			.results()
			.map(({ text }) => text)
			.join(),
		/too many/i,
	);
	assert.equal(service.got.length, 10);
	assert.equal(other.alerts().length, 0, "not to who may not write here");
});

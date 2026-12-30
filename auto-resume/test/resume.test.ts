// On a real server with a real session worker: the timer resumes a failed run after a limit, early when the window
// opens early, a person's Resume now skips the wait, and a row survives a server restart.

import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { epochNow, type SessionId, withTicks } from "@earendil-works/pi-roam/v1";
import { within } from "@earendil-works/pi-roam/v1/testing";
import { Pause, ResumeNote } from "../plugin/contract.ts";
import {
	as,
	entriesOf,
	makeFakeProvider,
	makeSession,
	makeSessionWith,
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
	assert.ok(
		entries.some((entry) => entry.kind === ResumeNote.kind),
		"the note was placed",
	);
	const deadline = Date.now() + 8_000;
	while (!entries.some((entry) => JSON.stringify(entry).includes("Continuing.")) && Date.now() < deadline) {
		await sleep(100);
		entries = await entriesOf<{ kind?: string }>(world, world.owner, session);
	}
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

void within;
void (null as unknown as SessionId);

// On a real server: rows wait and stop as they should, without a worker acting (synthetic worker reports and a
// stand-in usage source). Resumes with real workers are in resume.test.ts.

import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import {
	BACKGROUND_CONTEXT as context,
	epochNow,
	epochOf,
	type SessionId,
	until,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import type { ModelId, ProviderId } from "@earendil-works/pi-roam/v1/providers";
import { person, thingsStore, within } from "@earendil-works/pi-roam/v1/testing";
import { AutoResumeSettings, type FailureReport, Pause } from "../plugin/contract.ts";
import {
	as,
	makeSession,
	reportFailure,
	rowOf,
	setEnv,
	setSwitch,
	settingThing,
	setUsage,
	sleep,
	startWorld,
	stopWorld,
	switchOn,
	type World,
	waitRow,
} from "./fixture.ts";
import { OldReports } from "./old-contracts.ts";

let world: World;

beforeEach(async () => {
	world = await startWorld();
});

afterEach(async () => {
	await stopWorld(world);
});

const PROVIDER = "provider-1" as ProviderId;
const MODEL = "model-1" as ModelId;

function report(over: Partial<FailureReport> = {}): FailureReport {
	return {
		conversation: "1" as ConversationKey,
		task: 1,
		first: 1,
		byPerson: true,
		provider: PROVIDER,
		model: MODEL,
		failedAt: epochNow(),
		...over,
	};
}

async function makeIdleSession(): Promise<{ readonly session: SessionId; readonly workspace: WorkspaceId }> {
	const made = await makeSession(world, "Work", []);
	return { session: made.session, workspace: made.workspace };
}

it("takes a new reset while closed without counting an attempt", async () => {
	const { session } = await makeIdleSession();
	const closed = epochOf(epochNow() + 60_000);
	setUsage(async () => ({ kind: "closed", resetAt: closed }));
	await reportFailure(world, session, report({ resetAt: epochOf(epochNow() + 400) }));
	const row = await waitRow(world, session, (r) => r != null && r.resetAt === closed);
	assert.ok(row !== null);
	assert.equal(row.attempts, 0, "a closed known window counts no attempt");
	assert.equal(row.seenClosed, true);
	assert.equal(row.state, "waiting");
	assert.equal(row.sendAt, closed + 30);
});

it("stops after 8 looks while closed with no reset known", async () => {
	setEnv("PI_AUTO_RESUME_MINUTE_MS", "1");
	setEnv("PI_AUTO_RESUME_SECOND_MS", "0.5");
	const { session } = await makeIdleSession();
	let reads = 0;
	setUsage(async () => {
		reads++;
		return { kind: "closed" };
	});
	await reportFailure(world, session, report());
	const blocked = await waitRow(world, session, (r) => r?.state === "blocked");
	assert.ok(blocked !== null);
	assert.equal(blocked.attempts, 8);
	assert.equal(blocked.resetAt, 0);
	assert.ok(reads >= 8);
	await sleep(200);
	assert.equal((await rowOf(world, session))?.attempts, 8, "no more tries once blocked");
});

it("a failure in one provider and model leaves another lane's send time alone", async () => {
	const a = await makeIdleSession();
	const b = await makeIdleSession();
	const closed = epochOf(epochNow() + 60_000);
	setUsage(async () => ({ kind: "closed", resetAt: closed }));
	await reportFailure(
		world,
		b.session,
		report({ task: 1, provider: "provider-b" as ProviderId, model: "model-b" as ModelId }),
	);
	const before = await waitRow(world, b.session, (r) => r?.seenClosed === true);
	assert.ok(before !== null);
	const day = 24 * 60 * 60 * 1000;
	await reportFailure(
		world,
		a.session,
		report({
			task: 1,
			provider: "provider-a" as ProviderId,
			model: "model-a" as ModelId,
			resetAt: epochOf(epochNow() + 18 * day),
		}),
	);
	await waitRow(world, a.session, (r) => r?.task === 1);
	const after = await rowOf(world, b.session);
	assert.ok(after !== null);
	assert.equal(after.sendAt, before.sendAt, "another provider and model must not delay this row");
});

it("caches a provider's windows once and evaluates them for each model", async () => {
	setEnv("PI_AUTO_RESUME_SECOND_MS", "1000");
	const a = await makeIdleSession();
	const b = await makeIdleSession();
	const provider = "provider-shared" as ProviderId;
	const reset = epochOf(epochNow() + 10 * 24 * 60 * 60 * 1000);
	let reads = 0;
	Reflect.set(globalThis, "autoResumeFakeUsage", async () => {
		reads++;
		return {
			kind: "windows",
			windows: [
				{ percent: 100, reset, scope: { model: { display_name: "Opus" } } },
				{ percent: 10, scope: null },
			],
		};
	});
	const old = epochOf(epochNow() - 10_000);
	await reportFailure(world, a.session, report({ provider, model: "sonnet-model" as ModelId, failedAt: old }));
	const open = await waitRow(world, a.session, (r) => r != null);
	assert.ok(open !== null);
	assert.equal(open.resetAt, 0, "Sonnet's open session window leaves it unsent");
	await reportFailure(world, b.session, report({ provider, model: "opus-model" as ModelId, failedAt: old }));
	const closed = await waitRow(world, b.session, (r) => r != null);
	assert.ok(closed !== null);
	assert.equal(closed.seenClosed, true, "Opus's spent scoped window is seen for Opus");
	assert.equal(closed.resetAt, reset, "Opus's reset is kept");
	assert.equal(reads, 1, "the provider's windows were read once");
});

it("times out a worker hold that cannot start in time and gives the attempt back", async () => {
	setEnv("PI_AUTO_RESUME_GO_MS", "5");
	setEnv("PI_AUTO_RESUME_SECOND_MS", "1000");
	const { session } = await makeIdleSession();
	await reportFailure(world, session, report());
	await sleep(500);
	const after = await rowOf(world, session);
	assert.ok(after !== null, "the row stays after the unreached attempt");
	assert.equal(after.state, "waiting");
	assert.equal(after.attempts, 0, "an unreached worker gives the attempt back");
	assert.ok(after.throws >= 1, "and spaces the next try out");
});

it("does not block an 18-day-old row after one unreached try", async () => {
	setEnv("PI_AUTO_RESUME_GO_MS", "5");
	setEnv("PI_AUTO_RESUME_SECOND_MS", "1000");
	setUsage(async () => ({ kind: "open" }));
	const { session } = await makeIdleSession();
	await reportFailure(world, session, report({ failedAt: epochOf(epochNow() - 18 * 24 * 60 * 60 * 1000) }));
	await sleep(500);
	const after = await rowOf(world, session);
	assert.ok(after !== null, "the row stays visible");
	assert.equal(after.state, "waiting");
	assert.equal(after.attempts, 0, "the unreachable attempt was given back");
	assert.equal(after.throws, 1);
});

it("ignores a report for a task older than the row and does not restore a cancelled one", async () => {
	const { session } = await makeIdleSession();
	const closed = epochOf(epochNow() + 60_000);
	setUsage(async () => ({ kind: "closed", resetAt: closed }));
	await reportFailure(world, session, report({ task: 5, failedAt: epochOf(epochNow() - 1000) }));
	await waitRow(world, session, (r) => r?.task === 5);
	await reportFailure(world, session, report({ task: 3, failedAt: epochOf(epochNow() - 1000) }));
	await sleep(100);
	assert.equal((await rowOf(world, session))?.task, 5, "a stale task leaves the newer row alone");

	await as(world, world.owner, async (ctx) => {
		const ref = await ctx.get(Pause, { session, conversation: "1" as ConversationKey });
		await withTicks(ref, "send")!.cancel(ctx);
	});
	await waitRow(world, session, (r) => r === null);
	await reportFailure(world, session, report({ task: 5, failedAt: epochOf(epochNow() - 1000) }));
	await sleep(100);
	assert.equal(await rowOf(world, session), null, "a retried report does not bring back a cancelled row");
});

it("deletes a row on Cancel, on switching off, archive and removal", async () => {
	const { session, workspace } = await makeIdleSession();
	const closed = epochOf(epochNow() + 60_000);
	setUsage(async () => ({ kind: "closed", resetAt: closed }));

	await reportFailure(world, session, report({ task: 1 }));
	await waitRow(world, session, (r) => r != null);
	await as(world, world.owner, async (ctx) => {
		const ref = await ctx.get(Pause, { session, conversation: "1" as ConversationKey });
		const send = withTicks(ref, "send");
		assert.ok(send !== undefined);
		await send.cancel(ctx);
	});
	await waitRow(world, session, (r) => r === null);

	await reportFailure(world, session, report({ task: 2 }));
	await waitRow(world, session, (r) => r?.task === 2);
	await setSwitch(world, world.owner, false);
	await waitRow(world, session, (r) => r === null);
	assert.equal(await switchOn(world), false);
	await setSwitch(world, world.owner, true);

	await reportFailure(world, session, report({ task: 3 }));
	await waitRow(world, session, (r) => r?.task === 3);
	const store = await thingsStore(world.t.host, context);
	await store.setArchived({ parent: world.home, workspace, archived: true }, context);
	await waitRow(world, session, (r) => r === null);

	await store.setArchived({ parent: world.home, workspace, archived: false }, context);
	await reportFailure(world, session, report({ task: 4 }));
	await waitRow(world, session, (r) => r?.task === 4);
	await store.removeWorkspace({ workspace }, context);
	await waitRow(world, session, (r) => r === null);
});

it("lets a viewer read the row but not act, and lets no agent or viewer change the setting", async () => {
	const { session } = await makeIdleSession();
	const closed = epochOf(epochNow() + 60_000);
	setUsage(async () => ({ kind: "closed", resetAt: closed }));
	await reportFailure(world, session, report());
	await waitRow(world, session, (r) => r != null);

	const vera = await person(world.t, { name: "Vera", in: [world.home], role: "viewer" }, context);
	const seen = await as(world, vera, async (ctx) => {
		const ref = await ctx.get(Pause, { session, conversation: "1" as ConversationKey });
		const row = await until(ref.row!, (value) => value != null, within("the pause", ctx));
		return { row, send: withTicks(ref, "send") };
	});
	assert.ok(seen.row !== null, "a viewer reads the pause");
	assert.equal(seen.send, undefined, "a viewer cannot press the buttons");
	await assert.rejects(
		as(world, vera, async (ctx) => {
			const ref = await ctx.get(Pause, { session, conversation: "1" as ConversationKey });
			await ref.resumeNow!(ctx);
		}),
		"a viewer's call is refused",
	);

	const { thing, pi } = await settingThing(world);
	await assert.rejects(
		as(world, vera, async (ctx) => {
			const ref = await ctx.get(AutoResumeSettings.contract, { workspace: pi, thing });
			assert.equal(withTicks(ref, "edit"), undefined, "a viewer has no Edit");
			await ref.set!({ on: false }, ctx);
		}),
		"a viewer cannot change the setting",
	);
	const worker = await world.t.client({ kind: "worker", session }, context);
	await assert.rejects(
		worker.root(async (ctx) => {
			const ref = await ctx.get(AutoResumeSettings.contract, { workspace: pi, thing });
			assert.equal(withTicks(ref, "edit"), undefined, "an agent has no Edit");
			await ref.set!({ on: false }, ctx);
		}, context),
		"an agent cannot change the setting",
	);
	assert.equal(await switchOn(world), true, "the setting is still on");
});

it("waits 1 minute for a trouble row without reading usage and with no reset", async () => {
	setEnv("PI_AUTO_RESUME_MINUTE_MS", "1000");
	let reads = 0;
	setUsage(async () => {
		reads++;
		return { kind: "open" };
	});
	const { session } = await makeIdleSession();
	const before = epochNow();
	await reportFailure(
		world,
		session,
		report({
			failedAt: before,
			resetAt: epochOf(before + 60_000),
			verdict: "trouble",
			cause: "connection",
		} as Partial<FailureReport>),
	);
	const row = await waitRow(world, session, (r) => r != null);
	assert.ok(row !== null);
	assert.equal(row.state, "waiting");
	assert.equal(row.resetAt, 0, "a trouble row never keeps a stated reset");
	assert.ok(row.sendAt >= before + 1000, "1 minute = 1000 ms at this timing");
	assert.ok(row.sendAt < before + 1600, "not the 5 minute limit interval");
	await sleep(100);
	assert.equal(reads, 0, "no usage read is made for a trouble row");
	assert.equal((await rowOf(world, session))?.attempts, 0);
});

it("accepts a version 1 worker's failure report", async () => {
	const { session } = await makeIdleSession();
	const reset = epochOf(epochNow() + 60_000);
	const worker = await world.t.client({ kind: "worker", session }, context);
	await worker.root(async (ctx) => {
		const reports = await ctx.get(OldReports, {});
		await reports.failed(
			{
				conversation: "1" as ConversationKey,
				task: 1,
				first: 1,
				byPerson: true,
				provider: PROVIDER,
				model: MODEL,
				failedAt: epochOf(epochNow()),
				resetAt: reset,
				verdict: "limit",
			},
			ctx,
		);
	}, context);
	const row = await waitRow(world, session, (r) => r != null);
	assert.ok(row !== null);
	assert.equal(row.resetAt, reset, "the version 1 report reached the new store");
	assert.equal(row.state, "waiting");
});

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

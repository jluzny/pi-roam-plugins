// On a real server: the reserve's setting (percent and marked places), the gate's active and pass, holds, the lanes
// at the reset, the shared read and its cadence, and who is refused.

import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import {
	BACKGROUND_CONTEXT as context,
	type EpochMs,
	epochNow,
	epochOf,
	type Host,
	type PiRoamPrincipal,
	type Reference,
	type SessionId,
	until,
	type Watchable,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import type { ModelId, ProviderId } from "@earendil-works/pi-roam/v1/providers";
import { ids, type PagePerson, person, thingsStore, within } from "@earendil-works/pi-roam/v1/testing";
import {
	type AskAnswer,
	AutoResumeSettings,
	type FailureReport,
	Gate,
	Held,
	type HeldView,
	type UsageReport,
} from "../plugin/contract.ts";
import { AutoResumeStore } from "../plugin/store.ts";
import { FAKE_MODEL } from "./fake-model/contract.ts";
import {
	as,
	makeSession,
	reportFailure,
	restartWorld,
	rowOf,
	setEnv,
	settingThing,
	setUsageRaw,
	sleep,
	startWorld,
	stopWorld,
	type World,
} from "./fixture.ts";

let world: World;

beforeEach(async () => {
	world = await startWorld();
});

afterEach(async () => {
	await stopWorld(world);
});

const MAIN = "1" as ConversationKey;
const OTHER = "2" as ConversationKey;

type GateRef = Reference<typeof Gate>;

async function makeProject(name: string): Promise<WorkspaceId> {
	const store = await thingsStore(world.t.host, context);
	const folder = join(world.folder, name);
	await mkdir(folder, { recursive: true });
	return await store.makeWorkspace(
		{
			kind: Project.name,
			workspace: store.pi,
			name,
			input: { folder: ids.folder(folder) },
			by: { kind: "person", person: world.owner.person },
		},
		context,
	);
}

async function editSetting(
	run: (
		edit: {
			set(args: { on: boolean }, ctx: never): Promise<null>;
			setReserve(args: { percent: number }, ctx: never): Promise<null>;
			setOperational(args: { workspace: WorkspaceId; on: boolean }, ctx: never): Promise<null>;
			check(args: object, ctx: never): Promise<UsageReport>;
		},
		ctx: never,
	) => Promise<void>,
	who: PagePerson = world.owner,
): Promise<void> {
	const { thing, pi } = await settingThing(world);
	await as(world, who, async (ctx) => {
		const ref = await ctx.get(AutoResumeSettings.contract, { workspace: pi, thing });
		const edit = withTicks(ref, "edit");
		if (edit === undefined) throw new Error("no edit tick");
		await run(edit as never, ctx as never);
	});
}

async function setReserve(percent: number, who: PagePerson = world.owner): Promise<void> {
	await editSetting(async (edit, ctx) => {
		await edit.setReserve({ percent }, ctx);
	}, who);
}

async function setMark(workspace: WorkspaceId, on: boolean, who: PagePerson = world.owner): Promise<void> {
	await editSetting(async (edit, ctx) => {
		await edit.setOperational({ workspace, on }, ctx);
	}, who);
}

async function setSwitch(on: boolean): Promise<void> {
	await editSetting(async (edit, ctx) => {
		await edit.set({ on }, ctx);
	});
}

async function settingState(who: PagePerson = world.owner) {
	const { thing, pi } = await settingThing(world);
	return as(world, who, async (ctx) => {
		const ref = await ctx.get(AutoResumeSettings.contract, { workspace: pi, thing });
		const read = withTicks(ref, "read");
		if (read === undefined) throw new Error("no read tick");
		const on = await until(read.on, (value) => typeof value === "boolean", within("the switch", ctx));
		const reserve = await until(read.reserve, (value) => typeof value === "number", within("the reserve", ctx));
		const operational = await until(
			read.operational,
			(value) => Array.isArray(value),
			within("the operational places", ctx),
		);
		return { on, reserve, operational };
	});
}

async function openGate(
	session: SessionId,
): Promise<{ readonly client: Host<PiRoamPrincipal>; readonly gate: GateRef }> {
	const client = await world.t.client({ kind: "worker", session }, context);
	const gate = await client.get(Gate, {}, context);
	return { client, gate };
}

/** Waits until the gate's live `active` is `expected`. */
async function activeIs(gate: GateRef, expected: boolean): Promise<void> {
	await until(
		gate.active as unknown as Watchable<boolean | undefined>,
		(value) => value === expected,
		within(`the gate's active to be ${expected}`, context),
	);
}

async function gatePass(gate: GateRef): Promise<number> {
	const value = await until(
		gate.pass as unknown as Watchable<number | undefined>,
		(v) => typeof v === "number",
		within("the gate's pass", context),
	);
	return value as number;
}

async function heldState(session: SessionId): Promise<HeldView | null> {
	return world.t.host.root(async (ctx) => {
		const ref = await ctx.get(Held, { session });
		const value = await until(
			ref.held as unknown as Watchable<HeldView | null | undefined>,
			(v) => v !== undefined,
			within("the held state", ctx),
		);
		return (value ?? null) as HeldView | null;
	}, context);
}

async function waitHeld(session: SessionId, holds: (held: HeldView | null) => boolean): Promise<HeldView | null> {
	return world.t.host.root(async (ctx) => {
		const ref = await ctx.get(Held, { session });
		const value = await until(
			ref.held as unknown as Watchable<HeldView | null | undefined>,
			(v) => v !== undefined && holds(v),
			within("the held state", ctx),
		);
		return (value ?? null) as HeldView | null;
	}, context);
}

/** The reserve's stored readings, as the store holds them. */
async function readingsNow(): Promise<
	Readonly<Record<string, { readonly percent: number; readonly resetAt: number; readonly readAt: number }>>
> {
	return world.t.host.root(async (ctx) => (await ctx.get(AutoResumeStore, {})).readings.value, context);
}

/** One fresh shared provider read through the store. */
async function readNow(provider: ProviderId) {
	return world.t.host.root(async (ctx) => {
		const store = await ctx.get(AutoResumeStore, {});
		return store.readShared({ provider, maxAge: 0 }, ctx);
	}, context);
}

/** Speaks a provider's 5-hour window: percent used and when it resets. */
function usage(percent: number, resetAt: number): void {
	setUsageRaw(async () => ({
		kind: "windows",
		windows: [{ percent, reset: resetAt, span: "fiveHour" as const }],
	}));
}

const askArgs = (conversation: ConversationKey, provider: ProviderId, model: ModelId = FAKE_MODEL) => ({
	conversation,
	provider,
	model,
});

/** Asks until the first background read landed; a reading at or over the line then holds. */
async function askUntilHeld(
	gate: GateRef,
	provider: ProviderId,
	conversation: ConversationKey = MAIN,
): Promise<AskAnswer> {
	const deadline = Date.now() + 3_000;
	for (;;) {
		const answer = await gate.ask(askArgs(conversation, provider), context);
		if (answer.kind === "hold") return answer;
		if (Date.now() >= deadline) assert.fail("the reading never held");
		await sleep(10);
	}
}

it("only an owner edits the reserve's percent and marks; a viewer and an agent are refused", async () => {
	const project = await makeProject("Ops");
	await setReserve(20);
	await setMark(project, true);
	let state = await settingState();
	assert.equal(state.on, true);
	assert.equal(state.reserve, 20);
	assert.deepEqual(state.operational, [project]);
	await setMark(project, false);
	state = await settingState();
	assert.deepEqual(state.operational, []);

	const { thing, pi } = await settingThing(world);
	const vera = await person(world.t, { name: "Vera", in: [pi, world.home], role: "viewer" }, context);
	const read = await as(world, vera, async (ctx) => {
		const ref = await ctx.get(AutoResumeSettings.contract, { workspace: pi, thing });
		return { read: withTicks(ref, "read"), edit: withTicks(ref, "edit") };
	});
	assert.ok(read.read !== undefined, "a viewer reads the setting");
	assert.equal(read.edit, undefined, "a viewer has no Edit");
	await assert.rejects(
		as(world, vera, async (ctx) => {
			const ref = await ctx.get(AutoResumeSettings.contract, { workspace: pi, thing });
			await ref.setReserve!({ percent: 10 }, ctx);
		}),
		"a viewer cannot set the percentage",
	);
	await assert.rejects(
		as(world, vera, async (ctx) => {
			const ref = await ctx.get(AutoResumeSettings.contract, { workspace: pi, thing });
			await ref.setOperational!({ workspace: project, on: true }, ctx);
		}),
		"a viewer cannot mark a place",
	);

	const { session } = await makeSession(world, "Work", []);
	const agent = await world.t.client({ kind: "worker", session }, context);
	await assert.rejects(
		agent.root(async (ctx) => {
			const ref = await ctx.get(AutoResumeSettings.contract, { workspace: pi, thing });
			assert.equal(withTicks(ref, "edit"), undefined, "an agent has no Edit");
			await ref.setReserve!({ percent: 10 }, ctx);
		}, context),
		"an agent cannot set the percentage",
	);
	await assert.rejects(
		agent.root(async (ctx) => {
			const ref = await ctx.get(AutoResumeSettings.contract, { workspace: pi, thing });
			await ref.setOperational!({ workspace: project, on: true }, ctx);
		}, context),
		"an agent cannot mark a place",
	);
	assert.equal((await settingState()).reserve, 20, "the refusals changed nothing");
});

it("active is false at 0%, with no mark, with the switch off, and for a marked session or place; marks follow a move", async () => {
	const { session } = await makeSession(world, "Work", []);
	const project = await makeProject("Ops");
	const gate = (await openGate(session)).gate;

	await activeIs(gate, false); // 0% and no mark
	await setReserve(20);
	await activeIs(gate, false); // no place marked
	await setMark(project, true);
	await activeIs(gate, true); // a place marked elsewhere
	await setMark(world.home, true);
	await activeIs(gate, false); // the session's project marked
	await setMark(world.home, false);
	await activeIs(gate, true);
	await setMark(session, true);
	await activeIs(gate, false); // the session itself marked
	await setMark(session, false);
	await activeIs(gate, true);
	await setReserve(0);
	await activeIs(gate, false); // 0%
	await setReserve(20);
	await setSwitch(false);
	await activeIs(gate, false); // switch off
	await setSwitch(true);
	await activeIs(gate, true);

	const store = await thingsStore(world.t.host, context);
	const workspace = session as unknown as WorkspaceId;
	await store.moveWorkspace({ parent: world.home, workspace, to: project }, context);
	await activeIs(gate, false); // moved into the marked project
	await store.moveWorkspace({ parent: project, workspace, to: world.home }, context);
	await activeIs(gate, true); // moved back out
});

it("holds until reset plus margin with the reserve kept, and frees at once on Resume now", async () => {
	const { session, provider } = await makeSession(world, "Work", []);
	const project = await makeProject("Ops");
	await setMark(project, true);
	await setReserve(20);
	const reset = epochNow() + 400;
	usage(90, reset);
	const { gate } = await openGate(session);
	const answer = await askUntilHeld(gate, provider);
	assert.equal(answer.kind, "hold");
	if (answer.kind === "hold") {
		const end = epochNow() + answer.forMs;
		assert.ok(Math.abs(end - (reset + 30)) < 80, `hold ends at reset + 30 s margin, not ${end - reset}`);
		assert.ok(answer.forMs > 0);
	}
	const held = await waitHeld(session, (value) => value !== null);
	assert.ok(held !== null);
	assert.equal(held.percent, 20);
	assert.equal(held.until, reset + 30);

	const again = await gate.ask(askArgs(MAIN, provider), context);
	assert.equal(again.kind, "hold");
	await as(world, world.owner, async (ctx) => {
		const ref = await ctx.get(Held, { session });
		const send = withTicks(ref, "send");
		assert.ok(send !== undefined, "the owner holds Send");
		await send.resumeNow(ctx);
	});
	await waitHeld(session, (value) => value === null);
	assert.equal(await gatePass(gate), reset, "the pass ends with its window");
	assert.deepEqual(await gate.ask(askArgs(MAIN, provider), context), { kind: "go" });

	// The pass survives a server restart.
	await restartWorld(world);
	const reopened = (await openGate(session)).gate;
	assert.equal(await gatePass(reopened), reset);
	assert.deepEqual(await reopened.ask(askArgs(MAIN, provider), context), { kind: "go" });

	// Past the reset the pass is over: a new window's reading holds the session again.
	await sleep(Math.max(0, reset - epochNow()) + 20);
	usage(90, epochNow() + 400);
	const deadline = Date.now() + 3_000;
	for (;;) {
		const next = await reopened.ask(askArgs(MAIN, provider), context);
		if (next.kind === "hold") break;
		if (Date.now() >= deadline) assert.fail("the new window never held");
		await sleep(10);
	}
	await until(
		reopened.pass as unknown as Watchable<number | undefined>,
		(value) => value === 0,
		within("the ended pass to clear", context),
	);
});

it("a viewer reads Held but cannot press Resume now; an agent is refused", async () => {
	const { session, provider } = await makeSession(world, "Work", []);
	const project = await makeProject("Ops");
	await setMark(project, true);
	await setReserve(20);
	usage(90, epochNow() + 500);
	const { gate } = await openGate(session);
	await askUntilHeld(gate, provider);
	await waitHeld(session, (value) => value !== null);

	const vera = await person(world.t, { name: "Vera", in: [world.home], role: "viewer" }, context);
	const seen = await as(world, vera, async (ctx) => {
		const ref = await ctx.get(Held, { session });
		const held = await until(
			ref.held as unknown as Watchable<HeldView | null | undefined>,
			(value) => value !== undefined && value !== null,
			within("the held state", ctx),
		);
		return { held, send: withTicks(ref, "send") };
	});
	assert.ok(seen.held !== null && seen.held !== undefined, "a viewer reads that the session is held");
	assert.equal(seen.send, undefined, "a viewer has no Send");
	await assert.rejects(
		as(world, vera, async (ctx) => {
			const ref = await ctx.get(Held, { session });
			await ref.resumeNow!(ctx);
		}),
		"a viewer cannot press Resume now",
	);
	const agent = await world.t.client({ kind: "worker", session }, context);
	await assert.rejects(
		agent.root(async (ctx) => {
			const ref = await ctx.get(Held, { session });
			await ref.resumeNow!(ctx);
		}, context),
		"an agent cannot press Resume now",
	);
	assert.ok((await heldState(session)) !== null, "the refusals left the hold in force");
});

it("the gate object's end clears the session's hold from the page", async () => {
	const { session, provider } = await makeSession(world, "Work", []);
	const project = await makeProject("Ops");
	await setMark(project, true);
	await setReserve(20);
	usage(90, epochNow() + 1_200);
	const { gate } = await openGate(session);
	await askUntilHeld(gate, provider);
	await waitHeld(session, (value) => value !== null);
	gate.release();
	await waitHeld(session, (value) => value === null);
});

it("one read serves 20 asks at once, and a provider that never answers does not delay ask", async () => {
	const { session, provider } = await makeSession(world, "Work", []);
	const project = await makeProject("Ops");
	await setMark(project, true);
	await setReserve(20);
	let reads = 0;
	setUsageRaw(async () => {
		reads++;
		await sleep(60);
		return { kind: "windows", windows: [{ percent: 90, reset: epochNow() + 400, span: "fiveHour" as const }] };
	});
	const { gate } = await openGate(session);
	const started = Date.now();
	const answers = await Promise.all(
		Array.from({ length: 20 }, (_, i) => gate.ask(askArgs(`${i + 1}` as ConversationKey, provider), context)),
	);
	const elapsed = Date.now() - started;
	assert.ok(elapsed < 1_000, `20 asks answered in ${elapsed} ms without waiting for the read`);
	assert.equal(answers.filter((answer) => answer.kind === "go").length, 20, "no reading yet: all go");
	const deadline = Date.now() + 2_000;
	while (reads === 0 && Date.now() < deadline) await sleep(10);
	await sleep(150);
	assert.equal(reads, 1, "one shared read for the 20 asks");

	// A provider that never answers: ask still answers at once.
	const other = await makeSession(world, "Slow", []);
	setUsageRaw(async () => new Promise(() => {}));
	setEnv("PI_AUTO_RESUME_READ_MS", "80");
	const { gate: waitGate } = await openGate(other.session);
	const before = Date.now();
	const answer = await waitGate.ask(askArgs(MAIN, other.provider), context);
	assert.ok(Date.now() - before < 500, "ask never waits for a provider");
	assert.deepEqual(answer, { kind: "go" });
});

it("lanes at the reset: one session per provider and model every 60 s, a session's conversations together", async () => {
	const a = await makeSession(world, "A", []);
	const b = await makeSession(world, "B", []);
	// Both sessions ask in one lane: the same provider and model.
	const provider = a.provider;
	const project = await makeProject("Ops");
	await setMark(project, true);
	await setReserve(20);
	const reset = epochNow() + 150;
	usage(90, reset);
	const gateA = (await openGate(a.session)).gate;
	const gateB = (await openGate(b.session)).gate;
	const heldA1 = await askUntilHeld(gateA, provider, MAIN);
	const heldA2 = await askUntilHeld(gateA, provider, OTHER);
	const heldB = await askUntilHeld(gateB, provider, MAIN);
	assert.equal(heldA1.kind, "hold");
	assert.equal(heldA2.kind, "hold");
	assert.equal(heldB.kind, "hold");
	// Wait until both holds' end (reset + margin).
	const end = reset + 30;
	await sleep(Math.max(0, end - epochNow()) + 15);
	const first = await gateA.ask(askArgs(MAIN, provider), context);
	assert.deepEqual(first, { kind: "go" }, "the first session leaves at its reset");
	const second = await gateA.ask(askArgs(OTHER, provider), context);
	assert.deepEqual(second, { kind: "go" }, "the session's other conversation leaves with it");
	const queued = await gateB.ask(askArgs(MAIN, provider), context);
	assert.equal(queued.kind, "hold", "the next session in the lane waits for the next slot");
	if (queued.kind === "hold")
		assert.ok(Math.abs(queued.forMs - 60) < 30, `waits about the 60 s lane, ${queued.forMs} ms`);
	await sleep(80);
	assert.deepEqual(await gateB.ask(askArgs(MAIN, provider), context), { kind: "go" }, "the next slot freed it");
});

it("two conversations of one session asking at once at the reset both go, and another session waits", async () => {
	const a = await makeSession(world, "A", []);
	const b = await makeSession(world, "B", []);
	const provider = a.provider;
	const project = await makeProject("Ops");
	await setMark(project, true);
	await setReserve(20);
	const reset = epochNow() + 150;
	usage(90, reset);
	const gateA = (await openGate(a.session)).gate;
	const gateB = (await openGate(b.session)).gate;
	assert.equal((await askUntilHeld(gateA, provider, MAIN)).kind, "hold");
	assert.equal((await askUntilHeld(gateA, provider, OTHER)).kind, "hold");
	assert.equal((await askUntilHeld(gateB, provider, MAIN)).kind, "hold");
	await sleep(Math.max(0, reset + 30 - epochNow()) + 15);
	const [first, other] = await Promise.all([
		gateA.ask(askArgs(MAIN, provider), context),
		gateA.ask(askArgs(OTHER, provider), context),
	]);
	assert.deepEqual(first, { kind: "go" }, "one conversation leaves at its reset");
	assert.deepEqual(other, { kind: "go" }, "the other conversation of the same session leaves with it");
	const queued = await gateB.ask(askArgs(MAIN, provider), context);
	assert.equal(queued.kind, "hold", "the next session in the lane still waits");
	if (queued.kind === "hold")
		assert.ok(Math.abs(queued.forMs - 60) < 30, `waits about the 60 s lane, ${queued.forMs} ms`);
});

it("three sessions in one lane leave one after another, each after its own slot", async () => {
	const a = await makeSession(world, "A", []);
	const b = await makeSession(world, "B", []);
	const c = await makeSession(world, "C", []);
	const provider = a.provider;
	const project = await makeProject("Ops");
	await setMark(project, true);
	await setReserve(20);
	const reset = epochNow() + 150;
	usage(90, reset);
	const gates = await Promise.all([a, b, c].map(async (session) => (await openGate(session.session)).gate));
	for (const gate of gates) assert.equal((await askUntilHeld(gate, provider)).kind, "hold");
	await sleep(Math.max(0, reset + 30 - epochNow()) + 15);
	assert.deepEqual(await gates[0]!.ask(askArgs(MAIN, provider), context), { kind: "go" }, "A leaves first");
	const waitB = await gates[1]!.ask(askArgs(MAIN, provider), context);
	const waitC = await gates[2]!.ask(askArgs(MAIN, provider), context);
	assert.equal(waitB.kind, "hold", "B waits for the next slot");
	assert.equal(waitC.kind, "hold", "C waits too");
	if (waitB.kind === "hold")
		assert.ok(Math.abs(waitB.forMs - 60) < 30, `B waits about the 60 s lane, ${waitB.forMs} ms`);
	if (waitC.kind === "hold")
		assert.ok(Math.abs(waitC.forMs - 60) < 30, `C waits about the 60 s lane, ${waitC.forMs} ms`);
	await sleep(80);
	assert.deepEqual(await gates[1]!.ask(askArgs(MAIN, provider), context), { kind: "go" }, "B leaves at the next slot");
	const stillC = await gates[2]!.ask(askArgs(MAIN, provider), context);
	assert.equal(stillC.kind, "hold", "C waits one more slot");
	if (stillC.kind === "hold")
		assert.ok(Math.abs(stillC.forMs - 60) < 30, `C waits about another 60 s lane, ${stillC.forMs} ms`);
	await sleep(80);
	assert.deepEqual(await gates[2]!.ask(askArgs(MAIN, provider), context), { kind: "go" }, "C leaves last");
});

it("a failed read changes nothing: the last good reading keeps the hold until its reset", async () => {
	const { session, provider } = await makeSession(world, "Work", []);
	const project = await makeProject("Ops");
	await setMark(project, true);
	await setReserve(20);
	const reset = epochNow() + 1_200;
	let reads = 0;
	let broken = false;
	setUsageRaw(async () => {
		reads++;
		if (broken) throw new Error("the endpoint went away");
		return { kind: "windows", windows: [{ percent: 90, reset, span: "fiveHour" as const }] };
	});
	const { gate } = await openGate(session);
	const first = await askUntilHeld(gate, provider);
	assert.equal(first.kind, "hold");
	const before = reads;
	broken = true;
	// Let the over-the-line read interval (10 min at this timing) pass, then ask: a read is due and fails.
	await sleep(80);
	const still = await gate.ask(askArgs(MAIN, provider), context);
	assert.equal(still.kind, "hold", "the hold stands while the read fails");
	const deadline = Date.now() + 2_000;
	while (reads === before && Date.now() < deadline) await sleep(10);
	await sleep(30);
	assert.ok(reads > before, "a failed read was attempted");
	const after = await gate.ask(askArgs(MAIN, provider), context);
	assert.equal(after.kind, "hold", "still held from the last good reading");
	const held = await heldState(session);
	assert.ok(held !== null);
	assert.equal(held.until, reset + 30);
});

it("a removed session loses its mark and its pass", async () => {
	const { session, provider } = await makeSession(world, "Work", []);
	const project = await makeProject("Ops");
	await setMark(project, true);
	await setReserve(20);
	const reset = epochNow() + 1_200;
	usage(90, reset);
	const { gate } = await openGate(session);
	await askUntilHeld(gate, provider);
	await as(world, world.owner, async (ctx) => {
		const ref = await ctx.get(Held, { session });
		const send = withTicks(ref, "send");
		assert.ok(send !== undefined);
		await send.resumeNow(ctx);
	});
	assert.equal(await gatePass(gate), reset);
	await setMark(session, true);
	assert.ok((await settingState()).operational.includes(session), "the session is marked");

	// The worker's gate goes with the removed session: its worker client is closed first.
	const store = await thingsStore(world.t.host, context);
	await store.removeWorkspace({ workspace: session as unknown as WorkspaceId }, context);
	let state = await settingState();
	const deadline = Date.now() + 3_000;
	while (state.operational.includes(session) && Date.now() < deadline) {
		await sleep(20);
		state = await settingState();
	}
	assert.equal(state.operational.includes(session), false, "the removed session's mark is gone");
	assert.ok(state.operational.includes(project), "the project's mark stays");
	const { gate: after } = await openGate(session);
	assert.equal(await gatePass(after), 0, "the removed session's pass is gone");
});

it("a resume's lookup updates the reserve's reading: ask holds from it without a read of its own", async () => {
	setEnv("PI_AUTO_RESUME_MINUTE_MS", "20");
	const { session, provider } = await makeSession(world, "Work", []);
	const project = await makeProject("Ops");
	await setMark(project, true);
	await setReserve(20);
	const reset = epochOf(epochNow() + 1_200);
	let reads = 0;
	setUsageRaw(async () => {
		reads++;
		return { kind: "windows", windows: [{ percent: 90, reset, span: "fiveHour" as const }] };
	});
	const report: FailureReport = {
		conversation: MAIN,
		task: 1,
		first: 1,
		byPerson: true,
		provider,
		model: FAKE_MODEL,
		failedAt: epochOf(epochNow() - 10_000),
		resetAt: reset,
		verdict: "limit",
	};
	await reportFailure(world, session, report);
	const deadline = Date.now() + 3_000;
	while (reads === 0 && Date.now() < deadline) await sleep(10);
	assert.ok(reads >= 1, "the resume's lookup read the provider");
	const before = reads;
	const { gate } = await openGate(session);
	const answer = await gate.ask(askArgs(MAIN, provider), context);
	assert.equal(answer.kind, "hold", "the reading stored by the lookup holds the session");
	await sleep(30);
	assert.equal(reads, before, "the reserve used the shared reading, no read of its own");
});

it("marking the session's place or setting 0% frees a held session at once, past the lanes", async () => {
	const { session, provider } = await makeSession(world, "Work", []);
	const project = await makeProject("Ops");
	await setMark(project, true);
	await setReserve(20);
	usage(90, epochNow() + 1_200);
	const { gate } = await openGate(session);
	await askUntilHeld(gate, provider);
	await waitHeld(session, (value) => value !== null);

	await setMark(world.home, true);
	await waitHeld(session, (value) => value === null);
	await activeIs(gate, false);
	assert.deepEqual(await gate.ask(askArgs(MAIN, provider), context), { kind: "go" }, "a marked session goes at once");
	await setMark(world.home, false);
	await activeIs(gate, true);
	assert.equal((await gate.ask(askArgs(MAIN, provider), context)).kind, "hold", "unmarked it holds again");

	await setReserve(0);
	await waitHeld(session, (value) => value === null);
	await activeIs(gate, false);
	assert.deepEqual(await gate.ask(askArgs(MAIN, provider), context), { kind: "go" }, "0% goes at once");
});

it("a marked paused row resumes on time while several held releases take the release lane", async () => {
	setEnv("PI_AUTO_RESUME_MINUTE_MS", "30");
	setEnv("PI_AUTO_RESUME_SECOND_MS", "50");
	setEnv("PI_AUTO_RESUME_GO_MS", "15");
	const paused = await makeSession(world, "Paused", []);
	const held = await Promise.all([
		makeSession(world, "Held A", []),
		makeSession(world, "Held B", []),
		makeSession(world, "Held C", []),
	]);
	const ops = await makeProject("Ops");
	const store = await thingsStore(world.t.host, context);
	await store.moveWorkspace({ parent: world.home, workspace: paused.workspace, to: ops }, context);
	await setMark(ops, true);
	await setReserve(20);
	const resetHold = epochOf(epochNow() + 1_000);
	usage(90, resetHold);
	const gates = await Promise.all(held.map(async ({ session }) => (await openGate(session)).gate));
	for (const gate of gates) assert.equal((await askUntilHeld(gate, paused.provider)).kind, "hold");
	// A marked session's limit report: its row sends a little after the held sessions' hold end.
	const resetRow = epochOf(resetHold + 900);
	const report: FailureReport = {
		conversation: MAIN,
		task: 1,
		first: 1,
		byPerson: true,
		provider: paused.provider,
		model: FAKE_MODEL,
		failedAt: epochOf(epochNow() - 1_000),
		resetAt: resetRow,
		verdict: "limit",
	};
	const reportedAt = Date.now();
	await reportFailure(world, paused.session, report);
	// At the hold's end the held sessions leave through the release lane: one goes, the rest wait.
	const holdEnd = resetHold + 30 * 50;
	await sleep(Math.max(0, holdEnd - epochNow()) + 40);
	const answers = await Promise.all(gates.map((gate) => gate.ask(askArgs(MAIN, paused.provider), context)));
	assert.equal(answers.filter((answer) => answer.kind === "go").length, 1, "one held session takes the release slot");
	assert.equal(answers.filter((answer) => answer.kind === "hold").length, 2, "the others wait for the next slot");
	const resumeLane = await world.t.host.root(async (ctx) => {
		const found = await ctx.get(AutoResumeStore, {});
		return found.laneAt({ provider: paused.provider, model: FAKE_MODEL }, ctx);
	}, context);
	assert.equal(resumeLane, 0, "a held release does not take a resume's lane");
	// The marked row's send time is about 900 ms after the release; it must be tried then, not delayed by the 3 s lane.
	const deadline = reportedAt + 4_200;
	let row = await rowOf(world, paused.session);
	while ((row === null || row.throws < 1 || row.state !== "waiting") && Date.now() < deadline) {
		await sleep(25);
		row = await rowOf(world, paused.session);
	}
	assert.ok(row !== null, "the paused row stays");
	assert.equal(row.state, "waiting");
	assert.ok(row.throws >= 1, "the marked row was attempted on time despite the release lane");
});

it("a mark of an archived or removed project is ignored on the page and by active", async () => {
	const { session } = await makeSession(world, "Work", []);
	const project = await makeProject("Ops");
	await setReserve(20);
	await setMark(project, true);
	const { gate } = await openGate(session);
	await activeIs(gate, true);
	assert.deepEqual((await settingState()).operational, [project]);
	const waitOperational = async (expected: readonly WorkspaceId[]) => {
		const deadline = Date.now() + 3_000;
		let state = await settingState();
		while (state.operational.length !== expected.length || state.operational.some((id, i) => id !== expected[i])) {
			if (Date.now() > deadline) assert.fail(`operational never became ${JSON.stringify(expected)}`);
			await sleep(20);
			state = await settingState();
		}
	};
	const store = await thingsStore(world.t.host, context);
	const workspace = project as unknown as WorkspaceId;
	await store.setArchived({ parent: store.pi, workspace, archived: true }, context);
	await activeIs(gate, false);
	await waitOperational([]);
	// Restored, the same project's mark applies again.
	await store.setArchived({ parent: store.pi, workspace, archived: false }, context);
	await activeIs(gate, true);
	await waitOperational([project]);
	// Removed, the stored mark is ignored; a newly made project has a new id and is not marked.
	await store.removeWorkspace({ workspace }, context);
	await activeIs(gate, false);
	await waitOperational([]);
	const made = await makeProject("Ops again");
	assert.notEqual(made, project);
	assert.deepEqual((await settingState()).operational, []);
	await activeIs(gate, false);
});

it("a 5-hour reading with no usable reset does not replace a stored reading whose reset is still ahead", async () => {
	const { session, provider } = await makeSession(world, "Work", []);
	const project = await makeProject("Ops");
	await setMark(project, true);
	await setReserve(20);
	const reset = epochOf(epochNow() + 2_000);
	usage(90, reset);
	const { gate } = await openGate(session);
	await askUntilHeld(gate, provider);
	const before = (await readingsNow())[provider];
	assert.ok(before !== undefined && before.resetAt === reset);
	setUsageRaw(async () => ({ kind: "windows", windows: [{ percent: 95, span: "fiveHour" as const }] }));
	await sleep(5);
	const started = epochNow();
	const answered = await readNow(provider);
	assert.ok(answered !== null);
	assert.equal(answered.percent, before.percent, "readShared answers the kept percent");
	assert.equal(answered.resetAt, before.resetAt, "readShared answers the kept reset");
	assert.ok(answered.readAt >= started, "readShared stamps the kept reading with this read's time");
	assert.ok(answered.readAt > before.readAt, "the answer does not carry the old read's time");
	assert.deepEqual((await readingsNow())[provider], before, "the stored reading with a reset ahead stays");
	const answer = await gate.ask(askArgs(MAIN, provider), context);
	assert.equal(answer.kind, "hold", "the stored reset keeps holding");
	const held = await heldState(session);
	assert.ok(held !== null);
	assert.equal(held.until, reset + 30, "the hold still ends at the stored reset plus margin");
});

it("with the reserve off shared reads store no reserve reading, and turning it off stops writes again", async () => {
	const { provider } = await makeSession(world, "Work", []);
	const reset = epochOf(epochNow() + 2_000);
	usage(90, reset);
	const off = await readNow(provider);
	assert.ok(off !== null, "the shared read still answers the provider's 5-hour reading");
	assert.deepEqual(await readingsNow(), {}, "reserve 0: no reserve reading is stored");
	await setReserve(20);
	const on = await readNow(provider);
	assert.ok(on !== null);
	const stored = await readingsNow();
	assert.equal(stored[provider]?.resetAt, reset);
	const readAt = stored[provider]?.readAt;
	await setReserve(0);
	usage(95, epochOf(epochNow() + 3_000));
	await readNow(provider);
	assert.deepEqual(await readingsNow(), stored, "reserve off again: the stored reading is not written");
	assert.equal((await readingsNow())[provider]?.readAt, readAt);
});

it("a kept reading with no usable reset still advances the reserve's read cadence", async () => {
	setEnv("PI_AUTO_RESUME_MINUTE_MS", "20");
	setEnv("PI_AUTO_RESUME_SECOND_MS", "1");
	const { session, provider } = await makeSession(world, "Work", []);
	const project = await makeProject("Ops");
	await setMark(project, true);
	await setReserve(20);
	const reset = epochOf(epochNow() + 4_000);
	let reads = 0;
	setUsageRaw(async () => {
		reads++;
		if (reads === 1) return { kind: "windows", windows: [{ percent: 90, reset, span: "fiveHour" as const }] };
		return { kind: "windows", windows: [{ percent: 95, span: "fiveHour" as const }] };
	});
	const { gate } = await openGate(session);
	await askUntilHeld(gate, provider);
	const stored = (await readingsNow())[provider];
	assert.ok(stored !== undefined);
	// The over-the-line cadence is 10 minutes = 200 ms here: after it, an ask reads again and gets no usable reset.
	await sleep(230);
	assert.equal((await gate.ask(askArgs(MAIN, provider), context)).kind, "hold", "the kept reset keeps holding");
	const findRead = Date.now() + 2_000;
	while (reads < 2 && Date.now() < findRead) await sleep(5);
	assert.equal(reads, 2, "the due read ran");
	await sleep(25);
	for (let i = 0; i < 3; i++) assert.equal((await gate.ask(askArgs(MAIN, provider), context)).kind, "hold");
	await sleep(25);
	assert.equal(reads, 2, "asks after the kept reading do not start a new read every time");
	assert.deepEqual((await readingsNow())[provider], stored, "the stored reading stays unchanged");
});

it("a failed place lookup keeps its mark and is retried until it knows the place is gone", async () => {
	assert.ok(world.ownRepo !== undefined, "the world's copy of the plugin");
	const file = join(world.ownRepo, "auto-resume", "plugin", "reserve-store.ts");
	const source = await readFile(file, "utf8");
	const needle = "const gives = await context.get(Gives, { workspace: place, callerKey: serverKey });";
	const patched = source.replace(
		needle,
		`if (Reflect.get(globalThis, "autoResumeGivesFail") === place) throw new Error("test: Gives lookup failed");\n\t\t\t\t\t\t${needle}`,
	);
	assert.notEqual(patched, source, "reserve-store.ts patched to fail a place's Gives lookup on demand");
	await writeFile(file, patched);
	await world.t.apply(context);
	try {
		const session = await makeSession(world, "Ops work", []);
		const ops = await makeProject("Ops");
		const other = await makeProject("Other");
		const store = await thingsStore(world.t.host, context);
		await store.moveWorkspace({ parent: world.home, workspace: session.workspace, to: ops }, context);
		await setReserve(20);
		await setMark(other, true);
		Reflect.set(globalThis, "autoResumeGivesFail", ops);
		const { gate } = await openGate(session.session);
		await setMark(ops, true);
		// A new mark applies at once, and a failed lookup keeps it: the marked project's session is not held.
		await activeIs(gate, false);
		assert.deepEqual(new Set((await settingState()).operational), new Set([ops, other]));
		await sleep(120); // past the first 30 ms retry at these timings; the retry fails too
		assert.deepEqual(new Set((await settingState()).operational), new Set([ops, other]));
		await activeIs(gate, false);
		// Archive while the lookup fails: an unknown place still keeps its mark.
		await store.setArchived({ parent: store.pi, workspace: ops, archived: true }, context);
		await sleep(80);
		assert.ok((await settingState()).operational.includes(ops), "an unknown place keeps its mark");
		// The retry answers after the failure clears: the answer without the place drops the mark.
		Reflect.deleteProperty(globalThis, "autoResumeGivesFail");
		const deadline = Date.now() + 3_000;
		let state = await settingState();
		while (state.operational.includes(ops) && Date.now() < deadline) {
			await sleep(20);
			state = await settingState();
		}
		assert.deepEqual(state.operational, [other]);
	} finally {
		Reflect.deleteProperty(globalThis, "autoResumeGivesFail");
	}
});

it("a resume does not treat a shared read that started before its failure as newer", async () => {
	setEnv("PI_AUTO_RESUME_MINUTE_MS", "50");
	setEnv("PI_AUTO_RESUME_SECOND_MS", "100");
	const { session, provider } = await makeSession(world, "Work", []);
	let startedAt = 0;
	let reads = 0;
	let freshReset: EpochMs | undefined;
	setUsageRaw(async (_provider, now) => {
		reads++;
		if (reads === 1) {
			startedAt = now;
			await sleep(200);
			return { kind: "windows", windows: [{ percent: 0, span: "fiveHour" as const }] };
		}
		freshReset = epochOf(now + 5_000);
		return { kind: "windows", windows: [{ percent: 100, reset: freshReset, span: "fiveHour" as const }] };
	});
	const pending = readNow(provider);
	const findStarted = Date.now() + 2_000;
	while (startedAt === 0 && Date.now() < findStarted) await sleep(5);
	assert.ok(startedAt > 0, "the shared read started");
	await sleep(20);
	const failedAt = epochOf(epochNow());
	const report: FailureReport = {
		conversation: MAIN,
		task: 1,
		first: 1,
		byPerson: true,
		provider,
		model: FAKE_MODEL,
		failedAt,
		resetAt: epochOf(epochNow() + 30_000),
		verdict: "limit",
	};
	await reportFailure(world, session, report);
	const reading = await pending;
	assert.ok(reading !== null);
	assert.equal(reading.readAt, startedAt, "the shared reading is stamped with its start time");
	assert.ok(reading.readAt < failedAt);
	// The old shared read (open) is not used; a fresh read after the failure returns the closed window.
	const deadline = Date.now() + 2_000;
	let row = await rowOf(world, session);
	while ((row === null || row.resetAt !== freshReset || !row.seenClosed) && Date.now() < deadline) {
		await sleep(20);
		row = await rowOf(world, session);
	}
	assert.equal(reads, 2, "one fresh read after the failure served the row");
	assert.ok(row !== null);
	assert.equal(row.seenClosed, true);
	assert.equal(row.resetAt, freshReset, "the row keeps the fresh read's reset, not the old open reading");
	assert.notEqual(row.state, "sent");
});

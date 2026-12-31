// The reserve's hold with the real plugin in real worker processes: off stores no reading and holds nothing, on holds and marking releases,
// server restarts keep the hold, a hard-killed worker stays held when opened again, a plugin apply lets one request
// go before the new code holds the next, and an archived session stops and asks again once restored and opened.

import assert from "node:assert/strict";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import {
	BACKGROUND_CONTEXT as context,
	epochOf,
	type SessionId,
	until,
	type Watchable,
	Workspace,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { ids, thingsStore, within } from "@earendil-works/pi-roam/v1/testing";
import { AutoResumeSettings, Held, type HeldView } from "../plugin/contract.ts";
import { AutoResumeStore } from "../plugin/store.ts";
import {
	as,
	entriesOf,
	makeSession,
	restartWorld,
	rowOf,
	sendAsPerson,
	setEnv,
	settingThing,
	setUsageRaw,
	sleep,
	startWorld,
	stopWorld,
	type World,
} from "./fixture.ts";

let world: World;
const tempDirs: string[] = [];

beforeEach(async () => {
	world = await startWorld();
	// Real timings scaled down: the 5 h 15 min guard is 94.5 s, the reset margin 1.5 s, a lane 3 s. A hold lasts a
	// minute, long enough for five server restarts.
	setEnv("PI_AUTO_RESUME_MINUTE_MS", "300");
	setEnv("PI_AUTO_RESUME_SECOND_MS", "50");
});

afterEach(async () => {
	for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true });
	await stopWorld(world);
});

async function makeProject(name: string): Promise<WorkspaceId> {
	const folder = join(world.folder, name);
	await mkdir(folder, { recursive: true });
	const store = await thingsStore(world.t.host, context);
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

type SettingEdit = {
	set(args: { on: boolean }, ctx: never): Promise<null>;
	setReserve(args: { percent: number }, ctx: never): Promise<null>;
	setOperational(args: { workspace: WorkspaceId; on: boolean }, ctx: never): Promise<null>;
};

async function editSetting(run: (edit: SettingEdit, ctx: never) => Promise<unknown>): Promise<void> {
	const { thing, pi } = await settingThing(world);
	await as(world, world.owner, async (ctx) => {
		const ref = await ctx.get(AutoResumeSettings.contract, { workspace: pi, thing });
		const edit = withTicks(ref, "edit");
		if (edit === undefined) throw new Error("no edit tick");
		await run(edit as never, ctx as never);
	});
}

/** Turns the reserve on at 20% and marks an "Ops" project (not the session's home). */
async function reserveOn(): Promise<void> {
	const ops = await makeProject("Ops");
	await editSetting(async (edit, ctx) => {
		await edit.setReserve({ percent: 20 }, ctx);
		await edit.setOperational({ workspace: ops, on: true }, ctx);
	});
}

const markHome = (on: boolean) => editSetting((edit, ctx) => edit.setOperational({ workspace: world.home, on }, ctx));

const reserveAt = (percent: number) => editSetting((edit, ctx) => edit.setReserve({ percent }, ctx));
const reserveOff = () => reserveAt(0);

let resetAt = 0;

/** The fake usage source speaks 90% of the 5-hour window, resetting near enough for the hold to stay. */
function useReading(): void {
	setUsageRaw(async () => ({
		kind: "windows",
		windows: [{ percent: 90, reset: epochOf(resetAt), span: "fiveHour" as const }],
	}));
}

async function readingsOf(): Promise<Record<string, unknown>> {
	return world.t.host.root(async (ctx) => (await ctx.get(AutoResumeStore, {})).readings.value, context);
}

async function heldOf(session: SessionId): Promise<HeldView | null> {
	return world.t.host.root(async (ctx) => {
		const ref = await ctx.get(Held, { session });
		const value = await until(
			ref.held as unknown as Watchable<HeldView | null | undefined>,
			(now) => now !== undefined,
			within("the held state", ctx),
		);
		return (value ?? null) as HeldView | null;
	}, context);
}

async function waitForHeld(session: SessionId, ms = 20_000): Promise<HeldView> {
	const deadline = Date.now() + ms;
	for (;;) {
		const held = await heldOf(session);
		if (held !== null) return held;
		if (Date.now() >= deadline) assert.fail("the session was never held");
		await sleep(100);
	}
}

async function waitFor(check: () => boolean | Promise<boolean>, what: string, ms = 20_000): Promise<void> {
	const deadline = Date.now() + ms;
	while (!(await check())) {
		if (Date.now() > deadline) assert.fail(`timed out waiting for ${what}`);
		await sleep(100);
	}
}

const text = async (session: SessionId) => JSON.stringify(await entriesOf(world, world.owner, session));
const count = (all: string, one: string) => all.split(one).length - 1;

/** Sends a warm-up message, waits for its answer and for the reserve's reading to land. */
async function warmUp(session: SessionId, script: readonly string[]): Promise<void> {
	resetAt = Date.now() + 75_000;
	useReading();
	await sendAsPerson(world, world.owner, session, "Warm up");
	await waitFor(async () => (await text(session)).includes(script[0]!), "the warm-up answer");
	await waitFor(async () => Object.keys(await readingsOf()).length > 0, "the reserve reading");
}

it("off stores no reserve reading and holds nothing; on holds; marking the project releases at once", async () => {
	const a = await makeSession(world, "A", ["First.", "Warm.", "Second."]);
	// Off at 0%: the over-the-line reading is never read and the request goes as today.
	resetAt = Date.now() + 75_000;
	useReading();
	await sendAsPerson(world, world.owner, a.session, "Hello one");
	await waitFor(async () => (await text(a.session)).includes("First."), "the first answer");
	assert.equal(await heldOf(a.session), null);
	assert.deepEqual(await readingsOf(), {}, "with the reserve off no reserve reading is stored");

	await reserveOn();
	await sendAsPerson(world, world.owner, a.session, "Warm up");
	await waitFor(async () => (await text(a.session)).includes("Warm."), "the warm-up answer");
	await waitFor(async () => Object.keys(await readingsOf()).length > 0, "the reserve reading");

	await sendAsPerson(world, world.owner, a.session, "Hello two");
	const held = await waitForHeld(a.session);
	assert.equal(held.percent, 20);
	await sleep(300);
	assert.equal((await text(a.session)).includes("Second."), false, "no answer while held");
	assert.equal(await rowOf(world, a.session), null, "no paused row while held");

	const marked = Date.now();
	await markHome(true);
	await waitFor(async () => (await text(a.session)).includes("Second."), "the answer after the project's mark");
	assert.ok(Date.now() - marked < 3_000, `marking the project released promptly (${Date.now() - marked} ms)`);
	const all = await text(a.session);
	assert.equal(count(all, "Hello two"), 1);
	assert.equal(count(all, "Second."), 1);
	assert.equal(await rowOf(world, a.session), null, "no paused row after the released run answered");
	await waitFor(async () => (await heldOf(a.session)) === null, "the held state cleared");
});

it("the first request after a stopped worker starts is held when the gate answers slowly", async () => {
	assert.ok(world.ownRepo !== undefined, "the world's copy of the plugin");
	const serverFile = join(world.ownRepo, "auto-resume", "plugin", "server.ts");
	const source = await readFile(serverFile, "utf8");
	const patched = source.replace(
		"\t\t\treturn {\n\t\t\t\tactive: self.derive([active.active], ([value]) => value),",
		"\t\t\tconst slow = self.follow(async () => {\n\t\t\t\tawait new Promise<void>((resolve) => setTimeout(resolve, 300));\n\t\t\t\treturn { value: true, detach: () => {} };\n\t\t\t});\n\t\t\treturn {\n\t\t\t\tactive: self.derive([active.active, slow], ([value]) => value),",
	);
	assert.notEqual(patched, source, "server.ts patched to answer the gate 300 ms late");
	await writeFile(serverFile, patched);
	await world.t.apply(context);
	// gateKnownMs is 600 ms here (3 s scaled), longer than the gate's 300 ms delay; the reset margin is 6 s.
	setEnv("PI_AUTO_RESUME_MINUTE_MS", "300");
	setEnv("PI_AUTO_RESUME_SECOND_MS", "200");
	await reserveOn();
	resetAt = Date.now() + 40_000;
	useReading();
	const a = await makeSession(world, "A", ["Answer 1.", "Answer 2.", "Answer 3."]);
	await world.t.host.root(async (ctx) => {
		const store = await ctx.get(AutoResumeStore, {});
		await store.readShared({ provider: a.provider, maxAge: 0 }, ctx);
	}, context);
	await waitFor(async () => Object.keys(await readingsOf()).length > 0, "the reading stored");
	const waitStopped = async () => {
		const end = Date.now() + 8_000;
		for (;;) {
			const workers = await world.t.workers(context);
			if (workers[a.session] === undefined) return;
			if (Date.now() > end) assert.fail("the worker did not stop");
			await sleep(50);
		}
	};
	for (let rep = 1; rep <= 3; rep++) {
		await waitStopped();
		const started = Date.now();
		await sendAsPerson(world, world.owner, a.session, `Go rep ${rep}`);
		const held = await waitForHeld(a.session, 10_000);
		assert.equal(held.percent, 20);
		assert.ok(Date.now() - started >= 250, "the request waited for the slow gate");
		assert.equal((await text(a.session)).includes(`Answer ${rep}.`), false, "no answer before release");
		assert.equal(await rowOf(world, a.session), null);
		await reserveOff();
		await waitFor(async () => (await text(a.session)).includes(`Answer ${rep}.`), "the answer after release");
		assert.equal(count(await text(a.session), `Answer ${rep}.`), 1);
		assert.equal(await rowOf(world, a.session), null);
		await reserveAt(20);
	}
});

it("server restarts while held: the worker starts again, still held, one answer after release", async () => {
	const a = await makeSession(world, "A", ["Warm.", "Only answer."]);
	await reserveOn();
	await warmUp(a.session, ["Warm."]);
	await sendAsPerson(world, world.owner, a.session, "Hold over restarts");
	await waitForHeld(a.session);
	for (let i = 0; i < 5; i++) {
		await restartWorld(world);
		await waitForHeld(a.session, 20_000);
	}
	assert.equal((await text(a.session)).includes("Only answer."), false, "still held after five restarts");
	await reserveOff();
	await waitFor(async () => (await text(a.session)).includes("Only answer."), "the answer after release");
	const all = await text(a.session);
	assert.equal(count(all, "Hold over restarts"), 1);
	assert.equal(count(all, "Only answer."), 1);
	assert.equal(await rowOf(world, a.session), null);
});

it("a worker killed hard while held sends nothing; opening the session starts it again, still held", async () => {
	const a = await makeSession(world, "A", ["Warm.", "Only answer."]);
	await reserveOn();
	await warmUp(a.session, ["Warm."]);
	await sendAsPerson(world, world.owner, a.session, "Hold over a kill");
	await waitForHeld(a.session);
	const workers = await world.t.workers(context);
	const state = workers[a.session];
	assert.ok(state !== undefined && state.status !== "failed", "the session has a worker process");
	const pid = state.pid;
	assert.notEqual(pid, process.pid);
	process.kill(pid, "SIGKILL");
	await waitFor(async () => (await heldOf(a.session)) === null, "the gate object's end clears the hold", 8_000);
	await sleep(500);
	// Reading the session opens it: Pi starts its worker, which asks again and is held; nothing was answered.
	assert.equal((await text(a.session)).includes("Only answer."), false);
	await waitForHeld(a.session);
	await sleep(300);
	assert.equal((await text(a.session)).includes("Only answer."), false, "still held after the session was opened");
	assert.equal(await rowOf(world, a.session), null);
	await reserveOff();
	await waitFor(async () => (await text(a.session)).includes("Only answer."), "the answer after release");
	assert.equal(count(await text(a.session), "Only answer."), 1);
	assert.equal(await rowOf(world, a.session), null);
});

it("a plugin apply while held lets that one request go; the new code holds the next", async () => {
	assert.ok(world.ownRepo !== undefined, "the world's copy of the plugin");
	const a = await makeSession(world, "A", ["Warm.", "First after reload.", "Held by the new code."]);
	await reserveOn();
	await warmUp(a.session, ["Warm."]);
	await sendAsPerson(world, world.owner, a.session, "Hold over a reload");
	await waitForHeld(a.session);
	const file = join(world.ownRepo!, "auto-resume", "plugin", "worker.ts");
	const source = await readFile(file, "utf8");
	const changed = source.replace('"auto-resume: a failure report"', '"auto-resume: a failure report (reloaded)"');
	assert.notEqual(changed, source, "the apply changes the worker's code");
	await writeFile(file, changed);
	await world.t.apply(context);
	await waitFor(
		async () => (await text(a.session)).includes("First after reload."),
		"the held request released by the apply",
		20_000,
	);
	assert.equal(count(await text(a.session), "First after reload."), 1);
	await sendAsPerson(world, world.owner, a.session, "Again after the reload");
	await waitForHeld(a.session, 20_000);
	await sleep(300);
	assert.equal(
		(await text(a.session)).includes("Held by the new code."),
		false,
		"the new code holds the next request",
	);
	assert.equal(await rowOf(world, a.session), null);
	await reserveOff();
	await waitFor(async () => (await text(a.session)).includes("Held by the new code."), "the answer after release");
	assert.equal(count(await text(a.session), "Held by the new code."), 1);
	assert.equal(await rowOf(world, a.session), null);
});

it("a session archived while held stops sending, and asks again once restored and opened", async () => {
	const a = await makeSession(world, "A", ["Warm.", "Only answer."]);
	await reserveOn();
	await warmUp(a.session, ["Warm."]);
	await sendAsPerson(world, world.owner, a.session, "Hold over an archive");
	await waitForHeld(a.session);
	const archive = (archived: boolean) =>
		world.t.host.root(async (ctx) => {
			const above = await ctx.get(Workspace, { workspace: world.home });
			await withTicks(above, "move")!.archiveWorkspace({ workspace: a.workspace, archived }, ctx);
		}, context);
	await archive(true);
	await waitFor(async () => (await heldOf(a.session)) === null, "the worker stopped and its hold cleared", 8_000);
	await sleep(1_000);
	await archive(false);
	await sleep(1_500);
	assert.equal(await heldOf(a.session), null, "once restored it does not ask by itself");
	// Opening the session starts the worker; it asks again and is still held, nothing answered.
	assert.equal((await text(a.session)).includes("Only answer."), false);
	await waitForHeld(a.session);
	await sleep(300);
	assert.equal((await text(a.session)).includes("Only answer."), false, "still held after restoring and opening");
	assert.equal(await rowOf(world, a.session), null);
	await reserveOff();
	await waitFor(async () => (await text(a.session)).includes("Only answer."), "the answer after release");
	assert.equal(count(await text(a.session), "Only answer."), 1);
	assert.equal(await rowOf(world, a.session), null);
});

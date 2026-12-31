// The reserve's hold on a real worker: the hook holds a request before the model sees it, releases it when the gate
// says go, when the gate turns inactive or the pass changes, or at the hold's end; Stop ends the run, and a gate that
// never answers leaves requests going. Most tests drive a scripted gate (`hold-stub.ts`) so an unreachable or broken
// server can be acted out; the last two run against the plugin's own reserve store and gate.

import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	BACKGROUND_CONTEXT as context,
	type EpochMs,
	epochOf,
	type ThingId,
	until,
	type Watchable,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import type { ProviderId } from "@earendil-works/pi-roam/v1/providers";
import { OneThing, Things } from "@earendil-works/pi-roam/v1/server";
import {
	ids,
	owner as machineOwner,
	type PagePerson,
	TEST_MODEL_PROVIDER,
	type TestHarness,
	type TestServer,
	testHarness,
	testServer,
	thingsStore,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import {
	fauxAssistantMessage,
	fauxText,
	fauxToolCall,
	LiveDoc,
	ROOT_CONVERSATION_ID,
} from "@earendil-works/pi-roam/v1/worker";
import { stopConversation } from "@earendil-works/pi-roam/v1/worker/sessions";
import { AutoResumeSettings, Held, type HeldView, Pause, type PausedRow } from "../plugin/contract.ts";
import { marginMs, timingFromEnv } from "../plugin/rules.ts";
import { AutoResumeStore } from "../plugin/store.ts";
import { makePluginRepo, setUsageRaw } from "./fixture.ts";
import { HoldStub } from "./hold-stub.ts";

type AskArgs = { readonly conversation: string; readonly provider: string; readonly model: string };
type AskAnswer = { readonly kind: "go" } | { readonly kind: "hold"; readonly forMs: number };
type LogEntry = {
	readonly at: number;
	readonly what: "ask" | "left" | "report";
	readonly conversation: string;
	readonly provider?: string;
	readonly model?: string;
};

/** The built-in subagents plugin's folder, beside the test model provider the harness already knows. */
const SUBAGENTS = resolve(TEST_MODEL_PROVIDER, "../../../../..", "plugins", "subagents");

/**
 * The scripted server (written into the copied plugin in place of the real one): a gate the test drives, the pause
 * remote (always no row), and a reports remote that records what the worker reports, without the reserve store's
 * readings and lanes.
 */
const STUB_SERVER = `import { allow, constant, defineFacet, deny } from "@earendil-works/pi-roam/v1";
import { Gate, Pause, Reports } from "./contract.ts";
import { HoldStub } from "./hold-stub.ts";

const log = (entry) => {
	const found = Reflect.get(globalThis, "holdStubLog");
	if (Array.isArray(found)) found.push({ at: Date.now(), ...entry });
};

export default defineFacet((host) => {
	host.serve(HoldStub, (_params, self) => {
		const state = self.writable({ active: true, pass: 0 });
		return {
			active: self.derive([state], ([{ active }]) => active),
			pass: self.derive([state], ([{ pass }]) => pass),
			set: async (args) => {
				const before = state.value;
				state.set({ active: args.active ?? before.active, pass: args.pass ?? before.pass });
				return null;
			},
		};
	});
	host.serve(
		Reports,
		(_params, _principal) => ({
			failed: async (report) => {
				log({ what: "report", ...report });
				return null;
			},
		}),
		{
			admit: (_params, principal) => constant(principal.kind === "worker" ? allow({}) : deny("worker only")),
			accepts: { 1: { methods: { failed: { args: (args) => args } } } },
		},
	);
	host.serve(
		Pause,
		() => ({
			row: () => constant(null),
			resumeNow: async () => null,
			cancel: async () => null,
		}),
		{ admit: () => constant(allow({ granted: ["read", "send"] })) },
	);
	host.serve(
		Gate,
		(_params, principal, _admitted, self) => {
			const stub = self.get(HoldStub, {});
			const session = principal.kind === "worker" ? principal.session : undefined;
			// A gate whose object becomes live only after a delay, as at a worker's start before the server answers.
			const waitMs = Number(Reflect.get(globalThis, "holdStubUnknownMs") ?? 0);
			return {
				active:
					waitMs > 0
						? self.follow(async () => {
								await new Promise<void>((resolve) => setTimeout(resolve, waitMs));
								return { value: true, detach: () => {} };
							})
						: self.derive([stub.active], ([active]) => active),
				pass: self.derive([stub.pass], ([pass]) => pass),
				ask: async (args) => {
					log({ what: "ask", session, ...args });
					const answer = Reflect.get(globalThis, "holdStubAsk");
					if (typeof answer === "function") return await answer(args);
					return { kind: "go" };
				},
				left: async (args) => {
					log({ what: "left", session, ...args });
					return null;
				},
			};
		},
		{
			admit: (_params, principal) => {
				if (Reflect.get(globalThis, "holdStubGateDown") === true) return constant(deny("stub gate down"));
				return constant(principal.kind === "worker" ? allow({}) : deny("worker only"));
			},
		},
	);
});
`;

const say = (text: string) => fauxAssistantMessage([fauxText(text)]);
const tool = (code: string) => fauxAssistantMessage([fauxToolCall("codemode", { code })], { stopReason: "toolUse" });
const failure = (errorMessage: string) => fauxAssistantMessage([], { stopReason: "error", errorMessage });

let t: TestServer | undefined;
let h: TestHarness | undefined;
let repo: string | undefined;
const tempDirs: string[] = [];
const saved = new Map<string, string | undefined>();

function setEnv(key: string, value: string): void {
	if (!saved.has(key)) saved.set(key, process.env[key]);
	process.env[key] = value;
}

function restoreEnv(): void {
	for (const [key, value] of saved) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	saved.clear();
}

function resetStub(): void {
	Reflect.set(globalThis, "holdStubLog", []);
	Reflect.deleteProperty(globalThis, "holdStubAsk");
	Reflect.deleteProperty(globalThis, "holdStubGateDown");
	Reflect.deleteProperty(globalThis, "holdStubUnknownMs");
	Reflect.set(globalThis, "autoResumeFakeUsage", undefined);
}

function log(): LogEntry[] {
	const found = Reflect.get(globalThis, "holdStubLog");
	return Array.isArray(found) ? (found as LogEntry[]) : [];
}

const asks = () => log().filter((entry) => entry.what === "ask");
const lefts = () => log().filter((entry) => entry.what === "left");
const reports = () => log().filter((entry) => entry.what === "report");

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function waitFor(check: () => boolean | Promise<boolean>, what: string, ms = 10_000): Promise<void> {
	const deadline = Date.now() + ms;
	while (!(await check())) {
		if (Date.now() > deadline) assert.fail(`timed out waiting for ${what}; log ${JSON.stringify(log().slice(-12))}`);
		await sleep(10);
	}
}

/** Copies the plugin with the scripted server and gate control, leaving out the page facet these tests don't draw. */
async function makeHoldRepo(): Promise<string> {
	const made = await makePluginRepo(["auto-resume"]);
	const plugin = join(made, "auto-resume", "plugin");
	await rm(join(plugin, "web.tsx"), { force: true });
	await rm(join(plugin, "reserve.tsx"), { force: true });
	await writeFile(
		join(plugin, "hold-stub.ts"),
		await readFile(fileURLToPath(new URL("./hold-stub.ts", import.meta.url)), "utf8"),
	);
	await writeFile(join(plugin, "server.ts"), STUB_SERVER);
	return made;
}

async function start(options: { readonly gateDown?: boolean; readonly subagents?: boolean } = {}) {
	Reflect.set(globalThis, "holdStubGateDown", options.gateDown === true);
	repo = await makeHoldRepo();
	t = await testServer({ plugins: [repo, TEST_MODEL_PROVIDER] }, context);
	await machineOwner(t, context);
	h = await testHarness(
		t,
		{ plugins: options.subagents === true ? [repo, SUBAGENTS] : [repo], settings: "agent thing" },
		context,
	);
	return { t, h };
}

/** Copies the plugin as it is: the real server, with the fake usage stand-in and the test model provider. */
async function makeRealRepo(): Promise<string> {
	const made = await makePluginRepo(["auto-resume"]);
	const plugin = join(made, "auto-resume", "plugin");
	await rm(join(plugin, "web.tsx"), { force: true });
	await rm(join(plugin, "reserve.tsx"), { force: true });
	return made;
}

/** Sets the scripted gate's `ask`: called for every ask, its answer is the gate's. */
function askWith(answer: (args: AskArgs, count: number) => AskAnswer | Promise<AskAnswer>): void {
	let count = 0;
	Reflect.set(globalThis, "holdStubAsk", (args: AskArgs) => answer(args, ++count));
}

/** Sets the scripted gate's `active` and `pass`, as a setting or a pass change does. */
async function setGate(patch: { readonly active?: boolean; readonly pass?: EpochMs }): Promise<void> {
	assert.ok(t !== undefined);
	const host = t.host;
	await host.root(async (ctx) => {
		const stub = await ctx.get(HoldStub, {});
		await stub.set(patch, ctx);
	}, context);
}

async function text(): Promise<string> {
	assert.ok(h !== undefined);
	const { durable } = await h.harness(context);
	const page = await durable.commit(
		(tx) => tx.scanEntries({ conversationId: ROOT_CONVERSATION_ID, order: "ascending" }, 200),
		context,
	);
	return JSON.stringify(page.items);
}

const count = (haystack: string, needle: string): number => haystack.split(needle).length - 1;

async function rowOf(): Promise<PausedRow | null> {
	assert.ok(t !== undefined && h !== undefined);
	const session = h.session;
	return t.host.root(async (ctx) => {
		const ref = await ctx.get(Pause, { session, conversation: "1" as ConversationKey });
		const row = await until(ref.row!, (value) => value !== undefined, within("the row", ctx));
		return row ?? null;
	}, context);
}

beforeEach(() => {
	// Scaled waits: unknown active 60 ms, ask 100 ms, wait at most 1.2 s, stopping worker 30 ms, left 40 ms.
	setEnv("PI_AUTO_RESUME_SECOND_MS", "20");
	setEnv("PI_AUTO_RESUME_MINUTE_MS", "20");
	resetStub();
});

afterEach(async () => {
	try {
		await h?.close(context);
	} finally {
		try {
			await t?.close(context);
		} finally {
			if (repo !== undefined) await rm(repo, { recursive: true, force: true });
			for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true });
			h = undefined;
			t = undefined;
			repo = undefined;
			resetStub();
			restoreEnv();
		}
	}
});

it("holds the first request of a person's message until the gate says go, then answers once and calls left", async () => {
	const world = await start();
	world.h.respond([say("First answer")]);
	askWith((_args, n) => (n === 1 ? { kind: "hold", forMs: 250 } : { kind: "go" }));
	const started = Date.now();
	let settled = false;
	const asking = world.h.ask("Hello", context).then((record) => {
		settled = true;
		return record;
	});
	await waitFor(() => asks().length >= 1, "the first ask");
	assert.equal(asks()[0]!.conversation, "1");
	assert.ok((asks()[0]!.provider ?? "").length > 0, "the ask names the provider");
	assert.ok((asks()[0]!.model ?? "").length > 0, "the ask names the model");
	await sleep(120);
	assert.equal(settled, false, "the request waits while the gate holds it");
	assert.equal((await text()).includes("First answer"), false, "no answer while held");
	assert.equal(await rowOf(), null, "no paused row while held");
	assert.equal(reports().length, 0, "no failure report while held");
	await waitFor(() => asks().length >= 2, "the ask after the hold's end");
	assert.ok(Date.now() - started >= 200, "the held request waited for the hold's end");
	const record = await asking;
	assert.equal(record.status, "done");
	const list = await text();
	assert.equal(count(list, "Hello"), 1, "one user entry");
	assert.equal(count(list, "First answer"), 1, "one answer");
	await waitFor(() => lefts().length >= 1, "the left call");
	assert.equal(lefts()[0]!.conversation, "1");
	assert.equal(await rowOf(), null, "no paused row after the released run answered");
	assert.equal(reports().length, 0, "no failure report after the released run answered");
});

it("a hold that turns inactive releases the request at once, without another ask", async () => {
	const world = await start();
	world.h.respond([say("After release")]);
	askWith(() => ({ kind: "hold", forMs: 60_000 }));
	const asking = world.h.ask("Held", context);
	await waitFor(() => asks().length === 1, "the ask");
	await sleep(100);
	assert.equal((await text()).includes("After release"), false, "still held");
	const released = Date.now();
	await setGate({ active: false });
	const record = await asking;
	assert.equal(record.status, "done");
	assert.ok(Date.now() - released < 1_000, "inactive released the wait well before the 60 s ask interval");
	assert.equal(count(await text(), "After release"), 1);
	assert.equal(asks().length, 1, "inactive returns without asking again");
	await waitFor(() => lefts().length >= 1, "the left call");
	assert.equal(await rowOf(), null);
});

it("a changed pass wakes the wait and asks again, which lets the request go", async () => {
	const world = await start();
	world.h.respond([say("After the pass")]);
	let passed = false;
	askWith(() => (passed ? { kind: "go" } : { kind: "hold", forMs: 60_000 }));
	const asking = world.h.ask("Pass me", context);
	await waitFor(() => asks().length === 1, "the ask");
	await sleep(100);
	assert.equal((await text()).includes("After the pass"), false, "still held");
	passed = true;
	const released = Date.now();
	await setGate({ pass: epochOf(Date.now() + 60_000) });
	const record = await asking;
	assert.equal(record.status, "done");
	assert.ok(Date.now() - released < 1_000, "the pass change woke the wait well before the 60 s ask interval");
	assert.equal(asks().length, 2, "the worker asked again after the pass changed");
	assert.equal(count(await text(), "After the pass"), 1);
	await waitFor(() => lefts().length >= 1, "the left call");
	assert.equal(await rowOf(), null);
});

it("covers the follow-up request after a tool round: the tool finishes while the request is held", async () => {
	const world = await start();
	world.h.respond([tool("return 'PO' + 'NG';"), say("Final after tool")]);
	let passed = false;
	askWith((_args, n) => (n === 1 || passed ? { kind: "go" } : { kind: "hold", forMs: 60_000 }));
	const asking = world.h.ask("Run a tool", context);
	await waitFor(() => asks().length === 2, "the follow-up request held");
	await sleep(150);
	const held = await text();
	assert.ok(held.includes("PONG"), "the tool finished while the request was held");
	assert.equal(held.includes("Final after tool"), false, "the follow-up request waits");
	passed = true;
	await setGate({ active: false });
	const record = await asking;
	assert.equal(record.status, "done");
	const list = await text();
	assert.equal(count(list, "Run a tool"), 1);
	assert.equal(count(list, "PONG"), 1);
	assert.equal(count(list, "Final after tool"), 1);
	assert.ok(
		world.h.results().some((result) => result.text.includes("PONG")),
		"the model got the tool's result",
	);
	assert.equal(await rowOf(), null);
});

it("covers a subagent's request: the parent waits while the subagent's request is held", async () => {
	const world = await start({ subagents: true });
	world.h.respond([
		tool("return await tools.pi__subagents__tools__spawn({ name: 'helper', task: 'Say hi.', once: true });"),
		say("Helper answer"),
		say("Main final"),
	]);
	let hold = true;
	askWith((args) => (args.conversation !== "1" && hold ? { kind: "hold", forMs: 60_000 } : { kind: "go" }));
	let settled = false;
	const asking = world.h.ask("Spawn helper", context).then((record) => {
		settled = true;
		return record;
	});
	await waitFor(() => asks().some((entry) => entry.conversation !== "1"), "the subagent's request held");
	const held = asks().find((entry) => entry.conversation !== "1")!;
	assert.notEqual(held.conversation, "1");
	await sleep(200);
	assert.equal(settled, false, "the parent run waits for the subagent");
	assert.equal((await text()).includes("Main final"), false, "no final answer reached the parent yet");
	hold = false;
	await setGate({ active: false });
	const record = await asking;
	assert.equal(record.status, "done");
	await waitFor(async () => (await text()).includes("Main final"), "the main final answer");
	assert.equal(count(await text(), "Main final"), 1);
	assert.equal(await rowOf(), null);
});

it("Stop while held ends the run aborted, sends nothing and calls left", async () => {
	const world = await start();
	world.h.respond([say("Must not answer")]);
	askWith(() => ({ kind: "hold", forMs: 60_000 }));
	const asking = world.h.ask("Stop me", context);
	await waitFor(() => asks().length === 1, "the ask");
	const open = await world.h.harness(context);
	await stopConversation(open, "1" as ConversationKey, context);
	const record = await asking;
	assert.equal(record.status, "unanswered");
	const live = await open.durable.snapshot(LiveDoc, ROOT_CONVERSATION_ID, context);
	assert.equal(live?.runFailure?.reason, "aborted");
	assert.equal((await text()).includes("Must not answer"), false, "no request was sent");
	assert.equal(asks().length, 1, "no ask after the stop");
	await waitFor(() => lefts().length >= 1, "the left call after a stopped hold");
	assert.equal(await rowOf(), null, "a stopped held run leaves no paused row");
	assert.equal(reports().length, 0, "a stopped held run reports no failure");
});

it("a broken gate fails open: requests go out as today", async () => {
	const world = await start({ gateDown: true });
	world.h.respond([say("Answered anyway")]);
	const record = await world.h.ask("Hello", context);
	assert.equal(record.status, "done");
	assert.equal(count(await text(), "Answered anyway"), 1);
	assert.equal(asks().length, 0, "a broken gate asks nothing");
	assert.equal(lefts().length, 0);
	assert.equal(await rowOf(), null);
});

it("a broken gate still lets the watcher report a failed run", async () => {
	const world = await start({ gateDown: true });
	world.h.respond([failure("429 GoUsageLimitError: You have reached your monthly usage limit. Limit: monthly.")]);
	const record = await world.h.ask("Fail anyway", context);
	assert.equal(record.status, "unanswered");
	await waitFor(() => reports().length >= 1, "the failure report");
	assert.equal(reports()[0]!.conversation, "1");
	assert.equal(asks().length, 0);
});

it("an unreachable gate before a hold lets the request go: an error at once and a hanging ask at its timeout", async () => {
	const world = await start();
	world.h.respond([say("After the error"), say("After the hang")]);
	Reflect.set(globalThis, "holdStubAsk", () => {
		throw new Error("stub gate unreachable");
	});
	const first = await world.h.ask("Error before", context);
	assert.equal(first.status, "done");
	assert.ok((await text()).includes("After the error"));
	assert.equal(asks().length, 1);
	assert.equal(lefts().length, 0, "nothing was held, so nothing left");

	// The server answers only after 1.5 s: the worker's ask timeout (100 ms) must let the request go well before.
	Reflect.set(
		globalThis,
		"holdStubAsk",
		() => new Promise<AskAnswer>((resolve) => setTimeout(() => resolve({ kind: "go" }), 1_500)),
	);
	const started = Date.now();
	const second = await world.h.ask("Hang before", context);
	const elapsed = Date.now() - started;
	assert.equal(second.status, "done");
	assert.ok((await text()).includes("After the hang"));
	assert.ok(elapsed >= 80, `waited the ask's timeout (${elapsed} ms)`);
	assert.ok(elapsed < 1_200, `a slow ask holds nothing past its timeout (${elapsed} ms)`);
	assert.equal(asks().length, 2);
	assert.equal(await rowOf(), null);
});

it("an unreachable gate during a hold keeps the earlier end: no early release and no longer wait", async () => {
	const world = await start();
	world.h.respond([say("After the hold's end")]);
	let first = true;
	Reflect.set(globalThis, "holdStubAsk", () => {
		if (!first) throw new Error("stub gate unreachable");
		first = false;
		return { kind: "hold", forMs: 300 };
	});
	const started = Date.now();
	let settledAt = 0;
	const asking = world.h.ask("Hold through the outage", context).then((record) => {
		settledAt = Date.now() - started;
		return record;
	});
	await waitFor(() => asks().length === 1, "the ask");
	await sleep(150);
	assert.equal(settledAt, 0, "the unreachable gate did not release the request early");
	const record = await asking;
	assert.equal(record.status, "done");
	assert.ok(settledAt >= 250, `held until the earlier end (${settledAt} ms)`);
	assert.ok(settledAt < 2_000, `did not wait past the earlier end (${settledAt} ms)`);
	assert.equal(asks().length, 2, "the ask after the hold's end failed and kept the end");
	assert.equal(count(await text(), "After the hold's end"), 1);
	await waitFor(() => lefts().length >= 1, "the left call");
	assert.equal(await rowOf(), null);
});

it("a gate slow to become live at the worker's start still holds the first request", async () => {
	setEnv("PI_AUTO_RESUME_SECOND_MS", "100");
	Reflect.set(globalThis, "holdStubUnknownMs", 150);
	const world = await start();
	world.h.respond([say("Held after slow gate")]);
	let hold = true;
	askWith(() => (hold ? { kind: "hold", forMs: 200 } : { kind: "go" }));
	const started = Date.now();
	let settled = false;
	const asking = world.h.ask("Slow gate", context).then((record) => {
		settled = true;
		return record;
	});
	await waitFor(() => asks().length >= 1, "the ask after the gate became live");
	assert.equal(settled, false, "the request waits for the gate");
	const waited = asks()[0]!.at - started;
	assert.ok(waited >= 100, `waited for the slow gate (${waited} ms)`);
	assert.equal((await text()).includes("Held after slow gate"), false, "held once the gate became live");
	hold = false;
	await waitFor(() => asks().length >= 2, "the ask after the hold's end");
	const record = await asking;
	assert.equal(record.status, "done");
	assert.equal(count(await text(), "Held after slow gate"), 1);
	assert.equal(await rowOf(), null);
});

it("a gate slower than gateKnownMs fails open at the timeout", async () => {
	setEnv("PI_AUTO_RESUME_SECOND_MS", "100");
	Reflect.set(globalThis, "holdStubUnknownMs", 500);
	const world = await start();
	world.h.respond([say("After the known timeout")]);
	askWith(() => ({ kind: "hold", forMs: 60_000 }));
	const started = Date.now();
	const record = await world.h.ask("Too slow gate", context);
	const elapsed = Date.now() - started;
	assert.equal(record.status, "done");
	assert.equal(count(await text(), "After the known timeout"), 1);
	assert.equal(asks().length, 0, "the gate was still unknown: no ask");
	assert.ok(elapsed >= 250, `waited gateKnownMs (${elapsed} ms)`);
	assert.ok(elapsed < 1_600, `went on at the known timeout (${elapsed} ms)`);
});

it("a worker whose gate is inactive from the start asks nothing", async () => {
	const world = await start();
	await setGate({ active: false });
	world.h.respond([say("Answered while inactive")]);
	const record = await world.h.ask("Inactive gate", context);
	assert.equal(record.status, "done");
	assert.equal(count(await text(), "Answered while inactive"), 1);
	assert.equal(asks().length, 0, "an inactive gate is never asked");
	assert.equal(lefts().length, 0);
	assert.equal(reports().length, 0);
	assert.equal(await rowOf(), null);
});

it("after one gate wait times out, later requests do not wait again and still read a gate that becomes known", async () => {
	setEnv("PI_AUTO_RESUME_SECOND_MS", "100");
	Reflect.set(globalThis, "holdStubUnknownMs", 500);
	const world = await start();
	world.h.respond([say("First after timeout"), say("Second without waiting"), say("Third after known")]);
	askWith(() => ({ kind: "go" }));
	const firstStarted = Date.now();
	const first = await world.h.ask("First", context);
	const firstElapsed = Date.now() - firstStarted;
	assert.equal(first.status, "done");
	assert.ok(firstElapsed >= 250, `the first request waited gateKnownMs (${firstElapsed} ms)`);
	assert.equal(asks().length, 0, "the gate was still unknown: no ask");
	const secondStarted = Date.now();
	const second = await world.h.ask("Second", context);
	const secondElapsed = Date.now() - secondStarted;
	assert.equal(second.status, "done");
	assert.ok(secondElapsed < 150, `the second request did not wait for the unknown gate (${secondElapsed} ms)`);
	assert.equal(asks().length, 0);
	await sleep(Math.max(0, 750 - (Date.now() - firstStarted)));
	const third = await world.h.ask("Third", context);
	assert.equal(third.status, "done");
	assert.equal(count(await text(), "Third after known"), 1);
	await waitFor(() => asks().length === 1, "the ask once the gate is known");
});

it("a broken gate is retried with backoff without holding requests, and holds once it opens", async () => {
	const world = await start({ gateDown: true });
	world.h.respond([say("Before the gate opened"), say("Still before"), say("After the gate opened")]);
	askWith((_args, n) => (n === 1 ? { kind: "hold", forMs: 200 } : { kind: "go" }));
	const firstStarted = Date.now();
	const first = await world.h.ask("While broken", context);
	const firstElapsed = Date.now() - firstStarted;
	assert.equal(first.status, "done");
	assert.ok(firstElapsed < 1_000, `a broken gate fails open without waiting on a retry (${firstElapsed} ms)`);
	assert.equal(asks().length, 0);
	const secondStarted = Date.now();
	const second = await world.h.ask("Still broken", context);
	assert.equal(second.status, "done");
	assert.ok(Date.now() - secondStarted < 200, "later requests do not wait for the retry either");
	assert.equal(asks().length, 0);
	Reflect.deleteProperty(globalThis, "holdStubGateDown");
	await sleep(900);
	const thirdStarted = Date.now();
	const third = await world.h.ask("After opening", context);
	const thirdElapsed = Date.now() - thirdStarted;
	assert.equal(third.status, "done");
	assert.equal(count(await text(), "After the gate opened"), 1);
	assert.ok(thirdElapsed >= 150, `the reopened gate held the request (${thirdElapsed} ms)`);
	assert.equal(asks().length, 2, "the reopened gate was asked after being retried");
});

// The real reserve store and gate: the worker's hold against the plugin's own server.

type Real = {
	readonly t: TestServer;
	readonly h: TestHarness;
	readonly owner: PagePerson;
	readonly thing: ThingId;
	readonly pi: WorkspaceId;
	readonly client: Awaited<ReturnType<TestServer["client"]>>;
};

type SettingEdit = {
	set(args: { on: boolean }, ctx: never): Promise<null>;
	setReserve(args: { percent: number }, ctx: never): Promise<null>;
	setOperational(args: { workspace: WorkspaceId; on: boolean }, ctx: never): Promise<null>;
};

async function startReal(): Promise<Real> {
	repo = await makeRealRepo();
	const fakeUsage = join(repo, "auto-resume", "test", "fake-usage");
	t = await testServer({ plugins: [repo, fakeUsage, TEST_MODEL_PROVIDER] }, context);
	const owner = await machineOwner(t, context);
	h = await testHarness(t, { plugins: [repo], settings: "agent thing" }, context);
	const { thing, pi } = await t.host.root(async (ctx) => {
		const one = await ctx.get(OneThing, { kind: AutoResumeSettings.name as never });
		const id = await until(one.thing, (value) => value !== "", within("the setting", ctx));
		const place = await (await ctx.get(Things, {})).pi({}, ctx);
		return { thing: id, pi: place };
	}, context);
	const client = await t.client(owner, context);
	return { t, h, owner, thing: thing as ThingId, pi, client };
}

async function editSetting(real: Real, run: (edit: SettingEdit, ctx: never) => Promise<unknown>): Promise<void> {
	await real.client.root(async (ctx) => {
		const ref = await ctx.get(AutoResumeSettings.contract, { workspace: real.pi, thing: real.thing });
		const edit = withTicks(ref, "edit");
		if (edit === undefined) throw new Error("no edit tick");
		await run(edit as never, ctx as never);
	}, context);
}

/** A project under Pi to mark (so a session elsewhere is held), made for the test. */
async function makeOps(real: Real): Promise<WorkspaceId> {
	const folder = await mkdtemp(join(tmpdir(), "hold-ops-"));
	tempDirs.push(folder);
	const store = await thingsStore(real.t.host, context);
	return await store.makeWorkspace(
		{
			kind: Project.name,
			workspace: store.pi,
			name: "Ops",
			input: { folder: ids.folder(folder) },
			by: { kind: "person", person: real.owner.person },
		},
		context,
	);
}

/** The fake usage source speaks `percent` of the 5-hour window, resetting within the reserve's 5 h 15 min guard. */
function useReading(percent: number): void {
	setUsageRaw(async () => ({
		kind: "windows",
		windows: [{ percent, reset: epochOf(Date.now() + 4_000), span: "fiveHour" as const }],
	}));
}

async function readingsOf(real: Real): Promise<Record<string, { percent: number; resetAt: EpochMs }>> {
	return real.t.host.root(async (ctx) => (await ctx.get(AutoResumeStore, {})).readings.value, context);
}

/** The provider whose reading the reserve kept, once the warm-up request's background read landed. */
async function waitForProvider(real: Real): Promise<ProviderId> {
	const deadline = Date.now() + 5_000;
	for (;;) {
		const [key] = Object.keys(await readingsOf(real));
		if (key !== undefined) return key as ProviderId;
		if (Date.now() >= deadline) assert.fail("the reserve never kept a reading");
		await sleep(20);
	}
}

/** Makes the shared read take `percent` now, and answers when that reading's window resets. */
async function readNow(real: Real, provider: ProviderId, percent: number): Promise<EpochMs> {
	useReading(percent);
	const deadline = Date.now() + 5_000;
	for (;;) {
		const reading = await real.t.host.root(async (ctx) => {
			const store = await ctx.get(AutoResumeStore, {});
			await store.readShared({ provider, maxAge: 0 }, ctx);
			return store.readings.value[provider] ?? null;
		}, context);
		if (reading !== null && reading.percent === percent) return reading.resetAt;
		if (Date.now() >= deadline) assert.fail("the reserve reading never refreshed");
		await sleep(20);
	}
}

async function heldOf(real: Real): Promise<HeldView | null> {
	const session = real.h.session;
	return real.t.host.root(async (ctx) => {
		const ref = await ctx.get(Held, { session });
		const value = await until(
			ref.held as unknown as Watchable<HeldView | null | undefined>,
			(now) => now !== undefined,
			within("the held view", ctx),
		);
		return value ?? null;
	}, context);
}

async function waitHeld(real: Real): Promise<HeldView> {
	const deadline = Date.now() + 5_000;
	for (;;) {
		const held = await heldOf(real);
		if (held !== null) return held;
		if (Date.now() >= deadline) assert.fail("the session was never held");
		await sleep(20);
	}
}

async function waitHeldGone(real: Real): Promise<void> {
	const deadline = Date.now() + 5_000;
	for (;;) {
		if ((await heldOf(real)) === null) return;
		if (Date.now() >= deadline) assert.fail("the held state never cleared");
		await sleep(20);
	}
}

it("real server: holds a request over the line, frees it on the project's mark and on Resume now, no paused row", async () => {
	const real = await startReal();
	const { h } = real;
	const ops = await makeOps(real);
	await editSetting(real, async (edit, ctx) => {
		await edit.setReserve({ percent: 20 }, ctx);
		await edit.setOperational({ workspace: ops, on: true }, ctx);
	});
	h.respond([say("Warm up"), say("Real held answer"), say("After Resume now")]);
	// Below the line: the warm-up request goes and its ask starts the background read.
	useReading(10);
	assert.equal((await h.ask("Warm up", context)).status, "done");
	const provider = await waitForProvider(real);
	// Over the line, reset near: the worker's next request is held by the real gate.
	const resetAt = await readNow(real, provider, 85);
	const asking = h.ask("Hold on the real server", context);
	const held = await waitHeld(real);
	assert.equal(held.percent, 20);
	assert.equal(held.until, resetAt + marginMs(timingFromEnv()));
	await sleep(150);
	assert.equal((await text()).includes("Real held answer"), false, "no answer while the real gate holds");
	assert.equal(await rowOf(), null, "no paused row while held");
	// Marking the session's project (the harness's session is right below Pi) releases it at once.
	const released = Date.now();
	await editSetting(real, (edit, ctx) => edit.setOperational({ workspace: real.pi, on: true }, ctx));
	assert.equal((await asking).status, "done");
	assert.ok(Date.now() - released < 1_500, "marking the project released the held request");
	assert.equal(count(await text(), "Real held answer"), 1);
	assert.equal(await rowOf(), null, "no paused row after the released run answered");
	await waitHeldGone(real);

	// Unmark Pi, read 85% again, and free the next hold with Resume now.
	await editSetting(real, (edit, ctx) => edit.setOperational({ workspace: real.pi, on: false }, ctx));
	await readNow(real, provider, 85);
	const second = h.ask("Hold until Resume now", context);
	await waitHeld(real);
	await sleep(150);
	assert.equal((await text()).includes("After Resume now"), false, "no answer while held again");
	const freed = Date.now();
	await real.client.root(async (ctx) => {
		const ref = await ctx.get(Held, { session: h.session });
		const send = withTicks(ref, "send");
		assert.ok(send !== undefined, "the owner holds Send");
		await send.resumeNow(ctx);
	}, context);
	assert.equal((await second).status, "done");
	assert.ok(Date.now() - freed < 1_500, "Resume now freed the held request");
	assert.equal(count(await text(), "After Resume now"), 1);
	assert.equal(await rowOf(), null);
	await waitHeldGone(real);
});

it("real server: Stop while held ends the run aborted, sends nothing and clears the held state", async () => {
	const real = await startReal();
	const { h } = real;
	const ops = await makeOps(real);
	await editSetting(real, async (edit, ctx) => {
		await edit.setReserve({ percent: 20 }, ctx);
		await edit.setOperational({ workspace: ops, on: true }, ctx);
	});
	h.respond([say("Warm up stop"), say("Must not answer")]);
	useReading(10);
	assert.equal((await h.ask("Warm up", context)).status, "done");
	const provider = await waitForProvider(real);
	await readNow(real, provider, 85);
	const asking = h.ask("Stop on the real server", context);
	await waitHeld(real);
	const open = await h.harness(context);
	await stopConversation(open, "1" as ConversationKey, context);
	const record = await asking;
	assert.equal(record.status, "unanswered");
	const live = await open.durable.snapshot(LiveDoc, ROOT_CONVERSATION_ID, context);
	assert.equal(live?.runFailure?.reason, "aborted");
	assert.equal((await text()).includes("Must not answer"), false, "no request was sent");
	assert.equal(await rowOf(), null, "no paused row for a stopped held run");
	await waitHeldGone(real);
});

// The Settings page's usage check on a real server: connected providers at Pi, the shared reader cache and its
// refusals, the same code a resume reads with, and who may ask.

import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import {
	BACKGROUND_CONTEXT as context,
	epochNow,
	epochOf,
	type KindName,
	PI_WORKSPACE,
	ThingsList,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import type { ConversationKey } from "@earendil-works/pi-roam/v1/harness";
import { ModelProvider, type ProviderId } from "@earendil-works/pi-roam/v1/providers";
import { person, thingsStore } from "@earendil-works/pi-roam/v1/testing";
import { AutoResumeSettings, type FailureReport, type UsageReport } from "../plugin/contract.ts";
import {
	as,
	makeSession,
	reportFailure,
	rowOf,
	setEnv,
	settingThing,
	setUsageReport,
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

/** Connected model providers living in Pi, by their kind. */
async function providersInPi(w: World): Promise<Map<string, ProviderId>> {
	return as(w, w.owner, async (ctx) => {
		const ref = await ctx.get(ThingsList, { workspace: PI_WORKSPACE, kind: "" as KindName, from: "here" });
		const watch = await ref.list.watch(ctx);
		try {
			const found = new Map<string, ProviderId>();
			for (const row of watch.value.rows)
				if (row.implements === ModelProvider.name && row.letIn && !row.hidden)
					found.set(row.kind, row.thing as unknown as ProviderId);
			return found;
		} finally {
			await watch.stop();
		}
	});
}

/** Writes models.json with providers kept in Pi and waits until their things are there. */
async function connectProviders(w: World, entries: readonly string[]): Promise<Map<string, ProviderId>> {
	const providers = Object.fromEntries(entries.map((name) => [name, { apiKey: "test-key" }]));
	await writeFile(join(w.t.dataDir, "models.json"), JSON.stringify({ providers }));
	const deadline = Date.now() + 12_000;
	for (;;) {
		const found = await providersInPi(w);
		if (entries.every((name) => [...found.keys()].some((kind) => kind === `pi.providers.${name}`))) return found;
		if (Date.now() >= deadline) throw new Error(`providers never appeared: ${entries.join(", ")}`);
		await sleep(100);
	}
}

async function check(w: World, who = w.owner): Promise<UsageReport> {
	const { thing, pi } = await settingThing(w);
	return as(w, who, async (ctx) => {
		const ref = await ctx.get(AutoResumeSettings.contract, { workspace: pi, thing });
		const edit = withTicks(ref, "edit");
		assert.ok(edit !== undefined, "the caller may edit the setting");
		return edit.check({}, ctx);
	});
}

const resetAt = () => epochOf(epochNow() + 3 * 60 * 60 * 1000);

it("shows what each connected provider answers, fixed order then the others", async () => {
	const byKind = await connectProviders(world, ["openai", "opencode-go", "openai-codex", "anthropic", "radius"]);
	const claude = byKind.get("pi.providers.anthropic")!;
	const go = byKind.get("pi.providers.opencode-go")!;
	const codex = byKind.get("pi.providers.openai-codex")!;
	const openai = byKind.get("pi.providers.openai")!;
	const reset = resetAt();
	setUsageReport(async (provider) => {
		if (provider === claude)
			return {
				usage: {
					kind: "windows",
					windows: [
						{ label: "5-hour limit", percent: 43, reset },
						{ label: "weekly", percent: 61, reset },
					],
				},
			};
		if (provider === go) return { usage: { kind: "unknown" }, problem: { kind: "refused", status: 429 } };
		if (provider === codex)
			return { usage: { kind: "windows", windows: [{ label: "5-hour limit", percent: 10, reset }] } };
		if (provider === openai) return { usage: { kind: "unknown" }, problem: { kind: "refused", status: 503 } };
		return { usage: { kind: "none" } };
	});
	const report = await check(world);
	assert.deepEqual(
		report.providers.map((p) => [p.label, p.state.kind === "read" ? "read" : p.state.problem.kind] as const),
		[
			["Claude", "read"],
			["Codex", "read"],
			["OpenCode Go", "refused"],
			["OpenAI", "refused"],
		],
		"Claude, Codex, OpenCode Go, then the other providers",
	);
	const claudeLine = report.providers.find((p) => p.label === "Claude")!;
	assert.ok(claudeLine.checkedAt > 0);
	assert.deepEqual(claudeLine.state.kind === "read" ? claudeLine.state.windows.map((w) => [w.label, w.percent]) : [], [
		["5-hour limit", 43],
		["weekly", 61],
	]);
	const goLine = report.providers.find((p) => p.label === "OpenCode Go")!;
	assert.deepEqual(goLine.state.kind === "unreadable" ? goLine.state.problem : undefined, {
		kind: "refused",
		status: 429,
	});
	assert.deepEqual(report.other, ["Radius"]);
});

it("reads once in its 60 s cache, checks again after it, and keeps going after a failure", async () => {
	const byKind = await connectProviders(world, ["anthropic", "opencode-go"]);
	const claude = byKind.get("pi.providers.anthropic")!;
	const go = byKind.get("pi.providers.opencode-go")!;
	const reset = resetAt();
	let reads = 0;
	let goFails = true;
	setUsageReport(async (provider) => {
		reads++;
		if (provider === claude)
			return { usage: { kind: "windows", windows: [{ label: "5-hour limit", percent: 20, reset }] } };
		if (provider === go && goFails) throw new Error("network went away");
		if (provider === go) return { usage: { kind: "windows", windows: [{ label: "rolling", percent: 5, reset }] } };
		return { usage: { kind: "none" } };
	});
	setEnv("PI_AUTO_RESUME_SECOND_MS", "1000");
	const first = await check(world);
	const afterFirst = reads;
	assert.equal(first.providers.length, 2, "both providers are read");
	assert.equal(first.providers.find((p) => p.label === "Claude")!.state.kind, "read");
	assert.equal(first.providers.find((p) => p.label === "OpenCode Go")!.state.kind, "unreadable");
	const second = await check(world);
	assert.equal(reads, afterFirst, "a second look within 60 s reads nothing again");
	assert.equal(
		second.providers.find((p) => p.label === "Claude")!.checkedAt,
		first.providers.find((p) => p.label === "Claude")!.checkedAt,
		"the checked time is when it was read",
	);
	// After the cache runs out, a failed provider is read again and the next one still answers.
	goFails = false;
	setEnv("PI_AUTO_RESUME_SECOND_MS", "0.05");
	await sleep(20);
	const third = await check(world);
	assert.ok(reads > afterFirst, "after 60 s it reads again");
	assert.equal(third.providers.find((p) => p.label === "OpenCode Go")!.state.kind, "read");
	assert.ok(
		third.providers.find((p) => p.label === "Claude")!.checkedAt >=
			first.providers.find((p) => p.label === "Claude")!.checkedAt,
	);
});

it("does not touch a waiting row even when a check fails, and a later check still reads", async () => {
	const byKind = await connectProviders(world, ["anthropic"]);
	const claude = byKind.get("pi.providers.anthropic")!;
	const reset = resetAt();
	let fail = true;
	setUsageReport(async (provider) => {
		if (provider === claude && fail) throw new Error("network went away");
		if (provider === claude)
			return { usage: { kind: "windows", windows: [{ label: "weekly", percent: 40, reset }] } };
		return { usage: { kind: "windows", windows: [{ label: "weekly", percent: 100, reset }] } };
	});
	const { session } = await makeSession(world, "Work", []);
	await reportFailure(world, session, {
		conversation: "1" as ConversationKey,
		task: 1,
		first: 1,
		byPerson: true,
		provider: "provider-waiting" as ProviderId,
		model: "model-1" as never,
		failedAt: epochNow(),
	} satisfies FailureReport);
	const before = await rowOf(world, session);
	assert.ok(before !== null);
	setEnv("PI_AUTO_RESUME_SECOND_MS", "0.01");
	const failed = await check(world);
	assert.equal(failed.providers[0]?.state.kind, "unreadable");
	assert.deepEqual(await rowOf(world, session), before, "a failed check leaves the row exactly as it was");
	fail = false;
	await sleep(15);
	const report = await check(world);
	assert.equal(report.providers[0]?.state.kind, "read");
	assert.deepEqual(await rowOf(world, session), before, "a later check leaves the row exactly as it was");
});

it("reports a read deadline as timed out", async () => {
	await connectProviders(world, ["anthropic"]);
	setUsageReport(async () => new Promise(() => {}));
	setEnv("PI_AUTO_RESUME_READ_MS", "5");
	const report = await check(world);
	const claude = report.providers.find((p) => p.label === "Claude")!;
	assert.deepEqual(claude.state.kind === "unreadable" ? claude.state.problem : undefined, { kind: "timedOut" });
});

it("lets only a person who may edit the setting ask for a check", async () => {
	await connectProviders(world, ["anthropic"]);
	const { thing, pi } = await settingThing(world);
	const vera = await person(world.t, { name: "Vera", in: [pi, world.home], role: "admin" }, context);
	const store = await thingsStore(world.t.host, context);
	await as(world, vera, async (ctx) => {
		const ref = await ctx.get(AutoResumeSettings.contract, { workspace: pi, thing });
		const edit = withTicks(ref, "edit");
		assert.ok(edit !== undefined, "a person who may edit has Edit");
		const called = edit.check;
		assert.ok(called !== undefined, "Edit gives the check method");
		await store.setRole(
			{
				workspace: pi,
				party: { kind: "person", person: vera.person },
				role: "viewer",
				source: { kind: "manual" },
				by: { kind: "plugin", plugin: "pi.testing" as never },
			},
			context,
		);
		await sleep(75);
		const fresh = await ctx.get(AutoResumeSettings.contract, { workspace: pi, thing });
		assert.equal(withTicks(fresh, "edit"), undefined, "a viewer has no Edit");
		await assert.rejects(called({}, ctx), (error: unknown) => {
			assert.equal((error as { code?: unknown }).code, "forbidden");
			return true;
		});
	});
});

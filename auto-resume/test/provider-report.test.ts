// The real provider path: a test server with Pi's built-in kinds (an OAuth sign-in and an API key), invented
// credentials and a stand-in fetch only. No provider, sign-in or usage address is contacted.

import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import {
	BACKGROUND_CONTEXT as context,
	epochNow,
	type KindName,
	PI_WORKSPACE,
	ThingsList,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { flowOf } from "@earendil-works/pi-roam/v1/auth";
import { builtInKindOf, type ModelId, ModelProvider, type ProviderId } from "@earendil-works/pi-roam/v1/providers";
import { makeThing, Things } from "@earendil-works/pi-roam/v1/server";
import { CredentialSignIns } from "@earendil-works/pi-roam/v1/server/auth";
import { AutoResumeSettings, ResumeNote, type UsageReport } from "../plugin/contract.ts";
import type { FetchLike } from "../plugin/usage.ts";
import { CLAUDE_SCRIPT_ENV } from "./fake-model/contract.ts";
import {
	as,
	entriesOf,
	makeSessionWith,
	sendAsPerson,
	setEnv,
	settingThing,
	sleep,
	startWorld,
	stopWorld,
	type World,
	waitRow,
} from "./fixture.ts";

let world: World;

beforeEach(async () => {
	world = await startWorld([], { usage: false });
});

afterEach(async () => {
	await stopWorld(world);
});

/** A built-in kind's provider made by a real finished sign-in of the owner, as the Settings sign-in makes it. */
async function signedInProvider(w: World, providerType: string, credential: unknown): Promise<ProviderId> {
	const deadline = Date.now() + 3_000;
	for (;;) {
		try {
			return await w.t.host.root(async (ctx) => {
				const signIns = await ctx.get(CredentialSignIns, { person: w.owner.person });
				const kind = builtInKindOf(providerType)!;
				const attempt = await signIns.hold({ flow: flowOf(kind), credential }, ctx);
				const things = await ctx.get(Things, {});
				const pi = await things.pi({}, ctx);
				const { thing } = await makeThing(
					things,
					kind,
					{
						workspace: pi,
						name: providerType === "anthropic" ? "Claude" : "OpenCode Go",
						input: { attempt },
						by: { kind: "person", person: w.owner.person },
					},
					ctx,
				);
				return thing as unknown as ProviderId;
			}, context);
		} catch (error) {
			if ((error as { code?: string }).code !== "pi.secrets.vault-failed" || Date.now() > deadline) throw error;
			await sleep(50);
		}
	}
}

/** Sets a plain header on the provider in Settings, making an app-made configuration. */
async function configureHeader(w: World, provider: ProviderId, name: string, value: string): Promise<void> {
	const pi = await w.t.host.root(async (ctx) => (await ctx.get(Things, {})).pi({}, ctx), context);
	await as(w, w.owner, async (ctx) => {
		const anthropic = builtInKindOf("anthropic")!;
		const ref = await ctx.get(anthropic.contract, { workspace: pi, thing: provider as never });
		const configure = withTicks(ref, "configure");
		assert.ok(configure !== undefined, "owner may configure");
		await configure.setHeader({ name, value }, ctx);
	});
}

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

/** Writes models.json with one OpenCode Go entry holding only its apiKey, and waits until its thing is there. */
async function connectKeptGo(w: World): Promise<ProviderId> {
	await writeFile(
		join(w.t.dataDir, "models.json"),
		JSON.stringify({ providers: { "opencode-go": { apiKey: "fake-kept-key" } } }),
	);
	const deadline = Date.now() + 12_000;
	for (;;) {
		const found = await providersInPi(w);
		for (const [kind, provider] of found) if (kind === "pi.providers.opencode-go") return provider;
		if (Date.now() >= deadline) throw new Error("the kept provider never appeared");
		await sleep(100);
	}
}

/** Runs the Settings check with a stand-in fetch answering only the usage addresses. */
async function checkWith(
	w: World,
	fetch: FetchLike,
): Promise<{ readonly report: UsageReport; readonly calls: { readonly url: string; readonly auth?: string }[] }> {
	const { thing, pi } = await settingThing(w);
	const realFetch = globalThis.fetch;
	const calls: { readonly url: string; readonly auth?: string }[] = [];
	const standIn = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
		const headers = new Headers(init?.headers);
		const authorization = headers.get("authorization");
		calls.push({ url: String(input), ...(authorization === null ? {} : { auth: authorization }) });
		return await fetch(String(input), init ?? {});
	};
	globalThis.fetch = standIn as unknown as typeof realFetch;
	try {
		const report = await as(w, w.owner, async (ctx) => {
			const ref = await ctx.get(AutoResumeSettings.contract, { workspace: pi, thing });
			const edit = withTicks(ref, "edit");
			assert.ok(edit !== undefined);
			return edit.check({}, ctx);
		});
		return { report, calls };
	} finally {
		globalThis.fetch = realFetch;
	}
}

const json = (body: unknown, status = 200): Response =>
	new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const resetAt = () => new Date(epochNow() + 3 * 60 * 60 * 1000).toISOString();

it("reads Claude with its OAuth sign-in and OpenCode Go with its API key, neither configured", async () => {
	await signedInProvider(world, "anthropic", {
		type: "oauth",
		access: "fake-claude-access",
		refresh: "fake-claude-refresh",
		expires: epochNow() + 3_600_000,
	});
	await signedInProvider(world, "opencode-go", { type: "api_key", key: "fake-go-key" });
	const reset = resetAt();
	const { report, calls } = await checkWith(world, async (url) => {
		if (url === "https://api.anthropic.com/api/oauth/usage")
			return json({
				limits: [
					{ kind: "five_hour", percent: 43, resets_at: reset },
					{ kind: "seven_day", percent: 61, resets_at: reset },
				],
			});
		if (url === "https://opencode.ai/zen/go/v1/usage")
			return json({ usage: { rolling: { percent: 31.4, resetsAt: reset } } });
		throw new Error(`unexpected fetch ${url}`);
	});
	const claude = report.providers.find((p) => p.label === "Claude")!;
	assert.equal(claude.state.kind, "read", JSON.stringify(claude));
	assert.deepEqual(claude.state.kind === "read" ? claude.state.windows.map((w) => [w.label, w.percent]) : [], [
		["5-hour limit", 43],
		["weekly", 61],
	]);
	const go = report.providers.find((p) => p.label === "OpenCode Go")!;
	assert.equal(go.state.kind, "read", JSON.stringify(go));
	assert.deepEqual(go.state.kind === "read" ? go.state.windows.map((w) => [w.label, w.percent]) : [], [
		["rolling", 31.4],
	]);
	assert.deepEqual(calls, [
		{ url: "https://api.anthropic.com/api/oauth/usage", auth: "Bearer fake-claude-access" },
		{ url: "https://opencode.ai/zen/go/v1/usage", auth: "Bearer fake-go-key" },
	]);
	assert.deepEqual(report.other, []);
});

it("reports Pi's own refusal for OpenCode Go kept from models.json with only an apiKey", async () => {
	await connectKeptGo(world);
	const { report, calls } = await checkWith(world, async (url) => {
		throw new Error(`unexpected fetch ${url}`);
	});
	const go = report.providers.find((p) => p.label === "OpenCode Go")!;
	assert.deepEqual(go.state.kind === "unreadable" ? go.state.problem : undefined, {
		kind: "piRefused",
		code: "pi.providers.needs-model",
	});
	assert.deepEqual(calls, [], "no usage address is contacted");
	assert.deepEqual(report.other, []);
});

it("reports Pi's own refusal for Claude with an app-made configuration (a header)", async () => {
	const claude = await signedInProvider(world, "anthropic", {
		type: "oauth",
		access: "fake-claude-access",
		refresh: "fake-claude-refresh",
		expires: epochNow() + 3_600_000,
	});
	await configureHeader(world, claude, "x-extra", "1");
	const { report, calls } = await checkWith(world, async (url) => {
		throw new Error(`unexpected fetch ${url}`);
	});
	const line = report.providers.find((p) => p.label === "Claude")!;
	assert.deepEqual(line.state.kind === "unreadable" ? line.state.problem : undefined, {
		kind: "piRefused",
		code: "pi.providers.needs-model",
	});
	assert.deepEqual(calls, [], "no usage address is contacted");
});

it("resumes once at the reset through the real built-in Claude reader", async () => {
	const claude = await signedInProvider(world, "anthropic", {
		type: "oauth",
		access: "fake-claude-access",
		refresh: "fake-claude-refresh",
		expires: epochNow() + 3_600_000,
	});
	setEnv("PI_AUTO_RESUME_MINUTE_MS", "5");
	setEnv("PI_AUTO_RESUME_SECOND_MS", "1");
	// Enough margin for setup and the first look under a loaded full-suite run.
	const reset = epochNow() + 8_000;
	const limit = `429 GoUsageLimitError: You have reached your monthly usage limit. Limit: monthly. resets_at: "${new Date(reset).toISOString()}". Use balance to continue.`;
	setEnv(CLAUDE_SCRIPT_ENV, JSON.stringify([`!error ${limit}`, "Finished after the reset."]));
	const { session } = await makeSessionWith(world, "Work", claude, "claude-sonnet-5-5" as ModelId);
	const realFetch = globalThis.fetch;
	const calls: { readonly at: number; readonly auth: string | null }[] = [];
	globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
		const url = String(input);
		if (url !== "https://api.anthropic.com/api/oauth/usage") throw new Error(`unexpected fetch ${url}`);
		const at = Date.now();
		const auth = new Headers(init?.headers).get("authorization");
		calls.push({ at, auth });
		const resets = new Date(reset).toISOString();
		return json({
			limits: [{ kind: "session", percent: at < reset ? 100 : 0, resets_at: resets }],
		});
	}) as typeof realFetch;
	try {
		await sendAsPerson(world, world.owner, session, "Do the work.");
		const closed = await waitRow(world, session, (row) => row?.seenClosed === true);
		assert.ok(closed !== null, "the closed window was read while the row waited");
		assert.equal(closed.resetAt, reset);
		const sent = await waitRow(world, session, (row) => row?.state === "sent");
		const sentAt = Date.now();
		assert.ok(sent !== null, "the row resumed");
		assert.equal(sent.attempts, 1, "an automatic resume counted one attempt");
		assert.ok(sentAt >= reset, "it did not resume before the reset");
		assert.ok(
			calls.some((call) => call.at < reset) && calls.some((call) => call.at >= reset),
			`read a closed window, then an open one at the reset: ${JSON.stringify(calls.map((call) => call.at - reset))}`,
		);
		assert.ok(calls.length >= 2);
		assert.ok(calls.every((call) => call.auth === "Bearer fake-claude-access"));
		let entries = await entriesOf<{ kind?: string }>(world, world.owner, session);
		const deadline = Date.now() + 8_000;
		while (
			(!entries.some((entry) => entry.kind === ResumeNote.kind) ||
				!JSON.stringify(entries).includes("Finished after the reset.")) &&
			Date.now() < deadline
		) {
			await sleep(50);
			entries = await entriesOf<{ kind?: string }>(world, world.owner, session);
		}
		assert.equal(entries.filter((entry) => entry.kind === ResumeNote.kind).length, 1, "resumed once");
		assert.equal(JSON.stringify(entries).split("Finished after the reset.").length - 1, 1, "one continued answer");
	} finally {
		globalThis.fetch = realFetch;
	}
});

// One test's throwaway server, session harness and phone, shared by the alert server tests' files so `node --test` runs
// them in parallel (a process per file): what an agent does, who is alerted, and what a browser reads.

import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { webSocketLink } from "@earendil-works/chord";
import {
	type Ctx,
	BACKGROUND_CONTEXT as context,
	createHost,
	epochNow,
	type Host,
	type PiRoamPrincipal,
	type SignInId,
	until,
} from "@earendil-works/pi-roam/v1";
import { WebSocket } from "@earendil-works/pi-roam/v1/server";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import {
	owner as machineOwner,
	type PagePerson,
	TEST_MODEL_PROVIDER,
	type TestHarness,
	type TestServer,
	testHarness,
	testServer,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { Alerts, type SessionEvent, SessionEvents } from "../contract.ts";
import { type PushService, pushService, testBrowser } from "./push-service.ts";

/** The repository root, which is the plugin folder. */
const REPO = fileURLToPath(new URL("../", import.meta.url));
/** Folders of the repository that are not part of the plugin Pi loads. */
const NOT_PLUGIN = new Set(["test", "dev", "scripts", "node_modules", ".git", ".alerts", "shots"]);

export type CopiedRepo = { readonly root: string; readonly fake: string; readonly remove: () => Promise<void> };

/**
 * Copies the plugin to a temporary repository: the plugin files under `plugin/`, the test's stand-in push service
 * under `test/`. Pi refuses a plugin inside another plugin's folder, so the test server cannot load them from this
 * repository. The stand-in's import of the copied plugin's contract is pointed at the copy.
 */
export async function copyRepo(): Promise<CopiedRepo> {
	const dir = await mkdtemp(join(tmpdir(), "pi-alerts-repo-"));
	const root = join(dir, "plugin");
	const fake = join(dir, "test", "fake-push");
	await mkdir(root, { recursive: true });
	for (const entry of await readdir(REPO, { withFileTypes: true })) {
		if (NOT_PLUGIN.has(entry.name)) continue;
		await cp(join(REPO, entry.name), join(root, entry.name), { recursive: true });
	}
	await cp(join(REPO, "test", "fake-push"), fake, { recursive: true });
	const server = join(fake, "server.ts");
	const text = await readFile(server, "utf8");
	await writeFile(server, text.replace('"../../contract.server.ts"', '"../../plugin/contract.server.ts"'));
	return { root, fake, remove: () => rm(dir, { recursive: true, force: true }) };
}

export const ASK = "pi__things__workspace__ask";
export const SPAWN = "pi__subagents__tools__spawn";

/** The worker's timings, shortened for tests: still long enough to tell a quick run from one a person queued. */
export const TEST_FINISHED_AFTER_MS = 1_200;
export const TEST_SETTLE_MS = 150;

export let service: PushService;
export let t: TestServer;
export let h: TestHarness;
export let owner: PagePerson;
export let phone: ReturnType<typeof testBrowser>;
let copied: CopiedRepo | undefined;
const savedEnv = new Map<string, string | undefined>();

function setEnv(key: string, value: string): void {
	if (!savedEnv.has(key)) savedEnv.set(key, process.env[key]);
	process.env[key] = value;
}

function restoreEnv(): void {
	for (const [key, value] of savedEnv) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	savedEnv.clear();
}

/** Hooks for `beforeEach` in each test file. */
export async function setUp(): Promise<void> {
	setEnv("PI_ALERTS_FINISHED_AFTER_MS", String(TEST_FINISHED_AFTER_MS));
	setEnv("PI_ALERTS_SETTLE_MS", String(TEST_SETTLE_MS));
	copied = await copyRepo();
	service = await pushService();
	t = await testServer({ plugins: [copied.root, copied.fake, TEST_MODEL_PROVIDER] }, context);
	owner = await machineOwner(t, context);
	h = await testHarness(t, { plugins: [copied.root], settings: "agent thing" }, context);
	phone = testBrowser(service, "/phone", "Chrome · Android");
	// As a browser does: the key first, which its subscription is made with.
	await mine(owner, (alerts, ctx) => alerts.key({}, ctx));
	await mine(owner, (alerts, ctx) => alerts.add(phone.device, ctx));
}

/** Hook for `afterEach` in each test file. */
export async function tearDown(): Promise<void> {
	try {
		await h?.close(context);
	} finally {
		try {
			await closePages();
			await t?.close(context);
			await service?.close();
		} finally {
			try {
				await copied?.remove();
				copied = undefined;
			} finally {
				restoreEnv();
			}
		}
	}
}

/** Restarts the fixture's server, so `t` and page links from here on use the new one. */
export async function restartServer(): Promise<TestServer> {
	t = await t.restart(context);
	return t;
}

export function call(code: string) {
	return fauxAssistantMessage([fauxToolCall("codemode", { code })], { stopReason: "toolUse" });
}

export function say(text: string) {
	return fauxAssistantMessage([fauxText(text)]);
}

export function finished(event: string, text?: string): SessionEvent {
	return { kind: "finished", event, at: epochNow(), ...(text === undefined ? {} : { text }) };
}

/** Reports `event` as the session's worker. */
export function report(event: SessionEvent) {
	return h.host.root(async (ctx) => (await ctx.get(SessionEvents, {})).report(event, ctx), context);
}

export function mine<T>(
	who: PagePerson,
	run: (alerts: AlertsRef, ctx: Ctx<PiRoamPrincipal>) => Promise<T>,
): Promise<T> {
	return as(who, async (ctx) => run(await alertsIn(ctx), ctx));
}

export const alertsIn = (ctx: Ctx<PiRoamPrincipal>) => ctx.get(Alerts, {});
type AlertsRef = Awaited<ReturnType<typeof alertsIn>>;

export function devicesOf(who: PagePerson) {
	return mine(who, (alerts, ctx) => until(alerts.devices, () => true, within("the devices", ctx)));
}

/** One browser signed in for real, as its page is: a link with a token of the sign-in plugin's. */
type SignedIn = { readonly host: Host<PiRoamPrincipal>; readonly signIn: SignInId };
const pages = new Map<string, Promise<SignedIn>>();

export async function signedIn({ person: who, name }: PagePerson): Promise<SignedIn> {
	const { token, signIn } = await t.host.root(
		async (ctx) =>
			(await ctx.get(SignIns, {})).issue(
				{ person: who, name, provider: "test", subject: who, label: "", kind: "browser" },
				ctx,
			),
		context,
	);
	const socket = new WebSocket(`ws://127.0.0.1:${t.port}/chord`, { headers: { authorization: `Bearer ${token}` } });
	const page = createHost<PiRoamPrincipal>({ onError: () => {} });
	page.connect(webSocketLink(socket), { principal: { kind: "server" } }, context);
	await page.load([], context);
	return { host: page, signIn };
}

/** Runs `run` in `who`'s browser, the same one each time in a test. */
export async function as<T>(who: PagePerson, run: (ctx: Ctx<PiRoamPrincipal>) => Promise<T>): Promise<T> {
	let page = pages.get(who.person);
	if (page === undefined) {
		page = signedIn(who);
		pages.set(who.person, page);
	}
	return (await page).host.root(run, context);
}

export async function closePages(): Promise<void> {
	const open = await Promise.all(pages.values());
	pages.clear();
	await Promise.all(open.map(({ host }) => host.close(context)));
}

export async function poll(done: () => Promise<boolean>): Promise<void> {
	for (let tries = 0; tries < 500; tries++) {
		if (await done()) return;
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
	assert.fail("nothing came");
}

export function came(count: number): Promise<void> {
	return poll(async () => service.got.length >= count);
}

/** Long enough for an alert that must not come: the worker's settle after a run's end and its way to the phone. */
export function quiet(): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, 3 * TEST_SETTLE_MS + 500));
}

/** The files below `root` whose bytes hold `text`. */
export async function holding(root: string, text: string): Promise<string[]> {
	const found: string[] = [];
	for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
		if (!entry.isFile()) continue;
		const path = join(entry.parentPath, entry.name);
		if ((await readFile(path)).includes(text)) found.push(path);
	}
	return found;
}

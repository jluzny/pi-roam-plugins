// In a real page: the pause chip's three texts, the muted note once work continues, and the one switch in Settings.

import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import {
	BACKGROUND_CONTEXT as context,
	epochNow,
	epochOf,
	type KindName,
	PI_WORKSPACE,
	type SessionId,
	ThingsList,
	until,
	type Watchable,
	type WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { ModelProvider, type ProviderId } from "@earendil-works/pi-roam/v1/providers";
import {
	BROWSER_SKIP,
	DESKTOP,
	ids,
	openPage,
	owner,
	PHONE,
	person,
	SHOTS,
	TEST_MODEL_PROVIDER,
	thingsStore,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { AutoResumeSettings, Held, type HeldView } from "../plugin/contract.ts";
import { AutoResumeStore } from "../plugin/store.ts";
import {
	as,
	entriesOf,
	forgetClients,
	makePluginRepo,
	makeSession,
	restoreEnv,
	sendAsPerson,
	setEnv,
	settingThing,
	setUsage,
	setUsageRaw,
	setUsageReport,
	sleep,
	type World,
	waitRow,
} from "./fixture.ts";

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

for (const [name, viewport, colorScheme] of [
	["desktop", DESKTOP, "light"],
	["phone", PHONE, "dark"],
] as const) {
	it(`shows the pause chip, the resumed note and the switch (${name})`, { skip: BROWSER_SKIP }, async () => {
		setEnv("PI_AUTO_RESUME_MINUTE_MS", "60000");
		setEnv("PI_AUTO_RESUME_SECOND_MS", "1");
		const repo = await makePluginRepo(["auto-resume"]);
		const page = await openPage(
			{
				plugins: [
					repo,
					join(repo, "auto-resume/test/fake-usage"),
					join(repo, "auto-resume/test/fake-model"),
					TEST_MODEL_PROVIDER,
				],
				as: owner,
				viewport,
				colorScheme,
				allowWarnings: "the test model",
			},
			context,
		);
		const folder = await mkdtemp(join(tmpdir(), "pi-auto-resume-page-"));
		try {
			const { browser: b, server: t } = page;
			forgetClients();
			const store = await thingsStore(t.host, context);
			const home = await store.makeWorkspace(
				{
					kind: Project.name,
					workspace: store.pi,
					name: "Home",
					input: { folder: ids.folder(folder) },
					by: { kind: "person", person: page.as.person },
				},
				context,
			);
			const world: World = { t, owner: page.as, home, folder };
			const made = await makeSession(world, "Work", [
				"!error 429 GoUsageLimitError: You have reached your monthly usage limit. Limit: monthly, resets_in_seconds: 30. Use balance to continue.",
				"!error 429 GoUsageLimitError: You have reached your monthly usage limit. Limit: monthly.",
				"Fine.",
				"!error 429 GoUsageLimitError: You have reached your monthly usage limit. Limit: monthly.",
				"Continuing.",
				"!error 429 GoUsageLimitError: You have reached your monthly usage limit. Limit: monthly.",
			]);
			const session: SessionId = made.session;
			const workspace: WorkspaceId = made.workspace;
			await page.open(`/w/${store.pi}/${home}/${workspace}`);

			// 1. A closed window with a reset ahead: "Paused until ...".
			setUsage(async () => ({ kind: "closed", resetAt: epochOf(epochNow() + 30_000) }));
			await sendAsPerson(world, page.as, session, "Do the work.");
			await waitRow(world, session, (r) => r?.seenClosed === true);
			await b.wait(`document.querySelector("[data-auto-resume-chip]") !== null`);
			const paused = await b.text("[data-auto-resume-chip]");
			assert.match(paused, /Paused until /);
			await b.screenshot(join(SHOTS, `auto-resume-${name}-paused.png`));
			await b.click("[data-auto-resume-cancel]");
			await b.wait(`document.querySelector("[data-auto-resume-chip]") === null`);
			await waitRow(world, session, (r) => r === null);

			// 2. A reset no endpoint knows: "Trying again at ...". A person's message hides the chip at once, though
			// the row itself stays waiting until the next look.
			setUsage(async () => ({ kind: "none" }));
			await sendAsPerson(world, page.as, session, "Try again later.");
			const waiting = await waitRow(world, session, (r) => r != null && r.resetAt === 0);
			assert.ok(waiting !== null);
			await b.wait(`document.querySelector("[data-auto-resume-chip]") !== null`);
			const trying = await b.text("[data-auto-resume-chip]");
			assert.match(trying, /Trying again at /);
			await b.screenshot(join(SHOTS, `auto-resume-${name}-trying.png`));
			await sendAsPerson(world, page.as, session, "Never mind.");
			await b.wait(`document.body.innerText.includes("Fine.")`);
			await b.wait(`document.querySelector("[data-auto-resume-chip]") === null`);
			const still = await waitRow(world, session, (r) => r?.state === "waiting");
			assert.ok(still !== null);

			// A new failure brings the chip back; Resume now continues at once.
			await sendAsPerson(world, page.as, session, "Try again.");
			const back = await waitRow(world, session, (r) => r != null && r.task > waiting.task);
			assert.ok(back !== null && back.resetAt === 0);
			await b.wait(`document.querySelector("[data-auto-resume-chip]") !== null`);
			await b.click("[data-auto-resume-now]");
			await b.wait(`document.querySelector("[data-auto-resume-chip]") === null`);
			await b.wait(`document.querySelector("[data-auto-resume-note]") !== null`);
			const note = await b.text("[data-auto-resume-note]");
			assert.match(note, /Resumed after a limit, paused /);
			await b.screenshot(join(SHOTS, `auto-resume-${name}-resumed.png`));

			// 3. Closed with no reset for 8 looks: "Stopped after 8 tries".
			await new Promise((resolve) => setTimeout(resolve, 150));
			setEnv("PI_AUTO_RESUME_MINUTE_MS", "1");
			setUsage(async () => ({ kind: "closed" }));
			await sendAsPerson(world, page.as, session, "Another try.");
			await waitRow(world, session, (r) => r?.state === "blocked");
			await b.wait(`document.querySelector("[data-auto-resume-chip]")?.innerText.includes("Stopped after 8 tries")`);
			await b.screenshot(join(SHOTS, `auto-resume-${name}-stopped.png`));

			// 3b. A dropped connection: the chip says "Trying again at ...", and the muted line names the connection.
			setEnv("PI_AUTO_RESUME_MINUTE_MS", "60000");
			setEnv("PI_AUTO_RESUME_SECOND_MS", "1");
			const troubleSession = await makeSession(world, "Connection", ["!error the link closed", "Continuing."]);
			await page.open(`/w/${store.pi}/${home}/${troubleSession.workspace}`);
			await sendAsPerson(world, world.owner, troubleSession.session, "Try the connection.");
			const troubleRow = await waitRow(world, troubleSession.session, (r) => r != null && r.resetAt === 0);
			assert.ok(troubleRow !== null);
			await b.wait(`document.querySelector("[data-auto-resume-chip]")?.innerText.includes("Trying again at ")`);
			await b.screenshot(join(SHOTS, `auto-resume-${name}-connection-waiting.png`));
			await b.click("[data-auto-resume-now]");
			await b.wait(`document.querySelector("[data-auto-resume-chip]") === null`);
			await b.wait(`document.querySelector("[data-auto-resume-note]") !== null`);
			const connectionNote = await b.text("[data-auto-resume-note]");
			assert.match(connectionNote, /Resumed after a connection problem, paused /);
			await b.screenshot(join(SHOTS, `auto-resume-${name}-connection-resumed.png`));

			// 4. The one switch in Settings, with one line per connected provider for an editor.
			const byKind = await connectProviders(world, ["anthropic", "opencode-go", "openai-codex", "openai"]);
			const claude = byKind.get("pi.providers.anthropic")!;
			const go = byKind.get("pi.providers.opencode-go")!;
			const codex = byKind.get("pi.providers.openai-codex")!;
			const reset = epochOf(epochNow() + 3 * 24 * 60 * 60 * 1000);
			let reads = 0;
			setUsageReport(async (provider) => {
				reads++;
				if (provider === claude)
					return {
						usage: {
							kind: "windows",
							windows: [
								{ label: "5-hour limit", percent: 43, reset },
								{ label: "weekly", percent: 61, reset },
								{ label: "Opus weekly", percent: 40, blocked: true, reset },
							],
						},
					};
				if (provider === go) return { usage: { kind: "unknown" }, problem: { kind: "refused", status: 429 } };
				if (provider === codex)
					return { usage: { kind: "windows", windows: [{ label: "5-hour limit", percent: 10, reset }] } };
				return { usage: { kind: "none" } };
			});
			const { thing, pi } = await settingThing(world);
			await page.open(`/w/${pi}/t/${thing}/settings`);
			await b.wait(`document.body.innerText.includes("OpenCode Go: can't be read (refused, 429)")`);
			const afterOpen = reads;
			assert.ok(afterOpen > 0, "opening Settings read the connected providers once");
			await sleep(300);
			assert.equal(reads, afterOpen, "Settings does not poll");
			const text = await b.text("body");
			const switchInfo = JSON.parse(
				await b.evaluate(`(() => {
					const sw = document.querySelector("[data-auto-resume-switch]");
					const label = sw && sw.closest("label");
					if (!label) return "null";
					const rect = label.getBoundingClientRect();
					return JSON.stringify({
						text: label.innerText.trim(),
						clipped: label.scrollWidth > label.clientWidth + 1,
						right: rect.right,
						width: innerWidth,
					});
				})()`),
			) as { readonly text: string; readonly clipped: boolean; readonly right: number; readonly width: number };
			assert.match(switchInfo.text, /^Resume automatically$/);
			assert.equal(switchInfo.clipped, false, "the switch label is not cut off");
			assert.ok(switchInfo.right <= switchInfo.width + 1, "the switch label stays on the phone's screen");
			assert.match(text, /Claude: 5-hour limit 43% used, resets [A-Z][a-z]{2} \d{1,2}/);
			assert.match(text, /weekly 61% used, resets [A-Z][a-z]{2} \d{1,2}/);
			assert.match(text, /Opus weekly: limit reached, resets [A-Z][a-z]{2} \d{1,2}/);
			assert.match(text, /OpenCode Go: can't be read \(refused, 429\)/);
			assert.match(text, /Codex: 5-hour limit 10% used, resets [A-Z][a-z]{2} \d{1,2}/);
			assert.match(text, /OpenAI: no reset time, so interval retries apply\./);
			assert.match(text, /Checked /);
			assert.ok(
				text.indexOf("Claude:") < text.indexOf("Codex:") && text.indexOf("Codex:") < text.indexOf("OpenCode Go:"),
				"the provider lines are in the fixed order",
			);
			const left = await b.evaluate(`(() => {
				const line = document.querySelector("[data-auto-resume-usage]");
				const sw = document.querySelector("[data-auto-resume-switch]");
				const label = sw && sw.closest("label");
				return JSON.stringify({ line: line && line.getBoundingClientRect().x, label: label && label.getBoundingClientRect().x });
			})()`);
			const { line: lineX, label: labelX } = JSON.parse(left as string) as { line: number; label: number };
			assert.equal(lineX, labelX, `the usage lines align with the switch row (${lineX} vs ${labelX})`);
			await b.screenshot(join(SHOTS, `auto-resume-${name}-settings.png`));
			// Check again after the 60 s cache ran out reads the providers again.
			await b.click("[data-auto-resume-check]");
			const deadline = Date.now() + 5_000;
			while (reads <= afterOpen && Date.now() < deadline) await sleep(50);
			assert.ok(reads > afterOpen, "Check again reads the providers again");
			assert.deepEqual(t.errors, []);
			assert.deepEqual(b.errors, []);
		} finally {
			forgetClients();
			Reflect.set(globalThis, "autoResumeFakeUsage", undefined);
			await page.close(context);
			await rm(folder, { recursive: true, force: true });
			await rm(repo, { recursive: true, force: true });
			restoreEnv();
		}
	});
}

it(
	"shows the On hold chip against Paused until, Resume now, and the reserve settings",
	{ skip: BROWSER_SKIP },
	async () => {
		setEnv("PI_AUTO_RESUME_MINUTE_MS", "60000");
		setEnv("PI_AUTO_RESUME_SECOND_MS", "1000");
		const repo = await makePluginRepo(["auto-resume"]);
		const page = await openPage(
			{
				plugins: [
					repo,
					join(repo, "auto-resume/test/fake-usage"),
					join(repo, "auto-resume/test/fake-model"),
					TEST_MODEL_PROVIDER,
				],
				as: owner,
				viewport: DESKTOP,
				colorScheme: "light",
				allowWarnings: "the test model",
			},
			context,
		);
		const folder = await mkdtemp(join(tmpdir(), "pi-auto-resume-reserve-page-"));
		try {
			const { browser: b, server: t } = page;
			forgetClients();
			const store = await thingsStore(t.host, context);
			const home = await store.makeWorkspace(
				{
					kind: Project.name,
					workspace: store.pi,
					name: "Home",
					input: { folder: ids.folder(folder) },
					by: { kind: "person", person: page.as.person },
				},
				context,
			);
			const world: World = { t, owner: page.as, home, folder };
			await mkdir(join(folder, "Ops"), { recursive: true });
			const ops = await store.makeWorkspace(
				{
					kind: Project.name,
					workspace: store.pi,
					name: "Ops",
					input: { folder: ids.folder(join(folder, "Ops")) },
					by: { kind: "person", person: page.as.person },
				},
				context,
			);
			const made = await makeSession(world, "Work", [
				"Warm up.",
				"Held answer.",
				"!error 429 GoUsageLimitError: You have reached your monthly usage limit. Limit: monthly, resets_in_seconds: 30. Use balance to continue.",
			]);
			const sessionUrl = `/w/${store.pi}/${home}/${made.workspace}`;
			const { thing, pi } = await settingThing(world);
			await as(world, page.as, async (ctx) => {
				const ref = await ctx.get(AutoResumeSettings.contract, { workspace: pi, thing });
				const edit = withTicks(ref, "edit");
				assert.ok(edit !== undefined);
				await edit.setReserve({ percent: 20 }, ctx);
				await edit.setOperational({ workspace: ops, on: true }, ctx);
			});
			// The reading is over the line, resetting well within the 5 h 15 min guard.
			const reset = epochOf(epochNow() + 2 * 60 * 60 * 1000);
			setUsageRaw(async () => ({
				kind: "windows",
				windows: [{ percent: 90, reset, span: "fiveHour" as const }],
			}));
			await page.open(sessionUrl);
			// The warm-up request asks with no reading yet: it goes, and its background read lands.
			await sendAsPerson(world, page.as, made.session, "Warm up");
			await b.wait(`document.body.innerText.includes("Warm up.")`);
			await b.wait(`document.body.innerText.includes("Warm up.")`);
			const deadline = Date.now() + 8_000;
			for (;;) {
				const readings = await t.host.root(
					async (ctx) => (await ctx.get(AutoResumeStore, {})).readings.value,
					context,
				);
				if (Object.keys(readings).length > 0) break;
				if (Date.now() >= deadline) assert.fail("the reserve read never landed");
				await sleep(100);
			}
			await sendAsPerson(world, page.as, made.session, "Hold me");
			await b.wait(`document.querySelector("[data-auto-resume-held]") !== null`);

			const combos = [
				["desktop-light", DESKTOP, "light"],
				["desktop-dark", DESKTOP, "dark"],
				["phone-light", PHONE, "light"],
				["phone-dark", PHONE, "dark"],
			] as const;
			for (const [name, viewport, scheme] of combos) {
				await b.size(viewport);
				await b.colorScheme(scheme);
				await page.open(sessionUrl);
				await b.wait(`document.querySelector("[data-auto-resume-held]") !== null`);
				const chip = await b.text("[data-auto-resume-held]");
				assert.match(chip, /^On hold until /);
				assert.match(chip, /The last 20% of the 5-hour limit is kept for operational work\./);
				assert.equal(
					await b.evaluate(`document.querySelector("[data-auto-resume-held] [data-auto-resume-cancel]") !== null`),
					false,
					"the hold chip has no Cancel",
				);
				assert.equal(
					await b.evaluate(`document.querySelector("[data-auto-resume-held] [data-auto-resume-now]") !== null`),
					true,
					"the hold chip offers Resume now",
				);
				assert.equal(
					await b.evaluate(`document.documentElement.scrollWidth <= innerWidth + 1`),
					true,
					"the chip fits the screen without sideways scroll",
				);
				await b.screenshot(join(SHOTS, `auto-resume-reserve-${name}-held.png`));
			}
			// Resume now frees the held session and its answer arrives.
			await b.click("[data-auto-resume-held] [data-auto-resume-now]");
			await b.wait(`document.querySelector("[data-auto-resume-held]") === null`);
			await b.wait(`document.body.innerText.includes("Held answer.")`);
			assert.equal(await b.evaluate(`document.querySelector("[data-auto-resume-chip]") === null`), true);
			assert.equal(await waitRow(world, made.session, (r) => r === null), null);

			// A real limit shows "Paused until" with Cancel, never the hold chip.
			setUsage(async () => ({ kind: "closed", resetAt: epochOf(epochNow() + 30_000) }));
			await sendAsPerson(world, page.as, made.session, "Limit me");
			await waitRow(world, made.session, (r) => r?.seenClosed === true);
			for (const [name, viewport, scheme] of combos) {
				await b.size(viewport);
				await b.colorScheme(scheme);
				await page.open(sessionUrl);
				await b.wait(`document.querySelector("[data-auto-resume-chip]") !== null`);
				const paused = await b.text("[data-auto-resume-chip]");
				assert.match(paused, /^Paused until /);
				assert.equal(
					await b.evaluate(`document.querySelector("[data-auto-resume-held]") === null`),
					true,
					"a real limit shows no hold chip",
				);
				assert.equal(
					await b.evaluate(`document.querySelector("[data-auto-resume-chip] [data-auto-resume-cancel]") !== null`),
					true,
					"a real limit keeps Cancel",
				);
				await b.screenshot(join(SHOTS, `auto-resume-reserve-${name}-paused.png`));
			}
			await b.click("[data-auto-resume-chip] [data-auto-resume-cancel]");
			await b.wait(`document.querySelector("[data-auto-resume-chip]") === null`);

			const settingsUrl = `/w/${pi}/t/${thing}/settings`;
			for (const [name, viewport, scheme] of combos) {
				await b.size(viewport);
				await b.colorScheme(scheme);
				await page.open(settingsUrl);
				await b.wait(`document.querySelector("[data-auto-resume-reserve]") !== null`);
				const body = await b.text("body");
				assert.match(body, /Keep for operational work/);
				assert.match(body, /Sessions in the projects you mark keep working/);
				assert.match(body, /Operational projects/);
				assert.match(body, /Ops/);
				assert.match(body, /Home/);
				assert.equal(
					await b.evaluate(
						`document.querySelector("[data-auto-resume-reserve]").getAttribute("data-auto-resume-reserve")`,
					),
					"20",
				);
				assert.equal(
					await b.evaluate(`document.documentElement.scrollWidth <= innerWidth + 1`),
					true,
					"Settings fits the screen without sideways scroll",
				);
				await b.screenshot(join(SHOTS, `auto-resume-reserve-${name}-settings.png`));
			}
			// The project switch and the percent picker work from the page: a person's edits stick.
			await b.size(DESKTOP);
			await b.colorScheme("light");
			await page.open(settingsUrl);
			await b.wait(`document.querySelector('[data-auto-resume-project="${ops}"]') !== null`);
			const readSetting = () =>
				as(world, page.as, async (ctx) => {
					const ref = await ctx.get(AutoResumeSettings.contract, { workspace: pi, thing });
					const read = withTicks(ref, "read");
					assert.ok(read !== undefined);
					const reserve = await until(read.reserve, (v) => typeof v === "number", within("reserve", ctx));
					const operational = await until(read.operational, (v) => Array.isArray(v), within("operational", ctx));
					return { reserve, operational };
				});
			await b.click("[data-auto-resume-reserve] button");
			await b.wait(`document.querySelectorAll('[role="option"]').length === 11`);
			assert.equal(
				await b.evaluate(
					`[...document.querySelectorAll('[role="option"]')].map((el) => el.textContent.trim()).join(",")`,
				),
				"Off,5%,10%,15%,20%,25%,30%,35%,40%,45%,50%",
			);
			await b.click('[data-pick-option="10"]');
			await b.wait(
				`document.querySelector("[data-auto-resume-reserve]")?.getAttribute("data-auto-resume-reserve") === "10"`,
			);
			await b.wait(`document.body.innerText.includes("reaches 90%")`);
			await waitForSetting(async () => (await readSetting()).reserve === 10, "the percentage changed on the server");
			await b.screenshot(join(SHOTS, "auto-resume-reserve-desktop-light-settings-10.png"));

			// Turning the project's switch off shows the note: nothing is held back until a project is marked.
			await b.click(`[data-auto-resume-project="${ops}"]`);
			await b.wait(`document.querySelector("[data-auto-resume-no-places]") !== null`);
			await b.wait(
				`document.querySelector('[data-auto-resume-project="${ops}"]')?.getAttribute("aria-checked") === "false"`,
			);
			assert.equal(
				(await b.text("[data-auto-resume-no-places]")).trim(),
				"Nothing is held back until you mark a project.",
			);
			assert.deepEqual((await readSetting()).operational, [], "the switch unmarked the project on the server");
			await b.settled(`[data-auto-resume-project="${ops}"]`);
			await sleep(250);
			await b.screenshot(join(SHOTS, "auto-resume-reserve-desktop-light-settings-noplaces.png"));
			await b.click(`[data-auto-resume-project="${ops}"]`);
			await b.wait(`document.querySelector("[data-auto-resume-no-places]") === null`);
			await b.wait(
				`document.querySelector('[data-auto-resume-project="${ops}"]')?.getAttribute("aria-checked") === "true"`,
			);
			await waitForSetting(
				async () => (await readSetting()).operational.includes(ops),
				"the switch marked the project again",
			);
			// And the picker goes back to 20%.
			await b.click("[data-auto-resume-reserve] button");
			await b.wait(`document.querySelector('[data-pick-option="20"]') !== null`);
			await b.click('[data-pick-option="20"]');
			await b.wait(
				`document.querySelector("[data-auto-resume-reserve]")?.getAttribute("data-auto-resume-reserve") === "20"`,
			);
			await waitForSetting(async () => (await readSetting()).reserve === 20, "the percentage changed back");
			assert.deepEqual(t.errors, []);
			assert.deepEqual(b.errors, []);
		} finally {
			forgetClients();
			Reflect.set(globalThis, "autoResumeFakeUsage", undefined);
			await page.close(context);
			await rm(folder, { recursive: true, force: true });
			await rm(repo, { recursive: true, force: true });
			restoreEnv();
		}
	},
);

it("shows the reserve settings read-only to a viewer, without controls", { skip: BROWSER_SKIP }, async () => {
	setEnv("PI_AUTO_RESUME_MINUTE_MS", "60000");
	setEnv("PI_AUTO_RESUME_SECOND_MS", "1000");
	const repo = await makePluginRepo(["auto-resume"]);
	const folder = await mkdtemp(join(tmpdir(), "pi-auto-resume-viewer-page-"));
	let sessionUrl = "";
	let settingsUrl = "";
	let sessionId: SessionId | undefined;
	let homeId: WorkspaceId | undefined;
	let viewerPerson: Awaited<ReturnType<typeof owner>>;
	const page = await openPage(
		{
			plugins: [
				repo,
				join(repo, "auto-resume/test/fake-usage"),
				join(repo, "auto-resume/test/fake-model"),
				TEST_MODEL_PROVIDER,
			],
			as: async (server, ctx) => {
				const store = await thingsStore(server.host, ctx);
				const machine = await owner(server, ctx);
				viewerPerson = machine;
				await mkdir(join(folder, "Ops"), { recursive: true });
				const home = await store.makeWorkspace(
					{
						kind: Project.name,
						workspace: store.pi,
						name: "Home",
						input: { folder: ids.folder(folder) },
						by: { kind: "person", person: machine.person },
					},
					ctx,
				);
				homeId = home;
				const ops = await store.makeWorkspace(
					{
						kind: Project.name,
						workspace: store.pi,
						name: "Ops",
						input: { folder: ids.folder(join(folder, "Ops")) },
						by: { kind: "person", person: machine.person },
					},
					ctx,
				);
				const world: World = { t: server, owner: machine, home, folder };
				const { thing, pi } = await settingThing(world);
				await as(world, machine, async (c) => {
					const ref = await c.get(AutoResumeSettings.contract, { workspace: pi, thing });
					const edit = withTicks(ref, "edit");
					assert.ok(edit !== undefined);
					await edit.setReserve({ percent: 20 }, c);
					await edit.setOperational({ workspace: ops, on: true }, c);
				});
				const made = await makeSession(world, "Work", ["Warm up.", "Held answer."]);
				sessionId = made.session;
				sessionUrl = `/w/${store.pi}/${home}/${made.workspace}`;
				settingsUrl = `/w/${pi}/t/${thing}/settings`;
				return await person(server, { name: "Vera", in: [pi, home, ops], role: "viewer" }, ctx);
			},
			viewport: DESKTOP,
			colorScheme: "light",
			allowWarnings: "the test model",
		},
		context,
	);
	try {
		const { browser: b, server: t } = page;
		forgetClients();
		await page.open(sessionUrl);
		const world: World = { t, owner: viewerPerson!, home: homeId!, folder };
		const reset = epochOf(epochNow() + 2 * 60 * 60 * 1000);
		setUsageRaw(async () => ({
			kind: "windows",
			windows: [{ percent: 90, reset, span: "fiveHour" as const }],
		}));
		await sendAsPerson(world, viewerPerson!, sessionId!, "Warm up");
		const deadline = Date.now() + 12_000;
		for (;;) {
			const text = JSON.stringify(await entriesOf(world, viewerPerson!, sessionId!));
			if (text.includes("Warm up.")) break;
			if (Date.now() >= deadline) assert.fail("the warm-up answer never came");
			await sleep(100);
		}
		for (;;) {
			const readings = await t.host.root(
				async (ctx) => (await ctx.get(AutoResumeStore, {})).readings.value,
				context,
			);
			if (Object.keys(readings).length > 0) break;
			await sleep(100);
		}
		await sendAsPerson(world, viewerPerson!, sessionId!, "Hold me");
		const held = await t.host.root(async (ctx) => {
			const ref = await ctx.get(Held, { session: sessionId! });
			const value = await until(
				ref.held as unknown as Watchable<HeldView | null | undefined>,
				(v) => v !== undefined && v !== null,
				within("the viewer's held state", ctx),
			);
			return value ?? null;
		}, context);
		assert.ok(held !== null, "the session is held while the viewer watches");
		// The viewer has no Resume now (no Send): the session shows as working without any control.
		await b.wait(`document.body.innerText.includes("Working")`);
		assert.equal(
			await b.evaluate(`document.querySelector("[data-auto-resume-now]") === null`),
			true,
			"a viewer has no Resume now",
		);

		const combos = [
			["desktop-light", DESKTOP, "light"],
			["desktop-dark", DESKTOP, "dark"],
			["phone-light", PHONE, "light"],
			["phone-dark", PHONE, "dark"],
		] as const;
		for (const [name, viewport, scheme] of combos) {
			await b.size(viewport);
			await b.colorScheme(scheme);
			await page.open(settingsUrl);
			await b.wait(`document.querySelector("[data-auto-resume-reserve]") !== null`);
			const body = await b.text("body");
			assert.match(body, /Keep for operational work/);
			assert.match(body, /Operational projects/);
			assert.match(body, /Ops/);
			assert.match(body, /Home/);
			assert.equal(body.includes("Check again"), false, "a viewer has no Check again");
			assert.equal(
				await b.evaluate(`document.querySelector("[data-auto-resume-reserve] button") === null`),
				true,
				"the percentage is a value, not a picker, for a viewer",
			);
			assert.match(await b.text("[data-auto-resume-reserve]"), /20%/);
			const switches = JSON.parse(
				await b.evaluate(`JSON.stringify([...document.querySelectorAll("[data-auto-resume-project]")].map((el) => ({
					disabled: el.getAttribute("aria-disabled") === "true",
					tabindex: el.getAttribute("tabindex"),
					inputDisabled: el.closest("label")?.querySelector("input")?.disabled === true,
				})))`),
			) as { disabled: boolean; tabindex: string | null; inputDisabled: boolean }[];
			assert.ok(switches.length >= 2, "the viewer sees the project switches");
			for (const sw of switches) {
				assert.equal(sw.disabled, true, "a viewer cannot flip a project switch");
				assert.equal(sw.tabindex, "-1", "a viewer's switch is out of the tab order");
				assert.equal(sw.inputDisabled, true);
			}
			assert.equal(
				await b.evaluate(`document.documentElement.scrollWidth <= innerWidth + 1`),
				true,
				"the viewer's Settings fits the screen",
			);
			await b.screenshot(join(SHOTS, `auto-resume-reserve-${name}-viewer-settings.png`));
		}
		assert.deepEqual(t.errors, []);
		assert.deepEqual(b.errors, []);
	} finally {
		forgetClients();
		Reflect.set(globalThis, "autoResumeFakeUsage", undefined);
		await page.close(context);
		await rm(folder, { recursive: true, force: true });
		await rm(repo, { recursive: true, force: true });
		restoreEnv();
	}
});

/** Waits for a setting read on the server to satisfy `check`. */
async function waitForSetting(check: () => Promise<boolean>, what: string): Promise<void> {
	const deadline = Date.now() + 5_000;
	while (!(await check())) {
		if (Date.now() >= deadline) assert.fail(`timed out waiting for ${what}`);
		await sleep(50);
	}
}

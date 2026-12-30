// In a real page: the pause chip's three texts, the muted note once work continues, and the one switch in Settings.

import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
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
	type WorkspaceId,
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
	SHOTS,
	TEST_MODEL_PROVIDER,
	thingsStore,
} from "@earendil-works/pi-roam/v1/testing";
import {
	as,
	forgetClients,
	makePluginRepo,
	makeSession,
	restoreEnv,
	sendAsPerson,
	setEnv,
	settingThing,
	setUsage,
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

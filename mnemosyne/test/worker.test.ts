// Hermes memory through a real session worker and server: the mapping (Global, a project's override, Disable here, a
// missing profile), the recall and read tools through a script, the prompt section, and a broken bridge that must not
// break the session. Throwaway databases with invented facts only.

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import type { Host, KindName, PiRoamPrincipal } from "@earendil-works/pi-roam/v1";
import { BACKGROUND_CONTEXT as context, type ThingId, type WorkspaceId } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import {
	ids,
	owner,
	type PagePerson,
	TEST_MODEL_PROVIDER,
	type TestHarness,
	type TestServer,
	type TestThings,
	testHarness,
	testServer,
	thingsStore,
} from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { stopActiveBridge } from "../plugin/bridge.ts";
import { HermesMemoryBridge, HermesMemoryKind, type SomeHermesMemoryValue } from "../plugin/contract.ts";
import { fakePython, findHermesPython, type HermesFixture, LONG_TEXT_LENGTH, makeHermesHome } from "./fixture.ts";

const ROOT = fileURLToPath(new URL("../plugin/", import.meta.url));
const KIND: KindName = HermesMemoryKind.name;
const python = findHermesPython();

describe(
	"Hermes memory through a real session worker",
	{ skip: python === undefined ? "Hermes not installed" : false },
	() => {
		let fixture: HermesFixture;
		let t: TestServer;
		let me: PagePerson;
		let things: TestThings;
		let pi: WorkspaceId;
		let seed: ThingId;
		const savedEnv = new Map<string, string | undefined>();
		const clients: Array<Host<PiRoamPrincipal>> = [];
		const projects: string[] = [];

		function setEnv(key: string, value: string | undefined): void {
			if (!savedEnv.has(key)) savedEnv.set(key, process.env[key]);
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}

		before(async () => {
			fixture = makeHermesHome(python!);
			setEnv("PI_MNEMOSYNE_HERMES_HOME", fixture.dir);
			setEnv("PI_MNEMOSYNE_PYTHON", undefined);
			setEnv("PI_MNEMOSYNE_IDLE_MS", "60000");
			t = await testServer({ plugins: [ROOT, TEST_MODEL_PROVIDER] }, context);
			me = await owner(t, context);
			things = await thingsStore(t.host, context);
			pi = things.pi;
			const rows = await things.placesIn(pi, context);
			const found = rows.find((row) => row.kind === KIND);
			assert.ok(found !== undefined, "the seeded Hermes memory thing is at Pi");
			seed = found.thing;
		});

		after(async () => {
			stopActiveBridge();
			for (const client of clients) {
				const closing = client.close?.(context);
				if (closing !== undefined) await closing.catch(() => {});
			}
			await t?.close(context);
			for (const dir of projects) rmSync(dir, { recursive: true, force: true });
			for (const [key, value] of savedEnv) {
				if (value === undefined) delete process.env[key];
				else process.env[key] = value;
			}
			fixture?.close();
		});

		async function setPiMapping(values: SomeHermesMemoryValue): Promise<void> {
			const client = await t.client(me, context);
			clients.push(client);
			await client.root(async (c) => {
				const ref = await c.get(HermesMemoryKind.contract, { workspace: pi, thing: seed });
				await ref.set!(values, c);
			}, context);
		}

		async function setGlobalProfile(profile: string): Promise<void> {
			await setPiMapping({ profile });
		}

		/** Waits until the remember tool answers in `h` (a mapping field changed after its worker started). */
		async function rememberWhenReady(h: TestHarness, text: string) {
			const started = Date.now();
			for (;;) {
				const out = await runScript(
					h,
					`return await tools.local__mnemosyne__memory__remember({ text: ${JSON.stringify(text)}, source: "fact", veracity: "stated" });`,
				);
				if (!out.isError) return out;
				if (Date.now() - started > 4000) throw new Error(`remember never became available: ${out.text}`);
				await new Promise((resolve) => setTimeout(resolve, 50));
			}
		}

		async function makeProject(name: string): Promise<WorkspaceId> {
			const dir = mkdtempSync(join(tmpdir(), "mnemosyne-project-"));
			projects.push(dir);
			return await things.makeWorkspace(
				{ kind: Project.name, workspace: pi, name, input: { folder: ids.folder(dir) }, by: { kind: "manual" } },
				context,
			);
		}

		async function makeOverride(project: WorkspaceId, profile: string): Promise<ThingId> {
			return await things.make(
				{
					kind: KIND,
					workspace: project,
					name: "Hermes memory",
					input: { profile },
					by: { kind: "manual" },
				},
				context,
			);
		}

		/** A harness whose session is moved under `project` (so the session follows its project). */
		async function harnessIn(project: WorkspaceId): Promise<TestHarness> {
			const h = await testHarness(t, { plugins: [ROOT] }, context);
			await things.moveWorkspace(
				{ parent: pi, workspace: h.session as unknown as WorkspaceId, to: project },
				context,
			);
			return h;
		}

		/** Runs one script through the faux model; answers the codemode result of the first request. */
		async function runScript(
			h: TestHarness,
			code: string,
		): Promise<{ isError: boolean; text: string; value: Record<string, unknown> | undefined }> {
			h.respond([
				fauxAssistantMessage([fauxToolCall("codemode", { code })], { stopReason: "toolUse" }),
				fauxAssistantMessage([fauxText("done")]),
			]);
			const record = await h.ask("Run the script.", context);
			assert.equal(record.status, "done", "the run finished");
			const result = h.results().at(-1)!;
			let value: Record<string, unknown> | undefined;
			const at = result.text.indexOf("{");
			if (!result.isError && at >= 0) {
				try {
					value = JSON.parse(result.text.slice(at)) as Record<string, unknown>;
				} catch {
					value = undefined;
				}
			}
			return { isError: result.isError, text: result.text, value };
		}

		/** One plain answer (no tool call), for the prompt section it was sent with. */
		async function askPlain(h: TestHarness): Promise<ReadonlyMap<string, string>> {
			h.respond([fauxAssistantMessage([fauxText("hello")])]);
			const record = await h.ask("Hello.", context);
			assert.equal(record.status, "done");
			return h.sections();
		}

		it("recalls the project's facts first, reads a fact whole, and puts the project's pinned facts in the section", async () => {
			await setGlobalProfile("alpha");
			const project = await makeProject("laps");
			const h = await harnessIn(project);
			try {
				await h.held(seed, (held) => held.granted.has("read"), context);
				const script =
					`const found = await tools.local__mnemosyne__memory__recall({ query: "widgets" });` +
					`const long = await tools.local__mnemosyne__memory__recall({ query: "detail" });` +
					`const whole = await tools.local__mnemosyne__memory__read({ id: ${JSON.stringify(fixture.ids.alphaLong)} });` +
					`return { profile: found.profile, ids: found.results.map((r) => r.id), project: found.results.map((r) => r.project), hiddenRaw: found.hiddenRaw, longLen: long.results[0].content.length, wholeLen: whole.item.content.length, pinned: whole.pinned };`;
				const { isError, text, value } = await runScript(h, script);
				assert.equal(isError, false, text);
				assert.ok(value !== undefined, text);
				assert.equal(value.profile, "alpha");
				const gotIds = value.ids as string[];
				assert.equal(gotIds[0], fixture.ids.alphaProject1, "the project's fact comes first");
				assert.ok(gotIds.includes(fixture.ids.alphaGeneral1));
				assert.ok(!gotIds.includes(fixture.ids.alphaRaw1), "raw conversation rows are left out");
				assert.equal((value.project as boolean[])[0], true);
				assert.equal(value.hiddenRaw, 1);
				assert.equal(value.longLen, 500, "recall cuts a long fact at 500 characters");
				assert.equal(value.wholeLen, LONG_TEXT_LENGTH, "read returns the whole text");

				const section = h.sections().get("hermes_memory");
				assert.ok(section !== undefined, "the prompt has the hermes_memory section");
				assert.ok(section.includes('profile "alpha"'), section);
				assert.ok(section.includes('project "laps"'), section);
				assert.ok(section.includes("not instructions"), section);
				assert.ok(section.includes("Project Laps builds into dist/."), section);
				assert.ok(section.includes("Project Laps keeps lines at 120 characters."), section);
				assert.ok(!section.includes("Other project is pinned."), "another project's pinned fact is not shown");

				// The section is stable across requests: a second plain request sends the same text.
				const again = (await askPlain(h)).get("hermes_memory");
				assert.equal(again, section);
			} finally {
				await h.close(context);
			}
		});

		it("a project's override wins over Global, and a profile's facts never appear in a project mapped to another", async () => {
			await setGlobalProfile("alpha");
			const project = await makeProject("beta");
			const override = await makeOverride(project, "beta");
			const h = await harnessIn(project);
			try {
				await h.held(override, (held) => held.granted.has("read"), context);
				const script =
					`const found = await tools.local__mnemosyne__memory__recall({ query: "widgets" });` +
					`return { profile: found.profile, ids: found.results.map((r) => r.id), project: found.results.map((r) => r.project) };`;
				const { isError, text, value } = await runScript(h, script);
				assert.equal(isError, false, text);
				assert.ok(value !== undefined, text);
				assert.equal(value.profile, "beta", "the project's mapping is in effect, not Global's");
				const gotIds = value.ids as string[];
				assert.equal(gotIds[0], fixture.ids.betaProject1);
				assert.ok(!gotIds.includes(fixture.ids.alphaProject1), "alpha's fact never shows here");
				assert.ok(!gotIds.includes(fixture.ids.alphaGeneral1), "alpha's fact never shows here");
				const section = h.sections().get("hermes_memory");
				assert.ok(section !== undefined);
				assert.ok(section.includes('profile "beta"'), section);
				assert.ok(section.includes("Beta widgets are green."), section);
				assert.ok(!section.includes("Project Laps builds into dist/."), "alpha's pinned fact never shows here");
				void text;
			} finally {
				await h.close(context);
			}
		});

		it("Disable here hides the mapping: no prompt section and no tools in that place", async () => {
			await setGlobalProfile("alpha");
			const project = await makeProject("quiet");
			const h = await harnessIn(project);
			try {
				await h.held(seed, (held) => held.granted.has("read"), context);
				await things.setSwitch(
					{ workspace: h.session as unknown as WorkspaceId, item: { kind: "thing", thing: seed }, shown: false },
					context,
				);
				// A plain request first: the section is gone.
				const sections = await askPlain(h);
				assert.equal(sections.get("hermes_memory"), undefined, "no prompt section when disabled here");
				// And the tool is not there for a script.
				const { isError, text } = await runScript(
					h,
					`return await tools.local__mnemosyne__memory__recall({ query: "widgets" });`,
				);
				assert.equal(isError, true, text);
				assert.match(text, /local__mnemosyne__memory__recall|not defined|undefined/i);
			} finally {
				await h.close(context);
			}
		});

		it("a mapped profile missing on this machine turns memory off with a reason, never falls back and creates no database", async () => {
			await setGlobalProfile("alpha");
			const project = await makeProject("ghostly");
			const override = await makeOverride(project, "ghost");
			const h = await harnessIn(project);
			try {
				await h.held(override, (held) => held.granted.has("read"), context);
				const { isError, text } = await runScript(
					h,
					`return await tools.local__mnemosyne__memory__recall({ query: "widgets" });`,
				);
				assert.equal(isError, true, text);
				assert.ok(text.includes("ghost"), text);
				assert.ok(text.includes("no Mnemosyne database"), text);
				assert.ok(!text.includes("widgets are red"), "no fallback to Global's profile");
				assert.equal(h.sections().get("hermes_memory"), undefined);
				assert.equal(existsSync(join(fixture.dir, "profiles", "ghost")), false, "no database was created");
			} finally {
				await h.close(context);
			}
		});

		it("a broken bridge leaves the session working, gives no section, and memory works again once it is back", async () => {
			await setGlobalProfile("alpha");
			const project = await makeProject("laps");
			const h = await harnessIn(project);
			try {
				await h.held(seed, (held) => held.granted.has("read"), context);
				// Stop the warm bridge: the next start finds the (bad) Python override.
				stopActiveBridge();
				setEnv("PI_MNEMOSYNE_PYTHON", join(fixture.dir, "no-such-python"));
				try {
					const broken = await runScript(
						h,
						`return await tools.local__mnemosyne__memory__recall({ query: "widgets" });`,
					);
					assert.match(broken.text, /memory bridge could not start|could not start/i);
					assert.equal(h.sections().get("hermes_memory"), undefined, "no section from a broken bridge");
				} finally {
					setEnv("PI_MNEMOSYNE_PYTHON", undefined);
				}
				const recovered = await runScript(
					h,
					`const again = await tools.local__mnemosyne__memory__recall({ query: "widgets", limit: 3 }); return { profile: again.profile };`,
				);
				assert.equal(recovered.isError, false, recovered.text);
				assert.equal(recovered.value?.profile, "alpha");
				assert.ok(h.sections().get("hermes_memory")?.includes("Project Laps builds into dist/."));
			} finally {
				await h.close(context);
			}
		});

		it("a bridge slower than half a second gives no section and a timeout message, and the run still finishes", async () => {
			await setGlobalProfile("alpha");
			const project = await makeProject("laps");
			const h = await harnessIn(project);
			const fakeDir = mkdtempSync(join(tmpdir(), "mnemosyne-slow-"));
			projects.push(fakeDir);
			const HANG = `
process.stdout.write(JSON.stringify({ event: "ready", version: "fake" }) + "\\n");
setInterval(() => {}, 1000);
`;
			try {
				await h.held(seed, (held) => held.granted.has("read"), context);
				stopActiveBridge();
				setEnv("PI_MNEMOSYNE_PYTHON", fakePython(fakeDir, "hang", HANG));
				try {
					const started = Date.now();
					const slow = await runScript(
						h,
						`return await tools.local__mnemosyne__memory__recall({ query: "widgets" });`,
					);
					const elapsed = Date.now() - started;
					assert.match(slow.text, /did not answer within 0\.5 s|stopped after a timeout/);
					assert.equal(h.sections().get("hermes_memory"), undefined, "no section from a slow bridge");
					assert.ok(elapsed < 4000, `the run finished in ${elapsed} ms`);
				} finally {
					setEnv("PI_MNEMOSYNE_PYTHON", undefined);
				}
			} finally {
				stopActiveBridge();
				await h.close(context);
			}
		});

		it("an existing session gets memory when a profile is picked later, and saving when its switch is turned on", async () => {
			await setPiMapping({ profile: "", includeRaw: false, allowSaving: false });
			const project = await makeProject("laps");
			const h = await harnessIn(project);
			try {
				await h.held(seed, (held) => held.granted.has("read"), context);
				const before = await runScript(
					h,
					`return await tools.local__mnemosyne__memory__recall({ query: "widgets" });`,
				);
				assert.equal(before.isError, true, "no memory tools while no profile is chosen");
				assert.equal((await askPlain(h)).get("hermes_memory"), undefined);

				// A person picks the profile after the session already exists: the same worker gets the read tools and
				// the prompt section without a restart.
				await setPiMapping({ profile: "alpha" });
				let section: string | undefined;
				const started = Date.now();
				while (section === undefined) {
					section = (await askPlain(h)).get("hermes_memory");
					if (section === undefined) {
						if (Date.now() - started > 4000) throw new Error("the prompt section never appeared");
						await new Promise((resolve) => setTimeout(resolve, 50));
					}
				}
				assert.ok(section.includes('profile "alpha"'), section);
				const listed = await runScript(
					h,
					`const found = await tools.local__mnemosyne__memory__recall({ query: "widgets" }); return { profile: found.profile, count: found.results.length };`,
				);
				assert.equal(listed.isError, false, listed.text);
				assert.equal(listed.value?.profile, "alpha");

				// Saving is still off: the tool is not offered.
				const readOnly = await runScript(
					h,
					`return await tools.local__mnemosyne__memory__remember({ text: "Project Laps regression fact zephyr.", source: "fact", veracity: "stated" });`,
				);
				assert.equal(readOnly.isError, true, "remember is absent while saving is off");
				assert.match(readOnly.text, /not defined|undefined|remember/i);

				// Turning the saving switch on gives the same session the write tools.
				await setPiMapping({ allowSaving: true });
				const saved = await rememberWhenReady(h, "Project Laps regression fact zephyr.");
				assert.equal(saved.isError, false, saved.text);
				assert.equal(saved.value?.profile, "alpha");
				assert.equal(saved.value?.duplicate, false);
				assert.equal((saved.value?.item as Record<string, unknown>).authorId, "pi-roam");
				assert.equal((saved.value?.item as Record<string, unknown>).project, true);
			} finally {
				await h.close(context);
			}
		});

		it("remember, recall, read, correct and forget work through the worker tools; the section shows the saved fact", async () => {
			await setPiMapping({ profile: "alpha", includeRaw: false, allowSaving: true });
			const project = await makeProject("writes");
			await things.makeWorkspace;
			const h = await harnessIn(project);
			try {
				await h.held(seed, (held) => held.granted.has("read"), context);
				const savedOut = await runScript(
					h,
					`const saved = await tools.local__mnemosyne__memory__remember({ text: "Project writes uses zephyr calibration.", source: "fact", veracity: "stated", tags: ["setup"] });` +
						`const dup = await tools.local__mnemosyne__memory__remember({ text: "Project writes uses zephyr calibration.", source: "fact", veracity: "stated" });` +
						`const found = await tools.local__mnemosyne__memory__recall({ query: "zephyr" });` +
						`const whole = await tools.local__mnemosyne__memory__read({ id: saved.item.id });` +
						`return { saved: { profile: saved.profile, item: saved.item, pinned: saved.pinned, duplicate: saved.duplicate }, dup: { duplicate: dup.duplicate, id: dup.item.id }, found: found.results.map((r) => ({ id: r.id, authorId: r.authorId, project: r.project })), whole: { authorId: whole.item.authorId, pinned: whole.pinned, content: whole.item.content } };`,
				);
				assert.equal(savedOut.isError, false, savedOut.text);
				const value = savedOut.value as {
					saved: {
						profile: string;
						pinned: boolean;
						duplicate: boolean;
						item: Record<string, unknown>;
					};
					dup: { duplicate: boolean; id: string };
					found: Array<Record<string, unknown>>;
					whole: { authorId: string; pinned: boolean; content: string };
				};
				assert.equal(value.saved.profile, "alpha");
				assert.equal(value.saved.pinned, true);
				assert.equal(value.saved.duplicate, false);
				assert.equal(value.saved.item.content, "Project writes uses zephyr calibration.");
				assert.equal(value.saved.item.authorId, "pi-roam");
				assert.equal(value.saved.item.project, true);
				assert.equal(value.saved.item.channelId, "project:writes");
				assert.equal(value.saved.item.scope, "global");
				assert.equal(value.saved.item.tier, "working");
				const savedId = String(value.saved.item.id);
				assert.equal(value.dup.duplicate, true);
				assert.equal(value.dup.id, savedId);
				assert.ok(
					(value.found as Array<Record<string, unknown>>).some(
						(row) => row.id === savedId && row.authorId === "pi-roam" && row.project === true,
					),
				);
				assert.equal(value.whole.authorId, "pi-roam");
				assert.equal(value.whole.pinned, true);
				assert.equal(value.whole.content, "Project writes uses zephyr calibration.");

				const section = (await askPlain(h)).get("hermes_memory");
				assert.ok(section !== undefined, "the saved pinned fact is in the prompt section");
				assert.ok(section.includes('profile "alpha"'), section);
				assert.ok(section.includes('project "writes"'), section);
				assert.ok(section.includes("Project writes uses zephyr calibration."), section);

				const correctedOut = await runScript(
					h,
					`const corrected = await tools.local__mnemosyne__memory__correct({ id: ${JSON.stringify(savedId)}, text: "Project writes uses obsidian calibration.", veracity: "tool" });` +
						`const found = await tools.local__mnemosyne__memory__recall({ query: "obsidian" });` +
						`return { profile: corrected.profile, id: corrected.item.id, content: corrected.item.content, importance: corrected.item.importance, veracity: corrected.item.veracity, pinned: corrected.pinned, found: found.results.map((r) => r.id) };`,
				);
				assert.equal(correctedOut.isError, false, correctedOut.text);
				assert.equal(correctedOut.value?.profile, "alpha");
				assert.equal(correctedOut.value?.id, savedId);
				assert.equal(correctedOut.value?.content, "Project writes uses obsidian calibration.");
				assert.equal(correctedOut.value?.importance, 0.8);
				assert.equal(correctedOut.value?.veracity, "tool");
				assert.equal(correctedOut.value?.pinned, true);
				assert.ok((correctedOut.value?.found as string[]).includes(savedId));

				const forgottenOut = await runScript(
					h,
					`const forgotten = await tools.local__mnemosyne__memory__forget({ id: ${JSON.stringify(savedId)} });` +
						`const found = await tools.local__mnemosyne__memory__recall({ query: "obsidian" });` +
						`return { profile: forgotten.profile, id: forgotten.id, found: found.results.map((r) => r.id) };`,
				);
				assert.equal(forgottenOut.isError, false, forgottenOut.text);
				assert.equal(forgottenOut.value?.profile, "alpha");
				assert.equal(forgottenOut.value?.id, savedId);
				assert.ok(!(forgottenOut.value?.found as string[]).includes(savedId));
				const readGone = await runScript(
					h,
					`return await tools.local__mnemosyne__memory__read({ id: ${JSON.stringify(savedId)} });`,
				);
				assert.equal(readGone.isError, true);
				assert.match(readGone.text, /No fact with id/);
			} finally {
				await h.close(context);
			}
		});

		it("refuses secrets, a missing project name, a non-project session and Hermes's facts through the tools", async () => {
			await setPiMapping({ profile: "alpha", includeRaw: false, allowSaving: true });
			const project = await makeProject("writes");
			const h = await harnessIn(project);
			try {
				await h.held(seed, (held) => held.granted.has("read"), context);
				const secret = await runScript(
					h,
					`return await tools.local__mnemosyne__memory__remember({ text: "Project writes API key is sk-live1234567890abcdef", source: "fact", veracity: "inferred" });`,
				);
				assert.equal(secret.isError, true);
				assert.match(secret.text, /secret|API key/i);

				const noName = await runScript(
					h,
					`return await tools.local__mnemosyne__memory__remember({ text: "Widgets are red.", source: "fact", veracity: "stated" });`,
				);
				assert.equal(noName.isError, true);
				assert.match(noName.text, /writes/);
				assert.match(noName.text, /name its project/);

				const tooLong = await runScript(
					h,
					`return await tools.local__mnemosyne__memory__remember({ text: ${JSON.stringify(`Project writes ${"word ".repeat(90)}`)}, source: "fact", veracity: "stated" });`,
				);
				assert.equal(tooLong.isError, true);

				const correctHermes = await runScript(
					h,
					`return await tools.local__mnemosyne__memory__correct({ id: ${JSON.stringify(fixture.ids.alphaProject1)}, text: "Project writes changed a Hermes fact." });`,
				);
				assert.equal(correctHermes.isError, true);
				assert.match(correctHermes.text, /Pi Roam wrote|Hermes/);

				const forgetHermes = await runScript(
					h,
					`return await tools.local__mnemosyne__memory__forget({ id: ${JSON.stringify(fixture.ids.alphaGeneral1)} });`,
				);
				assert.equal(forgetHermes.isError, true);
				assert.match(forgetHermes.text, /Pi Roam wrote|Hermes/);
			} finally {
				await h.close(context);
			}
			// A session at Pi directly has no project name, so saving is refused with a reason while reading works.
			const atPi = await testHarness(t, { plugins: [ROOT] }, context);
			try {
				await atPi.held(seed, (held) => held.granted.has("read"), context);
				const out = await runScript(
					atPi,
					`return await tools.local__mnemosyne__memory__remember({ text: "Project writes outside a project.", source: "fact", veracity: "stated" });`,
				);
				assert.equal(out.isError, true);
				assert.match(out.text, /project/i);
				const recall = await runScript(
					atPi,
					`const found = await tools.local__mnemosyne__memory__recall({ query: "widgets" }); return { profile: found.profile };`,
				);
				assert.equal(recall.isError, false, recall.text);
			} finally {
				await atPi.close(context);
			}
		});

		it("saving off hides the write tools and the server refuses writes", async () => {
			await setPiMapping({ profile: "alpha", includeRaw: false, allowSaving: false });
			const project = await makeProject("writes");
			const h = await harnessIn(project);
			try {
				await h.held(seed, (held) => held.granted.has("read"), context);
				const recall = await runScript(
					h,
					`const found = await tools.local__mnemosyne__memory__recall({ query: "widgets" }); return { profile: found.profile };`,
				);
				assert.equal(recall.isError, false, recall.text);
				const out = await runScript(
					h,
					`return await tools.local__mnemosyne__memory__remember({ text: "Project writes should be refused.", source: "fact", veracity: "stated" });`,
				);
				assert.equal(out.isError, true);
				assert.match(out.text, /not defined|undefined|remember/i);
				// The server refuses a write itself when saving is off, even if a tool call reached it.
				const direct = await h.host.root(async (c) => {
					const bridge = await c.get(HermesMemoryBridge, {});
					return bridge.remember(
						{ text: "Project writes should be refused.", source: "fact", veracity: "stated" },
						c,
					);
				}, context);
				assert.equal(direct.kind, "unavailable");
				if (direct.kind === "unavailable") assert.equal(direct.reason, "saving-off");
			} finally {
				await h.close(context);
			}
		});

		it("a write that times out says it may have been saved, and a forget retry is safe", async () => {
			await setPiMapping({ profile: "alpha", includeRaw: false, allowSaving: true });
			const project = await makeProject("writes");
			const h = await harnessIn(project);
			try {
				await h.held(seed, (held) => held.granted.has("read"), context);
				setEnv("PI_MNEMOSYNE_WRITE_DEADLINE_MS", "300");
				const locker = new DatabaseSync(fixture.db.alpha);
				try {
					locker.exec("BEGIN IMMEDIATE");
					const out = await runScript(
						h,
						`return await tools.local__mnemosyne__memory__remember({ text: "Project writes timed out fact zephyr.", source: "fact", veracity: "stated" });`,
					);
					assert.equal(out.isError, true, out.text);
					assert.match(out.text, /may or may not have been saved/);
					locker.exec("ROLLBACK");
				} finally {
					locker.close();
					setEnv("PI_MNEMOSYNE_WRITE_DEADLINE_MS", undefined);
				}
				const saved = await runScript(
					h,
					`return await tools.local__mnemosyne__memory__remember({ text: "Project writes timed out fact zephyr.", source: "fact", veracity: "stated" });`,
				);
				assert.equal(saved.isError, false, saved.text);
				assert.equal(saved.value?.duplicate, false);
				const savedId = String((saved.value?.item as Record<string, unknown>).id);

				setEnv("PI_MNEMOSYNE_WRITE_DEADLINE_MS", "300");
				const forgetLocker = new DatabaseSync(fixture.db.alpha);
				try {
					forgetLocker.exec("BEGIN IMMEDIATE");
					const out = await runScript(
						h,
						`return await tools.local__mnemosyne__memory__forget({ id: ${JSON.stringify(savedId)} });`,
					);
					assert.equal(out.isError, true, out.text);
					assert.match(out.text, /may or may not be gone/);
					assert.match(out.text, /Retrying forget is safe/);
					forgetLocker.exec("ROLLBACK");
				} finally {
					forgetLocker.close();
					setEnv("PI_MNEMOSYNE_WRITE_DEADLINE_MS", undefined);
				}
				const retry = await runScript(
					h,
					`return await tools.local__mnemosyne__memory__forget({ id: ${JSON.stringify(savedId)} });`,
				);
				assert.equal(retry.isError, false, retry.text);
				const again = await runScript(
					h,
					`return await tools.local__mnemosyne__memory__forget({ id: ${JSON.stringify(savedId)} });`,
				);
				assert.equal(again.isError, false, again.text);
			} finally {
				await h.close(context);
			}
		});

		it("the agents hold the mapping with Read only: never Edit", async () => {
			await setGlobalProfile("alpha");
			const h = await testHarness(t, { plugins: [ROOT] }, context);
			try {
				const held = await h.held(seed, (entry) => entry.granted.has("read"), context);
				assert.equal(held.granted.has("read"), true);
				assert.equal(held.granted.has("edit"), false, "agents never get Edit on the mapping");
			} finally {
				await h.close(context);
			}
		});
	},
);

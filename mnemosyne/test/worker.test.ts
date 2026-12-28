// Hermes memory through a real session worker and server: the mapping (Global, a project's override, Disable here, a
// missing profile), the recall and read tools through a script, the prompt section, and a broken bridge that must not
// break the session. Throwaway databases with invented facts only.

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
import { HermesMemoryKind } from "../plugin/contract.ts";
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

		async function setGlobalProfile(profile: string): Promise<void> {
			const client = await t.client(me, context);
			clients.push(client);
			await client.root(async (c) => {
				const ref = await c.get(HermesMemoryKind.contract, { workspace: pi, thing: seed });
				await ref.set!({ profile }, c);
			}, context);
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
					assert.match(slow.text, /did not answer within 0\.5 s/);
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

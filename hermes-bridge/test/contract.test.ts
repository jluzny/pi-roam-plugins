// The kind's contract on a kind server: one `hermes-bridge.settings` thing is seeded at Pi with everything off;
// a person Editor may call `set` and the page methods and sees `changes`, a viewer may not, and a session's agents may
// not even with Editor on the thing (Edit is people's alone). The server facet here is a test fixture over a thing
// value, not the real server facet.

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
	allow,
	constant,
	BACKGROUND_CONTEXT as context,
	defineFacet,
	deny,
	type PiRoamPrincipal,
	until,
} from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import { ids, type KindServer, kindServer } from "@earendil-works/pi-roam/v1/testing";
import {
	type Change,
	type CreatedEntry,
	DEFAULT_SETTINGS,
	HermesBridgeWorker,
	Settings,
	type SettingsId,
	SettingsKind,
	type SomeSettings,
} from "../plugin/contract.ts";
import { hermesBridgePlugin } from "../plugin/plugin.ts";

const ROOT = fileURLToPath(new URL("../plugin/", import.meta.url));

/** A per-thing value the fixture serves the kind's fields from (the real server keeps them in `settings`). */
const TestValue = hermesBridgePlugin.thingValue(SettingsKind, "contract-test", {
	version: 1,
	schema: Settings,
	empty: DEFAULT_SETTINGS,
});

/** The settings after a `set`: the fields given replace their own, the others stay. */
function applied(current: Settings, given: SomeSettings): Settings {
	return {
		backend: given.backend ?? current.backend,
		mode: given.mode ?? current.mode,
		profile: given.profile ?? current.profile,
		skills: given.skills ?? current.skills,
		providerTools: given.providerTools === undefined ? current.providerTools : given.providerTools,
		reviewModel: given.reviewModel === undefined ? current.reviewModel : given.reviewModel,
		record: given.record ?? current.record,
	};
}

/** A minimal server facet for the kind, enough to read, set and call its page methods in this test. */
const fixtureServer = defineFacet((host) => {
	thingServer(host, SettingsKind, {
		values: [TestValue],
		implement: ({ thing, self }) => {
			const value = TestValue.at(self, thing);
			return {
				backend: () => self.derive([value.value], ([settings]) => settings.backend),
				mode: () => self.derive([value.value], ([settings]) => settings.mode),
				profile: () => self.derive([value.value], ([settings]) => settings.profile),
				skills: () => self.derive([value.value], ([settings]) => settings.skills),
				providerTools: () => self.derive([value.value], ([settings]) => settings.providerTools),
				reviewModel: () => self.derive([value.value], ([settings]) => settings.reviewModel),
				record: () => self.derive([value.value], ([settings]) => settings.record),
				recorded: async () => [],
				deleteRecorded: async () => null,
				created: () => self.derive([], (): CreatedEntry[] => []),
				changes: () => self.derive([], (): Change[] => []),
				set: (given, ctx) => value.update((current) => applied(current, given), ctx),
				approve: async () => null,
				reject: async () => null,
				undo: async () => null,
				removeCreated: async () => null,
				configure: async () => null,
				choices: async () => ({
					profiles: [],
					providerTools: [],
					canConnect: false,
					problem: null,
					inEffect: true,
				}),
				profiles: async () => ({ profiles: [], suggested: [], canConnect: false, problem: null }),
				skillsOf: async () => ({ ok: true as const, skills: [] }),
				connection: async () => ({ profiles: [], providerTools: [] }),
			};
		},
	});
	host.serve(
		HermesBridgeWorker,
		(_params, _principal, admitted) => ({
			prompt: async ({ conversation }) => ({ ok: true as const, text: `${admitted.session}:${conversation}` }),
			recall: async () => ({ ok: true as const, text: "" }),
			offer: async () => ({
				ok: true as const,
				state: "off" as const,
				mode: "ask-first" as const,
				files: [],
				skills: false,
				search: false,
				providerTools: [],
			}),
			review: async () => ({
				ok: true as const,
				automatic: false,
				model: null,
				text: "",
				files: [],
				remember: null,
				recall: null,
				like: false,
				prompts: null,
				fallback: null,
			}),
			memoryChange: async () => ({ ok: true as const, kind: "saved" as const, id: "chg-1" }),
			providerCall: async () => ({ ok: true as const, kind: "done" as const, value: null }),
			skillRead: async () => ({ ok: true as const, content: "body", files: ["SKILL.md"] }),
			skillChange: async () => ({ ok: true as const, kind: "waiting" as const, id: "chg-2" }),
			record: async () => ({ ok: true as const, recorded: 0 }),
			search: async () => ({ ok: true as const, hits: [] }),
		}),
		{
			admit: (_params, principal) =>
				constant(
					principal.kind === "worker" ? allow({ session: principal.session }) : deny("only a session's worker"),
				),
		},
	);
});

const EMPTY: { readonly created: CreatedEntry[]; readonly changes: Change[] } = { created: [], changes: [] };

describe("the settings kind on a kind server", () => {
	let n: KindServer<typeof SettingsKind>;
	let seed: SettingsId;

	before(async () => {
		n = await kindServer({ name: hermesBridgePlugin.name, root: ROOT, server: fixtureServer }, SettingsKind, context);
		// The things layer makes a kind's seeded thing in the background once the kind's facet registered it.
		for (;;) {
			const rows = await n.things.placesIn(n.pi, context);
			const found = rows.find((row) => row.kind === SettingsKind.name);
			if (found !== undefined) {
				seed = found.thing as SettingsId;
				break;
			}
			await new Promise((resolve) => setTimeout(resolve, 10));
		}
	});

	after(() => n?.close());

	it("seeds one settings thing at Pi with everything off", async () => {
		const place = await n.things.placeOf(seed, context);
		assert.equal(place?.workspace, n.pi);
		assert.equal(place?.name, "Hermes");
		const editor = await n.person("Editor");
		const values = await n.holding(editor, n.pi, seed, async (ref, ctx) => ({
			backend: await until(ref.backend!, (value) => value !== undefined, ctx),
			mode: await until(ref.mode!, (value) => value !== undefined, ctx),
			profile: await until(ref.profile!, (value) => value !== undefined, ctx),
			skills: await until(ref.skills!, (value) => value !== undefined, ctx),
			providerTools: await until(ref.providerTools!, (value) => value !== undefined, ctx),
			reviewModel: await until(ref.reviewModel!, (value) => value !== undefined, ctx),
			record: await until(ref.record!, (value) => value !== undefined, ctx),
			created: await until(ref.created!, (value) => value !== undefined, ctx),
			changes: await until(ref.changes!, (value) => value !== undefined, ctx),
		}));
		assert.deepEqual(values, { ...DEFAULT_SETTINGS, ...EMPTY });
	});

	it("lets a person Editor call set and the page methods, and neither a viewer nor a session's agents", async () => {
		const editor = await n.person("Editor");
		const viewer = await n.person("Viewer");
		await n.role(n.pi, n.pi, { kind: "person", person: viewer.person }, "viewer");
		const session = ids.session("s1");
		await n.workspace(session);
		// Even an agent given Editor on the thing gets no Edit tick: Edit is people's alone.
		await n.role(n.pi, seed, { kind: "agent", session }, "editor");
		const agent: PiRoamPrincipal = { kind: "worker", session };

		const viewerGranted = await n.granted(viewer, n.pi, seed);
		assert.ok(viewerGranted.includes("read"), "viewer reads");
		assert.ok(viewerGranted.includes("backend"), "viewer reads the fields");
		assert.ok(viewerGranted.includes("created"), "viewer reads the created names");
		assert.ok(!viewerGranted.includes("choices") && !viewerGranted.includes("configure"), "none of the agents'");
		assert.ok(!viewerGranted.includes("edit"), "viewer has no Edit");
		assert.ok(!viewerGranted.includes("set"), "viewer cannot set");
		for (const name of ["changes", "profiles", "skillsOf", "connection"]) {
			assert.ok(!viewerGranted.includes(name), `viewer has no ${name}`);
		}
		await n.holding(viewer, n.pi, seed, async (ref, ctx) => {
			assert.equal(ref.set, undefined, "a viewer's reference has no set");
			assert.equal(ref.changes, undefined, "a viewer's reference has no changes");
			assert.equal(ref.profiles, undefined, "a viewer's reference has no profiles");
			assert.equal(ref.skillsOf, undefined, "a viewer's reference has no skillsOf");
			assert.equal(ref.connection, undefined, "a viewer's reference has no connection");
			const backend = await until(ref.backend!, (value) => value !== undefined, ctx);
			assert.equal(backend, "off");
			const created = await until(ref.created!, (value) => value !== undefined, ctx);
			assert.deepEqual(created, []);
		});

		const agentGranted = await n.granted(agent, n.pi, seed);
		assert.ok(agentGranted.includes("read"), "agents read");
		// Editor on the thing is below Admin: what a session's own agents have reads and offers choices only.
		assert.ok(agentGranted.includes("choices"), "agents read the choices");
		assert.ok(!agentGranted.includes("configure"), "agents configure at Admin only");
		assert.ok(!agentGranted.includes("edit"), "agents have no Edit");
		assert.ok(!agentGranted.includes("set"), "agents cannot set");
		for (const name of ["changes", "profiles", "skillsOf", "connection"]) {
			assert.ok(!agentGranted.includes(name), `agents have no ${name}`);
		}
		await n.holding(agent, n.pi, seed, async (ref) => {
			assert.equal(ref.set, undefined, "an agent's reference has no set");
			assert.equal(ref.changes, undefined, "an agent's reference has no changes");
			assert.equal(ref.profiles, undefined, "an agent's reference has no profiles");
			assert.equal(ref.skillsOf, undefined, "an agent's reference has no skillsOf");
			assert.equal(ref.connection, undefined, "an agent's reference has no connection");
		});

		const editorGranted = await n.granted(editor, n.pi, seed);
		for (const name of [
			"edit",
			"read",
			"set",
			"approve",
			"reject",
			"undo",
			"removeCreated",
			"changes",
			"profiles",
			"skillsOf",
			"connection",
		]) {
			assert.ok(editorGranted.includes(name), `editor has ${name}`);
		}
		const changed = await n.holding(editor, n.pi, seed, async (ref, ctx) => {
			assert.notEqual(ref.set, undefined, "an editor's reference has set");
			await ref.set!({ backend: "hermes", mode: "manual", skills: { choose: "all", listed: [] } }, ctx);
			const profileList = await ref.profiles!(ctx);
			const profileSkills = await ref.skillsOf!({ profile: "alpha" }, ctx);
			const connections = await ref.connection!(ctx);
			return {
				backend: await until(ref.backend!, (value) => value === "hermes", ctx),
				mode: await until(ref.mode!, (value) => value === "manual", ctx),
				profile: await until(ref.profile!, (value) => value === "", ctx),
				skills: await until(ref.skills!, (value) => value.choose === "all", ctx),
				providerTools: await until(ref.providerTools!, (value) => value === null, ctx),
				reviewModel: await until(ref.reviewModel!, (value) => value === null, ctx),
				changes: await until(ref.changes!, (value) => value !== undefined, ctx),
				profileList,
				profileSkills,
				connections,
			};
		});
		assert.deepEqual(changed, {
			backend: "hermes",
			mode: "manual",
			profile: "",
			skills: { choose: "all", listed: [] },
			providerTools: null,
			reviewModel: null,
			changes: [],
			profileList: { profiles: [], suggested: [], canConnect: false, problem: null },
			profileSkills: { ok: true, skills: [] },
			connections: { profiles: [], providerTools: [] },
		});
	});

	it("serves the worker remote to a session's worker only", async () => {
		const session = ids.session("s2");
		const principal: PiRoamPrincipal = { kind: "worker", session };
		const answer = await n.host.root(
			async (ctx) => {
				const remote = await ctx.get(HermesBridgeWorker, {});
				const prompt = await remote.prompt({ conversation: "c1", tools: ["read"] }, ctx);
				const offer = await remote.offer({ conversation: "c1" }, ctx);
				const review = await remote.review({ conversation: "c1" }, ctx);
				return { prompt, offer, review };
			},
			context,
			{ principal },
		);
		assert.deepEqual(answer.prompt, { ok: true, text: `${session}:c1` });
		assert.deepEqual(answer.review, {
			ok: true,
			automatic: false,
			model: null,
			text: "",
			files: [],
			remember: null,
			recall: null,
			like: false,
			prompts: null,
			fallback: null,
		});
		assert.deepEqual(answer.offer, {
			ok: true,
			state: "off",
			mode: "ask-first",
			files: [],
			skills: false,
			search: false,
			providerTools: [],
		});
		const person = await n.person("Outsider");
		await assert.rejects(
			n.host.root(
				async (ctx) => {
					await ctx.get(HermesBridgeWorker, {});
				},
				context,
				{ principal: person },
			),
		);
	});
});

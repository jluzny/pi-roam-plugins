// The stand-in server for the settings page's tests and demo: it serves the frozen
// `SettingsKind` (contract.ts) and the stand-in store over the real things layer, so the page meets the same kind,
// ticks, methods and watchables the real server serves. What it assumes about the real server:
//
// - `profiles()`, `skillsOf()` and `connection()` answer from the profiles, skills, connection states and provider
//   tools the real server reads from Hermes and a backend probe, in the shapes contract.ts declares.
// - `set` applies the fields given, refuses what `chosenProblem` refuses (two chosen skills with one name) and keeps
//   the rest, as the core's `setSettings` does.
// - `approve`, `reject` and `undo` change the change's status live (`saved`, `rejected`, `undone` plus an Undo row with
//   `origin: "person"`); a refusal (not found, not waiting, not saved, no reverse) rejects the call so the page shows it.
// - The change log answers newest first, with `running` and `waiting` ones kept.
// - `profiles()`, `skillsOf()` and `connection()` are plain methods: the page reads `profiles` when its part mounts and
//   `connection` and `skillsOf` again when the settings' used profiles change; a settings change reaches every reader
//   through the fields' watchables, and a change log through `changes`.

import { defineFacet, uuidv7 } from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import { type Change, type CreatedEntry, type Settings, SettingsKind } from "./contract.ts";
import { mergeSettings } from "./core/settings.ts";
import { chosenProblem } from "./core/skills.ts";
import { allowedProviderTools } from "./core/tools.ts";
import type { Json } from "./interface.ts";
import { initialStandinState, StandinStateDocument, StandinStore } from "./store.ts";

/** The profiles a place uses, as the core counts them: the main one and, under `listed`, the listed and created ones. */
function usedProfiles(settings: Settings, created: readonly CreatedEntry[]): string[] {
	const chosen = settings.skills.choose === "all" ? [] : [...settings.skills.listed, ...created];
	return [...new Set([settings.profile, ...chosen.map((entry) => entry.profile)])].filter((profile) => profile !== "");
}

export default defineFacet((host) => {
	host.serve(StandinStore, (_params, self) => {
		const state = self.document(StandinStateDocument);
		const read = async (thing: string, ctx: Parameters<typeof state.get>[1]) =>
			(await state.get(thing, ctx)) ?? initialStandinState();
		return {
			values: state,
			set: ({ thing, given }, ctx) =>
				state.change(
					thing,
					(draft) => {
						const next = mergeSettings(draft.settings, given);
						const problem = chosenProblem(next, draft.created);
						if (problem !== null) throw new Error(problem);
						draft.settings.backend = next.backend;
						draft.settings.mode = next.mode;
						draft.settings.profile = next.profile;
						draft.settings.skills = next.skills;
						draft.settings.providerTools = next.providerTools;
						draft.settings.reviewModel = next.reviewModel;
						draft.settings.record = next.record;
						return null;
					},
					ctx,
				),
			approve: ({ thing, id }, ctx) =>
				state.change(
					thing,
					(draft) => {
						const change = draft.changes.find((each) => each.id === id);
						if (change === undefined) throw new Error(`change "${id}" not found`);
						if (change.status !== "waiting")
							throw new Error(`this change is ${change.status} and cannot be approved`);
						change.status = "saved";
						change.result = { ok: true, kind: "saved", id };
						return null;
					},
					ctx,
				),
			reject: ({ thing, id }, ctx) =>
				state.change(
					thing,
					(draft) => {
						const change = draft.changes.find((each) => each.id === id);
						if (change === undefined) throw new Error(`change "${id}" not found`);
						if (change.status !== "waiting")
							throw new Error(`this change is ${change.status} and cannot be rejected`);
						change.status = "rejected";
						change.result = { ok: true, kind: "rejected", id };
						return null;
					},
					ctx,
				),
			undo: ({ thing, id }, ctx) =>
				state.change(
					thing,
					(draft) => {
						const original = draft.changes.find((each) => each.id === id);
						if (original === undefined) throw new Error(`change "${id}" not found`);
						if (original.reverse === null) throw new Error("This change cannot be undone.");
						if (original.status !== "saved") {
							throw new Error(`Only a saved change can be undone; this one is ${original.status}.`);
						}
						const forward = JSON.parse(JSON.stringify(original.reverse)) as Json;
						const row: Change = {
							id: uuidv7(),
							key: `undo/${original.id}`,
							thing: original.thing,
							session: original.session,
							conversation: original.conversation,
							at: new Date().toISOString(),
							origin: "person",
							profile: original.profile,
							folder: original.folder,
							part: original.part,
							forward,
							reverse: null,
							result: { ok: true },
							after: null,
							status: "saved",
							reason: null,
							by: null,
						};
						original.status = "undone";
						draft.changes.unshift(row);
						return null;
					},
					ctx,
				),
			removeCreated: ({ thing, profile, name }, ctx) =>
				state.change(
					thing,
					(draft) => {
						const at = draft.created.findIndex((entry) => entry.profile === profile && entry.name === name);
						if (at !== -1) draft.created.splice(at, 1);
						return null;
					},
					ctx,
				),
			addCreated: ({ thing, profile, name }, ctx) =>
				state.change(
					thing,
					(draft) => {
						if (!draft.created.some((entry) => entry.profile === profile && entry.name === name)) {
							draft.created.push({ profile, name });
						}
						return null;
					},
					ctx,
				),
			clear: async ({ thing }, ctx) => {
				await state.retire(thing, ctx);
				return null;
			},
			deleteRecorded: ({ thing, only }, ctx) =>
				state.change(
					thing,
					(draft) => {
						draft.fixture.recorded = draft.fixture.recorded.filter(
							(row) => only !== undefined && row.session !== only.session,
						);
						return null;
					},
					ctx,
				),
			configure: ({ thing, fixture }, ctx) =>
				state.change(
					thing,
					(draft) => {
						draft.fixture.profiles = fixture.profiles;
						draft.fixture.suggested = fixture.suggested;
						draft.fixture.canConnect = fixture.canConnect;
						draft.fixture.problem = fixture.problem;
						draft.fixture.skills = fixture.skills;
						draft.fixture.skillsFailure = fixture.skillsFailure;
						draft.fixture.connections = fixture.connections;
						draft.fixture.providerTools = fixture.providerTools;
						draft.fixture.recorded = fixture.recorded;
						return null;
					},
					ctx,
				),
			addChange: ({ thing, change }, ctx) =>
				state.change(
					thing,
					(draft) => {
						draft.changes.unshift(change);
						return null;
					},
					ctx,
				),
			profiles: async ({ thing }, ctx) => {
				const { fixture } = await read(thing, ctx);
				return {
					profiles: fixture.profiles,
					suggested: fixture.suggested,
					canConnect: fixture.canConnect,
					problem: fixture.problem,
				};
			},
			skillsOf: async ({ thing, profile }, ctx) => {
				const { fixture } = await read(thing, ctx);
				const failed = fixture.skillsFailure[profile];
				if (failed !== undefined) return failed;
				return { ok: true as const, skills: fixture.skills[profile] ?? [] };
			},
			connection: async ({ thing }, ctx) => {
				const { settings, created, fixture } = await read(thing, ctx);
				const profiles = usedProfiles(settings, created).map((profile) => {
					if (settings.backend === "off") return { profile, state: "off" as const, message: "" };
					const state = fixture.connections[profile];
					return { profile, state: state?.state ?? ("ready" as const), message: state?.message ?? "" };
				});
				const tools = settings.backend === "off" || settings.profile === "" ? [] : fixture.providerTools;
				const allowed = new Set(allowedProviderTools(tools, settings.providerTools).map((tool) => tool.name));
				return {
					profiles,
					providerTools: tools.map((tool) => ({
						name: tool.name,
						description: tool.description,
						parameters: tool.parameters,
						allowed: allowed.has(tool.name),
					})),
				};
			},
		};
	});

	thingServer(host, SettingsKind, {
		implement: ({ thing, self }) => {
			const store = self.get(StandinStore, {});
			const state = store.values.at(thing);
			return {
				backend: () => self.derive([state], ([value]) => value.settings.backend),
				mode: () => self.derive([state], ([value]) => value.settings.mode),
				profile: () => self.derive([state], ([value]) => value.settings.profile),
				skills: () => self.derive([state], ([value]) => value.settings.skills),
				providerTools: () => self.derive([state], ([value]) => value.settings.providerTools),
				reviewModel: () => self.derive([state], ([value]) => value.settings.reviewModel),
				record: () => self.derive([state], ([value]) => value.settings.record),
				recorded: async (_, ctx) =>
					((await store.values.get(thing, ctx)) ?? initialStandinState()).fixture.recorded,
				deleteRecorded: ({ only }, ctx) =>
					store.deleteRecorded({ thing, ...(only === undefined ? {} : { only }) }, ctx),
				created: () => self.derive([state], ([value]) => value.created),
				changes: () => self.derive([state], ([value]) => value.changes),
				set: (given, ctx) => store.set({ thing, given }, ctx),
				// The agents' members: the page never calls them.
				configure: async () => null,
				choices: async () => ({
					profiles: [],
					providerTools: [],
					canConnect: false,
					problem: null,
					inEffect: true,
				}),
				approve: ({ id }, ctx) => store.approve({ thing, id }, ctx),
				reject: ({ id }, ctx) => store.reject({ thing, id }, ctx),
				undo: ({ id }, ctx) => store.undo({ thing, id }, ctx),
				removeCreated: (entry, ctx) => store.removeCreated({ thing, ...entry }, ctx),
				profiles: (ctx) => store.profiles({ thing }, ctx),
				skillsOf: ({ profile }, ctx) => store.skillsOf({ thing, profile }, ctx),
				connection: (ctx) => store.connection({ thing }, ctx),
			};
		},
		deleted: async (thing, ctx) => {
			const store = await ctx.get(StandinStore, {});
			await store.clear({ thing }, ctx);
		},
	});
});

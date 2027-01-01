// The settings kind's tools for a session's agents, in the kind's own namespace (`hermes_bridge__settings`): make one
// at a place, read one with what it could be changed to (`config`), and change some of its fields (`configure`). They
// are acting tools (`thingTools`): there in every session, also where the Hermes bridge is off, and for a place other
// than the session's. Nothing is held for them: each opens what it acts on for its call, as the agents. Every rule is
// the server's (the kind's ticks, `core/agent.ts`, the machine right); nothing here grants anything, and no tool
// approves, rejects, undoes or reads a change.

import {
	agentTool,
	arr,
	bool,
	type Ctx,
	described,
	forbidden,
	invalid,
	nul,
	obj,
	opt,
	type PiRoamPrincipal,
	str,
	ThingPlace,
	ThingsList,
	union,
	until,
	Workspace,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { chord } from "@earendil-works/pi-roam/v1/worker";
import {
	answered,
	defineTool,
	getThingWith,
	type KindToolsDeclaration,
	MAKER_NOTE,
	makeAsAgents,
	type SessionObjects,
	WORKSPACE_FROM,
} from "@earendil-works/pi-roam/v1/worker/harness";
import {
	BackendChoice,
	CreatedEntry,
	DEFAULT_SETTINGS,
	Mode,
	ProfileChoice,
	ProfileName,
	ProviderTools,
	ReviewModel,
	Settings,
	SettingsId,
	SettingsKind,
	SkillsChoice,
	type SomeSettings,
} from "../contract.ts";
import { mergeSettings } from "../core/settings.ts";

/** Where a setting's id comes from, as the tools' descriptions say it. */
const THING_FROM = `\`thing\` from ${agentTool(Workspace.name, "things")}, \`config\` or a make's answer`;

/** What an agent may not do, said once for `make` and `configure`. */
const LIMITS =
	"You can't loosen anything: not switch to `like-hermes`, not clear a skill's `readOnly` or remove such an entry, " +
	"not allow a provider tool that isn't allowed now, not turn `record` on, and in `like-hermes` not widen what is " +
	"saved without approval. " +
	"Connecting a profile the place doesn't use needs the right to work on the Pi server's machine. A refused call " +
	"changes nothing; a person does those things on the place's Settings page, under Hermes.";

/** The fields `make` and `configure` take, each only when given. */
const FIELDS = {
	backend: opt(described(BackendChoice, "`hermes` connects the place to `profile`; `off` disconnects it.")),
	mode: opt(
		described(
			Mode,
			"`ask-first`: changes wait for a person; `manual`: the same, agents change only when asked and no automatic " +
				"review; `like-hermes`: everything Hermes would save is saved at once, updates and deletions too.",
		),
	),
	profile: opt(described(ProfileName, 'The main Hermes profile (memory, new skills), from `config`; `""`: none.')),
	skills: opt(
		described(
			SkillsChoice,
			"The whole skill choice. `choose: all`: every enabled skill of the main profile plus the listed skills of " +
				"other profiles; `listed`: only the listed ones. An entry with `readOnly: true` can be read but not " +
				"changed by agents or reviews; an entry sent without `readOnly` keeps what it has.",
		),
	),
	providerTools: opt(
		described(
			ProviderTools,
			"The memory provider's tools agents may call; `null`: all of them in like-hermes, else its four default ones.",
		),
	),
	record: opt(
		described(
			bool(),
			"Record what a person types in the main conversation into the memory provider (used only in like-hermes). " +
				"You may turn it off, never on.",
		),
	),
	reviewModel: opt(
		described(
			ReviewModel,
			"The model reviews use; `null`: the conversation's. A session holds only the models it already uses: a " +
				"review with another model runs on the conversation's.",
		),
	),
};

/** The given fields of `args`: an argument left out is absent. */
function fieldsOf(args: SomeSettings): SomeSettings {
	return Object.fromEntries(
		Object.keys(FIELDS)
			.map((key) => [key, args[key as keyof SomeSettings]] as const)
			.filter(([, value]) => value !== undefined),
	) as SomeSettings;
}

/** The settings kind's tools for the agents, as `thingTools` takes them. */
export const SETTINGS_AGENT_TOOLS: KindToolsDeclaration = {
	description:
		"Hermes settings: which Hermes profile's memory and skills the agents at and below a place get; make, read and " +
		"change one.",
	instructions:
		"Read with `config` first: it says what can be chosen. One setting lives in a place at most; the nearest one " +
		"applies. Changes waiting for approval belong to the profile they were made for and are never sent to another; " +
		"only a person approves, rejects or undoes them.",
	tools: ({ here }) => [make(here), config(here), configure()],
};

/** The place the call is about, checked as the agents': the session, or a place they have a role in. */
async function placeOf(
	here: SessionObjects["here"],
	workspace: WorkspaceId | undefined,
	ctx: Ctx<PiRoamPrincipal>,
): Promise<WorkspaceId> {
	const own = here.info.value.workspace;
	if (workspace === undefined || workspace === own) return own;
	const none = () =>
		forbidden(
			`${workspace} is no place you have a role in (${agentTool(Workspace.name, "workspaces")} lists them; ` +
				`${agentTool(Workspace.name, "ask-elevation")} asks for Admin there)`,
		);
	const held = await ctx.get(Workspace, { workspace }).catch(() => {
		throw none();
	});
	if (held.makes === undefined) throw none();
	return workspace;
}

/** The settings things `place` lists: `here` living there, else all of them, nearest (in effect) last. */
async function listed(place: WorkspaceId, from: "" | "here", ctx: Ctx<PiRoamPrincipal>) {
	const things = await ctx.get(ThingsList, { workspace: place, kind: SettingsKind.name, from });
	const watch = await things.list.watch(ctx);
	const rows = watch.value.rows;
	await watch.stop();
	return rows;
}

/** The setting in effect at `place` (the last of its list not hidden there), if any. */
const inEffect = async (place: WorkspaceId, ctx: Ctx<PiRoamPrincipal>): Promise<SettingsId | undefined> =>
	(await listed(place, "", ctx)).findLast((row) => !row.hidden)?.thing as SettingsId | undefined;

/** Where setting `thing` lives: as `place` lists it, else its own word (only to who has a role there). */
async function placeOfThing(thing: SettingsId, place: WorkspaceId, ctx: Ctx<PiRoamPrincipal>): Promise<WorkspaceId> {
	const row = (await listed(place, "", ctx)).find((each) => each.thing === thing);
	if (row !== undefined) return row.from ?? place;
	const at = await ctx.get(ThingPlace, { thing });
	return await until(at.workspace, (value) => typeof value === "string", ctx);
}

/** A setting's fields as the agents read them. */
async function settingsOf(thing: SettingsId, ctx: Ctx<PiRoamPrincipal>): Promise<Settings> {
	const ref = await getThingWith(SettingsKind, thing, "read", ctx);
	return {
		backend: ref.backend.value,
		mode: ref.mode.value,
		profile: ref.profile.value,
		skills: ref.skills.value,
		providerTools: ref.providerTools.value,
		reviewModel: ref.reviewModel.value,
		record: ref.record.value,
	};
}

/** `make`: a setting at a place, starting from the one in effect there. */
function make(here: SessionObjects["here"]) {
	return defineTool({
		name: "make",
		description:
			`Makes the Hermes setting of your session or of a place (${WORKSPACE_FROM}; needs Admin there), starting ` +
			"from the one in effect there with the fields given. A place holds one: if one lives there, `configure` it. " +
			`${LIMITS} Answers \`{ thing }\`. ${MAKER_NOTE}`,
		parameters: obj({ workspace: opt(WorkspaceId), ...FIELDS }),
		structuredOutputSchema: obj({ thing: SettingsId }),
		execute: async ({ workspace, ...args }, _api, context) =>
			answered({
				thing: await chord(async (ctx) => {
					const place = await placeOf(here, workspace, ctx);
					const own = (await listed(place, "here", ctx))[0]?.thing;
					if (own !== undefined) {
						throw invalid(
							"args",
							`hermes-bridge: ${place} has its Hermes setting already (thing ${own}): change it with ` +
								`${agentTool(SettingsKind.name, "configure")}`,
						);
					}
					const nearest = await inEffect(place, ctx);
					const base = nearest === undefined ? DEFAULT_SETTINGS : await settingsOf(nearest, ctx);
					const input = mergeSettings(base, fieldsOf(args as SomeSettings));
					return await makeAsAgents(here, workspace, SettingsKind, { name: "Hermes", input }, ctx);
				}, context),
			}),
	});
}

/** What `config` answers: the setting, where it lives, whether it applies, and the choices. No change, no skill text. */
const Info = obj({
	thing: SettingsId,
	place: described(WorkspaceId, "Where the setting lives."),
	inEffect: described(bool(), "Whether it is the one that applies at `workspace` (your session without one)."),
	settings: Settings,
	created: described(arr(CreatedEntry), "Skills that joined the choice because an agent or review created them."),
	profiles: described(
		arr(ProfileChoice),
		"The profiles to choose from: the used ones, and the others on the machine when `canConnect`. `companion` " +
			"`ready` lists skill names; `loading`: ask again; `unavailable`: `message` says why.",
	),
	providerTools: arr(obj({ name: str(), allowed: bool() })),
	canConnect: described(bool(), "Whether you may connect a profile this place doesn't use yet."),
	problem: union([nul(), str()]),
});

/** `config`: one setting with what it could be changed to. */
function config(here: SessionObjects["here"]) {
	return defineTool({
		name: "config",
		description:
			`Reads a Hermes setting (${THING_FROM}; without one, the one in effect at \`workspace\`, your session by ` +
			"default): its fields, whether it applies there, and the profiles with their companion state and skill " +
			"names. It gives no memory, skill text or change log.",
		parameters: obj({ thing: opt(SettingsId), workspace: opt(WorkspaceId) }),
		structuredOutputSchema: Info,
		replay: "safe",
		execute: async ({ thing, workspace }, _api, context) =>
			answered(
				await chord(async (ctx) => {
					const at = await placeOf(here, workspace, ctx);
					const nearest = await inEffect(at, ctx);
					const id = thing ?? nearest;
					if (id === undefined) {
						throw invalid(
							"args",
							`hermes-bridge: no Hermes setting is in effect at ${at}; make one with ` +
								`${agentTool(SettingsKind.name, "make")}`,
						);
					}
					const ref = await getThingWith(SettingsKind, id, "inspect", ctx);
					const choices = await ref.choices({ at }, ctx);
					return {
						thing: id,
						place: await placeOfThing(id, at, ctx),
						settings: await settingsOf(id, ctx),
						created: [...ref.created.value],
						...choices,
					};
				}, context),
			),
	});
}

/** `configure`: the fields given, the others as they are. */
function configure() {
	return defineTool({
		name: "configure",
		description:
			`Changes a Hermes setting (${THING_FROM}; needs Admin where it lives): only the fields given. ${LIMITS} ` +
			"Answers `{}`.",
		parameters: obj({ thing: SettingsId, ...FIELDS }),
		structuredOutputSchema: obj({}),
		execute: async ({ thing, ...args }, _api, context) => {
			await chord(async (ctx) => {
				const ref = await getThingWith(SettingsKind, thing, "setup", ctx);
				await ref.configure(fieldsOf(args as SomeSettings), ctx);
			}, context);
			return answered({});
		},
	});
}

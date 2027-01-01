// The stand-in's state and store (a test stand-in for the server side): one keyed document per
// settings thing holding its settings, its created names, its changes and the fixtures `profiles()`, `skillsOf()` and
// `connection()` answer from. It serves the frozen `SettingsKind` (contract.ts) the way the real server does, in
// memory, for the page's tests and demo.
//
// The folder is a repository of its own so the stand-in loads alone: `contract.ts`, `interface.ts`,
// `hermes-bridge-plugin.ts`, `messages.ts` and `core/skills.ts`, `core/tools.ts`, `core/settings.ts` are copies of the plugin's files (same
// declarations, so the same kind name and fingerprint; only the maker file's path, biome's formatting and one lint
// suppression comment on the frozen interface's `Result` differ); when the plugin's frozen `contract.ts` changes, they
// are copied again.

import { arr, bool, keyed, map, method, nul, obj, opt, type Static, str, union } from "@earendil-works/pi-roam/v1";
import {
	Change,
	ConnectionState,
	Connections,
	CreatedEntry,
	DEFAULT_SETTINGS,
	FailureSchema,
	ProfileList,
	ProfileSkills,
	ProviderToolEntry,
	RecordedAt,
	RecordedConversation,
	Settings,
	SkillSchema,
	SomeSettings,
} from "./contract.ts";
import type { Failure, Skill } from "./interface.ts";
import { standinPlugin } from "./standin.ts";

/** What `profiles()`, `skillsOf()` and `connection()` answer from, set per test or demo. */
export const StandinFixtureSchema = obj({
	profiles: arr(str()),
	suggested: arr(str()),
	canConnect: bool(),
	problem: union([nul(), str()]),
	/** Each profile's skills (`skillsOf`). */
	skills: map(arr(SkillSchema)),
	/** A profile whose `skillsOf` fails, by profile. */
	skillsFailure: map(FailureSchema),
	/** Each profile's connection state and message (`connection`); a profile not named is `ready` with no message. */
	connections: map(obj({ state: ConnectionState, message: str() })),
	/** The main profile's provider tools (`connection`); each one's `allowed` follows the settings. */
	providerTools: arr(ProviderToolEntry),
	/** The conversations with recorded messages (`recorded`). */
	recorded: arr(RecordedConversation),
});
export type StandinFixture = Static<typeof StandinFixtureSchema>;

/** One settings thing's stand-in state. */
export const StandinStateSchema = obj({
	settings: Settings,
	created: arr(CreatedEntry),
	changes: arr(Change),
	fixture: StandinFixtureSchema,
});
export type StandinState = Static<typeof StandinStateSchema>;

/** The fixture of a fresh stand-in: no profiles, no skills, no provider tools. */
export function emptyFixture(): StandinFixture {
	return {
		profiles: [],
		suggested: [],
		canConnect: false,
		problem: null,
		skills: {},
		skillsFailure: {},
		connections: {},
		providerTools: [],
		recorded: [],
	};
}

/** The state a fresh stand-in starts with: the kind's defaults and an empty fixture. */
export function initialStandinState(): StandinState {
	return {
		settings: { ...DEFAULT_SETTINGS, skills: { choose: "listed", listed: [] } },
		created: [],
		changes: [],
		fixture: emptyFixture(),
	};
}

/** Every settings thing's stand-in state, by the thing's id; absent until first changed. */
export const StandinStateDocument = standinPlugin.document("state", {
	schema: StandinStateSchema,
	version: 1,
	keyed: true,
	persist: true,
	initial: initialStandinState,
	checkpointWhen: () => true,
});

/** The stand-in's store: what the real server does over its tables, in memory. */
export const StandinStore = standinPlugin.local("store", {
	version: 1,
	params: {},
	members: {
		/** Thing `thing`'s stand-in state. */
		values: keyed(StandinStateSchema),
		/** Applies `given`'s fields to thing `thing`'s settings; refuses two chosen skills with one name. */
		set: method(obj({ thing: str(), given: SomeSettings })),
		/** Approves the waiting change `id`: saved. */
		approve: method(obj({ thing: str(), id: str() })),
		/** Rejects the waiting change `id`. */
		reject: method(obj({ thing: str(), id: str() })),
		/** Undoes the saved change `id`: the change becomes `undone` and an Undo row joins the log. */
		undo: method(obj({ thing: str(), id: str() })),
		/** Removes a name that joined the skill choice by creation. */
		removeCreated: method(obj({ thing: str(), profile: str(), name: str() })),
		/** Adds a name that joined the skill choice by creation (no duplicate). */
		addCreated: method(obj({ thing: str(), profile: str(), name: str() })),
		/** Removes thing `thing`'s state. */
		clear: method(obj({ thing: str() })),
		/** Removes one recorded conversation of the fixture, or all. */
		deleteRecorded: method(obj({ thing: str(), only: opt(RecordedAt) })),
		/** Replaces thing `thing`'s fixture (what `profiles`, `skillsOf` and `connection` answer from). */
		configure: method(obj({ thing: str(), fixture: StandinFixtureSchema })),
		/** Prepends `change` to thing `thing`'s change log (newest first). */
		addChange: method(obj({ thing: str(), change: Change })),
		/** The profile list, as the real server reads it from Hermes. */
		profiles: method(obj({ thing: str() }), ProfileList),
		/** `profile`'s skills, as the real server reads them through the backend. */
		skillsOf: method(obj({ thing: str(), profile: str() }), ProfileSkills),
		/** The used profiles' connection states and the provider tools with their `allowed` flag. */
		connection: method(obj({ thing: str() }), Connections),
	},
});
export type StandinStoreContract = typeof StandinStore;

/** A profile whose `skillsOf` fails, by profile. */
export type FixtureFailure = Record<string, Failure>;
/** A profile's skills, by profile. */
export type FixtureSkills = Record<string, Skill[]>;
/** A provider tool fixture. */
export type FixtureTool = Static<typeof ProviderToolEntry>;

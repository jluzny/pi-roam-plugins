// The plugin's public contract :
// - the settings kind (`hermes-bridge.settings`), an `override` kind seeded in Pi with everything off;
// - the companion protocol's line shapes (the client and the companion plugin speak them);
// - the worker's remote (`hermes-bridge.worker`), admitted by the worker's own session, so no request names a place
//   or a profile.
// The tables behind the kind are in `store.ts`; the backend interface is in `interface.ts`.

import {
	admin,
	arr,
	bool,
	editor,
	type IdOf,
	int,
	lit,
	method,
	nul,
	obj,
	oneOf,
	opt,
	type Schema,
	Server,
	SessionId,
	type Static,
	str,
	union,
	unknown,
	viewer,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { ModelChoice } from "@earendil-works/pi-roam/v1/harness";
import { hermesBridgePlugin } from "./hermes-bridge-plugin.ts";
import type { Failure, Info, Json, MemoryChange, SkillChange, Target } from "./interface.ts";
import { messages } from "./messages.ts";

/** A Hermes profile's name: the folder name under the profiles folder, never a path; `""` means no profile chosen. */
export const ProfileName = union([lit(""), str({ max: 64, pattern: "^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$" })]);
export type ProfileName = Static<typeof ProfileName>;

/** A Hermes profile's name that is chosen: a `ProfileName` and not `""` (a listed skill, a created name). */
export const ChosenProfile = str({ max: 64, pattern: "^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$" });
export type ChosenProfile = Static<typeof ChosenProfile>;

/** A skill's name, as Hermes has it (the skill's folder name). */
export const SkillName = str({ min: 1, max: 128 });
export type SkillName = Static<typeof SkillName>;

/** What the plugin uses for memory and skills at a place. `off`: nothing connected there, no process started. */
export const BackendChoice = oneOf("off", "hermes");
export type BackendChoice = Static<typeof BackendChoice>;

/**
 * How a change is handled: `ask-first` waits for a person, `like-hermes` does what Hermes does and saves at once,
 * `manual` waits too, acts only when a person asks and turns the automatic review off.
 */
export const Mode = oneOf("ask-first", "like-hermes", "manual");
export type Mode = Static<typeof Mode>;

/**
 * One chosen skill: the profile it comes from (never empty) and its name. `readOnly`: agents and the review can read
 * it but not change it or its files here (a person's flag, or an agent's: an agent can set it and never clear it).
 * In a change to the settings, `readOnly` left out keeps what the entry has; `false` clears it.
 */
export const ListedSkill = obj({ profile: ChosenProfile, name: SkillName, readOnly: opt(bool()) });
export type ListedSkill = Static<typeof ListedSkill>;

/**
 * Which skills the agents of a place see: `all` enabled skills of the main profile, plus the listed skills of other
 * profiles (a listed main-profile entry then only carries its `readOnly`), or only the listed ones.
 */
export const SkillsChoice = obj({ choose: oneOf("all", "listed"), listed: arr(ListedSkill) });
export type SkillsChoice = Static<typeof SkillsChoice>;

/**
 * A listed skill and a skill choice as version 1 had them, and as the settings table still stores them (the read-only
 * flags are a table of their own: `store.ts`).
 */
export const StoredListedSkill = obj({ profile: ChosenProfile, name: SkillName });
export const StoredSkillsChoice = obj({ choose: oneOf("all", "listed"), listed: arr(StoredListedSkill) });
export type StoredSkillsChoice = Static<typeof StoredSkillsChoice>;

/**
 * The provider tools an agent may call, by name; `null` means every tool in Like Hermes, else the provider's four
 * default names
 * (`<provider>_remember`, `_recall`, `_update`, `_forget`).
 */
export const ProviderTools = union([nul(), arr(str({ min: 1, max: 128 }))]);
export type ProviderTools = Static<typeof ProviderTools>;

/** The model a review runs on (`ModelChoice` from `/v1/harness`); `null` means the conversation's own model. */
export const ReviewModel = union([nul(), ModelChoice]);
export type ReviewModel = Static<typeof ReviewModel>;

/** A settings row's fields (`SettingsTable`): all but `record`, which has its own table. */
export const StoredSettings = obj({
	backend: BackendChoice,
	mode: Mode,
	profile: ProfileName,
	skills: SkillsChoice,
	providerTools: ProviderTools,
	reviewModel: ReviewModel,
});
export type StoredSettings = Static<typeof StoredSettings>;

/** A settings thing's fields. */
export const Settings = obj({
	backend: BackendChoice,
	mode: Mode,
	profile: ProfileName,
	skills: SkillsChoice,
	providerTools: ProviderTools,
	reviewModel: ReviewModel,
	/** Record what a person types in the main conversation, into the memory provider: used only in Like Hermes. */
	record: bool(),
});
export type Settings = Static<typeof Settings>;

/** `SomeSettings` as version 2 had it. */
const SomeSettingsV2 = obj({
	backend: opt(BackendChoice),
	mode: opt(Mode),
	profile: opt(ProfileName),
	skills: opt(SkillsChoice),
	providerTools: opt(ProviderTools),
	reviewModel: opt(ReviewModel),
});

/** Some of a settings thing's fields: each field left out stays as it was. */
export const SomeSettings = obj({
	backend: opt(BackendChoice),
	mode: opt(Mode),
	profile: opt(ProfileName),
	skills: opt(SkillsChoice),
	providerTools: opt(ProviderTools),
	reviewModel: opt(ReviewModel),
	record: opt(bool()),
});
export type SomeSettings = Static<typeof SomeSettings>;

/** One conversation's recorded messages, without their text: which, how many and when the last. */
export const RecordedConversation = obj({
	profile: str(),
	session: str(),
	conversation: str(),
	/** The session's name now; `""` when it has none or is gone. */
	name: str(),
	count: int({ min: 1 }),
	lastAt: str(),
});
export type RecordedConversation = Static<typeof RecordedConversation>;

/** Which recorded conversation to delete. */
export const RecordedAt = obj({ profile: str(), session: str(), conversation: str() });

/** `SomeSettings` as version 1 had it. */
const SomeSettingsV1 = obj({
	backend: opt(BackendChoice),
	mode: opt(Mode),
	profile: opt(ProfileName),
	skills: opt(StoredSkillsChoice),
	providerTools: opt(ProviderTools),
	reviewModel: opt(ReviewModel),
});

/** What a settings thing starts with, and what a place with no stored row answers: everything off. */
export const DEFAULT_SETTINGS: Settings = {
	backend: "off",
	mode: "ask-first",
	profile: "",
	skills: { choose: "listed", listed: [] },
	providerTools: null,
	reviewModel: null,
	record: true,
};

/** Who made a change: an agent, a review, or a person. Undo rows have `origin: "person"`. */
export const ChangeOrigin = oneOf("agent", "review", "person");
export type ChangeOrigin = Static<typeof ChangeOrigin>;

/** Who asks the worker's remote for a change: the agent itself, or its review. `person` is never accepted there. */
export const WorkerOrigin = oneOf("agent", "review");
export type WorkerOrigin = Static<typeof WorkerOrigin>;

/** Which part of the Hermes bridge a change belongs to. */
export const ChangePart = oneOf("memory", "skills", "provider");
export type ChangePart = Static<typeof ChangePart>;

/** Where a change is: `waiting` needs a person's approval, `running` is on its way to the backend, the rest are final. */
export const ChangeStatus = oneOf("running", "waiting", "saved", "rejected", "failed", "uncertain", "undone");
export type ChangeStatus = Static<typeof ChangeStatus>;

/** Any JSON value, as a schema (the interface's `Json`). */
export const JsonSchema = unknown() as Schema<Json>;

/**
 * A change's `forward` or `reverse` (both stored as JSON; see `Change`), by part:
 * - memory: `{ target, changes }`, the memory file and the memory changes;
 * - skills: `{ changes }`, the skill changes (all for the one skill), or `{ mark: "archive", name }` for a deleted
 *   skill, whose reverse is `{ mark: "restore", name }`;
 * - provider: `{ name, args }`, the provider tool and its arguments. A saved remember whose entry is proved new has
 *   the forget call as its reverse; every other provider change has `null`: no Undo.
 * A reverse of a skill `create` is `{ mark: "archive", name }` (the skill is archived, not deleted).
 */
export type ChangeForward =
	| { readonly target: Target; readonly changes: MemoryChange[] }
	| { readonly changes: SkillChange[] }
	| { readonly mark: "archive"; readonly name: string }
	| { readonly name: string; readonly args: Json };
/** What Undo sends (see `ChangeForward`); `null` in `Change.reverse` means there is no Undo. */
export type ChangeReverse =
	| { readonly name: string; readonly args: Json }
	| { readonly target: Target; readonly changes: MemoryChange[] }
	| { readonly changes: SkillChange[] }
	| { readonly mark: "archive" | "restore"; readonly name: string };

/**
 * One change of a place's memory, skills or a provider call.
 * - `key`: `<session>/<conversation>/<toolCall>`, where `toolCall` is the harness task id (`api.taskId`), not the
 *   model's call id; unique. A person's Undo row uses `undo/<change id>`, with `origin: "person"`.
 * - `session`: the Pi Roam session the change came from; `conversation`: its conversation.
 * - `at`: ISO 8601 time.
 * - `forward`: what the change sends to the backend; `reverse`: what Undo sends, `null` when there is no Undo (see
 *   `ChangeForward` and `ChangeReverse`).
 * - `result`: the stored answer (what the backend answered, or the failure, as JSON); `null` until it ran.
 * - `after`: the expected state of just the touched entries or files after the change (as JSON), so a repeat or
 *   Undo compares exactly; `null` when there is none.
 * - `folder`: the skill's folder when it has one; `profile`: the profile it applies to.
 * - `by`: the person who approved, rejected or undid it; `reason`: a failure's reason or why it is `uncertain`.
 */
export const Change = obj({
	id: str(),
	key: str(),
	thing: str(),
	conversation: str(),
	session: str(),
	at: str(),
	origin: ChangeOrigin,
	profile: str(),
	folder: union([nul(), str()]),
	part: ChangePart,
	forward: JsonSchema,
	reverse: union([nul(), JsonSchema]),
	result: union([nul(), JsonSchema]),
	after: union([nul(), JsonSchema]),
	status: ChangeStatus,
	reason: union([nul(), str()]),
	by: union([nul(), str()]),
});
export type Change = Static<typeof Change>;

/** A skill name that joined a place's skill choice by creation (see the settings kind's `created`); its profile is never empty. */
export const CreatedEntry = obj({ profile: ChosenProfile, name: SkillName });
export type CreatedEntry = Static<typeof CreatedEntry>;

/** What a review note records (the entry's data): what the review did, without any changed text. */
export const ReviewNoteData = obj({
	trigger: oneOf("automatic", "refine"),
	outcome: oneOf("done", "nothing", "failed"),
	summary: str(),
	changes: arr(
		obj({
			id: str(),
			part: ChangePart,
			name: union([nul(), str()]),
			scripts: arr(str()),
			status: ChangeStatus,
		}),
	),
	model: str(),
	tokens: int(),
});
export type ReviewNoteData = Static<typeof ReviewNoteData>;
/** The transcript note saying what a review did (never sent to a model). */
export const ReviewNote = hermesBridgePlugin.entry<ReviewNoteData>("review");

/** The two memory files, as `interface.ts`'s `Target`. */
export const TargetSchema = oneOf("memory", "user");
/** A memory change, as `interface.ts`'s `MemoryChange`. */
export const MemoryChangeSchema = union([
	obj({ do: lit("add"), text: str() }),
	obj({ do: lit("patch"), old: str(), text: str() }),
	obj({ do: lit("remove"), old: str() }),
]);
const SKILL_EDITS = [
	obj({ do: lit("create"), name: str(), category: opt(str()), content: str() }),
	obj({ do: lit("patch"), name: str(), file: opt(str()), old: str(), text: str() }),
	obj({ do: lit("write-file"), name: str(), file: str(), content: str() }),
	obj({ do: lit("remove-file"), name: str(), file: str() }),
] as const;
/** A change of a skill's files: every `SkillChange` but `delete`. */
export const SkillEditSchema = union([...SKILL_EDITS]);
/** A skill change, as `interface.ts`'s `SkillChange`; `delete` is for agents in Like Hermes. */
export const SkillChangeSchema = union([...SKILL_EDITS, obj({ do: lit("delete"), name: str() })]);
/** A skill, as `interface.ts`'s `Skill`. */
export const SkillSchema = obj({
	name: str(),
	description: str(),
	category: opt(str()),
	state: oneOf("active", "stale", "archived", "disabled"),
	pinned: bool(),
	locked: bool(),
	managed: bool(),
	uses: int(),
	lastUsed: opt(str()),
});
/** A session search hit, as `interface.ts`'s `Hit`. */
export const HitSchema = obj({
	session: str(),
	title: opt(str()),
	at: str(),
	snippet: str(),
	messages: arr(obj({ id: str(), role: str(), text: str() })),
});
/** What a session search asks: words, or messages around one session's message (`interface.ts`'s `sessions.search`). */
export const SearchAsk = union([obj({ query: str() }), obj({ session: str(), around: str() })]);

/** Why an operation failed, as `interface.ts`'s `Reason`. */
export const ReasonSchema = oneOf(
	"unavailable",
	"unsupported",
	"not-found",
	"exists",
	"outdated",
	"ambiguous",
	"locked",
	"pinned",
	"over-limit",
	"refused",
	"invalid",
	"held",
	"uncertain",
);
/** A failure, as `interface.ts`'s `Failure`. */
export const FailureSchema = obj({ ok: lit(false), reason: ReasonSchema, message: str() });

/** How a used profile's connection stands: `off` (backend off, or no companion), `loading` (starting or not ready), `ready`. */
export const ConnectionState = oneOf("off", "loading", "ready");
export type ConnectionState = Static<typeof ConnectionState>;

/** One provider tool a profile's provider offers: its name, description and parameters. */
export const ProviderToolEntry = obj({ name: str(), description: str(), parameters: JsonSchema });

/** The settings page's profile list: the profiles on the server's machine, those suggested for this place, whether this caller may connect a new one, and why the list could not be read (`null`: fine). */
export const ProfileList = obj({
	profiles: arr(str()),
	suggested: arr(str()),
	canConnect: bool(),
	problem: union([nul(), str()]),
});

/** The skills of one profile, for the settings page, or a Failure. */
export const ProfileSkills = union([obj({ ok: lit(true), skills: arr(SkillSchema) }), FailureSchema]);

/** One used profile's connection: its state and a message (`""` when there is nothing to say). */
export const ProfileConnection = obj({ profile: str(), state: ConnectionState, message: str() });

/** The settings page's view of the connections: each used profile's state and message, and all provider tools with whether this place allows them. */
export const Connections = obj({
	profiles: arr(ProfileConnection),
	providerTools: arr(obj({ name: str(), description: str(), parameters: JsonSchema, allowed: bool() })),
});

/** Whether a profile's companion answered for an agent: `not-checked` when nothing was started for it. */
export const CompanionState = oneOf("ready", "loading", "unavailable", "not-checked");
export type CompanionState = Static<typeof CompanionState>;

/** One profile as an agent can choose it: its companion's state and, when ready, its skills' names (no text). */
export const ProfileChoice = obj({
	profile: str(),
	used: bool(),
	companion: CompanionState,
	message: str(),
	skills: arr(obj({ name: str(), state: str() })),
});

/**
 * What an agent reads to offer real choices: the profiles (all of them only with the right to work on the server's
 * machine, `canConnect`; else the used ones), the main profile's provider tool names with whether they are allowed,
 * and why the profile list could not be read (`null`: fine). Never a change, a memory entry or a skill's text.
 */
export const Choices = obj({
	profiles: arr(ProfileChoice),
	providerTools: arr(obj({ name: str(), allowed: bool() })),
	canConnect: bool(),
	problem: union([nul(), str()]),
	/** Whether the bridge uses this setting at the place asked about (`choices`' `at`; where it lives without one). */
	inEffect: bool(),
});
export type Choices = Static<typeof Choices>;

/**
 * A place's Hermes bridge settings (`hermes-bridge.settings`): an `override` kind (one per place; the nearest one
 * shown applies), seeded in Pi with everything off.
 *
 * Read gives the fields and the names that joined the skill choice by creation (`created`, by profile and name).
 * Edit is people's alone (`for: "people"`, Editor): it also gives `changes` (they hold memory and skill text; newest
 * first by `at`; the store keeps the newest 500 finished changes and every running and waiting one), `set`, which
 * changes the fields given, `approve`, `reject` and `undo`, which act on a change by its id, `removeCreated`, which
 * removes a created name, and the settings page's data: `profiles`, `skillsOf` and `connection`.
 *
 * This is version 1; `SettingsKind` below is what is served.
 */
const SettingsKindV1 = hermesBridgePlugin.thing("settings", {
	version: 1,
	make: { atLeast: editor, for: "people" },
	override: true,
	state: {
		backend: BackendChoice,
		mode: Mode,
		profile: ProfileName,
		skills: StoredSkillsChoice,
		providerTools: ProviderTools,
		reviewModel: ReviewModel,
		created: arr(CreatedEntry),
		changes: arr(Change),
	},
	methods: {
		/** Sets the fields given; the others stay as they are. */
		set: method(SomeSettingsV1),
		/** Approves the waiting change `id`: it runs now. */
		approve: method(obj({ id: str() })),
		/** Rejects the waiting change `id`: it never runs. */
		reject: method(obj({ id: str() })),
		/** Undoes the saved change `id`: its reverse change is sent to the same backend and profile. */
		undo: method(obj({ id: str() })),
		/** Removes a name that joined the skill choice by creation. */
		removeCreated: method(obj({ profile: ChosenProfile, name: SkillName })),
		/** The profiles on the server's machine and those suggested for this place; `canConnect`: whether this caller may connect a new one; `problem`: why the list could not be read, else `null`. */
		profiles: method(undefined, ProfileList),
		/** The skills of `profile` for the settings page, or a Failure. */
		skillsOf: method(obj({ profile: ChosenProfile }), ProfileSkills),
		/** Each used profile's connection state and message, and all provider tools with whether this place allows them. */
		connection: method(undefined, Connections),
	},
	ticks: {
		read: {
			label: messages.message("tickRead"),
			gives: ["backend", "mode", "profile", "skills", "providerTools", "reviewModel", "created"],
			atLeast: viewer,
		},
		edit: {
			label: messages.message("tickEdit"),
			gives: [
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
			],
			atLeast: editor,
			for: "people",
		},
	},
	input: SomeSettingsV1,
	seed: { name: "Hermes", input: {} },
});

/**
 * Version 2: skills may be marked read-only, and a session's agents get their own ticks, never the
 * people's `edit` (no approve, reject, undo or change log for an agent):
 * - `inspect` (agents, Viewer): the `read` members and `choices`;
 * - `setup` (agents, Admin): `inspect` and `configure`, which changes the fields given under the Settings page's rules
 *   and never loosens what agents may do without a person (`core/agent.ts`);
 * - agents may make one at Admin of the place (people still at Editor), under the same rules, measured against the
 *   setting in effect there;
 * - agents need Admin to delete, move, hide or show one (`placeAtLeast`). Such a kind's thing still shows where
 *   "Inherit things" is off; the server leaves a setting from above out there itself (`server/rules.ts`).
 */
const SettingsKindV2 = SettingsKindV1.evolve(
	(edit) =>
		edit
			.state("skills", SkillsChoice)
			.args("set", SomeSettingsV2)
			.addMethod("configure", SomeSettingsV2, nul())
			.addMethod("choices", obj({ at: opt(WorkspaceId) }), Choices)
			.addTick("inspect", { label: messages.message("tickInspect"), gives: ["read", "choices"] })
			.addTick("setup", { label: messages.message("tickSetup"), gives: ["inspect", "configure"] }),
	{
		for: { inspect: "agents", setup: "agents" },
		atLeast: { inspect: viewer, setup: admin },
		make: { atLeast: { people: editor, agents: admin } },
		// Deleting or moving one, or hiding and showing it, can loosen what agents may do: Admin for agents, who as
		// Editors of their own session could otherwise delete its setting. People need what they needed before.
		placeAtLeast: { people: editor, agents: admin },
		input: SomeSettingsV2,
	},
);

/**
 * The served kind (version 3): recording what a person types. `record` is read with the other fields and set with
 * them (an agent may only turn it off, `core/agent.ts`); `recorded` lists the conversations with recorded messages and
 * `deleteRecorded` removes them (one, or all), both for people with Edit alone.
 */
export const SettingsKind = SettingsKindV2.evolve(
	(edit) =>
		edit
			.addState("record", bool())
			.args("set", SomeSettings)
			.args("configure", SomeSettings)
			.addMethod("recorded", obj({}), arr(RecordedConversation))
			.addMethod("deleteRecorded", obj({ only: opt(RecordedAt) }), nul())
			.changeTick("read", {
				gives: ["backend", "mode", "profile", "skills", "providerTools", "reviewModel", "created", "record"],
			})
			.changeTick("edit", {
				gives: [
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
					"recorded",
					"deleteRecorded",
				],
			}),
	{ input: SomeSettings },
);

/** A settings thing's id. */
export type SettingsId = IdOf<typeof SettingsKind>;
/** A settings thing's id, as a schema. */
export const SettingsId = str<SettingsId>();

/**
 * The protocol between the client and the companion: one JSON object per line on the companion's
 * stdin and stdout. A request is `{ id, op, connection?, args }`: `op` is `open`, `close` or `<group>.<operation>`
 * (`memory.read`, `memory.change`, `memory.recall`, `memory.tools`, `memory.call`, `skills.list`, `skills.read`,
 * `skills.change`, `skills.mark`, `skills.maintain`, `sessions.search`, `sessions.record`, `sessions.forget`).
 * `open` takes `{ place, conversation }` and answers `{ ok: true, connection, info }` or a `Failure`; every later
 * request names its `connection` (the name `open` answered), `close` with `args: {}` closing it. An answer is
 * `{ id, result }`; failures are `interface.ts`'s `Failure`. stdout carries only the protocol.
 */
export type CompanionRequest =
	| {
			readonly id: number;
			readonly op: "open";
			readonly args: { readonly place: string; readonly conversation: string };
	  }
	| { readonly id: number; readonly op: string; readonly connection: string; readonly args: Json };

/** The result of `open`: the connection's name, for every later request, and the backend's `Info`. */
export type OpenResult = { readonly ok: true; readonly connection: string; readonly info: Info } | Failure;

/** An answer line: the request's id and its result (`OpenResult` for `open`, the operation's `Result` otherwise). */
export type CompanionAnswer = {
	readonly id: number;
	readonly result: OpenResult | ({ readonly ok: true } & Json) | Failure;
};

/** The answer to `prompt`: the section's text (`""`: no section), or a Failure. */
export const PromptAnswer = union([obj({ ok: lit(true), text: str() }), FailureSchema]);
/**
 * The answer to `recall`: the section's text (`""`: leave it out), already marked as notes, not instructions, or a
 * Failure.
 */
export const RecallAnswer = union([obj({ ok: lit(true), text: str() }), FailureSchema]);
/**
 * The answer to `offer`: what the place offers this conversation's agent (`state`: off, loading or ready; `mode`;
 * the memory files it may change; whether skills and session search are available; the allowed provider tools with
 * their parameters), or a Failure.
 */
export const OfferAnswer = union([
	obj({
		ok: lit(true),
		state: ConnectionState,
		mode: Mode,
		files: arr(TargetSchema),
		skills: bool(),
		search: bool(),
		providerTools: arr(ProviderToolEntry),
		/** Like Hermes: when Hermes's reviews come due; absent with an older companion. */
		learning: opt(obj({ memoryEvery: int(), skillEvery: int(), reviews: bool() })),
	}),
	FailureSchema,
]);
/**
 * The answer to `review`: what a review needs, read fresh and not from the prompt's cache (`automatic` is false in
 * Manual; `model` is the review's model or `null` for the conversation's; `text` holds the chosen skills, the memory
 * entries and the changes already made or waiting from this conversation; `files` are the memory files it may change;
 * `remember` is the allowed provider tool ending in `_remember`, only when the profile has no memory file and the place
 * is not in Like Hermes), or a
 * Failure.
 */
export const ReviewAnswer = union([
	obj({
		ok: lit(true),
		automatic: bool(),
		model: union([nul(), ModelChoice]),
		text: str(),
		files: arr(TargetSchema),
		remember: union([nul(), str()]),
		/** The provider's recall tool, for the review to look for what is known before it saves. */
		recall: union([nul(), str()]),
		/** Like Hermes: the review gets no provider tool, and follows `prompts`, Hermes's own, where they could be read. */
		like: bool(),
		prompts: union([nul(), obj({ memory: str(), skill: str(), combined: str() })]),
		/** What the review note says when Like Hermes had to use the plugin's own instructions. */
		fallback: union([nul(), str()]),
	}),
	FailureSchema,
]);
/** The answer to a memory or skill change: saved, waiting for a person, rejected by them, or a Failure. */
export const ChangeAnswer = union([
	obj({ ok: lit(true), kind: lit("saved"), id: str() }),
	obj({ ok: lit(true), kind: lit("waiting"), id: str() }),
	obj({ ok: lit(true), kind: lit("rejected"), id: str() }),
	FailureSchema,
]);
/** The answer to a provider tool call: ran with its value, waiting for a person, rejected by them, or a Failure. */
export const CallAnswer = union([
	obj({ ok: lit(true), kind: lit("done"), value: JsonSchema }),
	obj({ ok: lit(true), kind: lit("waiting"), id: str() }),
	obj({ ok: lit(true), kind: lit("rejected"), id: str() }),
	FailureSchema,
]);
/** The answer to a skill read: the text, the skill's files and its folder when it has one, or a Failure. */
export const SkillReadAnswer = union([
	obj({ ok: lit(true), content: str(), files: arr(str()), folder: opt(str()) }),
	FailureSchema,
]);
/** The answer to a history search: the hits, or a Failure. */
export const SearchAnswer = union([obj({ ok: lit(true), hits: arr(HitSchema) }), FailureSchema]);

/** What a `record` call did. */
export const RecordAnswer = union([obj({ ok: lit(true), recorded: int({ min: 0 }) }), FailureSchema]);

/**
 * The worker's remote (`hermes-bridge.worker`), for a session's worker only (`admission` carries the session from the
 * caller's principal, never from a request, so no request names a place or a profile). Every method takes the
 * `conversation`; the changes and `providerCall` also take `toolCall`, the harness task id (`api.taskId`), not the
 * model's call id: with the session and the conversation it makes the change's key
 * `<session>/<conversation>/<toolCall>` (a person's Undo row uses `undo/<change id>`, origin `person`). The changes
 * and `providerCall` also take `origin` (`"agent"` or `"review"`): the worker's code sets it, never the model, and
 * `"person"` is refused. `offer` tells the worker which tools to offer; `review` gives a review what it needs, read
 * fresh. `prompt` takes `tools`, the names of the tools the agent has in this request (as the harness lists them), so
 * the tool-name note names only those. `providerCall`'s `name` must be an allowed provider tool name (the four
 * defaults, or the place's `providerTools`); any other is refused without a call.
 */
export const HermesBridgeWorker = hermesBridgePlugin.remote("worker", {
	version: 2,
	params: {},
	hostAddress: () => Server(),
	admission: obj({ session: SessionId }),
	methods: {
		/** The prompt section's text for the conversation: built once and kept; `""` when there is no section (no profile, backend off); the one loading line while the backend is not ready in time (8 s for a place's first attempt, 500 ms after one failed or timed out; asked again next time). */
		prompt: method(obj({ conversation: str(), tools: arr(str()) }), PromptAnswer),
		/** The recall section's text for a person's `message` (`""` when a section cannot see it: recall then runs only for the first message): at most 1,500 characters, `""` when empty, unchanged or not ready within 500 ms. */
		recall: method(obj({ conversation: str(), message: str() }), RecallAnswer),
		/** What the place offers this conversation's agent (state, mode, memory files, skills, search, allowed provider tools), or a Failure. */
		offer: method(obj({ conversation: str() }), OfferAnswer),
		/** Gives a review what it needs for `conversation`, read fresh and not from the prompt's cache, or a Failure. */
		review: method(obj({ conversation: str() }), ReviewAnswer),
		/** Changes one memory file (`target`), all or nothing: saved, waiting, rejected, or a Failure. `toolCall` is the harness task id (`api.taskId`), not the model's call id; `origin` is set by the worker's code (`"agent"` or `"review"`), never by the model. */
		memoryChange: method(
			obj({
				conversation: str(),
				toolCall: str({ min: 1 }),
				origin: WorkerOrigin,
				target: TargetSchema,
				changes: arr(MemoryChangeSchema),
			}),
			ChangeAnswer,
		),
		/** Calls one allowed provider tool (a review also the recall tool): ran with its value (a `<provider>_recall` runs unlogged), waiting, rejected, or a Failure. `toolCall` is the harness task id (`api.taskId`), not the model's call id; `origin` is set by the worker's code (`"agent"` or `"review"`), never by the model. */
		providerCall: method(
			obj({ conversation: str(), toolCall: str({ min: 1 }), origin: WorkerOrigin, name: str(), args: JsonSchema }),
			CallAnswer,
		),
		/** Reads a chosen skill or one of its files (counts as a use): the text, the files, the folder, or a Failure. */
		skillRead: method(obj({ conversation: str(), name: str(), file: opt(str()) }), SkillReadAnswer),
		/** Changes one chosen skill's text or files (the changes are all for one skill; the core refuses several names): saved, waiting, rejected, or a Failure. `toolCall` is the harness task id (`api.taskId`), not the model's call id; `origin` is set by the worker's code (`"agent"` or `"review"`), never by the model. */
		skillChange: method(
			obj({ conversation: str(), toolCall: str({ min: 1 }), origin: WorkerOrigin, changes: arr(SkillChangeSchema) }),
			ChangeAnswer,
		),
		/** Records what a person typed in `conversation` (each entry once), where the place records: how many were, or a Failure. */
		record: method(obj({ conversation: str(), messages: arr(obj({ entry: str(), text: str() })) }), RecordAnswer),
		/** Searches sessions: the hits, or a Failure. */
		search: method(obj({ conversation: str(), ask: SearchAsk }), SearchAnswer),
	},
});

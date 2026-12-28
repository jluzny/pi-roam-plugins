// The plugin's public contract: the "Hermes memory" kind (`local.mnemosyne.memory`, an
// `override` kind a person places at Pi or a project, or disables there) and the
// remote contracts the worker and the page read on the server. The bridge contract
// takes no profile: the server resolves the mapping from the caller's session.

import {
	arr,
	bool,
	editor,
	type IdOf,
	int,
	lit,
	method,
	nul,
	num,
	obj,
	opt,
	Server,
	SessionId,
	type Static,
	str,
	union,
	viewer,
} from "@earendil-works/pi-roam/v1";
import { messages } from "./messages.ts";
import { mnemosynePlugin } from "./plugin.ts";

/** A Hermes profile name: the folder name under `profiles/`, never a path. Empty: no profile chosen. */
export const ProfileName = union([lit(""), str({ max: 64, pattern: "^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$" })]);
export type ProfileName = Static<typeof ProfileName>;

/** The stored mapping fields as version 1 wrote them: the profile and whether recall searches raw conversation rows. */
export const STORED_HERMES_MEMORY_FIELDS = { profile: ProfileName, includeRaw: bool() };
/** A stored Hermes memory mapping (the `memory-values` document; unchanged from version 1). */
export const StoredHermesMemoryValue = obj(STORED_HERMES_MEMORY_FIELDS);
export type StoredHermesMemoryValue = Static<typeof StoredHermesMemoryValue>;

/** The stored saving switch (the `memory-saving` document, a separate document so old mappings migrate to off). */
export const SavingValue = obj({ allowSaving: bool() });
export type SavingValue = Static<typeof SavingValue>;

/** A Hermes memory thing's fields: the profile, raw recall and whether agents may save, correct and forget facts. */
export const HERMES_MEMORY_FIELDS = { profile: ProfileName, includeRaw: bool(), allowSaving: bool() };

/** A Hermes memory thing's value. */
export const HermesMemoryValue = obj(HERMES_MEMORY_FIELDS);
export type HermesMemoryValue = Static<typeof HermesMemoryValue>;

/** Some of a version 1 Hermes memory thing's fields (the stored document and the version 1 kind's `set`). */
export const SomeStoredHermesMemoryValue = obj({ profile: opt(ProfileName), includeRaw: opt(bool()) });
export type SomeStoredHermesMemoryValue = Static<typeof SomeStoredHermesMemoryValue>;

/** Some of a Hermes memory thing's fields: those left out stay as they are. */
export const SomeHermesMemoryValue = obj({
	profile: opt(ProfileName),
	includeRaw: opt(bool()),
	allowSaving: opt(bool()),
});
export type SomeHermesMemoryValue = Static<typeof SomeHermesMemoryValue>;

/** A fact's source, as Mnemosyne tags it. */
export const MemorySource = union([lit("preference"), lit("fact"), lit("insight"), lit("identity")]);
export type MemorySource = Static<typeof MemorySource>;

/** How a fact came to be known: your words, a tool's output, or the agent's conclusion. */
export const MemoryVeracity = union([lit("stated"), lit("tool"), lit("inferred")]);
export type MemoryVeracity = Static<typeof MemoryVeracity>;

/** A date a time-bound fact stops being true (`YYYY-MM-DD`). */
export const DateOnly = str({ max: 10, pattern: "^[0-9]{4}-[0-9]{2}-[0-9]{2}$" });
export type DateOnly = Static<typeof DateOnly>;

/** A short tag stored in a fact's metadata. */
export const MemoryTag = str({ min: 1, max: 32 });
/** At most this many tags are stored with one fact. */
export const MEMORY_TAGS_MAX = 8;

/**
 * Hermes memory (an `override` kind: one here, the nearest shown applies): names one Hermes Mnemosyne profile for the
 * agents of its place and below, and whether agents may save, correct and forget facts there. People make and change it;
 * agents only read it. Read gives `profile`, `includeRaw` and `allowSaving`; Edit sets them (`set`), people only.
 *
 * Version 2 adds `allowSaving` (off by default). Version 1 holders keep `profile` and `includeRaw` and their `set` args.
 */
const HermesMemoryKindV1 = mnemosynePlugin.thing("memory", {
	version: 1,
	make: { atLeast: editor, for: "people" },
	override: true,
	state: { ...STORED_HERMES_MEMORY_FIELDS },
	methods: {
		/** Sets the fields given; the others stay. */
		set: method(SomeStoredHermesMemoryValue),
	},
	ticks: {
		read: {
			label: messages.message("tickRead"),
			gives: ["profile", "includeRaw"],
			atLeast: viewer,
		},
		// Changing the mapping is for people only: an agent must not point a project at another profile or turn saving
		// on for itself.
		edit: {
			label: messages.message("tickEdit"),
			gives: ["read", "set"],
			atLeast: editor,
			for: "people",
		},
	},
	/** The fields a make starts with: each left out as `EMPTY_MEMORY` has it. */
	input: SomeStoredHermesMemoryValue,
	// Seeded in Pi with no profile and saving off: memory is off until a person picks a profile in its Settings.
	seed: { name: "Hermes memory", input: {} },
});

/** Hermes memory, version 2: adds `allowSaving`. */
export const HermesMemoryKind = HermesMemoryKindV1.evolve(
	(e) =>
		e
			.addState("allowSaving", bool())
			.args("set", SomeHermesMemoryValue)
			.changeTick("read", { gives: ["profile", "includeRaw", "allowSaving"] }),
	{ input: SomeHermesMemoryValue },
);

/** A Hermes memory thing's id. */
export type HermesMemoryId = IdOf<typeof HermesMemoryKind>;
/** A Hermes memory thing's id, as a schema. */
export const HermesMemoryId = str<HermesMemoryId>();

/** A fact as recall, read and pinned return it. `content` is shortened by recall, whole in read. */
export const MemoryItem = obj({
	id: str(),
	content: str(),
	source: str(),
	timestamp: str(),
	importance: num(),
	scope: str(),
	channelId: str(),
	authorId: str(),
	veracity: str(),
	tier: str(),
	/** A raw conversation row (what Hermes stored from chats), not a fact. */
	raw: bool(),
	/** Saved for this session's project (`channel_id` = `project:<name>`). */
	project: bool(),
});
export type MemoryItem = Static<typeof MemoryItem>;

/** Why Hermes memory could not answer. */
export const UnavailableReason = union([
	lit("no-mapping"),
	lit("no-profile"),
	lit("missing-profile"),
	lit("no-python"),
	lit("timeout"),
	lit("broken"),
	lit("not-found"),
	lit("raw-hidden"),
	lit("bad-request"),
	lit("bridge-error"),
	lit("saving-off"),
	lit("no-project"),
	lit("missing-project"),
	lit("too-long"),
	lit("secret"),
	lit("not-ours"),
	lit("untested-version"),
	lit("busy"),
]);
export type UnavailableReason = Static<typeof UnavailableReason>;

/** Hermes memory could not answer; `message` says why in English for the agent. */
export const Unavailable = obj({ kind: lit("unavailable"), reason: UnavailableReason, message: str() });
export type Unavailable = Static<typeof Unavailable>;

export const RecallAnswer = union([
	obj({ kind: lit("ok"), profile: str(), results: arr(MemoryItem), hiddenRaw: int() }),
	Unavailable,
]);
export type RecallAnswer = Static<typeof RecallAnswer>;

export const ReadAnswer = union([
	obj({ kind: lit("ok"), profile: str(), item: MemoryItem, pinned: bool() }),
	Unavailable,
]);
export type ReadAnswer = Static<typeof ReadAnswer>;

export const RememberAnswer = union([
	obj({ kind: lit("ok"), profile: str(), item: MemoryItem, pinned: bool(), duplicate: bool() }),
	Unavailable,
]);
export type RememberAnswer = Static<typeof RememberAnswer>;

export const CorrectAnswer = union([
	obj({ kind: lit("ok"), profile: str(), item: MemoryItem, pinned: bool() }),
	Unavailable,
]);
export type CorrectAnswer = Static<typeof CorrectAnswer>;

export const ForgetAnswer = union([obj({ kind: lit("ok"), profile: str(), id: str() }), Unavailable]);
export type ForgetAnswer = Static<typeof ForgetAnswer>;

/** The value scripts get from `recall`: the profile it searched and the facts found. */
export const RecallValue = obj({ profile: str(), results: arr(MemoryItem), hiddenRaw: int() });
export type RecallValue = Static<typeof RecallValue>;

/** The value scripts get from `read`: one fact's whole text. */
export const ReadValue = obj({ profile: str(), item: MemoryItem, pinned: bool() });
export type ReadValue = Static<typeof ReadValue>;

/** The value scripts get from `remember`. */
export const RememberValue = obj({ profile: str(), item: MemoryItem, pinned: bool(), duplicate: bool() });
export type RememberValue = Static<typeof RememberValue>;

/** The value scripts get from `correct`. */
export const CorrectValue = obj({ profile: str(), item: MemoryItem, pinned: bool() });
export type CorrectValue = Static<typeof CorrectValue>;

/** The value scripts get from `forget`. */
export const ForgetValue = obj({ profile: str(), id: str() });
export type ForgetValue = Static<typeof ForgetValue>;

export const SectionAnswer = union([obj({ kind: lit("ok"), text: str() }), obj({ kind: lit("none") }), Unavailable]);
export type SectionAnswer = Static<typeof SectionAnswer>;

/** What `remember` takes. */
export const RememberArgs = obj({
	text: str({ min: 1, max: 400 }),
	source: MemorySource,
	veracity: MemoryVeracity,
	validUntil: opt(DateOnly),
	tags: opt(arr(MemoryTag, { max: MEMORY_TAGS_MAX })),
});
export type RememberArgs = Static<typeof RememberArgs>;

/** What `correct` takes: a Pi Roam fact's id and its new text. */
export const CorrectArgs = obj({
	id: str({ min: 1, max: 128 }),
	text: str({ min: 1, max: 400 }),
	veracity: opt(MemoryVeracity),
});
export type CorrectArgs = Static<typeof CorrectArgs>;

/** What `forget` takes: a Pi Roam fact's id. */
export const ForgetArgs = obj({ id: str({ min: 1, max: 128 }) });
export type ForgetArgs = Static<typeof ForgetArgs>;

/**
 * Hermes memory on the server, for a session's worker only (`local.mnemosyne.bridge`): the methods take no profile —
 * the server reads the mapping in effect at the caller's session itself (`admission` carries the session from the
 * worker's principal). Recall searches the project's facts first, raw conversation rows only when the mapping allows
 * them; read returns one fact's whole text; section renders the prompt section's text from the project's pinned facts;
 * remember, correct and forget write through the bridge only when the mapping's `allowSaving` is on, and correct and
 * forget only on rows with `author_id = 'pi-roam'`.
 */
export const HermesMemoryBridge = mnemosynePlugin.remote("bridge", {
	version: 2,
	params: {},
	hostAddress: () => Server(),
	admission: obj({ session: SessionId }),
	methods: {
		recall: method(obj({ query: str({ min: 1, max: 500 }), limit: opt(int({ min: 1, max: 20 })) }), RecallAnswer),
		read: method(obj({ id: str({ min: 1, max: 128 }) }), ReadAnswer),
		section: method(obj({}), SectionAnswer),
		remember: method(RememberArgs, RememberAnswer),
		correct: method(CorrectArgs, CorrectAnswer),
		forget: method(ForgetArgs, ForgetAnswer),
	},
});

/** The Hermes profiles that exist on This device, for the Settings and make form's profile picker. */
export const HermesProfiles = mnemosynePlugin.remote("profiles", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: {
		profiles: arr(str()),
		/** Why the list could not be read (no Hermes folder, no database); `null`: fine. */
		problem: union([nul(), str()]),
	},
});

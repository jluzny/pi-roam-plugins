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

/** A Hermes memory thing's fields: the profile it names, and whether recall searches raw conversation rows. */
export const HERMES_MEMORY_FIELDS = { profile: ProfileName, includeRaw: bool() };

/** A Hermes memory thing's value. */
export const HermesMemoryValue = obj(HERMES_MEMORY_FIELDS);
export type HermesMemoryValue = Static<typeof HermesMemoryValue>;

/** Some of a Hermes memory thing's fields: those left out stay as they are. */
export const SomeHermesMemoryValue = obj({ profile: opt(ProfileName), includeRaw: opt(bool()) });
export type SomeHermesMemoryValue = Static<typeof SomeHermesMemoryValue>;

/**
 * Hermes memory (an `override` kind: one here, the nearest shown applies): names one Hermes Mnemosyne profile for the
 * agents of its place and below. People make and change it; agents only read it. Read gives `profile` and
 * `includeRaw`; Edit sets them (`set`), people only.
 */
export const HermesMemoryKind = mnemosynePlugin.thing("memory", {
	version: 1,
	make: { atLeast: editor, for: "people" },
	override: true,
	state: { ...HERMES_MEMORY_FIELDS },
	methods: {
		/** Sets the fields given; the others stay. */
		set: method(SomeHermesMemoryValue),
	},
	ticks: {
		read: {
			label: messages.message("tickRead"),
			gives: ["profile", "includeRaw"],
			atLeast: viewer,
		},
		// Changing the mapping is for people only: an agent must not point a project at another profile.
		edit: {
			label: messages.message("tickEdit"),
			gives: ["read", "set"],
			atLeast: editor,
			for: "people",
		},
	},
	/** The fields a make starts with: each left out as `EMPTY_MEMORY` has it. */
	input: SomeHermesMemoryValue,
	// Seeded in Pi with no profile: memory is off until a person picks one in its Settings.
	seed: { name: "Hermes memory", input: {} },
});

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

/** The value scripts get from `recall`: the profile it searched and the facts found. */
export const RecallValue = obj({ profile: str(), results: arr(MemoryItem), hiddenRaw: int() });
export type RecallValue = Static<typeof RecallValue>;

/** The value scripts get from `read`: one fact's whole text. */
export const ReadValue = obj({ profile: str(), item: MemoryItem, pinned: bool() });
export type ReadValue = Static<typeof ReadValue>;

export const SectionAnswer = union([obj({ kind: lit("ok"), text: str() }), obj({ kind: lit("none") }), Unavailable]);
export type SectionAnswer = Static<typeof SectionAnswer>;

/**
 * Hermes memory on the server, for a session's worker only (`local.mnemosyne.bridge`): the methods take no profile —
 * the server reads the mapping in effect at the caller's session itself (`admission` carries the session from the
 * worker's principal). Recall searches the project's facts first, raw conversation rows only when the mapping allows
 * them; read returns one fact's whole text; section renders the prompt section's text from the project's pinned facts.
 */
export const HermesMemoryBridge = mnemosynePlugin.remote("bridge", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({ session: SessionId }),
	methods: {
		recall: method(obj({ query: str({ min: 1, max: 500 }), limit: opt(int({ min: 1, max: 20 })) }), RecallAnswer),
		read: method(obj({ id: str({ min: 1, max: 128 }) }), ReadAnswer),
		section: method(obj({}), SectionAnswer),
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

// The plugin's Chord tables. Server code only: the store methods read and
// write them, the core's rules decide what goes in. One owner per row: each thing's rows go with the thing.
// Column schemas carry no bounds or patterns (a column takes none); the kind's methods and the remote check them.

import { arr, type ColumnsOf, int, json, opt, type RowOf, str } from "@earendil-works/pi-roam/v1";
import {
	type BackendChoice,
	type ChangeOrigin,
	type ChangePart,
	type ChangeStatus,
	type ChosenProfile,
	JsonSchema,
	type Mode,
	type ProfileName,
	ProviderTools,
	ReviewModel,
	type SettingsId,
	type SkillName,
	StoredSkillsChoice,
} from "./contract.ts";
import { hermesBridgePlugin } from "./plugin.ts";

/** How many finished changes are kept per thing; `running` and `waiting` changes are always kept. */
export const CHANGES_KEPT = 500;

/**
 * One row per settings thing: its fields. A thing with no row answers `DEFAULT_SETTINGS`; a `set`
 * writes the row. The kind's `deleted` removes it.
 */
export const SettingsTable = hermesBridgePlugin.table("settings", {
	version: 1,
	columns: {
		thing: str<SettingsId>(),
		backend: str<BackendChoice>(),
		mode: str<Mode>(),
		profile: str<ProfileName>(),
		skills: json(StoredSkillsChoice, { version: 1 }),
		providerTools: json(ProviderTools, { version: 1 }),
		reviewModel: json(ReviewModel, { version: 1 }),
	},
	key: ["thing"],
});
/** A settings thing's row (see `SettingsTable`). */
export type SettingsRow = RowOf<ColumnsOf<typeof SettingsTable>>;

/**
 * The skill names that joined a settings thing's skill choice by creation, one row per name and profile (never an
 * empty profile). The key orders them by profile and name; the kind's `deleted` removes them.
 */
export const CreatedTable = hermesBridgePlugin.table("created", {
	version: 1,
	columns: {
		thing: str<SettingsId>(),
		profile: str<ChosenProfile>(),
		name: str<SkillName>(),
	},
	key: ["thing", "profile", "name"],
});
/** A created-name row (see `CreatedTable`). */
export type CreatedRow = RowOf<ColumnsOf<typeof CreatedTable>>;

/**
 * The listed skills marked read-only, one row per profile and name (a table of its own: the settings table stores the
 * skill choice as it always did, so an older store needs no migration). Written with the settings row in one
 * transaction; the kind's `deleted` removes them.
 */
export const ReadOnlyTable = hermesBridgePlugin.table("read-only", {
	version: 1,
	columns: {
		thing: str<SettingsId>(),
		profile: str<ChosenProfile>(),
		name: str<SkillName>(),
	},
	key: ["thing", "profile", "name"],
});

/**
 * The settings things with recording switched off, one row each (a table of its own, like the read-only flags: no row
 * is the default, on). Written with the settings row in one transaction; the kind's `deleted` removes it.
 */
export const RecordOffTable = hermesBridgePlugin.table("record-off", {
	version: 1,
	columns: { thing: str<SettingsId>() },
	key: ["thing"],
});

/**
 * One row per conversation whose messages were recorded for a settings thing: how many may be stored, when the last,
 * and the entries already handled (so each is recorded once). It holds no text. The kind's `deleted` removes them
 * (the provider keeps what it stored).
 */
export const RecordedTable = hermesBridgePlugin.table("recorded", {
	version: 1,
	columns: {
		thing: str<SettingsId>(),
		profile: str(),
		session: str(),
		conversation: str(),
		count: int(),
		lastAt: str(),
		entries: json(arr(str()), { version: 1 }),
	},
	key: ["thing", "profile", "session", "conversation"],
});
/** A recorded conversation's row (see `RecordedTable`). */
export type RecordedTableRow = RowOf<ColumnsOf<typeof RecordedTable>>;

/**
 * The skill choice this version of the plugin last wrote for a settings thing (without the read-only flags): a row an
 * older version wrote differs from it or has none (`core/settings.ts`, `usableSkillChoice`). Written with the settings
 * row in one transaction; the kind's `deleted` removes it.
 */
export const ChoiceTable = hermesBridgePlugin.table("choice", {
	version: 1,
	columns: {
		thing: str<SettingsId>(),
		skills: json(StoredSkillsChoice, { version: 1 }),
	},
	key: ["thing"],
});

/**
 * One row per change of a settings thing: keyed by `key` (`<session>/<conversation>/<toolCall>`, or
 * `undo/<change id>` for a person's undo row; unique), indexed by `id` (`by_id`), by thing and time (`by_thing`),
 * and by status and time (`by_status`). `folder`, `reverse`, `result`, `after`, `reason` and `by` are NULL when absent
 * `after` (`null` in `Change`). The store keeps the newest `CHANGES_KEPT` finished changes per thing and every
 * `running` and `waiting` one; the kind's `deleted` removes them.
 */
export const ChangesTable = hermesBridgePlugin.table("changes", {
	version: 1,
	columns: {
		id: str(),
		key: str(),
		thing: str<SettingsId>(),
		conversation: str(),
		session: str(),
		at: str(),
		origin: str<ChangeOrigin>(),
		profile: str(),
		folder: opt(str()),
		part: str<ChangePart>(),
		forward: json(JsonSchema, { version: 1 }),
		reverse: opt(json(JsonSchema, { version: 1 })),
		result: opt(json(JsonSchema, { version: 1 })),
		after: opt(json(JsonSchema, { version: 1 })),
		status: str<ChangeStatus>(),
		reason: opt(str()),
		by: opt(str()),
	},
	key: ["key"],
	indexes: { by_id: ["id"], by_thing: ["thing", "at"], by_status: ["status", "at"] },
});
/** A change's row (see `ChangesTable`). */
export type ChangeRow = RowOf<ColumnsOf<typeof ChangesTable>>;

// The waiting notice's one row per settings thing (`docs/design.md` §2, "The waiting notice"): the notice request that
// thing's place has open in the Inbox, so the reconcile raises one notice for however many changes wait and a restart
// finds the one already there. A row goes once its request settled and nothing waits; a row whose notice is still open
// stays even when the settings thing is removed, so the server can name it for the card to close. Server code only,
// like `store.ts`.

import { type ColumnsOf, type RowOf, str } from "@earendil-works/pi-roam/v1";
import type { SettingsId } from "./contract.ts";
import { hermesBridgePlugin } from "./plugin.ts";

/**
 * One row per settings thing that has (or had) a waiting notice: `request`, the notice request raised for it, and
 * `thing`, the settings thing it belongs to. The key is the thing; the thing's removal deletes it.
 */
export const NoticesTable = hermesBridgePlugin.table("notices", {
	version: 1,
	columns: {
		thing: str<SettingsId>(),
		request: str(),
	},
	key: ["thing"],
});
/** A waiting notice's row (see `NoticesTable`). */
export type NoticeRow = RowOf<ColumnsOf<typeof NoticesTable>>;

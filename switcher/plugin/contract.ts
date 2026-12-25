import { SessionWorkspace } from "@earendil-works/pi-roam/v1/sessions";
import { switcherPlugin } from "./plugin.ts";

/** The sessions last touched: their status, and the reader's marks, which tell an unread answer. */
export const RecentSessions = switcherPlugin.selection("recent", {
	kinds: [SessionWorkspace],
	depth: "below",
	sort: [{ by: "touchedAt", dir: "desc" }],
});
